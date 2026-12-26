/**
 * The radial layout: one starting node in the middle, every subject radiating
 * out from it on all sides.
 *
 * Each domain owns a slice of the circle, each discipline a slice of its
 * domain's. Topics spread outward from their discipline. Pure and
 * deterministic; graph-map.ts prepares the areas and graph-canvas.ts draws
 * them.
 */
export interface RadialPoint { x: number; y: number }
export interface RadialUnit { id: string; w: number; h: number }
/** A discipline with its topics. `node` is false when only the units show. */
export interface RadialLimb { id: string; node: boolean; units: RadialUnit[] }
export interface RadialSector { id: string; node: boolean; limbs: RadialLimb[] }
export interface RadialPacking {
	/** Half the layout's width and height. */
	a: number;
	b: number;
	nodes: Map<string, RadialPoint>;
	/** Top left of each unit; the starting node is at 0, 0. */
	at: Map<string, RadialPoint>;
}
type Ties = Map<string, Map<string, number>>;

/** Width over height: a little wide, like the window. */
const ASPECT = 1.8;
/** The open middle, as a share of half the height. */
const CORE = 0.6;
/** Space between topics. */
const GAP = 70;
/** Extra room every discipline gets, as a share of the whole. */
const ROOM = 0.02;
/** Space kept clear for a discipline's node and name among the topics. */
const JUNCTION = { left: 12, right: 150, y: 14 };

/** Distance from the middle to the edge in one direction. */
export function radialEdge(a: number, b: number, angle: number): number {
	return (a * b) / Math.hypot(b * Math.cos(angle), a * Math.sin(angle));
}

export function insideRadial(a: number, b: number, x: number, y: number): boolean {
	return Math.hypot(x, y) <= radialEdge(a, b, Math.atan2(y, x)) + 1e-6;
}

/** Order siblings round the circle so that linked ones are neighbors. */
export function ringOrder(ids: string[], ties: Ties): string[] {
	const out = [...ids].sort();
	const n = out.length;
	const cost = () => {
		let sum = 0;
		for (let i = 0; i < n; i++) for (let j = i + 1; j < n; j++) sum += (ties.get(out[i]!)?.get(out[j]!) ?? 0) * Math.min(j - i, n - j + i);
		return sum;
	};
	let best = cost();
	for (let improved = n < 60, pass = 0; improved && pass < 8; pass++) {
		improved = false;
		for (let i = 0; i < n; i++) for (let j = i + 1; j < n; j++) {
			[out[i], out[j]] = [out[j]!, out[i]!];
			const next = cost();
			if (next < best) { best = next; improved = true; }
			else [out[i], out[j]] = [out[j]!, out[i]!];
		}
	}
	return out;
}

