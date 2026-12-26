/**
 * The map layout: where every node of the knowledge graph sits.
 *
 * Each proposition is a node with its name beside it, under its concept group,
 * inside its topic, discipline and domain. Areas that share reasoning are
 * placed close together, so most links are short. Zoomed out, a discipline or
 * a topic stands in for its propositions as one larger node, which keeps the
 * nodes on screen few and far apart at every scale.
 *
 * Pure and deterministic: the same graph always gives the same map. Drawing
 * lives in graph-canvas.ts.
 */
import type { SemanticCluster } from "@/src/core";
import { packRadial, type RadialLimb, type RadialPoint, type RadialSector } from "./graph-radial.ts";

export interface MapRect { x: number; y: number; w: number; h: number }

/** One area: a domain, discipline, topic or concept group. */
export interface MapBlock extends MapRect {
	id: string;
	level: 1 | 2 | 3 | 4;
	/** The domain it belongs to, which gives it its color. */
	domain: string;
	label: string;
	/** Wrapped heading; empty when it would only repeat the parent's. */
	lines: string[];
	font: number;
	/** Top left of the heading. */
	textX: number;
	textY: number;
	members: string[];
	/** Where its own node sits, when the layout fixes it. */
	node?: { x: number; y: number };
}

export interface MapRow extends MapRect { id: string; lines: string[]; domain: string }

/** Where a proposition's node sits, left of its name. */
export const NODE_OFFSET = 9;
/** One argument whose propositions share a concept group: its lines run in the
 *  margin, from the premise nodes to the conclusion node. */
export interface MapBracket { x: number; premises: string[]; conclusion: string; domain: string }

export interface MapLink { from: string; to: string; count: number }

/** A line from the start toward one area, in the area's color. */
export interface RadialBranch { from: RadialPoint; to: RadialPoint; area: string }
/** The starting node in the middle, and the branches from it. */
export interface MapRadial { a: number; b: number; center: RadialPoint; branches: RadialBranch[] }

export interface MapLayout extends MapRect {
	/** Present when the areas radiate from one starting node. */
	radial?: MapRadial;
	blocks: MapBlock[];
	blockById: Map<string, MapBlock>;
	rows: Map<string, MapRow>;
	brackets: MapBracket[];
	/** Reasoning that crosses between areas, counted per pair. */
	links: Record<2 | 3, MapLink[]>;
	/** Premise → conclusion pairs in different concept groups. */
	crossings: { from: string; to: string }[];
}

export type MeasureText = (text: string, font: number, weight: string) => number;
export type WrapText = (text: string, maxWidth: number, maxLines: number, measure: (s: string) => number) => string[];

// World units. Proposition names are ROW_FONT high, so they read from scale 1.
export const ROW_FONT = 10;
const ROW_LINE = 13;
const ROW_GAP = 5;
const COLUMN = 200;
const MARGIN = 30;
const LANE = 5;
const LANES = 3;
export const HEADING_LINE = 1.15;
export const HEADING_WEIGHT: Record<1 | 2 | 3 | 4, string> = { 1: "600", 2: "600", 3: "600", 4: "500" };
/** Largest and smallest heading per level, padding inside, space between
 *  children, and the shape (width over height) an area aims for. */
const STYLE: Record<1 | 2 | 3 | 4, { max: number; min: number; pad: number; gap: number; aspect: number }> = {
	1: { max: 170, min: 30, pad: 60, gap: 40, aspect: 1.5 },
	2: { max: 76, min: 20, pad: 34, gap: 44, aspect: 1.3 },
	3: { max: 27, min: 15, pad: 0, gap: 24, aspect: 1.2 },
	4: { max: 12, min: 12, pad: 0, gap: 0, aspect: 1 },
};
const ROOT = { gap: 70, aspect: 1.9 };

type Item = { id: string; w: number; h: number };
type Weights = Map<string, Map<string, number>>;

/** Place items on a skyline: each goes where it keeps the area compact and
 *  close to the items it is linked with. */
