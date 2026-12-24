--!strict
--!native
--!optimize 2
-- Runs trains around a Track: physics, station, lift, boosters, brakes and the block system
-- that stops them ever hitting each other.
--
-- Block system. The track is cut into blocks, and every block ends in something that can
-- hold a train: the station, a lift or a brake run. A train may only leave its holding
-- point once the whole next block is empty and reserved for it. This is how real coasters
-- run several trains safely, and it holds whatever the physics does: a train that is too
-- slow, too fast or stuck still owns its block, so nothing can be sent into it.
--
-- Pure simulation. It never touches an Instance, so the same file runs on the server, on a
-- client, and in the tests.
local Track = require("./Track")

export type Settings = {
	Trains: number?,
	Cars: number?,
	CarLength: number?,
	Gravity: number?, -- studs/s^2. 35 is real gravity at Roblox's 0.28 m per stud.
	Friction: number?, -- rolling resistance as a share of gravity
	Drag: number?,
	LiftSpeed: number?,
	BoostSpeed: number?,
	BrakeSpeed: number?,
	Dwell: number?, -- seconds at the station
}
export type State = "Station" | "Running" | "Holding" | "Stuck"
export type Train = {
	Id: number,
	Distance: number, -- of the front car, 0..Length
	Speed: number,
	Acceleration: number,
	State: State,
	Block: number,
	Cleared: boolean, -- owns the next block and may enter it
	Dwell: number,
	Stalled: number,
	Laps: number,
	Vertical: number, -- g-forces in the middle car
	Lateral: number,
}
export type Hold = { From: number, To: number, Kind: Track.Kind }
type Fields = {
	Track: Track.Track,
	Trains: { Train },
	Holds: { Hold }, -- Holds[i] is the hold at the end of block i
	Owner: { number }, -- which train owns each block, 0 for nobody
	Stopped: boolean,
	Cars: number,
	CarLength: number,
	TrainLength: number,
	Gravity: number,
	Friction: number,
	Drag: number,
	LiftSpeed: number,
	BoostSpeed: number,
	BrakeSpeed: number,
	DwellTime: number,
	Leftover: number,
}

local Coaster = {}
Coaster.__index = Coaster
export type Coaster = typeof(setmetatable({} :: Fields, Coaster))

local STEP = 1 / 120
-- Where a held train stops, short of the end of its block.
local MARGIN = 2
local HOLDING: { [string]: boolean } = { Station = true, Lift = true, Brake = true }

-- Every run of holding track, in order around the lap, starting with the station.
local function findHolds(track: Track.Track): { Hold }
	local holds: { Hold } = {}
	local open: Hold? = nil
	for i = 1, track.Count do
		local kind = track.Kinds[i]
		local distance = (i - 1) * track.Spacing
		if open and open.Kind ~= kind then
			open.To = distance
			table.insert(holds, open)
			open = nil
		end
		if not open and kind and HOLDING[kind] then
			open = { From = distance, To = distance, Kind = kind }
		end
	end
	if open then
		open.To = track.Length
		table.insert(holds, open)
	end
	return holds
end

