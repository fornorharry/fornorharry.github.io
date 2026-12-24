// Fills an in-memory SQLite database with twelve weeks of made-up players, some of them
// cheating, then runs the queries and checks them against what was planted.
//   node run.mjs [out.json]
import assert from "node:assert/strict";
import fs from "node:fs";
import { DatabaseSync } from "node:sqlite";

const dir = new URL(".", import.meta.url);
const read = (name) => fs.readFileSync(new URL(name, dir), "utf8");
const db = new DatabaseSync(":memory:");
db.exec(read("schema.sql"));

let seed = 11;
const random = () => ((seed = (seed * 48271) % 2147483647) / 2147483647);
const start = Date.UTC(2026, 8, 7);
const day = (n) => new Date(start + n * 864e5).toISOString().slice(0, 10);
const DAYS = 84;
const addPlayer = db.prepare("INSERT INTO players VALUES (?, ?)");
const addSession = db.prepare("INSERT INTO sessions VALUES (?, ?, ?)");
const addRow = db.prepare("INSERT INTO ledger (player, day, reason, amount, trade) VALUES (?, ?, ?, ?, ?)");

db.exec("BEGIN");
const joined = [];
for (let id = 1; id <= 4000; id++) {
	const first = Math.floor(random() ** 0.8 * DAYS);
	joined[id] = first;
	addPlayer.run(id, day(first));
}
let trade = 0;
const cheats = new Set([13, 1337]);
const truth = new Map([...cheats].map((id) => [id, 0]));
const honest = [];
for (let now = 0; now < DAYS; now++) {
	const online = [];
	for (let id = 1; id <= 4000; id++) {
		const age = now - joined[id];
		// An update at week 6 makes people stay longer.
		const keen = joined[id] >= 42 ? 0.75 : 0.45;
		if (age < 0 || (age > 0 && random() > keen * (age + 1) ** -0.42)) continue;
		online.push(id);
		addSession.run(id, day(now), 5 + Math.floor(random() * 90));
		addRow.run(id, day(now), "quest", 40 + Math.floor(random() * 160), null);
		if (random() < 0.6) addRow.run(id, day(now), "shop", -Math.floor(20 + random() * 100), null);
	}
	for (let i = 0; i + 1 < online.length; i += 12) {
		const [a, b] = [online[i], online[i + 1]];
		const amount = 10 + Math.floor(random() * 60);
		trade++;
		addRow.run(a, day(now), "trade", -amount, trade);
		addRow.run(b, day(now), "trade", amount, trade);
		honest.push(trade);
	}
	if (now === 60) for (const id of cheats) {
		trade++;
		addRow.run(id, day(now), "trade", 50000, trade); // Coins from nowhere.
		addRow.run(id === 13 ? 14 : 1338, day(now), "trade", -20, trade);
		const friend = id === 13 ? 99 : 2024;
		trade++;
		addRow.run(id, day(now), "trade", -30000, trade);
		addRow.run(friend, day(now), "trade", 30000, trade);
		truth.set(friend, 1);
	}
}
db.exec("COMMIT");

const timed = (name) => {
	const began = performance.now();
	const rows = db.prepare(read(`${name}.sql`)).all();
	console.log(`     ${name}.sql: ${rows.length} rows in ${(performance.now() - began).toFixed(0)} ms`);
	return rows;
};
const retention = timed("retention");
const dupes = timed("dupes");
const economy = timed("economy");

for (const [id, hops] of truth) assert.equal(dupes.find((d) => d.player === id)?.hops, hops, `player ${id}`);
assert.equal(dupes.filter((d) => d.hops === 0).length, cheats.size, "an honest player was blamed for duping");
console.log("ok   both dupers and both of their friends found, nobody honest blamed as a duper");
assert.ok(retention.filter((r) => r.later === 0).every((r) => r.percent === 100));
const week1 = (from, to) => {
	const rows = retention.filter((r) => r.later === 1 && r.joined >= from && r.joined <= to);
	return rows.reduce((s, r) => s + r.percent, 0) / rows.length;
};
assert.ok(week1(6, 10) > week1(0, 5) + 5);
console.log(`ok   the week 6 update shows up: next-week retention ${week1(0, 5).toFixed(0)}% before, ${week1(6, 10).toFixed(0)}% after`);
const total = db.prepare("SELECT SUM(amount) AS n FROM ledger").get().n;
assert.equal(economy.at(-1).circulating, total);
console.log(`ok   ${total} coins in circulation, and the running total agrees`);
if (process.argv[2]) fs.writeFileSync(process.argv[2], JSON.stringify({ retention, dupes: dupes.slice(0, 8), economy }));
