--!strict
--!native
--!optimize 2
-- Pathfinding for hundreds of NPCs at the cost of one.
--
-- Instead of a path per NPC, the grid is flooded once outwards from the goal. Every cell
-- ends up knowing the distance left and the way to go, so an NPC just reads the cell it is
-- standing on. Moving the goal or a wall means one new flood, whatever the size of the horde.
--
-- The flood is Dijkstra with a bucket queue. Step costs are small whole numbers, so the
-- "priority queue" is an array of lists and there is no heap to maintain.
--
-- NPCs keep apart with a spatial hash rebuilt each step: one pass to count, one to place,
-- no tables created. Everything lives in flat arrays.
export type Horde = {
	Width: number,
	Height: number,
	Wall: { boolean },
	Distance: { number },
	FlowX: { number },
	FlowY: { number },
	Count: number,
	X: { number },
	Y: { number },
	VX: { number },
	VY: { number },
	Speed: number,
	Radius: number,
	GoalX: number,
	GoalY: number,
	Start: { number },
	Slot: { number },
	Arrived: number,
}

local FAR = 1e9
local STRAIGHT, DIAGONAL = 10, 14
local STEPS = {
	{ 1, 0, STRAIGHT }, { -1, 0, STRAIGHT }, { 0, 1, STRAIGHT }, { 0, -1, STRAIGHT },
	{ 1, 1, DIAGONAL }, { 1, -1, DIAGONAL }, { -1, 1, DIAGONAL }, { -1, -1, DIAGONAL },
}

local Horde = {}

-- Cells are 1 unit wide. Cell (cx, cy), counted from 0, covers cx..cx+1.
function Horde.new(width: number, height: number): Horde
	local cells = width * height
	return {
		Width = width,
		Height = height,
		Wall = table.create(cells, false),
		Distance = table.create(cells, FAR),
		FlowX = table.create(cells, 0),
		FlowY = table.create(cells, 0),
		Count = 0,
		X = {},
		Y = {},
		VX = {},
		VY = {},
		Speed = 7,
		Radius = 0.42,
		GoalX = width / 2,
		GoalY = height / 2,
		Start = table.create(cells + 1, 0),
		Slot = {},
		Arrived = 0,
	}
end

function Horde.Spawn(horde: Horde, x: number, y: number)
	local i = horde.Count + 1
	horde.Count = i
	horde.X[i], horde.Y[i], horde.VX[i], horde.VY[i], horde.Slot[i] = x, y, 0, 0, 0
end

function Horde.SetWall(horde: Horde, cx: number, cy: number, wall: boolean)
	if cx >= 0 and cy >= 0 and cx < horde.Width and cy < horde.Height then
		horde.Wall[cy * horde.Width + cx + 1] = wall
	end
end

-- Floods the grid from a goal. Returns how many cells can reach it.
function Horde.SetGoal(horde: Horde, x: number, y: number): number
	local width, height = horde.Width, horde.Height
	local wall, distance = horde.Wall, horde.Distance
	local gx = math.clamp(math.floor(x), 0, width - 1)
	local gy = math.clamp(math.floor(y), 0, height - 1)
	horde.GoalX, horde.GoalY = x, y
	for i = 1, width * height do
		distance[i] = FAR
	end
	local goal = gy * width + gx + 1
	distance[goal] = 0
	local buckets: { { number } } = { { goal } }
	local cost, reached = 0, 0
	local last = 0
	while cost <= last do
		local bucket = buckets[cost + 1]
		if bucket then
			for _, cell in bucket do
				-- A cell can be queued again when a shorter way turns up. Only the first counts.
				if distance[cell] ~= cost then
					continue
				end
				reached += 1
				local cx = (cell - 1) % width
				local cy = (cell - 1) // width
				for _, step in STEPS do
					local nx, ny = cx + step[1], cy + step[2]
					if nx < 0 or ny < 0 or nx >= width or ny >= height then
						continue
					end
					local at = ny * width + nx + 1
					if wall[at] then
						continue
					end
					-- No squeezing diagonally between two walls.
					if step[3] == DIAGONAL and (wall[cy * width + nx + 1] or wall[ny * width + cx + 1]) then
						continue
					end
					local total = cost + step[3]
					if total < distance[at] then
						distance[at] = total
						local queue = buckets[total + 1]
						if queue then
							table.insert(queue, at)
						else
							buckets[total + 1] = { at }
						end
						last = math.max(last, total)
					end
				end
			end
			buckets[cost + 1] = nil :: any
		end
		cost += 1
	end

	-- Each cell flows to its lowest neighbour.
	for cy = 0, height - 1 do
		for cx = 0, width - 1 do
			local cell = cy * width + cx + 1
			local best, bx, by = distance[cell], 0, 0
			for _, step in STEPS do
				local nx, ny = cx + step[1], cy + step[2]
				if nx < 0 or ny < 0 or nx >= width or ny >= height then
					continue
				end
				if step[3] == DIAGONAL and (wall[cy * width + nx + 1] or wall[ny * width + cx + 1]) then
					continue
				end
				local d = distance[ny * width + nx + 1]
				if d < best then
					best, bx, by = d, step[1], step[2]
				end
			end
			local size = math.sqrt(bx * bx + by * by)
			horde.FlowX[cell] = if size > 0 then bx / size else 0
			horde.FlowY[cell] = if size > 0 then by / size else 0
		end
	end
	return reached
