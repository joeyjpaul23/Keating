import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
	attachImpToSemanticClusters,
	buildAcademicTree,
	buildSemanticClusters,
	buildSemanticTree,
	formatTaxonomyPath,
	isSemanticTaxonomy,
	mergeTaxonomy,
	normalizeTaxonomy,
	resolveNodeAcademics,
	semanticClustersAtLevel,
	semanticLayoutCommunities,
	semanticLevelWeights,
	taxonomyPath,
	taxonomyVocabulary,
	zoomScaleForSemanticLevel,
} from "../src/core/semantic-hierarchy.ts";
import { getGraph, graphSnapshot, mergeFindings, updateNodeTaxonomy } from "../src/core/graph.ts";
import { sanitizeRenderSettings, DEFAULT_RENDER_SETTINGS } from "../src/core/render-settings.ts";
import { isNodeVisible } from "../components/graph-view.tsx";
import type { ChatRecord, GraphChain, GraphNode, SessionCheckpoint } from "../src/core/contracts.ts";
import type { ChatStore, CoverageLedger, GraphStore } from "../src/core/ports.ts";

function memoryStores(chats: Array<{ id: string; title: string }> = []) {
	let nodes: GraphNode[] = [];
	let chains: GraphChain[] = [];
	let checkpoints: SessionCheckpoint[] = [];
	let positions: Record<string, { x: number; y: number }> = {};

	const graphStore: GraphStore = {
		appendNode: (n) => { nodes.push(n); },
		readNodes: () => [...nodes],
		appendChain: (c) => { chains.push(c); },
		readChains: () => [...chains],
		appendCheckpoint: (cp) => { checkpoints.push(cp); },
		readCheckpoints: () => [...checkpoints],
		upsertSource: () => {},
		readSources: () => [],
		deleteSources: () => 0,
		appendSourceUsage: () => {},
		readPositions: () => ({ ...positions }),
		writePositions: (p) => { positions = { ...p }; },
		rewriteLedgers: (next) => {
			if (next.nodes) nodes = [...next.nodes];
			if (next.chains) chains = [...next.chains];
			if (next.checkpoints) checkpoints = [...next.checkpoints];
		},
	};
	const chatMap = new Map(chats.map((c) => [c.id, c]));
	const chatStore = {
		getChat: (id: string) => {
			const c = chatMap.get(id);
			return c ? ({ id: c.id, title: c.title } as ChatRecord) : null;
		},
		listChats: () => chats.map((c) => ({ id: c.id, title: c.title, createdAt: "", updatedAt: "" })),
	} as unknown as ChatStore;
	const coverage: CoverageLedger = {
		read: () => [],
		append: () => {},
		rewrite: () => {},
	};
	return { graphStore, chatStore, coverage };
}

describe("semantic taxonomy normalization & merging", () => {
	it("normalizes whitespace and enforces contiguous levels from domain downward", () => {
		assert.deepEqual(
			normalizeTaxonomy({
				domain: "  Mathematics ",
				discipline: "Calculus",
				topic: "  Differential   Calculus ",
				conceptGroup: "Differentiation Rules",
			}),
			{
				domain: "Mathematics",
				discipline: "Calculus",
				topic: "Differential Calculus",
				conceptGroup: "Differentiation Rules",
			},
		);
		// Gap at discipline drops deeper fields so paths are always contiguous.
		assert.deepEqual(
			normalizeTaxonomy({
				domain: "Mathematics",
				discipline: "   ",
				topic: "Differential Calculus",
				conceptGroup: "Differentiation Rules",
			}),
			{ domain: "Mathematics" },
		);
		assert.equal(normalizeTaxonomy({ domain: "   " }), undefined);
		assert.equal(isSemanticTaxonomy({ domain: "Physics", discipline: "Mechanics" }), true);
		assert.equal(isSemanticTaxonomy({ domain: "" }), false);
		assert.equal(isSemanticTaxonomy({ domain: "Physics", topic: 42 }), false);
	});

	it("merges taxonomies: fills missing taxonomy or deepens matching prefixes", () => {
		assert.deepEqual(
			mergeTaxonomy(undefined, { domain: "Mathematics", discipline: "Calculus" }),
			{ domain: "Mathematics", discipline: "Calculus" },
		);
		assert.deepEqual(
			mergeTaxonomy(
				{ domain: "Mathematics", discipline: "Calculus" },
				{ domain: "mathematics", discipline: "calculus", topic: "Differential Calculus", conceptGroup: "Differentiation Rules" },
			),
			{
				domain: "Mathematics",
				discipline: "Calculus",
				topic: "Differential Calculus",
				conceptGroup: "Differentiation Rules",
			},
		);
		// Does not overwrite a distinct existing domain.
		assert.deepEqual(
			mergeTaxonomy({ domain: "Mathematics" }, { domain: "Physics", discipline: "Mechanics" }),
			{ domain: "Mathematics" },
		);
	});
});

