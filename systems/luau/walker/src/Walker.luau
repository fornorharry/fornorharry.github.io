--!strict
--!native
--!optimize 2
-- A many-legged creature with no animations. Every foot is placed on real ground, and the
-- legs are solved to reach it, so it climbs anything you point it at.
--
--   Gait    A foot steps when it has been left too far behind its resting spot, and only
--           while the feet in the other group are planted. That alone produces a walk, a
--           turn on the spot and a scramble, depending on how fast the body moves.
--   IK      Each leg is a FABRIK chain: pull the joints to the target, pull them back to
--           the hip, repeat. A bend hint keeps the knees up.
--   Body    Height and tilt come from the planted feet, through springs, so the body leans
--           into slopes and bobs with its own weight.
--
-- `ground` is any function from x, z to a height. In Roblox it's a raycast.
export type Ground = (x: number, z: number) -> number
export type Leg = {
	Angle: number, -- where it sits around the body
	Group: number,
	Foot: vector,
	From: vector,
	To: vector,
	Progress: number, -- 0..1 while stepping, 1 when planted
	Joints: { vector },
}
export type Settings = {
	Legs: number?,
	Bones: { number }?, -- bone lengths, hip to foot
	BodyRadius: number?,
	Stance: number?, -- how far out the feet rest
	Clearance: number?,
	StepLength: number?,
	StepHeight: number?,
	StepTime: number?,
	Speed: number?,
	TurnSpeed: number?,
}
type Fields = {
	Position: vector,
	Velocity: vector,
	Rise: number,
	Up: vector,
	Heading: number,
	Legs: { Leg },
	Bones: { number },
	Reach: number,
	BodyRadius: number,
	Stance: number,
	Clearance: number,
	StepLength: number,
	StepHeight: number,
	StepTime: number,
	Speed: number,
	TurnSpeed: number,
	Steps: number,
}

local Walker = {}
Walker.__index = Walker
export type Walker = typeof(setmetatable({} :: Fields, Walker))

local UP = vector.create(0, 1, 0)
local ITERATIONS = 8

local function flat(angle: number): vector
	return vector.create(math.cos(angle), 0, math.sin(angle))
end

-- FABRIK. `joints` is solved in place, so each frame starts from the last pose and stays
-- smooth. Returns how far the foot ended up from the target.
function Walker.Solve(joints: { vector }, bones: { number }, hip: vector, target: vector, bend: vector): number
	local n = #joints
	local reach = 0
	for _, bone in bones do
		reach += bone
	end
	local toTarget = target - hip
	local distance = vector.magnitude(toTarget)
	if distance >= reach * 0.999 then
		-- Too far: point straight at it.
		local direction = toTarget / math.max(distance, 1e-4)
		joints[1] = hip
		for i = 1, n - 1 do
			joints[i + 1] = joints[i] + direction * bones[i]
		end
		return distance - reach
	end
	-- Lift the middle joints towards the bend hint first, so the knees never flip under.
	for i = 2, n - 1 do
		joints[i] += bend
	end
	for _ = 1, ITERATIONS do
		joints[n] = target
		for i = n - 1, 1, -1 do
			joints[i] = joints[i + 1] + vector.normalize(joints[i] - joints[i + 1]) * bones[i]
		end
		joints[1] = hip
		for i = 1, n - 1 do
			joints[i + 1] = joints[i] + vector.normalize(joints[i + 1] - joints[i]) * bones[i]
		end
		if vector.magnitude(joints[n] - target) < 0.01 then
			break
		end
	end
	return vector.magnitude(joints[n] - target)
end

