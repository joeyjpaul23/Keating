import React from "react";
(globalThis as Record<string, unknown>).React = React;

import assert from "node:assert/strict";
import { it } from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import { artifactRenderers } from "../components/artifacts/index.ts";
import { BoardCard } from "../components/artifacts/board-card.tsx";
import type { ArtifactPartProps } from "../src/core/index.ts";

const html = (part: object) => renderToStaticMarkup(<BoardCard {...({ part } as unknown as ArtifactPartProps)} />);
const output = { id: "ask_1", title: "Add every force on the block.", region: [40, 308, 600, 640], ask: "Add every force on the block." };

it("a placed mark is one button that names it and opens the board", () => {
	const card = html({ type: "tool-board_ask", toolCallId: "t", state: "output-available", input: {}, output });
	assert.match(card, /<button[^>]*data-testid="board-card"/);
	assert.match(card, /Your turn on the board/);
	assert.match(card, /Add every force on the block\./);
	assert.match(html({ type: "tool-board_point", toolCallId: "t", state: "output-available", input: {}, output: { ...output, ask: undefined } }), /Marked on the board/);
});

it("a running, failed or malformed call offers nothing to open", () => {
	for (const part of [
		{ state: "input-streaming", input: {} },
		{ state: "output-error", input: {}, errorText: "covers the learner's work" },
		{ state: "output-available", input: {}, output: { tool: "board_draw", problems: ["x"] } },
	]) assert.doesNotMatch(html({ type: "tool-board_draw", toolCallId: "t", ...part }), /board-card/);
});

it("every board tool has a transcript card", () => {
	for (const name of ["board_look", "board_draw", "board_ask", "board_point", "board_clear"]) assert.ok(artifactRenderers[name], name);
});
