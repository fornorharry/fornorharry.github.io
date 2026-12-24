// Just enough syntax colouring for the languages in this repo.
const WORDS = {
	luau: "and break continue do else elseif end export false for function if in local nil not or repeat return self then true type typeof until while",
	c: "abstract as async auto await bool break byte case catch class const constexpr continue default defer do double else enum export extends extern false final float for foreach from func function get go if impl implements import in inline inout int interface internal is let long loop map match mod module mut namespace new nil null operator out override package private protected pub public range readonly record ref return sealed select self set short static string struct super switch template this throw true try type typedef uint uniform unsigned use using var vec2 vec3 vec4 mat2 void volatile when where while yield",
	py: "and as assert async await break class continue def del elif else except False finally for from global if import in is lambda None nonlocal not or pass raise return True try while with yield",
	sql: "AND AS ASC BY CASE CAST COUNT CREATE DESC DISTINCT ELSE END EXISTS FILTER FROM GROUP HAVING IN INDEX INSERT INTEGER INTO IS JOIN KEY LEFT LIMIT MAX MIN NOT NULL NULLIF ON OR ORDER OVER PARTITION PRIMARY RECURSIVE REFERENCES ROUND SELECT SUM TABLE TEXT THEN UNION USING VALUES WHEN WHERE WITH",
	sh: "case do done elif else esac exit fi for function if in local return then trap wait while",
	css: "",
};
const KIND = { luau: "luau", lua: "luau", py: "py", sql: "sql", sh: "sh", html: "css", css: "css" };
const COMMENT = {
	luau: String.raw`--\[\[[\s\S]*?\]\]|--.*`, sql: "--.*", py: String.raw`"""[\s\S]*?"""|#.*`, sh: "#.*", css: String.raw`/\*[\s\S]*?\*/|<!--[\s\S]*?-->`,
	c: String.raw`/\*[\s\S]*?\*/|//.*`,
};
const escape = (s) => s.replace(/[&<>]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;" })[c]);

export function paint(source, extension) {
	const kind = KIND[extension] ?? "c";
	const words = new Set(WORDS[kind].split(" "));
	const text = kind === "css" ? String.raw`"[^"\n]*"` : String.raw`"(?:\\.|[^"\\\n])*"|'(?:\\.|[^'\\\n])*'|\x60(?:\\.|[^\x60\\])*\x60`;
	const all = new RegExp(`(${COMMENT[kind]})|(${text})|(\\b\\d[\\w.]*)|([A-Za-z_]\\w*)`, "g");
	let out = "", last = 0;
	for (const m of source.matchAll(all)) {
		const name = m[1] ? "c" : m[2] ? "s" : m[3] ? "n" : words.has(m[4]) ? "k" : "";
		out += escape(source.slice(last, m.index)) + (name ? `<i class="${name}">${escape(m[0])}</i>` : escape(m[0]));
		last = m.index + m[0].length;
	}
	return out + escape(source.slice(last));
}
