/**
 * The agent board vocabulary: structured marks compiled to ordinary board
 * items, and the geometry that keeps them clear of the learner's work.
 *
 * Pure. The board file belongs to src/store/board.ts, which hands the
 * functions here the current state inside one synchronous write, so a
 * placement decision can never be made against a stale board.
 */
import * as model from "../../public/board/board-model.js";
import type { BoardItem, BoardPoint, BoardRegion, BoardState } from "./contracts/board.ts";

export const BOARD_WIDTH = 1100;
/** The paper's grid. Figures start on it so lines meet the ruling. */
const GRID = 28;
const MARGIN = 40;
const GAP = 40;
export const MAX_FIGURE_ITEMS = 160;

/** Named inks, legible on the board in both themes and on a white snapshot. */
export const BOARD_COLORS = { violet: "#7c5cd6", ink: "#18294a", red: "#c2453a", blue: "#3f7cc0", green: "#3f8f5f", orange: "#c9792b", gray: "#8a897f" } as const;
export type BoardColor = keyof typeof BOARD_COLORS;

type Measure = (text: string, size: number, style?: object) => number;
type LabelOp = { x: number; y: number; text: string; size: number; math?: boolean; italic?: boolean; bold?: boolean } | { line: BoardPoint[]; width: number };
export const labelProblems = model.labelProblems as (text: string) => string[];
const wrapLabel = model.wrapLabel as (text: string, size: number, width: number) => string[];
const layoutLabel = model.layoutLabel as (lines: string[], size: number, measure: Measure) => { width: number; height: number };
const fitLabel = model.fitLabel as (item: BoardItem, measure: Measure) => { ops: LabelOp[]; scale: number; x: number; y: number };
const estimateWidth = model.estimateWidth as Measure;

/** A problem the model can fix by calling again. */
export class BoardInputError extends Error {
	readonly problems: string[];
	constructor(problems: string | string[]) {
		const list = Array.isArray(problems) ? problems : [problems];
		super(list.join("\n"));
		this.problems = list;
	}
}

// ─── geometry ────────────────────────────────────────────────────────────────

const isPoint = (p: unknown): p is BoardPoint => Array.isArray(p) && p.length >= 2 && Number.isFinite(p[0]) && Number.isFinite(p[1]);

/** Items with usable geometry. Reading tolerates anything; writing never
 *  drops what it could not read (see the store). */
export function boardItems(state: BoardState | null): BoardItem[] {
	return (state?.items ?? []).filter(a => a && typeof a === "object" && typeof a.id === "string" && Array.isArray(a.pts) && a.pts.length > 0 && a.pts.every(isPoint));
}

export const isAgentItem = (item: Pick<BoardItem, "author">): boolean => item.author === "agent";

export function regionOf(items: readonly BoardItem[]): BoardRegion | null {
	let [l, t, r, b] = [Infinity, Infinity, -Infinity, -Infinity];
	for (const { pts } of items) for (const [x, y] of pts) {
		l = Math.min(l, x); r = Math.max(r, x);
		t = Math.min(t, y); b = Math.max(b, y);
	}
	return l === Infinity ? null : [l, t, r, b];
}

const grow = ([l, t, r, b]: BoardRegion, by: number): BoardRegion => [l - by, t - by, r + by, b + by];
const overlaps = (a: BoardRegion, b: BoardRegion) => a[0] < b[2] && b[0] < a[2] && a[1] < b[3] && b[1] < a[3];
const round = (region: BoardRegion) => region.map(Math.round) as BoardRegion;

/** Whether an item has ink inside a region. A stroke counts where it runs,
 *  not across the whole box it spans; pictures and text fill theirs. */
function touches(item: BoardItem, region: BoardRegion): boolean {
	const own = regionOf([item])!;
	if (!overlaps(grow(own, 1), region)) return false;
	const { type, pts } = item;
	if (type === "Image" || type === "Text") return true;
	if (type === "Rectangle" || type === "Ellipse") return !(own[0] < region[0] && own[1] < region[1] && own[2] > region[2] && own[3] > region[3]);
	const step = type === "Segments" ? 2 : 1;
	for (let i = 0; i < pts.length; i += step) {
		const from = pts[i]!, to = pts[i + 1] ?? from;
		// Long straight runs are walked, so a diagonal is not its bounding box.
		const parts = Math.min(400, Math.max(1, Math.ceil(Math.hypot(to[0] - from[0], to[1] - from[1]) / 12)));
		for (let k = 0; k <= parts; k++) {
			const x = from[0] + ((to[0] - from[0]) * k) / parts, y = from[1] + ((to[1] - from[1]) * k) / parts;
			if (x > region[0] - 1 && x < region[2] + 1 && y > region[1] - 1 && y < region[3] + 1) return true;
		}
	}
	return false;
}

