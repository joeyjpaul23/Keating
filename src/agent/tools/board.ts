/**
 * The board tools: look at the learner's session board, place a structured
 * figure, set up something for the learner to complete, point at a step, and
 * clear the agent's own marks. Teacher and practice only, and only when the
 * composition root passes the board port.
 *
 * There is no freehand tool on purpose: every mark is a named shape, a label,
 * a plotted curve or a picture. What the learner drew is out of reach by
 * construction, because the port accepts additions and removals of agent
 * marks and nothing else (core/ports.ts BoardStore).
 *
 * Mechanics only. When to reach for the board is doctrine and lives in
 * prompts/teacher/57-board.md and prompts/practice/20-board.md.
 */
import { randomUUID } from "node:crypto";
import { Type, type Static } from "typebox";
import type { AgentTool } from "@earendil-works/pi-agent-core";
import {
	BOARD_COLORS, BOARD_WIDTH, BoardInputError, boardItems, boardSvg, compileFigure, describeBoard, isAgentItem, lookWindow, placeFigure, pointAt, regionOf, scaffoldFigure,
	type BoardColor, type FigureElement, type PlacedFigure,
} from "../../core/board.ts";
import type { BoardMarkDetails, VisualResult } from "../../core/contracts.ts";
import type { BoardStore, JobStore } from "../../core/ports.ts";
import { invalidInputResult, serverExecute, type ImageFileResult } from "../tool-execute.ts";
import { getHeadless } from "../subagents/headless.ts";
import { learnerImageFromBytes, loadLearnerImage } from "./learner-image.ts";

export const BOARD_TOOL_NAMES = ["board_look", "board_draw", "board_ask", "board_point", "board_clear"] as const;

export interface BoardToolContext {
	chatId: string;
	board: BoardStore;
	/** Finished visuals can be placed by job id. */
	jobStore?: Pick<JobStore, "getJob">;
	/** What poses the question a learner answers from the board. */
	mode: "teach" | "practice";
}

const pair = (description: string) => Type.Array(Type.Number(), { minItems: 2, maxItems: 2, description });
const colorField = Type.Optional(Type.Union((Object.keys(BOARD_COLORS) as BoardColor[]).map(name => Type.Literal(name)), { description: "Default violet, your own ink." }));

const elementSchema = Type.Object({
	kind: Type.Union([
		Type.Literal("text"), Type.Literal("line"), Type.Literal("arrow"), Type.Literal("rectangle"), Type.Literal("ellipse"), Type.Literal("polygon"), Type.Literal("axes"), Type.Literal("image"),
	]),
	x: Type.Optional(Type.Number({ description: "Left edge: text, rectangle, ellipse, axes, image." })),
	y: Type.Optional(Type.Number({ description: "Top edge, growing downward." })),
	width: Type.Optional(Type.Number({ description: "Rectangle, ellipse, axes (default 480), image; for text, the wrap width." })),
	height: Type.Optional(Type.Number({ description: "Rectangle, ellipse, axes (default 360)." })),
	points: Type.Optional(Type.Array(pair("[x, y]"), { description: "line and arrow: from, any bends, to. polygon: its corners." })),
	text: Type.Optional(Type.String({ description: "The text, or a label for a shape or line. Inline LaTeX in $...$: Greek, operators, scripts, \\frac, \\sqrt, \\vec; no environments." })),
	size: Type.Optional(Type.Number({ minimum: 12, maximum: 60, description: "Text size, default 22." })),
	color: colorField,
	dashed: Type.Optional(Type.Boolean()),
	axes: Type.Optional(Type.Object({
		xRange: pair("[low, high]"),
		yRange: pair("[low, high]"),
		xLabel: Type.Optional(Type.String()),
		yLabel: Type.Optional(Type.String()),
		grid: Type.Optional(Type.Boolean({ description: "Default true." })),
		curves: Type.Optional(Type.Array(Type.Object({
			points: Type.Array(pair("[x, y] in axis values"), { minItems: 2, maxItems: 200, description: "Sampled in order; 30 or more for a smooth curve." }),
			label: Type.Optional(Type.String()), color: colorField, dashed: Type.Optional(Type.Boolean()),
		}), { maxItems: 6 })),
		marks: Type.Optional(Type.Array(Type.Object({ at: pair("[x, y] in axis values"), label: Type.Optional(Type.String()), color: colorField }), { maxItems: 20 })),
	}, { description: "axes only: ticks and numbers are drawn for you." })),
	path: Type.Optional(Type.String({ description: "image only: an image file of the learner's (jpg, png, gif, webp, bmp)." })),
	visualJob: Type.Optional(Type.String({ description: "image only, instead of path: the job id of a finished visual." })),
});

const atField = Type.Optional(Type.Object({ x: Type.Number(), y: Type.Number() }, { description: "Where the figure's (0, 0) goes. Omit to place it below everything already there. At (0, 0), element coordinates are board coordinates." }));
const replacesField = Type.Optional(Type.String({ description: "Id of a figure of yours that this one takes the place of." }));

