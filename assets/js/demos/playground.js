import { compile, Runtime } from "../luau/runtime.js";
import { paint } from "../highlight.js";

const EXAMPLES = {
	"Weighted loot": `--!strict
type Drop = { Name: string, Weight: number }

local drops: { Drop } = {
	{ Name = "Rusty bolt", Weight = 70 },
	{ Name = "Diving lamp", Weight = 25 },
	{ Name = "Captain's log", Weight = 5 },
}

local function roll(rng: () -> number): string
	local total = 0
	for _, drop in drops do total += drop.Weight end
	local pick = rng() * total
	for _, drop in drops do
		pick -= drop.Weight
		if pick < 0 then return drop.Name end
	end
	return drops[1].Name
end

local counts: { [string]: number } = {}
for _ = 1, 10_000 do
	local name = roll(math.random)
	counts[name] = (counts[name] or 0) + 1
end
for _, drop in drops do
	print(\`{drop.Name}: {counts[drop.Name] / 100}%\`)
end`,
	"Coroutine cutscene": `local function cutscene(name: string)
	return coroutine.wrap(function()
		for _, beat in { "fades in", "looks at the sea", "leaves" } do
			coroutine.yield(\`{name} {beat}\`)
		end
		return nil
	end)
end

local captain, diver = cutscene("Captain"), cutscene("Diver")
while true do
	local a, b = captain(), diver()
	if not a then break end
	print(a)
	print("    " .. b)
end`,
	"Vectors and buffers": `-- Native vectors, and a position squeezed into 6 bytes.
local at = vector.create(12.5, 80.25, -340)
local packet = buffer.create(6)
for i, v in { at.x, at.y, at.z } do
	buffer.writei16(packet, (i - 1) * 2, math.round(v * 32))
end

local back = vector.create(
	buffer.readi16(packet, 0) / 32,
	buffer.readi16(packet, 2) / 32,
	buffer.readi16(packet, 4) / 32
)
print("sent", at)
print("got ", back)
print("off by", vector.magnitude(at - back))`,
	"A mistake": `local player = { Name = "Diver", Coins = 40 }

local function buy(cost: number)
	player.Coins -= cost
	return player.Inventory.Items
end

print(buy(15))`,
};

export default async function (root) {
	const input = root.querySelector("textarea"), glass = root.querySelector(".glass"), out = root.querySelector("output"), pick = root.querySelector("select"), view = root.querySelector("[data-do]");
	let showJs = false, timer;
	const run = () => {
		glass.innerHTML = `${paint(input.value, "luau")}\n`;
		const lines = [];
		out.classList.remove("bad");
		try {
			if (showJs) {
				out.textContent = compile(input.value, { guard: false }).js;
				return;
			}
			const rt = new Runtime({ guard: true, budget: 3_000_000, print: (t) => lines.length < 400 && lines.push(t) });
			rt.run(input.value, "script");
			out.textContent = lines.join("\n") || "Nothing was printed.";
		} catch (e) {
			out.classList.add("bad");
			out.textContent = [...lines, e.message].join("\n");
		}
	};
	pick.replaceChildren(...Object.keys(EXAMPLES).map((name) => new Option(name)));
	const choose = () => { input.value = EXAMPLES[pick.value]; input.scrollTop = 0; run(); };
	pick.onchange = choose;
	input.oninput = () => { glass.innerHTML = `${paint(input.value, "luau")}\n`; clearTimeout(timer); timer = setTimeout(run, 250); };
	input.onscroll = () => { glass.scrollTop = input.scrollTop; glass.scrollLeft = input.scrollLeft; };
	view.onclick = () => { showJs = !showJs; view.textContent = showJs ? "Show the output" : "Show the JavaScript"; run(); };
	choose();
	return null;
}
