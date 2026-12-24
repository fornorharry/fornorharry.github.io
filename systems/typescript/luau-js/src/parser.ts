// Luau lexer and parser.
//
// Source comes in as a normal JS string and is turned into a byte string first (one char
// per UTF-8 byte), because that is what Luau strings are: `#"é"` is 2, not 1.
//
// Types are parsed properly, so a syntax error inside an annotation is still an error,
// and then thrown away. Nothing here checks them.

export class LuauError extends Error {
	readonly line: number;
	constructor(message: string, line: number) {
		super(message);
		this.name = "LuauError";
		this.line = line;
	}
}

export type Expr =
	| { k: "nil"; line: number }
	| { k: "bool"; value: boolean; line: number }
	| { k: "num"; value: number; line: number }
	| { k: "str"; value: string; line: number }
	| { k: "interp"; parts: string[]; exprs: Expr[]; line: number }
	| { k: "varargs"; line: number }
	| { k: "func"; fn: Func; line: number }
	| { k: "name"; name: string; line: number }
	| { k: "index"; obj: Expr; key: Expr; line: number }
	| { k: "call"; fn: Expr; args: Expr[]; line: number }
	| { k: "method"; obj: Expr; name: string; args: Expr[]; line: number }
	| { k: "bin"; op: string; a: Expr; b: Expr; line: number }
	| { k: "un"; op: string; a: Expr; line: number }
	| { k: "ifelse"; clauses: { cond: Expr; value: Expr }[]; otherwise: Expr; line: number }
	| { k: "paren"; e: Expr; line: number }
	| { k: "table"; items: TableItem[]; line: number };

export type TableItem = { key: Expr | null; value: Expr };
export type Func = { params: string[]; vararg: boolean; body: Stat[]; name: string; endLine: number };

export type Stat =
	| { k: "local"; names: string[]; values: Expr[]; line: number }
	| { k: "localfn"; name: string; fn: Func; line: number }
	| { k: "assign"; targets: Expr[]; values: Expr[]; line: number }
	| { k: "compound"; target: Expr; op: string; value: Expr; line: number }
	| { k: "callstat"; call: Expr; line: number }
	| { k: "do"; body: Stat[]; line: number }
	| { k: "while"; cond: Expr; body: Stat[]; line: number }
	| { k: "repeat"; body: Stat[]; cond: Expr; line: number }
	| { k: "if"; clauses: { cond: Expr; body: Stat[] }[]; otherwise: Stat[] | null; line: number }
	| { k: "fornum"; name: string; from: Expr; to: Expr; step: Expr | null; body: Stat[]; line: number }
	| { k: "forin"; names: string[]; exprs: Expr[]; body: Stat[]; line: number }
	| { k: "return"; values: Expr[]; line: number }
	| { k: "break"; line: number }
	| { k: "continue"; line: number };

type Token = {
	t: "name" | "kw" | "num" | "str" | "interp" | "op" | "eof";
	v: string;
	n: number;
	line: number;
	parts?: string[];
	exprs?: Expr[];
};

const KEYWORDS = new Set(
	"and break do else elseif end false for function if in local nil not or repeat return then true until while".split(" "),
);
const OPS3 = ["...", "..=", "//="];
const OPS2 = ["==", "~=", "<=", ">=", "..", "//", "::", "->", "+=", "-=", "*=", "/=", "%=", "^="];
const COMPOUND = new Set(["+=", "-=", "*=", "/=", "//=", "%=", "^=", "..="]);

export function toBytes(text: string): string {
	if (!/[^\x00-\x7f]/.test(text)) return text;
	let out = "";
	for (const byte of new TextEncoder().encode(text)) out += String.fromCharCode(byte);
	return out;
}

export function fromBytes(bytes: string): string {
	if (!/[^\x00-\x7f]/.test(bytes)) return bytes;
	return new TextDecoder().decode(Uint8Array.from(bytes, (c) => c.charCodeAt(0)));
}

function utf8(code: number): string {
	return toBytes(String.fromCodePoint(code));
}

