// Turns a parsed Luau chunk into JavaScript source.
//
// The output keeps every statement on the line it came from, so when something throws, the
// line number in the JS stack trace is the Luau line number and no source map is needed.
//
// Two modes. Normally functions become plain JS functions and run at full speed. If the
// source mentions coroutines, every function becomes a generator and every call a
// `yield*`, so a coroutine can suspend from any depth, including through pcall.
import { parse, type Expr, type Func, type Stat } from "./parser.ts";

type Local = { js: string; numeric: boolean };

const BINARY_HELPER: Record<string, string> = {
	"+": "add", "-": "sub", "*": "mul", "/": "div", "//": "idiv", "%": "mod", "^": "pow", "..": "concat",
};
const RAW_NUMERIC: Record<string, string> = { "+": "+", "-": "-", "*": "*", "/": "/" };

export type CompileOptions = {
	/** Stop runaway loops: throws after this many loop iterations. */
	guard?: boolean;
	/** Force generator mode on or off. By default it follows the source. */
	coroutines?: boolean;
};

class Compiler {
	private scopes: Map<string, Local>[] = [new Map()];
	private ids = 0;
	private line = 1;
	private temps: number[] = [0];
	private varargs: boolean[] = [true];
	private untils: (Expr | null)[] = [];
	private out = "";
	private readonly gen: boolean;
	private readonly guard: boolean;

	constructor(gen: boolean, guard: boolean) {
		this.gen = gen;
		this.guard = guard;
	}

	// ---- scopes ----

	private define(name: string, numeric = false): string {
		const js = `${name}$${++this.ids}`;
		this.scopes[this.scopes.length - 1].set(name, { js, numeric });
		return js;
	}

	private find(name: string): Local | undefined {
		for (let i = this.scopes.length - 1; i >= 0; i--) {
			const local = this.scopes[i].get(name);
			if (local) return local;
		}
		return undefined;
	}

	private temp(): string {
		return `$${++this.temps[this.temps.length - 1]}`;
	}

	private emit(js: string, line?: number): void {
		if (line !== undefined) this.at(line);
		this.out += js;
	}

	private at(line: number): void {
		while (this.line < line) {
			this.out += "\n";
			this.line++;
		}
	}

	// ---- statements ----

	private block(body: Stat[]): void {
		this.scopes.push(new Map());
		for (const stat of body) this.stat(stat);
		this.scopes.pop();
	}

	private values(names: string[], values: Expr[]): string {
		// `local a, b = f()` and friends: only the last expression can stretch.
		if (values.length === 0) return names.map((n) => `${n}=undefined`).join(",");
		const last = values[values.length - 1];
		if (values.length < names.length && this.multi(last)) {
			const fixed = values.slice(0, -1).map((v, i) => `${names[i]}=${this.expr(v)}`);
			const rest = names.slice(values.length - 1);
			return [...fixed, `[${rest.join(",")}]=${this.list(last)}`].join(",");
		}
		const parts = names.map((n, i) => `${n}=${i < values.length ? this.expr(values[i]) : "undefined"}`);
		for (let i = names.length; i < values.length; i++) parts.push(`${this.temp()}=${this.expr(values[i])}`);
		return parts.join(",");
	}