describe("multi-level semantic clusters & zoom mapping", () => {
	const props: Array<Pick<GraphNode, "id" | "name" | "taxonomy" | "provenance">> = [
		{
			id: "n_chain",
			name: "Chain Rule",
			taxonomy: {
				domain: "Mathematics",
				discipline: "Calculus",
				topic: "Differential Calculus",
				conceptGroup: "Differentiation Rules",
			},
			provenance: [{ chatId: "chat_calc", messageId: "m1" }, { chatId: "chat_ml", messageId: "m2" }],
		},
		{
			id: "n_prod",
			name: "Product Rule",
			taxonomy: {
				domain: "mathematics", // case variant unifies with "Mathematics"
				discipline: "Calculus",
				topic: "Differential Calculus",
				conceptGroup: "Differentiation Rules",
			},
			provenance: [{ chatId: "chat_calc", messageId: "m3" }],
		},
		{
			id: "n_eigen",
			name: "Eigenvector",
			taxonomy: {
				domain: "Mathematics",
				discipline: "Linear Algebra",
			},
			provenance: [{ chatId: "chat_la", messageId: "m1" }],
		},
	];

	it("builds all 4 semantic levels with case-folded unification and shallow-branch fallback", () => {
		const clusters = buildSemanticClusters(props);
		const lvl1 = clusters.filter((c) => c.level === 1);
		assert.equal(lvl1.length, 1);
		assert.equal(lvl1[0]!.label, "Mathematics");
		assert.deepEqual(lvl1[0]!.members, ["n_chain", "n_eigen", "n_prod"]);

		const lvl2 = clusters.filter((c) => c.level === 2);
		assert.deepEqual(lvl2.map((c) => c.label), ["Calculus", "Linear Algebra"]);

		const lvl4 = clusters.filter((c) => c.level === 4);
		assert.equal(lvl4.length, 1);
		assert.equal(lvl4[0]!.label, "Differentiation Rules");
		assert.deepEqual(lvl4[0]!.path, ["Mathematics", "Calculus", "Differential Calculus", "Differentiation Rules"]);

		// Shallow branch (Mathematics › Linear Algebra) stays visible at Level 4
		// instead of disappearing between zoom stops.
		const at4 = semanticClustersAtLevel(clusters, 4);
		assert.deepEqual(at4.map((c) => c.label).sort(), ["Differentiation Rules", "Linear Algebra"]);
	});

	it("attaches multi-premise implication nodes to matching semantic clusters", () => {
		const clusters = buildSemanticClusters(props);
		const chains: Array<Pick<GraphChain, "id" | "premises" | "conclusion">> = [
			{ id: "arg_diff", premises: ["n_chain", "n_prod"], conclusion: "n_eigen" },
		];
		attachImpToSemanticClusters(clusters, props, chains);
		const diffRules = clusters.find((c) => c.level === 4 && c.label === "Differentiation Rules")!;
		assert.ok(diffRules.members.includes("arg_diff"));
		assert.equal(diffRules.propositionCount, 2);
	});

	it("semanticLevelWeights smoothly transitions across Levels 1–5 with unit sum", () => {
		const gate = 0.5;
		for (const level of [1, 2, 3, 4, 5] as const) {
			const k = zoomScaleForSemanticLevel(1, gate, level);
			const ratio = 1 / k;
			const res = semanticLevelWeights(ratio, gate);
			assert.equal(res.activeLevel, level, `zoomScaleForSemanticLevel(${level}) lands on level ${level}`);
			assert.equal(res.weights[level], 1, `plateau at level ${level}`);
			const total = res.weights[1] + res.weights[2] + res.weights[3] + res.weights[4] + res.weights[5];
			assert.ok(Math.abs(total - 1) < 1e-9);
		}
		// Sweep across continuous ratios: always sums to 1, at most 2 active weights.
		for (let ratio = 0.2; ratio <= 4.0; ratio += 0.07) {
			const { weights } = semanticLevelWeights(ratio, gate);
			const vals = [weights[1], weights[2], weights[3], weights[4], weights[5]];
			const sum = vals.reduce((a, b) => a + b, 0);
			assert.ok(Math.abs(sum - 1) < 1e-9, `sum=${sum} at ratio=${ratio}`);
			assert.ok(vals.filter((v) => v > 0).length <= 2, `at most 2 adjacent levels active at ratio=${ratio}`);
		}
	});

	it("groups layout communities by deepest semantic cluster", () => {
		const groups = semanticLayoutCommunities(buildSemanticClusters(props), []);
		const diffGroup = groups.find((g) => g.members.includes("n_chain"))!;
		assert.deepEqual(diffGroup.members, ["n_chain", "n_prod"]);
	});

	it("puts each node in one layout community, uncategorized ones in their session", () => {
		const groups = semanticLayoutCommunities(buildSemanticClusters(props), [
			{ id: "chat_a", members: ["n_chain", "n_loose"] },
			{ id: "chat_b", members: ["n_prod"] },
		]);
		const all = groups.flatMap((g) => g.members);
		assert.equal(new Set(all).size, all.length);
		assert.deepEqual(groups.find((g) => g.id === "chat_a")?.members, ["n_loose"]);
		assert.equal(groups.some((g) => g.id === "chat_b"), false);
	});

	it("keeps a node whose path stops early in its own group when siblings go deeper", () => {
		const clusters = buildSemanticClusters([
			{ id: "n_deep", taxonomy: { domain: "Physics", discipline: "Mechanics" } },
			{ id: "n_broad", taxonomy: { domain: "Physics" } },
		]);
		assert.deepEqual(
			semanticClustersAtLevel(clusters, 2).map((c) => [c.label, c.members]),
			[["Physics", ["n_broad"]], ["Mechanics", ["n_deep"]]],
		);
	});

	it("does not confuse a slash in a name with a level boundary", () => {
		const clusters = buildSemanticClusters([
			{ id: "n_a", taxonomy: { domain: "A/B", discipline: "C" } },
			{ id: "n_b", taxonomy: { domain: "A", discipline: "B/C" } },
		]);
		assert.equal(clusters.length, 4);
		assert.deepEqual(clusters.find((c) => c.label === "C")?.path, ["A/B", "C"]);
	});

	it("survives a malformed saved session path", () => {
		const nodes = [{ id: "n_a", provenance: [{ chatId: "chat_a", messageId: "" }] }];
		const courses = [{ semester: "Fall", course: "Bio", sessions: [{ path: "/chat/%E0%A4%A", title: "x" }] }];
		assert.deepEqual(resolveNodeAcademics(nodes, courses), {});
	});

	it("lists the categories in use for the extractor, largest first", () => {
		assert.equal(taxonomyVocabulary([{ id: "n_a" }]), "");
		assert.equal(
			taxonomyVocabulary([
				{ id: "n_a", taxonomy: { domain: "Physics" } },
				{ id: "n_b", taxonomy: { domain: "Biology", discipline: "Genetics" } },
				{ id: "n_c", taxonomy: { domain: "biology", discipline: "Genetics" } },
			]),
			"CATEGORIES ALREADY IN THE GRAPH:\n  Biology › Genetics\n  Physics",
		);
	});
});