const isDigit = (c: string) => c >= "0" && c <= "9";
const isHex = (c: string) => /^[0-9a-fA-F]$/.test(c);
const isStart = (c: string) => (c >= "a" && c <= "z") || (c >= "A" && c <= "Z") || c === "_";
const isName = (c: string) => isStart(c) || isDigit(c);

class Lexer {
	pos = 0;
	line = 1;
	readonly src: string;

	constructor(src: string, pos = 0, line = 1) {
		this.src = src;
		this.pos = pos;
		this.line = line;
		if (pos === 0 && src.startsWith("#!")) while (this.pos < src.length && src[this.pos] !== "\n") this.pos++;
	}

	fail(message: string): never {
		throw new LuauError(message, this.line);
	}

	// `[[`, `[=[` and so on. Returns the level, or -1 if this isn't a long bracket.
	private longLevel(): number {
		let p = this.pos + 1;
		while (this.src[p] === "=") p++;
		return this.src[p] === "[" ? p - this.pos - 1 : -1;
	}

	private longString(level: number): string {
		const opened = this.line;
		this.pos += level + 2;
		if (this.src[this.pos] === "\r") this.pos++;
		if (this.src[this.pos] === "\n") {
			this.pos++;
			this.line++;
		}
		const close = "]" + "=".repeat(level) + "]";
		const end = this.src.indexOf(close, this.pos);
		if (end < 0) throw new LuauError("Unfinished long string or comment", opened);
		const text = this.src.slice(this.pos, end);
		for (const c of text) if (c === "\n") this.line++;
		this.pos = end + close.length;
		return text.replace(/\r\n/g, "\n");
	}

	private skip(): void {
		const { src } = this;
		for (;;) {
			const c = src[this.pos];
			if (c === "\n") {
				this.line++;
				this.pos++;
			} else if (c === " " || c === "\t" || c === "\r") {
				this.pos++;
			} else if (c === "-" && src[this.pos + 1] === "-") {
				this.pos += 2;
				const level = src[this.pos] === "[" ? this.longLevel() : -1;
				if (level >= 0) this.longString(level);
				else while (this.pos < src.length && src[this.pos] !== "\n") this.pos++;
			} else {
				return;
			}
		}
	}

	private escape(): string {
		const { src } = this;
		const c = src[this.pos++];
		const simple: Record<string, string> = {
			a: "\x07", b: "\b", f: "\f", n: "\n", r: "\r", t: "\t", v: "\v",
		};
		if (c in simple) return simple[c];
		if (c === "x") {
			const hex = src.slice(this.pos, this.pos + 2);
			if (!/^[0-9a-fA-F]{2}$/.test(hex)) this.fail("Malformed \\x escape");
			this.pos += 2;
			return String.fromCharCode(parseInt(hex, 16));
		}
		if (c === "z") {
			while (/\s/.test(src[this.pos] ?? "")) if (src[this.pos++] === "\n") this.line++;
			return "";
		}
		if (c === "u") {
			const end = src.indexOf("}", this.pos);
			const code = src[this.pos] === "{" && end > 0 ? parseInt(src.slice(this.pos + 1, end), 16) : NaN;
			if (!(code <= 0x10ffff)) this.fail("Malformed \\u escape");
			this.pos = end + 1;
			return utf8(code);
		}
		if (c === "\n") {
			this.line++;
			return "\n";
		}
		if (c !== undefined && isDigit(c)) {
			let digits = c;
			while (digits.length < 3 && isDigit(src[this.pos] ?? "")) digits += src[this.pos++];
			const code = Number(digits);
			if (code > 255) this.fail("Decimal escape too large");
			return String.fromCharCode(code);
		}
		return c;
	}

	private quoted(quote: string): string {
		let out = "";
		this.pos++;
		for (;;) {
			const c = this.src[this.pos];
			if (c === undefined || c === "\n") this.fail("Unfinished string");
			this.pos++;
			if (c === quote) return out;
			out += c === "\\" ? this.escape() : c;
		}
	}