	private stat(s: Stat): void {
		this.at(s.line);
		switch (s.k) {
			case "local": {
				if (s.values.length > s.names.length) {
					// Extra values are still evaluated, for their side effects.
					const kept = s.values.slice(0, s.names.length).map((v) => this.expr(v));
					const extra = s.values.slice(s.names.length).map((v) => this.expr(v));
					const names = s.names.map((n) => this.define(n));
					this.emit(`let ${names.map((n, i) => `${n}=${kept[i]}`).join(",")};${extra.join(";")};`);
					return;
				}
				// Values are compiled before the names exist, so `local x = x` sees the outer x.
				const targets = s.names.map(() => `@${++this.ids}@`);
				let js = this.values(targets, s.values);
				s.names.forEach((n, i) => (js = js.split(targets[i]).join(this.define(n))));
				this.emit(`let ${js};`);
				return;
			}
			case "localfn": {
				const name = this.define(s.name);
				this.emit(`let ${name}=`);
				this.func(s.fn);
				this.emit(";");
				return;
			}
			case "assign":
				if (s.targets.length === 1 && s.values.length === 1) {
					this.assign(s.targets[0], () => this.exprTo(s.values[0]));
					return;
				}
				this.multiAssign(s.targets, s.values);
				return;
			case "compound": {
				const value: Expr = { k: "bin", op: s.op, a: s.target, b: s.value, line: s.line };
				if (s.target.k === "index") {
					// Object and key are evaluated once.
					const [o, key] = [this.temp(), this.temp()];
					this.emit(`${o}=${this.expr(s.target.obj)};${key}=${this.expr(s.target.key)};`);
					const old = `idx(${o},${key})`;
					this.emit(`set(${o},${key},${BINARY_HELPER[s.op]}(${old},${this.expr(s.value)}));`);
					return;
				}
				this.assign(s.target, () => this.exprTo(value));
				return;
			}
			case "callstat":
				this.emit(`${this.call(s.call)};`);
				return;
			case "do":
				this.emit("{");
				this.block(s.body);
				this.emit("}");
				return;
			case "while":
				this.emit(`while(${this.cond(s.cond)}){${this.tick()}`);
				this.loop(s.body, null);
				this.emit("}");
				return;
			case "repeat": {
				this.emit(`while(true){${this.tick()}`);
				this.scopes.push(new Map());
				this.untils.push(s.cond);
				for (const stat of s.body) this.stat(stat);
				this.untils.pop();
				const last = s.body[s.body.length - 1];
				if (!last || !["return", "break", "continue"].includes(last.k)) this.emit(`if(${this.cond(s.cond)})break;`);
				this.scopes.pop();
				this.emit("}");
				return;
			}
			case "if":
				s.clauses.forEach((clause, i) => {
					this.emit(`${i ? "else " : ""}if(${this.cond(clause.cond)}){`);
					this.block(clause.body);
					this.emit("}");
				});
				if (s.otherwise) {
					this.emit("else{");
					this.block(s.otherwise);
					this.emit("}");
				}
				return;
			case "fornum": {
				const [from, to] = [this.expr(s.from), this.expr(s.to)];
				const i = `i$${++this.ids}`;
				const step = s.step ? this.constant(s.step) : 1;
				let head: string;
				if (step !== null) {
					const to$ = `t$${this.ids}`;
					head = `for(let ${i}=num(${from},"initial"),${to$}=num(${to},"limit");${i}${step >= 0 ? "<=" : ">="}${to$};${i}+=${step}){`;
				} else {
					const [to$, by$] = [`t$${this.ids}`, `s$${this.ids}`];
					head = `for(let ${i}=num(${from},"initial"),${to$}=num(${to},"limit"),${by$}=num(${this.expr(s.step!)},"step");${by$}>0?${i}<=${to$}:${i}>=${to$};${i}+=${by$}){`;
				}
				this.scopes.push(new Map());
				const name = this.define(s.name, !assigns(s.body, s.name));
				this.emit(`${head}let ${name}=${i};${this.tick()}`);
				this.loop(s.body, null);
				this.scopes.pop();
				this.emit("}");
				return;
			}
			case "forin": {
				const it = `it$${++this.ids}`;
				const source = this.args(s.exprs);
				this.scopes.push(new Map());
				const names = s.names.map((n) => this.define(n));
				const next = this.gen ? `yield* ${it}.nextG()` : `${it}.next()`;
				const extra = names.slice(2).map((n, i) => `,${n}=${it}.rest(${i})`).join("");
				this.emit(`const ${it}=iter([${source}]);while(${next}){let ${names[0]}=${it}.k${names[1] ? `,${names[1]}=${it}.v` : ""}${extra};${this.tick()}`);
				this.loop(s.body, null);
				this.scopes.pop();
				this.emit("}");
				return;
			}
			case "return":
				if (s.values.length === 0) this.emit("return EMPTY;");
				else if (s.values.length === 1 && s.values[0].k === "func") {
					this.emit("return ");
					this.func(s.values[0].fn);
					this.emit(";");
				} else if (s.values.length === 1 && s.values[0].k !== "varargs") {
					// A lone call is passed straight through, however many values it returns.
					const only = s.values[0];
					this.emit(`return ${only.k === "call" || only.k === "method" ? this.call(only) : this.expr(only)};`);
				} else this.emit(`return new Multi([${this.args(s.values)}]);`);
				return;
			case "break":
				this.emit("break;");
				return;
			case "continue": {
				const until = this.untils[this.untils.length - 1];
				this.emit(until ? `{if(${this.cond(until)})break;continue;}` : "continue;");
				return;
			}
		}
	}

