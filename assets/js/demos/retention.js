// Result of systems/sql/telemetry/retention.sql, as a table shaded by value.
export default async function (root) {
	const { retention } = await (await fetch("assets/telemetry.json")).json();
	const weeks = 8, table = root.querySelector("table");
	const cell = (tag, text) => Object.assign(document.createElement(tag), { textContent: text });
	const head = document.createElement("tr");
	head.append(cell("th", "Joined"), ...Array.from({ length: weeks }, (_, i) => cell("th", i ? `+${i} wk` : "Week 0")));
	const rows = Array.from({ length: 11 }, (_, joined) => {
		const row = document.createElement("tr");
		row.append(cell("th", `Week ${joined + 1}`));
		for (let later = 0; later < weeks; later++) {
			const hit = retention.find((r) => r.joined === joined && r.later === later);
			const td = cell("td", hit ? `${Math.round(hit.percent)}%` : "");
			if (hit) {
				const t = Math.max(0, Math.min((hit.percent - 25) / 75, 1));
				td.style.background = `color-mix(in oklab, #0c2a2a ${Math.round(t * 100)}%, #dcebe7)`;
				td.style.color = t > 0.52 ? "#fff" : "#120d08";
				td.title = `${hit.percent}% of the ${hit.players} players who joined in week ${joined + 1} played ${later} weeks later`;
			}
			row.append(td);
		}
		return row;
	});
	table.tHead.replaceChildren(head);
	table.tBodies[0].replaceChildren(...rows);
	return null;
}
