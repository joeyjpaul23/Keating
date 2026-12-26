"use client";

/**
 * The hand-rolled single-canvas graph renderer (decided 2026-09-13 after
 * the research pass — docs/research/graph-rendering.md, Option B).
 *
 * Replaces sigma.js. Why: sigma gave us WebGL node/edge rendering,
 * picking, and a camera, but our cluster regions had to live on foreign
 * canvases injected next to its private DOM stack, drawn from a separate
 * event loop — so hulls lagged behind nodes during pan, raced sigma's
 * canvas sizing on renderer rebuilds, and every camera event re-rasterized
 * the full hull canvas (GPU spikes + audible coil whine). At our scale
 * (338 → low thousands of nodes) one Canvas 2D is comfortably inside
 * 60fps territory, and a single loop makes the desync class of bugs
 * structurally impossible.
 *
 * Architecture (the canonical pattern — browser.engineering, MDN
 * "Optimizing canvas", web.dev canvas performance):
 *   - The renderer is a DUMB DRAW FUNCTION over plain data: nodes with
 *     world-space positions, edges, clusters, colors, settings. Layout
 *     (forceAtlas2) and filtering happen OUTSIDE, in the React component;
 *     this module never computes a position.
 *   - ONE canvas, ONE requestAnimationFrame loop with a dirty flag. Input
 *     and DOM events only mutate state and mark dirty; the loop draws at
 *     most once per frame with every layer under the same camera —
 *     hull fills → hull strokes → edges → nodes → region labels → node
 *     labels → hover. Nothing can ever lag anything else.
 *   - Camera: d3-zoom supplies the verified pan / zoom-to-cursor / pinch
 *     math (screen = world·k + [x,y]). The camera lives in the renderer
 *     instance, so data refetches and settings changes never move it.
 *   - Picking: nearest-node distance check (µs at our scale), with a
 *     PICKING_PAD so the whole hover ring is hit-testable.
 *
 * Zoom-gated labels (the Obsidian text-fade feel): sigma's camera "ratio"
 * convention is kept for the settings' persisted semantics — ratio 1 =
 * fit zoom, SMALLER = zoomed in (ratio = kFit / k). Node labels are
 * fully visible at ratio ≤ labelZoom and fade out across a span
 * proportional to the gate (LABELS_FADE_RATIO)
 * of ratio; cluster labels fade in over the exact same span (sums to 1)
 * so the two never coexist. All labels gate together — no per-node
 * popping.
 *
 * Hover uses a thin outline in the node’s own
 * color at a constant radius, opacity cross-faded over ~180ms, with the
 * name brightening on the SAME factor. Only opacity animates; the only
 * per-frame work when idle is a dirty-flag check (no rAF is scheduled at
 * all until something changes).
 *
 * Unit tests cover the pure helpers (tests/graph-canvas.test.ts); the
 * class itself is DOM-bound and exercised live. Module scope stays
 * DOM-free so the file imports cleanly under Node.
 */

import { select } from "d3-selection";
import { zoom, zoomIdentity, type ZoomBehavior, type ZoomTransform } from "d3-zoom";
import type { Simulation, SimulationLinkDatum } from "d3-force";
import { contours } from "d3-contour";
import { groupColors, type Pt } from "./cluster-geometry.ts";
import { areaNode, buildMapLayout, HEADING_LINE, HEADING_WEIGHT, mapLevelAt, mapLevelScale, mapLevelWeights, NODE_OFFSET, ROW_FONT, type MapBlock, type MapRadial, type MapLayout, type MapRect } from "./graph-map.ts";
import type { RenderedMode } from "@/src/core";
import {
	CHARGE_STRENGTH,
	CLUSTER_PULL_STRENGTH,
	createGraphSimulation,
	DEFAULT_PHYSICS_TUNING,
	DEFAULT_REGION_TUNING,
	sanitizePhysicsTuning,
	sanitizeRegionTuning,
	semanticClustersAtLevel,
	semanticLayoutCommunities,
	semanticLevelWeights,
	zoomScaleForSemanticLevel,
	type PhysicsTuning,
	type RegionTuning,
	INCREMENTAL_GRAVITY,
	LINK_DISTANCE,
	type DepthAnchorMode,
	type GraphRenderSettings,
	type LayoutNode,
	type Position,
	type SemanticCluster,
	type SemanticZoomLevel,
} from "@/src/core";

export type { GraphRenderSettings };

// ─── Public data contract ──────────────────────────────────────────────────

/** One node to draw: world-space position + the short glanceable label. */
export interface CanvasNode {
	id: string;
	x: number;
	y: number;
	label: string;
}

/** One directed edge of the DERIVED view (chains-primary, 2026-09-30):
 *  premise → implication node → conclusion, UNTYPED, all PLAIN
 *  single-shaft arrows — there is no double-shaft glyph anywhere
 *  (the 2026-09-14 ruling died with typed edges). An argument renders
 *  as its geometry: co-premise lines converge HEADLESS onto the
 *  implication point, one arrowed line leaves it; a single-premise
 *  argument is one ordinary arrow (see deriveView). */
export interface CanvasEdge {
	from: string;
	to: string;
}

/** Implication-node ids (the mint law: newGraphChainId in core/graph.ts).
 *  On the canvas an imp node is PURE GEOMETRY (owner, rendering arc
 *  2026-09-30): invisible — no disc, no label — and UNPICKABLE,
 *  excluded from every hit-test path. Exported for the test pin. */
export const isImpNodeId = (id: string): boolean => id.startsWith("arg_");

/** One cluster region: member node ids + the LLM-coined label (or null). */
export interface CanvasCluster {
	id: string;
	label: string | null;
	members: string[];
}

/** Theme colors, resolved to #rrggbb by the caller (canvas wants hex,
 *  and the renderer must not read CSS itself). */
export interface CanvasColors {
	node: string;
	edge: string;
	label: string;
	hoverText: string;
	/** The page, painted behind region labels so edges never cross the text. */
	background: string;
	/** Group colors for the page's mode (GROUP_COLORS). */
	groups: readonly string[];
}

export interface CanvasData {
	nodes: CanvasNode[];
	edges: CanvasEdge[];
	/** The LOGICAL arrows (proposition→conclusion, imp contracted) the
	 *  depth force consumes — absent = the sim derives depth from the
	 *  drawn edges (legacy). Optional so non-graph callers of the
	 *  renderer stay simple. */
	logicalEdges?: CanvasEdge[];
	/** The imp chain linkage — the depth pass anchors each junction at
	 *  the premises/conclusion midpoint (owner, 2026-09-30). */
	impLinks?: ReadonlyArray<{ id: string; premises: ReadonlyArray<string>; conclusion: string }>;
	clusters: CanvasCluster[];
	/** Multi-level semantic clusters (Levels 1–4: Domain → Discipline → Topic →
	 *  Concept group). Active when clusterMode !== "session" and non-empty. */
	semanticClusters?: SemanticCluster[];
	/** Grouping mode: "semantic" uses the 4-level semantic zoom hierarchy when
	 *  available; "session" uses birth-session origin clusters. */
	clusterMode?: "semantic" | "session";
	/** "map" places nodes by subject and "radial" radiates them from one
	 *  starting node (graph-map.ts); otherwise the given node positions are
	 *  drawn and the live physics runs. */
	layout?: "map" | "radial" | "physics";
	colors: CanvasColors;
	/** Body font family (labels must match the app typography). */
	fontFamily: string;
}

export interface RendererCallbacks {
	/** A node was clicked (screen position included for card anchoring). */
	onSelect: (nodeId: string, screenPos: Pt) => void;
	/** Right-click: the picked node (canvas-relative screen position) or
	 *  null when the pointer hit empty stage — the caller opens/closes
	 *  its context menu accordingly. (node interlude, wave 7) */
	onContext: (nodeId: string | null, screenPos: Pt) => void;
	/** The empty stage was clicked. */
	onStageClick: () => void;
	/** Any camera move (pan/zoom) — the caller dismisses anchored UI and
	 *  persists the camera (view state). */
	onCameraMove: (transform: { k: number; x: number; y: number }) => void;
	/** The live sim settled after a drag: commit the new rest state
	 *  (the caller PUTs it to the positions ledger). */
	onCommit: (positions: Record<string, Position>) => void;
	/** Fires only when the dominant semantic zoom level (1–5) changes. */
	onZoomLevelChange?: (level: SemanticZoomLevel) => void;
}

// ─── Constants (ported verbatim from the sigma view) ────────────────────────

const LABEL_SIZE = 12; // the reference label size the wrap-width ratio is taken against
const LABEL_WEIGHT = "500";

/** Region (cluster) labels — wave 7's session names made the labels
 *  LONG: imported-file paths and renamed chat titles. They wrap at a
 *  screen-fixed width (the labels are viewer-relative — this px value
 *  is exact on screen at any zoom), capped at a line count with an
 *  ellipsis on the last line (owner, 2026-09-23: wrap, cap 2–3 lines,
 *  ellipsize — a bounded footprint that keeps most of the path
 *  visible). */
const REGION_LABEL_MAX_WIDTH = 150; // screen px
const REGION_LABEL_MAX_LINES = 3;
const REGION_LABEL_LINE_HEIGHT = 1.3;

/** Typographic hierarchy across semantic zoom levels (1 = Domain … 4 = Concept group). */
const SEMANTIC_FONT_SCALE: Record<1 | 2 | 3 | 4, number> = {
	1: 1.28,
	2: 1.14,
	3: 1.0,
	4: 0.9,
};
const SEMANTIC_FONT_WEIGHT: Record<1 | 2 | 3 | 4, string> = {
	1: "600",
	2: "600",
	3: "500",
	4: "500",
};

/** Wrap one region label: word-wise first (session names), then
 *  char-wise for words alone wider than the max (long file paths — the
 *  node-label discipline), capped at maxLines. Overflow folds into the
 *  last line, ellipsized to fit. measure is the canvas measureText (or a
 *  fake in tests) — pure otherwise. */
export function wrapRegionLabel(
	text: string,
	maxWidth: number,
	maxLines: number,
	measure: (s: string) => number,
): string[] {
	if (maxLines < 1) return [text];
	if (measure(text) <= maxWidth) return [text];
	const lines: string[] = [];
	const pending: string[] = text.split(/\s+/).filter(Boolean);
	// Fill up to maxLines-1 lines; the remainder becomes the last line.
	while (pending.length > 0 && lines.length < maxLines - 1) {
		let line = "";
		while (pending.length > 0) {
			let word = pending[0]!;
			const candidate = line ? `${line} ${word}` : word;
			if (measure(candidate) <= maxWidth) {
				line = candidate;
				pending.shift();
				continue;
			}
			if (!line) {
				// The word alone overflows: char-split it, the remainder stays
				// pending for the next line (paths have no spaces to help).
				const chars = graphemes(word);
				let chunk = "";
				let used = 0;
				while (used < chars.length && measure(chunk + chars[used]) <= maxWidth) chunk += chars[used++];
				word = chars.slice(used).join("");
				if (chunk) {
					lines.push(chunk);
					pending[0] = word;
				} else {
					// Degenerate: one char exceeds the width — keep it whole so
					// the label can never vanish entirely.
					lines.push(word);
					pending.shift();
				}
				line = "";
			}
			break;
		}
		if (line) lines.push(line);
		if (!line && lines.length > 0 && pending.length > 0) continue;
		if (!line && lines.length === 0) break;
	}
	// The remainder rides as the last line: plain if it fits, ellipsized
	// down to the width if not.
	let rest = pending.join(" ");
	if (!rest) return lines;
	if (measure(rest) <= maxWidth) {
		lines.push(rest);
		return lines;
	}
	const tail = graphemes(rest);
	while (tail.length > 1 && measure(`${tail.join("")}…`) > maxWidth) tail.pop();
	lines.push(`${tail.join("")}…`);
	return lines;
}

const graphemeSegmenter = new Intl.Segmenter(undefined, { granularity: "grapheme" });
/** The user-perceived characters of `s` (emoji, flags and accented letters
 *  stay whole) — the only safe units to split a label between. */
function graphemes(s: string): string[] {
	return Array.from(graphemeSegmenter.segment(s), (g) => g.segment);
}

/** Label-only cluster patch (rename-shuffle fix, 2026-09-23): apply a set
 *  of live label updates to the data-side cluster records AND the built
 *  region meta (re-wrapping the changed entries with the provided
 *  measure — the same wrap a geometry build would produce). The
 *  hull-silence guard travels here: a cluster whose CURRENT label is
 *  null is a gone record — no rename can reach it. Pure, in-place on the
 *  provided arrays; returns whether anything changed (the caller only
 *  redraws when it did). Exported for tests. */
export function applyClusterLabels(
	clusters: { id: string; label: string | null }[],
	regionMeta: { id: string; label: string | null; lines: string[] | null }[],
	labels: ReadonlyMap<string, string | null>,
	maxWidth: number,
	maxLines: number,
	measure: (s: string) => number,
): boolean {
	let changed = false;
	for (const cluster of clusters) {
		if (!labels.has(cluster.id)) continue;
		if (cluster.label == null) continue; // hull silence: gone records stay silent
		const label = labels.get(cluster.id) ?? null;
		if (label === cluster.label) continue;
		cluster.label = label;
		changed = true;
	}
	if (!changed) return false;
	for (const rm of regionMeta) {
		if (!labels.has(rm.id)) continue;
		if (rm.label == null) continue;
		const label = labels.get(rm.id) ?? null;
		rm.label = label;
		rm.lines = label
			? wrapRegionLabel(label, maxWidth, maxLines, measure)
			: null;
	}
	return true;
}
const LABEL_MAX_WIDTH = 170; // wrap width at the reference label size, world units
const LABEL_GAP = 2.9; // world units between node edge and first label line (the 2px-at-fit reference ÷ 0.69)
const LABEL_LINE_HEIGHT = 1.3;
/** The node→cluster label cross-fade spans gate × this (camera-ratio
 *  units) — PROPORTIONAL since 2026-09-17. The old absolute span (0.5
 *  ratio) read as a 100% relative change at the old 0.5 gate but a bare
 *  12% sliver at the tuned 8x gate (ratio 4): "lower zoom levels naturally
 *  produce a longer transitionary period while higher ones are more
 *  abrupt" — the user's exact observation. Proportional keeps ONE
 *  transitionary feel at any gate; at the 8x default the handoff fades
 *  across a full stop (8x → 12x). */
