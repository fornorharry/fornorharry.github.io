--!strict
-- Player-to-player trading of items and currencies.
--
-- A trade moves through Invited -> Open -> Executing -> Closed. What makes it safe:
--
--   * Nothing a client says about what it owns is trusted. Each offer is checked against
--     the player's live data when it's made, and the whole trade is checked again at the
--     moment it executes, since things can be spent or lost while the window is open.
--   * Any change to either offer clears both players' Ready and Confirmed, and nobody can
--     confirm for CONFIRM_DELAY seconds afterwards. That stops the classic scam of
--     swapping a valuable item for a cheap one just before the other player confirms.
--   * The swap is all or nothing. Every removal and addition runs with nothing that
--     yields in between, so no autosave can catch it halfway, and if any step fails the
--     steps before it are undone in reverse.
--
-- Both players are saved straight after the swap, in parallel. Two DataStore keys can't
-- be written in one atomic step, so a server crash between the two writes could still
-- leave one side unsaved. Saving both at once keeps that window to a single request.
--
-- Clients reach it through one RemoteFunction:
--   Net.Trade.OnServerInvoke = TradeService.Request

local HttpService = game:GetService("HttpService")
local Players = game:GetService("Players")
local ReplicatedStorage = game:GetService("ReplicatedStorage")
local ServerScriptService = game:GetService("ServerScriptService")

local Template = require(ReplicatedStorage.PlayerData.Template)
local DataService = require(ServerScriptService.PlayerData.DataService)
local Log = require(script.Parent.Log)

-- Seconds an unanswered invite stays open.
local INVITE_TIMEOUT = 30
-- Seconds after any change to an offer before either player may confirm.
local CONFIRM_DELAY = 3
-- Distinct items and currencies one side may put in.
local MAX_OFFER_ENTRIES = 12
-- Token bucket for trade requests, as in ShopService.
local RATE_CAPACITY = 10
local RATE_REFILL = 4

export type Result =
	"Ok"
	| "NotFound"
	| "Busy"
	| "NotLoaded"
	| "BadRequest"
	| "NotOwned"
	| "NotReady"
	| "TooSoon"
	| "Failed"
	| "RateLimited"
	| "Error"
export type Offer = { Items: { [string]: number }, Currencies: { [string]: number } }
export type State = "Invited" | "Open" | "Executing" | "Closed"
-- What one player's client is sent to draw the trade window.
export type View = {
	State: State,
	Partner: Player,
	Mine: Offer,
	Theirs: Offer,
	Ready: boolean,
	PartnerReady: boolean,
	Confirmed: boolean,
	PartnerConfirmed: boolean,
	LockedFor: number, -- seconds until Confirm is allowed
}

type Side = { Player: Player, Offer: Offer, Ready: boolean, Confirmed: boolean }
type Trade = {
	Id: string,
	A: Side, -- who sent the invite
	B: Side,
	State: State,
	LockedUntil: number, -- os.clock() before which nobody may confirm
}
-- One movement of one item or currency, for one player.
type Step = { Player: Player, Kind: "Item" | "Currency", Id: string, Amount: number, Add: boolean }
type Bucket = { Tokens: number, UpdatedAt: number }

local TradeService = {}

local tradeOf: { [Player]: Trade } = {}
local buckets: { [Player]: Bucket } = {}
local changed = Instance.new("BindableEvent")

-- Fires with (playerA, playerB, state) whenever a trade changes, so UI can refresh.
TradeService.Changed = changed.Event

local function newSide(player: Player): Side
	return { Player = player, Offer = { Items = {}, Currencies = {} }, Ready = false, Confirmed = false }
end

-- The player's own side of their trade, then the other side.
local function sides(trade: Trade, player: Player): (Side, Side)
	if trade.A.Player == player then
		return trade.A, trade.B
	end
	return trade.B, trade.A
end

local function notify(trade: Trade)
	changed:Fire(trade.A.Player, trade.B.Player, trade.State)
end

local function close(trade: Trade, reason: string)
	if trade.State == "Closed" then
		return
	end
	trade.State = "Closed"
	for _, side in { trade.A, trade.B } do
		if tradeOf[side.Player] == trade then
			tradeOf[side.Player] = nil
		end
	end
	Log.Info(`trade {trade.Id} closed: {reason}`)
	notify(trade)
end

-- Something changed, so both players have to look again before they can agree.
local function reset(trade: Trade)
	for _, side in { trade.A, trade.B } do
		side.Ready = false
		side.Confirmed = false
	end
	trade.LockedUntil = os.clock() + CONFIRM_DELAY
	notify(trade)
end

