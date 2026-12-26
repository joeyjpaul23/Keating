import { test } from "node:test";
import assert from "node:assert/strict";
import { applyChanges, boardChanges, estimateWidth, fitLabel, labelProblems, mergeBoards, wrapLabel } from "../public/board/board-model.js";

const stroke = (id: string, x = 0) => ({ id, type: "Pen", pts: [[x, 0], [x + 10, 10]] });
const mark = (id: string) => ({ ...stroke(id), author: "agent", group: "fig" });
const board = (items: object[], dirty: string[] = [], paper = "Grid") => ({ items, dirty, paper });
const ids = (state: { items: { id: string }[] }) => state.items.map(a => a.id);

test("a learner stroke and a tutor mark made at once both survive", () => {
	const base = board([stroke("a")]);
	const { state, pending } = mergeBoards(base, board([stroke("a"), stroke("mine")], ["mine"]), board([stroke("a"), mark("fig.1")]));
	assert.deepEqual(ids(state), ["a", "mine", "fig.1"]);
	assert.deepEqual(state.dirty, ["mine"], "tutor marks are never the learner's unsent work");
	assert.equal(pending, true, "the server still lacks the stroke");
});

test("taking the other copy whole leaves nothing to send back", () => {
	const base = board([stroke("a")]);
	const { state, pending } = mergeBoards(base, base, board([mark("fig.1")]));
	assert.deepEqual(ids(state), ["fig.1"]);
	assert.equal(pending, false);
});

test("an edit here outlives a removal there, and a removal here stays removed", () => {
	const base = board([stroke("a"), stroke("b")]);
	const { state } = mergeBoards(base, board([stroke("a", 50)]), board([stroke("b")]));
	assert.deepEqual(state.items, [stroke("a", 50)]);
});

test("with no common version both copies are kept once", () => {
	const { state } = mergeBoards(null, board([stroke("old")], ["old"]), board([mark("fig.1"), stroke("old")]));
	assert.deepEqual(ids(state).sort(), ["fig.1", "old"]);
	assert.deepEqual(state.dirty, ["old"]);
});

test("undo steps follow the tutor: no lost marks, no resurrected ones", () => {
	const added = boardChanges([stroke("a")], [stroke("a"), mark("fig.1")]);
	assert.deepEqual(applyChanges([], added).map((a: { id: string }) => a.id), ["fig.1"]);
	const cleared = boardChanges([stroke("a"), mark("fig.1")], [stroke("a")]);
	assert.deepEqual(applyChanges([mark("fig.1"), stroke("a")], cleared).map((a: { id: string }) => a.id), ["a"]);
});

test("attaching here clears what was unsent on both sides", () => {
	const base = board([stroke("a")], ["a"]);
	assert.deepEqual(mergeBoards(base, board([stroke("a")]), base).state.dirty, []);
});

test("labels name unsupported LaTeX and keep formulas whole when wrapping", () => {
	assert.deepEqual(labelProblems("slope $\\frac{dy}{dx}$ at $x_0$, $\\vec{F}$, $\\sqrt{2}$"), []);
	assert.ok(labelProblems("$\\begin{matrix}1\\end{matrix}$").length);
	const lines = wrapLabel("the slope of the secant is $\\frac{f(x+h) - f(x)}{h}$ for every small $h$", 22, 180);
	assert.ok(lines.length > 1);
	for (const line of lines) assert.equal(line.split("$").length % 2, 1, line);
});

test("a label is fitted inside the box it was placed in", () => {
	const item = { id: "t", type: "Text", lines: ["$x^2$ grows"], size: 22, pts: [[100, 50], [220, 80]] };
	const set = fitLabel(item, (text: string, size: number) => 3 * estimateWidth(text, size));
	assert.ok(set.scale < 1, "a wider font shrinks instead of spilling");
	assert.ok(set.x >= 100 && set.y >= 50);
});
