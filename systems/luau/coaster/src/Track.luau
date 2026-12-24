--!strict
--!native
--!optimize 2
-- A closed roller coaster track, built from a handful of nodes.
--
-- The nodes become a centripetal Catmull-Rom spline (it can't cusp or loop back on itself
-- between close nodes), which is resampled into evenly spaced points. After that, finding
-- the track at any distance is an array lookup and a lerp, with no searching.
--
-- Banking is worked out, not drawn. At each point the riders feel gravity plus the pull of
-- the curve at the speed a train would have there, and the rails roll to face it. That
-- one rule banks turns, flattens hills, and turns the track upside down through a loop.

export type Kind = "Station" | "Lift" | "Boost" | "Brake"
export type Node = {
	Position: vector,
	Kind: Kind?, -- what the track does from this node to the next
	Roll: number?, -- extra degrees of bank, for twists
}
export type Settings = {
	Spacing: number?, -- studs between samples
	Gravity: number?, -- studs/s^2
	BankFactor: number?, -- 1 cancels sideways force completely, 0 keeps the rails level
}
type Fields = {
	Length: number,
	Count: number,
	Spacing: number,
	Points: { vector },
	Tangents: { vector },
	Ups: { vector },
	Curves: { vector }, -- curvature: points to the centre of the bend, length 1/radius
	Kinds: { Kind | false },
	NodeAt: { number }, -- distance along the track of each node
}

local Track = {}
Track.__index = Track
export type Track = typeof(setmetatable({} :: Fields, Track))

local UP = vector.create(0, 1, 0)
local SUBDIVISIONS = 24

local function perpendicular(v: vector, axis: vector): vector
	return v - axis * vector.dot(v, axis)
end

-- One point on the segment b..c, by Barry and Goldman's pyramid with alpha = 0.5.
local function catmullRom(a: vector, b: vector, c: vector, d: vector, t: number): vector
	local t1 = math.sqrt(math.max(vector.magnitude(b - a), 1e-3))
	local t2 = t1 + math.sqrt(math.max(vector.magnitude(c - b), 1e-3))
	local t3 = t2 + math.sqrt(math.max(vector.magnitude(d - c), 1e-3))
	local u = t1 + (t2 - t1) * t
	local a1 = a * ((t1 - u) / t1) + b * (u / t1)
	local a2 = b * ((t2 - u) / (t2 - t1)) + c * ((u - t1) / (t2 - t1))
	local a3 = c * ((t3 - u) / (t3 - t2)) + d * ((u - t2) / (t3 - t2))
	local b1 = a1 * ((t2 - u) / t2) + a2 * (u / t2)
	local b2 = a2 * ((t3 - u) / (t3 - t1)) + a3 * ((u - t1) / (t3 - t1))
	return b1 * ((t2 - u) / (t2 - t1)) + b2 * ((u - t1) / (t2 - t1))
end