/** The first free line under everything on the board. */
export function nextFreeY(items: readonly BoardItem[]): number {
	const bottom = regionOf(items)?.[3];
	return bottom === undefined ? GRID : Math.ceil((bottom + GAP) / GRID) * GRID;
}

// ─── figures ─────────────────────────────────────────────────────────────────

export interface AxesSpec {
	xRange: number[];
	yRange: number[];
	xLabel?: string;
	yLabel?: string;
	grid?: boolean;
	curves?: { points: number[][]; label?: string; color?: BoardColor; dashed?: boolean }[];
	marks?: { at: number[]; label?: string; color?: BoardColor }[];
}

/** One structured mark, in figure coordinates. */
export interface FigureElement {
	kind: "line" | "arrow" | "polygon" | "rectangle" | "ellipse" | "axes" | "text" | "image";
	points?: number[][];
	x?: number;
	y?: number;
	width?: number;
	height?: number;
	text?: string;
	size?: number;
	color?: BoardColor;
	dashed?: boolean;
	axes?: AxesSpec;
	/** Resolved by the tool before compiling. */
	image?: { src: string; width: number; height: number };
}

type Draft = Omit<BoardItem, "id">;
const colorOf = (color?: BoardColor) => BOARD_COLORS[color ?? "violet"];

function label(text: string, x: number, y: number, options: { size: number; width?: number; color?: string; align?: BoardItem["align"]; anchorY?: "top" | "middle" } ): Draft {
	const { size, color = BOARD_COLORS.violet, align = "left", anchorY = "top" } = options;
	const lines = wrapLabel(text, size, options.width ?? BOARD_WIDTH);
	const block = layoutLabel(lines, size, estimateWidth);
	const w = Math.ceil(block.width) + 2, h = Math.ceil(block.height);
	const l = align === "center" ? x - w / 2 : align === "right" ? x - w : x;
	const t = anchorY === "middle" ? y - h / 2 : y;
	return { type: "Text", lines, size, color, align, pts: [[l, t], [l + w, t + h]] };
}

/** A readable tick spacing: 1, 2 or 5 times a power of ten. */
function tickStep(span: number, most: number): number {
	const rough = span / most, power = 10 ** Math.floor(Math.log10(rough));
	return ([1, 2, 5, 10].find(m => m * power >= rough) ?? 10) * power;
}
const ticks = (low: number, high: number, step: number) => {
	const out: number[] = [];
	for (let n = Math.ceil(low / step - 1e-9); n * step <= high + step * 1e-9; n++) out.push(n * step);
	return out;
};
const tickText = (value: number) => String(Number(value.toPrecision(6))).replace("-", "−");