describe("dual conceptual and academic paths to the same knowledge node", () => {
	it("connects multiple courses/semesters to one underlying proposition without duplicating it", () => {
		const stores = memoryStores([
			{ id: "chat_calc", title: "Lecture 04: Chain Rule" },
			{ id: "chat_ml", title: "Backpropagation" },
		]);

		mergeFindings(
			"chat_calc",
			{
				propositions: [
					{
						id: "p1",
						name: "Chain Rule",
						statement: "The derivative of a composition f(g(x)) is f'(g(x)) g'(x).",
						aliases: [],
						taxonomy: {
							domain: "Mathematics",
							discipline: "Calculus",
							topic: "Differential Calculus",
							conceptGroup: "Differentiation Rules",
						},
					},
				],
				chains: [],
			},
			{ links: [] },
			stores,
			{ foldedAt: "2026-09-10T00:00:00.000Z" },
		);

		const chainNode = getGraph(stores.graphStore).nodes[0]!;
		// Re-encounter the same concept in Machine Learning -> auditor links to existing node.
		mergeFindings(
			"chat_ml",
			{
				propositions: [
					{
						id: "q1",
						name: "Chain Rule",
						statement: "Backpropagation applies the chain rule across layers.",
						aliases: [],
					},
				],
				chains: [],
			},
			{ links: [{ id: "q1", linkTo: chainNode.id }] },
			stores,
			{ foldedAt: "2027-02-01T00:00:00.000Z" },
		);

		const courses = [
			{
				semester: "Fall 2026",
				course: "MATH 241",
				sessions: [{ path: "/chat/chat_calc", title: "Lecture 04: Chain Rule" }],
			},
			{
				semester: "Spring 2027",
				course: "CS 440",
				sessions: [{ path: "/chat/chat_ml", title: "Backpropagation" }],
			},
		];

		const snap = graphSnapshot(stores, {}, courses);
		assert.equal(snap.propositions.length, 1, "one unified concept node");
		assert.equal(formatTaxonomyPath(snap.propositions[0]!.taxonomy), "Mathematics › Calculus › Differential Calculus › Differentiation Rules");
		assert.equal(snap.semanticClusters?.length, 4);

		const academics = snap.nodeAcademics?.[chainNode.id] ?? [];
		assert.equal(academics.length, 2);
		assert.deepEqual(
			academics.map((a) => `${a.semester} › ${a.course} › ${a.sessionTitle}`),
			["Fall 2026 › MATH 241 › Lecture 04: Chain Rule", "Spring 2027 › CS 440 › Backpropagation"],
		);

		// Both trees navigate to the exact same proposition node id.
		const semTree = buildSemanticTree(snap.propositions);
		const semLeafProp = semTree.roots[0]!.children[0]!.children[0]!.children[0]!.propositions[0]!;
		const acadTree = buildAcademicTree(snap.propositions, snap.nodeAcademics);
		assert.equal(semLeafProp.id, chainNode.id);
		assert.equal(acadTree[0]!.courses[0]!.sessions[0]!.propositions[0]!.id, chainNode.id);
		assert.equal(acadTree[1]!.courses[0]!.sessions[0]!.propositions[0]!.id, chainNode.id);

		// Manual taxonomy update & clear round-trip cleanly.
		const updated = updateNodeTaxonomy(stores.graphStore, chainNode.id, {
			domain: "Mathematics",
			discipline: "Analysis",
			topic: "Real Analysis",
		});
		assert.equal(updated.found, true);
		assert.deepEqual(taxonomyPath(getGraph(stores.graphStore).nodes[0]!.taxonomy), [
			"Mathematics",
			"Analysis",
			"Real Analysis",
		]);
		const cleared = updateNodeTaxonomy(stores.graphStore, chainNode.id, null);
		assert.equal(cleared.found, true);
		assert.equal(getGraph(stores.graphStore).nodes[0]!.taxonomy, undefined);
	});
});

