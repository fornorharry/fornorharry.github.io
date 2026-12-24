--!strict
--!native
--!optimize 2
-- Packs remote event data into a buffer, bit by bit.
--
-- A schema lists the fields in order, and each field uses only the bits it needs: a health
-- of 0 to 100 is 7 bits, a flag is 1, a direction is 20. Both sides know the schema, so no
-- names or types are ever sent.
--
--   local Hit = Packet.define({
--       { "Target", Packet.uint(12) },
--       { "Position", Packet.position(-1024, 1024, 0.05) },
--       { "Critical", Packet.bool },
--   })
--   remote:FireServer(Hit:Encode({ Target = 81, Position = p, Critical = true }))
--
-- Decode never trusts the buffer. It checks the size and every range, and returns nil for
-- anything a real client couldn't have sent.
export type Writer = { Buffer: buffer, Bit: number }
export type Field = {
	Name: string,
	Write: (Writer, any) -> (),
	Read: (Writer) -> any,
	Bits: (any) -> number,
}
export type Pair = { any } -- { name, field type }
export type Span = { Name: string, From: number, To: number }

local Packet = {}
local Schema = {}
Schema.__index = Schema

local function writeBits(w: Writer, value: number, bits: number)
	while bits > 0 do
		local at = w.Bit // 8
		local used = w.Bit % 8
		local take = math.min(8 - used, bits)
		local piece = value % 2 ^ take
		buffer.writeu8(w.Buffer, at, bit32.bor(buffer.readu8(w.Buffer, at), bit32.lshift(piece, used)))
		value = value // 2 ^ take
		bits -= take
		w.Bit += take
	end
end