	// `text {expr} text`. The expressions are parsed on the spot by a nested parser that
	// shares this lexer's position.
	private interpolated(line: number): Token {
		const parts = [""];
		const exprs: Expr[] = [];
		this.pos++;
		for (;;) {
			const c = this.src[this.pos];
			if (c === undefined) this.fail("Unfinished interpolated string");
			if (c === "`") {
				this.pos++;
				return { t: "interp", v: "`", n: 0, line, parts, exprs };
			}
			if (c === "{") {
				if (this.src[this.pos + 1] === "{") this.fail("Double braces are not allowed in interpolated strings, use \\{");
				this.pos++;
				const inner = new Parser(this.src, this.pos, this.line);
				exprs.push(inner.expr());
				if (inner.tok.v !== "}" || inner.tok.t !== "op") inner.unexpected("'}'");
				// The nested lexer stopped right after its '}'.
				this.pos = inner.lex.pos;
				this.line = inner.lex.line;
				parts.push("");
				continue;
			}
			this.pos++;
			if (c === "\n") this.line++;
			parts[parts.length - 1] += c === "\\" ? this.escape() : c;
		}
	}

	private number(line: number): Token {
		const { src } = this;
		const start = this.pos;
		const lead = src.slice(start, start + 2).toLowerCase();
		if (lead === "0x" || lead === "0b") {
			this.pos += 2;
			while (isHex(src[this.pos] ?? "") || src[this.pos] === "_") this.pos++;
			const digits = src.slice(start + 2, this.pos).replace(/_/g, "");
			const n = parseInt(digits, lead === "0x" ? 16 : 2);
			if (Number.isNaN(n) || (lead === "0b" && /[^01]/.test(digits))) this.fail("Malformed number");
			return { t: "num", v: digits, n, line };
		}
		while (/[0-9_.]/.test(src[this.pos] ?? "")) this.pos++;
		if (/[eE]/.test(src[this.pos] ?? "")) {
			this.pos++;
			if (/[+-]/.test(src[this.pos] ?? "")) this.pos++;
			while (/[0-9_]/.test(src[this.pos] ?? "")) this.pos++;
		}
		const text = src.slice(start, this.pos).replace(/_/g, "");
		const n = Number(text);
		if (Number.isNaN(n) || isStart(src[this.pos] ?? "")) this.fail("Malformed number");
		return { t: "num", v: text, n, line };
	}

	next(): Token {
		this.skip();
		const { src, line } = this;
		const c = src[this.pos];
		if (c === undefined) return { t: "eof", v: "<eof>", n: 0, line };
		if (isStart(c)) {
			const start = this.pos;
			while (isName(src[this.pos] ?? "")) this.pos++;
			const v = src.slice(start, this.pos);
			return { t: KEYWORDS.has(v) ? "kw" : "name", v, n: 0, line };
		}
		if (isDigit(c) || (c === "." && isDigit(src[this.pos + 1] ?? ""))) return this.number(line);
		if (c === '"' || c === "'") return { t: "str", v: this.quoted(c), n: 0, line };
		if (c === "`") return this.interpolated(line);
		if (c === "[") {
			const level = this.longLevel();
			if (level >= 0) return { t: "str", v: this.longString(level), n: 0, line };
		}
		for (const [size, list] of [[3, OPS3], [2, OPS2]] as const) {
			const op = src.slice(this.pos, this.pos + size);
			if (list.includes(op)) {
				this.pos += size;
				return { t: "op", v: op, n: 0, line };
			}
		}
		if (!"+-*/%^#<>=(){}[];:,.|&?@".includes(c)) this.fail(`Unexpected character '${c}'`);
		this.pos++;
		return { t: "op", v: c, n: 0, line };
	}
}

// Left and right binding power. `..` and `^` are right-associative.
const BINARY: Record<string, [number, number]> = {
	or: [1, 1], and: [2, 2],
	"<": [3, 3], ">": [3, 3], "<=": [3, 3], ">=": [3, 3], "~=": [3, 3], "==": [3, 3],
	"..": [5, 4], "+": [6, 6], "-": [6, 6],
	"*": [7, 7], "/": [7, 7], "//": [7, 7], "%": [7, 7],
	"^": [10, 9],
};
const UNARY_POWER = 8;

