import { runLuau } from "../luau.js";
import { fit } from "../site.js";

const GLUE = `
local Horde = require("./systems/luau/horde/src/Horde")
local horde
return {
	New = function(w, h) horde = Horde.new(w, h) return horde end,
	Spawn = function(x, y) Horde.Spawn(horde, x, y) end,
	Wall = function(x, y, on) Horde.SetWall(horde, x, y, on) end,
	Goal = function(x, y) return Horde.SetGoal(horde, x, y) end,
	Step = function(dt) Horde.Step(horde, dt) end,
}`;

export default async function (root) {
	const canvas = root.querySelector("canvas");
	const g = canvas.getContext("2d");
	const game = await runLuau(GLUE);
	let cell, w, h, horde, goal, painting = null, moved = 0, touched = -9, now = 0, dirty = true;

	const isWall = (x, y) => horde.get("Wall").arr[Math.floor(y) * w + Math.floor(x)] === true;
	const wall = (x, y, on) => { game.Wall(x, y, on); dirty = true; };
	const start = () => {
		const [width, height] = fit(canvas);
		cell = Math.max(11, Math.min(18, width / 70));
		[w, h] = [Math.floor(width / cell), Math.floor(height / cell)];
		horde = game.New(w, h);
		for (let k = 1; k < 5; k++) {
			const x = Math.floor((w * k) / 5), gap = k % 2 ? h * 0.72 : h * 0.12;
			for (let y = 0; y < h; y++) if (y < gap || y > gap + 5) wall(x, y, true);
		}
		goal = [w * 0.9, h * 0.5];
		game.Goal(...goal);
		const many = Math.min(420, Math.floor((w * h) / 7));
		for (let i = 0; i < many; ) {
			const [x, y] = [Math.random() * w * 0.36 + 0.5, Math.random() * (h - 1) + 0.5];
			if (!isWall(x, y)) { game.Spawn(x, y); i++; }
		}
	};
	start();
	let size = canvas.clientWidth;
	const spot = (e) => {
		const box = canvas.getBoundingClientRect();
		return [Math.max(0, Math.min(w - 0.01, (e.clientX - box.left) / cell)), Math.max(0, Math.min(h - 0.01, (e.clientY - box.top) / cell))];
	};
	canvas.addEventListener("pointerdown", (e) => {
		const [x, y] = spot(e);
		painting = { from: [x, y], on: !isWall(x, y), touch: e.pointerType === "touch" };
		moved = 0;
	});
	canvas.addEventListener("pointermove", (e) => {
		const [x, y] = spot(e);
		touched = now;
		if (painting) {
			const [a, b] = painting.from;
			const steps = Math.ceil(Math.hypot(x - a, y - b) * 2);
			moved += steps;
			for (let i = 0; i <= steps; i++) wall(Math.floor(a + ((x - a) * i) / (steps || 1)), Math.floor(b + ((y - b) * i) / (steps || 1)), painting.on);
			painting.from = [x, y];
		} else if (!isWall(x, y)) { goal = [x, y]; dirty = true; }
	});
	const end = (e) => {
		if (painting && moved < 2 && !isWall(...spot(e))) { goal = spot(e); touched = now + 4; dirty = true; }
		painting = null;
	};
	canvas.addEventListener("pointerup", end);
	canvas.addEventListener("pointercancel", () => { painting = null; });
	root.querySelector("[data-do=clear]").onclick = () => { for (let i = 0; i < w * h; i++) wall(i % w, Math.floor(i / w), false); };

	return (dt, time) => {
		now = time;
		if (canvas.clientWidth !== size) { size = canvas.clientWidth; start(); }
		const [width, height] = fit(canvas);
		if (now - touched > 3 && !painting) {
			const to = [w * (0.5 + 0.44 * Math.cos(time * 0.17)), h * (0.5 + 0.4 * Math.sin(time * 0.29))];
			if (!isWall(...to)) { goal = to; dirty = true; }
		}
		if (dirty) { game.Goal(...goal); dirty = false; }
		game.Step(Math.min(dt, 0.04));

		g.fillStyle = "#081d1d";
		g.fillRect(0, 0, width, height);
		const [gx, gy] = [goal[0] * cell, goal[1] * cell];
		const light = g.createRadialGradient(gx, gy, 0, gx, gy, width * 0.42);
		light.addColorStop(0, "rgba(255,190,100,.42)");
		light.addColorStop(0.35, "rgba(200,90,30,.13)");
		light.addColorStop(1, "rgba(0,0,0,0)");
		g.fillStyle = light;
		g.fillRect(0, 0, width, height);
		const [fx, fy, walls] = ["FlowX", "FlowY", "Wall"].map((k) => horde.get(k).arr);
		g.strokeStyle = "rgba(120,190,180,.26)";
		g.lineWidth = 1;
		g.beginPath();
		for (let y = 1; y < h; y += 2) for (let x = 1; x < w; x += 2) {
			const i = y * w + x;
			if (walls[i]) continue;
			const [cx, cy] = [(x + 0.5) * cell, (y + 0.5) * cell];
			g.moveTo(cx, cy);
			g.lineTo(cx + fx[i] * cell * 0.75, cy + fy[i] * cell * 0.75);
		}
		g.stroke();
		g.fillStyle = "#2b615c";
		for (let i = 0; i < walls.length; i++) if (walls[i]) g.fillRect((i % w) * cell, Math.floor(i / w) * cell, cell + 0.5, cell + 0.5);
		const [X, Y, VX, VY] = ["X", "Y", "VX", "VY"].map((k) => horde.get(k).arr);
		for (let i = 0; i < X.length; i++) {
			const near = Math.min(Math.hypot(X[i] - goal[0], Y[i] - goal[1]) / (w * 0.4), 1);
			const a = Math.atan2(VY[i], VX[i]);
			const [x, y, r] = [X[i] * cell, Y[i] * cell, cell * 0.42];
			g.fillStyle = `rgb(${255 - near * 66},${206 - near * 128},${122 - near * 92})`;
			g.beginPath();
			g.moveTo(x + Math.cos(a) * r * 1.5, y + Math.sin(a) * r * 1.5);
			g.arc(x, y, r, a + 0.9, a - 0.9);
			g.fill();
		}
		g.fillStyle = "#fff3d6";
		g.beginPath();
		g.arc(gx, gy, 6 + Math.sin(time * 6), 0, 7);
		g.fill();
	};
}