end

local function solid(horde: Horde, x: number, y: number): boolean
	local cx, cy = math.floor(x), math.floor(y)
	if cx < 0 or cy < 0 or cx >= horde.Width or cy >= horde.Height then
		return true
	end
	return horde.Wall[cy * horde.Width + cx + 1]
end

function Horde.Step(horde: Horde, dt: number)
	dt = math.min(dt, 1 / 20)
	local width, height = horde.Width, horde.Height
	local X, Y, VX, VY = horde.X, horde.Y, horde.VX, horde.VY
	local start, slot = horde.Start, horde.Slot
	local count = horde.Count

	-- Spatial hash by counting sort: slot[start[cell] + 1 .. start[cell + 1]] are the NPCs
	-- standing in that cell.
	local cells = width * height
	for i = 1, cells + 1 do
		start[i] = 0
	end
	for i = 1, count do
		local cell = math.floor(Y[i]) * width + math.floor(X[i]) + 1
		start[cell] += 1
	end
	local total = 0
	for i = 1, cells + 1 do
		total += start[i]
		start[i] = total
	end
	for i = count, 1, -1 do
		local cell = math.floor(Y[i]) * width + math.floor(X[i]) + 1
		slot[start[cell]] = i
		start[cell] -= 1
	end

	local apart = horde.Radius * 2
	local turn = 1 - math.exp(-9 * dt)
	local arrived = 0
	for i = 1, count do
		local x, y = X[i], Y[i]
		local cx, cy = math.floor(x), math.floor(y)
		local cell = cy * width + cx + 1

		-- Blend the flow of the four nearest cells, so the horde curves instead of
		-- marching in eight directions.
		local wx, wy = 0, 0
		local bx, by = math.floor(x - 0.5), math.floor(y - 0.5)
		local fx, fy = x - 0.5 - bx, y - 0.5 - by
		for oy = 0, 1 do
			for ox = 0, 1 do
				local nx, ny = bx + ox, by + oy
				if nx >= 0 and ny >= 0 and nx < width and ny < height then
					local at = ny * width + nx + 1
					local weight = (if ox == 0 then 1 - fx else fx) * (if oy == 0 then 1 - fy else fy)
					wx += horde.FlowX[at] * weight
					wy += horde.FlowY[at] * weight
				end
			end
		end
		local gx, gy = horde.GoalX - x, horde.GoalY - y
		local left = math.sqrt(gx * gx + gy * gy)
		local pace = horde.Speed
		if left < 2 then
			arrived += 1
			pace *= left / 2
		end

		-- Push away from everyone within reach.
		local px, py = 0, 0
		for ny = math.max(cy - 1, 0), math.min(cy + 1, height - 1) do
			for nx = math.max(cx - 1, 0), math.min(cx + 1, width - 1) do
				local at = ny * width + nx + 1
				for s = start[at] + 1, start[at + 1] do
					local other = slot[s]
					if other ~= i then
						local dx, dy = x - X[other], y - Y[other]
						local squared = dx * dx + dy * dy
						if squared < apart * apart then
							local d = math.sqrt(squared) + 1e-4
							local push = (apart - d) / d
							px += dx * push
							py += dy * push
						end
					end
				end
			end
		end
		local crowd = horde.Speed * 3.2
		VX[i] += (wx * pace + px * crowd - VX[i]) * turn
		VY[i] += (wy * pace + py * crowd - VY[i]) * turn

		-- Move one axis at a time, so walls are slid along instead of stuck to.
		local r = horde.Radius * 0.7
		local mx, my = x + VX[i] * dt, y + VY[i] * dt
		local sx = if VX[i] > 0 then r else -r
		if solid(horde, mx + sx, y) and not solid(horde, x, y) then
			mx = x
			VX[i] = 0
		end
		local sy = if VY[i] > 0 then r else -r
		if solid(horde, mx, my + sy) and not solid(horde, x, y) then
			my = y
			VY[i] = 0
		end
		X[i] = math.clamp(mx, 0.01, width - 0.01)
		Y[i] = math.clamp(my, 0.01, height - 0.01)
	end
	horde.Arrived = arrived
end

return Horde