export function packRadial(input: RadialSector[], ties: Ties): RadialPacking {
	const byId = new Map(input.map((s) => [s.id, s]));
	const sectors = ringOrder([...byId.keys()], ties).map((id) => {
		const limbs = new Map(byId.get(id)!.limbs.map((l) => [l.id, l]));
		return { ...byId.get(id)!, limbs: ringOrder([...limbs.keys()], ties).map((l) => limbs.get(l)!) };
	});
	const size = (u: RadialUnit) => (u.w + GAP) * (u.h + GAP);
	const area = sectors.flatMap((s) => s.limbs).flatMap((l) => l.units).reduce((sum, u) => sum + size(u), 0);
	if (area === 0) return { a: 0, b: 0, nodes: new Map(), at: new Map() };
	// A small discipline still gets room for its branch.
	const share = (l: RadialLimb) => l.units.reduce((sum, u) => sum + size(u), 0) + area * ROOM;
	const total = sectors.flatMap((s) => s.limbs).reduce((sum, l) => sum + share(l), 0);

	// Angles that split the space outside the core in proportion to the shares.
	const STEPS = 1440;
	const start = -Math.PI / 2;
	const angleAt = (i: number) => start + (i / STEPS) * Math.PI * 2;
	const sums = [0];
	for (let i = 0; i < STEPS; i++) sums.push(sums[i]! + radialEdge(ASPECT, 1, angleAt(i + 0.5)) ** 2 - CORE ** 2);
	const angleFor = (part: number) => {
		const goal = part * sums[STEPS]!;
		let i = 0;
		while (i < STEPS - 1 && sums[i + 1]! < goal) i++;
		return angleAt(i + (goal - sums[i]!) / (sums[i + 1]! - sums[i]!));
	};
	let used = 0;
	const slices = sectors.map((sector) => {
		const from = used;
		const limbs = sector.limbs.map((limb) => {
			const low = used;
			used += share(limb) / total;
			return { limb, low: angleFor(low), high: angleFor(Math.min(1, used)), mid: angleFor(Math.min(1, (low + used) / 2)) };
		});
		return { sector, mid: angleFor((from + used) / 2), limbs };
	});

	const attempt = (b: number): RadialPacking | null => {
		const a = b * ASPECT;
		const core = b * CORE;
		const nodes = new Map<string, RadialPoint>();
		const at = new Map<string, RadialPoint>();
		const boxes: { x0: number; y0: number; x1: number; y1: number }[] = [];
		const clear = (x0: number, y0: number, x1: number, y1: number) => boxes.every((o) => x0 >= o.x1 || x1 <= o.x0 || y0 >= o.y1 || y1 <= o.y0);
		for (const { sector, mid } of slices) if (sector.node) nodes.set(sector.id, { x: Math.cos(mid) * core * 0.6, y: Math.sin(mid) * core * 0.6 });

		// Disciplines sit around the open middle, or farther out where their
		// names would run into each other with everything in view.
		const names = [...nodes.values()];
		const all = slices.flatMap((s) => s.limbs).sort((p, q) => share(q.limb) - share(p.limb) || (p.limb.id < q.limb.id ? -1 : 1));
		for (const { limb, low, high } of all) {
			if (!limb.node) continue;
			const spots = [0, 0.12, 0.24, 0.36, 0.48, 0.6, 0.72].flatMap((t) => [0.5, 0.3, 0.7].map((part) => {
				const angle = low + (high - low) * part;
				const r = core + (radialEdge(a, b, angle) - core) * t;
				return { x: Math.cos(angle) * r, y: Math.sin(angle) * r };
			}));
			const crowding = (p: RadialPoint) => names.reduce((sum, o) => sum + Math.max(0, 1 - Math.abs(o.x - p.x) / (b * 0.5)) * Math.max(0, 1 - Math.abs(o.y - p.y) / (b * 0.19)), 0);
			const spot = spots.find((p) => crowding(p) === 0) ?? spots.reduce((p, q) => (crowding(q) < crowding(p) ? q : p));
			names.push(spot);
			nodes.set(limb.id, spot);
			boxes.push({ x0: spot.x - JUNCTION.left, y0: spot.y - JUNCTION.y, x1: spot.x + JUNCTION.right, y1: spot.y + JUNCTION.y });
		}

		const units = slices.flatMap((s) => s.limbs).flatMap((l) => l.limb.units.map((unit) => ({ unit, ...l })))
			.sort((p, q) => size(q.unit) - size(p.unit) || (p.unit.id < q.unit.id ? -1 : 1));
		for (const { unit, limb, low, high, mid } of units) {
			const stem = nodes.get(limb.id);
			const reach = stem ? Math.hypot(stem.x, stem.y) : 0;
			const spots: { x: number; y: number; cost: number }[] = [];
			const spread = high - low;
			for (let i = -4; i <= 16; i++) {
				const angle = low + (spread * i) / 12;
				const edge = radialEdge(a, b, angle);
				const outside = Math.max(0, low - angle, angle - high);
				for (let j = 0; j <= 36; j++) {
					const r = core + (edge - core) * (j / 36);
					// Fill outward from the discipline, close to its own direction, so
					// branches do not turn back toward the middle.
					spots.push({ x: Math.cos(angle) * r - unit.w / 2, y: Math.sin(angle) * r - unit.h / 2, cost: r / edge + (Math.max(0, reach * 1.08 - r) * 12) / b + (outside * r * 3) / b + Math.abs(angle - mid) * 0.05 });
				}
			}
			spots.sort((p, q) => p.cost - q.cost);
			const g = GAP / 2;
			const spot = spots.find(({ x, y }) => {
				// The middle stays open for the branches.
				const nx = Math.max(x, Math.min(0, x + unit.w)), ny = Math.max(y, Math.min(0, y + unit.h));
				return Math.hypot(nx, ny) >= core * 0.92 &&
					[[x, y], [x + unit.w, y], [x, y + unit.h], [x + unit.w, y + unit.h]].every(([cx, cy]) => insideRadial(a, b, cx!, cy!)) &&
					clear(x - g, y - g, x + unit.w + g, y + unit.h + g);
			});
			if (!spot) return null;
			at.set(unit.id, { x: spot.x, y: spot.y });
			boxes.push({ x0: spot.x - g, y0: spot.y - g, x1: spot.x + unit.w + g, y1: spot.y + unit.h + g });
		}
		return { a, b, nodes, at };
	};
	// Grow until everything fits.
	const unitArea = (sums[STEPS]! * Math.PI) / STEPS;
	for (let b = Math.sqrt(area / unitArea / 0.8); ; b *= 1.05) {
		const packed = attempt(b);
		if (packed) return packed;
	}
}
