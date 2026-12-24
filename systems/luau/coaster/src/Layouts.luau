--!strict
-- Ready-made layouts. Positions are in studs.
local Track = require("./Track")

local function node(x: number, y: number, z: number, kind: Track.Kind?, roll: number?): Track.Node
	return { Position = vector.create(x, y, z), Kind = kind, Roll = roll }
end

local Layouts = {}

-- Nodes around an arc, for helixes. Angles in degrees, seen from above.
local function arc(nodes: { Track.Node }, x: number, z: number, radius: number, from: number, to: number, high: number, low: number, count: number)
	for i = 0, count do
		local t = i / count
		local angle = math.rad(from + (to - from) * t)
		table.insert(nodes, node(x + math.cos(angle) * radius, high + (low - high) * t, z + math.sin(angle) * radius))
	end
end

-- Lift, first drop, a vertical loop, a brake run, a launch over a hill, then a helix down
-- to the station.
Layouts.NorthSea = {
	node(-20, 8, 66, "Station"),
	node(22, 8, 66),
	node(62, 9, 56, "Lift"),
	node(96, 38, 14, "Lift"),
	node(104, 60, -22),
	node(92, 61, -50),
	node(66, 40, -66),
	node(38, 14, -68),
	node(12, 9, -66),
	node(-11, 13, -63.5),
	node(-23, 27, -61),
	node(-20, 41, -58.5),
	node(-7, 47, -56),
	node(6, 41, -53.5),
	node(9, 27, -51),
	node(-3, 13, -48.5),
	node(-24, 9, -45, "Brake"),
	node(-41, 9, -39, "Boost"),
	node(-58, 15, -29),
	node(-75, 33, -14),
} :: { Track.Node }
arc(Layouts.NorthSea, -90, 32, 32, -106, -622, 42, 14, 12)
table.insert(Layouts.NorthSea, node(-54, 8.5, 65.5, "Brake"))

return Layouts