export const LABELS_FADE_RATIO = 0.5;

const HOVER_SCALE = 1.65;
const HOVER_FADE_MS = 180; // hover ring opacity fade length
const ZOOM_EASE_MS = 45; // wheel-zoom glide: exponential-ease time constant (~250ms per notch)

/** Extra pickable radius (px) beyond the disc — the whole ring is
 *  hit-testable (the old flicker fix, minus the picking shader). */
const PICKING_PAD = 10;

/** Click vs drag threshold: pointer travel under this many px is a click. */
const CLICK_SLOP = 4;
/** Live-sim tuning — see the class doc comment. */
const LIVE_ALPHA_DECAY = 0.05; // snappier anneal than the settle's 0.0228
const DRAG_ALPHA_TARGET = 0.3; // d3-drag's own reheat constant
const SIM_SETTLE_ALPHA = 0.005; // below this, the sim counts as settled
const COMMIT_DEBOUNCE_MS = 250; // settle → ledger PUT delay (new drags cancel)

/** Cluster territories: each group's edges are dilated and blurred on a
 *  low-res bitmap, then traced into one vector outline per group, so shapes
 *  can be concave and stay sharp at every zoom. */
const REGION_EVERY = 3; // live-sim frames: rebuild every Nth, reuse the rest



/** One horizontal+vertical box-blur round over PREMULTIPLIED RGBA
 *  (Float32, stride 4, length w*h*4). Premultiplying first is what keeps
 *  the blur halo-free: blurring non-premultiplied RGB over varying alpha
 *  bleeds solid color into transparent space. Pure: DOM-free, tested. */
export function boxBlurRound(
	src: Float32Array,
	tmp: Float32Array,
	dst: Float32Array,
	w: number,
	h: number,
	radius: number,
): void {
	if (radius <= 0) {
		dst.set(src);
		return;
	}
	const div = radius * 2 + 1;
	// Horizontal: src → tmp (clamped window, running sum).
	for (let y = 0; y < h; y++) {
		const row = y * w * 4;
		let sum0 = 0, sum1 = 0, sum2 = 0, sum3 = 0;
		for (let x = -radius; x <= radius; x++) {
			const i = row + Math.min(Math.max(x, 0), w - 1) * 4;
			sum0 += src[i]!;
			sum1 += src[i + 1]!;
			sum2 += src[i + 2]!;
			sum3 += src[i + 3]!;
		}
		for (let x = 0; x < w; x++) {
			const o = row + x * 4;
			tmp[o] = sum0 / div;
			tmp[o + 1] = sum1 / div;
			tmp[o + 2] = sum2 / div;
			tmp[o + 3] = sum3 / div;
			const addI = row + Math.min(x + radius + 1, w - 1) * 4;
			const subI = row + Math.max(x - radius, 0) * 4;
			sum0 += src[addI]! - src[subI]!;
			sum1 += src[addI + 1]! - src[subI + 1]!;
			sum2 += src[addI + 2]! - src[subI + 2]!;
			sum3 += src[addI + 3]! - src[subI + 3]!;
		}
	}
	// Vertical: tmp → dst.
	for (let x = 0; x < w; x++) {
		const col = x * 4;
		let sum0 = 0, sum1 = 0, sum2 = 0, sum3 = 0;
		for (let y = -radius; y <= radius; y++) {
			const i = col + Math.min(Math.max(y, 0), h - 1) * w * 4;
			sum0 += tmp[i]!;
			sum1 += tmp[i + 1]!;
			sum2 += tmp[i + 2]!;
			sum3 += tmp[i + 3]!;
		}
		for (let y = 0; y < h; y++) {
			const o = col + y * w * 4;
			dst[o] = sum0 / div;
			dst[o + 1] = sum1 / div;
			dst[o + 2] = sum2 / div;
			dst[o + 3] = sum3 / div;
			const addI = col + Math.min(y + radius + 1, h - 1) * w * 4;
			const subI = col + Math.max(y - radius, 0) * w * 4;
			sum0 += tmp[addI]! - tmp[subI]!;
			sum1 += tmp[addI + 1]! - tmp[subI + 1]!;
			sum2 += tmp[addI + 2]! - tmp[subI + 2]!;
			sum3 += tmp[addI + 3]! - tmp[subI + 3]!;
		}
	}
}

/** Geometry constants are WORLD UNITS (the 2026-09-15 pivot): node/
 *  label/arrowhead sizes come from the settings directly — the same law
 *  as linkDistance — so the world scale is canonical and never depends on
 *  the graph's extent or the viewport. Camera zoom scales them with the
 *  graph (Obsidian-style); edge widths and hull borders stay
 *  viewer-relative hairlines (÷ k); cluster labels stay screen-fixed
 *  (px at any zoom). kFit survives ONLY as the label-gate's "1×"
 *  reference (zoomRatioOf) — a pure LOD threshold, no geometry reads it. */

const clamp01 = (v: number) => Math.min(Math.max(v, 0), 1);

// ─── Pure helpers (unit-tested) ─────────────────────────────────────────────

/**
 * The sigma-compatible "camera ratio": 1 at fit zoom, SMALLER when zoomed
 * in (ratio = kFit / k). The persisted labelZoom setting is denominated in
 * these units, so the gate semantics survive the renderer swap unchanged.
 */
export function zoomRatioOf(kFit: number, k: number): number {
	return kFit / k;
}

/**
 * Node-label opacity at a given camera ratio: 1 at/below the labelZoom
 * threshold, fading to 0 across a span of labelZoom x LABELS_FADE_RATIO
 * (see there). Cluster labels use `1 - this` over the same span — the
 * two cross-fade and never coexist at full opacity.
 */
export function labelAlpha(
	ratio: number,
	labelZoom: number,
	span = labelZoom * LABELS_FADE_RATIO,
): number {
	return clamp01(1 - (ratio - labelZoom) / span);
}

/** The camera transform that frames `bbox` in a w×h viewport with padding. */
export function fitTransform(
	bbox: { minX: number; maxX: number; minY: number; maxY: number },
	w: number,
	h: number,
	padding: number,
): { x: number; y: number; k: number } {
	const bw = Math.max(bbox.maxX - bbox.minX, 1e-6);
	const bh = Math.max(bbox.maxY - bbox.minY, 1e-6);
	const k = Math.min((w - 2 * padding) / bw, (h - 2 * padding) / bh);
	const cx = (bbox.minX + bbox.maxX) / 2;
	const cy = (bbox.minY + bbox.maxY) / 2;
	return { x: w / 2 - cx * k, y: h / 2 - cy * k, k };
}

/** Screen space the home page floats over the canvas: the search row, zoom
 *  bar and a group name on top, the composer at the bottom. */
const FRAME_INSET = { top: 150, bottom: 190 };
/** Framing never zooms past this, so a graph of one or two nodes keeps
 *  ordinary node and label sizes. */
const MAX_FRAME_SCALE = 1.5;

/** Frame `bbox` in the part of a w×h canvas left clear by the page's controls
 *  (the whole canvas when it is too short for that). `cy` is the clear area's
 *  vertical center on screen. */
export function frameTransform(
	bbox: { minX: number; maxX: number; minY: number; maxY: number },
	w: number,
	h: number,
	padding = 40,
	maxScale = MAX_FRAME_SCALE,
): { x: number; y: number; k: number; cy: number } {
	const roomy = h - FRAME_INSET.top - FRAME_INSET.bottom >= 200;
	const top = roomy ? FRAME_INSET.top : 0;
	const clear = roomy ? h - top - FRAME_INSET.bottom : h;
	// The insets already hold the graph off the vertical edges.
	const fit = fitTransform(bbox, w, clear + (roomy ? 2 * padding : 0), padding);
	const k = Math.max(Math.min(fit.k, maxScale), 0.02);
	const cy = top + clear / 2;
	return {
		x: w / 2 - ((bbox.minX + bbox.maxX) / 2) * k,
		y: cy - ((bbox.minY + bbox.maxY) / 2) * k,
		k,
		cy,
	};
}

/** The arrowhead geometry for a directed edge a→b: shaft endpoints
 *  (clear of both node discs) and the head triangle (tip on the target
 *  disc edge, wideness = 0.8 × head length — the sigma arrow shape). */
/** One complete arrow glyph: shaft + head triangle. */
export interface ArrowGeom {
	shaftFrom: Pt;
	shaftTo: Pt;
	tip: Pt;
	left: Pt;
	right: Pt;
}

export function arrowGeometry(
	a: Pt,
	b: Pt,
	fromRadius: number,
	toRadius: number,
	headLength: number,
): ArrowGeom | null {
	const dx = b.x - a.x;
	const dy = b.y - a.y;
	const len = Math.hypot(dx, dy);
	if (len < 1e-6) return null; // degenerate (coincident) — skip
	const ux = dx / len;
	const uy = dy / len;
	const tip = { x: b.x - ux * toRadius, y: b.y - uy * toRadius };
	const base = { x: tip.x - ux * headLength, y: tip.y - uy * headLength };
	const halfW = 0.4 * headLength;
	return {
		shaftFrom: { x: a.x + ux * fromRadius, y: a.y + uy * fromRadius },
		shaftTo: base,
		tip,
		left: { x: base.x - uy * halfW, y: base.y + ux * halfW },
		right: { x: base.x + uy * halfW, y: base.y - ux * halfW },
	};
}


/** Nearest node within maxDist of a screen point (linear scan — µs at
 *  our scale; a spatial grid only earns its keep past ~10k nodes). */
export function pickNearest<T extends { id: string; x: number; y: number }>(
	nodes: T[],
	px: number,
	py: number,
	maxDist: number,
): T | null {
	let best: T | null = null;
	let bestD = maxDist * maxDist; // compare squared distances
	for (const n of nodes) {
		const d = (n.x - px) ** 2 + (n.y - py) ** 2;
		if (d < bestD) {
			bestD = d;
			best = n;
		}
	}
	return best;
}

// ─── Canvas text helpers (ported verbatim) ─────────────────────────────────

/** Word-wrap for canvas text. Never truncates: overlong single words are
 *  hard-broken by character so no line ever exceeds maxWidth. */
function wrapLabel(context: CanvasRenderingContext2D, text: string, maxWidth: number): string[] {
	const lines: string[] = [];
	for (const word of text.split(/\s+/).filter(Boolean)) {
		const last = lines.length > 0 ? lines[lines.length - 1]! : null;
		if (last !== null) {
			const joined = `${last} ${word}`;
			if (context.measureText(joined).width <= maxWidth) {
				lines[lines.length - 1] = joined;
				continue;
			}
		}
		let chunk = "";
		for (const char of graphemes(word)) {
			if (chunk && context.measureText(`${chunk}${char}`).width > maxWidth) {
				lines.push(chunk);
				chunk = char;
			} else {
				chunk += char;
			}
		}
		if (chunk) lines.push(chunk);
	}
	return lines;
}

/** World-unit sizes for the label pass, derived once per geometry build. */
interface WorldSizes {
	nodeR: number; // node disc radius, world units
	hoverRadius: number; // hover ring outer radius, world units
	labelSize: number; // node label font, world units
	labelGap: number; // node edge → first label line, world units
}

/** The pre-wrapped node name, centered below the node in WORLD units —
 *  identical geometry at rest and on hover, so hover only changes the
 *  color, nothing jumps. Lines are wrapped once per geometry build, never
 *  per frame. */
function drawNameLines(
	context: CanvasRenderingContext2D,
	x: number,
	y: number,
	lines: string[],
	world: WorldSizes,
	color: string,
): void {
	context.fillStyle = color;
	context.textAlign = "center";
	context.textBaseline = "top";
	const firstTop = y + world.nodeR + world.labelGap;
	for (let i = 0; i < lines.length; i++) {
		context.fillText(lines[i]!, x, firstTop + i * world.labelSize * LABEL_LINE_HEIGHT);
	}
}

/** A region label over the graph: the page color outlines the glyphs first. */
function fillLabel(ctx: CanvasRenderingContext2D, text: string, x: number, y: number, background: string, k: number): void {
	ctx.strokeStyle = background;
	ctx.lineJoin = "round";
	ctx.lineWidth = 5 / k;
	ctx.strokeText(text, x, y);
	ctx.fillText(text, x, y);
}

/** Blurred coverage (0–1) where a territory begins, and the lead over the
 *  next group a pixel needs: the lead leaves a strip of page between two. */
const REGION_CUT = 0.3;
const REGION_GAP = 0.14;
/** The coverage each member adds around itself: peak, and spread in dilations. */
const MOUND_HEIGHT = 0.55;
const MOUND_SPREAD = 1.1;
/** How far a territory reaches above its top node, in dilations: the group
 *  name sits past it. */
const TERRITORY_REACH = 1.9;
/** The outline around a territory. */
const REGION_LINE_ALPHA = 0.75;
const REGION_LINE_WIDTH = 1.25; // screen px

/** A closed curve through the midpoints of a ring's sides. */
function traceSmoothRing(path: Path2D, ring: Pt[]): void {
	const mid = (a: Pt, b: Pt): Pt => ({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 });
	const start = mid(ring[ring.length - 1]!, ring[0]!);
	path.moveTo(start.x, start.y);
	ring.forEach((p, i) => {
		const end = mid(p, ring[(i + 1) % ring.length]!);
		path.quadraticCurveTo(p.x, p.y, end.x, end.y);
	});
	path.closePath();
}

/** Lines sit a step behind the nodes they join. */
const EDGE_ALPHA = 0.8;
/** Screen gap between a group and its name. */
const REGION_LABEL_GAP = 8;

/** Node names below this on-screen size are texture, not text. */
const LEGIBLE_LABEL_PX = 6;

/** The largest a map heading is drawn, screen px per level: past it, zooming in
 *  makes room instead of bigger words. */
const MAP_HEADING_CAP: Record<1 | 2 | 3 | 4, number> = { 1: 44, 2: 32, 3: 22, 4: 16 };
/** Map text fades in from this on-screen size, and is never drawn smaller. */
const MAP_TEXT_FROM = 6;
/** Palette slots for domains, largest domain first: the calm hues lead. */
const MAP_COLOR_ORDER = [1, 3, 4, 0, 6, 7, 9, 8, 5, 2];
const mapTextAlpha = (px: number): number => clamp01((px - MAP_TEXT_FROM) / 2.5);

