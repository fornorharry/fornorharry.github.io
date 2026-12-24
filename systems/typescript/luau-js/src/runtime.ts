// What compiled Luau code runs on: tables, metatables, vectors, buffers, coroutines and the
// standard library.
import { compile, type CompileOptions } from "./compiler.ts";
import { fromBytes, LuauError, toBytes } from "./parser.ts";

type Value = any;
type Fn = (...args: Value[]) => Value;

/** Zero or several return values. A single value is returned bare. */
export class Multi {
	readonly v: Value[];
	constructor(v: Value[]) {
		this.v = v;
	}
}
const EMPTY = new Multi([]);

/** An array part for 1..n and a Map for everything else, like the real thing. */
export class Table {
	arr: Value[];
	hash: Map<Value, Value> | null = null;
	mt: Table | null = null;
	frozen = false;

	constructor(arr: Value[] = []) {
		this.arr = arr;
	}

	get(key: Value): Value {
		if (typeof key === "number") {
			const v = this.arr[key - 1];
			if (v !== undefined) return v;
		}
		return this.hash === null ? undefined : this.hash.get(key);
	}

	set(key: Value, value: Value): void {
		if (this.frozen) throw new Error("attempt to modify a readonly table");
		if (typeof key === "number") {
			const { arr } = this;
			const i = key - 1;
			if (i >= 0 && i < arr.length && Number.isInteger(key)) {
				arr[i] = value;
				if (value === undefined && i === arr.length - 1) {
					while (arr.length && arr[arr.length - 1] === undefined) arr.pop();
				}
				return;
			}
			if (i === arr.length) {
				if (value === undefined) return void this.hash?.delete(key);
				arr.push(value);
				if (this.hash?.size) {
					// Anything waiting in the hash part right after the end moves across.
					this.hash.delete(key);
					for (let next = arr.length + 1; this.hash.has(next); next++) {
						arr.push(this.hash.get(next));
						this.hash.delete(next);
					}
				}
				return;
			}
			if (key !== key) throw new Error("table index is NaN");
		} else if (key === undefined) {
			throw new Error("table index is nil");
		}
		if (value === undefined) this.hash?.delete(key);
		else (this.hash ??= new Map()).set(key, value);
	}

	length(): number {
		return this.arr.length;
	}

	*entries(): Generator<[Value, Value]> {
		for (let i = 0; i < this.arr.length; i++) if (this.arr[i] !== undefined) yield [i + 1, this.arr[i]];
		if (this.hash) for (const pair of this.hash) yield pair;
	}
}

/** Same as Roblox's Vector3 and Luau's native vector: three 32-bit floats. */
export class Vector {
	readonly x: number;
	readonly y: number;
	readonly z: number;
	constructor(x: number, y: number, z: number) {
		this.x = Math.fround(x);
		this.y = Math.fround(y);
		this.z = Math.fround(z);
	}
}

export class Buffer {
	readonly view: DataView;
	constructor(size: number) {
		this.view = new DataView(new ArrayBuffer(size));
	}
}

class Coroutine {
	status: "suspended" | "running" | "normal" | "dead" = "suspended";
	readonly fn: Fn;
	gen: Generator<Value[], Value, Value[]> | null = null;
	constructor(fn: Fn) {
		this.fn = fn;
	}
}

const many = (v: Value): Value[] => (v instanceof Multi ? v.v : [v]);
const one = (v: Value): Value => (v instanceof Multi ? v.v[0] : v);
const truthy = (v: Value): boolean => v !== undefined && v !== false;

function typeOf(v: Value): string {
	if (v === undefined) return "nil";
	if (v instanceof Table) return "table";
	if (v instanceof Vector) return "vector";
	if (v instanceof Buffer) return "buffer";
	if (v instanceof Coroutine) return "thread";
	const t = typeof v;
	return t === "object" ? "userdata" : t;
}

function numToStr(n: number): string {
	if (Number.isInteger(n) && Math.abs(n) < 1e15) return Object.is(n, -0) ? "-0" : String(n);
	if (n !== n) return "nan";
	if (n === Infinity) return "inf";
	if (n === -Infinity) return "-inf";
	const s = String(n);
	return /e[+-]\d$/.test(s) ? s.replace(/e([+-])(\d)$/, "e$10$2") : s;
}

const ids = new WeakMap<object, string>();
let nextId = 0x1000;

function meta(v: Value, name: string): Value {
	return v instanceof Table && v.mt ? v.mt.get(name) : undefined;
}

function str(v: Value): string {
	if (typeof v === "string") return v;
	if (typeof v === "number") return numToStr(v);
	if (v === undefined) return "nil";
	if (typeof v === "boolean") return String(v);
	if (v instanceof Vector) return `${numToStr(v.x)}, ${numToStr(v.y)}, ${numToStr(v.z)}`;
	const custom = meta(v, "__tostring");
	if (custom !== undefined) return one(sync(custom, v));
	if (!ids.has(v)) ids.set(v, `0x${(nextId += 0x28).toString(16).padStart(16, "0")}`);
	return `${typeOf(v)}: ${ids.get(v)}`;
}

/** Runs a function to the end. A generator that tries to yield here can't. */
function sync(f: Value, ...args: Value[]): Value {
	const result = fn(f, "")(...args);
	if (!isGenerator(result)) return result;
	const step = result.next();
	if (!step.done) throw new Error("attempt to yield across metamethod/C-call boundary");
	return step.value;
}

const GeneratorPrototype = Object.getPrototypeOf(function* () {}).prototype;
function isGenerator(v: Value): v is Generator<Value[], Value, Value[]> {
	return typeof v === "object" && v !== null && GeneratorPrototype.isPrototypeOf(v);
}

function* runG(v: Value): Generator<Value[], Value, Value[]> {
	return isGenerator(v) ? yield* v : v;
}

function fn(f: Value, label: string): Fn {
	if (typeof f === "function") return f;
	const call = meta(f, "__call");
	if (call !== undefined) return (...args) => fn(call, "__call")(f, ...args);
	throw new Error(`attempt to call a ${typeOf(f)} value${label ? ` ('${label}')` : ""}`);
}

function field(o: Value, key: string, label: string): Value {
	if (o instanceof Table) {
		const v = o.hash === null ? undefined : o.hash.get(key);
		return v === undefined && o.mt !== null ? inherited(o, key) : v;
	}
	if (o instanceof Vector) {
		if (key === "x" || key === "X") return o.x;
		if (key === "y" || key === "Y") return o.y;
		if (key === "z" || key === "Z") return o.z;
		if (key === "Magnitude") return Math.hypot(o.x, o.y, o.z);
	}
	return idx(o, key, label);
}

