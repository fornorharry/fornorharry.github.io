import { runLuau } from "../luau.js";
import { toJs } from "../luau/runtime.js";
import { fit } from "../site.js";

const GLUE = `
local Dungeon = require("./systems/lua/dungeon/dungeon")
return {
	New = function(seed, width, height, locks)
		local d = Dungeon.generate({ seed = seed, width = width, height = height, locks = locks })
		local ok, found, visited = Dungeon.solve(d)
		local walk = {}
		for _, v in ipairs(visited) do
			walk[#walk + 1] = v.x
			walk[#walk + 1] = v.y
		end
		local rows = {}
		for y = 1, d.height do rows[y] = table.concat(d.tiles[y]) end
		return { rows = rows, keys = d.keys, start = d.start, goal = d.goal, walk = walk, found = table.concat(found, ", "), ok = ok }
	end,
}`;
const LOCKS = { A: "#f39a41", B: "#ffd27a", C: "#5fd0c3" };

export default async function (root) {
	const canvas = root.querySelector("canvas");
	const g = canvas.getContext("2d");
	const says = root.querySelector("output");
	const game = await runLuau(GLUE);
	let seed = 7, d, step, rest, seen;
	const next = () => {
		const tall = canvas.clientWidth < canvas.clientHeight;
		d = toJs(game.New(seed++, tall ? 44 : 78, tall ? 60 : 42, tall ? 2 : 3));
		[step, rest, seen] = [0, 0, new Map()];
		says.textContent = `Seed ${seed - 1}. Keys in order: ${d.found}.`;
	};
	next();
	root.querySelector("[data-do]").onclick = next;
	return (dt) => {
		const [w, h] = fit(canvas);
		const [cols, rows] = [d.rows[0].length, d.rows.length];
		const c = Math.min(w / cols, h / rows), ox = (w - c * cols) / 2, oy = (h - c * rows) / 2;
		for (let k = 0; k < Math.max(1, Math.round(dt * 260)) && step < d.walk.length / 2; k++, step++) seen.set(d.walk[step * 2 + 1] * 1000 + d.walk[step * 2], step);
		if (step >= d.walk.length / 2 && (rest += dt) > 3.5) next();
		g.fillStyle = "#120d08";
		g.fillRect(0, 0, w, h);
		const box = (x, y, color, pad = 0) => { g.fillStyle = color; g.fillRect(ox + (x - 1) * c + pad, oy + (y - 1) * c + pad, c + 0.6 - pad * 2, c + 0.6 - pad * 2); };
		d.rows.forEach((row, i) => {
			for (let j = 0; j < cols; j++) {
				const t = row[j];
				if (t === "#") continue;
				const when = seen.get((i + 1) * 1000 + j + 1);
				const heat = when === undefined ? -1 : Math.max(0, 1 - (step - when) / 260);
				box(j + 1, i + 1, heat < 0 ? "#241c14" : `rgb(${70 + heat * 185},${48 + heat * 120},${28 + heat * 50})`);
				if (t === "+") box(j + 1, i + 1, "#8a6a48", c * 0.25);
				if (LOCKS[t]) box(j + 1, i + 1, LOCKS[t], when === undefined ? 0 : c * 0.3);
			}
		});
		for (const key of d.keys) {
			const got = seen.has(key.y * 1000 + key.x);
			const [x, y] = [ox + (key.x - 0.5) * c, oy + (key.y - 0.5) * c];
			g.beginPath(); g.arc(x, y, c * (got ? 0.4 : 0.8), 0, 7);
			g.fillStyle = LOCKS[key.lock]; g.fill();
			if (!got) { g.lineWidth = 2; g.strokeStyle = "#fff"; g.stroke(); }
		}
		for (const [p, color] of [[d.start, "#ffffff"], [d.goal, "#e8472b"]]) { box(p.x, p.y, color, -c * 0.2); }
	};
}