function axesItems(element: FigureElement, at: string, problems: string[]): Draft[] {
	const { x = 0, y = 0, width = 480, height = 360, axes } = element;
	if (!axes) { problems.push(`${at}: axes needs an axes object`); return []; }
	const range = (value: number[] | undefined, name: string) => {
		if (value?.length === 2 && value.every(Number.isFinite) && value[0]! < value[1]!) return value as [number, number];
		problems.push(`${at}: ${name} must be [low, high]`);
		return [0, 1] as [number, number];
	};
	const [x0, x1] = range(axes.xRange, "xRange"), [y0, y1] = range(axes.yRange, "yRange");
	const px = (v: number) => x + ((v - x0) / (x1 - x0)) * width, py = (v: number) => y + height - ((v - y0) / (y1 - y0)) * height;
	const xTicks = ticks(x0, x1, tickStep(x1 - x0, Math.max(2, Math.floor(width / 48)))), yTicks = ticks(y0, y1, tickStep(y1 - y0, Math.max(2, Math.floor(height / 40))));
	// The axes cross at zero, or hug the near edge when zero is out of view.
	const ax = px(Math.min(x1, Math.max(x0, 0))), ay = py(Math.min(y1, Math.max(y0, 0)));
	const line = colorOf(element.color), out: Draft[] = [];
	if (axes.grid !== false) out.push({ type: "Segments", color: BOARD_COLORS.gray, width: 0.6, pts: [
		...xTicks.flatMap((v): BoardPoint[] => [[px(v), y], [px(v), y + height]]), ...yTicks.flatMap((v): BoardPoint[] => [[x, py(v)], [x + width, py(v)]])] });
	out.push({ type: "Arrow", color: line, width: 2, pts: [[x, ay], [x + width + 32, ay]] }, { type: "Arrow", color: line, width: 2, pts: [[ax, y + height], [ax, y - 32]] });
	out.push({ type: "Segments", color: line, width: 1.5, pts: [
		...xTicks.flatMap((v): BoardPoint[] => [[px(v), ay - 5], [px(v), ay + 5]]), ...yTicks.flatMap((v): BoardPoint[] => [[ax - 5, py(v)], [ax + 5, py(v)]])] });
	for (const v of xTicks) if (v !== 0) out.push(label(tickText(v), px(v), ay + 7, { size: 14, align: "center", color: line }));
	for (const v of yTicks) if (v !== 0) out.push(label(tickText(v), ax - 9, py(v), { size: 14, align: "right", anchorY: "middle", color: line }));
	if (axes.xLabel) out.push(label(axes.xLabel, x + width + 38, ay, { size: 20, anchorY: "middle", color: line }));
	if (axes.yLabel) out.push(label(axes.yLabel, ax + 12, y - 46, { size: 20, color: line }));
	const inside = (p: number[]) => p.length === 2 && p.every(Number.isFinite) && p[0]! >= x0 && p[0]! <= x1 && p[1]! >= y0 && p[1]! <= y1;
	axes.curves?.forEach((curve, n) => {
		// Leaving the window breaks a curve; it never runs along the frame.
		const runs: BoardPoint[][] = [[]];
		for (const p of curve.points) if (inside(p)) runs.at(-1)!.push([px(p[0]!), py(p[1]!)]); else if (runs.at(-1)!.length) runs.push([]);
		const drawn = runs.filter(r => r.length > 1);
		if (!drawn.length) return void problems.push(`${at}: curve ${n + 1} has fewer than two neighboring points inside the ranges`);
		const color = colorOf(curve.color ?? "blue");
		for (const pts of drawn) out.push({ type: "Line", color, width: 3, pts, ...(curve.dashed ? { dash: true } : {}) });
		const end = drawn.at(-1)!.at(-1)!;
		if (curve.label) out.push(label(curve.label, end[0] + 8, end[1], { size: 18, anchorY: "middle", color }));
	});
	axes.marks?.forEach((mark, n) => {
		if (!inside(mark.at)) return void problems.push(`${at}: mark ${n + 1} lies outside the ranges`);
		const cx = px(mark.at[0]!), cy = py(mark.at[1]!), color = colorOf(mark.color ?? "red");
		out.push({ type: "Ellipse", color, width: 2, fill: 1, pts: [[cx - 5, cy - 5], [cx + 5, cy + 5]] });
		if (mark.label) out.push(label(mark.label, cx + 10, cy - 28, { size: 18, color }));
	});
	return out;
}

