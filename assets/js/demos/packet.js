import { runLuau } from "../luau.js";
import { toJs } from "../luau/runtime.js";

const GLUE = `
local Packet = require("./systems/luau/packet/src/Packet")
local Shot = Packet.define({
	{ "Tick", Packet.uint(16) },
	{ "Weapon", Packet.enum({ "Pistol", "Rifle", "Shotgun", "Sniper", "Launcher" }) },
	{ "Origin", Packet.position(-1024, 1024, 0.05) },
	{ "Aim", Packet.direction(20) },
	{ "Critical", Packet.bool },
	{ "Combo", Packet.optional(Packet.uint(4)) },
	{ "Hits", Packet.list(Packet.uint(12), 7) },
})
local tick = math.random(1000, 60000)
local function bits(data)
	local out = {}
	for i = 0, buffer.len(data) - 1 do out[i + 1] = buffer.readu8(data, i) end
	return out
end
return {
	Fire = function()
		tick = (tick + math.random(1, 9)) % 65536
		local hits = {}
		for i = 1, math.random(0, 4) do hits[i] = math.random(0, 4095) end
		local shot = {
			Tick = tick,
			Weapon = ({ "Pistol", "Rifle", "Shotgun", "Sniper", "Launcher" })[math.random(1, 5)],
			Origin = vector.create(math.random(-9000, 9000) / 10, math.random(20, 900) / 10, math.random(-9000, 9000) / 10),
			Aim = vector.normalize(vector.create(math.random() - 0.5, math.random() * 0.3 - 0.15, math.random() - 0.5)),
			Critical = math.random() < 0.3,
			Combo = if math.random() < 0.6 then math.random(1, 9) else nil,
			Hits = hits,
		}
		local data = Shot:Encode(shot)
		return { Sent = shot, Got = Shot:Decode(data), Spans = (Shot:Layout(shot)), Bytes = bits(data) }
	end,
	Tamper = function(bytes)
		local data = buffer.create(#bytes)
		for i, b in bytes do buffer.writeu8(data, i - 1, b) end
		return Shot:Decode(data) ~= nil
	end,
}`;

export default async function (root) {
	const game = await runLuau(GLUE);
	const [table, says] = [root.querySelector("tbody"), root.querySelector("output")];
	const show = (v) => (Array.isArray(v) ? (v.length ? v.map((n) => +n.toFixed(2)).join(", ") : "none") : v === undefined ? "none" : v === true ? "yes" : v === false ? "no" : String(v));
	let last;
	const fire = () => {
		last = game.Fire();
		const { Spans, Got, Sent, Bytes } = toJs(last);
		const bit = (i) => (Bytes[i >> 3] >> (i & 7)) & 1;
		table.replaceChildren(...Spans.map(({ Name, From, To }) => {
			const row = document.createElement("tr");
			const cells = [Name, Array.from({ length: To - From }, (_, k) => bit(From + k)).join(""), show(Got[Name])].map((t, i) => {
				const c = document.createElement(i ? "td" : "th");
				c.textContent = t;
				return c;
			});
			row.append(...cells);
			return row;
		}));
		const json = new TextEncoder().encode(JSON.stringify(Sent)).length;
		says.textContent = `${Bytes.length} bytes. The same shot as JSON is ${json}.`;
	};
	const [again, tamper] = root.querySelectorAll("button[data-do]");
	again.onclick = fire;
	tamper.onclick = () => {
		let refused = 0;
		const bytes = last.get("Bytes");
		const keep = [...bytes.arr];
		for (let i = 0; i < 1000; i++) {
			const cut = Math.floor(Math.random() * keep.length);
			bytes.arr = i % 2 ? keep.slice(0, cut) : keep.map(() => Math.floor(Math.random() * 256));
			if (!game.Tamper(bytes)) refused++;
		}
		bytes.arr = keep;
		says.textContent = `1,000 forged packets sent. ${refused} refused, ${1000 - refused} happened to be legal shots, none caused an error.`;
	};
	fire();
	return null;
}
