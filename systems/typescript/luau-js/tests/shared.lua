-- Runs unchanged on real Lua and on the compiler. Both must print the same thing.
local function show(...) local t = {} for i = 1, select("#", ...) do t[i] = tostring((select(i, ...))) end print(table.concat(t, " ")) end
show(1 + 2 * 3 ^ 2, -2 ^ 2, 7 % 3, -7 % 3, 7 % -3, 5.5 % 2, "a" .. "b" .. 1)
show(not nil, nil and 1, false or "x", 1 and 2, nil == false)
local function many() return 1, 2, 3 end
show(many()) show((many())) show(many(), 10) show(({many(), many()})[4], #{many(), many()})
local a, b, c, d = many() show(a, b, c, d)
a, b = b, a show(a, b)
local t = {10, 20, 30, nil, 50, x = 1, ["y z"] = 2, [-1] = 3} show(t[1], t[5], t.x, t["y z"], t[-1])
t = {1, 2, 3} t[#t + 1] = 4 t[2] = nil t[2] = 9 show(#t, t[2]) table.remove(t, 1) show(table.concat(t, ",")) table.insert(t, 1, 7) show(table.concat(t, ","))
t = {} for i = 10, 1, -1 do t[i] = i end show(#t) for i = 1, 5 do t[#t] = nil end show(#t)
local fns = {} for i = 1, 3 do fns[i] = function() i = i + 1 return i end end show(fns[1](), fns[1](), fns[2]())
local n = 0 repeat local done = n >= 3 n = n + 1 until done show(n)
for i = 1, 0 do show("never") end for i = 1, 2, 0.5 do io.write(i, " ") end print()
local mt = {} mt.__index = mt function mt.new(v) return setmetatable({v = v}, mt) end
function mt.__add(p, q) return mt.new(p.v + q.v) end function mt.__eq(p, q) return p.v == q.v end function mt.__lt(p, q) return p.v < q.v end
function mt.__le(p, q) return p.v <= q.v end function mt.__call(s, k) return s.v * k end function mt.__tostring(s) return "<" .. s.v .. ">" end
function mt.__concat(p, q) return tostring(p) .. tostring(q) end function mt.__unm(s) return mt.new(-s.v) end function mt.__len() return 42 end function mt:get() return self.v end
local p, q = mt.new(1), mt.new(2) show(p + q, p == mt.new(1), p < q, p >= q, p(5), p .. q, -p, #p, p:get())
local proxy = setmetatable({}, {__index = function(_, k) return k .. "!" end, __newindex = function(s, k, v) rawset(s, k, v * 2) end}) proxy.a = 4 show(proxy.a, proxy.b)
show(pcall(error, {1}) == false, select(2, pcall(error, "msg", 0)), pcall(function() return 1, 2 end))
show(select(2, xpcall(function() error("deep", 0) end, function(m) return "handled " .. m end)))
show(string.format("%5d|%-5d|%05d|%.3f|%5.1f|%s|%q|%x|%X|%g|%g|%g|%%|%c", 42, 42, 42, 3.14159, 2.25, "hi", "a\"b", 255, 255, 1e20, 0.1, 100, 65))
show(("hello world"):find("o w"), ("hello"):find("l", 1, true), ("a.b"):find(".", 1, true), ("hello"):find("xyz"))
show(("key = value"):match("^(%w+)%s*=%s*(%w+)$")) show(("2026-12-24"):match("(%d+)-(%d+)-(%d+)")) show(("  trim  "):match("^%s*(.-)%s*$") .. "|")
show(("hello world"):gsub("o", "0")) show(("abc"):gsub("%w", "%0%0")) show(("$name is $age"):gsub("%$(%w+)", {name = "Bob", age = 42})) show(("abc"):gsub("", "-"))
show(("f(a(b)c)d"):match("%b()")) show(("THE (quick) fox"):find("%((%a+)%)")) show(("hello"):byte(1, -1)) show(("x"):rep(3, ",")) show(("abc"):reverse():upper(), #"\u{e9}", "\65\x42\z
   C")
for w in ("one two three"):gmatch("%a+") do io.write(w, ";") end for k, v in ("a=1, b=2"):gmatch("(%w+)=(%w+)") do io.write(k, v, ";") end print()
show(("%a"):gsub("%%", "%%%%"), ("THE"):lower(), ("x"):sub(-1), ("hello"):sub(2, -2), ("hello"):sub(-3))
local co = coroutine.create(function(x, y) show("start", x, y) local z = coroutine.yield(x + y) show("got", z) local ok, e = pcall(function() coroutine.yield("in pcall") error("boom", 0) end) show(ok, e) return "end" end)
show(coroutine.resume(co, 1, 2)) show(coroutine.resume(co, "z")) show(coroutine.resume(co)) show(coroutine.status(co), coroutine.resume(co))
local gen = coroutine.wrap(function() for i = 1, 3 do coroutine.yield(i, i * i) end end) for i, sq in gen do io.write(i, ":", sq, " ") end print()
t = {5, 2, 8, 1} table.sort(t) show(table.concat(t, " ")) table.sort(t, function(x, y) return x > y end) show(table.concat(t, " "))
show(math.floor(-1.5), math.max(1, 5, 3), math.huge, -math.huge, math.abs(-3)) show(tonumber("0x1F"), tonumber("  12  "), tonumber("1e2"), tonumber("z"), tonumber("ff", 16))
local function fib(k) if k < 2 then return k end return fib(k - 1) + fib(k - 2) end show(fib(20))
do local x = 1 do local x = x + 1 show(x) end show(x) end
show((function(...) return select("#", ...) end)(nil, nil)) show(type(next), next({}), rawlen({1, 2}), rawequal(t, t))
goto_ = 5 show(goto_) local s = 0 for _, v in ipairs({1, 2, nil, 4}) do s = s + v end show(s)
