import { test } from "node:test";
import assert from "node:assert/strict";
import { wrapRegionLabel } from "../components/graph-canvas.ts";
import { buildMapLayout, mapLevelAt, mapLevelScale, mapLevelWeights, packLinked, type MapRect } from "../components/graph-map.ts";
import { insideRadial } from "../components/graph-radial.ts";
import { buildSemanticClusters } from "../src/core/semantic-hierarchy.ts";

const node = (id: string, path?: [string, string, string, string]) => ({
	id,
	label: `Name of ${id}`,
	...(path ? { taxonomy: { domain: path[0], discipline: path[1], topic: path[2], conceptGroup: path[3] } } : {}),
});
const nodes = [
	...[1, 2, 3].map((i) => node(`a${i}`, ["Mathematics", "Algebra", "Groups", "Axioms"])),
	...[1, 2].map((i) => node(`b${i}`, ["Mathematics", "Algebra", "Rings", "Ideals"])),
	...[1, 2].map((i) => node(`c${i}`, ["Mathematics", "Logic", "Proof", "Induction"])),
	...[1, 2].map((i) => node(`d${i}`, ["Physics", "Optics", "Waves", "Diffraction"])),
	node("loose"),
];
const build = (input = nodes) =>
	buildMapLayout({
		nodes: input,
		edges: [{ from: "a3", to: "a1" }, { from: "a2", to: "a1" }, { from: "a1", to: "c1" }, { from: "c2", to: "d1" }],
		arguments: [{ premises: ["a2", "a3"], conclusion: "a1" }, { premises: ["a1"], conclusion: "c1" }],
		clusters: buildSemanticClusters(input),
		measure: (text, font) => text.length * font * 0.5,
		wrap: wrapRegionLabel,
	});
const overlap = (a: MapRect, b: MapRect) => a.x < b.x + b.w - 1e-6 && b.x < a.x + a.w - 1e-6 && a.y < b.y + b.h - 1e-6 && b.y < a.y + a.h - 1e-6;

test("every node gets one place, inside each of its areas", () => {
	const map = build();
	assert.equal(map.rows.size, nodes.length);
	for (const block of map.blocks) {
		for (const id of block.members) {
			const row = map.rows.get(id)!;
			assert.ok(row.x >= block.x && row.y >= block.y && row.y + row.h <= block.y + block.h + 1e-6, `${id} in ${block.id}`);
		}
	}
	assert.ok(map.blocks.some((b) => b.label === "Uncategorized" && b.members.includes("loose")));
});

test("areas on one level and names never overlap", () => {
	const map = build();
	for (const set of [map.blocks.filter((b) => b.level === 1), map.blocks.filter((b) => b.level === 2), map.blocks.filter((b) => b.level === 4), [...map.rows.values()]]) {
		set.forEach((a, i) => set.slice(i + 1).forEach((b) => assert.ok(!overlap(a, b))));
	}
});

test("premises come before their conclusion, and links are sorted by reach", () => {
	const map = build();
	assert.ok(map.rows.get("a2")!.y < map.rows.get("a1")!.y);
	assert.deepEqual(map.brackets.map((b) => b.conclusion), ["a1"]);
	assert.deepEqual(map.crossings.map((e) => e.to), ["c1", "d1"]);
	assert.equal(map.links[2].length, 2);
});

test("the map does not depend on input order", () => {
	const places = (map: ReturnType<typeof build>) => Object.fromEntries([...map.rows].map(([id, r]) => [id, [r.x, r.y]]));
	assert.deepEqual(places(build([...nodes].reverse())), places(build()));
});

test("linked items are packed closer together than unlinked ones", () => {
	const items = Array.from({ length: 16 }, (_, i) => ({ id: `i${String(i).padStart(2, "0")}`, w: 100, h: 100 }));
	const links = new Map([["i00", new Map([["i15", 5]])], ["i15", new Map([["i00", 5]])]]);
	const gap = (l: typeof links) => {
		const { at } = packLinked(items, 10, 1.5, l);
		return Math.hypot(at.get("i00")!.x - at.get("i15")!.x, at.get("i00")!.y - at.get("i15")!.y);
	};
	assert.ok(gap(links) < gap(new Map()));
});

test("one level leads at each zoom", () => {
	for (const level of [1, 2, 3, 4, 5]) assert.equal(mapLevelAt(0.1, mapLevelScale(0.1, level)), level);
	for (const k of [0.1, 0.15, 0.2, 0.3, 0.5, 0.9, 2]) {
		const w = mapLevelWeights(0.1, k);
		assert.ok(Math.abs(w[2] + w[3] + w.detail - 1) < 1e-9);
	}
	assert.equal(mapLevelWeights(1.5, 1.5).detail, 1, "a small graph shows its propositions at once");
});

const radialOf = (input = nodes) =>
	buildMapLayout({
		nodes: input,
		edges: [{ from: "a3", to: "a1" }, { from: "a1", to: "c1" }, { from: "c2", to: "d1" }],
		arguments: [{ premises: ["a3"], conclusion: "a1" }],
		clusters: buildSemanticClusters(input),
		measure: (text, font) => text.length * font * 0.5,
		wrap: wrapRegionLabel,
		shape: "radial",
	});

test("the radial layout holds every name inside its bounds, without overlaps", () => {
	const many = Array.from({ length: 400 }, (_, i) => node(`n${i}`, [`D${i % 5}`, `S${i % 20}`, `T${i % 80}`, "G"]));
	for (const input of [nodes, many, [node("only")]]) {
		const map = radialOf(input);
		const { a, b, center } = map.radial!;
		const rows = [...map.rows.values()];
		assert.equal(rows.length, input.length);
		for (const r of rows) for (const x of [r.x, r.x + r.w]) for (const y of [r.y, r.y + r.h]) assert.ok(insideRadial(a, b, x - center.x, y - center.y), r.id);
		rows.forEach((p, i) => rows.slice(i + 1).forEach((q) => assert.ok(!overlap(p, q))));
	}
});

test("every branch of the radial layout leads back to the one starting node", () => {
	const { radial, blocks } = radialOf();
	const key = (p: { x: number; y: number }) => `${p.x},${p.y}`;
	const parent = new Map(radial!.branches.map((b) => [key(b.to), key(b.from)]));
	for (const b of radial!.branches) {
		let at = key(b.to);
		for (let i = 0; at !== key(radial!.center); i++) {
			assert.ok(i < 4 && parent.has(at));
			at = parent.get(at)!;
		}
	}
	for (const b of blocks) if (b.level === 3) assert.ok(parent.has(key(b.node!)), b.id);
});

test("the radial layout does not depend on input order", () => {
	const places = (map: ReturnType<typeof radialOf>) => Object.fromEntries([...map.rows].map(([id, r]) => [id, [r.x, r.y]]));
	assert.deepEqual(places(radialOf([...nodes].reverse())), places(radialOf()));
});
