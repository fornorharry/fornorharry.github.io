import { paint } from "./highlight.js";

const REPO = "https://github.com/fornorharry/fornorharry.github.io/blob/main/";
const calm = matchMedia("(prefers-reduced-motion: reduce)");

/** Matches a 2D canvas to its size on screen. Returns that size in CSS pixels. */
export function fit(canvas) {
	const ratio = Math.min(devicePixelRatio || 1, 2);
	const [w, h] = [canvas.clientWidth, canvas.clientHeight];
	if (canvas.width !== Math.round(w * ratio) || canvas.height !== Math.round(h * ratio)) {
		canvas.width = Math.round(w * ratio);
		canvas.height = Math.round(h * ratio);
	}
	canvas.getContext("2d").setTransform(ratio, 0, 0, ratio, 0, 0);
	return [w, h];
}

// ---- live demos: loaded when they're close, running only while on screen ----

const running = new Map();
let clock = 0;
function loop(now) {
	const dt = clock ? Math.min((now - clock) / 1000, 0.1) : 0.016;
	clock = now;
	for (const [root, demo] of running) {
		demo.time += dt;
		try {
			demo.frame(dt, demo.time);
		} catch (e) {
			fail(root, e);
		}
	}
	if (running.size) requestAnimationFrame(loop);
	else clock = 0;
}
function fail(root, error) {
	console.error(root.dataset.demo, error);
	running.delete(root);
	root.dataset.state = "failed";
	const note = document.createElement("p");
	note.className = "failed";
	note.textContent = `This demo couldn't start here: ${error.message}`;
	(root.querySelector("canvas") ?? root.lastElementChild).after(note);
}
const demos = new Map();
const play = (root) => {
	const demo = demos.get(root);
	if (!demo?.frame || !demo.visible || demo.paused || running.has(root)) return;
	running.set(root, demo);
	if (running.size === 1) requestAnimationFrame(loop);
};
const near = new IntersectionObserver((entries) => {
	for (const { isIntersecting, target: root } of entries) {
		if (!isIntersecting) continue;
		near.unobserve(root);
		root.dataset.state = "loading";
		import(`./demos/${root.dataset.demo}.js`).then((m) => m.default(root)).then((frame) => {
			const demo = demos.get(root);
			root.dataset.state = "ready";
			demo.frame = frame;
			demo.time = 0;
			if (frame && calm.matches) {
				// Draw one still frame and wait to be asked.
				demo.paused = true;
				frame(0.016, 0);
				const button = Object.assign(document.createElement("button"), { className: "start", textContent: "Play this demo" });
				button.onclick = () => { demo.paused = false; button.remove(); play(root); };
				root.append(button);
			}
			play(root);
		}).catch((e) => fail(root, e));
	}
}, { rootMargin: "500px" });
const seen = new IntersectionObserver((entries) => {
	for (const { isIntersecting, target: root } of entries) {
		demos.get(root).visible = isIntersecting;
		if (isIntersecting) play(root);
		else running.delete(root);
	}
});
for (const root of document.querySelectorAll("[data-demo]")) {
	demos.set(root, { visible: false });
	near.observe(root);
	seen.observe(root);
}

// ---- the reel at the top ----

const reel = document.querySelector(".reel video");
const hold = document.querySelector(".reel button");
if (reel) {
	const label = () => (hold.textContent = reel.paused ? "Play reel" : "Pause reel");
	if (calm.matches) {
		reel.autoplay = false;
		reel.pause();
	}
	hold.onclick = () => (reel.paused ? reel.play() : reel.pause());
	reel.onplay = reel.onpause = label;
	label();
	new IntersectionObserver(([e]) => {
		if (!e.isIntersecting && !reel.paused) { reel.pause(); reel.dataset.away = "1"; }
		else if (e.isIntersecting && reel.dataset.away) { delete reel.dataset.away; reel.play().catch(() => {}); }
	}).observe(reel);
}
// One film at a time.
const films = [...document.querySelectorAll(".film video")];
for (const film of films) film.addEventListener("play", () => { for (const other of films) if (other !== film) other.pause(); });

// ---- before and after ----

for (const slider of document.querySelectorAll(".wipe input")) slider.oninput = () => slider.parentElement.style.setProperty("--at", `${slider.value}%`);

// ---- source viewer: shows the real files from the repo ----

const viewer = document.querySelector("#source");
const [tabs, code, gutter, link] = [".tabs", ".code", ".gutter", ".hub"].map((s) => viewer.querySelector(s));
async function open(path) {
	for (const tab of tabs.children) tab.setAttribute("aria-current", String(tab.dataset.path === path));
	link.href = REPO + path;
	code.textContent = "Loading…";
	gutter.textContent = "";
	try {
		const reply = await fetch(path);
		if (!reply.ok) throw new Error(`${reply.status}`);
		const text = (await reply.text()).replace(/\r/g, "").trimEnd();
		code.innerHTML = paint(text, path.split(".").pop());
		gutter.textContent = Array.from({ length: text.split("\n").length }, (_, i) => i + 1).join("\n");
	} catch {
		code.textContent = "This file couldn't be loaded. The GitHub link above has it.";
	}
	viewer.querySelector(".scroll").scrollTo(0, 0);
}
document.addEventListener("click", (e) => {
	const button = e.target.closest("[data-src]");
	if (!button) return;
	const paths = button.dataset.src.split(/\s+/).filter(Boolean);
	tabs.replaceChildren(...paths.map((path) => {
		const tab = Object.assign(document.createElement("button"), { type: "button", textContent: path.split("/").pop() });
		tab.dataset.path = path;
		tab.onclick = () => open(path);
		return tab;
	}));
	viewer.showModal();
	open(paths[0]);
});
viewer.addEventListener("click", (e) => e.target === viewer && viewer.close());
viewer.querySelector(".close").onclick = () => viewer.close();
