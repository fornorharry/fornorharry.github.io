import { Stage, add, cross, hex, len, mix, mul, sub, unit } from "../../../systems/javascript/stage/stage.js";
import { runLuau } from "../luau.js";

const GLUE = `
local Track = require("./systems/luau/coaster/src/Track")
local Coaster = require("./systems/luau/coaster/src/Coaster")
local Layouts = require("./systems/luau/coaster/src/Layouts")
local nodes = table.clone(Layouts.NorthSea)
local track = Track.new(nodes)
local coaster = Coaster.new(track, { Trains = 3, Dwell = 3 })
local function push(out, v)
	table.insert(out, v.x) table.insert(out, v.y) table.insert(out, v.z)
end
local function rebuild()
	track = Track.new(nodes)
	coaster:SetTrack(track)
end
return {
	Samples = function()
		local out = {}
		for i = 1, track.Count do
			push(out, track.Points[i]) push(out, track.Tangents[i]) push(out, track.Ups[i])
		end
		return out
	end,
	Kinds = function() return track.Kinds end,
	Nodes = function()
		local out = {}
		for _, n in nodes do push(out, n.Position) end
		return out
	end,
	Move = function(i, x, y, z)
		nodes[i] = { Position = vector.create(x, y, z), Kind = nodes[i].Kind, Roll = nodes[i].Roll }
		rebuild()
	end,
	Reset = function() nodes = table.clone(Layouts.NorthSea) rebuild() end,
	Step = function(dt)
		coaster:Step(dt)
		for _, train in coaster.Trains do
			if train.State == "Stuck" then coaster:Rescue(train) end
		end
	end,
	Cars = function()
		local out = {}
		for _, train in coaster.Trains do
			for car = 1, coaster.Cars do
				local p, t, u = coaster:CarFrame(train, car)
				push(out, p) push(out, t) push(out, u)
			end
		end
		return out
	end,
	Speed = function() return coaster.Trains[1].Speed end,
	Force = function() return coaster.Trains[1].Vertical end,
	Stop = function(on) coaster:EmergencyStop(on) end,
}`;
const ORANGE = hex("#f39a41"), EMBER = hex("#b3420f"), STEEL = hex("#6d7f7d"), PALE = hex("#c9c8c0"), INK = hex("#1b2322"), LAMP = hex("#ffd27a"), RED = [1, 0.12, 0.05];
const at = (a, i) => [a[i], a[i + 1], a[i + 2]];