	private loop(body: Stat[], until: Expr | null): void {
		this.untils.push(until);
		this.block(body);
		this.untils.pop();
	}

	private tick(): string {
		return this.guard ? "tick();" : "";
	}

	private exprTo(e: Expr): void {
		if (e.k === "func") this.func(e.fn);
		else this.emit(this.expr(e));
	}

	private assign(target: Expr, value: () => void): void {
		if (target.k === "name") {
			const local = this.find(target.name);
			if (local) {
				this.emit(`${local.js}=`);
				value();
				this.emit(";");
			} else {
				this.emit(`G.set(${JSON.stringify(target.name)},`);
				value();
				this.emit(");");
			}
			return;
		}
		if (target.k !== "index") throw new Error("bad assignment target");
		this.emit(`set(${this.expr(target.obj)},${this.expr(target.key)},`);
		value();
		this.emit(");");
	}

	private multiAssign(targets: Expr[], values: Expr[]): void {
		// Everything on the left is evaluated, then everything on the right, then assigned.
		const places = targets.map((t) => {
			if (t.k !== "index") return null;
			const [o, key] = [this.temp(), this.temp()];
			this.emit(`${o}=${this.expr(t.obj)};${key}=${this.expr(t.key)};`);
			return [o, key];
		});
		const temps = targets.map(() => this.temp());
		this.emit(`${this.values(temps, values)};`);
		targets.forEach((t, i) => {
			const place = places[i];
			if (place) this.emit(`set(${place[0]},${place[1]},${temps[i]});`);
			else this.assign(t, () => this.emit(temps[i]));
		});
	}

	// ---- functions ----

	// Functions are the one expression that spans lines, so they are written straight to the
	// output. Everywhere else an expression is a string on the current line.
	private func(fn: Func): void {
		this.scopes.push(new Map());
		const params = fn.params.map((p) => this.define(p));
		if (fn.vararg) params.push("...va");
		this.temps.push(0);
		this.varargs.push(fn.vararg);
		const outer = this.untils;
		this.untils = [];
		const label = fn.name.replace(/[^A-Za-z0-9_]/g, "_").replace(/^(?=\d)/, "_");
		this.emit(`function${this.gen ? "*" : ""} ${label ? `${label}$f` : ""}(${params.join(",")}){`);
		const hole = this.out.length;
		this.block(fn.body);
		this.at(fn.endLine);
		const count = this.temps.pop()!;
		if (count) {
			const list = Array.from({ length: count }, (_, i) => `$${i + 1}`).join(",");
			this.out = `${this.out.slice(0, hole)}let ${list};${this.out.slice(hole)}`;
		}
		const last = fn.body[fn.body.length - 1];
		this.emit(last?.k === "return" ? "}" : "return EMPTY;}");
		this.untils = outer;
		this.varargs.pop();
		this.scopes.pop();
	}

	private funcExpr(fn: Func): string {
		// Compile into a scratch buffer, so the caller can place the text itself. Line
		// breaks inside are kept, which is what keeps later lines in step.
		const saved = this.out;
		this.out = "";
		this.func(fn);
		const js = this.out;
		this.out = saved;
		return js;
	}

	// ---- expressions ----

	private multi(e: Expr): boolean {
		return e.k === "call" || e.k === "method" || e.k === "varargs";
	}