local function readBits(r: Writer, bits: number): number
	local value, scale = 0, 1
	while bits > 0 do
		local used = r.Bit % 8
		local take = math.min(8 - used, bits)
		-- Reading past the end is an error, which Decode turns into nil.
		value += bit32.extract(buffer.readu8(r.Buffer, r.Bit // 8), used, take) * scale
		scale *= 2 ^ take
		bits -= take
		r.Bit += take
	end
	return value
end

local function fixed(bits: number, write: (Writer, any) -> (), read: (Writer) -> any): any
	return { Write = write, Read = read, Bits = function()
		return bits
	end }
end

-- A whole number from 0 up to 2^bits - 1.
function Packet.uint(bits: number): any
	local limit = 2 ^ bits - 1
	return fixed(bits, function(w, value)
		assert(value >= 0 and value <= limit and value % 1 == 0, `{value} doesn't fit in {bits} bits`)
		writeBits(w, value, bits)
	end, function(r)
		return readBits(r, bits)
	end)
end

-- A number from `low` to `high`, kept to the nearest `step`.
function Packet.range(low: number, high: number, step: number): any
	local steps = math.floor((high - low) / step + 0.5)
	local bits = math.max(1, math.ceil(math.log(steps + 1, 2)))
	return fixed(bits, function(w, value)
		assert(value == value, "can't send NaN")
		writeBits(w, math.floor((math.clamp(value, low, high) - low) / step + 0.5), bits)
	end, function(r)
		local raw = readBits(r, bits)
		assert(raw <= steps, "out of range")
		return low + raw * step
	end)
end

Packet.bool = fixed(1, function(w, value)
	writeBits(w, if value then 1 else 0, 1)
end, function(r)
	return readBits(r, 1) == 1
end)

-- Three ranges in a row.
function Packet.position(low: number, high: number, step: number): any
	local axis = Packet.range(low, high, step)
	return fixed(axis.Bits() * 3, function(w, v)
		axis.Write(w, v.x)
		axis.Write(w, v.y)
		axis.Write(w, v.z)
	end, function(r)
		return vector.create(axis.Read(r), axis.Read(r), axis.Read(r))
	end)
end

-- A unit vector in `bits` bits, by folding the sphere onto a square (octahedral mapping).
-- 20 bits is within about 0.1 degrees.
function Packet.direction(bits: number): any
	local half = bits // 2
	local limit = 2 ^ half - 1
	local function sign(x: number): number
		return if x >= 0 then 1 else -1
	end
	return fixed(half * 2, function(w, v)
		local size = math.abs(v.x) + math.abs(v.y) + math.abs(v.z)
		assert(size > 0, "a direction can't be zero")
		local x, z = v.x / size, v.z / size
		if v.y < 0 then
			x, z = (1 - math.abs(z)) * sign(x), (1 - math.abs(x)) * sign(z)
		end
		writeBits(w, math.floor((x * 0.5 + 0.5) * limit + 0.5), half)
		writeBits(w, math.floor((z * 0.5 + 0.5) * limit + 0.5), half)
	end, function(r)
		local x = readBits(r, half) / limit * 2 - 1
		local z = readBits(r, half) / limit * 2 - 1
		local y = 1 - math.abs(x) - math.abs(z)
		if y < 0 then
			x, z = (1 - math.abs(z)) * sign(x), (1 - math.abs(x)) * sign(z)
		end
		return vector.normalize(vector.create(x, y, z))
	end)
end

-- One of a fixed list of strings.
function Packet.enum(names: { string }): any
	local bits = math.max(1, math.ceil(math.log(#names, 2)))
	return fixed(bits, function(w, value)
		local index = table.find(names, value)
		assert(index, `"{value}" isn't one of the choices`)
		writeBits(w, index - 1, bits)
	end, function(r)
		return assert(names[readBits(r, bits) + 1], "unknown choice")
	end)
end

-- A list of up to `max` items of another type.
function Packet.list(item: any, max: number): any
	local bits = math.ceil(math.log(max + 1, 2))
	return {
		Write = function(w, items)
			assert(#items <= max, `more than {max} items`)
			writeBits(w, #items, bits)
			for _, value in items do
				item.Write(w, value)
			end
		end,
		Read = function(r)
			local count = readBits(r, bits)
			assert(count <= max, "too many items")
			local items = table.create(count)
			for i = 1, count do
				items[i] = item.Read(r)
			end
			return items
		end,
		Bits = function(items)
			local total = bits
			for _, value in items do
				total += item.Bits(value)
			end
			return total
		end,
	}
end

-- A field that may be missing. Costs one bit when it is.
function Packet.optional(item: any): any
	return {
		Write = function(w, value)
			writeBits(w, if value == nil then 0 else 1, 1)
			if value ~= nil then
				item.Write(w, value)
			end
		end,
		Read = function(r)
			return if readBits(r, 1) == 1 then item.Read(r) else nil
		end,
		Bits = function(value)
			return if value == nil then 1 else 1 + item.Bits(value)
		end,
	}
end

function Packet.define(pairs: { Pair }): any
	local fields: { Field } = {}
	for i, pair in pairs do
		fields[i] = { Name = pair[1], Write = pair[2].Write, Read = pair[2].Read, Bits = pair[2].Bits }
	end
	return setmetatable({ Fields = fields }, Schema)
end

-- Where each field lands, in bits. Handy for seeing what a packet is spent on.
function Schema.Layout(self: any, value: any): ({ Span }, number)
	local spans: { Span } = {}
	local at = 0
	for _, field in self.Fields :: { Field } do
		local bits = field.Bits(value[field.Name])
		table.insert(spans, { Name = field.Name, From = at, To = at + bits })
		at += bits
	end
	return spans, at
end

function Schema.Encode(self: any, value: any): buffer
	local _, bits = self:Layout(value)
	local w: Writer = { Buffer = buffer.create(math.ceil(bits / 8)), Bit = 0 }
	for _, field in self.Fields :: { Field } do
		field.Write(w, value[field.Name])
	end
	return w.Buffer
end

function Schema.Decode(self: any, data: unknown): any?
	if typeof(data) ~= "buffer" then
		return nil
	end
	local r: Writer = { Buffer = data :: buffer, Bit = 0 }
	local ok, value = pcall(function()
		local out: { [string]: any } = {}
		for _, field in self.Fields :: { Field } do
			out[field.Name] = field.Read(r)
		end
		-- Exactly as long as it should be: no extra bytes smuggled on the end.
		assert(math.ceil(r.Bit / 8) == buffer.len(data :: buffer), "wrong size")
		return out
	end)
	return if ok then value else nil
end

return Packet