function inherited(o: Table, key: Value): Value {
	const index = o.mt!.get("__index");
	if (index === undefined) return undefined;
	return index instanceof Table ? idx(index, key, "") : one(sync(index, o, key));
}

function idx(o: Value, key: Value, label = ""): Value {
	if (o instanceof Table) {
		const v = o.get(key);
		return v === undefined && o.mt !== null ? inherited(o, key) : v;
	}
	if (typeof o === "string") return stringLib.get(key);
	const what = typeof key === "string" ? `'${key}'` : typeOf(key);
	throw new Error(`attempt to index ${typeOf(o)} with ${what}${label && o === undefined ? ` ('${label}' is nil)` : ""}`);
}

function method(o: Value, name: string): Fn {
	return fn(field(o, name, ""), name);
}

function set(o: Value, key: Value, value: Value): void {
	if (!(o instanceof Table)) throw new Error(`attempt to index ${typeOf(o)} with '${str(key)}'`);
	if (o.mt !== null && o.get(key) === undefined) {
		const handler = o.mt.get("__newindex");
		if (handler instanceof Table) return set(handler, key, value);
		if (handler !== undefined) return void sync(handler, o, key, value);
	}
	o.set(key, value);
}

// ---- operators ----

const EVENTS: Record<string, string> = {
	add: "__add", sub: "__sub", mul: "__mul", div: "__div", idiv: "__idiv", mod: "__mod", pow: "__pow",
};

function toNum(v: Value): number | undefined {
	if (typeof v === "number") return v;
	if (typeof v !== "string") return undefined;
	const s = v.trim();
	if (/^[+-]?0x[0-9a-f]+$/i.test(s)) return Number(s.replace("-", "")) * (s.startsWith("-") ? -1 : 1);
	return /^[+-]?(\d+\.?\d*|\.\d+)(e[+-]?\d+)?$/i.test(s) ? Number(s) : undefined;
}

function arith(name: keyof typeof EVENTS, a: Value, b: Value, op: (x: number, y: number) => number): Value {
	const handler = meta(a, EVENTS[name]) ?? meta(b, EVENTS[name]);
	if (handler !== undefined) return one(sync(handler, a, b));
	if (a instanceof Vector || b instanceof Vector) {
		const both = a instanceof Vector && b instanceof Vector;
		if (both || (typeof (a instanceof Vector ? b : a) === "number" && !["add", "sub"].includes(name as string))) {
			const p = a instanceof Vector ? a : new Vector(a, a, a);
			const q = b instanceof Vector ? b : { x: b, y: b, z: b };
			return new Vector(op(p.x, q.x), op(p.y, q.y), op(p.z, q.z));
		}
	}
	const [x, y] = [toNum(a), toNum(b)];
	if (x !== undefined && y !== undefined) return op(x, y);
	throw new Error(`attempt to perform arithmetic (${String(name)}) on ${typeOf(a)} and ${typeOf(b)}`);
}

const floorMod = (a: number, b: number) => (b === Infinity ? (a >= 0 ? a : b) : a - Math.floor(a / b) * b);
const add = (a: Value, b: Value) => (typeof a === "number" && typeof b === "number" ? a + b : arith("add", a, b, (x, y) => x + y));
const sub = (a: Value, b: Value) => (typeof a === "number" && typeof b === "number" ? a - b : arith("sub", a, b, (x, y) => x - y));
const mul = (a: Value, b: Value) => (typeof a === "number" && typeof b === "number" ? a * b : arith("mul", a, b, (x, y) => x * y));
const div = (a: Value, b: Value) => (typeof a === "number" && typeof b === "number" ? a / b : arith("div", a, b, (x, y) => x / y));
const idiv = (a: Value, b: Value) => (typeof a === "number" && typeof b === "number" ? Math.floor(a / b) : arith("idiv", a, b, (x, y) => Math.floor(x / y)));
const mod = (a: Value, b: Value) => (typeof a === "number" && typeof b === "number" ? floorMod(a, b) : arith("mod", a, b, floorMod));
const pow = (a: Value, b: Value) => (typeof a === "number" && typeof b === "number" ? a ** b : arith("pow", a, b, (x, y) => x ** y));

function neg(a: Value): Value {
	if (typeof a === "number") return -a;
	if (a instanceof Vector) return new Vector(-a.x, -a.y, -a.z);
	const handler = meta(a, "__unm");
	if (handler !== undefined) return one(sync(handler, a));
	throw new Error(`attempt to perform arithmetic (unm) on ${typeOf(a)}`);
}

function concat(a: Value, b: Value): Value {
	const [p, q] = [typeof a, typeof b];
	if ((p === "string" || p === "number") && (q === "string" || q === "number")) return str(a) + str(b);
	const handler = meta(a, "__concat") ?? meta(b, "__concat");
	if (handler !== undefined) return one(sync(handler, a, b));
	throw new Error(`attempt to concatenate ${typeOf(a)} with ${typeOf(b)}`);
}

function len(a: Value): Value {
	if (typeof a === "string") return a.length;
	if (a instanceof Table) {
		const handler = meta(a, "__len");
		return handler === undefined ? a.length() : one(sync(handler, a));
	}
	throw new Error(`attempt to get length of a ${typeOf(a)} value`);
}

function eq(a: Value, b: Value): boolean {
	if (a === b) return true;
	if (a instanceof Vector && b instanceof Vector) return a.x === b.x && a.y === b.y && a.z === b.z;
	if (!(a instanceof Table) || !(b instanceof Table)) return false;
	const handler = meta(a, "__eq");
	return handler !== undefined && handler === meta(b, "__eq") && truthy(one(sync(handler, a, b)));
}

function order(a: Value, b: Value, event: "__lt" | "__le"): boolean {
	const same = typeof a === typeof b;
	if (same && (typeof a === "number" || typeof a === "string")) return event === "__lt" ? a < b : a <= b;
	const handler = meta(a, event) ?? meta(b, event);
	if (handler !== undefined) return truthy(one(sync(handler, a, b)));
	throw new Error(`attempt to compare ${typeOf(a)} ${event === "__lt" ? "<" : "<="} ${typeOf(b)}`);
}
const lt = (a: Value, b: Value) => (typeof a === "number" && typeof b === "number" ? a < b : order(a, b, "__lt"));
const le = (a: Value, b: Value) => (typeof a === "number" && typeof b === "number" ? a <= b : order(a, b, "__le"));
const gt = (a: Value, b: Value) => lt(b, a);
const ge = (a: Value, b: Value) => le(b, a);