-- Whether the player's live data covers their whole offer right now.
local function covers(player: Player, offer: Offer): boolean
	local data = DataService.GetData(player)
	if not data then
		return false
	end
	for item, count in offer.Items do
		if (data.Inventory[item] or 0) < count then
			return false
		end
	end
	for currency, amount in offer.Currencies do
		if (data.Currencies[currency] or 0) < amount then
			return false
		end
	end
	return true
end

local function entries(offer: Offer): number
	local n = 0
	for _ in offer.Items do
		n += 1
	end
	for _ in offer.Currencies do
		n += 1
	end
	return n
end

local function copyOffer(offer: Offer): Offer
	return { Items = table.clone(offer.Items), Currencies = table.clone(offer.Currencies) }
end

local function move(player: Player, kind: "Item" | "Currency", id: string, amount: number, add: boolean): Step
	return { Player = player, Kind = kind, Id = id, Amount = amount, Add = add }
end

local function apply(step: Step): boolean
	if step.Kind == "Item" then
		if step.Add then
			return DataService.AddItem(step.Player, step.Id, step.Amount)
		end
		return DataService.RemoveItem(step.Player, step.Id, step.Amount)
	end
	if step.Add then
		return DataService.AddCurrency(step.Player, step.Id, step.Amount)
	end
	return DataService.SpendCurrency(step.Player, step.Id, step.Amount)
end

-- The whole swap as a list of steps: take from both sides first, then give to both. A
-- removal is the step most likely to fail (they no longer own it), and failing before
-- anyone has been given anything keeps the undo short.
local function plan(trade: Trade): { Step }
	local steps: { Step } = {}
	local function moves(offer: Offer, player: Player, add: boolean)
		for item, count in offer.Items do
			table.insert(steps, move(player, "Item", item, count, add))
		end
		for currency, amount in offer.Currencies do
			table.insert(steps, move(player, "Currency", currency, amount, add))
		end
	end
	local a, b = trade.A, trade.B
	moves(a.Offer, a.Player, false)
	moves(b.Offer, b.Player, false)
	moves(a.Offer, b.Player, true)
	moves(b.Offer, a.Player, true)
	return steps
end

local function execute(trade: Trade): Result
	trade.State = "Executing"
	local a, b = trade.A, trade.B
	if not covers(a.Player, a.Offer) or not covers(b.Player, b.Offer) then
		close(trade, "an offer is no longer owned")
		return "NotOwned"
	end

	-- From here to the end of the loop nothing yields, so no save can see half a trade.
	local steps = plan(trade)
	for i, step in steps do
		if not apply(step) then
			-- Undo in reverse. Each undo puts back exactly what was just moved, so it can't
			-- hit a cap or a limit that the original step didn't.
			for j = i - 1, 1, -1 do
				local done = steps[j]
				apply(move(done.Player, done.Kind, done.Id, done.Amount, not done.Add))
			end
			close(trade, `step {i} ({step.Kind} {step.Id}) failed; rolled back`)
			return "Failed"
		end
	end

	close(trade, "completed")
	-- In parallel: both writes finish in the time of one, which keeps the window where
	-- only one side is saved as short as it can be.
	task.spawn(DataService.SaveNow, a.Player)
	task.spawn(DataService.SaveNow, b.Player)
	return "Ok"
end

-- Token bucket: each request spends a token, and tokens refill at a steady rate.
local function allow(player: Player): boolean
	local now = os.clock()
	local bucket = buckets[player]
	if not bucket then
		bucket = { Tokens = RATE_CAPACITY, UpdatedAt = now }
		buckets[player] = bucket
	end
	bucket.Tokens = math.min(RATE_CAPACITY, bucket.Tokens + (now - bucket.UpdatedAt) * RATE_REFILL)
	bucket.UpdatedAt = now
	if bucket.Tokens < 1 then
		return false
	end
	bucket.Tokens -= 1
	return true
end

function TradeService.Invite(from: Player, to: Player): Result
	if from == to or tradeOf[from] or tradeOf[to] then
		return "Busy"
	end
	if not DataService.GetData(from) or not DataService.GetData(to) then
		return "NotLoaded"
	end
	local trade: Trade = {
		Id = HttpService:GenerateGUID(false),
		A = newSide(from),
		B = newSide(to),
		State = "Invited",
		LockedUntil = 0,
	}
	tradeOf[from] = trade
	tradeOf[to] = trade
	-- An unanswered invite closes itself, so nobody is left stuck as busy.
	task.delay(INVITE_TIMEOUT, function()
		if trade.State == "Invited" then
			close(trade, "invite expired")
		end
	end)
	notify(trade)
	return "Ok"
end

function TradeService.Accept(player: Player): Result
	local trade = tradeOf[player]
	if not trade or trade.State ~= "Invited" or trade.B.Player ~= player then
		return "NotFound"
	end
	trade.State = "Open"
	reset(trade)
	return "Ok"