export class Parser {
	lex: Lexer;
	tok: Token;
	private ahead: Token | null = null;
	private aheadFrom: { pos: number; line: number } | null = null;

	constructor(src: string, pos = 0, line = 1) {
		this.lex = new Lexer(src, pos, line);
		this.tok = this.lex.next();
	}

	unexpected(wanted: string): never {
		const got = this.tok.t === "eof" ? "<eof>" : `'${fromBytes(this.tok.v)}'`;
		throw new LuauError(`Expected ${wanted}, got ${got}`, this.tok.line);
	}

	private advance(): Token {
		const old = this.tok;
		if (this.ahead) {
			this.tok = this.ahead;
			this.ahead = null;
		} else {
			this.tok = this.lex.next();
		}
		return old;
	}

	private peek(): Token {
		if (!this.ahead) this.ahead = this.lex.next();
		return this.ahead;
	}

	private is(v: string): boolean {
		return (this.tok.t === "op" || this.tok.t === "kw") && this.tok.v === v;
	}

	private accept(v: string): boolean {
		if (!this.is(v)) return false;
		this.advance();
		return true;
	}

	private expect(v: string, opened?: Token): Token {
		if (!this.is(v)) this.unexpected(opened ? `'${v}' (to close '${opened.v}' at line ${opened.line})` : `'${v}'`);
		return this.advance();
	}

	private name(): string {
		if (this.tok.t !== "name") this.unexpected("identifier");
		return this.advance().v;
	}

	// ---- statements ----

	chunk(): Func {
		const body = this.block();
		if (this.tok.t !== "eof") this.unexpected("<eof>");
		return { params: [], vararg: true, body, name: "main", endLine: this.tok.line };
	}

	private blockEnds(): boolean {
		return this.tok.t === "eof" || (this.tok.t === "kw" && ["end", "else", "elseif", "until"].includes(this.tok.v));
	}

	private block(): Stat[] {
		const out: Stat[] = [];
		while (!this.blockEnds()) {
			if (this.accept(";")) continue;
			const stat = this.statement();
			if (stat) out.push(stat);
			if (stat && (stat.k === "return" || stat.k === "break" || stat.k === "continue")) {
				this.accept(";");
				if (!this.blockEnds()) this.unexpected("the block to end after this");
				break;
			}
		}
		return out;
	}

	private body(opened: Token): Stat[] {
		const body = this.block();
		this.expect("end", opened);
		return body;
	}

	private statement(): Stat | null {
		const { line } = this.tok;
		const start = this.tok;
		if (start.t === "kw") {
			switch (start.v) {
				case "if": return this.ifStatement();
				case "while": {
					this.advance();
					const cond = this.expr();
					this.expect("do");
					return { k: "while", cond, body: this.body(start), line };
				}
				case "do":
					this.advance();
					return { k: "do", body: this.body(start), line };
				case "for": return this.forStatement();
				case "repeat": {
					this.advance();
					const body = this.block();
					this.expect("until", start);
					return { k: "repeat", body, cond: this.expr(), line };
				}
				case "function": return this.functionStatement();
				case "local": return this.localStatement();
				case "return": {
					this.advance();
					const values = this.blockEnds() || this.is(";") ? [] : this.exprList();
					return { k: "return", values, line };
				}
				case "break":
					this.advance();
					return { k: "break", line };
			}
		}
		if (this.is("@")) {
			this.attributes();
			return this.is("local") ? this.localStatement() : this.functionStatement();
		}
		// `continue`, `type` and `export` are only keywords where a statement can't be
		// anything else.
		if (start.t === "name") {
			const after = this.peek();
			if (start.v === "continue" && !["=", "(", ".", "[", ":", ",", "{"].includes(after.v) && after.t !== "str") {
				this.advance();
				return { k: "continue", line };
			}
			if (start.v === "export" && after.t === "name" && after.v === "type") {
				this.advance();
				return this.typeAlias();
			}
			if (start.v === "type" && (after.t === "name" || (after.t === "kw" && after.v === "function"))) return this.typeAlias();
		}
		return this.expressionStatement();
	}

