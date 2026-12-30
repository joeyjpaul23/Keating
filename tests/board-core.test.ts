import { test } from "node:test";
import assert from "node:assert/strict";
import { BOARD_WIDTH, BoardInputError, boardSvg, compileFigure, describeBoard, lookWindow, placeFigure, pointAt, regionOf, scaffoldFigure } from "../src/core/board.ts";
import type { BoardItem, BoardRegion, BoardState } from "../src/core/contracts/board.ts";

const stroke = (id: string, l: number, t: number, r: number, b: number): BoardItem => ({ id, type: "Pen", color: "#18294a", width: 3, pts: [[l, t], [(l + r) / 2, b], [r, t]] });
const work: BoardState = { items: [stroke("s1", 60, 60, 300, 90), stroke("s2", 60, 140, 340, 170), stroke("s3", 60, 220, 300, 250)], paper: "Grid", dirty: [] };
const apart = (a: BoardRegion, b: BoardRegion) => a[2] <= b[0] || b[2] <= a[0] || a[3] <= b[1] || b[3] <= a[1];
const rejects = (run: () => unknown, message: RegExp) => assert.throws(run, (error: unknown) => error instanceof BoardInputError && message.test(error.message));
const box = compileFigure([{ kind: "rectangle", x: 0, y: 0, width: 200, height: 100, text: "$m g$" }]);

test("a figure lands below everything, tagged as the agent's", () => {
	const { items, region } = placeFigure(work, box, "fig_1", { title: "Block" }, {});
	assert.ok(region[1] > 250);
	assert.ok(items.every(a => a.author === "agent" && a.group === "fig_1"));
	assert.equal(new Set(items.map(a => a.id)).size, items.length);
	assert.equal(items[0]!.title, "Block");
});