const lookInput = Type.Object({ from: Type.Optional(Type.Number({ minimum: 0, description: "Top y of the part to look at. Default: the end of the board." })) });
const drawInput = Type.Object({
	title: Type.String({ minLength: 1, maxLength: 120, description: "A few words naming the figure. Shown in the lesson, not on the board." }),
	elements: Type.Array(elementSchema, { minItems: 1, maxItems: 60 }),
	at: atField,
	overlap: Type.Optional(Type.Boolean({ description: "Allow drawing over what is already at `at`." })),
	replaces: replacesField,
});
const askInput = Type.Object({
	prompt: Type.String({ minLength: 1, maxLength: 400, description: "What the learner should add, written above the work area. Inline LaTeX in $...$." }),
	elements: Type.Array(elementSchema, { maxItems: 60, description: "The partial figure. Leave out exactly what the learner is to supply; [] for an empty work area." }),
	space: Type.Optional(Type.Object({ width: Type.Optional(Type.Number({ minimum: 200, maximum: BOARD_WIDTH - 80 })), height: Type.Optional(Type.Number({ minimum: 120, maximum: 1400 })) }, { description: "Least size of the work area. Default 560 by 280, grown to fit the figure." })),
	at: atField,
	replaces: replacesField,
});
const pointInput = Type.Object({
	item: Type.Optional(Type.String({ description: "Id of a figure or image from board_look." })),
	region: Type.Optional(Type.Object({ left: Type.Number(), top: Type.Number(), right: Type.Number(), bottom: Type.Number() }, { description: "Board coordinates around the marks meant, from board_look." })),
	style: Type.Union([Type.Literal("box"), Type.Literal("underline"), Type.Literal("arrow")]),
	label: Type.Optional(Type.String({ minLength: 1, maxLength: 160, description: "A short callout beside it, joined by an arrow." })),
	color: Type.Optional(Type.Union((Object.keys(BOARD_COLORS) as BoardColor[]).map(name => Type.Literal(name)), { description: "Default orange." })),
});
const clearInput = Type.Object({ ids: Type.Optional(Type.Array(Type.String(), { description: "Figures and marks of yours to remove. Omit to remove all of yours." })) });

type ElementInput = Static<typeof elementSchema>;

const newId = (prefix: string) => `${prefix}_${randomUUID().slice(0, 8)}`;

/** Pictures become self-contained PNG or JPEG data before the board is
 *  touched, so the write itself never waits on a file. */
async function resolveImages(ctx: BoardToolContext, elements: readonly ElementInput[], signal?: AbortSignal): Promise<FigureElement[]> {
	const out: FigureElement[] = [];
	for (const { path, visualJob, ...element } of elements) {
		if (element.kind !== "image" || !(path?.trim() || visualJob?.trim())) { out.push(element); continue; }
		let image;
		if (path?.trim()) image = await loadLearnerImage(path, signal);
		else {
			const job = ctx.jobStore?.getJob(visualJob!.trim());
			if (!job || job.chatId !== ctx.chatId || job.kind !== "visual") throw new BoardInputError(`"${visualJob}" is not a visual from this session`);
			const result = job.result as VisualResult | undefined;
			if (job.status !== "done" || !result?.svg) throw new BoardInputError("that visual has no finished figure yet");
			if (result.image) throw new BoardInputError("an annotated picture cannot be placed by job id; place the original with path and add labels here");
			image = await learnerImageFromBytes(await getHeadless().renderSvg(result.svg), "visual", signal);
		}
		out.push({ ...element, image: { src: `data:${image.mimeType};base64,${image.data}`, width: image.width, height: image.height } });
	}
	return out;
}

/** Every board tool runs here: input problems come back as a result the model
 *  can correct, and an aborted turn never writes. */
function boardTool<P extends Parameters<typeof serverExecute>[1]>(
	name: (typeof BOARD_TOOL_NAMES)[number], description: string, parameters: P,
	run: (input: Static<P>, signal?: AbortSignal) => Promise<ImageFileResult> | ImageFileResult,
): AgentTool<any> {
	const execute = serverExecute(name, parameters, (input, { signal }) => run(input as Static<P>, signal));
	return {
		name, label: name, description, parameters,
		// "Below everything" depends on what came before it in the same reply.
		executionMode: "sequential",
		execute: async (toolCallId, input, signal) => {
			try { return await execute(toolCallId, input, signal); }
			catch (error) {
				if (error instanceof BoardInputError) return invalidInputResult(name, error.problems);
				throw error;
			}
		},
	};
}

const describeRegion = ([l, t, r, b]: PlacedFigure["region"]) => `x ${l}–${r}, y ${t}–${b}`;

