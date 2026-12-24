-- lua test.lua
package.path = (arg and arg[0] or ""):gsub("[^/\\]*$", "") .. "?.lua;" .. package.path
local Dungeon = require("dungeon")
local inOrder, rooms, skippable = 0, 0, 0
for seed = 1, 400 do
	local d = Dungeon.generate({ seed = seed, locks = 1 + seed % 4 })
	local ok, found, visited = Dungeon.solve(d)
	assert(ok, "seed " .. seed .. " can't be finished")
	assert(#found == #d.keys)
	if table.concat(found) == ("ABCD"):sub(1, #found) then inOrder = inOrder + 1 end
	-- Without its first key, the exit must be out of reach. Otherwise the locks are for show.
	local keys = d.keys
	d.keys = {}
	local without = Dungeon.solve(d)
	d.keys = keys
	rooms = rooms + #d.rooms
	assert(#visited > 100)
	if without then skippable = skippable + 1 end
end
local a = Dungeon.toString(Dungeon.generate({ seed = 5 }))
assert(a == Dungeon.toString(Dungeon.generate({ seed = 5 })), "same seed, different dungeon")
print(("400 dungeons, %d rooms each on average, all finishable"):format(math.floor(rooms / 400)))
print(("%d need the keys in order, %d can be finished without a key"):format(inOrder, skippable))
assert(skippable == 0, "some locks are for show")