end

-- Declines an invite, or walks away from an open trade.
function TradeService.Cancel(player: Player): Result
	local trade = tradeOf[player]
	if not trade then
		return "NotFound"
	end
	close(trade, `cancelled by {player.Name}`)
	return "Ok"
end

-- Sets how much of one item or currency the player puts in; 0 takes it back out. The
-- arguments are `unknown` because they come straight from a client.
function TradeService.SetOffer(player: Player, kind: unknown, id: unknown, amount: unknown): Result
	local trade = tradeOf[player]
	if not trade or trade.State ~= "Open" then
		return "NotFound"
	end
	if typeof(id) ~= "string" or typeof(amount) ~= "number" then
		return "BadRequest"
	end
	-- Whole and not negative. NaN and infinity fail too, because their remainder is NaN.
	if amount < 0 or amount % 1 ~= 0 then
		return "BadRequest"
	end

	local side = sides(trade, player)
	local section: { [string]: number }
	if kind == "Item" then
		section = side.Offer.Items
	elseif kind == "Currency" and Template.Data.Currencies[id] ~= nil then
		section = side.Offer.Currencies
	else
		return "BadRequest"
	end

	local previous = section[id]
	if amount == 0 then
		section[id] = nil
	elseif previous == nil and entries(side.Offer) >= MAX_OFFER_ENTRIES then
		return "BadRequest"
	else
		section[id] = amount
		if not covers(player, side.Offer) then
			section[id] = previous
			return "NotOwned"
		end
	end
	reset(trade)
	return "Ok"
end

function TradeService.SetReady(player: Player, ready: unknown): Result
	local trade = tradeOf[player]
	if not trade or trade.State ~= "Open" then
		return "NotFound"
	end
	if typeof(ready) ~= "boolean" then
		return "BadRequest"
	end
	local side, other = sides(trade, player)
	side.Ready = ready
	-- Taking Ready back also withdraws both confirmations.
	if not ready then
		side.Confirmed = false
		other.Confirmed = false
	end
	notify(trade)
	return "Ok"
end

-- The trade executes on the second confirmation.
function TradeService.Confirm(player: Player): Result
	local trade = tradeOf[player]
	if not trade or trade.State ~= "Open" then
		return "NotFound"
	end
	local side, other = sides(trade, player)
	if not side.Ready or not other.Ready then
		return "NotReady"
	end
	if os.clock() < trade.LockedUntil then
		return "TooSoon"
	end
	side.Confirmed = true
	if not other.Confirmed then
		notify(trade)
		return "Ok"
	end
	return execute(trade)
end

-- What the player's client needs to draw the trade window, or nil if they aren't in one.
-- Offers are copied, so nothing the caller does to the result can change the trade.
function TradeService.View(player: Player): View?
	local trade = tradeOf[player]
	if not trade then
		return nil
	end
	local side, other = sides(trade, player)
	return {
		State = trade.State,
		Partner = other.Player,
		Mine = copyOffer(side.Offer),
		Theirs = copyOffer(other.Offer),
		Ready = side.Ready,
		PartnerReady = other.Ready,
		Confirmed = side.Confirmed,
		PartnerConfirmed = other.Confirmed,
		LockedFor = math.max(0, trade.LockedUntil - os.clock()),
	}
end

-- One entry point for every trade action a client can take. An error here would reach
-- the client as a failed InvokeServer, so it's answered with a result instead and the
-- details stay in the server log.
function TradeService.Request(player: Player, action: unknown, a: unknown, b: unknown, c: unknown): Result
	if not allow(player) then
		return "RateLimited"
	end
	local result: Result = "Error"
	local ok = xpcall(function()
		if action == "Invite" then
			-- A client can send any Instance. Only a player in this server is a partner.
			if typeof(a) == "Instance" and a:IsA("Player") and a.Parent == Players then
				result = TradeService.Invite(player, a)
			else
				result = "BadRequest"
			end
		elseif action == "Accept" then
			result = TradeService.Accept(player)
		elseif action == "SetOffer" then
			result = TradeService.SetOffer(player, a, b, c)
		elseif action == "SetReady" then
			result = TradeService.SetReady(player, a)
		elseif action == "Confirm" then
			result = TradeService.Confirm(player)
		elseif action == "Cancel" then
			result = TradeService.Cancel(player)
		else
			result = "BadRequest"
		end
	end, function(message: unknown)
		Log.Warn(`trade request error for {player.Name}: {message}`)
	end)
	return if ok then result else "Error"
end

function TradeService.Start()
	Players.PlayerRemoving:Connect(function(player: Player)
		local trade = tradeOf[player]
		if trade then
			close(trade, `{player.Name} left`)
		end
		buckets[player] = nil
	end)
end

return TradeService
