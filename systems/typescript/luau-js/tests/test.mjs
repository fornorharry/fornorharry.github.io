// node systems/typescript/luau-js/tests/test.mjs
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Runtime } from "../src/runtime.ts";

const here = path.dirname(fileURLToPath(import.meta.url));
let passed = 0;
const failures = [];
function test(name, body) {
	try {
		body();
		passed++;
	} catch (e) {
		failures.push(`${name}\n    ${String(e.message).split("\n").slice(0, 12).join("\n    ")}`);
	}
}
function run(source, options = {}) {
	const out = [];
	const rt = new Runtime({ print: (s) => out.push(s), random: 1, ...options });
	rt.run(source, "script");
	return out.join("\n");
}
const is = (name, source, want) => test(name, () => assert.equal(run(source), want));
const fails = (name, source, want) => test(name, () => assert.throws(() => run(source), (e) => (assert.equal(e.message, want), true)));

// The same program on real Lua. 5.4 prints whole floats with a ".0", which Luau doesn't.
test("matches real Lua", () => {
	const file = path.join(here, "shared.lua");
	const real = spawnSync(process.env.LUA ?? "lua", [file], { encoding: "utf8" });
	if (real.error) return console.log("  (no lua binary, comparison skipped)");
	assert.equal(real.status, 0, real.stderr);
	let mine = "";
	let line = "";
	const source = fs.readFileSync(file, "utf8").replace(/\bio\.write\(/g, "io_write(");
	const rt = new Runtime({
		print: (s) => ((mine += `${line}${s}\n`), (line = "")),
		globals: { io_write: (...a) => void (line += a.join("")) },
	});
	rt.run(source, "shared");
	const clean = (s) => s.replace(/\r/g, "").replace(/(\d)\.0(?!\d)/g, "$1").trim();
	assert.equal(clean(mine), clean(real.stdout));
});

is("compound assignment", "local t={n=1} t.n+=2 t.n*=5 t.n//=2 t.n..='!' print(t.n)", "7!");
is("compound evaluates its target once", "local n=0 local function f() n+=1 return {v=1} end f().v+=1 print(n)", "1");
is("continue", "for i=1,5 do if i%2==0 then continue end print(i) end", "1\n3\n5");
is("continue in repeat checks the condition", "local i=0 repeat i+=1 local done=i>=3 if i<9 then continue end until done print(i)", "3");
is("if expressions", "local x=5 print(if x>3 then 'big' elseif x>1 then 'mid' else 'small')", "big");
is("string interpolation", "local t={a=1} print(`v={t.a+1} {`in {t.a}`} \\{x}`)", "v=2 in 1 {x}");
is("generalized iteration", "for k,v in {10,20,a=1} do print(k,v) end", "1 10\n2 20\na 1");
is("__iter", "local t=setmetatable({},{__iter=function() return function(_,i) i=(i or 0)+1 if i<3 then return i end end end}) for i in t do print(i) end", "1\n2");
is("types are dropped", "type A<T>={read x:T,[string]:number}|nil export type F=(a:number,...string)->(number,...any) local function f<T...>(x:number?,...:T...):(number,string) return (x::any)::number,'s' end print(f(3))", "3 s");
is("type and continue are ordinary names too", "local type,continue=type,1 print(type(continue))", "number");
is("floor division and modulo", "print(-7//2,-7%3,7.5//1)", "-4 2 7");
is("vectors", "local v=vector.create(1,2,3) print(v*2,v+v,-v,vector.dot(v,v),v.x,v==vector.create(1,2,3),vector.magnitude(vector.create(3,4,0)))", "2, 4, 6 2, 4, 6 -1, -2, -3 14 1 true 5");
is("vectors hold 32-bit floats", "print(vector.create(0.1,0,0).x)", "0.10000000149011612");
is("buffers", "local b=buffer.create(8) buffer.writeu16(b,0,65535) buffer.writef32(b,4,1.5) print(buffer.readu8(b,1),buffer.readi16(b,0),buffer.readf32(b,4),buffer.len(b))", "255 -1 1.5 8");
is("bit32", "print(bit32.bnot(0),bit32.band(-1,255),bit32.lrotate(0x80000001,1),bit32.extract(0xF0,4,4),bit32.countlz(1),bit32.rshift(-1,28))", "4294967295 255 3 15 31 15");
is("frozen tables", "print(pcall(function() local t=table.freeze({1}) t[1]=2 end))", "false script:1: attempt to modify a readonly table");
is("numbers in other bases", "print(0xFF,0b101,1_000_000,.5,1e3)", "255 5 1000000 0.5 1000");
is("long strings and comments", "--[==[ x\n]] ]==] print([[a\nb]])", "a\nb");
is("strings are bytes", "print(#'é','é')", "2 é");
is("runtime errors have the right line", "local ok,e=pcall(function()\n\n\nlocal x=nil\nreturn x.y end) print(e)", "script:5: attempt to index nil with 'y' ('x' is nil)");
is("error() has the right line", "local function f()\n  error('bad')\nend\nprint(pcall(f))", "false script:2: bad");
is("lines survive multi-line functions in calls", "local t={f=function()\n return 1\nend}\nprint(pcall(function()\n t.g()\nend))", "false script:5: attempt to call a nil value ('g')");
is("math.random stays in range", "for i=1,2000 do local r=math.random(3,9) assert(r>=3 and r<=9) local f=math.random() assert(f>=0 and f<1) end print('ok')", "ok");
is("yield through nested calls", "local function deep(n) if n==0 then return coroutine.yield('deep') end return deep(n-1) end local co=coroutine.create(deep) print(coroutine.resume(co,20)) print(coroutine.resume(co,'back'))", "true deep\ntrue back");
fails("syntax error", "local x = = 1", "1: Expected identifier when parsing expression, got '='");
fails("unclosed block", "if x then\nprint(1)", "2: Expected 'end' (to close 'if' at line 1), got '<eof>'".replace("'<eof>'", "<eof>"));
fails("arithmetic on nil", "local a\nprint(a+1)", "script:2: attempt to perform arithmetic (add) on nil and number");
test("runaway loops stop", () => assert.throws(() => run("while true do end", { guard: true, budget: 1e5 }), /ran for too long/));

console.log(`${passed} passed, ${failures.length} failed`);
for (const f of failures) console.log(`  FAIL ${f}`);
process.exitCode = failures.length ? 1 : 0;
