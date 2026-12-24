// Strips the types and writes plain ES modules for the website. No dependencies.
//   node systems/typescript/luau-js/build.mjs
import { stripTypeScriptTypes } from "node:module";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const out = path.resolve(here, "../../../assets/js/luau");
fs.mkdirSync(out, { recursive: true });
for (const name of ["parser", "compiler", "runtime"]) {
	const js = stripTypeScriptTypes(fs.readFileSync(path.join(here, "src", `${name}.ts`), "utf8"))
		.replace(/from "\.\/(\w+)\.ts"/g, 'from "./$1.js"')
		.replace(/[ \t]+$/gm, "");
	fs.writeFileSync(path.join(out, `${name}.js`), `// Built from systems/typescript/luau-js/src/${name}.ts\n${js}`);
}
console.log("built assets/js/luau");