// ─── The renderer ───────────────────────────────────────────────────────────

export class GraphCanvasRenderer {
	private canvas: HTMLCanvasElement;
	private ctx: CanvasRenderingContext2D;
	private callbacks: RendererCallbacks;
	private zoomBehavior: ZoomBehavior<HTMLCanvasElement, unknown>;
	private transform: ZoomTransform = zoomIdentity;
	/** Set once the first fit happens; the camera then survives setData. */
	private hasFit = false;
	/** Last-synced CSS size — the resize anchor computes the world point
	 *  under the PRE-resize viewport center from these (ResizeObserver
	 *  callbacks already see the NEW size in clientWidth/Height). */
	private viewW = 0;
	private viewH = 0;
	/** The k that frames the whole graph — the label-gate's "1×". */
	private kFit = 1;
	/** World-space bounds of the current nodes — fit() and the resize-time
	 *  kFit refresh share it (computed once per setData, not per resize). */
	private worldBBox: { minX: number; maxX: number; minY: number; maxY: number } | null = null;

	private data: CanvasData | null = null;
	/** The map, when that is the layout. */
	private map: MapLayout | null = null;
	/** Color per domain on the map. */
	private mapColors = new Map<string, string>();
	/** Premises and conclusions of each proposition, for the hover. */
	private mapTies = new Map<string, Set<string>>();
	/** The area under the pointer while names are too small to read. */
	private hoverArea: string | null = null;
	/** id -> node for the current data (avoids O(n^2) scans). */
	private nodeById = new Map<string, CanvasNode>();
	private settings: GraphRenderSettings | null = null;
	private visible: ReadonlySet<string> | null = null;

	// ── Live physics ──
	// One d3-force sim shared with the server settle (createGraphSimulation
	// in @/src/core): dragging pins fx/fy and reheats (alphaTarget), release
	// un-pins and the sim anneals; once alpha drops below SIM_SETTLE_ALPHA
	// the new rest state is debounced-committed via onCommit. The sim mutates
	// data.nodes IN PLACE (they ARE the sim nodes — zero copying), so every
	// tick just bumps geoVersion and the draw loop rebuilds geometry.
	private sim: Simulation<LayoutNode, SimulationLinkDatum<LayoutNode>> | null = null;
	private simById = new Map<string, LayoutNode>();
	private simActive = false;
	private dragId: string | null = null;
	private dragOrigin: Pt | null = null;
	private simMoved = false; // any real movement since the last commit
	private commitTimer: ReturnType<typeof setTimeout> | null = null;

	private frameId: number | null = null;
	private dirty = true;
	/** True while tick() runs: markDirty inside the loop (d3's zoom event
	 *  fires from advanceZoom) must NOT schedule — the loop schedules
	 *  itself below. Un-guarded, each glide frame leaked an extra queued
	 *  tick and draws multiplied per displayed frame (20fps zoom bug). */
	private inTick = false;

	// Hover transition: fade 0 = resting, 1 = fully hovered; the animating
	// flag keeps the loop scheduled until the fade settles (then rAF stops).
	private hoverId: string | null = null;
	/** The node the outline is drawn on. OUTLIVES hoverId on hover-out so the
	 *  fade has something to draw (hoverId nulls instantly; without this
	 *  the outline popped off in one frame instead of fading). Cleared when
	 *  the outgoing fade completes. */
	private hoverNode: CanvasNode | null = null;
	private hoverFade = 0;
	private hoverFrom = 0;
	private hoverTarget = 0;
	private hoverStart = 0;
	// Smooth wheel zoom: wheel events accumulate a target scale (cursor-
	// anchored); each tick eases the camera toward it instead of jumping.
	private zoomTarget: { k: number; x: number; y: number } | null = null;
	/** Clock for frame-rate-independent easing (updated every tick). */
	private lastTickAt = 0;
	private animating = false;

	private resizeObserver: ResizeObserver;
	private downPos: Pt | null = null;

	// ── Cached world geometry ─────────────────────────────────────────────
	// Everything above is drawn per frame; everything below is derived from
	// data+visibility+settings+kFit and rebuilt ONLY when one of those
	// changes (geoVersion). Camera moves just re-rasterize the same paths.
	private geoVersion = 0; // bump = geometry inputs changed
	private builtVersion = -1; // version the cache was built at
	/** One bucket per group color, plus the neutral one for links between groups
	 *  and nodes outside any group. */
	private paths: Map<string, { nodes: Path2D; shafts: Path2D; heads: Path2D }> | null = null;
	/** Scratch the group masks are rasterized on; never shown. */
	private regionCanvas: HTMLCanvasElement | null = null;
	/** Each group's territory as an outline in world coordinates. */
	private regionShapes: { color: string; path: Path2D }[] = [];
	/** Region labels: horizontal center, top edge and color, computed at splat build. */
	private regionMeta: { id: string; label: string | null; lines: string[] | null; cx: number; top: number; color: string }[] = [];
	/** Per-level semantic label anchors (Levels 1–4), precomputed on geoVersion. */
	private semanticRegionMeta: Record<1 | 2 | 3 | 4, { id: string; label: string | null; lines: string[] | null; cx: number; top: number; color: string }[]> = {
		1: [],
		2: [],
		3: [],
		4: [],
	};
	/** Which semantic level (1–4) the current splat bitmap represents. */
	private activeSemanticSplatLevel: 1 | 2 | 3 | 4 = 3;
	private lastReportedZoomLevel: SemanticZoomLevel | null = null;
	private regionTuning: RegionTuning = DEFAULT_REGION_TUNING;
	private physicsTuning: PhysicsTuning = DEFAULT_PHYSICS_TUNING;
	/** Gravity center for the live sim (graph bbox centroid at setData). */
	private simCenter: Pt = { x: 0, y: 0 };
	private regionBuiltVersion = -1;
	private frameCount = 0; // draw counter for the live-sim splat throttle
	private labelLines = new Map<string, string[]>();
	private worldLabelFont = "";
	private world: WorldSizes = { nodeR: 0, hoverRadius: 0, labelSize: 0, labelGap: 0 };

	constructor(
		canvas: HTMLCanvasElement,
		callbacks: RendererCallbacks,
		/** The caller's persisted camera (view state — localStorage): when
		 *  present it REPLACES the first-open fit; the graph opens exactly
		 *  where the user left it (2026-09-15: a default zoom exists only
		 *  on first open, ever). Invalid shapes fall back to fit. */
		initialCamera?: { k: number; x: number; y: number } | null,
	) {
		this.canvas = canvas;
		const ctx = canvas.getContext("2d");
		if (!ctx) throw new Error("2d context unavailable");
		this.ctx = ctx;
		this.callbacks = callbacks;

		// d3-zoom owns pan / wheel zoom-to-cursor / touch pinch; every
		// transform change just marks dirty (draws happen in OUR loop).
		this.zoomBehavior = zoom<HTMLCanvasElement, unknown>()
			.scaleExtent([0.02, 40])
			.on("zoom", ({ transform }) => {
				this.transform = transform;
				this.markDirty();
				// The transform doubles as the persistence payload (view state).
				this.callbacks.onCameraMove(transform);
			});
		select(canvas)
			.call(this.zoomBehavior)
			// No surprise dblclick-zoom (sigma had none).
			.on("dblclick.zoom", null)
			// Wheel is OURS now: d3's instant per-notch jump felt janky; the
			// eased glide below replaces it (pan and pinch stay d3's).
			.on("wheel.zoom", null);

		canvas.addEventListener("wheel", this.onWheel, { passive: false });
		canvas.addEventListener("pointermove", this.onPointerMove);
		canvas.addEventListener("pointerdown", this.onPointerDown);
		canvas.addEventListener("pointerup", this.onPointerUp);
		canvas.addEventListener("pointerleave", this.onPointerLeave);
		// Right-click → the caller's context menu (node interlude). Always
		// preventDefault: the native menu on a full-bleed custom canvas is
		// never useful; the caller decides what (if anything) opens.
		canvas.addEventListener("contextmenu", this.onContextMenu);

		// The persisted camera: replace the default with wherever the user
		// left the graph. Applied through the zoom behavior so d3's internal
		// state and ours agree (the same path fit() uses); hasFit so neither
		// the ResizeObserver nor setData re-fits over it.
		if (
			initialCamera &&
			typeof initialCamera.k === "number" && Number.isFinite(initialCamera.k) && initialCamera.k > 0 &&
			typeof initialCamera.x === "number" && Number.isFinite(initialCamera.x) &&
			typeof initialCamera.y === "number" && Number.isFinite(initialCamera.y)
		) {
			this.hasFit = true;
			select(canvas).call(
				this.zoomBehavior.transform,
				zoomIdentity.translate(initialCamera.x, initialCamera.y).scale(initialCamera.k),
			);
		}

		this.resizeObserver = new ResizeObserver(() => {
			// The world point under the pre-resize viewport center — the
			// visual anchor the new transform must preserve. Capture it
			// BEFORE syncSize (which updates viewW/H to the new size).
			const prevW = this.viewW;
			const prevH = this.viewH;
			const { x: tx, y: ty, k } = this.transform;
			const wx = (prevW / 2 - tx) / k;
			const wy = (prevH / 2 - ty) / k;
			this.syncSize();
			if (!this.hasFit) this.fit(); // first real size → fit once
			else {
				this.refreshFitZoom(); // the gate's "1×" is viewport-bound
				// Center-anchor (2026-09-17, owner): same world point under
				// the NEW center. Applied through the zoom behavior like every
				// camera move (d3 state, persistence, card-dismiss all agree).
				if (prevW > 0 && prevH > 0 && this.viewW > 0 && this.viewH > 0) {
					select(canvas).call(
						this.zoomBehavior.transform,
						zoomIdentity.translate(this.viewW / 2 - wx * k, this.viewH / 2 - wy * k).scale(k),
					);
				}
			}
			// Redraw SYNCHRONOUSLY: syncSize may have reallocated the backing
			// store (which clears the canvas), and during live window resizes
			// rAF is starved by relayout — a deferred draw would leave the
			// canvas blank for the whole drag (the resize-blanking bug).
			this.draw();
		});
		this.resizeObserver.observe(canvas);
		this.syncSize();
	}

	// ── Public API ──

	setData(data: CanvasData): void {
		const before = this.data?.layout;
		this.data = data;
		this.buildMap();
		this.nodeById = new Map(data.nodes.map((n) => [n.id, n]));
		let minX = Infinity;
		let minY = Infinity;
		let maxX = -Infinity;
		let maxY = -Infinity;
		for (const n of data.nodes) {
			if (n.x < minX) minX = n.x;
			if (n.y < minY) minY = n.y;
			if (n.x > maxX) maxX = n.x;
			if (n.y > maxY) maxY = n.y;
		}
		if (this.map) {
			minX = 0;
			minY = 0;
			maxX = this.map.w;
			maxY = this.map.h;
		}
		this.worldBBox = { minX, maxX, minY, maxY };
		// A remembered camera can point past a map that has since reflowed.
		const { x: tx, y: ty, k } = this.transform;
		const lost = this.map !== null && this.viewW > 0 &&
			(maxX * k + tx < 80 || minX * k + tx > this.viewW - 80 || maxY * k + ty < 80 || minY * k + ty > this.viewH - 80);
		if (data.nodes.length > 0 && (!this.hasFit || lost || (before !== undefined && before !== data.layout))) this.fit();
		// The camera may be user-restored (constructor initialCamera) — the
		// gate's "1×" reference still needs the fresh bbox's fit zoom.
		else this.refreshFitZoom();
		// Rebuild the live sim around the fresh nodes. New data means the
		// server spoke (merge or refetch); any pending commit is moot and
		// the graph is at rest until the next drag.
		if (this.commitTimer) {
			clearTimeout(this.commitTimer);
			this.commitTimer = null;
		}
		this.simActive = false;
		this.dragId = null;
		this.simMoved = false;
		this.simCenter = { x: (minX + maxX) / 2, y: (minY + maxY) / 2 };
		this.buildSim();
		this.geoVersion++; // new data → rebuild world geometry
		this.regionBuiltVersion = -1;
		this.markDirty();
	}

	/** Lay the graph out by subject and move every node to its place. */
	private buildMap(): void {
		const data = this.data;
		this.map = null;
		if (!data || (data.layout !== "map" && data.layout !== "radial") || data.nodes.length === 0) return;
		const nodes = data.nodes.filter((n) => !isImpNodeId(n.id));
		const edges = data.logicalEdges ?? data.edges;
		const inChain = new Set((data.impLinks ?? []).map((l) => l.id));
		const ctx = this.ctx;
		const prevFont = ctx.font;
		const map = buildMapLayout({
			nodes,
			edges,
			arguments: [
				...(data.impLinks ?? []),
				// Arguments with one premise have no implication node of their own.
				...data.edges.filter((e) => !inChain.has(e.from) && !inChain.has(e.to)).map((e) => ({ premises: [e.from], conclusion: e.to })),
			],
			clusters: this.isSemanticActive()
				? data.semanticClusters!
				: data.clusters.map((c) => ({ id: c.id, level: 2 as const, label: c.label ?? "Removed source", path: [], parentId: null, members: c.members, propositionCount: c.members.length })),
			measure: (text, font, weight) => {
				ctx.font = `${weight} ${font}px ${data.fontFamily}`;
				return ctx.measureText(text).width;
			},
			wrap: wrapRegionLabel,
			shape: data.layout,
		});
		ctx.font = prevFont;
		this.map = map;
		const domains = map.blocks.filter((b) => b.domain === b.id).sort((a, b) => b.members.length - a.members.length || (a.id < b.id ? -1 : 1));
		this.mapColors = new Map(domains.map((b, i) => [b.id, data.colors.groups[MAP_COLOR_ORDER[i % MAP_COLOR_ORDER.length]! % data.colors.groups.length]!]));
		this.hoverArea = null;
		this.mapTies = new Map();
		for (const e of edges) {
			for (const [a, b] of [[e.from, e.to], [e.to, e.from]] as const) {
				const set = this.mapTies.get(a) ?? new Set<string>();
				set.add(b);
				this.mapTies.set(a, set);
			}
		}
		for (const n of data.nodes) {
			const row = map.rows.get(n.id);
			n.x = row ? row.x - NODE_OFFSET : 0;
			n.y = row ? row.y + ROW_FONT / 2 : 0;
		}
	}