export function packLinked(items: Item[], gap: number, aspect: number, links: Weights): { w: number; h: number; at: Map<string, { x: number; y: number }> } {
	if (items.length === 0) return { w: 0, h: 0, at: new Map() };
	const area = items.reduce((sum, i) => sum + (i.w + gap) * (i.h + gap), 0);
	const widest = Math.max(...items.map((i) => i.w));
	const size = (i: Item) => i.w * i.h;
	const bySize = [...items].sort((a, b) => size(b) - size(a) || (a.id < b.id ? -1 : 1));
	// Largest first, then whatever is tied most strongly to what is placed.
	const order: Item[] = [];
	const left = new Set(bySize);
	const pull = new Map<string, number>();
	while (left.size > 0) {
		let next: Item | null = null;
		for (const i of left) if (!next || (pull.get(i.id) ?? 0) * Math.sqrt(size(i)) > (pull.get(next.id) ?? 0) * Math.sqrt(size(next))) next = i;
		left.delete(next!);
		order.push(next!);
		for (const [id, n] of links.get(next!.id) ?? []) pull.set(id, (pull.get(id) ?? 0) + n);
	}
	let best: { w: number; h: number; at: Map<string, { x: number; y: number }>; score: number } | null = null;
	for (const [stretch, pullOf] of [0.8, 0.9, 1, 1.1, 1.2, 1.35, 1.5].flatMap((s) => [1.2, 0.5, 0.15].map((p) => [s, p] as const))) {
		const width = Math.max(widest, Math.sqrt(area * aspect) * stretch);
		let sky = [{ x: 0, w: width + gap, y: 0 }];
		const at = new Map<string, { x: number; y: number }>();
		const center = new Map<string, { x: number; y: number }>();
		let w = 0;
		let h = 0;
		let reach = 0;
		for (const item of order) {
			let spot: { x: number; y: number; cost: number } | null = null;
			const ties = [...(links.get(item.id) ?? [])].filter(([id]) => center.has(id));
			const tied = ties.reduce((sum, [, n]) => sum + n, 0);
			for (const { x } of sky) {
				if (x + item.w > width + 1e-6) continue;
				const y = Math.max(...sky.filter((s) => s.x < x + item.w + gap - 1e-6 && s.x + s.w > x + 1e-6).map((s) => s.y));
				const far = ties.reduce((sum, [id, n]) => {
					const c = center.get(id)!;
					return sum + n * Math.hypot(c.x - x - item.w / 2, c.y - y - item.h / 2);
				}, 0);
				const cost = y + item.h + (tied > 0 ? (pullOf * far) / tied : 0);
				if (!spot || cost < spot.cost - 1e-6) spot = { x, y, cost };
			}
			const { x, y } = spot!;
			at.set(item.id, { x, y });
			center.set(item.id, { x: x + item.w / 2, y: y + item.h / 2 });
			reach += ties.reduce((sum, [id, n]) => sum + n * Math.hypot(center.get(id)!.x - x - item.w / 2, center.get(id)!.y - y - item.h / 2), 0);
			w = Math.max(w, x + item.w);
			h = Math.max(h, y + item.h);
			const end = x + item.w + gap;
			sky = sky.flatMap((s) => {
				if (s.x + s.w <= x || s.x >= end) return [s];
				const out = [];
				if (s.x < x) out.push({ x: s.x, w: x - s.x, y: s.y });
				if (s.x + s.w > end) out.push({ x: end, w: s.x + s.w - end, y: s.y });
				return out;
			});
			sky.push({ x, w: end - x, y: y + item.h + gap });
			sky.sort((a, b) => a.x - b.x);
		}
		const linked = [...links.values()].reduce((sum, m) => sum + [...m.values()].reduce((a, b) => a + b, 0), 0) / 2;
		const score = ((w * h) / area) * (1 + 1.4 * Math.abs(Math.log(w / h / aspect))) + (linked > 0 ? (0.4 * reach) / linked / Math.sqrt(area) : 0);
		if (!best || score < best.score) best = { w, h, at, score };
	}
	return best!;
}