	/** An expression that may give several values, as a JS array. */
	private list(e: Expr): string {
		if (e.k === "varargs") return this.vararg();
		return `many(${this.call(e)})`;
	}

	private vararg(): string {
		if (!this.varargs[this.varargs.length - 1]) throw new Error("Cannot use '...' outside of a vararg function");
		return "va";
	}

	/** A comma-separated argument list where the last expression can stretch. */
	private args(list: Expr[]): string {
		return list.map((e, i) => (i === list.length - 1 && this.multi(e) ? `...${this.list(e)}` : this.expr(e))).join(",");
	}

	private call(e: Expr): string {
		const pass = this.gen ? "yield* runG" : "";
		if (e.k === "method") {
			const o = this.temp();
			const args = this.args(e.args);
			const fn = `method(${o}=${this.expr(e.obj)},${JSON.stringify(e.name)})`;
			const list = args ? `${o},${args}` : o;
			// In generator mode a nested call could reuse the temp after a yield, but temps are
			// never recycled inside a function, so this is safe.
			return this.gen ? `(${pass}(${fn}(${list})))` : `${fn}(${list})`;
		}
		if (e.k !== "call") throw new Error("not a call");
		const label = JSON.stringify(describe(e.fn));
		const target = e.fn.k === "name" && this.find(e.fn.name) ? this.find(e.fn.name)!.js : this.expr(e.fn);
		const js = `fn(${target},${label})(${this.args(e.args)})`;
		return this.gen ? `(${pass}(${js}))` : js;
	}

	private constant(e: Expr): number | null {
		if (e.k === "num") return e.value;
		if (e.k === "un" && e.op === "-" && e.a.k === "num") return -e.a.value;
		return null;
	}

	private numeric(e: Expr): boolean {
		switch (e.k) {
			case "num": return true;
			case "paren": return this.numeric(e.e);
			case "name": return this.find(e.name)?.numeric ?? false;
			case "un": return e.op === "-" && this.numeric(e.a);
			case "bin": return e.op in BINARY_HELPER && e.op !== ".." && this.numeric(e.a) && this.numeric(e.b);
			default: return false;
		}
	}

	private isBoolean(e: Expr): boolean {
		if (e.k === "paren") return this.isBoolean(e.e);
		return e.k === "bool" || (e.k === "un" && e.op === "not") || (e.k === "bin" && ["==", "~=", "<", ">", "<=", ">="].includes(e.op));
	}

	/** An expression as a JS condition, following Luau's rule that only nil and false fail. */
	private cond(e: Expr): string {
		if (e.k === "paren") return this.cond(e.e);
		if (e.k === "bin" && (e.op === "and" || e.op === "or")) {
			return `(${this.cond(e.a)}${e.op === "and" ? "&&" : "||"}${this.cond(e.b)})`;
		}
		if (e.k === "un" && e.op === "not") return `!${this.cond(e.a)}`;
		return this.isBoolean(e) ? this.expr(e) : `truthy(${this.expr(e)})`;
	}