	/** The groups drawn at the current zoom, each with its color. */
	private activeGroups(): { id: string; label: string | null; members: string[]; color: string }[] {
		const data = this.data;
		if (!data) return [];
		const groups = this.isSemanticActive() && data.semanticClusters
			? semanticClustersAtLevel(data.semanticClusters, this.activeSemanticSplatLevel)
			: data.clusters;
		const colors = groupColors(groups.map((g) => g.id), data.colors.groups);
		return groups.map((g) => ({ ...g, color: colors.get(g.id)! }));
	}

	private isSemanticActive(): boolean {
		return (
			(this.data?.clusterMode ?? "semantic") === "semantic" &&
			(this.data?.semanticClusters?.length ?? 0) > 0
		);
	}

	/** Smoothly zoom around viewport center to a target semantic zoom level (1–5). */
	zoomToSemanticLevel(level: SemanticZoomLevel): void {
		if (!this.settings || !this.data || this.data.nodes.length === 0) return;
		const w = this.canvas.clientWidth;
		const h = this.canvas.clientHeight;
		if (w < 10 || h < 10) return;
		const targetK = Math.min(
			Math.max(this.map ? mapLevelScale(this.kFit, level) : zoomScaleForSemanticLevel(this.kFit, this.settings.labelZoom, level), 0.02),
			40,
		);
		const cy = this.worldBBox ? frameTransform(this.worldBBox, w, h).cy : h / 2;
		if (this.map?.radial) {
			// Bring the start, or the node nearest the middle, to the middle.
			const now = this.transform;
			const off = (b: MapBlock) => Math.hypot(areaNode(b).x * now.k + now.x - w / 2, areaNode(b).y * now.k + now.y - cy);
			const next = level === 1 ? null : this.map.blocks.filter((b) => b.level === Math.min(level, 3)).sort((a, b) => off(a) - off(b))[0];
			const goal = !next ? this.map.radial.center : level < 4 ? areaNode(next) : { x: next.x + next.w / 2, y: next.y + Math.min(next.h / 2, (h * 0.3) / targetK) };
			// Zooming about this fixed point ends with the goal in the middle.
			const grow = targetK / now.k;
			if (Math.abs(grow - 1) < 0.01) {
				select(this.canvas).call(this.zoomBehavior.transform, zoomIdentity.translate(w / 2 - goal.x * targetK, cy - goal.y * targetK).scale(targetK));
				return;
			}
			this.zoomTarget = { k: targetK, x: (w / 2 - (goal.x * now.k + now.x) * grow) / (1 - grow), y: (cy - (goal.y * now.k + now.y) * grow) / (1 - grow) };
			this.lastTickAt = performance.now();
			this.markDirty();
			return;
		}
		// On the map, zoom toward the area nearest the middle, not a blank spot.
		const { x: tx, y: ty, k } = this.transform;
		const target = (this.map?.blocks ?? [])
			.filter((b) => b.level === Math.min(level, 4))
			.map((b) => ({ x: Math.min(Math.max(w / 2, b.x * k + tx), (b.x + b.w) * k + tx), y: Math.min(Math.max(cy, b.y * k + ty), (b.y + b.h) * k + ty) }))
			.sort((a, b) => Math.hypot(a.x - w / 2, a.y - cy) - Math.hypot(b.x - w / 2, b.y - cy))[0];
		this.zoomTarget = { k: targetK, x: target?.x ?? w / 2, y: target?.y ?? cy };
		this.lastTickAt = performance.now();
		this.markDirty();
	}

	/** Pan/zoom to frame a set of node ids (or zoom into a single proposition
	 *  and optionally select it so its detail card opens). */
	focusNodes(nodeIds: ReadonlyArray<string>, selectSingle = false): void {
		if (!this.data || !this.settings || nodeIds.length === 0) return;
		const w = this.canvas.clientWidth;
		const h = this.canvas.clientHeight;
		if (w < 10 || h < 10) return;
		const pts: CanvasNode[] = [];
		for (const id of nodeIds) {
			const n = this.nodeById.get(id);
			if (n && !isImpNodeId(n.id)) pts.push(n);
		}
		if (pts.length === 0) return;
		this.zoomTarget = null;
		if (pts.length === 1) {
			const node = pts[0]!;
			const targetK = Math.min(
				Math.max(this.map ? mapLevelScale(this.kFit, 5) : zoomScaleForSemanticLevel(this.kFit, this.settings.labelZoom, 5), this.transform.k, 0.02),
				40,
			);
			const { cy } = frameTransform({ minX: node.x, maxX: node.x, minY: node.y, maxY: node.y }, w, h);
			const tx = w / 2 - node.x * targetK;
			const ty = cy - node.y * targetK;
			select(this.canvas).call(
				this.zoomBehavior.transform,
				zoomIdentity.translate(tx, ty).scale(targetK),
			);
			if (selectSingle) {
				this.callbacks.onSelect(node.id, { x: w / 2, y: cy });
			}
			return;
		}
		let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
		for (const n of pts) {
			if (n.x < minX) minX = n.x;
			if (n.y < minY) minY = n.y;
			if (n.x > maxX) maxX = n.x;
			if (n.y > maxY) maxY = n.y;
		}
		this.frame({ minX, maxX, minY, maxY });
	}

	private frame(box: { minX: number; maxX: number; minY: number; maxY: number }): void {
		// A closer cap than the whole graph's: this is a request to zoom in.
		const t = frameTransform(box, this.canvas.clientWidth, this.canvas.clientHeight, 60, MAX_FRAME_SCALE * 2);
		select(this.canvas).call(
			this.zoomBehavior.transform,
			zoomIdentity.translate(t.x, t.y).scale(t.k),
		);
	}

	setSettings(settings: GraphRenderSettings): void {
		this.settings = settings;
		this.geoVersion++; // sizes/wrap width changed → rebuild geometry
		this.markDirty();
	}

	/** Dev tuning for region rendering (session-only, never persisted):
	 *  invalid numbers fall back to defaults — the number inputs can be
	 *  emptied while typing. Forces a region bitmap rebuild. */
	setRegionTuning(input: Partial<RegionTuning>): void {
		this.regionTuning = sanitizeRegionTuning(input);
		this.regionBuiltVersion = -2; // never equals geoVersion → rebuild
		// Off switch turning off: drop the bitmap immediately so the
		// blit stops on the next frame — the rebuild itself skips all
		// compute (buildRegions).
		if (!this.regionTuning.enabled) {
			this.regionShapes = [];
		}
		this.markDirty();
	}

	/** Live-sim physics controls: rebuilds the sim from the CURRENT
	 *  node positions (same node objects — x/y and any drag pin fx/fy
	 *  survive; velocities restart clean, which reads as "re-relax with
	 *  the new feel"). A mid-settle change re-anneals, which is the
	 *  honest response to new physics. An unchanged tuning is a no-op,
	 *  and `reheat: false` (the saved tuning applied on load) only
	 *  rebuilds: re-annealing then would move and re-save the layout on
	 *  every visit. */
	setPhysicsTuning(input: Partial<PhysicsTuning>, reheat = true): void {
		const next = sanitizePhysicsTuning(input);
		const cur = this.physicsTuning;
		if ((Object.keys(next) as (keyof PhysicsTuning)[]).every((k) => next[k] === cur[k])) return;
		this.physicsTuning = next;
		this.buildSim();
		// Reheat: a tuning change re-anneals the layout from its current
		// state, so mode toggles (off/vertical/radial) visibly RE-FORM the
		// graph instead of waiting for the next drag. Mid-drag is safe —
		// buildSim preserved the pinned node's fx/fy.
		if (this.sim && reheat) {
			this.sim.alpha(1);
			this.simActive = true;
		}
		this.markDirty();
	}

	/** Label-only channel (rename-shuffle fix, 2026-09-23): live
	 *  cluster-label updates with NO setData. The rename path used to
	 *  build a fresh snapshot object, which flowed setData → geometry
	 *  rebuild — and the rebuild treats the last-fetched ledger as
	 *  authoritative and cancels any pending drag commit, so a rename
	 *  visibly rewound the whole graph whenever display had drifted
	 *  (recent drag, mid-anneal, physics re-anneal). This channel touches
	 *  ONLY label text: the region meta the draw pass reads plus the
	 *  data-side cluster record (so the next geometry rebuild —
	 *  visibility/settings/size — keeps the fresh label). Nodes, the
	 *  sim, positions, and the pending commit are never touched. */
	setClusterLabels(labels: ReadonlyMap<string, string | null>): void {
		const data = this.data;
		if (!data) return;
		const settings = this.settings;
		// No settings yet → nothing is drawn; patch the data side only and
		// let the next build derive the wrap (same guard the build uses).
		if (!settings) {
			applyClusterLabels(data.clusters, [], labels, REGION_LABEL_MAX_WIDTH, REGION_LABEL_MAX_LINES, () => 0);
			return;
		}
		const ctx = this.ctx;
		const prevFont = ctx.font;
		ctx.font = `${LABEL_WEIGHT} ${settings.clusterLabelSize}px ${data.fontFamily}`;
		const changed = applyClusterLabels(
			data.clusters,
			this.regionMeta,
			labels,
			REGION_LABEL_MAX_WIDTH,
			REGION_LABEL_MAX_LINES,
			(s) => ctx.measureText(s).width,
		);
		ctx.font = prevFont;
		// Headings take room on the map, so a new name lays it out again.
		if (changed && this.map && !this.isSemanticActive()) this.buildMap();
		if (changed) this.markDirty();
	}

	setVisible(visible: ReadonlySet<string> | null): void {
		this.visible = visible;
		this.geoVersion++; // member visibility changes hulls + paths
		this.markDirty();
	}

	/** Frame the whole graph (padding included). Keeps the camera on later
	 *  setData calls — call fit() only for an explicit re-frame (the
	 *  first-ever open; afterwards the caller-persisted camera wins). */
	fit(): void {
		if (!this.data || this.data.nodes.length === 0 || !this.worldBBox) return;
		const w = this.canvas.clientWidth;
		const h = this.canvas.clientHeight;
		if (w < 10 || h < 10) return; // layout not ready yet; the ResizeObserver retries
		const t = frameTransform(this.worldBBox, w, h);
		this.kFit = t.k;
		this.hasFit = true;
		select(this.canvas).call(
			this.zoomBehavior.transform,
			zoomIdentity.translate(t.x, t.y).scale(t.k),
		);
	}

	/** Refresh the label-gate's "1×" reference from the current bbox +
	 *  viewport. kFit feeds ONLY zoomRatioOf now (the 2026-09-15 pivot
	 *  removed it from geometry) — so this never touches geoVersion. */
	private refreshFitZoom(): void {
		if (!this.worldBBox) return;
		const w = this.canvas.clientWidth;
		const h = this.canvas.clientHeight;
		if (w >= 10 && h >= 10) this.kFit = frameTransform(this.worldBBox, w, h).k;
	}

	destroy(): void {
		if (this.frameId !== null) cancelAnimationFrame(this.frameId);
		if (this.commitTimer) clearTimeout(this.commitTimer);
		this.sim = null;
		this.simActive = false;
		this.dragId = null;
		this.resizeObserver.disconnect();
		select(this.canvas).on(".zoom", null);
		this.canvas.removeEventListener("wheel", this.onWheel);
		this.canvas.removeEventListener("pointermove", this.onPointerMove);
		this.canvas.removeEventListener("pointerdown", this.onPointerDown);
		this.canvas.removeEventListener("pointerup", this.onPointerUp);
		this.canvas.removeEventListener("pointerleave", this.onPointerLeave);
		this.canvas.removeEventListener("contextmenu", this.onContextMenu);
		this.canvas.style.cursor = "";
	}

	// ── Event handlers (state mutation only — never draw) ──

	/** Wheel: accumulate the zoom target; the camera GLIDES toward it in the
	 *  tick loop (cursor-anchored). Sensitivity formula is d3-zoom's own. */
	private onWheel = (e: WheelEvent) => {
		e.preventDefault();
		const delta = -e.deltaY * (e.deltaMode === 1 ? 0.05 : e.deltaMode ? 1 : 0.002);
		const { x, y } = this.eventPos(e);
		const current = this.zoomTarget?.k ?? this.transform.k;
		// Must stay inside the zoomBehavior's scaleExtent [0.02, 40].
		const k = Math.min(Math.max(current * Math.exp(delta), 0.02), 40);
		this.zoomTarget = { k, x, y };
		// Fresh easing clock so the glide starts gentle, never half-done.
		this.lastTickAt = performance.now();
		this.markDirty();
	};

	private onPointerMove = (e: PointerEvent) => {
		const pos = this.eventPos(e);
		if (this.dragId) {
			const n = this.simById.get(this.dragId);
			if (n) {
				const moved =
					this.dragOrigin !== null &&
					Math.hypot(pos.x - this.dragOrigin.x, pos.y - this.dragOrigin.y) > CLICK_SLOP;
				if (moved) {
					// First real movement: reheat and glue the node to the cursor.
					if (this.commitTimer) {
						clearTimeout(this.commitTimer);
						this.commitTimer = null;
					}
					this.sim?.alphaTarget(DRAG_ALPHA_TARGET);
					this.simActive = true;
					this.markDirty();
				}
				const { x: tx, y: ty, k } = this.transform;
				n.fx = (pos.x - tx) / k;
				n.fy = (pos.y - ty) / k;
			}
			return;
		}
		const node = this.pickAt(pos.x, pos.y);
		if ((node?.id ?? null) !== this.hoverId) this.setHover(node?.id ?? null);
		const area = this.map && !node && !this.downPos ? this.mapLinkAreaAt(pos.x, pos.y) : null;
		if (area !== this.hoverArea) {
			this.hoverArea = area;
			this.markDirty();
		}
		this.canvas.style.cursor = node || (this.map && this.mapAreaAt(pos.x, pos.y)) ? "pointer" : "";
	};