function Walker.new(position: vector, ground: Ground, settings: Settings?): Walker
	local options: Settings = settings or {}
	local count = options.Legs or 8
	local bones = options.Bones or { 2.2, 5.2, 6.4 }
	local reach = 0
	for _, bone in bones do
		reach += bone
	end
	local self = setmetatable({
		Position = position,
		Velocity = vector.zero,
		Rise = 0,
		Up = UP,
		Heading = 0,
		Legs = {},
		Bones = bones,
		Reach = reach,
		BodyRadius = options.BodyRadius or 2.4,
		Stance = options.Stance or 8.5,
		Clearance = options.Clearance or 4.2,
		StepLength = options.StepLength or 3,
		StepHeight = options.StepHeight or 2.4,
		StepTime = options.StepTime or 0.2,
		Speed = options.Speed or 16,
		TurnSpeed = options.TurnSpeed or 2.2,
		Steps = 0,
	}, Walker)
	for i = 1, count do
		-- Spread down both sides, leaving gaps at the front and back.
		local side = if i % 2 == 0 then 1 else -1
		local along = ((i + 1) // 2 - 0.5) / (count / 2)
		local angle = side * math.rad(28 + 124 * along)
		local spot = position + flat(angle) * self.Stance
		local foot = vector.create(spot.x, ground(spot.x, spot.z), spot.z)
		local joints = table.create(#bones + 1, position)
		for j = 2, #joints do
			joints[j] = vector.lerp(position, foot, (j - 1) / #bones) + UP * 3
		end
		table.insert(self.Legs, {
			Angle = angle,
			Group = ((i + 1) // 2 + i) % 2 + 1,
			Foot = foot,
			From = foot,
			To = foot,
			Progress = 1,
			Joints = joints,
		})
	end
	return self
end

local function planted(self: Walker, group: number): boolean
	for _, leg in self.Legs do
		if leg.Group == group and leg.Progress < 0.85 then
			return false
		end
	end
	return true
end

function Walker.Step(self: Walker, dt: number, goal: vector, ground: Ground)
	dt = math.min(dt, 1 / 20)

	-- Steer: turn towards the goal, and only stride out once roughly facing it.
	local away = vector.create(goal.x - self.Position.x, 0, goal.z - self.Position.z)
	local distance = vector.magnitude(away)
	local wanted = vector.zero
	local spin = 0
	if distance > 1.5 then
		local direction = away / distance
		local turn = (math.atan2(direction.z, direction.x) - self.Heading + math.pi) % (2 * math.pi) - math.pi
		spin = math.clamp(turn / dt, -self.TurnSpeed, self.TurnSpeed)
		self.Heading += spin * dt
		wanted = flat(self.Heading) * (self.Speed * math.min(distance / 6, 1) * math.max(math.cos(turn), 0))
	end
	self.Velocity += (wanted - self.Velocity) * (1 - math.exp(-5 * dt))
	local position = self.Position + self.Velocity * dt

	-- Feet. Each one aims for where its resting spot will be, not where it is.
	local ahead = self.StepTime * 1.2
	local lead = self.Velocity * ahead
	for _, leg in self.Legs do
		local spot = position + flat(self.Heading + leg.Angle) * self.Stance
		if leg.Progress >= 1 then
			local behind = vector.create(spot.x - leg.Foot.x, 0, spot.z - leg.Foot.z)
			local gap = vector.magnitude(behind)
			-- A foot about to be dragged off the ground may step out of turn.
			if gap > self.StepLength and (planted(self, 3 - leg.Group) or gap > self.StepLength * 2.2) then
				local landing = position + flat(self.Heading + spin * ahead + leg.Angle) * self.Stance + lead
				local x, z = landing.x, landing.z
				leg.From = leg.Foot
				leg.To = vector.create(x, ground(x, z), z)
				leg.Progress = 0
				self.Steps += 1
			end
		end
		if leg.Progress < 1 then
			-- Quicker steps at speed, so the legs keep up.
			local pace = 1 + vector.magnitude(self.Velocity) / self.Speed * 0.6
			leg.Progress = math.min(1, leg.Progress + dt / self.StepTime * pace)
			local t = leg.Progress
			local eased = t * t * (3 - 2 * t)
			local arc = math.sin(math.pi * t) * self.StepHeight
			leg.Foot = vector.lerp(leg.From, leg.To, eased) + UP * arc
		end
	end

	-- Body: the plane through the feet gives height and tilt.
	local n = #self.Legs
	local centre = vector.zero
	for _, leg in self.Legs do
		centre += leg.To
	end
	centre /= n
	local normal = vector.zero
	for i = 1, n do
		for j = i + 1, n do
			local cross = vector.cross(self.Legs[i].To - centre, self.Legs[j].To - centre)
			normal += if cross.y < 0 then -cross else cross
		end
	end
	normal = if vector.magnitude(normal) > 1e-3 then vector.normalize(normal) else UP
	self.Up = vector.normalize(vector.lerp(self.Up, normal, 1 - math.exp(-7 * dt)))

	-- A critically damped spring holds the body above the feet, and never lets it touch down.
	local rest = math.max(centre.y, ground(position.x, position.z)) + self.Clearance
	local stiffness = 90
	self.Rise += ((rest - self.Position.y) * stiffness - self.Rise * 2 * math.sqrt(stiffness)) * dt
	self.Position = vector.create(position.x, self.Position.y + self.Rise * dt, position.z)

	-- Legs.
	for _, leg in self.Legs do
		local out = flat(self.Heading + leg.Angle)
		local hip = self.Position + (out - self.Up * vector.dot(out, self.Up)) * self.BodyRadius
		Walker.Solve(leg.Joints, self.Bones, hip, leg.Foot, self.Up * 0.9 + out * 0.15)
	end
end

return Walker
