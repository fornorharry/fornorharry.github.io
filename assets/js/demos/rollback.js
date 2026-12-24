import { fit } from "../site.js";

// Replays a match recorded by the Rust program. Each row holds what both players saw.
export default async function (root) {
	const { ticks } = await (await fetch("assets/rollback.json")).json();
	const screens = [...root.querySelectorAll("canvas")];
	const pens = screens.map((c) => c.getContext("2d"));
	const trails = [[], []];
	let at = 0;
	const COLORS = ["#f39a41", "#0c2a2a"];
	return (dt) => {
		const before = Math.floor(at);
		at = (at + Math.min(dt, 0.05) * 60) % ticks.length;
		if (at < before) trails.forEach((t) => (t.length = 0));
		const now = Math.floor(at);
		for (let k = before; k <= now && at >= before; k++) for (const p of [0, 1]) {
			trails[p].push(ticks[k].slice(p * 8, p * 8 + 4));
			if (trails[p].length > 26) trails[p].shift();
		}
		pens.forEach((g, p) => {
			const [w, h] = fit(screens[p]);
			const row = ticks[now], me = p * 8, them = 8 - me;
			const strip = 54, r = Math.min(w, h - strip) / 2 - 4, s = r / 21;
			const X = (v) => w / 2 + v * s, Y = (v) => r + 4 + v * s;
			g.clearRect(0, 0, w, h);
			g.fillStyle = "#efece6";
			g.beginPath(); g.arc(X(0), Y(0), 20 * s, 0, 7); g.fill();
			trails[p].forEach((t, i) => {
				for (const b of [0, 1]) {
					g.globalAlpha = (i / trails[p].length) * 0.16;
					g.fillStyle = COLORS[b];
					g.beginPath(); g.arc(X(t[b * 2]), Y(t[b * 2 + 1]), 2 * s, 0, 7); g.fill();
				}
			});
			g.globalAlpha = 1;
			for (const b of [0, 1]) {
				g.fillStyle = COLORS[b];
				g.beginPath(); g.arc(X(row[me + b * 2]), Y(row[me + b * 2 + 1]), 2 * s, 0, 7); g.fill();
				// Where the other player's screen has this ball right now.
				g.strokeStyle = COLORS[b]; g.lineWidth = 1.5; g.setLineDash([4, 4]);
				g.beginPath(); g.arc(X(row[them + b * 2]), Y(row[them + b * 2 + 1]), 2 * s, 0, 7); g.stroke();
				g.setLineDash([]);
			}
			// The last few seconds of rollbacks, one bar a frame.
			const wide = Math.floor(w / 3);
			for (let k = 0; k < wide; k++) {
				const t = ticks[now - wide + k + 1];
				if (!t) continue;
				const back = t[me + 4];
				g.fillStyle = back ? "#b3420f" : "#d8d3c8";
				g.fillRect(k * 3, h - 4 - back * 4.4, 2, 2 + back * 4.4);
			}
		});
	};
}