/** Compile elements to board items in figure coordinates. */
export function compileFigure(elements: readonly FigureElement[]): Draft[] {
	const problems: string[] = [], out: Draft[] = [];
	const checkText = (text: string | undefined, at: string) => { if (text) for (const p of labelProblems(text)) problems.push(`${at}: ${p}. Labels take simple inline LaTeX; use visual for more`); };
	elements.forEach((element, n) => {
		const { kind, x = 0, y = 0, width = 0, height = 0, text } = element, at = `element ${n + 1} (${kind})`;
		const color = colorOf(element.color), size = Math.min(60, Math.max(12, element.size ?? 22)), dash = element.dashed ? { dash: true } : {};
		checkText(text, at);
		if (kind === "line" || kind === "arrow" || kind === "polygon") {
			const pts = (element.points ?? []).filter(isPoint).map(([a, b]): BoardPoint => [a, b]);
			const least = kind === "polygon" ? 3 : 2;
			if (pts.length < least || pts.length !== element.points?.length) return void problems.push(`${at}: points must be at least ${least} [x, y] pairs`);
			if (pts.length > 40) return void problems.push(`${at}: at most 40 points. Plot a curve with axes instead`);
			if (kind === "polygon") pts.push([...pts[0]!]);
			out.push({ type: kind === "arrow" ? "Arrow" : "Line", color, width: 2.5, pts, ...dash });
			if (text) {
				const [l, t, r, b] = regionOf([{ id: "", type: "", pts }])!;
				if (kind === "polygon") out.push(label(text, (l + r) / 2, (t + b) / 2, { size, color, align: "center", anchorY: "middle" }));
				else {
					const [a, c] = [pts[0]!, pts.at(-1)!];
					// Beside a steep line, above a shallow one.
					if (Math.abs(c[1] - a[1]) > Math.abs(c[0] - a[0])) out.push(label(text, (l + r) / 2 + 12, (t + b) / 2, { size, color, anchorY: "middle" }));
					else out.push(label(text, (l + r) / 2, (t + b) / 2 - size * 1.9, { size, color, align: "center" }));
				}
			}
		} else if (kind === "rectangle" || kind === "ellipse") {
			if (!(width > 0 && height > 0)) return void problems.push(`${at}: width and height are required`);
			out.push({ type: kind === "rectangle" ? "Rectangle" : "Ellipse", color, width: 2.5, pts: [[x, y], [x + width, y + height]], ...dash });
			if (text) out.push(label(text, x + width / 2, y + height / 2, { size, color, align: "center", anchorY: "middle", width: Math.max(40, width - 16) }));
		} else if (kind === "axes") {
			for (const t of [element.axes?.xLabel, element.axes?.yLabel, ...(element.axes?.curves ?? []).map(c => c.label), ...(element.axes?.marks ?? []).map(m => m.label)]) checkText(t, at);
			out.push(...axesItems(element, at, problems));
		} else if (kind === "text") {
			if (!text?.trim()) return void problems.push(`${at}: text is required`);
			out.push(label(text, x, y, { size, color, width: width > 0 ? width : BOARD_WIDTH - 2 * MARGIN }));
		} else {
			const image = element.image;
			if (!image) return void problems.push(`${at}: path or visualJob is required`);
			const w = width > 0 ? width : height > 0 ? (height * image.width) / image.height : Math.min(720, image.width);
			out.push({ type: "Image", src: image.src, pts: [[x, y], [x + w, y + (w * image.height) / image.width]] });
		}
	});
	if (out.length > MAX_FIGURE_ITEMS) problems.push(`the figure needs ${out.length} marks; keep it under ${MAX_FIGURE_ITEMS}`);
	if (problems.length) throw new BoardInputError(problems);
	return out;
}

// ─── placement ───────────────────────────────────────────────────────────────

const move = (drafts: readonly Draft[], dx: number, dy: number): Draft[] => drafts.map(a => ({ ...a, pts: a.pts.map(([x, y]): BoardPoint => [x + dx, y + dy]) }));

export interface Placement {
	/** Figure origin on the board. Absent: below everything. */
	at?: { x: number; y: number };
	/** Drawing over existing work is deliberate. */
	overlap?: boolean;
	/** An agent figure this one takes the place of. */
	replaces?: string;
}
export interface PlacedFigure { items: BoardItem[]; region: BoardRegion; remove: string[] }

/** The agent figure an id names. Learner work is never addressable here. */
function agentGroup(items: readonly BoardItem[], id: string): BoardItem[] {
	return items.filter(a => isAgentItem(a) && (a.group === id || a.id === id));
}

function identify(drafts: readonly Draft[], id: string, head: Pick<BoardItem, "title" | "ask">): BoardItem[] {
	return drafts.map((a, n) => ({ ...a, id: `${id}.${n + 1}`, author: "agent", group: id, ...(n === 0 ? head : {}) }));
}

