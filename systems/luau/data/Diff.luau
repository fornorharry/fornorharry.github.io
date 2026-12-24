--!strict
-- Works out the smallest set of changes that turns one copy of a player's data into
-- another, and applies those changes to a copy somewhere else.
--
-- Replicator sends whole sections, so one coin earned resends the entire Currencies
-- table and one item picked up resends the whole Inventory. With this, the server keeps
-- a snapshot of what each client was last sent, diffs the live data against it, and sends
-- only the paths that changed. The client applies them to its copy and ends up identical.
--
-- Patches are plain tables of strings, numbers and booleans, so they cross a RemoteEvent
-- unchanged.

export type Key = string | number
export type Patch = { Path: { Key }, Kind: "Set", Value: unknown } | { Path: { Key }, Kind: "Remove" }
type Table = { [unknown]: unknown }

-- Deeper than this is a bug or a cycle, not player data.
local MAX_DEPTH = 16
-- When most of a table changed, one patch that replaces it is smaller than one per key.
-- Only for tables with at least this many changes, so small edits stay precise.
local COALESCE_MIN = 4

local Diff = {}

local function copy(value: unknown): unknown
	if typeof(value) ~= "table" then
		return value
	end
	local result: Table = {}
	for key, child in value :: Table do
		result[key] = copy(child)
	end
	return result
end

-- NaN never equals itself, so without this a NaN anywhere would be reported as changed on
-- every single diff.
local function same(a: unknown, b: unknown): boolean
	return a == b or (a ~= a and b ~= b)
end

local function count(t: Table): number
	local n = 0
	for _ in t do
		n += 1
	end
	return n
end

local function setPatch(path: { Key }, value: unknown): Patch
	return { Path = table.clone(path), Kind = "Set", Value = copy(value) }
end

local function removePatch(path: { Key }): Patch
	return { Path = table.clone(path), Kind = "Remove" }
end

local function where(path: { Key }): string
	return if #path > 0 then table.concat(path, ".") else "the root"
end

-- `path` is one shared stack, pushed and popped on the way down, and only copied when a
-- patch is actually written. A diff with no changes allocates nothing.
local function walk(old: Table, new: Table, path: { Key }, out: { Patch }, depth: number)
	if depth > MAX_DEPTH then
		error(`Diff: nested deeper than {MAX_DEPTH} at {where(path)}`)
	end

	for key, value in new do
		local before = old[key]
		if same(before, value) then
			continue
		end
		if typeof(key) ~= "string" and typeof(key) ~= "number" then
			error(`Diff: a {typeof(key)} key under {where(path)} can't be replicated`)
		end
		table.insert(path, key :: Key)

		if typeof(value) == "table" and typeof(before) == "table" then
			-- Both sides are tables: diff inside them, then keep whichever is smaller, the
			-- precise patches or one patch replacing the whole table.
			local nested: { Patch } = {}
			walk(before :: Table, value :: Table, path, nested, depth + 1)
			if #nested >= COALESCE_MIN and #nested * 2 >= count(value :: Table) then
				table.insert(out, setPatch(path, value))
			else
				table.move(nested, 1, #nested, #out + 1, out)
			end
		else
			table.insert(out, setPatch(path, value))
		end

		table.remove(path)
	end

	for key in old do
		if new[key] == nil then
			table.insert(path, key :: Key)
			table.insert(out, removePatch(path))
			table.remove(path)
		end
	end
end

-- Walks to the table that holds the last key of `path`. With `create`, missing tables on
-- the way are made. Returns (nil, true) when there's nothing there to change, and
-- (nil, false) when the path runs into something that isn't a table.
local function parentOf(root: Table, path: { Key }, create: boolean): (Table?, boolean)
	local node = root
	for i = 1, #path - 1 do
		local child = node[path[i]]
		if child == nil then
			if not create then
				return nil, true
			end
			child = {}
			node[path[i]] = child
		elseif typeof(child) ~= "table" then
			return nil, false
		end
		node = child :: Table
	end
	return node, true
end

-- A deep copy that shares no tables with the original. Diff against a snapshot, never
-- against a table the live data still points into, or changes inside it are invisible.
function Diff.Snapshot<T>(value: T): T
	return copy(value) :: any
end

-- Every change that turns `old` into `new`. Neither table is modified.
function Diff.Compute(old: Table, new: Table): { Patch }
	local out: { Patch } = {}
	walk(old, new, {}, out, 1)
	return out
end

-- Applies patches in order. Returns false if a path runs through something that isn't a
-- table, which means the two copies have drifted apart: the caller should ask for a full
-- resync rather than keep patching a copy that's already wrong.
function Diff.Apply(target: Table, patches: { Patch }): boolean
	for _, patch in patches do
		local path = patch.Path
		if #path == 0 then
			return false
		end
		local parent, ok = parentOf(target, path, patch.Kind == "Set")
		if not ok then
			return false
		end
		if parent then
			local key = path[#path]
			if patch.Kind == "Set" then
				-- Copied, so the same patch list can be applied to more than one table.
				parent[key] = copy(patch.Value)
			else
				parent[key] = nil
			end
		end
	end
	return true
end

-- Server side: the patches since `snapshot`, with the snapshot moved forward to match.
-- Send them to the client the snapshot belongs to.
function Diff.Advance(snapshot: Table, live: Table): { Patch }
	local patches = Diff.Compute(snapshot, live)
	Diff.Apply(snapshot, patches)
	return patches
end

return Diff