function Coaster.new(track: Track.Track, settings: Settings?): Coaster
	local options: Settings = settings or {}
	local holds = findHolds(track)
	assert(#holds >= 2, "a coaster needs a station and at least one lift or brake run")
	local cars = options.Cars or 5
	local carLength = options.CarLength or 5
	local self = setmetatable({
		Track = track,
		Trains = {},
		Holds = holds,
		Owner = table.create(#holds, 0),
		Stopped = false,
		Cars = cars,
		CarLength = carLength,
		TrainLength = cars * carLength,
		Gravity = options.Gravity or 35,
		Friction = options.Friction or 0.012,
		Drag = options.Drag or 0.00022,
		LiftSpeed = options.LiftSpeed or 14,
		BoostSpeed = options.BoostSpeed or 62,
		BrakeSpeed = options.BrakeSpeed or 14,
		DwellTime = options.Dwell or 4,
		Leftover = 0,
	}, Coaster)
	-- One train must always have somewhere to go, so there is one fewer train than blocks.
	local wanted = math.min(options.Trains or #holds - 1, #holds - 1)
	for id = 1, wanted do
		local block = (#holds - (id - 1)) % #holds + 1
		local hold = holds[block]
		self.Owner[block] = id
		local train: Train = {
			Id = id,
			Distance = hold.To - MARGIN,
			Speed = 0,
			Acceleration = 0,
			State = "Holding",
			Block = block,
			Cleared = false,
			Dwell = self.DwellTime,
			Stalled = 0,
			Laps = 0,
			Vertical = 1,
			Lateral = 0,
		}
		table.insert(self.Trains, train)
	end
	return self
end

-- Swaps in an edited track. Trains keep their place as a share of the lap, and their speed.
function Coaster.SetTrack(self: Coaster, track: Track.Track)
	local holds = findHolds(track)
	if #holds ~= #self.Holds then
		error("the new track must keep the same station, lifts and brakes")
	end
	local scale = track.Length / self.Track.Length
	self.Track = track
	self.Holds = holds
	for _, train in self.Trains do
		train.Distance = math.min(train.Distance * scale, track.Length - 1e-3)
		-- A block boundary may have moved past the train. Keep it on its own side.
		local before = holds[(train.Block - 2) % #holds + 1].To
		local after = holds[train.Block].To
		local span = (after - before) % track.Length
		local into = (train.Distance - before) % track.Length
		if into > span then
			local short = into - span < track.Length - into
			train.Distance = (if short then after - MARGIN else before + 0.1) % track.Length
		end
	end
end

function Coaster.EmergencyStop(self: Coaster, stopped: boolean)
	self.Stopped = stopped
end

local function tryClear(self: Coaster, train: Train)
	local ahead = train.Block % #self.Holds + 1
	if self.Owner[ahead] == 0 then
		self.Owner[ahead] = train.Id
		train.Cleared = true
	end
end

-- Puts a stuck train back in the station, once the station's block is free.
function Coaster.Rescue(self: Coaster, train: Train): boolean
	if self.Owner[1] ~= 0 and self.Owner[1] ~= train.Id then
		return false
	end
	for block, owner in self.Owner do
		if owner == train.Id then
			self.Owner[block] = 0
		end
	end
	self.Owner[1] = train.Id
	train.Block = 1
	train.Cleared = false
	train.Distance = self.Holds[1].To - MARGIN
	train.Speed = 0
	train.Stalled = 0
	train.State = "Station"
	train.Dwell = self.DwellTime
	return true
end

local function stepTrain(self: Coaster, train: Train, dt: number)
	local track = self.Track
	local length = track.Length
	local hold = self.Holds[train.Block]

	-- Gravity acts on every car at once, so a long train crests a hill it would stall on
	-- if it were a single point.
	local slope = 0
	local powered: Track.Kind | false = false
	for car = 0, self.Cars - 1 do
		local index = track:IndexAt(train.Distance - (car + 0.5) * self.CarLength)
		slope += track.Tangents[index].y
		powered = powered or track.Kinds[index]
	end
	local speed = train.Speed
	local acceleration = -self.Gravity * slope / self.Cars
	local friction = self.Friction * self.Gravity
	if math.abs(speed) > 0.05 then
		acceleration -= math.sign(speed) * friction + self.Drag * speed * math.abs(speed)
	elseif math.abs(acceleration) < friction then
		acceleration = 0
		speed = 0
	end

	local remaining = (hold.To - MARGIN - train.Distance) % length
	local width = hold.To - hold.From
	local inHold = remaining <= width or remaining > length - MARGIN * 2
	if inHold and not train.Cleared and not self.Stopped and (hold.Kind ~= "Station" or train.Dwell <= 0) then
		tryClear(self, train)
	end

	local target: number? = nil
	local grip = 0
	if self.Stopped and powered then
		target, grip = 0, 60
	elseif inHold then
		target = if hold.Kind == "Lift" then self.LiftSpeed else self.BrakeSpeed
		grip = if hold.Kind == "Lift" then 25 else 70
		if not train.Cleared then
			-- Slow so as to stop exactly on the mark.
			local gap = if remaining > width then 0 else remaining
			target = math.min(target :: number, math.sqrt(2 * 20 * gap))
			if gap < 0.15 then
				target = 0
			end
			grip = 90
		end
	elseif powered == "Boost" and speed < self.BoostSpeed then
		target, grip = self.BoostSpeed, 55
	elseif powered == "Lift" and speed < self.LiftSpeed then
		target, grip = self.LiftSpeed, 25
	elseif powered == "Brake" or powered == "Station" then
		target, grip = self.BrakeSpeed, 70
	end

	local before = train.Speed
	if target then
		-- Chains, tyres and brakes beat gravity and have a fixed grip. A lift lets a train
		-- run faster than the chain, but never slower.
		local want = target :: number
		if powered == "Lift" and train.Cleared and speed > want then
			speed += acceleration * dt
		else
			speed += math.clamp(want - speed, -grip * dt, grip * dt)
		end
	else
		speed += acceleration * dt
	end
	train.Speed = speed
	train.Acceleration = (speed - before) / dt

	local moved = speed * dt
	if inHold and not train.Cleared then
		moved = math.min(moved, if remaining > width then 0 else remaining)
	end
	-- Rolling back over the start of its own block would mean entering someone else's.
	local start = self.Holds[(train.Block - 2) % #self.Holds + 1].To
	local into = (train.Distance - start) % length
	if moved < 0 and into + moved < 0 then
		moved = -into
		train.Speed = 0
	end
	local toEnd = (hold.To - train.Distance) % length
	train.Distance = (train.Distance + moved) % length

	if train.Cleared and moved > 0 and moved >= toEnd then
		train.Block = train.Block % #self.Holds + 1
		train.Cleared = false
		train.Dwell = self.DwellTime
		if train.Block == 2 then
			train.Laps += 1
		end
	end
	-- The block behind is only free once the last car is out of it.
	local previous = (train.Block - 2) % #self.Holds + 1
	if self.Owner[previous] == train.Id and not train.Cleared then
		local entered = (train.Distance - self.Holds[previous].To) % length
		if entered > self.TrainLength then
			self.Owner[previous] = 0
		end
	end

	local still = math.abs(train.Speed) < 0.4
	if inHold then
		train.Stalled = 0
		train.State = if not still then "Running" elseif hold.Kind == "Station" then "Station" else "Holding"
		if hold.Kind == "Station" and still and not self.Stopped then
			train.Dwell -= dt
		end
	else
		-- A train rocking in a valley passes through zero often; a stuck one stays there.
		train.Stalled = if still and not self.Stopped then train.Stalled + dt else math.max(0, train.Stalled - dt * 0.25)
		train.State = if train.Stalled > 1.5 then "Stuck" else "Running"
	end
end

local function feel(self: Coaster, train: Train)
	local track = self.Track
	local index = track:IndexAt(train.Distance - self.TrainLength / 2)
	local up, tangent = track.Ups[index], track.Tangents[index]
	local force = vector.create(0, self.Gravity, 0)
		+ track.Curves[index] * (train.Speed * train.Speed)
		+ tangent * train.Acceleration
	train.Vertical = vector.dot(force, up) / self.Gravity
	train.Lateral = vector.dot(force, vector.cross(tangent, up)) / self.Gravity
end

-- Advances the ride. Runs at a fixed 120 Hz inside, so it behaves the same at any frame rate.
function Coaster.Step(self: Coaster, dt: number)
	self.Leftover = math.min(self.Leftover + dt, 0.25)
	while self.Leftover >= STEP do
		self.Leftover -= STEP
		for _, train in self.Trains do
			stepTrain(self, train, STEP)
		end
	end
	for _, train in self.Trains do
		feel(self, train)
	end
end

-- Centre, direction and up for one car, 1 being the front.
function Coaster.CarFrame(self: Coaster, train: Train, car: number): (vector, vector, vector)
	return self.Track:At(train.Distance - (car - 0.5) * self.CarLength)
end

return Coaster