/** Premises before conclusions, so a group reads downward. */
function readingOrder(ids: string[], label: (id: string) => string, edges: ReadonlyArray<{ from: string; to: string }>): string[] {
	const inside = new Set(ids);
	const sorted = [...ids].sort((a, b) => label(a).localeCompare(label(b)) || (a < b ? -1 : 1));
	const premises = new Map<string, string[]>();
	for (const e of edges) {
		if (e.from !== e.to && inside.has(e.from) && inside.has(e.to)) premises.set(e.to, [...(premises.get(e.to) ?? []), e.from]);
	}
	const out = new Set<string>();
	const visiting = new Set<string>();
	const visit = (id: string): void => {
		if (out.has(id) || visiting.has(id)) return;
		visiting.add(id);
		for (const p of premises.get(id) ?? []) visit(p);
		out.add(id);
	};
	sorted.forEach(visit);
	return [...out];
}

export function buildMapLayout(input: {
	nodes: ReadonlyArray<{ id: string; label: string }>;
	/** Premise → conclusion pairs. */
	edges: ReadonlyArray<{ from: string; to: string }>;
	arguments: ReadonlyArray<{ premises: ReadonlyArray<string>; conclusion: string }>;
	clusters: ReadonlyArray<SemanticCluster>;
	measure: MeasureText;
	wrap: WrapText;
	/** "radial" radiates the areas from one starting node; default is the map. */
	shape?: "map" | "radial";
}): MapLayout {
	const { measure, wrap } = input;
	const labels = new Map(input.nodes.map((n) => [n.id, n.label]));
	const clusters: SemanticCluster[] = input.clusters.map((c) => ({ ...c, members: c.members.filter((id) => labels.has(id)) })).filter((c) => c.members.length > 0);
	const placed = new Set(clusters.flatMap((c) => c.members));
	const loose = input.nodes.filter((n) => !placed.has(n.id)).map((n) => n.id);
	if (loose.length > 0) clusters.push({ id: "map:other", level: 1, label: "Uncategorized", path: ["Uncategorized"], parentId: null, members: loose, propositionCount: loose.length });

	const byId = new Map(clusters.map((c) => [c.id, c]));
	const children = new Map<string | null, SemanticCluster[]>();
	for (const c of clusters) {
		const parent = c.parentId && byId.has(c.parentId) ? c.parentId : null;
		children.set(parent, [...(children.get(parent) ?? []), c]);
	}
	// Each proposition's areas from the domain down.
	const trail = new Map<string, string[]>();
	for (const c of [...clusters].sort((a, b) => a.level - b.level)) for (const id of c.members) trail.set(id, [...(trail.get(id) ?? []), c.id]);
	const edges = input.edges.filter((e) => e.from !== e.to && trail.has(e.from) && trail.has(e.to));
	const ties: Weights = new Map();
	const tie = (a: string, b: string) => {
		const row = ties.get(a) ?? new Map<string, number>();
		row.set(b, (row.get(b) ?? 0) + 1);
		ties.set(a, row);
	};
	for (const e of edges) {
		const a = trail.get(e.from)!;
		const b = trail.get(e.to)!;
		const split = a.findIndex((id, i) => id !== b[i]);
		if (split >= 0 && b[split]) {
			tie(a[split]!, b[split]!);
			tie(b[split]!, a[split]!);
		}
	}

	type Part = { w: number; h: number; blocks: MapBlock[]; rows: MapRow[] };
	const shift = (part: Part, dx: number, dy: number): void => {
		for (const b of part.blocks) { b.x += dx; b.y += dy; b.textX += dx; b.textY += dy; }
		for (const r of part.rows) { r.x += dx; r.y += dy; }
	};
	const list = (ids: string[], domain: string): Part => {
		let y = 0;
		const rows = readingOrder(ids, (id) => labels.get(id)!, edges).map((id): MapRow => {
			const lines = wrap(labels.get(id)!, COLUMN - MARGIN, 2, (s) => measure(s, ROW_FONT, "400"));
			const row = { id, domain, lines, x: MARGIN, y, w: Math.max(...lines.map((l) => measure(l, ROW_FONT, "400"))), h: lines.length * ROW_LINE };
			y += row.h + ROW_GAP;
			return row;
		});
		return { w: COLUMN, h: y - ROW_GAP, blocks: [], rows };
	};
	const heading = (label: string, level: 1 | 2 | 3 | 4, width: number): { lines: string[]; font: number } => {
		const { min, max } = STYLE[level];
		const widest = (font: number) => Math.max(...label.split(/\s+/).map((word) => measure(word, font, HEADING_WEIGHT[level])));
		for (let font = max; font > min; font *= 0.9) {
			if (widest(font) > width) continue;
			const lines = wrap(label, width, 4, (s) => measure(s, font, HEADING_WEIGHT[level]));
			if (lines.length <= (level === 1 ? 1 : 2)) return { lines, font };
		}
		return { lines: wrap(label, width, 3, (s) => measure(s, min, HEADING_WEIGHT[level])), font: min };
	};
	const join = (parts: Map<string, Part>, gap: number, aspect: number): Part => {
		const packed = packLinked([...parts].map(([id, p]) => ({ id, w: p.w, h: p.h })), gap, aspect, ties);
		const out: Part = { w: packed.w, h: packed.h, blocks: [], rows: [] };
		for (const [id, part] of parts) {
			const { x, y } = packed.at.get(id)!;
			shift(part, x, y);
			out.blocks.push(...part.blocks);
			out.rows.push(...part.rows);
		}
		return out;
	};
	const area = (c: SemanticCluster, domain: string, parentLabel: string): Part => {
		const style = STYLE[c.level];
		const kids = children.get(c.id) ?? [];
		const nested = new Set(kids.flatMap((k) => k.members));
		const own = c.members.filter((id) => !nested.has(id) && trail.get(id)?.at(-1) === c.id);
		const parts = new Map(kids.map((k) => [k.id, area(k, domain, c.label)]));
		if (own.length > 0) parts.set(`${c.id}#own`, list(own, domain));
		const body = join(parts, style.gap, style.aspect);
		const same = c.label.toLowerCase() === parentLabel.toLowerCase();
		const { lines, font } = same ? { lines: [], font: style.min } : heading(c.label, c.level, body.w - (c.level === 4 ? MARGIN : 0));
		const headH = lines.length > 0 ? lines.length * font * HEADING_LINE + font * (c.level === 4 ? 0.45 : 0.5) : 0;
		shift(body, style.pad, style.pad + headH);
		const block: MapBlock = {
			id: c.id, level: c.level, domain, label: c.label, lines, font, members: c.members,
			x: 0, y: 0, w: body.w + style.pad * 2, h: body.h + headH + style.pad * 2,
			textX: style.pad + (c.level === 4 ? MARGIN : 0), textY: style.pad,
		};
		return { w: block.w, h: block.h, rows: body.rows, blocks: [block, ...body.blocks] };
	};

	let radial: MapRadial | undefined;
	const radiate = (): Part => {
		const parts = new Map<string, Part>();
		const add = (id: string, part: Part) => {
			parts.set(id, part);
			return { id, w: part.w, h: part.h };
		};
		const owned = (c: SemanticCluster) => c.members.filter((id) => trail.get(id)!.at(-1) === c.id);
		const kidsOf = (c: SemanticCluster) => children.get(c.id) ?? [];
		const sectors = (children.get(null) ?? []).map((c): RadialSector => {
			if (kidsOf(c).length === 0) return { id: c.id, node: false, limbs: [{ id: c.id, node: false, units: [add(c.id, area(c, c.id, ""))] }] };
			const limbs = kidsOf(c).map((d): RadialLimb => {
				if (d.level !== 2 || kidsOf(d).length === 0) return { id: d.id, node: false, units: [add(d.id, area(d, c.id, c.label))] };
				const units = kidsOf(d).map((t) => add(t.id, area(t, c.id, "")));
				if (owned(d).length > 0) units.push(add(`${d.id}#own`, list(owned(d), c.id)));
				return { id: d.id, node: true, units };
			});
			if (owned(c).length > 0) limbs.push({ id: `${c.id}#own`, node: false, units: [add(`${c.id}#own`, list(owned(c), c.id))] });
			return { id: c.id, node: true, limbs };
		});
		const packed = packRadial(sectors, ties);
		const center = { x: packed.a, y: packed.b };
		const out: Part = { w: packed.a * 2, h: packed.b * 2, blocks: [], rows: [] };
		const branches: RadialBranch[] = [];
		const nodeAt = (id: string): RadialPoint => ({ x: packed.nodes.get(id)!.x + center.x, y: packed.nodes.get(id)!.y + center.y });
		/** An area that is only a node here; its extent is that of its parts. */
		const junction = (id: string, domain: string, units: Part[]): void => {
			const c = byId.get(id)!;
			const x = Math.min(...units.map((u) => u.blocks[0]?.x ?? u.rows[0]!.x));
			const y = Math.min(...units.map((u) => u.blocks[0]?.y ?? u.rows[0]!.y));
			const right = Math.max(...units.map((u) => (u.blocks[0]?.x ?? u.rows[0]!.x - MARGIN) + u.w));
			const bottom = Math.max(...units.map((u) => (u.blocks[0]?.y ?? u.rows[0]!.y) + u.h));
			out.blocks.push({ id, level: c.level, domain, label: c.label, lines: [], font: STYLE[c.level].min, members: c.members, x, y, w: right - x, h: bottom - y, textX: x, textY: y, node: nodeAt(id) });
		};
		for (const sector of sectors) {
			const all: Part[] = [];
			const from = sector.node ? nodeAt(sector.id) : center;
			if (sector.node) branches.push({ from: center, to: from, area: sector.id });
			for (const limb of sector.limbs) {
				const mine: Part[] = [];
				const stem = limb.node ? nodeAt(limb.id) : from;
				if (limb.node) branches.push({ from, to: stem, area: limb.id });
				for (const { id } of limb.units) {
					const part = parts.get(id)!;
					const { x, y } = packed.at.get(id)!;
					shift(part, x + center.x, y + center.y);
					const block = part.blocks[0];
					const to = block
						? { x: block.textX - 9, y: block.textY + (block.lines.length > 0 ? block.font * HEADING_LINE * 0.45 : 0) }
						: { x: part.rows[0]!.x - NODE_OFFSET, y: part.rows[0]!.y + ROW_FONT / 2 };
					if (block) block.node = to;
					branches.push({ from: stem, to, area: block?.id ?? (limb.node ? limb.id : sector.id) });
					mine.push(part);
				}
				if (limb.node) junction(limb.id, sector.id, mine);
				all.push(...mine);
			}
			if (sector.node) junction(sector.id, sector.id, all);
			for (const part of all) {
				out.blocks.push(...part.blocks);
				out.rows.push(...part.rows);
			}
		}
		radial = { a: packed.a, b: packed.b, center, branches };
		return out;
	};
	const map = input.shape === "radial" ? radiate() : join(new Map((children.get(null) ?? []).map((c) => [c.id, area(c, c.id, "")])), ROOT.gap, ROOT.aspect);
	const rows = new Map(map.rows.map((r) => [r.id, r]));

	// Arguments inside one group become brackets in that group's margin, each
	// in the first lane that is free over its span.
	const lanes = new Map<string, number[]>();
	const brackets: MapBracket[] = [];
	const inOneGroup = input.arguments
		.map((a) => ({ conclusion: a.conclusion, premises: a.premises.filter((p) => p !== a.conclusion) }))
		.filter((a) => a.premises.length > 0 && [a.conclusion, ...a.premises].every((id) => rows.has(id) && trail.get(id)!.at(-1) === trail.get(a.conclusion)!.at(-1)))
		.map((a) => {
			const ys = [a.conclusion, ...a.premises].map((id) => rows.get(id)!.y);
			return { ...a, top: Math.min(...ys), bottom: Math.max(...ys) };
		})
		.sort((a, b) => a.top - b.top || a.bottom - b.bottom || (a.conclusion < b.conclusion ? -1 : 1));
	for (const a of inOneGroup) {
		const group = trail.get(a.conclusion)!.at(-1)!;
		const ends = lanes.get(group) ?? new Array<number>(LANES).fill(-Infinity);
		let lane = ends.findIndex((end) => end < a.top);
		if (lane < 0) lane = ends.indexOf(Math.min(...ends));
		ends[lane] = Math.max(ends[lane]!, a.bottom);
		lanes.set(group, ends);
		const row = rows.get(a.conclusion)!;
		brackets.push({ x: row.x - NODE_OFFSET - 4 - LANE * (lane + 0.5), premises: a.premises, conclusion: a.conclusion, domain: row.domain });
	}

	const links = (level: 2 | 3): MapLink[] => {
		const pairs = new Map<string, MapLink>();
		for (const e of edges) {
			// A path that stops early is linked from its deepest area.
			const at = (id: string) => trail.get(id)![Math.min(level, trail.get(id)!.length) - 1]!;
			const [from, to] = [at(e.from), at(e.to)].sort() as [string, string];
			if (from === to || trail.get(e.from)!.includes(to) && trail.get(e.from)!.includes(from)) continue;
			const key = `${from}\0${to}`;
			const found = pairs.get(key);
			if (found) found.count++;
			else pairs.set(key, { from, to, count: 1 });
		}
		return [...pairs.values()];
	};
	return {
		x: 0, y: 0, w: map.w, h: map.h, blocks: map.blocks, ...(radial ? { radial } : {}),
		blockById: new Map(map.blocks.map((b) => [b.id, b])),
		rows, brackets, links: { 2: links(2), 3: links(3) },
		crossings: edges.filter((e) => trail.get(e.from)!.at(-1) !== trail.get(e.to)!.at(-1)),
	};
}

