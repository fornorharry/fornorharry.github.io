--!strict
local Walker = require("../src/Walker")

local function check(name: string, ok: boolean)
	assert(ok, name)
	print(`ok   {name}`)
end
local function hills(x: number, z: number): number
	return math.sin(x * 0.12) * 3 + math.cos(z * 0.15) * 2.5 + math.sin((x + z) * 0.4) * 0.5
end

local walker = Walker.new(vector.create(0, 8, 0), hills)
local worstReach, worstBone, slid, worstPlanted = 0, 0, 0, 8
local last: { vector } = {}
for frame = 1, 60 * 40 do
	local angle = frame / 60 * 0.35
	walker:Step(1 / 60, vector.create(math.cos(angle) * 45, 0, math.sin(angle * 1.3) * 45), hills)
	local planted = 0
	for i, leg in walker.Legs do
		worstReach = math.max(worstReach, vector.magnitude(leg.Joints[#leg.Joints] - leg.Foot))
		for b, bone in walker.Bones do
			worstBone = math.max(worstBone, math.abs(vector.magnitude(leg.Joints[b + 1] - leg.Joints[b]) - bone))
		end
		if leg.Progress >= 1 then
			planted += 1
			if last[i] then
				slid = math.max(slid, vector.magnitude(leg.Foot - last[i]))
			end
			last[i] = leg.Foot
		else
			last[i] = nil :: any
		end
	end
	worstPlanted = math.min(worstPlanted, planted)
	assert(walker.Position.y > hills(walker.Position.x, walker.Position.z) + 1, "the body touched the ground")
end
print(string.format("     %d steps taken, worst foot miss %.2f studs", walker.Steps, worstReach))
check("planted feet never slide", slid < 1e-4)
check("bones never stretch", worstBone < 0.02)
check("feet reach their targets", worstReach < 1.5)
check(`always at least {worstPlanted} feet down`, worstPlanted >= 3)
check("it got where it was sent", walker.Steps > 100)
