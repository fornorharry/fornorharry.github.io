// Runs Luau (and Lua) files from this repo in the page, through the compiler in
// systems/typescript/luau-js.
import { Runtime } from "./luau/runtime.js";

const files = new Map();
function text(href) {
	if (!files.has(href)) files.set(href, fetch(href).then((r) => {
		if (!r.ok) throw new Error(`couldn't load ${href}`);
		return r.text();
	}));
	return files.get(href);
}
const resolve = (what, from) => new URL(what + (/\/lua\//.test(what) ? ".lua" : ".luau"), from).href;

/**
 * Runs a script that may `require` files by path. Everything it needs is fetched first,
 * because `require` can't wait. Functions in the table it returns become plain functions.
 */
export async function runLuau(source, globals = {}) {
	const found = new Map();
	const gather = (body, from) => Promise.all([...body.replace(/--.*/g, "").matchAll(/require\(\s*"([^"]+)"\s*\)/g)].map(async ([, what]) => {
		const href = resolve(what, from);
		if (found.has(href)) return;
		found.set(href, "");
		const inner = await text(href);
		found.set(href, inner);
		await gather(inner, href);
	}));
	await gather(source, document.baseURI);
	const loaded = new Map();
	const load = (body, href) => {
		const rt = new Runtime({
			globals,
			random: 1 + Math.floor(Math.random() * 1e6),
			require: (what) => {
				const to = resolve(what, href);
				if (!loaded.has(to)) loaded.set(to, load(found.get(to), to).value);
				return loaded.get(to);
			},
		});
		return { rt, value: rt.run(body, href.split("/").pop()) };
	};
	const { rt, value } = load(source, document.baseURI);
	const out = {};
	for (const [key, v] of value.entries()) out[key] = typeof v === "function" ? (...args) => rt.call(v, ...args) : v;
	return out;
}
