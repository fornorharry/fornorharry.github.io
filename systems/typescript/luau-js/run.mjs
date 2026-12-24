// Runs a Luau file in Node.
//   node systems/typescript/luau-js/run.mjs file.luau
import fs from "node:fs";
import path from "node:path";
import { Runtime, toLuau } from "./src/runtime.ts";

export function runFile(file, print = console.log) {
	const loaded = new Map();
	const load = (full) => {
		if (loaded.has(full)) return loaded.get(full);
		const rt = new Runtime({
			print,
			random: 1,
			require: (what) => {
				const base = path.resolve(path.dirname(full), what);
				const hit = [".luau", ".lua", "/init.luau"].map((e) => base + e).find((f) => fs.existsSync(f));
				if (!hit) throw new Error(`can't find module ${what}`);
				return load(hit);
			},
		});
		const value = rt.run(fs.readFileSync(full, "utf8"), path.basename(full));
		loaded.set(full, value);
		return value;
	};
	return load(path.resolve(file));
}

if (process.argv[1]?.endsWith("run.mjs")) {
	try {
		runFile(process.argv[2]);
	} catch (e) {
		console.error(e.message);
		process.exitCode = 1;
	}
}
void toLuau;