function num(v: Value, what: string): number {
	if (typeof v !== "number") throw new Error(`invalid 'for' ${what} (number expected, got ${typeOf(v)})`);
	return v;
}

function table(arr: Value[], pairs?: Value[]): Table {
	while (arr.length && arr[arr.length - 1] === undefined) arr.pop();
	const t = new Table(arr);
	if (pairs) for (let i = 0; i < pairs.length; i += 2) if (pairs[i + 1] !== undefined) t.set(pairs[i], pairs[i + 1]);
	return t;
}

// ---- iteration ----

class TableIter {
	k: Value;
	v: Value;
	private i = 0;
	private rest_: Iterator<[Value, Value]> | null = null;
	private readonly t: Table;
	constructor(t: Table) {
		this.t = t;
	}
	next(): boolean {
		const { arr, hash } = this.t;
		if (this.rest_ === null) {
			while (this.i < arr.length) {
				const v = arr[this.i++];
				if (v === undefined) continue;
				this.k = this.i;
				this.v = v;
				return true;
			}
			if (hash === null) return false;
			this.rest_ = hash.entries();
		}
		const step = this.rest_.next();
		if (step.done) return false;
		this.k = step.value[0];
		this.v = step.value[1];
		return true;
	}
	*nextG(): Generator<Value[], boolean, Value[]> {
		return this.next();
	}
	rest(): undefined {
		return undefined;
	}
}

class CallIter {
	k: Value;
	v: Value;
	private out: Value[] = [];
	private control: Value;
	private readonly f: Fn;
	private readonly state: Value;
	constructor(f: Fn, state: Value, control: Value) {
		this.f = f;
		this.state = state;
		this.control = control;
	}
	private take(result: Value): boolean {
		this.out = many(result);
		this.k = this.control = this.out[0];
		this.v = this.out[1];
		return this.k !== undefined;
	}
	next(): boolean {
		return this.take(this.f(this.state, this.control));
	}
	*nextG(): Generator<Value[], boolean, Value[]> {
		return this.take(yield* runG(this.f(this.state, this.control)));
	}
	rest(i: number): Value {
		return this.out[i + 2];
	}
}

function iter(source: Value[]): TableIter | CallIter {
	const [f, state, control] = source;
	if (f === next && control === undefined && state instanceof Table) return new TableIter(state);
	if (f instanceof Table) {
		const custom = meta(f, "__iter");
		if (custom !== undefined) return iter(many(sync(custom, f)));
		if (meta(f, "__call") === undefined) return new TableIter(f);
	}
	if (typeof f !== "function" && !(f instanceof Table)) throw new Error(`attempt to iterate over a ${typeOf(f)} value`);
	return new CallIter(fn(f, ""), state, control);
}

const next: Fn = (t: Table, key: Value) => {
	let found = key === undefined;
	for (const [k, v] of t.entries()) {
		if (found) return new Multi([k, v]);
		if (k === key) found = true;
	}
	return undefined;
};

const ipairsStep: Fn = (t: Value, i: number) => {
	const v = idx(t, i + 1);
	return v === undefined ? undefined : new Multi([i + 1, v]);
};

// ---- string library ----

type Capture = [number, number];

/** Lua patterns, matched the way the reference implementation does it. */
function matchPattern(s: string, p: string, init: number): { start: number; end: number; caps: Capture[] } | null {
	const anchor = p[0] === "^";
	const caps: Capture[] = [];

	const inClass = (c: string, cl: string): boolean => {
		const n = c.charCodeAt(0);
		const lower = cl.toLowerCase();
		let r: boolean;
		if (lower === "a") r = /[A-Za-z]/.test(c);
		else if (lower === "d") r = /[0-9]/.test(c);
		else if (lower === "l") r = /[a-z]/.test(c);
		else if (lower === "s") r = /[ \t-\r]/.test(c);
		else if (lower === "u") r = /[A-Z]/.test(c);
		else if (lower === "w") r = /[A-Za-z0-9]/.test(c);
		else if (lower === "x") r = /[0-9A-Fa-f]/.test(c);
		else if (lower === "p") r = n > 32 && n < 127 && !/[A-Za-z0-9]/.test(c);
		else if (lower === "c") r = n < 32 || n === 127;
		else if (lower === "g") r = n > 32 && n < 127;
		else return cl === c;
		return cl === lower ? r : !r;
	};
	const classEnd = (at: number): number => {
		if (at >= p.length) throw new Error("malformed pattern (ends with '%')");
		const c = p[at++];
		if (c === "%") {
			if (at >= p.length) throw new Error("malformed pattern (ends with '%')");
			return at + 1;
		}
		if (c === "[") {
			if (p[at] === "^") at++;
			do {
				if (at >= p.length) throw new Error("malformed pattern (missing ']')");
				if (p[at++] === "%") at++;
			} while (p[at] !== "]" || at >= p.length);
			return at + 1;
		}
		return at;
	};
	const inSet = (c: string, at: number, end: number): boolean => {
		let negate = false;
		if (p[at + 1] === "^") {
			negate = true;
			at++;
		}
		while (++at < end) {
			if (p[at] === "%") {
				if (inClass(c, p[++at])) return !negate;
			} else if (p[at + 1] === "-" && at + 2 < end) {
				if (p[at] <= c && c <= p[at + 2]) return !negate;
				at += 2;
			} else if (p[at] === c) return !negate;
		}
		return negate;
	};
	const single = (si: number, pi: number, ep: number): boolean => {
		if (si >= s.length) return false;
		const c = s[si];
		if (p[pi] === ".") return true;
		if (p[pi] === "%") return inClass(c, p[pi + 1]);
		if (p[pi] === "[") return inSet(c, pi, ep - 1);
		return p[pi] === c;
	};
	const go = (si: number, pi: number): number => {
		for (;;) {
			if (pi >= p.length) return si;
			if (p[pi] === "(") {
				const position = p[pi + 1] === ")";
				caps.push([si, position ? -2 : -1]);
				const r = go(si, pi + (position ? 2 : 1));
				if (r < 0) caps.pop();
				return r;
			}
			if (p[pi] === ")") {
				let open = caps.length - 1;
				while (open >= 0 && caps[open][1] !== -1) open--;
				if (open < 0) throw new Error("invalid pattern capture");
				caps[open][1] = si - caps[open][0];
				const r = go(si, pi + 1);
				if (r < 0) caps[open][1] = -1;
				return r;
			}
			if (p[pi] === "$" && pi + 1 === p.length) return si === s.length ? si : -1;
			if (p[pi] === "%" && p[pi + 1] === "b") {
				const [open, close] = [p[pi + 2], p[pi + 3]];
				if (s[si] !== open) return -1;
				let depth = 1;
				let at = si + 1;
				for (; at < s.length; at++) {
					if (s[at] === close) {
						if (--depth === 0) break;
					} else if (s[at] === open) depth++;
				}
				if (at >= s.length) return -1;
				si = at + 1;
				pi += 4;
				continue;
			}
			if (p[pi] === "%" && p[pi + 1] === "f") {
				pi += 2;
				const ep = classEnd(pi);
				const before = si === 0 ? "\0" : s[si - 1];
				if (!inSet(before, pi, ep - 1) && inSet(s[si] ?? "\0", pi, ep - 1)) {
					pi = ep;
					continue;
				}
				return -1;
			}
			if (p[pi] === "%" && /[0-9]/.test(p[pi + 1] ?? "")) {
				const cap = caps[Number(p[pi + 1]) - 1];
				if (!cap) throw new Error("invalid capture index");
				const text = s.substr(cap[0], cap[1]);
				if (!s.startsWith(text, si)) return -1;
				si += text.length;
				pi += 2;
				continue;
			}
			const ep = classEnd(pi);
			const mode = p[ep];
			if (mode === "?") {
				if (single(si, pi, ep)) {
					const r = go(si + 1, ep + 1);
					if (r >= 0) return r;
				}
				pi = ep + 1;
				continue;
			}
			if (mode === "*" || mode === "+") {
				let count = 0;
				while (single(si + count, pi, ep)) count++;
				for (let least = mode === "+" ? 1 : 0; count >= least; count--) {
					const r = go(si + count, ep + 1);
					if (r >= 0) return r;
				}
				return -1;
			}
			if (mode === "-") {
				for (;;) {
					const r = go(si, ep + 1);
					if (r >= 0) return r;
					if (!single(si, pi, ep)) return -1;
					si++;
				}
			}
			if (!single(si, pi, ep)) return -1;
			si++;
			pi = ep;
		}
	};
	for (let si = init; si <= s.length; si++) {
		caps.length = 0;
		const end = go(si, anchor ? 1 : 0);
		if (end >= 0) return { start: si, end, caps };
		if (anchor) break;
	}
	return null;
}