	private attributes(): void {
		while (this.accept("@")) this.name();
	}

	private ifStatement(): Stat {
		const start = this.advance();
		const clauses: { cond: Expr; body: Stat[] }[] = [];
		let otherwise: Stat[] | null = null;
		let cond = this.expr();
		this.expect("then");
		clauses.push({ cond, body: this.block() });
		for (;;) {
			if (this.accept("elseif")) {
				cond = this.expr();
				this.expect("then");
				clauses.push({ cond, body: this.block() });
			} else if (this.accept("else")) {
				otherwise = this.block();
				this.expect("end", start);
				break;
			} else {
				this.expect("end", start);
				break;
			}
		}
		return { k: "if", clauses, otherwise, line: start.line };
	}

	private forStatement(): Stat {
		const start = this.advance();
		const names = [this.binding()];
		if (names.length === 1 && this.accept("=")) {
			const from = this.expr();
			this.expect(",");
			const to = this.expr();
			const step = this.accept(",") ? this.expr() : null;
			this.expect("do");
			return { k: "fornum", name: names[0], from, to, step, body: this.body(start), line: start.line };
		}
		while (this.accept(",")) names.push(this.binding());
		this.expect("in");
		const exprs = this.exprList();
		this.expect("do");
		return { k: "forin", names, exprs, body: this.body(start), line: start.line };
	}

	private functionStatement(): Stat {
		const start = this.expect("function");
		let target: Expr = { k: "name", name: this.name(), line: start.line };
		let label = target.name;
		let method = false;
		while (this.is(".") || this.is(":")) {
			method = this.advance().v === ":";
			const key = this.name();
			label += (method ? ":" : ".") + key;
			target = { k: "index", obj: target, key: { k: "str", value: key, line: start.line }, line: start.line };
			if (method) break;
		}
		const fn = this.functionBody(start, label, method);
		return { k: "assign", targets: [target], values: [{ k: "func", fn, line: start.line }], line: start.line };
	}

	private localStatement(): Stat {
		const start = this.advance();
		if (this.is("function")) {
			const opened = this.advance();
			const name = this.name();
			return { k: "localfn", name, fn: this.functionBody(opened, name, false), line: start.line };
		}
		const names = [this.binding()];
		while (this.accept(",")) names.push(this.binding());
		const values = this.accept("=") ? this.exprList() : [];
		if (values.length === 1 && names.length === 1 && values[0].k === "func") values[0].fn.name = names[0];
		return { k: "local", names, values, line: start.line };
	}

	private binding(): string {
		const name = this.name();
		if (this.accept(":")) this.type();
		return name;
	}

	private expressionStatement(): Stat {
		const { line } = this.tok;
		const first = this.suffixed();
		if (this.is("=") || this.is(",")) {
			const targets = [first];
			while (this.accept(",")) targets.push(this.suffixed());
			for (const t of targets) if (t.k !== "name" && t.k !== "index") throw new LuauError("Can't assign to this expression", line);
			this.expect("=");
			return { k: "assign", targets, values: this.exprList(), line };
		}
		if (this.tok.t === "op" && COMPOUND.has(this.tok.v)) {
			if (first.k !== "name" && first.k !== "index") throw new LuauError("Can't assign to this expression", line);
			const op = this.advance().v.slice(0, -1);
			return { k: "compound", target: first, op, value: this.expr(), line };
		}
		if (first.k !== "call" && first.k !== "method") {
			throw new LuauError("Incomplete statement: expected assignment or a function call", line);
		}
		return { k: "callstat", call: first, line };
	}

	// ---- expressions ----

	private exprList(): Expr[] {
		const out = [this.expr()];
		while (this.accept(",")) out.push(this.expr());
		return out;
	}

	expr(limit = 0): Expr {
		const { line } = this.tok;
		let left: Expr;
		if (this.is("not") || this.is("-") || this.is("#")) {
			const op = this.advance().v;
			left = { k: "un", op, a: this.expr(UNARY_POWER), line };
		} else {
			left = this.simple();
			while (this.is("::")) {
				this.advance();
				this.type();
			}
		}
		for (;;) {
			if (this.tok.t !== "op" && this.tok.t !== "kw") break;
			const power = BINARY[this.tok.v];
			if (!power || power[0] <= limit) break;
			const op = this.advance();
			left = { k: "bin", op: op.v, a: left, b: this.expr(power[1]), line: op.line };
		}
		return left;
	}

