--!strict
-- Lag compensation for hit detection. A client sees everyone else slightly in the past:
-- the target's position had to travel from the server to the attacker, the attacker's
-- request had to travel back, and Roblox renders other characters a little behind on top
-- of that to keep their movement smooth. So a swing that clearly connects on the
-- attacker's screen can miss on the server, where the target has already moved on.
--
-- This keeps a short history of where every tracked rig has been, and checks a hit
-- against where the targets were when the attacker actually saw them. The rewind is
-- capped, so claiming a huge ping can't reach someone who walked away a second ago.
--
-- Each rig's history is a fixed-size ring buffer. Recording is a couple of field writes
-- per rig per frame, and after the first lap nothing new is allocated.
--
-- To use it, call LagCompensation.Box where CombatService calls Hitbox.Box, passing
-- LagCompensation.ViewTime(player, os.clock()) as the time.

local CollectionService = game:GetService("CollectionService")
local Players = game:GetService("Players")
local ReplicatedStorage = game:GetService("ReplicatedStorage")
local RunService = game:GetService("RunService")

local Config = require(ReplicatedStorage.Combat.Config)
local Types = require(ReplicatedStorage.Combat.Types)
local Rig = require(script.Parent.Rig)

-- The furthest back a hit may be checked, in seconds. Raising it is kinder to players on
-- bad connections, and to exploiters faking a bad connection.
local MAX_REWIND = 0.35
-- Roughly how far behind the server a client renders other characters, on top of ping.
local INTERPOLATION_DELAY = 0.1
-- Samples kept per rig. At the server's 60 Hz that's 0.8s, well past MAX_REWIND even
-- through a run of slow frames.
local CAPACITY = 48
-- A root is a single point, but a body is about 4 x 5 x 2 studs. The query box grows by
-- this much on each side, so a hit on a shoulder still counts.
local BODY_HALF = Vector3.new(2, 2.5, 1)
-- Players' characters are tracked automatically. NPCs and test dummies opt in with this tag.
local TAG = "LagCompensated"

type Sample = { Time: number, CFrame: CFrame }
type Track = {
	Root: BasePart?, -- the root the samples belong to; a new one (respawn) clears them
	Samples: { Sample },
	Head: number, -- slot of the newest sample
	Count: number, -- samples held, up to CAPACITY
	Connection: RBXScriptConnection?,
}
type Candidate = { Rig: Types.LiveRig, Position: Vector3, Distance: number }

local LagCompensation = {}

local tracks: { [Model]: Track } = {}

-- Logical index 1 is the oldest sample held and Count the newest, wherever they sit in
-- the ring.
local function sampleAt(track: Track, index: number): Sample
	return track.Samples[(track.Head - track.Count + index - 1) % CAPACITY + 1]
end

local function record(track: Track, root: BasePart, now: number)
	local head = track.Head % CAPACITY + 1
	local slot = track.Samples[head]
	-- Once the ring has wrapped, the oldest sample is overwritten in place.
	if slot then
		slot.Time = now
		slot.CFrame = root.CFrame
	else
		track.Samples[head] = { Time = now, CFrame = root.CFrame }
	end
	track.Head = head
	track.Count = math.min(track.Count + 1, CAPACITY)
end

local function step()
	local now = os.clock()
	for model, track in tracks do
		local rig = Rig.GetLive(model)
		if not rig then
			-- Dead or out of the world. The next life may start somewhere else entirely,
			-- so there's nothing worth rewinding to.
			track.Count = 0
			continue
		end
		if track.Root ~= rig.Root then
			track.Root = rig.Root
			track.Count = 0
		end
		record(track, rig.Root, now)
	end
end

function LagCompensation.Untrack(model: Model)
	local track = tracks[model]
	if not track then
		return
	end
	if track.Connection then
		track.Connection:Disconnect()
	end
	tracks[model] = nil
end

function LagCompensation.Track(model: Model)
	if tracks[model] then
		return
	end
	local track: Track = { Root = nil, Samples = {}, Head = 0, Count = 0, Connection = nil }
	tracks[model] = track
	-- Gone from the game for good (destroyed, or parented to nil): stop tracking it.
	track.Connection = model.AncestryChanged:Connect(function()
		if not model:IsDescendantOf(game) then
			LagCompensation.Untrack(model)
		end
	end)
