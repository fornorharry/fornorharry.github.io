// Makes storm.hlsl from storm.frag, so the two never drift apart.
//   node convert.mjs
import fs from "node:fs";
const dir = new URL(".", import.meta.url);
let s = fs.readFileSync(new URL("storm.frag", dir), "utf8");
s = s.slice(s.indexOf("precision highp float;") + "precision highp float;".length);
s = s.replace(/uniform (\w+) (\w+);([^\n]*)/g, (_a, type, name, rest) => `	${type} ${name};${rest}`)
	.replace(/out vec4 color;\n/, "")
	.replace(/const mat2 TURN = mat2\(1\.6, 1\.2, -1\.2, 1\.6\)/, "static const float2x2 TURN = float2x2(1.6, -1.2, 1.2, 1.6)") // HLSL is row-major
	.replace(/TURN \* p/g, "mul(TURN, p)")
	.replace(/mat2\(cos\(roll\), -sin\(roll\), sin\(roll\), cos\(roll\)\) \* uv/, "mul(float2x2(cos(roll), sin(roll), -sin(roll), cos(roll)), uv)")
	.replace(/\bmix\(/g, "lerp(").replace(/\bfract\(/g, "frac(")
	.replace(/\bmod\(/g, "fmod(")
	.replace(/^const (float|vec3)/gm, "static const $1").replace(/^vec3 lampColor/m, "static const vec3 lampColor")
	// vec3(x) with one number isn't a constructor in HLSL.
	.replace(/\bvec([234])\(([\d.]+(?: \/ [\d.]+)?)\)/g, "(float$1)($2)")
	.replace(/\bvec([234])\b/g, "float$1")
	.replace("void main() {", "float4 main(float4 pixel : SV_Position) : SV_Target {\n	float2 frag = float2(pixel.x, uSize.y - pixel.y);")
	.replace(/gl_FragCoord\.xy/g, "frag")
	.replace(/\tcolor = (.*);/, "	return $1;");
const uniforms = [...s.matchAll(/^\t(float2?|int) u\w+;.*$/gm)].map((m) => m[0]);
for (const u of uniforms) s = s.replace(`${u}\n`, "");
const head = `// Made from storm.frag by convert.mjs. The same shader for Direct3D, Unity and Unreal.
//   fxc /T ps_5_0 /E main storm.hlsl
cbuffer Storm : register(b0) {
${uniforms.join("\n")}
};
`;
fs.writeFileSync(new URL("storm.hlsl", dir), head + s.replace(/^\n+/, "\n"));
