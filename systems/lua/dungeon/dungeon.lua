-- Dungeon generator with locked doors that can always be opened.
-- Plain Lua: runs on 5.1 to 5.4, LuaJIT and Luau, with nothing to install.
--
--   local Dungeon = require("dungeon")
--   local d = Dungeon.generate({ seed = 7, width = 72, height = 44, locks = 3 })
--   d.tiles[y][x]   "#" wall, "." floor, "+" door, "A".."C" locked door
--
-- How it works:
--   1. Scatter rooms, keeping the ones that don't touch.
--   2. Join them with a minimum spanning tree, then add a few extra corridors for loops.
--   3. Walk outwards from the start and cut the tree into zones, one per lock. Every way
--      into a deeper zone gets that zone's lock.
--   4. Put each key somewhere in the zones already open at that point.
-- Step 4 is why it can't produce an impossible dungeon. `Dungeon.solve` proves it anyway, by
-- playing: it walks, picks up keys, opens doors and reports whether it reached the exit.
local Dungeon = {}

-- A small generator of our own, so a seed gives the same dungeon on every Lua version.
local function newRandom(seed)
	local state = seed % 2147483647
	if state <= 0 then state = state + 2147483646 end
	local function step()
		state = (state * 16807) % 2147483647
		return state
	end
	for _ = 1, 4 do step() end
	return function(low, high) return low + step() % (high - low + 1) end
end

local function centre(room)
	return math.floor(room.x + room.w / 2), math.floor(room.y + room.h / 2)
end

