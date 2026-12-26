/** The agent's board tools against the real board file and study route. */
import assert from "node:assert/strict";
import * as fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, beforeEach, test } from "node:test";
import type { AgentTool, AgentToolResult } from "@earendil-works/pi-agent-core";
import { createCanvas, loadImage } from "@napi-rs/canvas";

const root = fs.mkdtempSync(path.join(os.tmpdir(), "keating-board-"));
process.env.LH_DATA_DIR = path.join(root, "data");
process.env.LH_AUTH_FILE = path.join(root, "auth.json");
const { boardStore } = await import("../src/store/board.ts");
const { boardTools, BOARD_TOOL_NAMES } = await import("../src/agent/tools/board.ts");
const { createProberTools, createTeacherTools } = await import("../src/agent/tools.ts");
const { practiceTools } = await import("../src/agent/tools/practice.ts");
const { subscribe } = await import("../src/core/events.ts");
const { GET, PUT } = await import("../app/api/study/[key]/route.ts");
const { PATHS } = await import("../config.ts");
import type { BoardMarkDetails, BoardState } from "../src/core/contracts.ts";
import type { ImageFileResult } from "../src/agent/tool-execute.ts";

assert.ok(PATHS.data.startsWith(root), "these tests must never touch real study data");
const chatId = "board_test", file = path.join(PATHS.data, "study", `board-${chatId}.json`);
const pen = (id: string, y: number) => ({ id, type: "Pen", color: "#18294a", width: 3, pts: [[60, y], [180, y + 24], [300, y]] });
const learner = [pen("s1", 60), pen("s2", 140), pen("s3", 220)];
const seed = (state: unknown) => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, typeof state === "string" ? state : JSON.stringify(state)); };
const saved = (): BoardState => JSON.parse(fs.readFileSync(file, "utf8"));
const events: { chatId: string; focus?: number[] }[] = [];
const off = subscribe(e => { if (e.type === "board-changed") events.push({ chatId: e.chatId, focus: e.focus }); });
beforeEach(() => { events.length = 0; seed({ items: learner, paper: "Dots", dirty: ["s3"], later: { kept: true } }); });
after(() => { off(); fs.rmSync(root, { recursive: true, force: true }); });

const tools = boardTools({ chatId, board: boardStore, mode: "teach" });
const call = async (name: string, input: unknown, from: Record<string, AgentTool<any>> = tools) => await from[name]!.execute("tc", input as never) as AgentToolResult<any>;
const said = (result: AgentToolResult<any>) => result.content.map(c => (c.type === "text" ? c.text : "")).join("\n");
const mark = (result: AgentToolResult<any>) => { assert.ok(!result.isError, said(result)); return result.details as BoardMarkDetails; };
const learnerUntouched = () => assert.deepEqual(saved().items.filter(a => a.author !== "agent"), learner);

test("drawing appends tagged marks, keeps the rest of the file and announces itself", async () => {
	const fig = mark(await call("board_draw", { title: "Block", elements: [{ kind: "rectangle", x: 0, y: 0, width: 200, height: 100, text: "$m$" }] }));
	const state = saved() as BoardState & { later: unknown };
	learnerUntouched();
	assert.deepEqual([state.paper, state.dirty, state.later, state.seeded], ["Dots", ["s3"], { kept: true }, undefined]);
	assert.ok(state.items.filter(a => a.author === "agent").every(a => a.group === fig.id));
	assert.deepEqual(events, [{ chatId, focus: fig.region }]);
});

