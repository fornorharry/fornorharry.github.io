import { Stage, add, cross, dot, hex, mix, mul, sub, unit } from "../../../systems/javascript/stage/stage.js";
import { runLuau } from "../luau.js";

const GLUE = `
local Walker = require("./systems/luau/walker/src/Walker")
local walker = Walker.new(vector.create(0, ground(0, 0) + 5, 0), ground, { Speed = 13 })
local function push(out, v)
	table.insert(out, v.x) table.insert(out, v.y) table.insert(out, v.z)
end
return {
	Step = function(dt, x, z) walker:Step(dt, vector.create(x, 0, z), ground) end,
	Heading = function() return walker.Heading end,
	Pose = function()
		local out = {}
		push(out, walker.Position) push(out, walker.Up)
		for _, leg in walker.Legs do
			for _, joint in leg.Joints do push(out, joint) end
		end
		return out
	end,
}`;
const at = (a, i) => [a[i], a[i + 1], a[i + 2]];
const HULL = hex("#f39a41"), DARK = hex("#20302f"), BONE = hex("#d9d8d2"), LAMP = hex("#ffd27a");
const PAINT = ["#b3420f", "#2f8f86", "#8a8d86", "#7a2f12", "#c98a2e"].map(hex);

const sand = (x, z) => 3 * Math.sin(x * 0.045 + 1) * Math.cos(z * 0.038) + 1.3 * Math.sin(x * 0.11 + z * 0.07) + 0.35 * Math.sin(x * 0.31 - z * 0.27);