function Track.new(nodes: { Node }, settings: Settings?): Track
	assert(#nodes >= 4, "a track needs at least 4 nodes")
	local options: Settings = settings or {}
	local gravity = options.Gravity or 35
	local bankFactor = options.BankFactor or 0.85
	local n = #nodes

	-- Walk the spline finely, noting how far along each step is.
	local fine: { vector } = {}
	local at: { number } = {}
	local segment: { number } = {}
	local nodeAt: { number } = {}
	local travelled = 0
	for i = 1, n do
		local a = nodes[(i - 2) % n + 1].Position
		local b = nodes[i].Position
		local c = nodes[i % n + 1].Position
		local d = nodes[(i + 1) % n + 1].Position
		nodeAt[i] = travelled
		for j = 0, SUBDIVISIONS - 1 do
			local point = catmullRom(a, b, c, d, j / SUBDIVISIONS)
			if #fine > 0 then
				travelled += vector.magnitude(point - fine[#fine])
				if j == 0 then
					nodeAt[i] = travelled
				end
			end
			table.insert(fine, point)
			table.insert(at, travelled)
			table.insert(segment, i)
		end
	end
	local length = travelled + vector.magnitude(fine[1] - fine[#fine])
	table.insert(fine, fine[1])
	table.insert(at, length)
	table.insert(segment, n)

	-- Resample to an even spacing that divides the length exactly, so the ends meet.
	local count = math.max(16, math.floor(length / (options.Spacing or 1) + 0.5))
	local spacing = length / count
	local points: { vector } = table.create(count)
	local kinds: { Kind | false } = table.create(count)
	local rolls: { number } = table.create(count)
	local cursor = 1
	for i = 1, count do
		local distance = (i - 1) * spacing
		while cursor < #at - 1 and at[cursor + 1] <= distance do
			cursor += 1
		end
		local gap = at[cursor + 1] - at[cursor]
		local alpha = if gap > 0 then (distance - at[cursor]) / gap else 0
		points[i] = vector.lerp(fine[cursor], fine[cursor + 1], alpha)
		local index = segment[cursor]
		kinds[i] = nodes[index].Kind or false
		local from = nodeAt[index]
		local to = if index == n then length else nodeAt[index + 1]
		local r0 = nodes[index].Roll or 0
		local r1 = nodes[index % n + 1].Roll or 0
		rolls[i] = r0 + (r1 - r0) * math.clamp((distance - from) / math.max(to - from, 1e-3), 0, 1)
	end

	local tangents: { vector } = table.create(count)
	local curves: { vector } = table.create(count)
	local top = -math.huge
	for i = 1, count do
		local before = points[(i - 2) % count + 1]
		local after = points[i % count + 1]
		tangents[i] = vector.normalize(after - before)
		top = math.max(top, points[i].y)
	end
	for i = 1, count do
		local bend = tangents[i % count + 1] - tangents[(i - 2) % count + 1]
		curves[i] = perpendicular(bend / (2 * spacing), tangents[i])
	end

	-- Roll the frame along the track, easing it towards the force the riders feel. The
	-- easing forgets where it started, so by the second lap the ends match.
	local ups: { vector } = table.create(count, UP)
	local up = vector.normalize(perpendicular(UP + vector.create(1e-3, 0, 0), tangents[1]))
	local ease = 1 - math.exp(-spacing / 6)
	for lap = 1, 2 do
		for i = 1, count do
			local tangent = tangents[i]
			-- Speed squared from the height lost since the highest point, less some friction.
			local speedSquared = 2 * gravity * math.max(top - points[i].y, 0) * 0.8 + 100
			local felt = UP * gravity + curves[i] * (speedSquared * bankFactor)
			local target = perpendicular(felt, tangent)
			up = vector.normalize(perpendicular(up, tangent))
			if vector.magnitude(target) > gravity * 0.15 then
				up = vector.normalize(perpendicular(up + (vector.normalize(target) - up) * ease, tangent))
			end
			ups[i] = up
		end
	end
	for i = 1, count do
		local angle = math.rad(rolls[i])
		if angle ~= 0 then
			ups[i] = ups[i] * math.cos(angle) + vector.cross(tangents[i], ups[i]) * math.sin(angle)
		end
	end

	return setmetatable({
		Length = length,
		Count = count,
		Spacing = spacing,
		Points = points,
		Tangents = tangents,
		Ups = ups,
		Curves = curves,
		Kinds = kinds,
		NodeAt = nodeAt,
	}, Track)
end

-- Position, direction and up at a distance along the track. Any distance works: it wraps.
function Track.At(self: Track, distance: number): (vector, vector, vector)
	local position = (distance % self.Length) / self.Spacing
	local whole = math.floor(position)
	local alpha = position - whole
	local i = whole % self.Count + 1
	local j = i % self.Count + 1
	return vector.lerp(self.Points[i], self.Points[j], alpha),
		vector.normalize(vector.lerp(self.Tangents[i], self.Tangents[j], alpha)),
		vector.normalize(vector.lerp(self.Ups[i], self.Ups[j], alpha))
end

function Track.IndexAt(self: Track, distance: number): number
	return math.floor((distance % self.Length) / self.Spacing) % self.Count + 1
end

function Track.KindAt(self: Track, distance: number): Kind | false
	return self.Kinds[self:IndexAt(distance)]
end

return Track