test("a figure aimed at the learner's work is refused and nothing is written", async () => {
	const before = fs.readFileSync(file, "utf8");
	const result = await call("board_draw", { title: "x", elements: [{ kind: "rectangle", x: 0, y: 0, width: 200, height: 100 }], at: { x: 80, y: 60 } });
	assert.ok(result.isError);
	assert.match(said(result), /covers the learner's work/);
	assert.equal(fs.readFileSync(file, "utf8"), before);
	assert.equal(events.length, 0);
});

test("asking places a scaffold and tells the model where the answer goes", async () => {
	const input = { prompt: "Add every force on the block.", elements: [{ kind: "rectangle", x: 0, y: 0, width: 120, height: 80 }] };
	const result = await call("board_ask", input);
	assert.equal(mark(result).ask, input.prompt);
	assert.match(said(result), /matching question in this same reply/);
	assert.match(said(await call("board_ask", input, boardTools({ chatId, board: boardStore, mode: "practice" }))), /call problem now/);
});

test("pointing at the wrong step marks it without changing it", async () => {
	const result = await call("board_point", { region: { left: 50, top: 130, right: 310, bottom: 175 }, style: "box", label: "what happened to the 2 here?" });
	const { region } = mark(result);
	assert.ok(region[0] <= 50 && region[3] >= 175);
	learnerUntouched();
});

test("clearing takes only the agent's marks, whatever it asks for", async () => {
	const a = mark(await call("board_draw", { title: "a", elements: [{ kind: "text", text: "a" }] }));
	const b = mark(await call("board_draw", { title: "b", elements: [{ kind: "text", text: "b" }] }));
	assert.match(said(await call("board_clear", { ids: ["s1", a.id] })), new RegExp(`Removed ${a.id}\\.[\\s\\S]*Not yours[^.]*s1`));
	learnerUntouched();
	assert.ok(saved().items.some(i => i.group === b.id));
	await call("board_clear", {});
	assert.deepEqual(saved().items, learner);
	assert.match(said(await call("board_clear", {})), /Nothing of yours/);
});

test("the store itself will not remove or pose as learner work", () => {
	const { removed } = boardStore.patchBoard(chatId, () => ({ remove: ["s1", "s2"], add: [{ ...learner[0]!, id: "forged", pts: [[0, 0]], author: "learner" }] }));
	assert.deepEqual(removed, []);
	assert.equal(saved().items.find(a => a.id === "forged")!.author, "agent");
	assert.throws(() => boardStore.patchBoard(chatId, () => ({ add: [{ id: "s1", type: "Line", pts: [[0, 0]] }] })), /existing id/);
	learnerUntouched();
});

test("a board file it cannot read is left exactly as it was", async () => {
	for (const damaged of ["{ not json", '{"items":"?"}']) {
		seed(damaged);
		assert.ok((await call("board_draw", { title: "a", elements: [{ kind: "text", text: "a" }] }).catch(() => ({ isError: true }) as AgentToolResult<any>)).isError);
		assert.equal(fs.readFileSync(file, "utf8"), damaged);
	}
});

test("the first writer being the tutor is recorded, so an older local board can join", async () => {
	fs.rmSync(file);
	mark(await call("board_draw", { title: "a", elements: [{ kind: "text", text: "a" }] }));
	assert.equal(saved().seeded, true);
});

test("a learner save from before the tutor drew is refused, then merges", async () => {
	const { mergeBoards } = await import("../public/board/board-model.js");
	const ctx = { params: Promise.resolve({ key: `board-${chatId}` }) }, url = "http://localhost/api/study/x";
	const put = (state: unknown, tag: string) => PUT(new Request(url, { method: "PUT", headers: { "content-type": "application/json", "if-match": tag }, body: JSON.stringify(state) }), ctx);
	const first = await GET(new Request(url), ctx), base = await first.json(), stale = first.headers.get("etag")!;
	const fig = mark(await call("board_draw", { title: "a", elements: [{ kind: "text", text: "a" }] }));
	const mine = { ...base, items: [...base.items, pen("s4", 400)], dirty: ["s3", "s4"] };
	assert.equal((await put(mine, stale)).status, 412);
	const fresh = await GET(new Request(url), ctx), { state, pending } = mergeBoards(base, mine, await fresh.json());
	assert.equal(pending, true);
	assert.equal((await put(state, fresh.headers.get("etag")!)).status, 200);
	assert.deepEqual(saved().items.map(a => a.group ?? a.id), ["s1", "s2", "s3", "s4", fig.id]);
	assert.deepEqual(saved().dirty, ["s3", "s4"]);
});

test("two figures in one reply stack instead of colliding", async () => {
	const draw = () => call("board_draw", { title: "a", elements: [{ kind: "rectangle", x: 0, y: 0, width: 100, height: 60 }] });
	const [a, b] = (await Promise.all([draw(), draw()])).map(mark) as [BoardMarkDetails, BoardMarkDetails];
	assert.ok(a.region[3] < b.region[1] || b.region[3] < a.region[1]);
	assert.equal(tools.board_draw!.executionMode, "sequential");
});

test("an aborted turn draws nothing", async () => {
	const before = fs.readFileSync(file, "utf8");
	await tools.board_draw!.execute("tc", { title: "a", elements: [{ kind: "text", text: "a" }] } as never, AbortSignal.abort()).then(r => assert.ok((r as AgentToolResult<any>).isError), () => {});
	assert.equal(fs.readFileSync(file, "utf8"), before);
});

test("a local image and a finished visual are embedded; others are refused", async () => {
	const png = path.join(root, "figure.png");
	fs.writeFileSync(png, createCanvas(200, 100).toBuffer("image/png"));
	const placed = mark(await call("board_draw", { title: "photo", elements: [{ kind: "image", path: png, x: 0, y: 0, width: 400 }] }));
	const [l, t, r, b] = placed.region;
	assert.deepEqual([r - l, b - t], [400, 200]);
	const jobs = { getJob: (id: string) => ({ v: { id: "v", chatId, kind: "visual", status: "done", result: { svg: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 80 40"><rect width="80" height="40"/></svg>' } }, other: { id: "other", chatId: "someone_else", kind: "visual", status: "done", result: { svg: "<svg/>" } } })[id] };
	const own = boardTools({ chatId, board: boardStore, mode: "teach", jobStore: jobs as never });
	mark(await call("board_draw", { title: "visual", elements: [{ kind: "image", visualJob: "v" }] }, own));
	assert.match(saved().items.at(-1)!.src!, /^data:image\/(png|jpeg);base64,/);
	assert.match(said(await call("board_draw", { title: "x", elements: [{ kind: "image", visualJob: "other" }] }, own)), /not a visual from this session/);
});

test("looking returns the picture and every address the other tools take", async () => {
	const fig = mark(await call("board_draw", { title: "Block", elements: [{ kind: "rectangle", x: 0, y: 0, width: 200, height: 100, text: "$\\frac{m}{2}$" }] }));
	const result = await call("board_look", {}) as AgentToolResult<any> & Partial<ImageFileResult>;
	assert.match(said(result), /row 1: x 60–300, y 60–84/);
	assert.ok(said(result).includes(fig.id));
	const image = result.content.find(c => c.type === "image")!;
	const bitmap = await loadImage(Buffer.from((image as { data: string }).data, "base64"));
	assert.ok(bitmap.width >= 1100);
	seed("null");
	assert.match(said(await call("board_look", {})), /The board is empty/);
});

test("teacher and practice carry the board; the prober and a missing port do not", () => {
	const chatStore = { getChat: () => ({ messages: [], kind: "practice" }) } as never;
	const has = (set: Record<string, unknown>) => BOARD_TOOL_NAMES.filter(name => name in set);
	assert.deepEqual(has(createTeacherTools({ chatId, chatStore, board: boardStore } as never)), [...BOARD_TOOL_NAMES]);
	assert.deepEqual(has(practiceTools({ chatId, chatStore, board: boardStore } as never)), [...BOARD_TOOL_NAMES]);
	assert.deepEqual(has(createTeacherTools({ chatId, chatStore } as never)), []);
	assert.deepEqual(has(createProberTools({ chatId, chatStore, board: boardStore } as never)), []);
});