export function placeFigure(state: BoardState | null, drafts: readonly Draft[], id: string, head: { title: string; ask?: string }, placement: Placement): PlacedFigure {
	const all = boardItems(state), old = placement.replaces ? agentGroup(all, placement.replaces) : [];
	if (placement.replaces && !old.length) throw new BoardInputError(`"${placement.replaces}" is not one of your figures on this board`);
	const items = all.filter(a => !old.includes(a));
	const own = regionOf(drafts.map(a => ({ ...a, id: "" })));
	if (!own) throw new BoardInputError("the figure is empty");
	const wide = own[2] - own[0];
	if (wide > BOARD_WIDTH - 20) throw new BoardInputError(`the figure is ${Math.round(wide)} units wide; the board is ${BOARD_WIDTH}`);
	const settle = (dx: number, dy: number): PlacedFigure => {
		const placed = identify(move(drafts, dx, dy), id, head);
		return { items: placed, region: round(regionOf(placed)!), remove: old.map(a => a.id) };
	};
	if (placement.at) {
		const { x, y } = placement.at, region: BoardRegion = [own[0] + x, own[1] + y, own[2] + x, own[3] + y];
		if (region[0] < 0 || region[1] < 0 || region[2] > BOARD_WIDTH) throw new BoardInputError(`at that position the figure spans x ${Math.round(region[0])}–${Math.round(region[2])}, y from ${Math.round(region[1])}; keep x within 0–${BOARD_WIDTH} and y above 0`);
		const hit = placement.overlap ? [] : items.filter(a => touches(a, grow(region, 6)));
		if (hit.length) {
			const [l, t, r, b] = round(regionOf(hit)!), learner = hit.some(a => !isAgentItem(a));
			throw new BoardInputError(`that position covers ${learner ? "the learner's work" : "another of your figures"} at x ${l}–${r}, y ${t}–${b}. Omit \`at\` to place the figure at y ${nextFreeY(items)}, below everything, or set overlap to draw over it on purpose`);
		}
		return settle(x, y);
	}
	if (old.length) {
		const spot = regionOf(old)!, dx = Math.min(spot[0], BOARD_WIDTH - wide) - own[0], dy = spot[1] - own[1];
		if (!items.some(a => touches(a, [own[0] + dx, own[1] + dy, own[2] + dx, own[3] + dy]))) return settle(dx, dy);
	}
	// Below everything, keeping the figure's own indent when it fits.
	return settle(own[0] >= 0 && own[2] + MARGIN <= BOARD_WIDTH ? MARGIN : Math.max(10, Math.min(MARGIN, BOARD_WIDTH - 10 - wide)) - own[0], nextFreeY(items) - own[1]);
}

/** A prompt over a dashed work area holding the partial figure. */
export function scaffoldFigure(prompt: string, elements: readonly FigureElement[], space?: { width?: number; height?: number }): Draft[] {
	const problems = labelProblems(prompt);
	if (problems.length) throw new BoardInputError(problems.map(p => `prompt: ${p}`));
	const partial = elements.length ? compileFigure(elements) : [];
	const inner = regionOf(partial.map(a => ({ ...a, id: "" }))) ?? [0, 0, 0, 0];
	const width = Math.min(BOARD_WIDTH - 2 * MARGIN, Math.max(space?.width ?? 560, inner[2] - inner[0] + 48));
	const height = Math.max(space?.height ?? 280, inner[3] - inner[1] + 48);
	if (inner[2] - inner[0] > width) throw new BoardInputError(`the partial figure is wider than the ${width}-unit work area`);
	const heading = label(prompt, 0, 0, { size: 24, width: BOARD_WIDTH - 2 * MARGIN });
	const top = heading.pts[1]![1] + 14;
	return [heading, { type: "Rectangle", color: BOARD_COLORS.violet, width: 1.5, dash: true, pts: [[0, top], [width, top + height]] },
		...move(partial, (width - (inner[2] - inner[0])) / 2 - inner[0], top + (height - (inner[3] - inner[1])) / 2 - inner[1])];
}

// ─── pointing ────────────────────────────────────────────────────────────────

export interface PointInput {
	item?: string;
	region?: { left: number; top: number; right: number; bottom: number };
	style: "box" | "underline" | "arrow";
	label?: string;
	color?: BoardColor;
}

