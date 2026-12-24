--!strict
local Horde = require("../src/Horde")

local function check(name: string, ok: boolean)
	assert(ok, name)
	print(`ok   {name}`)
end

local horde = Horde.new(64, 40)
-- Two walls with gaps at opposite ends, so the way through is an S.
for y = 0, 33 do
	Horde.SetWall(horde, 20, y, true)
	Horde.SetWall(horde, 42, 39 - y, true)
end
local cells = Horde.SetGoal(horde, 60, 20)
check("the flood reaches every open cell", cells == 64 * 40 - 68)

-- Following the flow from anywhere must reach the goal, always getting closer.
local longest = 0
for start = 1, 64 * 40 do
	if horde.Wall[start] then
		continue
	end
	local cell, steps = start, 0
	while horde.Distance[cell] > 0 do
		local cx, cy = (cell - 1) % 64, (cell - 1) // 64
		local function unit(v: number): number
			return if v > 0.1 then 1 elseif v < -0.1 then -1 else 0
		end
		local to = (cy + unit(horde.FlowY[cell])) * 64 + cx + unit(horde.FlowX[cell]) + 1
		assert(horde.Distance[to] < horde.Distance[cell], "the flow went uphill")
		cell = to
		steps += 1
	end
	longest = math.max(longest, steps)
end
check(`every cell flows home (longest way {longest} cells)`, longest > 64)

math.randomseed(7)
for _ = 1, 400 do
	Horde.Spawn(horde, 1 + math.random() * 16, 1 + math.random() * 38)
end
for _ = 1, 60 * 45 do
	Horde.Step(horde, 1 / 60)
end
local inWall, through = 0, 0
for i = 1, horde.Count do
	if horde.Wall[math.floor(horde.Y[i]) * 64 + math.floor(horde.X[i]) + 1] then
		inWall += 1
	end
	if horde.X[i] > 43 then
		through += 1
	end
end
check("nobody ends up inside a wall", inWall == 0)
check(`{through} of 400 got through both gaps in 45 s`, through >= 380)

Horde.SetWall(horde, 42, 0, true)
for y = 34, 39 do
	Horde.SetWall(horde, 20, y, true)
end
check("a sealed wall cuts the far side off", Horde.SetGoal(horde, 60, 20) < cells - 700)