export function boardTools(ctx: BoardToolContext): Record<string, AgentTool<any>> {
	const put = (figure: (state: ReturnType<BoardStore["readBoard"]>) => PlacedFigure, signal?: AbortSignal): PlacedFigure => {
		signal?.throwIfAborted();
		let placed!: PlacedFigure;
		ctx.board.patchBoard(ctx.chatId, state => {
			placed = figure(state);
			return { add: placed.items, remove: placed.remove, focus: placed.region };
		});
		return placed;
	};
	const answerWith = ctx.mode === "practice"
		? "If this belongs to the next problem, call problem now and have its statement send the learner to the board."
		: "Now ask the matching question in this same reply with an open question tool, sending the learner to the board.";
	return {
		board_look: boardTool("board_look",
			"Look at the session board: a picture with coordinates along its edges, the rows of the learner's handwriting, and the ids of figures and images. " +
			"Call it before pointing at anything or placing something next to the learner's work.",
			lookInput, async ({ from }) => {
				const state = ctx.board.readBoard(ctx.chatId), window = lookWindow(state, from), total = regionOf(boardItems(state));
				const words = describeBoard(state, window);
				if (!total) return { text: words, details: { text: words } };
				const text = `Board y ${window[1]}–${window[3]}${window[1] > total[1] || window[3] < total[3] ? ` of ${Math.round(total[1])}–${Math.round(total[3])}; pass from to see the rest` : ""}.\n${words}`;
				const png = await getHeadless().renderSvg(boardSvg(state, window[1], window[3]));
				return { text, images: [{ data: png.toString("base64"), mimeType: "image/png" }], details: { text } };
			}),
		board_draw: boardTool("board_draw",
			`Place a structured figure on the session board: labels, lines, arrows, shapes, axes with curves, images. The board is ${BOARD_WIDTH} units wide and extends downward; ` +
			"y grows downward and body text is 22 units. The figure goes below everything already there unless you give `at`, which refuses to cover existing work. Returns the figure's id and position.",
			drawInput, async ({ title, elements, at, overlap, replaces }, signal) => {
				const drafts = compileFigure(await resolveImages(ctx, elements, signal)), id = newId("fig");
				const { region } = put(state => placeFigure(state, drafts, id, { title: title.trim() }, { at, overlap, replaces: replaces?.trim() || undefined }), signal);
				const details: BoardMarkDetails = { id, title: title.trim(), region };
				return { text: `Drawn on the board as ${id} at ${describeRegion(region)}. The learner sees a link to it in the lesson.`, details };
			}),
		board_ask: boardTool("board_ask",
			"Place something for the learner to complete on the board: your prompt above a dashed work area holding a partial figure. They draw on top of it and attach the result as their answer. " +
			"This does not end the turn or collect an answer itself. " + answerWith,
			askInput, async ({ prompt, elements, space, at, replaces }, signal) => {
				const drafts = scaffoldFigure(prompt.trim(), await resolveImages(ctx, elements, signal), space), id = newId("ask");
				const { region } = put(state => placeFigure(state, drafts, id, { title: prompt.trim(), ask: prompt.trim() }, { at, replaces: replaces?.trim() || undefined }), signal);
				const details: BoardMarkDetails = { id, title: prompt.trim(), region, ask: prompt.trim() };
				return { text: `Ready on the board as ${id} at ${describeRegion(region)}. ${answerWith} Their answer arrives as a picture of the whole work area.`, details };
			}),
		board_point: boardTool("board_point",
			"Point at something on the board without changing it: a box around it, an underline, or only an arrow, with an optional short callout placed where nothing is covered. " +
			"Target a figure or image by id, or handwriting by region. Take both from a board_look in this turn.",
			pointInput, ({ item, region, style, label, color }, signal) => {
				const id = newId("mark");
				let target!: PlacedFigure["region"];
				const placed = put(state => {
					const mark = pointAt(state, { item: item?.trim() || undefined, region, style, label: label?.trim() || undefined, color }, id);
					target = mark.target;
					return mark;
				}, signal);
				const details: BoardMarkDetails = { id, title: label?.trim() || "Highlight", region: placed.region };
				return { text: `Marked ${describeRegion(target)} as ${id}.`, details };
			}),
		board_clear: boardTool("board_clear",
			"Remove your own marks from the board: the ids you name, or all of yours. The learner's work cannot be removed.",
			clearInput, ({ ids }, signal) => {
				signal?.throwIfAborted();
				let refused: string[] = [], groups = new Set<string>();
				ctx.board.patchBoard(ctx.chatId, state => {
					const items = boardItems(state), own = items.filter(isAgentItem), names = (a: (typeof own)[number]) => [a.id, a.group];
					const targets = ids ? own.filter(a => names(a).some(name => name !== undefined && ids.includes(name))) : own;
					refused = (ids ?? []).filter(id => !own.some(a => names(a).includes(id)));
					groups = new Set(targets.map(a => a.group ?? a.id));
					return { remove: targets.map(a => a.id) };
				});
				const text = [
					groups.size ? `Removed ${[...groups].join(", ")}.` : "Nothing of yours to remove.",
					refused.length ? `Not yours, or not on the board: ${refused.join(", ")}.` : "",
				].filter(Boolean).join(" ");
				return { text, details: { text } };
			}),
	};
}