/** Somewhere near the target where a callout covers nothing. */
function freeSpot(items: readonly BoardItem[], target: BoardRegion, w: number, h: number): BoardPoint {
	const [l, t, r, b] = target, gap = 44, clear = (x: number, y: number) =>
		x >= 8 && y >= 8 && x + w <= BOARD_WIDTH - 8 && !overlaps([x, y, x + w, y + h], grow(target, 8)) && !items.some(a => touches(a, [x - 6, y - 6, x + w + 6, y + h + 6]));
	const middle = (t + b) / 2 - h / 2, across = Math.min(BOARD_WIDTH - 8 - w, Math.max(8, (l + r) / 2 - w / 2));
	for (let step = 0; step <= 360; step += 24) for (const dy of step ? [-step, step] : [0])
		for (const [x, y] of [[r + gap, middle + dy], [BOARD_WIDTH - 8 - w, middle + dy], [l - gap - w, middle + dy], [across, dy < 0 ? t - gap - h + dy : b + gap + dy]] as const)
			if (clear(x, y)) return [x, y];
	return [across, nextFreeY(items)];
}

/** Where the segment from a box's center leaves the box. */
function edgeToward([l, t, r, b]: BoardRegion, to: BoardPoint): BoardPoint {
	const cx = (l + r) / 2, cy = (t + b) / 2, dx = to[0] - cx, dy = to[1] - cy;
	const k = Math.min(dx ? (r - l) / 2 / Math.abs(dx) : Infinity, dy ? (b - t) / 2 / Math.abs(dy) : Infinity, 1);
	return [cx + dx * k, cy + dy * k];
}
const center = ([l, t, r, b]: BoardRegion): BoardPoint => [(l + r) / 2, (t + b) / 2];

export function pointAt(state: BoardState | null, input: PointInput, id: string): PlacedFigure & { target: BoardRegion } {
	const items = boardItems(state);
	let target: BoardRegion;
	if (input.item) {
		const found = items.filter(a => a.id === input.item || a.group === input.item);
		if (!found.length) throw new BoardInputError(`nothing on the board is called "${input.item}". Call board_look for the current ids`);
		target = regionOf(found)!;
	} else if (input.region) {
		const { left, top, right, bottom } = input.region;
		if (!(left < right && top < bottom)) throw new BoardInputError("region needs left < right and top < bottom");
		target = [Math.max(0, left), Math.max(0, top), Math.min(BOARD_WIDTH, right), bottom];
		if (!items.some(a => touches(a, target))) throw new BoardInputError("there is no mark in that region. Call board_look for current coordinates");
	} else throw new BoardInputError("name an item or give a region to point at");
	for (const p of input.label ? labelProblems(input.label) : []) throw new BoardInputError(`label: ${p}`);
	if (input.style === "arrow" && !input.label) throw new BoardInputError("an arrow needs a label: say what it points out");

	const color = colorOf(input.color ?? "orange"), frame = grow(target, 8), drafts: Draft[] = [];
	frame[0] = Math.max(2, frame[0]); frame[1] = Math.max(2, frame[1]); frame[2] = Math.min(BOARD_WIDTH - 2, frame[2]);
	if (input.style === "box") drafts.push({ type: "Rectangle", color, width: 2.5, fill: 0.1, pts: [[frame[0], frame[1]], [frame[2], frame[3]]] });
	if (input.style === "underline") drafts.push({ type: "Line", color, width: 4, pts: [[frame[0], frame[3]], [frame[2], frame[3]]] });
	if (input.label) {
		const text = label(input.label, 0, 0, { size: 20, width: 260, color }), [, corner] = text.pts;
		const [x, y] = freeSpot(items, frame, corner![0], corner![1]), box: BoardRegion = [x, y, x + corner![0], y + corner![1]];
		drafts.push(...move([text], x, y));
		drafts.push({ type: "Arrow", color, width: 2.5, pts: [edgeToward(grow(box, 6), center(frame)), edgeToward(frame, center(box))] });
	}
	const placed = identify(drafts, id, { title: input.label ?? "Highlight" });
	return { items: placed, region: round(regionOf(placed)!), remove: [], target: round(target) };
}

// ─── looking ─────────────────────────────────────────────────────────────────

/** Rows of handwriting, top to bottom: strokes whose heights overlap read as
 *  one line of work. */