local function placeRooms(random, width, height, tries)
	local rooms = {}
	for _ = 1, tries do
		local w, h = random(5, 12), random(4, 8)
		local room = { x = random(2, width - w - 1), y = random(2, height - h - 1), w = w, h = h, links = {} }
		local clear = true
		for _, other in ipairs(rooms) do
			if room.x < other.x + other.w + 3 and other.x < room.x + room.w + 3
				and room.y < other.y + other.h + 3 and other.y < room.y + room.h + 3 then
				clear = false
				break
			end
		end
		if clear then
			rooms[#rooms + 1] = room
			room.id = #rooms
		end
	end
	return rooms
end

local function link(a, b)
	a.links[#a.links + 1] = b
	b.links[#b.links + 1] = a
end

-- Prim's algorithm, then the shortest unused links as shortcuts.
local function connect(random, rooms, extra)
	local joined, count = { [1] = true }, 1
	while count < #rooms do
		local best, from, to
		for i, a in ipairs(rooms) do
			if joined[i] then
				local ax, ay = centre(a)
				for j, b in ipairs(rooms) do
					if not joined[j] then
						local bx, by = centre(b)
						local d = math.abs(ax - bx) + math.abs(ay - by)
						if not best or d < best then best, from, to = d, a, b end
					end
				end
			end
		end
		link(from, to)
		to.parent = from
		joined[to.id] = true
		count = count + 1
	end
	local spare = {}
	for i, a in ipairs(rooms) do
		for j = i + 1, #rooms do
			local b = rooms[j]
			if a.parent ~= b and b.parent ~= a then
				local ax, ay = centre(a)
				local bx, by = centre(b)
				spare[#spare + 1] = { a, b, math.abs(ax - bx) + math.abs(ay - by) + random(0, 6) }
			end
		end
	end
	table.sort(spare, function(p, q)
		if p[3] ~= q[3] then return p[3] < q[3] end
		if p[1].id ~= q[1].id then return p[1].id < q[1].id end
		return p[2].id < q[2].id
	end)
	for i = 1, math.min(extra, #spare) do link(spare[i][1], spare[i][2]) end
end

local function furthest(start)
	local depth, queue, head = { [start] = 0 }, { start }, 1
	while queue[head] do
		local room = queue[head]
		head = head + 1
		for _, nextRoom in ipairs(room.links) do
			if not depth[nextRoom] then
				depth[nextRoom] = depth[room] + 1
				queue[#queue + 1] = nextRoom
			end
		end
	end
	return queue[#queue], depth, queue
end

local function dig(tiles, x, y)
	if tiles[y][x] == "#" then tiles[y][x] = "." end
end

-- An L-shaped corridor. Where it leaves a room and where it enters one, it leaves a door.
local function corridor(random, tiles, inside, a, b)
	local x, y = centre(a)
	local tx, ty = centre(b)
	local sideways = random(0, 1) == 1
	local mark = b.zone ~= a.zone and string.char(64 + math.max(a.zone, b.zone)) or "+"
	local path = {}
	local function walk(horizontal)
		while (horizontal and x ~= tx) or (not horizontal and y ~= ty) do
			if horizontal then x = x + (tx > x and 1 or -1) else y = y + (ty > y and 1 or -1) end
			path[#path + 1] = { x, y }
		end
	end
	walk(sideways)
	walk(not sideways)
	local deeper = a.zone > b.zone and a or b
	for i, p in ipairs(path) do
		local here = inside(p[1], p[2])
		local before = i > 1 and inside(path[i - 1][1], path[i - 1][2]) or (i == 1 and a or nil)
		local after = path[i + 1] and inside(path[i + 1][1], path[i + 1][2])
		if here then
			dig(tiles, p[1], p[2])
		elseif (before and before == a) or (after and after == b) then
			-- The lock goes on the deeper room, so every corridor into it is covered.
			local room = (before == a) and a or b
			local sign = (mark ~= "+" and room == deeper) and mark or "+"
			if tiles[p[2]][p[1]] == "#" or sign ~= "+" then tiles[p[2]][p[1]] = sign end
		else
			dig(tiles, p[1], p[2])
		end
	end
end

local function attempt(options, seed)
	local random = newRandom(seed)
	local width, height = options.width or 72, options.height or 44
	local locks = options.locks or 3
	local rooms = placeRooms(random, width, height, options.tries or 260)
	if #rooms < locks * 2 + 3 then return nil end
	connect(random, rooms, options.loops or math.floor(#rooms / 5))

	local start = furthest(rooms[1])
	local goal, _, order = furthest(start)

	-- Zones follow the walk outwards: the first share of rooms is open, the next needs key A,
	-- and so on. A room's zone is never lower than the shallowest way into it.
	for i, room in ipairs(order) do
		room.zone = math.min(locks, math.floor((i - 1) * (locks + 1) / #order))
	end

	local tiles = {}
	for y = 1, height do
		tiles[y] = {}
		for x = 1, width do tiles[y][x] = "#" end
	end
	local owner = {}
	for _, room in ipairs(rooms) do
		for y = room.y, room.y + room.h - 1 do
			for x = room.x, room.x + room.w - 1 do
				tiles[y][x] = "."
				owner[y * width + x] = room
			end
		end
	end
	local function inside(x, y) return owner[y * width + x] end
	for _, room in ipairs(rooms) do
		for _, other in ipairs(room.links) do
			if room.id < other.id then corridor(random, tiles, inside, room, other) end
		end
	end

	local keys = {}
	for zone = 1, locks do
		-- Prefer the newest open zone, so keys pull the player forward.
		local choices = {}
		for _, room in ipairs(rooms) do
			if room.zone == zone - 1 and room ~= start then choices[#choices + 1] = room end
		end
		if #choices == 0 then return nil end
		local room = choices[random(1, #choices)]
		keys[zone] = { x = random(room.x, room.x + room.w - 1), y = random(room.y, room.y + room.h - 1), lock = string.char(64 + zone) }
	end
	local sx, sy = centre(start)
	local gx, gy = centre(goal)
	return {
		width = width, height = height, tiles = tiles, rooms = rooms, keys = keys,
		start = { x = sx, y = sy }, goal = { x = gx, y = gy }, seed = seed,
	}
end

-- Plays the dungeon. Returns whether the exit was reached, the order keys were found in, and
-- a list of { x, y, wave } for every tile in the order it was reached.
function Dungeon.solve(dungeon)
	local tiles, width = dungeon.tiles, dungeon.width
	local seen, held, visited, found = {}, {}, {}, {}
	local queue, blocked = { { dungeon.start.x, dungeon.start.y } }, {}
	seen[dungeon.start.y * width + dungeon.start.x] = true
	local head, wave, finished = 1, 0, false
	while true do
		while queue[head] do
			local x, y = queue[head][1], queue[head][2]
			head = head + 1
			visited[#visited + 1] = { x = x, y = y, wave = wave }
			if x == dungeon.goal.x and y == dungeon.goal.y then finished = true end
			for _, key in ipairs(dungeon.keys) do
				if key.x == x and key.y == y and not held[key.lock] then
					held[key.lock] = true
					found[#found + 1] = key.lock
				end
			end
			for _, d in ipairs({ { 1, 0 }, { -1, 0 }, { 0, 1 }, { 0, -1 } }) do
				local nx, ny = x + d[1], y + d[2]
				local tile = tiles[ny] and tiles[ny][nx]
				if tile and tile ~= "#" and not seen[ny * width + nx] then
					if tile ~= "." and tile ~= "+" and not held[tile] then
						blocked[#blocked + 1] = { nx, ny, tile }
					else
						seen[ny * width + nx] = true
						queue[#queue + 1] = { nx, ny }
					end
				end
			end
		end
		-- Out of floor: try the doors we were stopped at with the keys we have now.
		local left, opened = {}, false
		for _, door in ipairs(blocked) do
			local at = door[2] * width + door[1]
			if not seen[at] then
				if held[door[3]] then
					seen[at], opened = true, true
					queue[#queue + 1] = { door[1], door[2] }
				else
					left[#left + 1] = door
				end
			end
		end
		blocked = left
		wave = wave + 1
		if not opened then break end
	end
	return finished, found, visited
end

local function everyKeyMatters(dungeon)
	local keys = dungeon.keys
	local matters = true
	for skip = 1, #keys do
		dungeon.keys = {}
		for i, key in ipairs(keys) do
			if i ~= skip then dungeon.keys[#dungeon.keys + 1] = key end
		end
		if Dungeon.solve(dungeon) then matters = false end
	end
	dungeon.keys = keys
	return matters
end

function Dungeon.generate(options)
	options = options or {}
	local seed = options.seed or 1
	-- Some layouts come out too small to lock, or with a shortcut that skips a door. Those
	-- are thrown away, and the next seed along is tried. What's returned is finishable, and
	-- losing any one key makes it unfinishable.
	for i = 0, 200 do
		local dungeon = attempt(options, seed * 211 + i)
		if dungeon then
			local ok, found = Dungeon.solve(dungeon)
			if ok and #found == #dungeon.keys and everyKeyMatters(dungeon) then return dungeon end
		end
	end
	error("no dungeon fits those options")
end

function Dungeon.toString(dungeon)
	local lines = {}
	for y = 1, dungeon.height do lines[y] = table.concat(dungeon.tiles[y]) end
	local function put(x, y, c) lines[y] = lines[y]:sub(1, x - 1) .. c .. lines[y]:sub(x + 1) end
	for _, key in ipairs(dungeon.keys) do put(key.x, key.y, key.lock:lower()) end
	put(dungeon.start.x, dungeon.start.y, "@")
	put(dungeon.goal.x, dungeon.goal.y, ">")
	return table.concat(lines, "\n")
end

return Dungeon