end

-- The moment, on the server's clock, whose positions the player was looking at.
function LagCompensation.ViewTime(player: Player, now: number): number
	-- GetNetworkPing is the full round trip: half for the positions to reach the player,
	-- half for their request to come back.
	local behind = player:GetNetworkPing() + INTERPOLATION_DELAY
	return now - math.clamp(behind, 0, MAX_REWIND)
end

-- Where a tracked rig's root was at `time`, blended between the samples either side of
-- it. Times past either end of the history get that end.
function LagCompensation.CFrameAt(model: Model, time: number): CFrame?
	local track = tracks[model]
	if not track or track.Count == 0 then
		return nil
	end
	local newest = sampleAt(track, track.Count)
	if time >= newest.Time then
		return newest.CFrame
	end
	local oldest = sampleAt(track, 1)
	if time <= oldest.Time then
		return oldest.CFrame
	end

	-- Binary search for the pair of samples around `time`. Samples are in time order, so
	-- low always stays at or before it and high always after it.
	local low, high = 1, track.Count
	while high - low > 1 do
		local mid = (low + high) // 2
		if sampleAt(track, mid).Time <= time then
			low = mid
		else
			high = mid
		end
	end
	local before, after = sampleAt(track, low), sampleAt(track, high)
	local alpha = (time - before.Time) / (after.Time - before.Time)
	return before.CFrame:Lerp(after.CFrame, alpha)
end

-- Every rig whose root was inside the box at `time`, nearest first. The rules are the
-- same as Hitbox's: alive now, not spawn-protected, within `maxRange`, not behind a wall,
-- at most Config.Hit.MaxTargets. Only the positions are rewound. Walls don't move, so
-- line of sight is checked against the world as it is now.
function LagCompensation.Box(attacker: Types.LiveRig, cframe: CFrame, size: Vector3, maxRange: number, time: number): { Types.LiveRig }
	local half = size / 2 + BODY_HALF
	local origin = attacker.Root.Position
	local candidates: { Candidate } = {}
	-- Fighters don't count as walls, as in Hitbox.
	local fighters: { Instance } = {}

	for model in tracks do
		table.insert(fighters, model)
		if model == attacker.Model then
			continue
		end
		local rig = Rig.GetLive(model)
		if not rig or Rig.IsProtected(rig) then
			continue
		end
		local past = LagCompensation.CFrameAt(model, time)
		if not past then
			continue
		end
		-- The rewound root in the box's own space. Inside means within half the box on
		-- every axis.
		local offset = cframe:PointToObjectSpace(past.Position)
		if math.abs(offset.X) > half.X or math.abs(offset.Y) > half.Y or math.abs(offset.Z) > half.Z then
			continue
		end
		local distance = (past.Position - origin).Magnitude
		if distance <= maxRange then
			table.insert(candidates, { Rig = rig, Position = past.Position, Distance = distance })
		end
	end

	table.sort(candidates, function(a: Candidate, b: Candidate): boolean
		return a.Distance < b.Distance
	end)

	local wallParams = RaycastParams.new()
	wallParams.FilterType = Enum.RaycastFilterType.Exclude
	wallParams.FilterDescendantsInstances = fighters
	wallParams.RespectCanCollide = true

	local hits: { Types.LiveRig } = {}
	for _, candidate in candidates do
		if #hits >= Config.Hit.MaxTargets then
			break
		end
		if Config.Hit.LineOfSight and workspace:Raycast(origin, candidate.Position - origin, wallParams) then
			continue
		end
		table.insert(hits, candidate.Rig)
	end
	return hits
end

function LagCompensation.Start()
	local function watch(player: Player)
		player.CharacterAdded:Connect(LagCompensation.Track)
		local character = player.Character
		if character then
			LagCompensation.Track(character)
		end
	end
	Players.PlayerAdded:Connect(watch)
	for _, player in Players:GetPlayers() do
		watch(player)
	end

	local function onTagged(instance: Instance)
		if instance:IsA("Model") then
			LagCompensation.Track(instance)
		end
	end
	CollectionService:GetInstanceAddedSignal(TAG):Connect(onTagged)
	for _, instance in CollectionService:GetTagged(TAG) do
		onTagged(instance)
	end

	RunService.Heartbeat:Connect(step)
end

return LagCompensation
