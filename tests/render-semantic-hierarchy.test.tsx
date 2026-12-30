import React from "react";
(globalThis as Record<string, unknown>).React = React;

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import {
	GraphHierarchyPanel,
	NodeTaxonomySection,
	SemanticZoomBar,
} from "../components/graph-hierarchy-panel.tsx";
import type { GraphNode } from "../src/core/index.ts";

describe("semantic hierarchy UI components (SSR)", () => {
	it("SemanticZoomBar renders all 5 semantic zoom stages when active", () => {
		const html = renderToStaticMarkup(
			<SemanticZoomBar
				semanticActive
				activeLevel={3}
				onSelectLevel={() => {}}
				panelOpen={false}
				onTogglePanel={() => {}}
			/>,
		);
		for (const label of ["Domain", "Discipline", "Topic", "Concept group", "Proposition"]) {
			assert.ok(html.includes(label), `expected zoom pill ${label}`);
		}
		assert.ok(html.includes('data-testid="semantic-zoom-3"'));
		assert.ok(html.includes('aria-pressed="true"'));
	});

	it("GraphHierarchyPanel renders Concepts and Classes tabs with semantic roots", () => {
		const propositions: GraphNode[] = [
			{
				id: "n_chain",
				name: "Chain Rule",
				statement: "The derivative of a composition is the product of derivatives.",
				aliases: [],
				taxonomy: {
					domain: "Mathematics",
					discipline: "Calculus",
					topic: "Differential Calculus",
					conceptGroup: "Differentiation Rules",
				},
				createdAt: "2026-12-25T00:00:00.000Z",
				provenance: [{ chatId: "chat_calc", messageId: "m1" }],
			},
		];
		const html = renderToStaticMarkup(
			<GraphHierarchyPanel
				propositions={propositions}
				nodeAcademics={{
					n_chain: [
						{
							semester: "Fall 2026",
							course: "MATH 241",
							sessionId: "chat_calc",
							sessionTitle: "Lecture 04",
							sessionPath: "/chat/chat_calc",
						},
					],
				}}
				onFocusNodes={() => {}}
				onSelectNode={() => {}}
				onClose={() => {}}
			/>,
		);
		assert.ok(html.includes("Concepts"));
		assert.ok(html.includes("Classes"));
		assert.ok(html.includes("Mathematics"));
	});

	it("NodeTaxonomySection renders semantic breadcrumb and edit trigger", () => {
		const html = renderToStaticMarkup(
			<NodeTaxonomySection
				nodeId="n_chain"
				taxonomy={{
					domain: "Mathematics",
					discipline: "Calculus",
					topic: "Differential Calculus",
					conceptGroup: "Differentiation Rules",
				}}
				onSaved={() => {}}
			/>,
		);
		assert.ok(html.includes("Mathematics › Calculus › Differential Calculus › Differentiation Rules"));
		assert.ok(html.includes("Edit"));
	});
});