	private onPointerDown = (e: PointerEvent) => {
		// Primary button only (owner, polish round): a right-press must not
		// pin the node — right-click belongs to the context menu alone, and
		// the right-pointerup must never read as a click (the detail card
		// used to open under the menu).
		if (e.button !== 0) return;
		const pos = this.eventPos(e);
		const node = this.pickAt(pos.x, pos.y);
		if (node && this.sim) { // no sim on the map: a press there pans or selects
			// Node press: pin the node (at ITS OWN position — the cursor
			// may be inside the pick pad, off-center). preventDefault kills
			// the compatibility mousedown, so d3-zoom never starts a pan.
			// Physics only reheats once the pointer exceeds CLICK_SLOP —
			// a plain click stays perfectly still.
			e.preventDefault();
			try {
				this.canvas.setPointerCapture(e.pointerId);
			} catch {
				/* capture is best-effort */
			}
			this.dragId = node.id;
			this.dragOrigin = pos;
			const n = this.simById.get(node.id);
			if (n) {
				n.fx = n.x;
				n.fy = n.y;
			}
			this.canvas.style.cursor = "grabbing";
			this.markDirty();
			return;
		}
		this.downPos = pos;
		this.zoomTarget = null; // a pan takes over — cancel any zoom glide
	};

	private onPointerUp = (e: PointerEvent) => {
		if (e.button !== 0) return; // right-click is context-menu territory
		// Node press ending: click (no slop) → select; drag → release-and-relax.
		if (this.dragId) {
			const id = this.dragId;
			this.dragId = null;
			this.dragOrigin = null;
			try {
				this.canvas.releasePointerCapture(e.pointerId);
			} catch {
				/* already released */
			}
			this.canvas.style.cursor = "";
			const n = this.simById.get(id);
			if (n) {
				n.fx = null;
				n.fy = null;
			}
			if (this.simActive) {
				// Real drag: the sim anneals to the new rest state; advanceSim
				// detects the settle and schedules the commit.
				this.sim?.alphaTarget(0);
				this.markDirty();
			} else {
				// Never heated: a plain click on the node.
				this.callbacks.onSelect(id, this.eventPos(e));
			}
			return;
		}
		if (!this.downPos) return;
		const pos = this.eventPos(e);
		const moved = Math.hypot(pos.x - this.downPos.x, pos.y - this.downPos.y);
		this.downPos = null;
		if (moved > CLICK_SLOP) return; // that was a drag (pan), not a click
		const node = this.pickAt(pos.x, pos.y);
		if (node) {
			this.callbacks.onSelect(node.id, pos);
			return;
		}
		this.callbacks.onStageClick();
		const area = this.mapAreaAt(pos.x, pos.y);
		if (area) this.frame({ minX: area.x, maxX: area.x + area.w, minY: area.y, maxY: area.y + area.h });
	};

	/** Right-click: pick the node under the pointer, hand the position to
	 *  the caller (empty stage = null — the caller closes any open menu). */
	private onContextMenu = (e: MouseEvent) => {
		e.preventDefault();
		const pos = this.eventPos(e);
		const node = this.pickAt(pos.x, pos.y);
		this.callbacks.onContext(node?.id ?? null, pos);
	};

	private onPointerLeave = () => {
		if (this.dragId) return; // pointer capture keeps the drag alive
		this.downPos = null;
		if (this.hoverArea) {
			this.hoverArea = null;
			this.markDirty();
		}
		this.setHover(null);
	};

	// ── Internals ──

	private eventPos(e: { clientX: number; clientY: number }): Pt {
		const rect = this.canvas.getBoundingClientRect();
		return { x: e.clientX - rect.left, y: e.clientY - rect.top };
	}

	/** The deepest map area under a screen point that fills less than most of
	 *  the view, so a click always moves one step closer. */
	private mapAreaAt(px: number, py: number): MapBlock | null {
		if (!this.map) return null;
		const { x: tx, y: ty, k } = this.transform;
		const x = (px - tx) / k;
		const y = (py - ty) / k;
		const under = this.mapAreasUnder(x, y);
		// Domain first; the first one that is not already framed.
		under.sort((a, b) => a.level - b.level);
		return under.find((b) => b.w * k < this.viewW * 0.6 && b.h * k < this.viewH * 0.45) ?? null;
	}

	/** Every area at a world point. Branching areas interleave in the radial layout, so
	 *  there it is the node under the pointer, or the topic and what holds it. */
	private mapAreasUnder(x: number, y: number): MapBlock[] {
		const map = this.map!;
		const at = (b: MapBlock) => x >= b.x && x <= b.x + b.w && y >= b.y && y <= b.y + b.h;
		if (!map.radial) return map.blocks.filter(at);
		const reach = 12 / this.transform.k;
		const deepest = mapLevelWeights(this.kFit, this.transform.k)[2] > 0.5 ? 2 : 3;
		const near = (b: MapBlock) => Math.hypot(areaNode(b).x - x, areaNode(b).y - y);
		const node = map.blocks.filter((b) => b.level <= deepest && near(b) < reach).sort((a, b) => near(a) - near(b))[0];
		if (node) return [node];
		const topic = map.blocks.find((b) => (b.level === 3 || b.lines.length > 0 && b.level < 3) && at(b));
		return topic ? map.blocks.filter((b) => b.level <= topic.level && b.members.includes(topic.members[0]!)) : [];
	}

	/** The level whose nodes and links lead: disciplines from afar, then topics. */
	private mapLinkLevel(): 2 | 3 {
		return mapLevelWeights(this.kFit, this.transform.k)[2] > 0.5 ? 2 : 3;
	}

	private mapLinkAreaAt(px: number, py: number): string | null {
		const { x: tx, y: ty, k } = this.transform;
		if (!this.map || mapLevelWeights(this.kFit, k).detail > 0.5) return null;
		const x = (px - tx) / k;
		const y = (py - ty) / k;
		const level = this.mapLinkLevel();
		return this.mapAreasUnder(x, y).find((b) => b.level === level)?.id ?? null;
	}

	private pickAt(px: number, py: number): CanvasNode | null {
		if (!this.data || !this.settings) return null;
		// Screen positions, filtered to visible nodes.
		const { x: tx, y: ty, k } = this.transform;
		if (this.map) {
			if (mapTextAlpha(ROW_FONT * k) * mapLevelWeights(this.kFit, k).detail < 0.3) return null;
			const x = (px - tx) / k;
			const y = (py - ty) / k;
			for (const row of this.map.rows.values()) {
				if (y < row.y - 2 || y > row.y + row.h + 2 || x < row.x - NODE_OFFSET - 5 || x > row.x + row.w + 4) continue;
				if (!this.visible || this.visible.has(row.id)) return this.nodeById.get(row.id) ?? null;
			}
			return null;
		}
		// Discs scale with the camera now: their screen radius is
		// nodeSize × k/kFit; the ring pad stays a constant screen pad.
		// nodeSize is world units now (2026-09-15): the on-screen hit radius
		// is the disc's world radius × the camera zoom, plus the constant
		// screen pad — the whole ring stays hit-testable.
		const maxDist = this.settings.nodeSize * k + PICKING_PAD;
		const projected: { id: string; x: number; y: number }[] = [];
		for (const n of this.data.nodes) {
			if (this.visible && !this.visible.has(n.id)) continue;
			if (isImpNodeId(n.id)) continue; // pure geometry — never picked
			projected.push({ id: n.id, x: n.x * k + tx, y: n.y * k + ty });
		}
		const hit = pickNearest(projected, px, py, maxDist);
		if (!hit) return null;
		return this.nodeById.get(hit.id) ?? null;
	}

	private setHover(nodeId: string | null): void {
		if (nodeId === this.hoverId && this.hoverTarget === (nodeId ? 1 : 0)) return;
		this.hoverId = nodeId;
		// Hover-out deliberately KEEPS hoverNode: the outline must fade out
		// from the last hovered node, not vanish with the id.
		if (nodeId) this.hoverNode = this.nodeById.get(nodeId) ?? null;
		// Rebase the animation from the CURRENT fade: rapid hover toggles
		// glide instead of snapping (ported from the sigma-era behavior).
		this.hoverFrom = this.hoverFade;
		this.hoverTarget = nodeId ? 1 : 0;
		this.hoverStart = performance.now();
		this.animating = true;
		this.markDirty();
	}

	private markDirty(): void {
		this.dirty = true;
		if (this.frameId === null && !this.inTick) {
			this.frameId = requestAnimationFrame(() => {
				this.frameId = null;
				this.tick();
			});
		}
	}

	private tick(): void {
		this.inTick = true;
		try {
			const now = performance.now();
			// Clamp the dt: a long idle gap must not teleport the ease forward.
			const dt = Math.min(Math.max(now - this.lastTickAt, 8), 100);
			this.lastTickAt = now;
			const hoverAnim = this.advanceHover();
			const zoomAnim = this.advanceZoom(dt);
			const simAnim = this.advanceSim();
			this.draw();
			// Keep frames coming ONLY while an animation is in motion (hover
			// fade, zoom glide, or live physics); an idle graph schedules no
			// rAF at all.
			this.animating = hoverAnim || zoomAnim || simAnim;
		} finally {
			this.inTick = false;
		}
		if (this.animating) {
			this.frameId = requestAnimationFrame(() => {
				this.frameId = null;
				this.tick();
			});
		}
	}

	/** One live-sim step; returns true while physics is still in motion.
	 *  Runs only while simActive (drag reheat or post-release anneal). */
	private advanceSim(): boolean {
		if (!this.sim || !this.simActive) return false;
		this.sim.tick();
		// Movement check: did any node actually move (a click-pin that
		// never reheated leaves everything exactly at rest)?
		for (const n of this.sim.nodes()) {
			if (n.vx || n.vy) {
				this.simMoved = true;
				break;
			}
		}
		this.geoVersion++; // positions changed → geometry rebuild in draw()
		// Settled (drag released long ago, alpha annealed away)?
		if (!this.dragId && this.sim.alpha() < SIM_SETTLE_ALPHA) {
			this.simActive = false;
			this.scheduleCommit();
			return false;
		}
		return true;
	}

	/** Debounced rest-state commit. A new drag or setData cancels it. */
	private scheduleCommit(): void {
		if (this.commitTimer) clearTimeout(this.commitTimer);
		this.commitTimer = setTimeout(() => {
			this.commitTimer = null;
			if (!this.data || !this.simMoved) return;
			this.simMoved = false;
			const positions: Record<string, Position> = {};
			for (const n of this.data.nodes) positions[n.id] = { x: n.x, y: n.y };
			this.callbacks.onCommit(positions);
		}, COMMIT_DEBOUNCE_MS);
	}

	/** Hover fade step; returns true while still moving. */
	private advanceHover(): boolean {
		if (this.hoverFade === this.hoverTarget) return false;
		const t = Math.min((performance.now() - this.hoverStart) / HOVER_FADE_MS, 1);
		this.hoverFade = this.hoverFrom + (this.hoverTarget - this.hoverFrom) * t;
		// Outgoing fade finished — release the outline node.
		if (this.hoverTarget === 0 && this.hoverFade === 0) this.hoverNode = null;
		return t < 1;
	}

	/** Zoom glide step: ease k toward the wheel target, keeping the world
	 *  point under the cursor pinned. Frame-rate independent (exponential
	 *  approach, time constant ZOOM_EASE_MS). Returns true while gliding. */
	private advanceZoom(dt: number): boolean {
		const target = this.zoomTarget;
		if (!target) return false;
		const t = this.transform;
		const blend = 1 - Math.exp(-dt / ZOOM_EASE_MS);
		let k = t.k + (target.k - t.k) * blend;
		let done = false;
		if (Math.abs(target.k - k) / target.k < 0.002) {
			k = target.k;
			done = true;
		}
		const scale = k / t.k;
		const x = target.x - (target.x - t.x) * scale;
		const y = target.y - (target.y - t.y) * scale;
		if (done) this.zoomTarget = null;
		// Applied through d3-zoom so constraints + the zoom event (markDirty,
		// onCameraMove) fire exactly as with any other camera change.
		select(this.canvas).call(
			this.zoomBehavior.transform,
			zoomIdentity.translate(x, y).scale(k),
		);
		return !done;
	}

	/** Resize the backing store to the CSS box × devicePixelRatio; all
	 *  drawing then happens in CSS pixels through the DPR transform. */
	private syncSize(): void {
		const w = this.canvas.clientWidth;
		const h = this.canvas.clientHeight;
		const dpr = window.devicePixelRatio || 1;
		const bw = Math.max(1, Math.round(w * dpr));
		const bh = Math.max(1, Math.round(h * dpr));
		if (this.canvas.width !== bw || this.canvas.height !== bh) {
			this.canvas.width = bw;
			this.canvas.height = bh;
		}
		this.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
		this.viewW = w;
		this.viewH = h;
	}