export default async function (root) {
	const canvas = root.querySelector("canvas");
	const read = root.querySelector("output");
	const game = await runLuau(GLUE);
	const stage = new Stage(canvas, { fogDensity: 0.0033, sunColor: [0.42, 0.62, 0.68] });
	let samples, nodes, held = -1, hover = -1, angle = 0.6, turning = null, ride = false, stopped = false;

	const build = () => {
		samples = game.Samples().arr;
		nodes = game.Nodes().arr;
		const kinds = game.Kinds().arr;
		const n = samples.length / 9;
		stage.statics((s) => {
			for (let i = 0; i < n; i += 2) {
				const j = (i + 2) % n;
				const [p, t, u] = [at(samples, i * 9), at(samples, i * 9 + 3), at(samples, i * 9 + 6)];
				const [q, t2, u2] = [at(samples, j * 9), at(samples, j * 9 + 3), at(samples, j * 9 + 6)];
				const r = unit(cross(t, u)), r2 = unit(cross(t2, u2));
				for (const side of [-1.15, 1.15]) s.beam(add(p, mul(r, side)), add(q, mul(r2, side)), 0.34, 0.34, ORANGE, 0.05, u);
				const spine = [add(p, mul(u, -1.3)), add(q, mul(u2, -1.3))];
				s.beam(...spine, 0.75, 0.75, kinds[i] === "Boost" ? LAMP : kinds[i] ? PALE : EMBER, kinds[i] === "Boost" ? 0.5 : 0.02, u);
				if (i % 4 === 0) {
					s.beam(add(p, mul(r, -1.15)), spine[0], 0.22, 0.22, EMBER);
					s.beam(add(p, mul(r, 1.15)), spine[0], 0.22, 0.22, EMBER);
				}
				if (i % 14 === 0 && u[1] > 0.35 && p[1] > 5) {
					// A leg, unless there's track in the way below.
					let clear = true;
					for (let k = 0; k < n && clear; k += 2) {
						const o = at(samples, k * 9);
						clear = !(o[1] < p[1] - 4 && Math.hypot(o[0] - p[0], o[2] - p[2]) < 3.4);
					}
					if (clear) s.beam(spine[0], [spine[0][0], -8, spine[0][2]], 0.9, 0.9, STEEL);
				}
				if (i % 36 === 0 && p[1] > 12) stage.lamp(add(p, mul(u, -2.2)), LAMP, 70, 2.2);
			}
			// Station.
			for (const [x, w] of [[1, 50]]) {
				s.block(x, 7.1, 71.4, w, 0.8, 7, PALE);
				s.block(x, 16.4, 69.5, w + 4, 0.5, 13, INK);
				s.block(x, 16.4, 63, w + 4, 0.9, 0.5, ORANGE, 0.3);
				for (let k = -2; k <= 2; k++) {
					s.block(x + k * 11.5, 2, 72.5, 1.2, 28, 1.2, STEEL);
					stage.lamp([x + k * 11.5, 15.3, 68], LAMP, 150, 3);
				}
			}
			rig(s, stage, -150, -170);
		});
	};
	const rig = (s, st, x, z) => {
		for (const dx of [-18, 18]) for (const dz of [-12, 12]) s.block(x + dx, 10, z + dz, 3, 44, 3, EMBER);
		s.block(x, 32, z, 50, 3, 34, STEEL);
		s.block(x + 12, 40, z, 20, 13, 24, PALE);
		for (let k = 0; k < 7; k++) s.block(x - 10, 37 + k * 7, z, 11 - k * 1.3, 0.7, 11 - k * 1.3, EMBER);
		for (const dx of [-1, 1]) for (const dz of [-1, 1]) s.beam([x - 10 + dx * 5.5, 33, z + dz * 5.5], [x - 10 + dx, 82, z + dz], 0.8, 0.8, EMBER);
		for (let k = -2; k <= 2; k++) st.lamp([x + k * 11, 30, z + 17], LAMP, 260, 5);
		for (let k = 0; k < 3; k++) st.lamp([x + 4 + k * 8, 42, z + 12.5], LAMP, 160, 4);
		st.lamp([x - 10, 84, z], RED, 200, 7);
	};
	build();

	const nearest = (e) => {
		const box = canvas.getBoundingClientRect();
		let best = -1, reach = e.pointerType === "touch" ? 30 : 20;
		for (let i = 0; i < nodes.length / 3; i++) {
			const p = stage.view && stage.project(at(nodes, i * 3));
			const d = p ? Math.hypot(p[0] - (e.clientX - box.left), p[1] - (e.clientY - box.top)) : 1e9;
			if (d < reach) [best, reach] = [i, d];
		}
		return ride ? -1 : best;
	};
	canvas.addEventListener("pointerdown", (e) => {
		held = nearest(e);
		if (held < 0) turning = e.clientX;
		canvas.setPointerCapture(e.pointerId);
	});
	canvas.addEventListener("pointermove", (e) => {
		if (held >= 0) {
			// Sideways follows the camera, up and down is height.
			const p = at(nodes, held * 3);
			const { eye, target, fov = stage.look.fov } = stage.camera;
			const f = unit(sub(target, eye)), r = unit(cross(f, [0, 1, 0]));
			const scale = (2 * len(sub(p, eye)) * Math.tan(fov / 2)) / canvas.clientHeight;
			const to = add(p, mul(r, e.movementX * scale));
			game.Move(held + 1, Math.max(-140, Math.min(140, to[0])), Math.max(7, Math.min(90, p[1] - e.movementY * scale)), Math.max(-120, Math.min(120, to[2])));
			build();
		} else if (turning !== null) {
			angle -= (e.clientX - turning) * 0.006;
			turning = e.clientX;
		} else {
			hover = nearest(e);
			canvas.style.cursor = hover >= 0 ? "grab" : "";
		}
	});
	for (const type of ["pointerup", "pointercancel"]) canvas.addEventListener(type, () => { held = -1; turning = null; });
	// A finger on a node drags it. Anywhere else, the page scrolls as usual.
	canvas.addEventListener("touchstart", (e) => {
		const t = e.changedTouches[0];
		if (nearest({ clientX: t.clientX, clientY: t.clientY, pointerType: "touch" }) >= 0) e.preventDefault();
	}, { passive: false });
	const [rideButton, stopButton, resetButton] = root.querySelectorAll("button[data-do]");
	rideButton.onclick = () => { ride = !ride; rideButton.textContent = ride ? "Get off" : "Ride the front car"; };
	stopButton.onclick = () => { stopped = !stopped; game.Stop(stopped); stopButton.textContent = stopped ? "Clear the stop" : "Emergency stop"; };
	resetButton.onclick = () => { game.Reset(); build(); };

	let told = 0, lookUp = [0, 1, 0], lookAt = null;
	return (dt, time) => {
		game.Step(Math.min(dt, 0.05));
		if (turning === null && held < 0) angle += dt * 0.05;
		const cars = game.Cars().arr;
		let camera;
		if (ride) {
			const [p, t, u] = [at(cars, 0), at(cars, 3), at(cars, 6)];
			lookUp = unit(mix(lookUp, u, 1 - Math.exp(-9 * dt)));
			lookAt = lookAt ? unit(mix(lookAt, t, 1 - Math.exp(-11 * dt))) : t;
			const eye = add(p, add(mul(u, 2.7), mul(t, 1.2)));
			camera = { eye, target: add(eye, add(mul(lookAt, 10), mul(lookUp, -1.7))), up: lookUp, fov: 1.25, focus: [0, 20, 0] };
		} else {
			const wide = canvas.clientWidth / Math.max(canvas.clientHeight, 1);
			const far = 168 * Math.max(1, 1.45 / wide);
			camera = { eye: [Math.cos(angle) * far - 8, 26 + far * 0.13, Math.sin(angle) * far], target: [-8, 27, 0] };
		}
		stage.frame(camera, (s, st) => {
			for (let c = 0; c < cars.length; c += 9) {
				const [p, t, u] = [at(cars, c), at(cars, c + 3), at(cars, c + 6)];
				const r = unit(cross(t, u)), first = (c / 9) % 5 === 0;
				const put = (up, along, side, w, h, l, color, glow) => s.box(add(p, add(mul(u, up), add(mul(t, along), mul(r, side)))), mul(r, w / 2), mul(u, h / 2), mul(t, l / 2), color, glow);
				put(0.55, 0, 0, 2.5, 0.7, 4.4, first ? LAMP : PALE, 0.02);
				put(1.2, -1.7, 0, 2.4, 1.6, 0.4, EMBER);
				put(1.2, 0.2, 0, 2.4, 1.3, 0.4, EMBER);
				for (const [a, b] of [[-0.6, -0.9], [0.6, -0.9], [-0.6, 0.9], [0.6, 0.9]]) if (!ride || c > 0) {
					put(1.4, b, a, 0.8, 1.1, 0.6, INK);
					put(2.25, b, a, 0.55, 0.6, 0.55, ORANGE);
				}
				if (first && !ride) st.lamp(add(p, add(mul(t, 3), mul(u, 0.8))), LAMP, 220, 4);
				if (first && ride && c === 0) st.lamps.push({ at: add(p, add(mul(t, 9), mul(u, 3))), color: LAMP, power: 200, size: 0 });
			}
			if (!ride) for (let i = 0; i < nodes.length / 3; i++) st.lamp(at(nodes, i * 3), i === held || i === hover ? [3, 2.4, 1.4] : [1.5, 1.5, 1.4], 0, i === held || i === hover ? 9 : 6);
		}, time);
		if ((told += dt) > 0.2) {
			told = 0;
			read.textContent = `${Math.round(game.Speed())} studs/s, ${game.Force().toFixed(1)} g`;
		}
	};
}
