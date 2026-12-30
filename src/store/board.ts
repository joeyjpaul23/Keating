/**
 * The agent's way onto a session board. The learner's browser owns the file
 * through PUT /api/study/board-<chatId>; an agent never writes it whole. It
 * hands over a patch that can only add its own marks or remove its own marks,
 * so nothing it does can reach what the learner drew.
 *
 * Read, decide and write happen in one synchronous step. This process is the
 * file's only writer, so no learner save can land in between; the open board
 * sees its next save refused, fetches this version and merges.
 */
import type { AgentBoardPatch, BoardItem, BoardState } from "../core/contracts/board.ts";
import type { BoardStore } from "../core/ports.ts";
import { BoardInputError } from "../core/board.ts";
import { emit } from "../core/events.ts";
import { MAX_STUDY_BYTES, readStudy, studyFile, writeStudy } from "./study.ts";

function open(chatId: string): { file: string; state: BoardState | null } {
	const file = studyFile("board-" + chatId);
	if (!file) throw new Error("This session cannot hold a board.");
	const state = JSON.parse(readStudy(file)) as BoardState | null;
	// Refuse rather than replace a file whose shape we do not know.
	if (state !== null && !Array.isArray(state.items)) throw new Error("The saved board could not be read.");
	return { file, state };
}

function readBoard(chatId: string): BoardState | null {
	return open(chatId).state;
}

function patchBoard(chatId: string, decide: (state: BoardState | null) => AgentBoardPatch): { state: BoardState; removed: string[] } {
	const { file, state } = open(chatId), patch = decide(state);
	const wanted = new Set(patch.remove), isTarget = (a: BoardItem) => a?.author === "agent" && (wanted.has(a.id) || (a.group !== undefined && wanted.has(a.group)));
	const before = state?.items ?? [], kept = before.filter(a => !isTarget(a)), removed = before.filter(isTarget).map(a => a.id);
	const taken = new Set(kept.map(a => a?.id));
	const added = (patch.add ?? []).map((a): BoardItem => ({ ...a, author: "agent" }));
	if (added.some(a => taken.has(a.id))) throw new Error("A board mark reused an existing id.");
	if (!added.length && !removed.length) return { state: state ?? { items: [] }, removed };
	const next: BoardState = { ...(state ?? { paper: "Grid", dirty: [], seeded: true }), items: [...kept, ...added] };
	const raw = JSON.stringify(next);
	if (Buffer.byteLength(raw) > MAX_STUDY_BYTES * 0.95) throw new BoardInputError("the board is almost full; use smaller images or clear marks you no longer need");
	writeStudy(file, raw);
	emit("board-changed", { chatId, ...(patch.focus ? { focus: patch.focus } : {}) });
	return { state: next, removed };
}

export const boardStore: BoardStore = { readBoard, patchBoard };