export default async function (root) {
	const canvas = root.querySelector("canvas");
	// Lost shipping containers and an old pipeline to climb over.
	let seed = 21;
	const random = () => ((seed = (seed * 48271) % 2147483647) / 2147483647);
	const crates = [{ x: 0, z: -34, w: 280, d: 2.6, top: 2.2, base: -4, color: PAINT[2] }];
	while (crates.length < 58) {
		const [x, z, turned] = [random() * 220 - 110, random() * 220 - 110, random() < 0.5];
		if (Math.hypot(x, z) < 13 || Math.abs(z + 34) < 8) continue;
		const [w, d] = turned ? [4.4, 10] : [10, 4.4];
		const base = sand(x, z) - 1.6;
		crates.push({ x, z, w, d, top: base + 2.6 + random() * 1.6, base, color: PAINT[Math.floor(random() * 5)] });
	}
	const ground = (x, z) => {
		let y = sand(x, z);
		for (const c of crates) if (Math.abs(x - c.x) < c.w / 2 && Math.abs(z - c.z) < c.d / 2 && c.top > y) y = c.top;
		return y;
	};
	const game = await runLuau(GLUE, { ground });
	const stage = new Stage(canvas, {
		height: sand, fogDensity: 0.0135, fog: [0.006, 0.036, 0.038], sky: [0.05, 0.15, 0.155], sun: unit([-0.3, 0.9, -0.25]),
		sunColor: [0.12, 0.42, 0.42], ground: [0.16, 0.15, 0.12], reach: 90, fov: 0.8,
	});
	stage.statics((s) => {
		for (const c of crates) {
			s.block(c.x, (c.top + c.base) / 2, c.z, c.w, c.top - c.base, c.d, c.color);
			if (c.w < 20) {
				const long = c.w > c.d;
				for (let k = -4; k <= 4; k += 1) s.block(c.x + (long ? k * 1.1 : 0), (c.top + c.base) / 2, c.z + (long ? 0 : k * 1.1), long ? 0.35 : c.w + 0.16, c.top - c.base - 0.5, long ? c.d + 0.16 : 0.35, mul(c.color, 0.75));
			}
		}
		for (let k = -130; k < 130; k += 13) s.block(k, 1.2, -34, 0.7, 3, 3.4, DARK);
	});
	const snow = Array.from({ length: 130 }, () => [random() * 90 - 45, random() * 34, random() * 90 - 45, random()]);
	let goal = [26, -18], idle = 0, leg = 0, focus = [0, 4, 0], swing = 0.9;
	const route = [[26, -18], [44, -50], [-8, -62], [-48, -30], [-36, 22], [8, 44], [46, 20]];

	canvas.addEventListener("click", (e) => {
		const box = canvas.getBoundingClientRect();
		const d = stage.ray(e.clientX - box.left, e.clientY - box.top);
		let p = stage.camera.eye;
		for (let i = 0; i < 400; i++) {
			p = add(p, mul(d, 0.6));
			if (p[1] < ground(p[0], p[2])) {
				goal = [Math.max(-105, Math.min(105, p[0])), Math.max(-105, Math.min(105, p[2]))];
				idle = -8;
				return;
			}
		}
	});

	return (dt, time) => {
		game.Step(Math.min(dt, 0.05), goal[0], goal[1]);
		const pose = game.Pose().arr;
		const heading = game.Heading();
		const [p, up] = [at(pose, 0), at(pose, 3)];
		if (Math.hypot(goal[0] - p[0], goal[1] - p[2]) < 3 && (idle += dt) > 1) {
			idle = 0;
			goal = route[(leg = (leg + 1) % route.length)];
		}
		const flat = [Math.cos(heading), 0, Math.sin(heading)];
		const f = unit(sub(flat, mul(up, dot(flat, up)))), r = unit(cross(f, up));
		focus = mix(focus, p, 1 - Math.exp(-2.5 * dt));
		swing += dt * 0.06;
		const far = canvas.clientWidth < canvas.clientHeight * 1.2 ? 40 : 31;
		const eye = [focus[0] + Math.cos(swing) * far, 0, focus[2] + Math.sin(swing) * far];
		eye[1] = Math.max(focus[1] + 11, ground(eye[0], eye[2]) + 4);
		stage.frame({ eye, target: add(focus, [0, 1, 0]) }, (s, st) => {
			const put = (a, u, b, w, h, l, color, glow) => s.box(add(p, add(mul(f, a), add(mul(up, u), mul(r, b)))), mul(r, w / 2), mul(up, h / 2), mul(f, l / 2), color, glow);
			put(0, 1.5, 0, 4.2, 2.3, 6.4, HULL, 0.05);
			put(-0.4, 2.85, 0, 3, 0.5, 4.4, BONE);
			put(0, 0, 0, 5, 0.8, 5, DARK);
			put(3.25, 1.8, 0, 3.2, 0.9, 0.3, LAMP, 1.8);
			for (const side of [-2.12, 2.12]) put(-0.4, 1.7, side, 0.1, 0.5, 4.6, BONE);
			put(-3.4, 1.5, 0, 3, 1.5, 0.6, DARK);
			put(-1.2, 4, 0.9, 0.14, 2.4, 0.14, BONE);
			st.lamp(add(p, add(mul(f, -1.2), add(mul(up, 5.3), mul(r, 0.9)))), [1, 0.15, 0.05], 14 * (Math.sin(time * 4) > 0.6), Math.sin(time * 4) > 0.6 ? 1 : 0.2);
			for (const side of [-1.1, 1.1]) st.lamp(add(p, add(mul(f, 3.8), add(mul(up, 1.8), mul(r, side)))), LAMP, 55, 1.6);
			st.lamps.push({ at: add(p, add(mul(f, 13), [0, 5, 0])), color: LAMP, power: 150, size: 0 });
			for (let i = 6; i < pose.length; i += 12) {
				const j = [0, 3, 6, 9].map((k) => at(pose, i + k));
				s.beam(j[0], j[1], 0.7, 0.7, DARK);
				s.beam(j[1], j[2], 0.46, 0.7, HULL);
				s.beam(j[2], j[3], 0.28, 0.36, BONE);
				s.block(...j[2], 0.6, 0.6, 0.6, DARK);
				s.block(...j[1], 0.8, 0.8, 0.8, DARK);
				s.block(j[3][0], j[3][1] + 0.12, j[3][2], 0.8, 0.24, 0.8, DARK);
			}
			const mark = Math.sin(time * 3) * 0.2 + 1;
			st.lamp([goal[0], ground(goal[0], goal[1]) + 0.6, goal[1]], [0.3, 1, 0.9], 16, 1.3 * mark);
			for (const m of snow) {
				const y = (((m[1] - time * (0.3 + m[3] * 0.4)) % 34) + 34) % 34;
				const [x, z] = [m[0] + Math.sin(time * 0.3 + m[3] * 9) * 2, m[2]];
				st.lamps.push({ at: [focus[0] + x, focus[1] - 6 + y, focus[2] + z], color: [0.3, 0.42, 0.4], power: 0, size: 0.12 });
			}
		}, time);
	};
}