function handwritingRows(items: readonly BoardItem[]): { region: BoardRegion; strokes: number }[] {
	const rows: { region: BoardRegion; strokes: number }[] = [];
	for (const region of items.map(a => regionOf([a])!).sort((a, b) => a[1] - b[1])) {
		const row = rows.at(-1);
		const shared = row ? Math.min(row.region[3], region[3]) - region[1] : -1;
		if (row && shared >= Math.min(12, 0.35 * Math.min(row.region[3] - row.region[1], region[3] - region[1]))) {
			row.region = [Math.min(row.region[0], region[0]), row.region[1], Math.max(row.region[2], region[2]), Math.max(row.region[3], region[3])];
			row.strokes++;
		} else rows.push({ region, strokes: 1 });
	}
	return rows;
}

const spot = (region: BoardRegion) => { const [l, t, r, b] = round(region); return `x ${l}–${r}, y ${t}–${b}`; };

/** The board in words: every address the other tools accept. */
export function describeBoard(state: BoardState | null, window?: BoardRegion): string {
	const all = boardItems(state), items = window ? all.filter(a => overlaps(grow(regionOf([a])!, 1), window)) : all;
	const learner = items.filter(a => !isAgentItem(a)), images = learner.filter(a => a.type === "Image");
	const rows = handwritingRows(learner.filter(a => a.type !== "Image")), lines: string[] = [];
	if (rows.length) lines.push("The learner's marks, by row:", ...rows.slice(0, 60).map((row, n) => `- row ${n + 1}: ${spot(row.region)} (${row.strokes} ${row.strokes === 1 ? "stroke" : "strokes"})`), ...(rows.length > 60 ? [`- and ${rows.length - 60} more rows`] : []));
	if (images.length) lines.push("Images the learner inserted:", ...images.map(a => `- ${a.id}: ${spot(regionOf([a])!)}`));
	const groups = new Map<string, BoardItem[]>();
	for (const a of items.filter(isAgentItem)) groups.set(a.group ?? a.id, [...(groups.get(a.group ?? a.id) ?? []), a]);
	if (groups.size) lines.push("Your marks:", ...[...groups].map(([id, group]) => {
		const head = group.find(a => a.title), region = regionOf(group)!;
		const answered = head?.ask && learner.some(a => touches(a, region)) ? ", the learner has drawn in it" : "";
		return `- ${id}: ${head?.ask ? "to complete, " : ""}${JSON.stringify(head?.title ?? "untitled")}, ${spot(region)}${answered}`;
	}));
	if (!lines.length) lines.push(all.length ? "Nothing in this part of the board." : "The board is empty.");
	lines.push(`Next free space starts at y ${nextFreeY(all)}. The board is ${BOARD_WIDTH} wide.`);
	return lines.join("\n");
}

