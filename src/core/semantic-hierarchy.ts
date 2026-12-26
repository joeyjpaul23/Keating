/**
 * Semantic naming hierarchy for the knowledge graph (pure, browser-safe).
 *
 * Separates WHAT is being learned (conceptual hierarchy: Domain → Discipline →
 * Topic → Concept group → Proposition) from WHERE it was learned (academic
 * context: Semester → Class → Session / Source). Both paths lead to the same
 * underlying proposition node.
 *
 * No node builtins, no fs — shared by server snapshot derivation, layout
 * settle, extraction normalization, canvas zoom-level rendering, and UI trees.
 */

import type {
	AcademicOrigin,
	GraphChain,
	GraphNode,
	SemanticCluster,
	SemanticTaxonomy,
	SemanticZoomLevel,
} from "./contracts/graph.ts";

export const SEMANTIC_LEVEL_LABELS: Record<SemanticZoomLevel, string> = {
	1: "Domain",
	2: "Discipline",
	3: "Topic",
	4: "Concept group",
	5: "Proposition",
};

/** Multiplicative ratio step between adjacent semantic zoom levels.
 *  At default labelZoom = 0.5:
 *    Level 5 (Proposition)   ratio <= 0.50  (2.0x fit)
 *    Level 4 (Concept group) ratio ~  0.73  (1.4x fit)
 *    Level 3 (Topic)         ratio ~  1.05  (fit zoom)
 *    Level 2 (Discipline)    ratio ~  1.52  (0.66x fit)
 *    Level 1 (Domain)        ratio >= 2.21  (0.45x fit) */
export const SEMANTIC_ZOOM_STEP = 1.45;

/** Fraction of the distance between two adjacent levels held at full opacity
 *  on each side before cross-fading across the middle band (0.3..0.7). */
const PLATEAU_EDGE = 0.3;

const cleanSegment = (value: unknown): string | undefined => {
	if (typeof value !== "string") return undefined;
	const trimmed = value.replace(/\s+/g, " ").trim();
	return trimmed.length > 0 ? trimmed : undefined;
};

/** Normalize a raw taxonomy into a clean, contiguous hierarchy starting at
 *  `domain`. Empty or whitespace-only segments stop the path; an empty domain
 *  returns undefined. */
export function normalizeTaxonomy(raw: Partial<SemanticTaxonomy> | null | undefined): SemanticTaxonomy | undefined {
	if (!raw || typeof raw !== "object") return undefined;
	const domain = cleanSegment(raw.domain);
	if (!domain) return undefined;
	const out: SemanticTaxonomy = { domain };
	const discipline = cleanSegment(raw.discipline);
	if (!discipline) return out;
	out.discipline = discipline;
	const topic = cleanSegment(raw.topic);
	if (!topic) return out;
	out.topic = topic;
	const conceptGroup = cleanSegment(raw.conceptGroup);
	if (!conceptGroup) return out;
	out.conceptGroup = conceptGroup;
	return out;
}

/** Strict runtime guard for persisted node lines in nodes.jsonl. */
export function isSemanticTaxonomy(v: unknown): v is SemanticTaxonomy {
	if (typeof v !== "object" || v === null) return false;
	const r = v as Record<string, unknown>;
	if (typeof r.domain !== "string" || r.domain.trim().length === 0) return false;
	for (const key of ["discipline", "topic", "conceptGroup"] as const) {
		if (r[key] !== undefined && typeof r[key] !== "string") return false;
	}
	return true;
}

/** Ordered list of populated semantic segments from Domain downward (0..4). */
export function taxonomyPath(taxonomy: SemanticTaxonomy | null | undefined): string[] {
	const norm = normalizeTaxonomy(taxonomy);
	if (!norm) return [];
	const out = [norm.domain];
	if (norm.discipline) out.push(norm.discipline);
	if (norm.topic) out.push(norm.topic);
	if (norm.conceptGroup) out.push(norm.conceptGroup);
	return out;
}

