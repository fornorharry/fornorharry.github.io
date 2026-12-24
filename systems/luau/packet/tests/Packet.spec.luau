--!strict
local Packet = require("../src/Packet")

local function check(name: string, ok: boolean)
	assert(ok, name)
	print(`ok   {name}`)
end

local Shot = Packet.define({
	{ "Tick", Packet.uint(16) },
	{ "Weapon", Packet.enum({ "Pistol", "Rifle", "Shotgun", "Sniper", "Launcher" }) },
	{ "Origin", Packet.position(-1024, 1024, 0.05) },
	{ "Aim", Packet.direction(20) },
	{ "Critical", Packet.bool },
	{ "Combo", Packet.optional(Packet.uint(4)) },
	{ "Hits", Packet.list(Packet.uint(12), 7) },
})
math.randomseed(3)
local worstMove, worstAim, bytes = 0, 0, 0
for i = 1, 3000 do
	local hits = {}
	for h = 1, math.random(0, 7) do
		hits[h] = math.random(0, 4095)
	end
	local aim = vector.normalize(vector.create(math.random() - 0.5, math.random() - 0.5, math.random() - 0.5))
	local shot = {
		Tick = i,
		Weapon = ({ "Pistol", "Rifle", "Shotgun", "Sniper", "Launcher" })[math.random(1, 5)],
		Origin = vector.create(math.random() * 2000 - 1000, math.random() * 2000 - 1000, math.random() * 2000 - 1000),
		Aim = aim,
		Critical = math.random() < 0.5,
		Combo = if math.random() < 0.5 then math.random(0, 15) else nil,
		Hits = hits,
	}
	local data = Shot:Encode(shot)
	bytes += buffer.len(data)
	local back = assert(Shot:Decode(data), "a good packet was refused")
	assert(back.Tick == shot.Tick and back.Weapon == shot.Weapon and back.Critical == shot.Critical and back.Combo == shot.Combo)
	assert(table.concat(back.Hits, ",") == table.concat(hits, ","))
	worstMove = math.max(worstMove, vector.magnitude(back.Origin - shot.Origin))
	worstAim = math.max(worstAim, math.deg(vector.angle(back.Aim, aim)))
end
print(string.format("     %.1f bytes on average, position within %.3f studs, aim within %.3f degrees", bytes / 3000, worstMove, worstAim))
check("3000 random shots survive the round trip", worstMove < 0.05 and worstAim < 0.3)

local junk, refused = 0, 0
for _ = 1, 5000 do
	local data = buffer.create(math.random(0, 40))
	for i = 0, buffer.len(data) - 1 do
		buffer.writeu8(data, i, math.random(0, 255))
	end
	local value = Shot:Decode(data)
	if value then
		junk += 1
		assert(#value.Hits <= 7 and value.Origin.x == value.Origin.x)
	else
		refused += 1
	end
end
check(`random bytes never crash it ({refused} of 5000 refused, the rest were legal shots)`, refused > 4000)
check("wrong types are refused", Shot:Decode("hello") == nil and Shot:Decode(nil) == nil and Shot:Decode({}) == nil)
check("values that don't fit are caught when sending", not pcall(Packet.define({ { "A", Packet.uint(4) } }).Encode, Packet.define({ { "A", Packet.uint(4) } }), { A = 16 }))
