import { setGraphNodeTaxonomy } from "@/src/server";
import { isSemanticTaxonomy } from "@/src/core";

/**
 * PUT /api/graph/nodes/[id]/taxonomy — update or clear one proposition node's
 * semantic hierarchy placement (Domain → Discipline → Topic → Concept group).
 */
export async function PUT(req: Request, { params }: { params: Promise<{ id: string }> }) {
	let body: unknown;
	try {
		body = await req.json();
	} catch {
		return Response.json({ error: "Invalid JSON body" }, { status: 400 });
	}
	if (typeof body !== "object" || body === null) {
		return Response.json({ error: "Expected JSON object" }, { status: 400 });
	}
	const raw = (body as { taxonomy?: unknown }).taxonomy;
	// Only an explicit null clears the category: a malformed body must not.
	if (raw !== null && !isSemanticTaxonomy(raw)) {
		return Response.json({ error: "taxonomy must be null or an object with a domain" }, { status: 400 });
	}
	const { id } = await params;
	const outcome = setGraphNodeTaxonomy(id, raw);
	if (!outcome.ok) {
		return Response.json({ error: outcome.error, code: outcome.code }, { status: outcome.status });
	}
	return Response.json({
		taxonomy: outcome.taxonomy ?? null,
		graphRevision: outcome.graphRevision,
	});
}