/** Human-readable breadcrumb string ("Mathematics › Calculus › ..."). */
export function formatTaxonomyPath(taxonomy: SemanticTaxonomy | null | undefined): string {
	return taxonomyPath(taxonomy).join(" › ");
}

/** Case-folded deterministic cluster id for a semantic path prefix. A slash
 *  inside a segment ("TCP/IP") is escaped so it never reads as a separator. */
export function semanticClusterId(level: 1 | 2 | 3 | 4, path: ReadonlyArray<string>): string {
	const segment = (s: string) => s.toLowerCase().replace(/%/g, "%25").replace(/\//g, "%2f");
	return `sem:${level}:${path.slice(0, level).map(segment).join("/")}`;
}

/** Merge an earlier taxonomy with a later line's taxonomy (append-only node
 *  ledger semantics): keeps the first valid taxonomy, fills in absent taxonomy,
 *  or extends deeper levels when the upper prefix matches case-insensitively. */
export function mergeTaxonomy(
	existing: SemanticTaxonomy | undefined,
	incoming: SemanticTaxonomy | undefined,
): SemanticTaxonomy | undefined {
	const base = normalizeTaxonomy(existing);
	const next = normalizeTaxonomy(incoming);
	if (!base) return next;
	if (!next) return base;
	const basePath = taxonomyPath(base);
	const nextPath = taxonomyPath(next);
	if (nextPath.length <= basePath.length) return base;
	for (let i = 0; i < basePath.length; i++) {
		if (basePath[i]!.toLowerCase() !== nextPath[i]!.toLowerCase()) return base;
	}
	return normalizeTaxonomy({
		domain: base.domain,
		discipline: base.discipline ?? next.discipline,
		topic: base.topic ?? next.topic,
		conceptGroup: base.conceptGroup ?? next.conceptGroup,
	});
}

/** Build the 4-level semantic cluster list (Levels 1–4) from proposition
 *  taxonomies. Case-insensitive path segments unify under their most frequent
 *  spelling (ties break by first seen). Deterministic output order: level asc,
 *  propositionCount desc, id asc. */
export function buildSemanticClusters(
	propositions: ReadonlyArray<Pick<GraphNode, "id" | "taxonomy">>,
): SemanticCluster[] {
	const buckets = new Map<
		string,
		{
			id: string;
			level: 1 | 2 | 3 | 4;
			parentId: string | null;
			members: string[];
			labelCounts: Map<string, number>;
			firstLabel: string;
			pathKeys: string[];
		}
	>();

	const seenNodes = new Set<string>();
	for (const node of propositions) {
		if (seenNodes.has(node.id)) continue;
		seenNodes.add(node.id);
		const segs = taxonomyPath(node.taxonomy);
		if (segs.length === 0) continue;

		for (let i = 0; i < segs.length && i < 4; i++) {
			const level = (i + 1) as 1 | 2 | 3 | 4;
			const prefix = segs.slice(0, level);
			const id = semanticClusterId(level, prefix);
			const parentId = level > 1 ? semanticClusterId((level - 1) as 1 | 2 | 3, prefix) : null;
			let bucket = buckets.get(id);
			if (!bucket) {
				bucket = {
					id,
					level,
					parentId,
					members: [],
					labelCounts: new Map(),
					firstLabel: segs[i]!,
					pathKeys: prefix.map((s) => s.toLowerCase()),
				};
				buckets.set(id, bucket);
			}
			bucket.members.push(node.id);
			const rawLabel = segs[i]!;
			bucket.labelCounts.set(rawLabel, (bucket.labelCounts.get(rawLabel) ?? 0) + 1);
		}
	}

	// Pick canonical display label per bucket (most frequent spelling; first seen breaks ties).
	const canonicalLabel = new Map<string, string>();
	for (const [id, bucket] of buckets) {
		let best = bucket.firstLabel;
		let bestCount = -1;
		for (const [label, count] of bucket.labelCounts) {
			if (count > bestCount) {
				best = label;
				bestCount = count;
			}
		}
		canonicalLabel.set(id, best);
	}

	// Assemble full canonical paths via parentId chain.
	const out: SemanticCluster[] = [];
	for (const bucket of buckets.values()) {
		const path: string[] = [];
		for (let lvl = 1 as 1 | 2 | 3 | 4; lvl <= bucket.level; lvl = (lvl + 1) as 1 | 2 | 3 | 4) {
			const ancestorId = semanticClusterId(lvl, bucket.pathKeys);
			path.push(canonicalLabel.get(ancestorId) ?? bucket.pathKeys[lvl - 1]!);
		}
		const members = [...bucket.members].sort();
		out.push({
			id: bucket.id,
			level: bucket.level,
			label: canonicalLabel.get(bucket.id) ?? bucket.firstLabel,
			path,
			parentId: bucket.parentId,
			members,
			propositionCount: members.length,
		});
	}

	return out.sort(
		(a, b) =>
			a.level - b.level ||
			b.propositionCount - a.propositionCount ||
			(a.id < b.id ? -1 : a.id > b.id ? 1 : 0),
	);
}

/** Attach derived multi-premise implication nodes (arg_…) to semantic clusters
 *  in place at every level 1–4, using majority among the chain's premises. */
export function attachImpToSemanticClusters(
	clusters: SemanticCluster[],
	propositions: ReadonlyArray<Pick<GraphNode, "id" | "taxonomy">>,
	chains: ReadonlyArray<Pick<GraphChain, "id" | "premises" | "conclusion">>,
): void {
	if (clusters.length === 0 || chains.length === 0) return;
	const live = new Set(propositions.map((n) => n.id));
	const pathById = new Map(propositions.map((n) => [n.id, taxonomyPath(n.taxonomy)]));
	const byId = new Map(clusters.map((c) => [c.id, c]));

	for (const chain of chains) {
		if (chain.premises.length < 2) continue;
		if (!live.has(chain.conclusion) || !chain.premises.every((p) => live.has(p))) continue;
		for (const level of [1, 2, 3, 4] as const) {
			const counts = new Map<string, number>();
			for (const premise of chain.premises) {
				const segs = pathById.get(premise);
				if (!segs || segs.length < level) continue;
				const cid = semanticClusterId(level, segs);
				counts.set(cid, (counts.get(cid) ?? 0) + 1);
			}
			if (counts.size === 0) continue;
			let bestId: string | null = null;
			let bestCount = 0;
			for (const [cid, count] of counts) {
				if (count > bestCount || (count === bestCount && (bestId === null || cid < bestId))) {
					bestId = cid;
					bestCount = count;
				}
			}
			if (bestId) byId.get(bestId)?.members.push(chain.id);
		}
	}
	for (const cluster of clusters) cluster.members.sort();
}

/** Select the semantic clusters to display at a target zoom level (1–4).
 *  Includes every cluster at `level`, plus each shallower cluster holding the
 *  members whose own path stops there. Every categorized node is in exactly
 *  one returned cluster, so none loses its group while zooming in. */
export function semanticClustersAtLevel(
	clusters: ReadonlyArray<SemanticCluster>,
	level: 1 | 2 | 3 | 4,
): SemanticCluster[] {
	const claimed = new Set<string>();
	const shown = new Map<string, SemanticCluster>();
	for (let lvl: number = level; lvl >= 1; lvl--) {
		const atLevel = clusters.filter((c) => c.level === lvl);
		for (const c of atLevel) {
			const members = c.members.filter((id) => !claimed.has(id));
			const propositionCount = members.filter((id) => !id.startsWith("arg_")).length;
			if (propositionCount > 0) shown.set(c.id, { ...c, members, propositionCount });
		}
		for (const c of atLevel) for (const id of c.members) claimed.add(id);
	}
	return clusters.flatMap((c) => shown.get(c.id) ?? []);
}

/** Compute per-level opacity weights (Levels 1–5) from the current camera ratio
 *  (ratio = kFit / k; smaller = zoomed in) and `labelZoom` (the ratio at which
 *  Proposition labels reach full opacity).
 *
 *  Guarantees:
 *  - All weights are in [0, 1] and sum to 1.
 *  - At most two adjacent levels are non-zero simultaneously.
 *  - Each level holds a 60% full-opacity plateau before cross-fading smoothly. */
export interface SemanticZoomWeights {
	/** Dominant semantic level at this zoom (1 = Domain … 5 = Proposition). */
	activeLevel: SemanticZoomLevel;
	/** Continuous depth coordinate in [1, 5]. */
	depth: number;
	/** Opacity weight [0, 1] per zoom level. */
	weights: Record<SemanticZoomLevel, number>;
}

const clamp = (v: number, lo: number, hi: number): number => Math.min(Math.max(v, lo), hi);

export function semanticLevelWeights(
	ratio: number,
	labelZoom: number,
	step = SEMANTIC_ZOOM_STEP,
): SemanticZoomWeights {
	const gate = Math.max(labelZoom, 0.01);
	const weights: Record<SemanticZoomLevel, number> = { 1: 0, 2: 0, 3: 0, 4: 0, 5: 0 };
	if (!Number.isFinite(ratio) || ratio <= gate) {
		weights[5] = 1;
		return { activeLevel: 5, depth: 5, weights };
	}
	const depth = clamp(5 - Math.log(ratio / gate) / Math.log(step), 1, 5);
	const low = Math.floor(depth) as SemanticZoomLevel;
	const high = Math.ceil(depth) as SemanticZoomLevel;
	if (low === high) {
		weights[low] = 1;
		return { activeLevel: low, depth, weights };
	}
	const frac = depth - low;
	let upper: number;
	if (frac <= PLATEAU_EDGE) upper = 0;
	else if (frac >= 1 - PLATEAU_EDGE) upper = 1;
	else upper = (frac - PLATEAU_EDGE) / (1 - 2 * PLATEAU_EDGE);

	weights[low] = 1 - upper;
	weights[high] = upper;
	const activeLevel: SemanticZoomLevel = upper >= 0.5 ? high : low;
	return { activeLevel, depth, weights };
}

/** Target camera scale `k` centered on the plateau of a given semantic zoom
 *  level (1–5). Used when clicking a zoom level pill in the graph UI. */
export function zoomScaleForSemanticLevel(
	kFit: number,
	labelZoom: number,
	level: SemanticZoomLevel,
	step = SEMANTIC_ZOOM_STEP,
): number {
	const gate = Math.max(labelZoom, 0.01);
	const targetRatio = level === 5 ? gate * 0.85 : gate * step ** (5 - level);
	return kFit / targetRatio;
}

/** Communities for the layout's centroid pull, shared by the server settle and
 *  the live canvas sim so a drag never fights the saved layout. Categorized
 *  nodes pull toward their deepest semantic cluster, so related concepts sit
 *  together across sessions; the rest stay with their birth session. */
export function semanticLayoutCommunities(
	semanticClusters: ReadonlyArray<SemanticCluster>,
	sessionClusters: ReadonlyArray<{ id: string; members: string[] }>,
): Array<{ id: string; members: string[] }> {
	const semantic = semanticClustersAtLevel(semanticClusters, 4);
	const claimed = new Set(semantic.flatMap((c) => c.members));
	const rest = sessionClusters
		.map(({ id, members }) => ({ id, members: members.filter((m) => !claimed.has(m)) }))
		.filter((c) => c.members.length > 0);
	return [...semantic.map(({ id, members }) => ({ id, members })), ...rest];
}

/** The most category paths the extractor is shown. */
const TAXONOMY_VOCABULARY_LIMIT = 80;

/** The category paths already in the graph, for the extractor to reuse: two
 *  sources spelling one subject differently would split it into two groups.
 *  Largest groups first; "" when nothing is categorized. */
export function taxonomyVocabulary(propositions: ReadonlyArray<Pick<GraphNode, "id" | "taxonomy">>): string {
	const paths = semanticClustersAtLevel(buildSemanticClusters(propositions), 4)
		.sort((a, b) => b.propositionCount - a.propositionCount || (a.id < b.id ? -1 : 1))
		.slice(0, TAXONOMY_VOCABULARY_LIMIT)
		.map((c) => `  ${c.path.join(" › ")}`);
	return paths.length === 0 ? "" : ["CATEGORIES ALREADY IN THE GRAPH:", ...paths].join("\n");
}

/** Minimal saved-course shape matching components/study-store.ts (`data/study/classes.json`). */
export interface SavedCourseRecord {
	semester: string;
	course: string;
	sources?: string;
	sessions: Array<{ path: string; title: string }>;
}

/** Extract a chatId from a saved course session path ("/chat/chat_abc" → "chat_abc").
 *  A malformed path resolves to null: one bad record must not fail the graph. */
export function chatIdFromSessionPath(sessionPath: string): string | null {
	const match = /^\/chat\/([^/?#]+)/.exec(sessionPath.trim());
	if (!match || !match[1] || match[1] === "new") return null;
	try {
		return decodeURIComponent(match[1]);
	} catch {
		return null;
	}
}

/** Map each proposition node to the academic course contexts (Semester → Class
 *  → Session) in which it was encountered. Separate from semantic taxonomy. */
export function resolveNodeAcademics(
	propositions: ReadonlyArray<Pick<GraphNode, "id" | "provenance">>,
	courses: ReadonlyArray<SavedCourseRecord>,
	sessionTitles: Readonly<Record<string, string>> = {},
): Record<string, AcademicOrigin[]> {
	const byChatId = new Map<string, AcademicOrigin[]>();
	for (const course of courses) {
		const courseName = course.course?.trim();
		if (!courseName) continue;
		const semester = (course.semester ?? "").trim() || "Unfiled";
		for (const session of course.sessions ?? []) {
			const chatId = chatIdFromSessionPath(session.path ?? "");
			if (!chatId) continue;
			const entry: AcademicOrigin = {
				semester,
				course: courseName,
				sessionId: chatId,
				sessionTitle: sessionTitles[chatId] ?? (session.title?.trim() || chatId),
				sessionPath: session.path,
			};
			const existing = byChatId.get(chatId);
			if (existing) {
				if (!existing.some((e) => e.semester === entry.semester && e.course === entry.course)) {
					existing.push(entry);
				}
			} else {
				byChatId.set(chatId, [entry]);
			}
		}
	}

	const result: Record<string, AcademicOrigin[]> = {};
	for (const node of propositions) {
		const origins: AcademicOrigin[] = [];
		const seen = new Set<string>();
		for (const pt of node.provenance) {
			const entries = byChatId.get(pt.chatId);
			if (!entries) continue;
			for (const entry of entries) {
				const key = `${entry.semester}\0${entry.course}\0${entry.sessionId}`;
				if (seen.has(key)) continue;
				seen.add(key);
				origins.push(entry);
			}
		}
		if (origins.length > 0) result[node.id] = origins;
	}
	return result;
}

// ─── Hierarchy tree projections for UI browsing ─────────────────────────────

export interface SemanticTreeNode {
	id: string;
	level: 1 | 2 | 3 | 4;
	label: string;
	path: string[];
	children: SemanticTreeNode[];
	/** Propositions terminating directly at this semantic node. */
	propositions: Array<{ id: string; name: string }>;
	/** All proposition ids within this subtree (for focusing/zooming). */
	allNodeIds: string[];
}

/** Build the nested semantic tree (Domain → Discipline → Topic → Concept group
 *  → Proposition) plus any propositions that don't yet carry a taxonomy. */
export function buildSemanticTree(
	propositions: ReadonlyArray<Pick<GraphNode, "id" | "name" | "taxonomy">>,
): { roots: SemanticTreeNode[]; uncategorized: Array<{ id: string; name: string }> } {
	const clusters = buildSemanticClusters(propositions);
	const nodeMap = new Map<string, SemanticTreeNode>();
	for (const c of clusters) {
		nodeMap.set(c.id, {
			id: c.id,
			level: c.level,
			label: c.label,
			path: c.path,
			children: [],
			propositions: [],
			allNodeIds: [...c.members],
		});
	}

	const roots: SemanticTreeNode[] = [];
	for (const c of clusters) {
		const treeNode = nodeMap.get(c.id)!;
		if (c.parentId && nodeMap.has(c.parentId)) {
			nodeMap.get(c.parentId)!.children.push(treeNode);
		} else if (c.level === 1) {
			roots.push(treeNode);
		}
	}

	const uncategorized: Array<{ id: string; name: string }> = [];
	for (const prop of propositions) {
		const segs = taxonomyPath(prop.taxonomy);
		if (segs.length === 0) {
			uncategorized.push({ id: prop.id, name: prop.name });
			continue;
		}
		const leafLevel = Math.min(segs.length, 4) as 1 | 2 | 3 | 4;
		const leafId = semanticClusterId(leafLevel, segs);
		nodeMap.get(leafId)?.propositions.push({ id: prop.id, name: prop.name });
	}

	const sortTree = (nodes: SemanticTreeNode[]): void => {
		nodes.sort((a, b) => a.label.localeCompare(b.label));
		for (const n of nodes) {
			n.propositions.sort((a, b) => a.name.localeCompare(b.name));
			sortTree(n.children);
		}
	};
	sortTree(roots);
	uncategorized.sort((a, b) => a.name.localeCompare(b.name));
	return { roots, uncategorized };
}

export interface AcademicTreeSession {
	sessionId: string;
	title: string;
	path: string;
	propositions: Array<{ id: string; name: string }>;
}

export interface AcademicTreeCourse {
	course: string;
	sessions: AcademicTreeSession[];
	allNodeIds: string[];
}

export interface AcademicTreeSemester {
	semester: string;
	courses: AcademicTreeCourse[];
	allNodeIds: string[];
}

/** Build the nested academic tree (Semester → Class → Session → Proposition)
 *  separate from semantic taxonomy, leading to the exact same proposition ids. */
export function buildAcademicTree(
	propositions: ReadonlyArray<Pick<GraphNode, "id" | "name">>,
	nodeAcademics: Readonly<Record<string, AcademicOrigin[]>> = {},
): AcademicTreeSemester[] {
	const propById = new Map(propositions.map((p) => [p.id, p]));
	const semesters = new Map<
		string,
		Map<string, Map<string, { title: string; path: string; props: Map<string, string> }>>
	>();

	for (const [nodeId, origins] of Object.entries(nodeAcademics)) {
		const prop = propById.get(nodeId);
		if (!prop) continue;
		for (const origin of origins) {
			let coursesMap = semesters.get(origin.semester);
			if (!coursesMap) semesters.set(origin.semester, (coursesMap = new Map()));
			let sessionsMap = coursesMap.get(origin.course);
			if (!sessionsMap) coursesMap.set(origin.course, (sessionsMap = new Map()));
			let session = sessionsMap.get(origin.sessionId);
			if (!session) {
				session = { title: origin.sessionTitle, path: origin.sessionPath, props: new Map() };
				sessionsMap.set(origin.sessionId, session);
			}
			session.props.set(prop.id, prop.name);
		}
	}

	const out: AcademicTreeSemester[] = [];
	for (const [semester, coursesMap] of semesters) {
		const courses: AcademicTreeCourse[] = [];
		const semNodeIds = new Set<string>();
		for (const [course, sessionsMap] of coursesMap) {
			const sessions: AcademicTreeSession[] = [];
			const courseNodeIds = new Set<string>();
			for (const [sessionId, s] of sessionsMap) {
				const props = [...s.props.entries()]
					.map(([id, name]) => ({ id, name }))
					.sort((a, b) => a.name.localeCompare(b.name));
				for (const p of props) {
					courseNodeIds.add(p.id);
					semNodeIds.add(p.id);
				}
				sessions.push({ sessionId, title: s.title, path: s.path, propositions: props });
			}
			sessions.sort((a, b) => a.title.localeCompare(b.title));
			courses.push({ course, sessions, allNodeIds: [...courseNodeIds].sort() });
		}
		courses.sort((a, b) => a.course.localeCompare(b.course));
		out.push({ semester, courses, allNodeIds: [...semNodeIds].sort() });
	}
	return out.sort((a, b) => a.semester.localeCompare(b.semester));
}