	private simple(): Expr {
		const { t, v, n, line } = this.tok;
		if (t === "num") {
			this.advance();
			return { k: "num", value: n, line };
		}
		if (t === "str") {
			this.advance();
			return { k: "str", value: v, line };
		}
		if (t === "interp") {
			const { parts, exprs } = this.advance();
			return { k: "interp", parts: parts!, exprs: exprs!, line };
		}
		if (t === "kw") {
			if (v === "nil") return this.advance(), { k: "nil", line };
			if (v === "true" || v === "false") return this.advance(), { k: "bool", value: v === "true", line };
			if (v === "function") {
				const opened = this.advance();
				return { k: "func", fn: this.functionBody(opened, "", false), line };
			}
			if (v === "if") return this.ifExpression();
		}
		if (this.is("...")) return this.advance(), { k: "varargs", line };
		if (this.is("{")) return this.table();
		if (this.is("@")) {
			this.attributes();
			const opened = this.expect("function");
			return { k: "func", fn: this.functionBody(opened, "", false), line };
		}
		return this.suffixed();
	}

	private ifExpression(): Expr {
		const { line } = this.advance();
		const clauses: { cond: Expr; value: Expr }[] = [];
		do {
			const cond = this.expr();
			this.expect("then");
			clauses.push({ cond, value: this.expr() });
		} while (this.accept("elseif"));
		this.expect("else");
		return { k: "ifelse", clauses, otherwise: this.expr(), line };
	}

	private table(): Expr {
		const open = this.expect("{");
		const items: TableItem[] = [];
		while (!this.is("}")) {
			if (this.accept("[")) {
				const key = this.expr();
				this.expect("]");
				this.expect("=");
				items.push({ key, value: this.expr() });
			} else if (this.tok.t === "name" && this.peek().t === "op" && this.peek().v === "=") {
				const { v, line } = this.advance();
				this.advance();
				const value = this.expr();
				if (value.k === "func" && !value.fn.name) value.fn.name = v;
				items.push({ key: { k: "str", value: v, line }, value });
			} else {
				items.push({ key: null, value: this.expr() });
			}
			if (!this.accept(",") && !this.accept(";")) break;
		}
		this.expect("}", open);
		return { k: "table", items, line: open.line };
	}

	private suffixed(): Expr {
		const { line } = this.tok;
		let e: Expr;
		if (this.is("(")) {
			const open = this.advance();
			e = { k: "paren", e: this.expr(), line };
			this.expect(")", open);
		} else if (this.tok.t === "name") {
			e = { k: "name", name: this.advance().v, line };
		} else {
			this.unexpected("identifier when parsing expression");
		}
		for (;;) {
			const at = this.tok.line;
			if (this.accept(".")) {
				e = { k: "index", obj: e, key: { k: "str", value: this.name(), line: at }, line: at };
			} else if (this.is("[")) {
				const open = this.advance();
				e = { k: "index", obj: e, key: this.expr(), line: at };
				this.expect("]", open);
			} else if (this.is(":")) {
				this.advance();
				const name = this.name();
				e = { k: "method", obj: e, name, args: this.args(), line: at };
			} else if (this.is("(") || this.is("{") || this.tok.t === "str") {
				e = { k: "call", fn: e, args: this.args(), line: at };
			} else {
				return e;
			}
		}
	}

	private args(): Expr[] {
		const { t, v, line } = this.tok;
		if (t === "str") {
			this.advance();
			return [{ k: "str", value: v, line }];
		}
		if (this.is("{")) return [this.table()];
		const open = this.expect("(");
		const args = this.is(")") ? [] : this.exprList();
		this.expect(")", open);
		return args;
	}