test("a requested spot is honored when free and refused over the learner's work", () => {
	assert.deepEqual(placeFigure(work, box, "f", { title: "t" }, { at: { x: 600, y: 60 } }).region, [600, 60, 800, 160]);
	rejects(() => placeFigure(work, box, "f", { title: "t" }, { at: { x: 100, y: 60 } }), /covers the learner's work.*below everything/s);
	assert.equal(placeFigure(work, box, "f", { title: "t" }, { at: { x: 100, y: 60 }, overlap: true }).region[0], 100);
	rejects(() => placeFigure(work, box, "f", { title: "t" }, { at: { x: 1000, y: 60 } }), /keep x within/);
});

test("replacing addresses agent figures only", () => {
	const first = placeFigure(work, box, "fig_1", { title: "t" }, {}), state = { ...work, items: [...work.items, ...first.items] };
	const next = placeFigure(state, box, "fig_2", { title: "t" }, { replaces: "fig_1" });
	assert.deepEqual(next.region, first.region, "a revision keeps its place");
	assert.deepEqual(next.remove, first.items.map(a => a.id));
	rejects(() => placeFigure(state, box, "f", { title: "t" }, { replaces: "s1" }), /not one of your figures/);
});

test("a revision whose old place now holds learner work moves below it", () => {
	const first = placeFigure(null, box, "fig_1", { title: "t" }, {}), [l, t] = first.region;
	const state = { items: [...first.items, stroke("over", l + 20, t + 20, l + 90, t + 60)] };
	assert.ok(placeFigure(state, box, "fig_2", { title: "t" }, { replaces: "fig_1" }).region[1] > t + 60);
});

test("axes carry ticks, curves and marks, and report what does not fit", () => {
	const items = compileFigure([{ kind: "axes", axes: { xRange: [-2, 2], yRange: [0, 4], xLabel: "$x$", yLabel: "$y$", curves: [{ points: Array.from({ length: 41 }, (_, n) => [-2 + n / 10, (-2 + n / 10) ** 2]), label: "$x^2$" }], marks: [{ at: [1, 1], label: "$P$" }] } }]);
	const curve = items.find(a => a.type === "Line")!;
	assert.equal(curve.pts.length, 41);
	assert.deepEqual(curve.pts[20], [240, 360]);
	assert.ok(items.some(a => a.lines?.[0] === "−1"));
	rejects(() => compileFigure([{ kind: "axes", axes: { xRange: [2, 1], yRange: [0, 1], marks: [{ at: [5, 5] }] } }]), /xRange must be \[low, high\][\s\S]*mark 1 lies outside/);
});

test("every problem in a figure comes back at once", () => {
	rejects(() => compileFigure([{ kind: "line", points: [[0, 0]] }, { kind: "text" }, { kind: "rectangle" }, { kind: "image" }]), /element 1[\s\S]*element 2[\s\S]*element 3[\s\S]*element 4/);
});

test("a scaffold holds its partial figure inside the work area under the prompt", () => {
	const drafts = scaffoldFigure("Draw the forces on the block.", [{ kind: "rectangle", x: 300, y: -40, width: 160, height: 90 }]);
	const [prompt, area, figure] = drafts as [BoardItem, BoardItem, BoardItem];
	assert.equal(prompt.type, "Text");
	const [l, t, r, b] = regionOf([area])!, inner = regionOf([figure])!;
	assert.ok(area.dash && prompt.pts[1]![1] <= t);
	assert.ok(inner[0] >= l && inner[1] >= t && inner[2] <= r && inner[3] <= b);
	const { items } = placeFigure(work, drafts, "ask_1", { title: "t", ask: "Draw the forces on the block." }, {});
	assert.match(describeBoard({ items: [...items, stroke("answer", 200, 420, 260, 480)] }), /ask_1: to complete, "t".*the learner has drawn in it/);
});

test("pointing marks the target and puts its callout on clear paper", () => {
	const placed = pointAt(work, { region: { left: 50, top: 130, right: 350, bottom: 180 }, style: "box", label: "what happened to the 2 here?" }, "mark_1");
	assert.deepEqual(placed.items.map(a => a.type), ["Rectangle", "Text", "Arrow"]);
	assert.deepEqual(placed.target, [50, 130, 350, 180]);
	const callout = regionOf([placed.items[1]!])!;
	for (const a of work.items) assert.ok(apart(callout, regionOf([a])!), a.id);
	assert.equal(placed.remove.length, 0);
});

test("a callout still finds room on a crowded board", () => {
	const crowded = { items: Array.from({ length: 40 }, (_, n) => ({ id: `r${n}`, type: "Line", pts: Array.from({ length: 56 }, (_, k): [number, number] => [k * 20, n * 20]) })) };
	const placed = pointAt(crowded, { region: { left: 0, top: 300, right: 1100, bottom: 330 }, style: "underline", label: "here" }, "m");
	assert.ok(regionOf([placed.items.find(a => a.type === "Text")!])![1] > 780);
});

test("pointing needs something there", () => {
	rejects(() => pointAt(work, { region: { left: 700, top: 700, right: 800, bottom: 800 }, style: "box" }, "m"), /no mark in that region/);
	rejects(() => pointAt(work, { item: "fig_9", style: "box" }, "m"), /nothing on the board is called/);
	rejects(() => pointAt(work, { item: "s1", style: "arrow" }, "m"), /needs a label/);
});

test("older boards read as the learner's, in rows, and damaged items are skipped", () => {
	const state = { items: [...work.items, null, { id: "x" }] } as unknown as BoardState;
	const words = describeBoard(state);
	assert.match(words, /The learner's marks, by row:\n- row 1: x 60–300, y 60–90 \(1 stroke\)\n- row 2/);
	assert.doesNotMatch(words, /Your marks/);
	assert.equal(describeBoard(null), `The board is empty.\nNext free space starts at y 28. The board is ${BOARD_WIDTH} wide.`);
});

test("the picture escapes stored text and refuses foreign image sources", () => {
	const svg = boardSvg({ items: [
		{ id: "t", type: "Text", lines: ["<script>&"], size: 20, color: '"/><x', pts: [[0, 0], [200, 30]] },
		{ id: "i", type: "Image", src: "https://example.com/a.png", pts: [[0, 0], [10, 10]] },
	] }, 0, 200);
	assert.doesNotMatch(svg, /<script|example\.com|<x/);
});

test("a tall board is seen from its end, or from where asked", () => {
	const tall = { items: [stroke("a", 0, 10, 50, 40), stroke("b", 0, 4000, 50, 4040)] };
	assert.equal(lookWindow(tall, undefined)[3], 4064);
	assert.equal(lookWindow(tall, 0)[1], 0);
	assert.equal(lookWindow(null, undefined)[1], 0);
});