	/** Derive ALL world geometry from data + visibility + settings.
	 *  Runs only when geoVersion moves — never per frame, never per camera
	 *  change. Zoom/pan pay zero geometry math, only rasterization. Sizes
	 *  are WORLD UNITS straight from the settings (the 2026-09-15 pivot —
	 *  no ÷kFit: the world scale is canonical, viewport-independent). */
	private buildGeometry(): void {
		this.builtVersion = this.geoVersion;
		const data = this.data;
		const settings = this.settings;
		if (!data || !settings) return;

		const nodeR = settings.nodeSize;
		this.worldLabelFont = `${LABEL_WEIGHT} ${settings.labelSize}px ${data.fontFamily}`;
		this.world = {
			nodeR,
			hoverRadius: nodeR * HOVER_SCALE,
			labelSize: settings.labelSize,
			labelGap: LABEL_GAP,
		};
		const visible = this.visible;
		const isVisible = (id: string) => !visible || visible.has(id);

		// Node discs: one Path2D, one fill() per frame. Implication nodes
		// are pure geometry — never a disc, never a label, never picked.
		const paths = new Map<string, { nodes: Path2D; shafts: Path2D; heads: Path2D }>();
		const bucket = (color: string) => {
			let found = paths.get(color);
			if (!found) paths.set(color, (found = { nodes: new Path2D(), shafts: new Path2D(), heads: new Path2D() }));
			return found;
		};
		const colorOf = new Map<string, string>();
		for (const group of this.activeGroups()) for (const id of group.members) colorOf.set(id, group.color);
		// Implication points belong to no group: they take the color their
		// premises and conclusion agree on.
		const impColors = new Map<string, string | null>();
		for (const e of data.edges) {
			for (const [imp, other] of [[e.from, e.to], [e.to, e.from]] as const) {
				if (!isImpNodeId(imp) || isImpNodeId(other)) continue;
				const color = colorOf.get(other) ?? null;
				impColors.set(imp, impColors.has(imp) && impColors.get(imp) !== color ? null : color);
			}
		}
		const groupOf = (id: string) => colorOf.get(id) ?? impColors.get(id) ?? null;
		for (const n of data.nodes) {
			if (!isVisible(n.id) || isImpNodeId(n.id)) continue;
			const { nodes } = bucket(colorOf.get(n.id) ?? data.colors.node);
			nodes.moveTo(n.x + nodeR, n.y);
			nodes.arc(n.x, n.y, nodeR, 0, Math.PI * 2);
		}

		// Edge shafts + arrowheads (rendering arc, owner 2026-09-30): all
		// arrows are PLAIN single shafts — the old double-shaft glyph is
		// gone entirely. An argument's geometry: lines INTO an implication
		// node are HEADLESS and run all the way to the imp node's CENTER
		// (co-premise lines converge to a point); the line OUT of it starts
		// at the center and its arrowhead lands on the conclusion's disc
		// edge. Single-premise arguments arrive here as ordinary
		// proposition→proposition edges and draw exactly like any arrow.
		const arrowLen = settings.arrowLength;
		for (const e of data.edges) {
			if (!isVisible(e.from) || !isVisible(e.to)) continue;
			const a = this.nodeById.get(e.from);
			const b = this.nodeById.get(e.to);
			if (!a || !b) continue;
			const intoImp = isImpNodeId(e.to);
			const outOfImp = isImpNodeId(e.from);
			const g = arrowGeometry(a, b, outOfImp ? 0 : nodeR, intoImp ? 0 : nodeR, arrowLen);
			if (!g) continue;
			const from = groupOf(e.from);
			const { shafts, heads } = bucket(from && from === groupOf(e.to) ? from : data.colors.edge);
			shafts.moveTo(g.shaftFrom.x, g.shaftFrom.y);
			if (intoImp) {
				// toRadius 0 put the tip AT the imp node's center: the
				// headless shaft terminates there (no head triangle).
				shafts.lineTo(g.tip.x, g.tip.y);
			} else {
				shafts.lineTo(g.shaftTo.x, g.shaftTo.y);
				heads.moveTo(g.tip.x, g.tip.y);
				heads.lineTo(g.left.x, g.left.y);
				heads.lineTo(g.right.x, g.right.y);
				heads.closePath();
			}
		}
		this.paths = paths;

		// Cluster regions are NOT built here: they rasterize into their own
		// low-res bitmap (see buildRegions), on their own rebuild schedule
		// (live-sim frames skip 2 of 3 rebuilds and blit the last bitmap).

		// Label wrapping: measureText once per node per geometry build,
		// never per frame. Wrap width keeps the bigger-label/bigger-wrap
		// behavior from the sigma era.
		this.labelLines = new Map();
		const ctx = this.ctx;
		const prevFont = ctx.font;
		ctx.font = this.worldLabelFont;
		const maxW = LABEL_MAX_WIDTH * (settings.labelSize / LABEL_SIZE);
		for (const n of data.nodes) {
			if (isVisible(n.id) && !isImpNodeId(n.id)) this.labelLines.set(n.id, wrapLabel(ctx, n.label, maxW));
		}
		ctx.font = prevFont;
	}

	/** (Re)create the live sim from data.nodes at their current
	 *  positions + the current physics tuning. Called by setData and
	 *  setPhysicsTuning. */
	private buildSim(): void {
		const data = this.data;
		if (!data || data.nodes.length === 0 || this.map) {
			this.sim = null;
			this.simById = new Map();
			return;
		}
		const t = this.physicsTuning;
		const pullClusters = this.isSemanticActive() && data.semanticClusters
			? semanticLayoutCommunities(data.semanticClusters, data.clusters)
			: data.clusters;
		this.sim = createGraphSimulation(data.nodes, data.edges, {
			logicalEdges: data.logicalEdges,
			impLinks: data.impLinks,
			gravity: { x: this.simCenter.x, y: this.simCenter.y, strength: t.gravity },
			alphaDecay: LIVE_ALPHA_DECAY,
			velocityDecay: t.velocityDecay,
			chargeStrength: t.chargeStrength,
			linkStrength: t.linkStrength,
			linkDistance: t.linkDistance,
			clusterPull:
				pullClusters.length > 0 ? { clusters: pullClusters, strength: t.clusterPull } : undefined,
			depthAnchor:
				t.depthMode === "off"
					? undefined
					: {
							mode: t.depthMode,
							strength: t.depthStrength,
							spacing: t.depthSpacing,
							baseRadius: t.depthBaseRadius,
							center: this.simCenter,
						},
		});
		this.simById = new Map(data.nodes.map((n) => [n.id, n as LayoutNode]));
		// Hygiene (2026-09-23 fix wave): a fresh sim starts at alpha 1 and
		// never decays while stopped — so the first post-rebuild drag would
		// re-anneal the whole graph at full strength (alphaTarget(0.3)
		// glides DOWN from 1 instead of gently up from rest). Initialize at
		// the settle floor so first-drag behavior matches steady-state
		// drags. setPhysicsTuning still rehearses its explicit alpha(1)
		// when a full re-anneal IS the point.
		this.sim.alpha(SIM_SETTLE_ALPHA);
	}

	/** Trace each cluster's territory (see REGION_EVERY).
	 *  Runs on data/visibility/settings changes at rest, and every
	 *  REGION_EVERY-th frame while the live sim moves nodes (the in-between
	 *  frames redraw the previous shapes — one sim step of staleness at
	 *  120fps is invisible). Positions come straight from data.nodes. */
	private buildRegions(): void {
		const data = this.data;
		const semantic = this.isSemanticActive();
		const activeClusters = this.activeGroups();
		if (!data || activeClusters.length === 0) {
			this.regionShapes = [];
			this.regionMeta = [];
			this.semanticRegionMeta = { 1: [], 2: [], 3: [], 4: [] };
			return;
		}
		const visible = this.visible;
		const isVisible = (id: string): boolean => !visible || visible.has(id);

		const tuning = this.regionTuning;
		// Dilation is WORLD units (the 2026-09-15 pivot) — the region stroke
		// half-width comes straight from the setting, no kFit.

		// World rect over VISIBLE cluster members (regions cover members
		// and their intra-cluster edges — nothing else).
		let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
		for (const c of activeClusters) {
			for (const id of c.members) {
				if (!isVisible(id)) continue;
				const n = this.nodeById.get(id);
				if (!n) continue;
				if (n.x < minX) minX = n.x;
				if (n.x > maxX) maxX = n.x;
				if (n.y < minY) minY = n.y;
				if (n.y > maxY) maxY = n.y;
			}
		}
		if (minX > maxX) {
			this.regionShapes = [];
			this.regionMeta = [];
			this.semanticRegionMeta = { 1: [], 2: [], 3: [], 4: [] };
			return;
		}

		// Which cluster is a node in (for intra-cluster edges)?
		const clusterOf = new Map<string, number>();
		activeClusters.forEach((c, i) => {
			for (const id of c.members) clusterOf.set(id, i);
		});

		const connected = new Set(data.edges.flatMap((e) => [e.from, e.to]));
		const computeMeta = (
			clusters: ReadonlyArray<{ id: string; label: string | null; members: string[] }>,
			fontWeight: string,
			fontPx: number | null,
		) => {
			const meta: { id: string; label: string | null; lines: string[] | null; cx: number; top: number; color: string }[] = [];
			const colors = groupColors(clusters.map((c) => c.id), data.colors.groups);
			for (const cluster of clusters) {
				let members = 0;
				let sumX = 0;
				let top = Infinity; // of the connected part: strays do not lift the name
				let topAny = Infinity;
				for (const id of cluster.members) {
					if (!isVisible(id)) continue;
					const n = this.nodeById.get(id);
					if (!n) continue;
					members++;
					sumX += n.x;
					topAny = Math.min(topAny, n.y);
					if (connected.has(id)) top = Math.min(top, n.y);
				}
				if (members > 0) {
					meta.push({
						id: cluster.id,
						label: cluster.label || null,
						cx: sumX / members,
						top: Number.isFinite(top) ? top : topAny,
						color: colors.get(cluster.id)!,
						lines: null,
					});
				}
			}
			if (fontPx !== null) {
				const ctx = this.ctx;
				const prevFont = ctx.font;
				ctx.font = `${fontWeight} ${fontPx}px ${data.fontFamily}`;
				for (const rm of meta) {
					rm.lines = rm.label
						? wrapRegionLabel(rm.label, REGION_LABEL_MAX_WIDTH, REGION_LABEL_MAX_LINES, (s) => ctx.measureText(s).width)
						: null;
				}
				ctx.font = prevFont;
			}
			return meta;
		};

		// Label anchors ALWAYS compute (cheap — a centroid pass, no canvas):
		// cluster labels follow their own `clusterLabels` setting and must
		// survive the region paint being turned off.
		const settings = this.settings;
		if (semantic && data.semanticClusters) {
			this.regionMeta = [];
			for (const lvl of [1, 2, 3, 4] as const) {
				const list = semanticClustersAtLevel(data.semanticClusters, lvl);
				const px = settings ? settings.clusterLabelSize * SEMANTIC_FONT_SCALE[lvl] : null;
				this.semanticRegionMeta[lvl] = computeMeta(list, SEMANTIC_FONT_WEIGHT[lvl], px);
			}
		} else {
			this.semanticRegionMeta = { 1: [], 2: [], 3: [], 4: [] };
			this.regionMeta = computeMeta(data.clusters, LABEL_WEIGHT, settings ? settings.clusterLabelSize : null);
		}

		// THE off switch (user 2026-09-15): compute is skipped, not just
		// paint hidden. Everything below this return is the region path.
		if (!tuning.enabled) {
			this.regionShapes = [];
			return;
		}

		// Bitmap sizing: longest world span maps to `bitmap` px. The rect
		// is padded by the stroke half-width (dilation) plus the blur
		// reach so nothing clips at the bitmap edge.
		//
		// The blur reach is WORLD units (the 2026-09-15 pivot's last step):
		// tuning.blur IS the world reach, canonical like dilation — it no
		// longer scales with the graph's span (the old blurW = blur ×
		// span/bitmap read 6× softer on a 338-node graph than on a
		// 13-node one). This also makes the 2026-09-14 search-collapse fix
		// structural: a world-unit blur cannot be coupled to any cell, so
		// the old `cellRef` anchor is gone.
		const dilationW = tuning.dilation;
		const blurW = tuning.blur;
		const padWorld = dilationW + blurW * 2;
		// Cell floor: a single visible node (span 0) zeroed the cell and
		// blew the bitmap dims to Infinity (getImageData TypeError). The
		// floor is the padded rect's own reach, so dims stay finite (long
		// side ≤ bitmap · (1 + span/2·pad)) however tight the search.
		const spanNow = Math.max(maxX - minX, maxY - minY);
		// Half resolution while nodes move: a quarter of the work per rebuild.
		const cell = Math.max(spanNow, padWorld * 2) / (this.simActive ? tuning.bitmap / 2 : tuning.bitmap);
		minX -= padWorld;
		minY -= padWorld;
		maxX += padWorld;
		maxY += padWorld;
		const spanX = maxX - minX;
		const spanY = maxY - minY;
		const bw = Math.max(1, Math.ceil(spanX / cell));
		const bh = Math.max(1, Math.ceil(spanY / cell));
		let rc = this.regionCanvas;
		if (!rc) {
			rc = document.createElement("canvas");
			this.regionCanvas = rc;
		}
		if (rc.width !== bw || rc.height !== bh) {
			rc.width = bw;
			rc.height = bh; // also clears
		}
		// willReadFrequently: the blur step getImageData/putImageData every
		// rebuild — Chrome keeps this canvas on the CPU instead of GPU-
		// shuttling it.
		const rctx = rc.getContext("2d", { willReadFrequently: true });
		if (!rctx) return;
		rctx.clearRect(0, 0, bw, bh);
		rctx.lineCap = "round";
		rctx.lineWidth = (dilationW * 2) / cell;

		// Every group blurs in a channel of its own, four to a buffer, so
		// neighbors never mix colors and each pixel can be given one owner.
		const blurPx = tuning.blur > 0 ? Math.max(1, Math.round(blurW / cell)) : 0;
		const size = bw * bh;
		const best = new Float32Array(size);
		const second = new Float32Array(size);
		const owner = new Uint16Array(size);
		let a = new Float32Array(size * 4);
		let b = new Float32Array(size * 4);
		const tmp = new Float32Array(size * 4); // scratch inside each round only

		// The region IS the dilated skeleton: intra-cluster edges as
		// round-cap strokes (Minkowski dilation). NO blanket per-node discs
		// — they double-counted where nodes sit on edges (user-identified
		// hot spots, when clusters were edge-based).
		activeClusters.forEach((cluster, ci) => {
			rctx.clearRect(0, 0, bw, bh);
			// Full-opacity strokes: alpha is applied ONCE at the very end
			// (dilate at 1 → blur → scale by edgeAlpha). Baking per-stroke
			// alpha in here made source-over stacking ACCUMULATE it — an
			// orphan disc overlapping anything read as a darker double-
			// counted spot (user report 2026-09-14). At alpha 1 the alpha
			// channel is a pure coverage indicator: overlaps of any count
			// contribute exactly 1.0.
			rctx.strokeStyle = cluster.color;
			rctx.beginPath();
			// Endpoints actually covered by a stroke's round caps.
			const touched = new Set<string>();
			for (const e of data.edges) {
				if (clusterOf.get(e.from) !== ci) continue;
				if (clusterOf.get(e.to) !== ci) continue;
				// Search filter: stroke only fully-visible edges. Invisible-node
				// segments still stroked into the (visible-only) bitmap cut
				// diagonal hue streaks across other clusters' regions (user-
				// reported 2026-09-14) — rect, discs, and anchors already filter.
				if (!isVisible(e.from) || !isVisible(e.to)) continue;
				const a = this.nodeById.get(e.from);
				const b = this.nodeById.get(e.to);
				if (!a || !b) continue;
				rctx.moveTo((a.x - minX) / cell, (a.y - minY) / cell);
				rctx.lineTo((b.x - minX) / cell, (b.y - minY) / cell);
				touched.add(e.from);
				touched.add(e.to);
			}
			rctx.stroke();

			// Member discs for the SEMANTIC era (DECIDED 2026-09-13): clusters
			// are now topics by meaning, and many members (orphans, isolated
			// micro-topics) share NO intra-cluster edge with anyone — edge
			// strokes alone left them completely uncolored. A disc (same
			// radius as a round cap = dilation) covers exactly the members no
			// stroke reached: every member is painted by its edges' caps OR
			// one disc, never both — the no-double-counting rule survives.
			rctx.fillStyle = cluster.color;
			const discR = dilationW / cell;
			for (const id of cluster.members) {
				if (touched.has(id) || !isVisible(id)) continue;
				const n = this.nodeById.get(id);
				if (!n) continue;
				rctx.beginPath();
				rctx.arc((n.x - minX) / cell, (n.y - minY) / cell, discR, 0, Math.PI * 2);
				rctx.fill();
			}

			const channel = ci % 4;
			const mask = rctx.getImageData(0, 0, bw, bh).data;
			for (let p = 0; p < size; p++) a[p * 4 + channel] = mask[p * 4 + 3]! / 255;
			if (channel < 3 && ci < activeClusters.length - 1) return;
			// 3 box-blur rounds ≈ Gaussian. The radius is the world reach ÷
			// cell with a 1px floor; 0 (blur off) copies.
			for (let round = 0; round < 3; round++) {
				boxBlurRound(a, tmp, b, bw, bh, blurPx);
				[a, b] = [b, a];
			}
			// The blur thins narrow shapes below the cut: it would leave a line's
			// end nodes, and whole one-node groups, outside their territory.
			// A soft mound at each member puts them back.
			const reach = Math.ceil((MOUND_SPREAD * dilationW * 3) / cell);
			const falloff = 2 * ((MOUND_SPREAD * dilationW) / cell) ** 2;
			for (let c = 0; c <= channel; c++) {
				for (const id of activeClusters[ci - channel + c]!.members) {
					if (isImpNodeId(id) || !isVisible(id)) continue;
					const n = this.nodeById.get(id);
					if (!n) continue;
					const nx = (n.x - minX) / cell;
					const ny = (n.y - minY) / cell;
					const x0 = Math.max(0, Math.floor(nx) - reach);
					const x1 = Math.min(bw - 1, Math.ceil(nx) + reach);
					const y1 = Math.min(bh - 1, Math.ceil(ny) + reach);
					for (let y = Math.max(0, Math.floor(ny) - reach); y <= y1; y++) {
						for (let x = x0; x <= x1; x++) {
							const i = (y * bw + x) * 4 + c;
							const mound = MOUND_HEIGHT * Math.exp(-((x - nx) ** 2 + (y - ny) ** 2) / falloff);
							a[i] = 1 - (1 - a[i]!) * (1 - mound);
						}
					}
				}
			}
			for (let p = 0; p < size; p++) {
				for (let c = 0; c <= channel; c++) {
					const v = a[p * 4 + c]!;
					if (v > best[p]!) {
						second[p] = best[p]!;
						best[p] = v;
						owner[p] = ci - channel + c;
					} else if (v > second[p]!) second[p] = v;
				}
			}
			a.fill(0);
		});

		// One owner per pixel; each group's outline is where its lead runs out.
		// Each outline is traced only inside its own bounds.
		const depth = new Float32Array(size);
		const bounds = activeClusters.map(() => ({ x0: bw, y0: bh, x1: -1, y1: -1 }));
		for (let p = 0; p < size; p++) {
			depth[p] = Math.min(best[p]! - REGION_CUT, best[p]! - second[p]! - REGION_GAP);
			if (depth[p]! <= 0) continue;
			const box = bounds[owner[p]!]!;
			const x = p % bw;
			const y = (p - x) / bw;
			box.x0 = Math.min(box.x0, x);
			box.x1 = Math.max(box.x1, x);
			box.y0 = Math.min(box.y0, y);
			box.y1 = Math.max(box.y1, y);
		}
		this.regionShapes = activeClusters.flatMap(({ color }, ci) => {
			const { x0, y0, x1, y1 } = bounds[ci]!;
			if (x1 < x0) return [];
			// One cell of margin, so the outline closes outside the group.
			const w = x1 - x0 + 3;
			const h = y1 - y0 + 3;
			const field = new Array<number>(w * h).fill(-REGION_GAP);
			for (let y = Math.max(0, y0 - 1); y <= Math.min(bh - 1, y1 + 1); y++) {
				for (let x = Math.max(0, x0 - 1); x <= Math.min(bw - 1, x1 + 1); x++) {
					const p = y * bw + x;
					if (owner[p] === ci) field[(y - y0 + 1) * w + x - x0 + 1] = depth[p]!;
				}
			}
			const path = new Path2D();
			for (const ring of contours().size([w, h]).contour(field, 0).coordinates.flat()) {
				traceSmoothRing(path, ring.slice(1).map(([x, y]) => ({ x: minX + (x! + x0 - 1) * cell, y: minY + (y! + y0 - 1) * cell })));
			}
			return [{ color, path }];
		});
	}