const capture = (s: string, [at, size]: Capture): Value => (size === -2 ? at + 1 : s.substr(at, size));
const captures = (s: string, m: { start: number; end: number; caps: Capture[] }, whole: boolean): Value[] =>
	m.caps.length || !whole ? m.caps.map((c) => capture(s, c)) : [s.slice(m.start, m.end)];

function range(s: string, i = 1, j = -1): [number, number] {
	const from = i < 0 ? Math.max(s.length + i + 1, 1) : Math.max(i, 1);
	const to = j < 0 ? s.length + j + 1 : Math.min(j, s.length);
	return [from - 1, to];
}

/** toFixed, but exact ties go to even as they do in C. */
function toFixed(x: number, places: number): string {
	const scaled = x * 10 ** places;
	const low = Math.floor(scaled);
	if (scaled - low === 0.5 && Number.isInteger(x * 2 ** (places + 1))) return ((low % 2 === 0 ? low : low + 1) / 10 ** places).toFixed(places);
	return x.toFixed(places);
}

function format(f: string, ...args: Value[]): string {
	let i = 0;
	return f.replace(/%([-+ #0]*)(\d*)(?:\.(\d*))?([a-zA-Z%*])/g, (_all, flags: string, width: string, prec: string | undefined, conv: string) => {
		if (conv === "%") return "%";
		const v = args[i++];
		const p = prec === undefined ? undefined : Number(prec || 0);
		let out: string;
		if (conv === "s") out = p === undefined ? str(v) : str(v).slice(0, p);
		else if (conv === "*") out = str(v);
		else if (conv === "q") out = `"${str(v).replace(/["\\\n]/g, (c) => (c === "\n" ? "\\\n" : `\\${c}`))}"`;
		else {
			const n = toNum(v);
			if (n === undefined) throw new Error(`invalid argument #${i + 1} to 'format' (number expected, got ${typeOf(v)})`);
			const abs = Math.abs(n);
			if (conv === "d" || conv === "i") out = String(Math.trunc(abs)).padStart(p ?? 0, "0");
			else if (conv === "u") out = String(Math.trunc(abs));
			else if (conv === "x") out = BigInt.asUintN(64, BigInt(Math.trunc(n))).toString(16).padStart(p ?? 0, "0");
			else if (conv === "X") out = BigInt.asUintN(64, BigInt(Math.trunc(n))).toString(16).toUpperCase().padStart(p ?? 0, "0");
			else if (conv === "o") out = Math.trunc(abs).toString(8);
			else if (conv === "c") return String.fromCharCode(n);
			else if (!Number.isFinite(n)) out = n !== n ? "nan" : "inf";
			else if (conv === "f") out = toFixed(abs, p ?? 6);
			else if (conv === "e") out = abs.toExponential(p ?? 6).replace(/e([+-])(\d)$/, "e$10$2");
			else if (conv === "g") {
				const digits = p === 0 ? 1 : p ?? 6;
				const exp = abs === 0 ? 0 : Math.floor(Math.log10(Number(abs.toPrecision(digits))));
				out = exp < -4 || exp >= digits
					? abs.toExponential(digits - 1).replace(/\.?0+e/, "e").replace(/e([+-])(\d)$/, "e$10$2")
					: abs.toFixed(Math.max(0, digits - 1 - exp)).replace(/(\.\d*?)0+$/, "$1").replace(/\.$/, "");
			} else throw new Error(`invalid conversion '%${conv}' to 'format'`);
			if (!["x", "X", "o"].includes(conv)) {
				const sign = n < 0 || Object.is(n, -0) ? "-" : flags.includes("+") ? "+" : flags.includes(" ") ? " " : "";
				if (flags.includes("0") && !flags.includes("-")) out = out.padStart(Number(width || 0) - sign.length, "0");
				out = sign + out;
			}
		}
		const w = Number(width || 0);
		return flags.includes("-") ? out.padEnd(w) : out.padStart(w, flags.includes("0") && conv !== "s" ? "0" : " ");
	});
}

function lib(entries: Record<string, Value>): Table {
	const t = new Table();
	for (const [k, v] of Object.entries(entries)) t.set(k, v);
	t.frozen = true;
	return t;
}

const stringLib = lib({
	len: (s: string) => s.length,
	sub: (s: string, i?: number, j?: number) => s.slice(...range(str(s), i, j)),
	upper: (s: string) => s.replace(/[a-z]+/g, (x) => x.toUpperCase()),
	lower: (s: string) => s.replace(/[A-Z]+/g, (x) => x.toLowerCase()),
	rep: (s: string, n: number, sep = "") => (n <= 0 ? "" : Array(n).fill(str(s)).join(sep)),
	reverse: (s: string) => [...s].reverse().join(""),
	byte: (s: string, i = 1, j = i) => {
		const [a, b] = range(s, i, j);
		return new Multi([...s.slice(a, b)].map((c) => c.charCodeAt(0)));
	},
	char: (...codes: number[]) => String.fromCharCode(...codes),
	format,
	split: (s: string, sep = ",") => new Table(sep === "" ? [...s] : s.split(sep)),
	find: (s: string, p: string, init = 1, plain?: boolean) => {
		const from = init < 0 ? Math.max(s.length + init, 0) : init - 1;
		if (from > s.length) return undefined;
		if (truthy(plain)) {
			const at = s.indexOf(p, from);
			return at < 0 ? undefined : new Multi([at + 1, at + p.length]);
		}
		const m = matchPattern(s, p, from);
		return m ? new Multi([m.start + 1, m.end, ...captures(s, m, false)]) : undefined;
	},
	match: (s: string, p: string, init = 1) => {
		const m = matchPattern(s, p, init < 0 ? Math.max(s.length + init, 0) : init - 1);
		return m ? new Multi(captures(s, m, true)) : undefined;
	},
	gmatch: (s: string, p: string) => {
		let at = 0;
		let lastEnd = -1;
		return () => {
			while (at <= s.length) {
				const m = matchPattern(s, p, at);
				if (!m) return undefined;
				at = m.end === m.start ? m.end + 1 : m.end;
				if (m.end === lastEnd && m.start === m.end) continue;
				lastEnd = m.end;
				return new Multi(captures(s, m, true));
			}
			return undefined;
		};
	},
	gsub: (s: string, p: string, repl: Value, max = Infinity) => {
		let out = "";
		let at = 0;
		let count = 0;
		while (count < max) {
			const m = p[0] === "^" && count ? null : matchPattern(s, p, at);
			if (!m) break;
			count++;
			const caps = captures(s, m, true);
			const whole = s.slice(m.start, m.end);
			let r: Value;
			if (typeof repl === "string") r = repl.replace(/%([0-9%])/g, (_a, d) => (d === "%" ? "%" : d === "0" ? whole : str(caps[Number(d) - 1])));
			else r = repl instanceof Table ? idx(repl, caps[0]) : one(sync(repl, ...caps));
			out += s.slice(at, m.start) + (truthy(r) ? str(r) : whole);
			at = m.end;
			if (m.end === m.start) {
				if (at < s.length) out += s[at];
				at++;
			}
			if (at > s.length) break;
		}
		return new Multi([out + s.slice(at), count]);
	},
});

// ---- the rest of the library ----

function sort(arr: Value[], less: Value): void {
	const before = less === undefined ? lt : (a: Value, b: Value) => truthy(one(sync(less, a, b)));
	arr.sort((a, b) => (before(a, b) ? -1 : before(b, a) ? 1 : 0));
}

const u32 = (n: Value) => {
	if (typeof n !== "number") throw new Error(`invalid argument (number expected, got ${typeOf(n)})`);
	return Number.isInteger(n) && Math.abs(n) < 2 ** 31 ? n >>> 0 : Number(BigInt.asUintN(32, BigInt(Math.trunc(n))));
};
const mask = (width: number) => (width >= 32 ? 0xffffffff : 2 ** width - 1);

/** xorshift128+ would do, but PCG is what Luau's math.random uses, so seeds match. */
class Pcg {
	private state = 0n;
	constructor(seed: number) {
		this.seed(seed);
	}
	seed(seed: number): void {
		this.state = 0n;
		this.next();
		this.state = BigInt.asUintN(64, this.state + BigInt(Math.trunc(seed)));
		this.next();
	}
	next(): number {
		const old = this.state;
		this.state = BigInt.asUintN(64, old * 6364136223846793005n + (105n | 1n));
		const shifted = Number(BigInt.asUintN(32, ((old >> 18n) ^ old) >> 27n));
		const rot = Number(old >> 59n);
		return ((shifted >>> rot) | (shifted << (-rot & 31))) >>> 0;
	}
	float(): number {
		const lo = this.next();
		const hi = this.next();
		return Number((BigInt(hi) << 32n) | BigInt(lo)) / 2 ** 64;
	}
	between(lo: number, hi: number): number {
		return lo + Number((BigInt(this.next()) * BigInt(hi - lo + 1)) >> 32n);
	}
}

const checkBounds = (b: Buffer, at: number, size: number) => {
	if (at < 0 || at + size > b.view.byteLength) throw new Error("buffer access out of bounds");
};

function bufferLib(): Table {
	const out: Record<string, Value> = {
		create: (size: number) => new Buffer(size),
		len: (b: Buffer) => b.view.byteLength,
		fromstring: (s: string) => {
			const b = new Buffer(s.length);
			for (let i = 0; i < s.length; i++) b.view.setUint8(i, s.charCodeAt(i));
			return b;
		},
		tostring: (b: Buffer) => Array.from(new Uint8Array(b.view.buffer), (c) => String.fromCharCode(c)).join(""),
		readstring: (b: Buffer, at: number, n: number) => {
			checkBounds(b, at, n);
			return Array.from(new Uint8Array(b.view.buffer, at, n), (c) => String.fromCharCode(c)).join("");
		},
		writestring: (b: Buffer, at: number, s: string, n = s.length) => {
			checkBounds(b, at, n);
			for (let i = 0; i < n; i++) b.view.setUint8(at + i, s.charCodeAt(i));
		},
		copy: (to: Buffer, at: number, from: Buffer, start = 0, n = from.view.byteLength - start) => {
			checkBounds(to, at, n);
			checkBounds(from, start, n);
			new Uint8Array(to.view.buffer).set(new Uint8Array(from.view.buffer, start, n).slice(), at);
		},
		fill: (b: Buffer, at: number, value: number, n = b.view.byteLength - at) => {
			checkBounds(b, at, n);
			new Uint8Array(b.view.buffer).fill(value, at, at + n);
		},
	};
	const kinds: [string, string, number][] = [
		["i8", "Int8", 1], ["u8", "Uint8", 1], ["i16", "Int16", 2], ["u16", "Uint16", 2],
		["i32", "Int32", 4], ["u32", "Uint32", 4], ["f32", "Float32", 4], ["f64", "Float64", 8],
	];
	for (const [name, js, size] of kinds) {
		const [getter, setter] = [`get${js}` as "getUint8", `set${js}` as "setUint8"];
		out[`read${name}`] = (b: Buffer, at: number) => {
			checkBounds(b, at, size);
			return (b.view[getter] as (at: number, little: boolean) => number)(at, true);
		};
		out[`write${name}`] = (b: Buffer, at: number, v: number) => {
			checkBounds(b, at, size);
			(b.view[setter] as (at: number, v: number, little: boolean) => void)(at, v, true);
		};
	}
	return lib(out);
}

const v3 = (f: (a: number) => number) => (v: Vector) => new Vector(f(v.x), f(v.y), f(v.z));
const dot = (a: Vector, b: Vector) => a.x * b.x + a.y * b.y + a.z * b.z;
const cross = (a: Vector, b: Vector) => new Vector(a.y * b.z - a.z * b.y, a.z * b.x - a.x * b.z, a.x * b.y - a.y * b.x);

export type Options = CompileOptions & {
	/** Where print goes. Text has been decoded back from bytes. */
	print?: (text: string) => void;
	/** Resolves `require`. Gets whatever the script passed. */
	require?: (what: Value) => Value;
	/** Extra globals. */
	globals?: Record<string, Value>;
	/** Loop iterations allowed when `guard` is on. */
	budget?: number;
	random?: number;
};

export class Runtime {
	readonly globals = new Table();
	private readonly options: Options;
	private readonly rng: Pcg;
	private fuel: number;
	private current: Coroutine | null = null;
	private readonly helpers: Record<string, Value>;

	constructor(options: Options = {}) {
		this.options = options;
		this.rng = new Pcg(options.random ?? Date.now());
		this.fuel = options.budget ?? 5_000_000;
		this.install();
		this.helpers = {
			G: this.globals, EMPTY, Multi, many, one, truthy, fn, method, field, idx, set, str, table, iter, runG, num,
			add, sub, mul, div, idiv, mod, pow, neg, concat, len, eq, lt, le, gt, ge,
			tick: () => {
				if (--this.fuel < 0) throw new Error("stopped: this ran for too long");
			},
		};
	}

	/** Compiles a chunk. `name` is what errors call it. */
	load(source: string, name = "script"): Fn {
		const { js } = compile(source, this.options);
		const id = `${name}.${++loads}.luau-js`;
		chunks.set(id, name);
		const names = Object.keys(this.helpers);
		const body = `const {${names.join(",")}}=R;${js}\n//# sourceURL=${id}`;
		return new Function("R", body)(this.helpers) as Fn;
	}

	/** Runs a chunk to the end and returns its first value, with Luau-style errors. */
	run(source: string, name = "script"): Value {
		try {
			return one(this.finish(this.load(source, name)()));
		} catch (e) {
			throw this.explain(e);
		}
	}

	/** Calls a Luau function from JS and returns its first value. */
	call(f: Value, ...args: Value[]): Value {
		return one(this.finish(fn(f, "")(...args)));
	}

	private finish(v: Value): Value {
		if (!isGenerator(v)) return v;
		const step = v.next();
		if (!step.done) throw new Error("attempt to yield from outside a coroutine");
		return step.value;
	}

	/** Puts `script:line:` in front of an error, as Luau does. */
	private where(e: Error): string {
		const hit = /([^\s(]+\.\d+\.luau-js):(\d+):\d+/.exec(e.stack ?? "");
		return hit && chunks.has(hit[1]) ? `${chunks.get(hit[1])}:${Number(hit[2]) - headerLines()}: ` : "";
	}

	explain(e: unknown): Error {
		if (e instanceof LuauError) return new Error(`${e.line}: ${e.message}`);
		return new Error(fromBytes(str(this.valueOf(e))));
	}

	private valueOf(e: unknown): Value {
		if (e instanceof Thrown) return e.value;
		if (e instanceof RangeError && /call stack/i.test(e.message)) return "stack overflow";
		if (e instanceof Error) return this.where(e) + toBytes(e.message);
		return String(e);
	}

	private install(): void {
		const g = this.globals;
		const put = (name: string, value: Value) => g.set(name, value);
		const rt = this;

		put("print", (...args: Value[]) => {
			this.options.print?.(fromBytes(args.map(str).join(" ")));
			return EMPTY;
		});
		put("type", (v: Value) => typeOf(v));
		put("typeof", (v: Value) => (v instanceof Table && typeof meta(v, "__type") === "string" ? meta(v, "__type") : typeOf(v)));
		put("tostring", (v: Value) => str(v));
		put("tonumber", (v: Value, base?: number) => {
			if (base === undefined || base === 10) return toNum(v);
			const n = parseInt(v, base);
			return Number.isNaN(n) ? undefined : n;
		});
		put("next", next);
		put("pairs", (t: Value) => {
			if (!(t instanceof Table)) throw new Error(`invalid argument #1 to 'pairs' (table expected, got ${typeOf(t)})`);
			return new Multi([next, t, undefined]);
		});
		put("ipairs", (t: Value) => new Multi([ipairsStep, t, 0]));
		put("select", (n: Value, ...rest: Value[]) => {
			if (n === "#") return rest.length;
			return new Multi(rest.slice(n < 0 ? rest.length + n : n - 1));
		});
		put("rawget", (t: Table, k: Value) => t.get(k));
		put("rawset", (t: Table, k: Value, v: Value) => (t.set(k, v), t));
		put("rawequal", (a: Value, b: Value) => a === b);
		put("rawlen", (t: Table | string) => (typeof t === "string" ? t.length : t.length()));
		put("setmetatable", (t: Table, mt: Table | undefined) => {
			if (meta(t, "__metatable") !== undefined) throw new Error("cannot change a protected metatable");
			t.mt = mt ?? null;
			return t;
		});
		put("getmetatable", (t: Value) => meta(t, "__metatable") ?? (t instanceof Table ? t.mt ?? undefined : undefined));
		put("assert", (...args: Value[]) => {
			if (!truthy(args[0])) throw args.length > 1 ? new Thrown(args[1]) : new Error("assertion failed!");
			return new Multi(args);
		});
		put("error", (value: Value, level = 1) => {
			if (typeof value !== "string" || level === 0) throw new Thrown(value);
			throw new Thrown(this.where(new Error()) + value);
		});
		const pcallG = function* (handler: Value, f: Value, args: Value[]): Generator<Value[], Value, Value[]> {
			const outer = rt.current;
			try {
				return new Multi([true, ...many(yield* runG(fn(f, "")(...args)))]);
			} catch (e) {
				if (e === KILL) throw e;
				rt.current = outer;
				const value = rt.valueOf(e);
				return new Multi([false, ...(handler === undefined ? [value] : many(sync(handler, value)))]);
			}
		};
		const protect = (handler: Value, f: Value, args: Value[]): Value => {
			try {
				const result = fn(f, "")(...args);
				if (isGenerator(result)) {
					// Generator mode: hand back a generator, so the body can yield through us.
					return pcallG(handler, () => result, []);
				}
				return new Multi([true, ...many(result)]);
			} catch (e) {
				const value = this.valueOf(e);
				return new Multi([false, ...(handler === undefined ? [value] : many(sync(handler, value)))]);
			}
		};
		put("pcall", (f: Value, ...args: Value[]) => protect(undefined, f, args));
		put("xpcall", (f: Value, handler: Value, ...args: Value[]) => protect(handler, f, args));
		put("require", (what: Value) => {
			if (!this.options.require) throw new Error("require isn't available here");
			return this.options.require(what);
		});
		put("_VERSION", "Luau");
		put("_G", new Table());
		put("string", stringLib);

		put("math", lib({
			pi: Math.PI, huge: Infinity,
			abs: Math.abs, acos: Math.acos, asin: Math.asin, atan: Math.atan, atan2: Math.atan2, ceil: Math.ceil, cos: Math.cos,
			cosh: Math.cosh, deg: (x: number) => (x * 180) / Math.PI, exp: Math.exp, floor: Math.floor, fmod: (a: number, b: number) => a % b,
			log: (x: number, base?: number) => (base === undefined ? Math.log(x) : base === 2 ? Math.log2(x) : base === 10 ? Math.log10(x) : Math.log(x) / Math.log(base)),
			log10: Math.log10, max: Math.max, min: Math.min, modf: (x: number) => new Multi([Math.trunc(x), x - Math.trunc(x)]),
			pow: Math.pow, rad: (x: number) => (x * Math.PI) / 180, sin: Math.sin, sinh: Math.sinh, sqrt: Math.sqrt, tan: Math.tan, tanh: Math.tanh,
			sign: (x: number) => (x > 0 ? 1 : x < 0 ? -1 : 0),
			round: (x: number) => (x < 0 ? -Math.round(-x) : Math.round(x)),
			clamp: (x: number, lo: number, hi: number) => {
				if (lo > hi) throw new Error("invalid argument #3 to 'clamp' (max must be greater than or equal to min)");
				return x < lo ? lo : x > hi ? hi : x;
			},
			lerp: (a: number, b: number, t: number) => (t === 1 ? b : a + (b - a) * t),
			map: (x: number, a: number, b: number, c: number, d: number) => c + ((x - a) * (d - c)) / (b - a),
			random: (lo?: number, hi?: number) => {
				if (lo === undefined) return this.rng.float();
				const [a, b] = hi === undefined ? [1, lo] : [lo, hi];
				if (a > b) throw new Error("invalid argument to 'random' (interval is empty)");
				return this.rng.between(a, b);
			},
			randomseed: (seed: number) => this.rng.seed(seed),
		}));

		const list = (t: Value, who: string): Value[] => {
			if (!(t instanceof Table)) throw new Error(`invalid argument #1 to '${who}' (table expected, got ${typeOf(t)})`);
			if (t.frozen) throw new Error("attempt to modify a readonly table");
			return t.arr;
		};
		put("table", lib({
			insert: (t: Table, ...rest: Value[]) => {
				const arr = list(t, "insert");
				if (rest.length === 1) t.set(arr.length + 1, rest[0]);
				else if (rest[0] === arr.length + 1) t.set(rest[0], rest[1]);
				else arr.splice(rest[0] - 1, 0, rest[1]);
				return EMPTY;
			},
			remove: (t: Table, at?: number) => {
				const arr = list(t, "remove");
				if (at === undefined || at === arr.length) return arr.pop();
				return at < 1 || at > arr.length ? undefined : arr.splice(at - 1, 1)[0];
			},
			concat: (t: Table, sep = "", i = 1, j = t.length()) => {
				const out: string[] = [];
				for (let k = i; k <= j; k++) {
					const v = t.get(k);
					if (typeof v !== "string" && typeof v !== "number") throw new Error(`invalid value (${typeOf(v)}) at index ${k} in table for 'concat'`);
					out.push(str(v));
				}
				return out.join(sep);
			},
			sort: (t: Table, less: Value) => (sort(list(t, "sort"), less), EMPTY),
			unpack: (t: Table, i = 1, j = t.length()) => {
				const out: Value[] = [];
				for (let k = i; k <= j; k++) out.push(t.get(k));
				return new Multi(out);
			},
			pack: (...args: Value[]) => {
				const t = table(args.slice());
				t.set("n", args.length);
				return t;
			},
			create: (n: number, v: Value) => new Table(v === undefined ? [] : Array(n).fill(v)),
			find: (t: Table, v: Value, init = 1) => {
				for (let i = init - 1; i < t.arr.length; i++) if (eq(t.arr[i], v)) return i + 1;
				return undefined;
			},
			clear: (t: Table) => {
				list(t, "clear").length = 0;
				t.hash = null;
				return EMPTY;
			},
			clone: (t: Table) => {
				const out = new Table(t.arr.slice());
				out.hash = t.hash && new Map(t.hash);
				out.mt = t.mt;
				return out;
			},
			freeze: (t: Table) => ((t.frozen = true), t),
			isfrozen: (t: Table) => t.frozen,
			move: (a: Table, f: number, e: number, t: number, b = a) => {
				if (t > f && t <= e && a === b) for (let i = e - f; i >= 0; i--) b.set(t + i, a.get(f + i));
				else for (let i = 0; i <= e - f; i++) b.set(t + i, a.get(f + i));
				return b;
			},
			maxn: (t: Table) => Math.max(0, ...[...t.entries()].map(([k]) => (typeof k === "number" ? k : 0))),
		}));
		put("unpack", (g.get("table") as Table).get("unpack"));

		put("bit32", lib({
			band: (...a: number[]) => a.reduce((x, y) => x & u32(y), -1) >>> 0,
			bor: (...a: number[]) => a.reduce((x, y) => x | u32(y), 0) >>> 0,
			bxor: (...a: number[]) => a.reduce((x, y) => x ^ u32(y), 0) >>> 0,
			bnot: (a: number) => ~u32(a) >>> 0,
			btest: (...a: number[]) => a.reduce((x, y) => x & u32(y), -1) !== 0,
			lshift: (a: number, n: number) => (n >= 32 ? 0 : (u32(a) << n) >>> 0),
			rshift: (a: number, n: number) => (n >= 32 ? 0 : u32(a) >>> n),
			arshift: (a: number, n: number) => ((u32(a) | 0) >> Math.min(n, 31)) >>> 0,
			lrotate: (a: number, n: number) => ((u32(a) << (n & 31)) | (u32(a) >>> (-n & 31))) >>> 0,
			rrotate: (a: number, n: number) => ((u32(a) >>> (n & 31)) | (u32(a) << (-n & 31))) >>> 0,
			extract: (a: number, at: number, width = 1) => ((u32(a) >>> at) & mask(width)) >>> 0,
			replace: (a: number, v: number, at: number, width = 1) => ((u32(a) & ~(mask(width) << at)) | ((u32(v) & mask(width)) << at)) >>> 0,
			countlz: (a: number) => Math.clz32(u32(a)),
			countrz: (a: number) => (u32(a) === 0 ? 32 : 31 - Math.clz32(u32(a) & -u32(a))),
			byteswap: (a: number) => (((u32(a) & 0xff) << 24) | ((u32(a) & 0xff00) << 8) | ((u32(a) >>> 8) & 0xff00) | (u32(a) >>> 24)) >>> 0,
		}));
		put("buffer", bufferLib());
		put("vector", lib({
			zero: new Vector(0, 0, 0), one: new Vector(1, 1, 1),
			create: (x: number, y: number, z = 0) => new Vector(x, y, z),
			magnitude: (v: Vector) => Math.fround(Math.sqrt(dot(v, v))),
			normalize: (v: Vector) => {
				const m = Math.sqrt(dot(v, v));
				return new Vector(v.x / m, v.y / m, v.z / m);
			},
			dot: (a: Vector, b: Vector) => Math.fround(dot(a, b)), cross,
			angle: (a: Vector, b: Vector) => {
				const c = cross(a, b);
				return Math.atan2(Math.sqrt(dot(c, c)), dot(a, b));
			},
			floor: v3(Math.floor), ceil: v3(Math.ceil), abs: v3(Math.abs), sign: v3(Math.sign),
			clamp: (v: Vector, a: Vector, b: Vector) => new Vector(Math.min(Math.max(v.x, a.x), b.x), Math.min(Math.max(v.y, a.y), b.y), Math.min(Math.max(v.z, a.z), b.z)),
			max: (a: Vector, ...r: Vector[]) => r.reduce((p, q) => new Vector(Math.max(p.x, q.x), Math.max(p.y, q.y), Math.max(p.z, q.z)), a),
			min: (a: Vector, ...r: Vector[]) => r.reduce((p, q) => new Vector(Math.min(p.x, q.x), Math.min(p.y, q.y), Math.min(p.z, q.z)), a),
			lerp: (a: Vector, b: Vector, t: number) => new Vector(a.x + (b.x - a.x) * t, a.y + (b.y - a.y) * t, a.z + (b.z - a.z) * t),
		}));
		const clock = () => (globalThis.performance ? performance.now() / 1000 : Date.now() / 1000);
		put("os", lib({ clock, time: () => Math.floor(Date.now() / 1000), date: () => new Date().toString() }));

		put("coroutine", this.coroutines());
		for (const [name, value] of Object.entries(this.options.globals ?? {})) put(name, value);
	}

	private resume(co: Coroutine, args: Value[]): Value[] {
		if (co.status !== "suspended") throw new Thrown(`cannot resume ${co.status === "dead" ? "dead" : "non-suspended"} coroutine`);
		const outer = this.current;
		if (outer) outer.status = "normal";
		this.current = co;
		co.status = "running";
		try {
			let step: IteratorResult<Value[], Value>;
			if (co.gen === null) {
				const started = fn(co.fn, "")(...args);
				if (!isGenerator(started)) {
					co.status = "dead";
					return many(started);
				}
				co.gen = started;
				step = started.next();
			} else step = co.gen.next(args);
			co.status = step.done ? "dead" : "suspended";
			return step.done ? many(step.value) : step.value;
		} catch (e) {
			co.status = "dead";
			throw e;
		} finally {
			this.current = outer;
			if (outer) outer.status = "running";
		}
	}

	private coroutines(): Table {
		const attempt = (co: Coroutine, args: Value[]): Value => {
			try {
				return new Multi([true, ...this.resume(co, args)]);
			} catch (e) {
				return new Multi([false, this.valueOf(e)]);
			}
		};
		return lib({
			create: (f: Fn) => new Coroutine(f),
			resume: (co: Coroutine, ...args: Value[]) => attempt(co, args),
			yield: function* (...args: Value[]): Generator<Value[], Value, Value[]> {
				return new Multi((yield args) ?? []);
			},
			wrap: (f: Fn) => {
				const co = new Coroutine(f);
				return (...args: Value[]) => new Multi(this.resume(co, args));
			},
			status: (co: Coroutine) => co.status,
			running: () => this.current ?? undefined,
			isyieldable: () => this.current !== null,
			close: (co: Coroutine) => {
				co.gen?.return(undefined);
				co.status = "dead";
				return true;
			},
		});
	}
}

/** A value thrown by `error`, which can be any Luau value. */
class Thrown {
	readonly value: Value;
	constructor(value: Value) {
		this.value = value;
	}
}
const KILL = Symbol("kill");
const chunks = new Map<string, string>();
let loads = 0;

// `new Function` puts its own header above the body, and how many lines that takes is up to
// the engine, so it's measured once.
let header: number | undefined;
function headerLines(): number {
	if (header === undefined) {
		try {
			new Function("throw new Error()\n//# sourceURL=luau-js-probe")();
		} catch (e) {
			const hit = /luau-js-probe:(\d+)/.exec((e as Error).stack ?? "");
			header = hit ? Number(hit[1]) - 1 : 2;
		}
	}
	return header!;
}

// ---- moving values across ----

export function toJs(v: Value): Value {
	if (v instanceof Table) {
		if (v.hash === null || v.hash.size === 0) return v.arr.map(toJs);
		return Object.fromEntries([...v.entries()].map(([k, x]) => [typeof k === "string" ? fromBytes(k) : String(k), toJs(x)]));
	}
	if (v instanceof Vector) return [v.x, v.y, v.z];
	return typeof v === "string" ? fromBytes(v) : v;
}

export function toLuau(v: Value): Value {
	if (v === null || v === undefined) return undefined;
	if (typeof v === "string") return toBytes(v);
	if (Array.isArray(v)) return new Table(v.map(toLuau));
	if (typeof v === "object" && Object.getPrototypeOf(v) === Object.prototype) {
		const t = new Table();
		for (const [k, x] of Object.entries(v)) t.set(k, toLuau(x));
		return t;
	}
	return v;
}

export { compile, LuauError };