	private expr(e: Expr): string {
		switch (e.k) {
			case "nil": return "undefined";
			case "bool": return String(e.value);
			case "num": return Object.is(e.value, Infinity) ? "Infinity" : String(e.value);
			case "str": return JSON.stringify(e.value);
			case "interp":
				return `(${e.parts.map((p, i) => JSON.stringify(p) + (i < e.exprs.length ? `+str(${this.expr(e.exprs[i])})` : "")).join("+")})`;
			case "varargs": return `${this.vararg()}[0]`;
			case "func": return this.funcExpr(e.fn);
			case "paren": return `(${this.expr(e.e)})`;
			case "name": {
				const local = this.find(e.name);
				return local ? local.js : `G.get(${JSON.stringify(e.name)})`;
			}
			case "index":
				if (e.key.k === "str") return `field(${this.expr(e.obj)},${JSON.stringify(e.key.value)},${JSON.stringify(describe(e.obj))})`;
				return `idx(${this.expr(e.obj)},${this.expr(e.key)},${JSON.stringify(describe(e.obj))})`;
			case "call":
			case "method":
				return `one(${this.call(e)})`;
			case "un": {
				if (e.op === "not") return `(!${this.cond(e.a)})`;
				if (e.op === "-") return this.numeric(e.a) ? `(-${this.expr(e.a)})` : `neg(${this.expr(e.a)})`;
				return `len(${this.expr(e.a)})`;
			}
			case "ifelse":
				return `(${e.clauses.map((c) => `${this.cond(c.cond)}?${this.expr(c.value)}:`).join("")}${this.expr(e.otherwise)})`;
			case "bin": return this.binary(e);
			case "table": {
				const list = e.items.filter((i) => !i.key);
				const keyed = e.items.filter((i) => i.key);
				// Items are evaluated in source order when it could matter (both kinds present is
				// rare and constant in practice), array part first.
				const array = `[${this.args(list.map((i) => i.value))}]`;
				const pairs = keyed.map((i) => `${this.expr(i.key!)},${this.expr(i.value)}`).join(",");
				return `table(${array}${pairs ? `,[${pairs}]` : ""})`;
			}
		}
	}

	private binary(e: Extract<Expr, { k: "bin" }>): string {
		const { op } = e;
		if (op === "and" || op === "or") {
			const t = this.temp();
			const test = `truthy(${t}=${this.expr(e.a)})`;
			return op === "and" ? `(${test}?${this.expr(e.b)}:${t})` : `(${test}?${t}:${this.expr(e.b)})`;
		}
		const [a, b] = [this.expr(e.a), this.expr(e.b)];
		const raw = this.numeric(e.a) && this.numeric(e.b);
		if (op === "==" || op === "~=") {
			const simple = [e.a, e.b].some((x) => ["nil", "bool", "num", "str"].includes(x.k));
			if (simple) return `(${a}${op === "==" ? "===" : "!=="}${b})`;
			return op === "==" ? `eq(${a},${b})` : `(!eq(${a},${b}))`;
		}
		if (op === "<" || op === "<=") return raw ? `(${a}${op}${b})` : `${op === "<" ? "lt" : "le"}(${a},${b})`;
		if (op === ">" || op === ">=") return raw ? `(${a}${op}${b})` : `${op === ">" ? "gt" : "ge"}(${a},${b})`;
		if (raw && op in RAW_NUMERIC) return `(${a}${RAW_NUMERIC[op]}${b})`;
		return `${BINARY_HELPER[op]}(${a},${b})`;
	}

	compile(chunk: Func): string {
		// Destructured on the first line, so generated line N is source line N.
		this.out = "";
		this.emit(`return function${this.gen ? "*" : ""} main$f(...va){`);
		const hole = this.out.length;
		this.block(chunk.body);
		const count = this.temps[0];
		const list = Array.from({ length: count }, (_, i) => `$${i + 1}`).join(",");
		if (count) this.out = `${this.out.slice(0, hole)}let ${list};${this.out.slice(hole)}`;
		return `${this.out}\nreturn EMPTY;}`;
	}
}

function describe(e: Expr): string {
	if (e.k === "name") return e.name;
	if (e.k === "index" && e.key.k === "str") return e.key.value;
	return "";
}

function assigns(body: Stat[], name: string): boolean {
	// Conservative: any assignment to a variable of this name, at any depth.
	let found = false;
	JSON.stringify(body, (_key, value) => {
		if (value && typeof value === "object") {
			if (value.k === "assign" && value.targets.some((t: Expr) => t.k === "name" && t.name === name)) found = true;
			if (value.k === "compound" && value.target.k === "name" && value.target.name === name) found = true;
		}
		return value;
	});
	return found;
}

export function compile(source: string, options: CompileOptions = {}): { js: string; coroutines: boolean } {
	const coroutines = options.coroutines ?? /\b(coroutine|task)\s*\./.test(source);
	const js = new Compiler(coroutines, options.guard ?? false).compile(parse(source));
	return { js, coroutines };
}