	/** The map: a quiet ground per domain, then the nodes and links of the level
	 *  that suits the zoom. Only one level leads at a time, so the nodes on
	 *  screen stay few and apart. */
	private drawMap(map: MapLayout, data: CanvasData, settings: GraphRenderSettings, dpr: number): void {
		const ctx = this.ctx;
		const { x: tx, y: ty, k } = this.transform;
		const level = mapLevelAt(this.kFit, k);
		if (level !== this.lastReportedZoomLevel) {
			this.lastReportedZoomLevel = level;
			this.callbacks.onZoomLevelChange?.(level);
		}
		const view: MapRect = { x: -tx / k, y: -ty / k, w: this.viewW / k, h: this.viewH / k };
		const inView = (r: MapRect) => r.x < view.x + view.w && r.x + r.w > view.x && r.y < view.y + view.h && r.y + r.h > view.y;
		// A link with both nodes out of view would only be a line to nowhere.
		const spans = (a: Pt, b: Pt) => [a, b].some((p) => inView({ x: p.x, y: p.y, w: 0, h: 0 }));
		const visible = this.visible;
		const shown = (id: string) => !visible || visible.has(id);
		const present = (b: MapBlock) => (!visible || b.members.some((id) => visible.has(id)) ? 1 : 0.15);
		const colorOf = (domain: string) => this.mapColors.get(domain) ?? data.colors.node;
		const blocks = map.blocks.filter(inView);
		const weights = mapLevelWeights(this.kFit, k);
		const width = Math.max(settings.edgeWidth, 0);
		const textColor = data.colors.hoverText;
		/** A solid mark with soft corners. */
		const mark = (p: Pt, size: number) => {
			ctx.beginPath();
			ctx.roundRect(p.x - size / 2, p.y - size / 2, size, size, size * 0.3);
			ctx.fill();
		};
		/** One soft curve; the far end can carry an arrowhead. */
		const curve = (p: Pt, q: Pt, head = 0) => {
			const c = { x: (p.x + q.x) / 2 - (q.y - p.y) * 0.1, y: (p.y + q.y) / 2 + (q.x - p.x) * 0.1 };
			ctx.beginPath();
			ctx.moveTo(p.x, p.y);
			ctx.quadraticCurveTo(c.x, c.y, q.x, q.y);
			if (head > 0) {
				const angle = Math.atan2(q.y - c.y, q.x - c.x);
				for (const turn of [-0.45, 0.45]) {
					ctx.moveTo(q.x, q.y);
					ctx.lineTo(q.x - head * Math.cos(angle + turn), q.y - head * Math.sin(angle + turn));
				}
			}
			ctx.stroke();
		};

		ctx.setTransform(dpr * k, 0, 0, dpr * k, dpr * tx, dpr * ty);
		ctx.save();
		ctx.lineCap = "round";
		ctx.lineJoin = "round";
		ctx.textAlign = "left";
		ctx.textBaseline = "top";

		// 1. Grounds: one per domain, and one per discipline once inside it.
		const radial = map.radial;
		if (radial) this.drawRadial(map, radial, data, present, width);
		for (const b of blocks) {
			if (b.level > 2 || radial) continue;
			// Neutral, so color stays on the nodes and names.
			ctx.globalAlpha = (b.level === 1 ? 0.035 : 0.03 * (1 - weights[2])) * present(b);
			ctx.fillStyle = data.colors.node;
			ctx.beginPath();
			ctx.roundRect(b.x, b.y, b.w, b.h, Math.min((b.level === 1 ? 12 : 8) / k, 30));
			ctx.fill();
		}

		// 2. Headings of the areas whose own node has given way to what is inside.
		const taken: MapRect[] = [];
		const free = (r: MapRect) => taken.every((t) => r.x >= t.x + t.w || r.x + r.w <= t.x || r.y >= t.y + t.h || r.y + r.h <= t.y);
		const headings = blocks.map((b) => ({
			b,
			alpha: mapTextAlpha(b.font * k) * present(b) * (b.level === 1 ? 1 : b.level === 2 ? 1 - weights[2] : weights.detail),
		})).filter(({ b, alpha }) => b.lines.length > 0 && alpha > 0.02).map((h) => {
			const size = Math.min(h.b.font, MAP_HEADING_CAP[h.b.level] / k);
			return { ...h, size, top: h.b.textY + h.b.lines.length * (h.b.font - size) * HEADING_LINE };
		});
		for (const { b, size, top } of headings) if (b.level < 3) taken.push({ x: b.textX, y: top, w: Math.max(...b.lines.map((l) => l.length)) * size * 0.6, h: b.lines.length * size * HEADING_LINE });

		if (radial) taken.push({ x: radial.center.x - 16 / k, y: radial.center.y - 16 / k, w: 32 / k, h: 32 / k });

		// 3. Disciplines, then topics, as nodes joined by the reasoning they share.
		for (const at of [2, 3] as const) {
			// In the radial layout a discipline is a fork in the branch, so it stays.
			const alpha = radial && at === 2 ? 1 : weights[at];
			if (alpha < 0.02) continue;
			const focus = at === this.mapLinkLevel() && this.hoverArea ? map.blockById.get(this.hoverArea) : undefined;
			const near = new Set(focus ? [focus.id, ...map.links[at].flatMap((l) => (l.from === focus.id || l.to === focus.id ? [l.from, l.to] : []))] : []);
			if (width > 0) {
				for (const link of map.links[at]) {
					const a = map.blockById.get(link.from)!;
					const b = map.blockById.get(link.to)!;
					// A category that stops at its domain has no node of its own here.
					if (a.level !== at || b.level !== at) continue;
					const p = areaNode(a);
					const q = areaNode(b);
					if (!spans(p, q)) continue;
					const touching = focus && (a.id === focus.id || b.id === focus.id);
					// The branches already fill the view; shared reasoning shows on hover.
					if (radial && !touching) continue;
					ctx.globalAlpha = alpha * Math.min(present(a), present(b)) * (touching ? 0.95 : focus ? 0.08 : a.domain === b.domain ? 0.5 : 0.28);
					ctx.strokeStyle = a.domain === b.domain ? colorOf(a.domain) : touching ? colorOf(focus.domain) : data.colors.edge;
					ctx.lineWidth = (Math.min(4, 0.6 + Math.sqrt(link.count) * 0.6) * width) / k;
					curve(p, q);
				}
			}
			const nodes = (radial ? map.blocks.filter((b) => (b.level === at || (at === 2 && b.level === 1 && b.lines.length === 0)) && inView({ ...areaNode(b), w: 0, h: 0 })) : blocks.filter((b) => b.level === at)).sort((a, b) => (radial ? a.level - b.level : 0) || b.members.length - a.members.length || (a.id < b.id ? -1 : 1));
			const px = at === 2 ? 12.5 : 12;
			const line = (px * 1.2) / k;
			ctx.font = `${at === 2 ? 600 : 500} ${px / k}px ${data.fontFamily}`;
			const labels: { b: MapBlock; lines: string[]; x: number; y: number; alpha: number }[] = [];
			for (const b of nodes) {
				const p = areaNode(b);
				const r = 9 / k;
				taken.push({ x: p.x - r / 2, y: p.y - r / 2, w: r, h: r });
			}
			for (const b of nodes) {
				const p = areaNode(b);
				const size = (at === 2 ? Math.min(20, 7 + Math.sqrt(b.members.length) * 0.8) : Math.min(13, 6 + Math.sqrt(b.members.length) * 0.7)) / k;
				const dim = focus && !near.has(b.id) ? 0.25 : 1;
				ctx.globalAlpha = alpha * present(b) * dim;
				ctx.fillStyle = colorOf(b.domain);
				mark(p, size);
				const wide = (text: string) => ctx.measureText(text).width;
				const longest = Math.max(...b.label.split(/\s+/).map(wide));
				const lines = wrapRegionLabel(b.label, Math.max(radial ? 0 : b.w * 0.78, 84 / k, longest + 1 / k), 2, wide);
				const w = Math.max(...lines.map(wide));
				const h = lines.length * line;
				const gap = size / 2 + 5 / k;
				// Beside the node, else on its other side, below or above. When every
				// side is taken the larger areas keep their names.
				const box = [
					{ x: p.x + gap, y: p.y - h / 2, w, h },
					{ x: p.x - gap - w, y: p.y - h / 2, w, h },
					{ x: p.x - w / 2, y: p.y + gap, w, h },
					{ x: p.x - w / 2, y: p.y - gap - h, w, h },
				].find((side) => free(side) && ((side.x > view.x && side.x + w < view.x + view.w) || !inView({ x: p.x, y: p.y, w: 0, h: 0 })));
				if (!box) continue;
				taken.push(box);
				labels.push({ b, lines, x: box.x, y: box.y, alpha: ctx.globalAlpha });
			}
			for (const l of labels) {
				ctx.globalAlpha = l.alpha;
				ctx.fillStyle = l.b.level === 1 ? colorOf(l.b.domain) : textColor;
				l.lines.forEach((text, i) => fillLabel(ctx, text, l.x, l.y + i * line, data.colors.background, k));
			}
		}

		for (const { b, alpha, size, top } of headings) {
			ctx.globalAlpha = alpha;
			ctx.font = `${HEADING_WEIGHT[b.level]} ${size}px ${data.fontFamily}`;
			ctx.fillStyle = b.level === 3 ? textColor : colorOf(b.domain);
			b.lines.forEach((text, i) => fillLabel(ctx, text, b.textX, top + i * size * HEADING_LINE, data.colors.background, k));
		}

		// 4. Propositions: the node, its name, and the arrows between them.
		const detail = mapTextAlpha(ROW_FONT * k) * weights.detail;
		const nodeOf = (id: string): Pt => {
			const row = map.rows.get(id)!;
			return { x: row.x - NODE_OFFSET, y: row.y + ROW_FONT / 2 };
		};
		const hoverId = this.hoverNode && this.hoverFade > 0.02 && shown(this.hoverNode.id) && map.rows.has(this.hoverNode.id) ? this.hoverNode.id : null;
		const size = 2.4 * settings.nodeSize;
		if (detail > 0.02) {
			if (width > 0) {
				ctx.lineWidth = width / k;
				ctx.strokeStyle = data.colors.edge;
				for (const e of map.crossings) {
					if (!shown(e.from) || !shown(e.to)) continue;
					const p = nodeOf(e.from);
					const q = nodeOf(e.to);
					if (!spans(p, q) || (radial && !(inView({ ...p, w: 0, h: 0 }) && inView({ ...q, w: 0, h: 0 })))) continue;
					ctx.globalAlpha = detail * 0.3 * (1 - 0.7 * (hoverId ? this.hoverFade : 0));
					curve(p, q);
				}
				ctx.lineWidth = (1.2 * width) / k;
				for (const a of map.brackets) {
					if (![a.conclusion, ...a.premises].every(shown)) continue;
					const end = nodeOf(a.conclusion);
					const ys = [end.y, ...a.premises.map((id) => nodeOf(id).y)];
					const top = Math.min(...ys), bottom = Math.max(...ys);
					if (!inView({ x: a.x, y: top, w: end.x - a.x, h: bottom - top })) continue;
					ctx.globalAlpha = detail * 0.8;
					ctx.strokeStyle = colorOf(a.domain);
					ctx.beginPath();
					const r = Math.min(3, (bottom - top) / 2, end.x - a.x);
					for (const y of ys) {
						// The outer ends turn into the line with a soft corner.
						if (y === top || y === bottom) {
							const turn = y === top ? r : -r;
							ctx.moveTo(end.x, y);
							ctx.lineTo(a.x + r, y);
							ctx.quadraticCurveTo(a.x, y, a.x, y + turn);
						} else {
							ctx.moveTo(end.x, y);
							ctx.lineTo(a.x, y);
						}
					}
					ctx.moveTo(a.x, top + r);
					ctx.lineTo(a.x, bottom - r);
					const tip = end.x - size / 2 - 0.8;
					ctx.moveTo(tip - 2.4, end.y - 2.2);
					ctx.lineTo(tip, end.y);
					ctx.lineTo(tip - 2.4, end.y + 2.2);
					ctx.stroke();
				}
			}
			ctx.globalAlpha = detail;
			ctx.font = `400 ${ROW_FONT}px ${data.fontFamily}`;
			for (const row of map.rows.values()) {
				if (!shown(row.id) || !inView({ ...row, x: row.x - 14, w: row.w + 14 })) continue;
				ctx.fillStyle = colorOf(row.domain);
				mark(nodeOf(row.id), size);
				ctx.fillStyle = textColor;
				row.lines.forEach((text, i) => fillLabel(ctx, text, row.x, row.y + (i * row.h) / row.lines.length, data.colors.background, k));
			}
		}

		// 5. Hover: the node, everything one step of reasoning away, and the links.
		if (hoverId && detail > 0.02) {
			const row = map.rows.get(hoverId)!;
			ctx.fillStyle = ctx.strokeStyle = colorOf(row.domain);
			ctx.lineWidth = 1.6 / k;
			for (const id of [hoverId, ...(this.mapTies.get(hoverId) ?? [])]) {
				const other = map.rows.get(id);
				if (!other || !shown(id)) continue;
				ctx.globalAlpha = this.hoverFade * (id === hoverId ? 0.3 : 0.18);
				ctx.beginPath();
				ctx.roundRect(other.x - NODE_OFFSET - 5, other.y - 2.5, other.w + NODE_OFFSET + 9, other.h + 2, 3);
				ctx.fill();
			}
			ctx.globalAlpha = this.hoverFade * 0.9;
			for (const e of map.crossings) if ((e.from === hoverId || e.to === hoverId) && shown(e.from) && shown(e.to)) curve(nodeOf(e.from), nodeOf(e.to), 6 / k);
		}
		ctx.restore();
	}

