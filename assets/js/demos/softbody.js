import { fit } from "../site.js";

const COLORS = ["#f39a41", "#b3420f", "#ffd27a", "#0c2a2a", "#2f8f86", "#120d08"];

export default async function (root) {
	const canvas = root.querySelector("canvas");
	const g = canvas.getContext("2d");
	const { instance } = await WebAssembly.instantiate(await (await fetch("systems/cpp/softbody/softbody.wasm")).arrayBuffer());
	const c = instance.exports;
	c._initialize?.();
	let size = [0, 0], flipped = false, holding = false, waiting = [];
	const colors = [];
	const drop = (x, y, r) => {
		const i = c.addBody(x, y, r, 20, 0.25 + Math.random() * 0.6);
		if (i >= 0) colors[i] = COLORS[Math.floor(Math.random() * COLORS.length)];
	};
	const start = () => {
		size = fit(canvas);
		c.reset(...size);
		const many = Math.round(Math.min(30, 9 + size[0] / 60));
		// One per column, a row at a time, so none starts inside another.
		const across = Math.max(2, Math.floor(size[0] / (size[0] > 700 ? 190 : 124)));
		const wide = size[0] / across;
		waiting = Array.from({ length: many }, (_, i) => {
			const r = 22 + Math.random() ** 2 * (wide * 0.44 - 22);
			return { after: Math.floor(i / across) * 0.75 + Math.random() * 0.1, x: wide * ((i % across) + 0.5) + (Math.random() - 0.5) * (wide - 2 * r - 6), r };
		});
	};
	start();
	const spot = (e) => {
		const box = canvas.getBoundingClientRect();
		return [e.clientX - box.left, e.clientY - box.top];
	};
	canvas.addEventListener("pointerdown", (e) => {
		const p = spot(e);
		holding = c.grab(...p, 60) >= 0;
		if (holding) canvas.setPointerCapture(e.pointerId);
		else drop(...p, 24 + Math.random() * 34);
	});
	canvas.addEventListener("pointermove", (e) => holding && c.drag(...spot(e)));
	for (const type of ["pointerup", "pointercancel"]) canvas.addEventListener(type, () => { holding = false; c.release(); });
	const [flip, again] = root.querySelectorAll("button[data-do]");
	flip.onclick = () => { flipped = !flipped; c.setGravity(0, flipped ? -900 : 900); };
	again.onclick = start;
	c.setGravity(0, 900);
	let clock = 0;
	return (dt) => {
		if (Math.abs(canvas.clientWidth - size[0]) > 40) start();
		const [w, h] = fit(canvas);
		clock += Math.min(dt, 0.05);
		waiting = waiting.filter((b) => (b.after -= dt) > 0 || drop(b.x, b.r + 4, b.r));
		while (clock > 1 / 60) { c.step(1 / 60); clock -= 1 / 60; }
		g.clearRect(0, 0, w, h);
		const points = new Float32Array(c.memory.buffer, c.points());
		for (let b = 0; b < c.bodyTotal(); b++) {
			const [first, n] = [c.firstPoint(b), c.pointTotal(b)];
			const p = (i) => [points[(first + (i % n)) * 2], points[(first + (i % n)) * 2 + 1]];
			g.beginPath();
			for (let i = 0; i < n; i++) {
				const [a, z] = [p(i), p(i + 1)];
				const mid = [(a[0] + z[0]) / 2, (a[1] + z[1]) / 2];
				if (!i) { const l = p(n - 1); g.moveTo((l[0] + a[0]) / 2, (l[1] + a[1]) / 2); }
				g.quadraticCurveTo(...a, ...mid);
			}
			g.fillStyle = colors[b];
			g.fill();
		}
	};
}