describe("search & render-settings integration", () => {
	it("isNodeVisible matches semantic taxonomy segments", () => {
		const node = {
			name: "Chain Rule",
			statement: "The derivative of a composition is the product of derivatives.",
			taxonomy: {
				domain: "Mathematics",
				discipline: "Calculus",
				topic: "Differential Calculus",
				conceptGroup: "Differentiation Rules",
			},
		};
		assert.equal(isNodeVisible(node, "differential calculus"), true);
		assert.equal(isNodeVisible(node, "Mathematics"), true);
		assert.equal(isNodeVisible(node, "Thermodynamics"), false);
	});

	it("sanitizeRenderSettings preserves clusterMode when set and keeps legacy defaults untouched", () => {
		assert.deepEqual(sanitizeRenderSettings(undefined), DEFAULT_RENDER_SETTINGS);
		assert.equal(sanitizeRenderSettings({ sizeUnits: "world", clusterMode: "session" }).clusterMode, "session");
		assert.equal(sanitizeRenderSettings({ sizeUnits: "world", clusterMode: "semantic" }).clusterMode, "semantic");
		assert.equal("clusterMode" in sanitizeRenderSettings({ sizeUnits: "world", clusterMode: "bogus" as never }), false);
	});

	it("resolveNodeAcademics ignores invalid or new-session paths", () => {
		const out = resolveNodeAcademics(
			[{ id: "n1", provenance: [{ chatId: "chat_1", messageId: "" }] }],
			[{ semester: "Fall 2026", course: "MATH 101", sessions: [{ path: "/chat/new", title: "Draft" }, { path: "/chat/chat_1", title: "L1" }] }],
		);
		assert.equal(out.n1?.length, 1);
		assert.equal(out.n1?.[0]?.sessionId, "chat_1");
	});
});
