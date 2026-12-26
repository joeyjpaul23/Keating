/**
 * Cluster color identity — pure presentation math for the knowledge-graph
 * regions. (The hull geometry that used to live here — convexHull,
 * outwardNormal, offsetPolygon, traceRoundedPath — was RETIRED with the
 * convex-hull renderer: regions are now a low-res world-space splat
 * bitmap in graph-canvas.ts, which renders concave cluster shapes
 * correctly and costs one blit per frame instead of 32 clusters × 4
 * offset polygons. The file keeps the name for the barrel imports.)
 */

export type Pt = { x: number; y: number };

/** Stable hue per cluster id (content-hash): the region keeps its color
 *  across reshuffles because the id only changes when the members do. */
export function clusterHue(id: string): number {
	let h = 0;
	for (const ch of id) h = (h * 31 + ch.charCodeAt(0)) % 360;
	return h;
}

/** Matte pigments, one per group. Neighbours in the list differ in both hue
 *  and lightness, so groups stay apart without relying on hue alone. */
export const GROUP_COLORS = {
	dark: ["#e0a93e", "#5f9ad1", "#d9694a", "#74b38a", "#b48bd0", "#e6d3a3", "#3fa6a3", "#d9809b", "#a3b545", "#8f9bb3"],
	light: ["#925f00", "#1f62a3", "#b23f22", "#2f7a4d", "#7a469e", "#5c4033", "#0f7375", "#ab3a63", "#637200", "#4d5a75"],
} as const;

/** A color per group id. Each id prefers its own slot; collisions take the next
 *  free one, so no color repeats until every color is in use. */
export function groupColors(ids: readonly string[], palette: readonly string[]): Map<string, string> {
	const out = new Map<string, string>();
	let used = new Set<number>();
	for (const id of [...new Set(ids)].sort()) {
		if (used.size === palette.length) used = new Set();
		let slot = clusterHue(id) % palette.length;
		while (used.has(slot)) slot = (slot + 1) % palette.length;
		used.add(slot);
		out.set(id, palette[slot]!);
	}
	return out;
}
