/**
 * Resting positions for the "original" layout: LearnHarness's own settle,
 * grouped by the session or file an idea came from.
 *
 * The shared positions ledger is settled by subject, so this view keeps its own
 * positions, in this browser. Dragging here never moves the other layouts.
 */
import { attachImpToCommunities, birthSessionPartition, incrementalLayout, type GraphSnapshot, type Position } from "@/src/core";

const STORAGE_KEY = "lh.graph.original.positions";

function read(): Map<string, Position> {
	try {
		const saved = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? "{}") as Record<string, Position>;
		return new Map(Object.entries(saved).filter(([, p]) => Number.isFinite(p?.x) && Number.isFinite(p?.y)));
	} catch {
		return new Map(); // corrupt or blocked storage: settle again
	}
}

export function saveOriginalPositions(positions: Record<string, Position>): void {
	try {
		localStorage.setItem(STORAGE_KEY, JSON.stringify(positions));
	} catch {
		// best-effort: the settle is deterministic and runs again next time
	}
}

/** Saved positions, settling again only when the graph has new nodes. */
export function originalPositions(snapshot: Pick<GraphSnapshot, "nodes" | "edges" | "propositions" | "chains" | "logicalEdges" | "impLinks">): Map<string, Position> {
	const saved = read();
	if (snapshot.nodes.every((n) => saved.has(n.id))) return saved;
	const clusters = birthSessionPartition(snapshot.propositions);
	attachImpToCommunities(clusters, snapshot.propositions, snapshot.chains);
	const next = incrementalLayout(snapshot.nodes, snapshot.edges, saved, { clusters, logicalEdges: snapshot.logicalEdges, impLinks: snapshot.impLinks });
	saveOriginalPositions(Object.fromEntries(next));
	return next;
}