	/** The branches, and the one node they all start from. */
	private drawRadial(map: MapLayout, radial: MapRadial, data: CanvasData, present: (b: MapBlock) => number, width: number): void {
		const ctx = this.ctx;
		const { k } = this.transform;
		const { center } = radial;
		const weights = mapLevelWeights(this.kFit, k);
		const hover = this.hoverArea ? map.blockById.get(this.hoverArea) : undefined;
		if (width > 0) for (const branch of radial.branches) {
			const area = map.blockById.get(branch.area)!;
			const trunk = area.node === branch.to && area.level < 3;
			const lit = hover && (hover.id === area.id || hover.members.includes(area.members[0]!));
			ctx.globalAlpha = present(area) * (trunk ? 0.75 : 0.42 - 0.12 * weights.detail) * (hover && !lit ? 0.35 : 1);
			ctx.strokeStyle = this.mapColors.get(area.domain) ?? data.colors.node;
			ctx.lineWidth = ((trunk ? (area.level === 1 ? 3 : 1.8) : 1) * width) / k;
			ctx.beginPath();
			ctx.moveTo(branch.from.x, branch.from.y);
			ctx.lineTo(branch.to.x, branch.to.y);
			ctx.stroke();
		}
		ctx.globalAlpha = 1;
		ctx.fillStyle = data.colors.hoverText;
		ctx.beginPath();
		ctx.arc(center.x, center.y, 13 / k, 0, Math.PI * 2);
		ctx.fill();
	}

	/** THE draw function: every layer, one frame, one camera. All drawing
	 *  happens in WORLD coordinates under the camera transform; nothing is
	 *  recomputed per frame except layer styling. */
	private draw(): void {
		this.dirty = false;
		const data = this.data;
		const settings = this.settings;
		if (!data || !settings) return;
		const w = this.canvas.clientWidth;
		const h = this.canvas.clientHeight;
		const dpr = window.devicePixelRatio || 1;
		const ctx = this.ctx;

		ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
		ctx.clearRect(0, 0, w, h);

		this.frameCount++;
		const { x: tx, y: ty, k } = this.transform;
		if (this.map) {
			this.drawMap(this.map, data, settings, dpr);
			return;
		}
		const ratio = zoomRatioOf(this.kFit, k);
		const semantic = this.isSemanticActive();
		const sem = semantic ? semanticLevelWeights(ratio, settings.labelZoom) : null;
		if (sem) {
			if (sem.activeLevel !== this.lastReportedZoomLevel) {
				this.lastReportedZoomLevel = sem.activeLevel;
				this.callbacks.onZoomLevelChange?.(sem.activeLevel);
			}
			const targetSplat = Math.min(sem.activeLevel, 4) as 1 | 2 | 3 | 4;
			if (targetSplat !== this.activeSemanticSplatLevel) {
				this.activeSemanticSplatLevel = targetSplat;
				this.regionBuiltVersion = -1;
				this.builtVersion = -1; // node and edge colors follow the level
			}
		}

		// Regions: rebuild on stale geometry at rest; during the live sim,
		// every REGION_EVERY-th frame (others blit the last bitmap).
		if (
			this.regionBuiltVersion !== this.geoVersion &&
			(!this.simActive || this.frameCount % REGION_EVERY === 0)
		) {
			this.buildRegions();
			this.regionBuiltVersion = this.geoVersion;
		}
		if (this.builtVersion !== this.geoVersion) this.buildGeometry();
		if (!this.paths) return;

		// THE camera: one transform, then everything is world coordinates.
		ctx.setTransform(dpr * k, 0, 0, dpr * k, dpr * tx, dpr * ty);

		const nodeAlpha = sem ? sem.weights[5]
			: labelAlpha(ratio, settings.labelZoom) * Math.max(0, Math.min(1, (settings.labelSize * k - LEGIBLE_LABEL_PX) / 2 + 1));
		const regionAlpha = sem ? 1 - sem.weights[5] : 1 - nodeAlpha;
		const { nodeR, hoverRadius } = this.world;

		// 1. Group territories: a flat tint inside a thin outline.
		ctx.save();
		ctx.lineWidth = REGION_LINE_WIDTH / k;
		for (const { color, path } of this.regionShapes) {
			ctx.fillStyle = color;
			ctx.globalAlpha = this.regionTuning.edgeAlpha;
			ctx.fill(path, "evenodd");
			ctx.strokeStyle = color;
			ctx.globalAlpha = REGION_LINE_ALPHA;
			ctx.stroke(path);
		}
		ctx.restore();

		// 3. Edges: shafts + arrowheads from cached paths; width constant on
		// screen (÷ k), geometry in world units (scales with the graph).
		// Supports shafts: a second, thinner stroke (owner, 2026-09-29) —
		// heads share the one fill at full geometry (shaft-only ruling).
		// A true 0-width stroke is undefined on canvas: the ratio's 0 end
		// floors to a hairline (0.5px on screen — hiding is the toggle's).
		if (settings.edgeWidth > 0) {
			ctx.lineWidth = settings.edgeWidth / k;
			ctx.lineCap = "round";
			ctx.save();
			ctx.globalAlpha = EDGE_ALPHA;
			for (const [color, { shafts, heads }] of this.paths) {
				ctx.strokeStyle = color;
				ctx.fillStyle = color;
				ctx.stroke(shafts);
				ctx.fill(heads);
			}
			ctx.restore();
		}

		// 4. Nodes: one cached Path2D and one fill per group.
		for (const [color, { nodes }] of this.paths) {
			ctx.fillStyle = color;
			ctx.fill(nodes);
		}

		// 6. Node labels — one global gate, faded together. World-scaled
		// with the graph (they grow as you zoom in, Obsidian-style).
		if (nodeAlpha > 0.01) {
			ctx.save();
			ctx.globalAlpha = nodeAlpha;
			ctx.font = this.worldLabelFont;
			for (const [id, lines] of this.labelLines) {
				const n = this.nodeById.get(id);
				if (!n) continue;
				drawNameLines(ctx, n.x, n.y, lines, this.world, data.colors.label);
			}
			ctx.restore();
		}

		// 7. Hover outline (topmost): ring in the node's color + the brightened
		// name, both on the SAME fade factor. World units like everything
		// else. Shows even when labels are zoomed out (hover is its own
		// affordance, not a label).
		if (this.hoverNode && this.hoverFade > 0.02) {
			const n = this.visible && !this.visible.has(this.hoverNode.id)
				? null // filtered out by search — no outline on hidden nodes
				: this.hoverNode;
			if (n) {
				ctx.save();
				ctx.globalAlpha = this.hoverFade;
				ctx.lineWidth = 1 / k;
				ctx.strokeStyle = data.colors.node;
				ctx.beginPath();
				ctx.arc(n.x, n.y, Math.max(hoverRadius, nodeR + 2 / k), 0, Math.PI * 2);
				ctx.stroke();
				ctx.font = this.worldLabelFont;
				drawNameLines(ctx, n.x, n.y, this.labelLines.get(n.id) ?? [], this.world, data.colors.hoverText);
				ctx.restore();
			}
		}

		// 8. Cluster region labels — THE TOPMOST layer (user 2026-09-16:
		// node labels and hover names drew over them before; region labels
		// must never be occluded by content). In semantic mode, zoom smoothly
		// cross-fades Levels 1–4 (Domain → Discipline → Topic → Concept group)
		// before handing off to Proposition labels at Level 5.
		if (settings.clusterLabels && sem) {
			ctx.save();
			ctx.textAlign = "center";
			ctx.textBaseline = "middle";
			for (const lvl of [1, 2, 3, 4] as const) {
				const alpha = sem.weights[lvl];
				if (alpha <= 0.01) continue;
				const meta = this.semanticRegionMeta[lvl];
				if (meta.length === 0) continue;
				const px = settings.clusterLabelSize * SEMANTIC_FONT_SCALE[lvl];
				ctx.globalAlpha = alpha;
				ctx.font = `${SEMANTIC_FONT_WEIGHT[lvl]} ${px / k}px ${data.fontFamily}`;
				const lineH = (px * REGION_LABEL_LINE_HEIGHT) / k;
				for (const rm of meta) {
					if (!rm.lines) continue;
					ctx.fillStyle = rm.color;
					const firstOffset = -(rm.lines.length - 0.5) * lineH - REGION_LABEL_GAP / k - TERRITORY_REACH * this.regionTuning.dilation;
					for (let i = 0; i < rm.lines.length; i++) {
						fillLabel(ctx, rm.lines[i]!, rm.cx, rm.top + firstOffset + i * lineH, data.colors.background, k);
					}
				}
			}
			ctx.restore();
		} else if (settings.clusterLabels && regionAlpha > 0.01) {
			ctx.save();
			ctx.globalAlpha = regionAlpha;
			ctx.font = `${LABEL_WEIGHT} ${settings.clusterLabelSize / k}px ${data.fontFamily}`;
			ctx.textAlign = "center";
			ctx.textBaseline = "middle";
			// Screen px ÷ k = world units — the lines stay evenly spaced
			// at a constant on-screen pitch at any zoom.
			const lineH = (settings.clusterLabelSize * REGION_LABEL_LINE_HEIGHT) / k;
			for (const rm of this.regionMeta) {
				if (!rm.lines) continue;
				ctx.fillStyle = rm.color;
				const firstOffset = -(rm.lines.length - 0.5) * lineH - REGION_LABEL_GAP / k - TERRITORY_REACH * this.regionTuning.dilation;
				for (let i = 0; i < rm.lines.length; i++) {
					fillLabel(ctx, rm.lines[i]!, rm.cx, rm.top + firstOffset + i * lineH, data.colors.background, k);
				}
			}
			ctx.restore();
		}
	}
}