	private functionBody(opened: Token, name: string, method: boolean): Func {
		if (this.is("<")) this.genericParams();
		const params = method ? ["self"] : [];
		let vararg = false;
		const open = this.expect("(");
		while (!this.is(")")) {
			if (this.accept("...")) {
				vararg = true;
				if (this.accept(":")) this.typeOrPack();
				break;
			}
			params.push(this.binding());
			if (!this.accept(",")) break;
		}
		this.expect(")", open);
		if (this.accept(":")) this.returnType();
		const body = this.block();
		const end = this.expect("end", opened);
		return { params, vararg, body, name, endLine: end.line };
	}

	// ---- types: parsed, then dropped ----

	private typeAlias(): null {
		this.advance();
		if (this.is("function")) {
			// `type function` runs in the type checker, never at runtime.
			const opened = this.advance();
			this.functionBody(opened, this.name(), false);
			return null;
		}
		this.name();
		if (this.is("<")) this.genericParams();
		this.expect("=");
		this.type();
		return null;
	}

	private closeAngle(): void {
		// `Foo<Bar<T>>=` never happens, but `>=` can: `type A<T = Array<number>>= ...`.
		if (this.is(">=")) {
			this.tok = { ...this.tok, v: "=" };
			return;
		}
		this.expect(">");
	}

	private genericParams(): void {
		this.expect("<");
		while (!this.is(">")) {
			this.name();
			this.accept("...");
			if (this.accept("=")) this.typeOrPack();
			if (!this.accept(",")) break;
		}
		this.closeAngle();
	}

	private typeOrPack(): void {
		if (this.accept("...")) {
			this.type();
			return;
		}
		this.type(true);
		this.accept("...");
	}

	private returnType(): void {
		if (this.accept("...")) this.type();
		else this.type(true);
	}

	private type(allowPack = false): void {
		this.accept("|") || this.accept("&");
		for (;;) {
			this.primaryType(allowPack);
			while (this.accept("?"));
			if (!this.accept("|") && !this.accept("&")) return;
		}
	}

	private primaryType(allowPack: boolean): void {
		const { t, v } = this.tok;
		if (t === "str" || (t === "kw" && ["nil", "true", "false"].includes(v))) {
			this.advance();
			return;
		}
		if (this.is("{")) return this.tableType();
		if (this.is("<")) {
			this.genericParams();
			return this.primaryType(false);
		}
		if (this.is("(")) {
			const open = this.advance();
			let count = 0;
			let named = false;
			while (!this.is(")")) {
				if (this.accept("...")) {
					this.type();
					count++;
				} else {
					if (this.tok.t === "name" && this.peek().v === ":" && this.peek().t === "op") {
						this.advance();
						this.advance();
						named = true;
					}
					this.typeOrPack();
				}
				count++;
				if (!this.accept(",")) break;
			}
			this.expect(")", open);
			if (this.accept("->")) this.returnType();
			else if (named || (count !== 1 && !allowPack)) this.unexpected("'->' after a function type's parameters");
			return;
		}
		if (t !== "name") this.unexpected("type");
		this.advance();
		if (v === "typeof" && this.is("(")) {
			const open = this.advance();
			this.expr();
			this.expect(")", open);
			return;
		}
		if (this.accept(".")) this.name();
		if (this.accept("<")) {
			while (!this.is(">") && !this.is(">=")) {
				this.typeOrPack();
				if (!this.accept(",")) break;
			}
			this.closeAngle();
		}
	}

	private tableType(): void {
		const open = this.expect("{");
		while (!this.is("}")) {
			if (this.tok.t === "name" && (this.tok.v === "read" || this.tok.v === "write") && (this.peek().t === "name" || this.peek().v === "[")) {
				this.advance();
			}
			if (this.accept("[")) {
				this.type();
				this.expect("]");
				this.expect(":");
				this.type();
			} else if (this.tok.t === "name" && this.peek().t === "op" && this.peek().v === ":") {
				this.advance();
				this.advance();
				this.type();
			} else {
				this.type();
			}
			if (!this.accept(",") && !this.accept(";")) break;
		}
		this.expect("}", open);
	}
}

export function parse(source: string): Func {
	return new Parser(toBytes(source)).chunk();
}