const escape = (text: string) => text.replace(/[&<>"']/g, ch => `&#${ch.charCodeAt(0)};`).replace(/[^\t\n\r\u0020-\uD7FF\uE000-\uFFFD\u{10000}-\u{10FFFF}]/gu, "");
const n2 = (value: number) => String(Math.round(value * 100) / 100);
const RULER = 48;

function itemSvg(item: BoardItem): string {
	const { type, pts } = item, [l, t, r, b] = regionOf([item])!;
	const color = /^#[0-9a-f]{3,8}$/i.test(item.color ?? "") ? item.color! : BOARD_COLORS.ink;
	const width = Number.isFinite(item.width) ? Math.min(100, Math.max(0.2, item.width!)) : 3;
	const stroke = `stroke="${color}" stroke-width="${n2(type === "Highlight" ? width * 5 : width)}" stroke-linecap="round" stroke-linejoin="round"${type === "Highlight" ? ' stroke-opacity="0.32"' : ""}${item.dash ? ' stroke-dasharray="9 7"' : ""}`;
	const fill = item.fill ? `fill="${color}" fill-opacity="${n2(Math.min(1, Math.max(0, item.fill)))}"` : 'fill="none"';
	if (type === "Image") return /^data:image\/(png|jpeg);base64,[A-Za-z0-9+/=]+$/.test(item.src ?? "") ? `<image href="${item.src}" x="${n2(l)}" y="${n2(t)}" width="${n2(r - l)}" height="${n2(b - t)}" preserveAspectRatio="none"/>` : "";
	if (type === "Rectangle") return `<rect x="${n2(l)}" y="${n2(t)}" width="${n2(r - l)}" height="${n2(b - t)}" ${fill} ${stroke}/>`;
	if (type === "Ellipse") return `<ellipse cx="${n2((l + r) / 2)}" cy="${n2((t + b) / 2)}" rx="${n2((r - l) / 2)}" ry="${n2((b - t) / 2)}" ${fill} ${stroke}/>`;
	if (type === "Text") {
		if (!Array.isArray(item.lines) || !item.lines.every(line => typeof line === "string") || !(item.size! > 0)) return "";
		const { ops, scale, x, y } = fitLabel(item, estimateWidth);
		return `<g transform="translate(${n2(x)} ${n2(y)}) scale(${scale.toFixed(4)})">${ops.map(op => "line" in op
			? `<polyline points="${op.line.map(p => p.map(n2).join(",")).join(" ")}" fill="none" stroke="${color}" stroke-width="${n2(op.width)}" stroke-linejoin="round"/>`
			: `<text x="${n2(op.x)}" y="${n2(op.y)}" fill="${color}" font-size="${n2(op.size)}" font-family="${op.math ? "STIX Two Text, Times New Roman, serif" : "Helvetica Neue, Arial, sans-serif"}"${op.italic ? ' font-style="italic"' : ""}${op.bold ? ' font-weight="bold"' : ""} xml:space="preserve">${escape(op.text)}</text>`).join("")}</g>`;
	}
	const at = (p: BoardPoint) => `${n2(p[0])} ${n2(p[1])}`;
	let d = type === "Segments" ? pts.map((p, n) => `${n % 2 ? "L" : "M"}${at(p)}`).join("") : `M${pts.map(at).join("L")}`;
	if (type === "Arrow") {
		const [u, v] = pts.at(-1)!, angle = Math.atan2(v - pts[0]![1], u - pts[0]![0]);
		for (const turn of [-0.45, 0.45]) d += `M${at([u, v])}L${at([u - 20 * Math.cos(angle + turn), v - 20 * Math.sin(angle + turn)])}`;
	}
	return `<path d="${d}" fill="none" ${stroke}/>`;
}

/** Part of the board as a picture, with board coordinates along its edges. */
export function boardSvg(state: BoardState | null, top: number, bottom: number): string {
	const height = bottom - top, items = boardItems(state).filter(a => { const r = regionOf([a])!; return r[3] >= top && r[1] <= bottom; });
	const marks: string[] = [];
	for (let x = 0; x <= BOARD_WIDTH; x += 100) marks.push(`<text x="${RULER + x}" y="16" text-anchor="middle">${x}</text><path d="M${RULER + x} 20V${height + 24}"/>`);
	for (let y = Math.ceil(top / 100) * 100; y <= bottom; y += 100) marks.push(`<text x="${RULER - 6}" y="${y - top + 29}" text-anchor="end">${y}</text><path d="M${RULER} ${y - top + 24}H${RULER + BOARD_WIDTH}"/>`);
	const width = BOARD_WIDTH + RULER + 24, full = height + 32;
	return `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${full}" viewBox="0 0 ${width} ${full}"><rect width="100%" height="100%" fill="#fff"/><g font-family="Arial, sans-serif" font-size="13" fill="#8b8b8b" stroke="none"><g stroke="#e6e6e6" stroke-width="1">${marks.filter(Boolean).map(m => m.replace(/<text/g, '<text stroke="none"')).join("")}</g></g><svg x="${RULER}" y="24" width="${BOARD_WIDTH}" height="${height}" viewBox="0 ${top} ${BOARD_WIDTH} ${height}">${items.map(itemSvg).join("")}</svg></svg>`;
}

/** Which slice of a tall board to look at: the part asked for, or the end. */
export function lookWindow(state: BoardState | null, from: number | undefined, most = 1500): BoardRegion {
	const all = regionOf(boardItems(state)) ?? [0, 0, BOARD_WIDTH, 0], end = Math.ceil(all[3] + 24);
	const top = from !== undefined ? Math.max(0, Math.min(from, Math.max(0, end - 100))) : end <= most ? 0 : end - most;
	return [0, top, BOARD_WIDTH, Math.max(top + 200, Math.min(end, top + most))];
}