/** The scale at which propositions read comfortably. */
const NEAR = 1.5;

/** Scale that suits each level: the whole map at 1, readable propositions at 5. */
export function mapLevelScale(kFit: number, level: number): number {
	const near = Math.max(NEAR, kFit);
	return kFit * (near / kFit) ** ((level - 1) / 4);
}

export function mapLevelAt(kFit: number, k: number): 1 | 2 | 3 | 4 | 5 {
	const near = Math.max(NEAR, kFit);
	if (near === kFit) return 5;
	const level = 1 + (4 * Math.log(k / kFit)) / Math.log(near / kFit);
	return Math.min(5, Math.max(1, Math.round(level))) as 1 | 2 | 3 | 4 | 5;
}

/** Which level's nodes show at a depth between 1 (whole map) and 5: disciplines
 *  far out, then topics, then the propositions themselves. */
export function mapLevelWeights(kFit: number, k: number): { 2: number; 3: number; detail: number } {
	const near = Math.max(NEAR, kFit);
	const depth = near === kFit ? 5 : 1 + (4 * Math.log(k / kFit)) / Math.log(near / kFit);
	const ramp = (from: number, to: number) => Math.min(1, Math.max(0, (depth - from) / (to - from)));
	return { 2: 1 - ramp(2.35, 2.7), 3: ramp(2.35, 2.7) * (1 - ramp(3.45, 3.75)), detail: ramp(3.45, 3.75) };
}

/** Where a discipline's or topic's own node sits in its area. */
export function areaNode(b: MapBlock): { x: number; y: number } {
	return b.node ?? { x: b.x + b.w * 0.2, y: b.y + b.h * 0.5 };
}
