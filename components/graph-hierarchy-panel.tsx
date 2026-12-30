"use client";

import { useMemo, useState } from "react";
import {
	BookOpenIcon,
	ChevronDownIcon,
	ChevronRightIcon,
	GraduationCapIcon,
	LayersIcon,
	PencilIcon,
	XIcon,
} from "lucide-react";
import {
	buildAcademicTree,
	buildSemanticTree,
	formatTaxonomyPath,
	SEMANTIC_LEVEL_LABELS,
	type AcademicOrigin,
	type GraphNode,
	type SemanticTaxonomy,
	type SemanticTreeNode,
	type SemanticZoomLevel,
} from "@/src/core";

const ZOOM_LEVELS: readonly SemanticZoomLevel[] = [1, 2, 3, 4, 5];

/** Compact floating top-left bar (the composer owns the bottom edge) showing the 5 semantic zoom stages
 *  (Domain → Discipline → Topic → Concept group → Proposition) and the
 *  toggle for the dual Concepts / Classes hierarchy explorer. */
export function SemanticZoomBar({
	semanticActive,
	activeLevel,
	onSelectLevel,
	panelOpen,
	onTogglePanel,
}: {
	semanticActive: boolean;
	activeLevel: SemanticZoomLevel;
	onSelectLevel: (level: SemanticZoomLevel) => void;
	panelOpen: boolean;
	onTogglePanel: () => void;
}) {
	return (
		<div
			data-testid="semantic-zoom-bar"
			className="lh-no-drag absolute top-14 left-3 z-10 flex max-w-[calc(100%-1.5rem)] flex-wrap items-center gap-1.5"
		>
			<button
				type="button"
				data-testid="toggle-hierarchy-panel"
				aria-expanded={panelOpen}
				onClick={onTogglePanel}
				className={`flex h-8 items-center gap-1.5 rounded-xl border bg-card/85 px-2.5 text-xs shadow-lg backdrop-blur transition-colors hover:bg-accent ${
					panelOpen ? "text-foreground" : "text-muted-foreground hover:text-foreground"
				}`}
			>
				<LayersIcon className="size-3.5" />
				<span>Hierarchy</span>
			</button>
			{semanticActive && (
				<div
					role="group"
					aria-label="Semantic zoom level"
					className="flex items-center gap-0.5 rounded-xl border bg-card/85 p-0.5 text-[11px] shadow-lg backdrop-blur"
				>
					{ZOOM_LEVELS.map((level) => {
						const active = activeLevel === level;
						return (
							<button
								key={level}
								type="button"
								data-testid={`semantic-zoom-${level}`}
								aria-pressed={active}
								onClick={() => onSelectLevel(level)}
								className={`rounded-lg px-2 py-1 transition-colors ${
									active
										? "bg-accent font-medium text-foreground"
										: "text-muted-foreground hover:bg-accent/50 hover:text-foreground"
								}`}
							>
								{SEMANTIC_LEVEL_LABELS[level]}
							</button>
						);
					})}
				</div>
			)}
		</div>
	);
}

/** Dual-view hierarchy explorer:
 *  - Concepts tab: Domain → Discipline → Topic → Concept group → Proposition
 *  - Classes tab:  Semester → Class → Session → Proposition
 *  Both paths focus and select the exact same underlying knowledge node. */
export function GraphHierarchyPanel({
	propositions,
	nodeAcademics,
	onFocusNodes,
	onSelectNode,
	onClose,
}: {
	propositions: ReadonlyArray<GraphNode>;
	nodeAcademics?: Readonly<Record<string, AcademicOrigin[]>>;
	onFocusNodes: (nodeIds: ReadonlyArray<string>) => void;
	onSelectNode: (nodeId: string) => void;
	onClose: () => void;
}) {
	const [tab, setTab] = useState<"concepts" | "classes">("concepts");
	const [expanded, setExpanded] = useState<ReadonlySet<string>>(() => new Set());

	const semanticTree = useMemo(() => buildSemanticTree(propositions), [propositions]);
	const academicTree = useMemo(
		() => buildAcademicTree(propositions, nodeAcademics),
		[propositions, nodeAcademics],
	);

	const toggle = (key: string) => {
		setExpanded((prev) => {
			const next = new Set(prev);
			if (next.has(key)) next.delete(key);
			else next.add(key);
			return next;
		});
	};

	const renderSemanticBranch = (branch: SemanticTreeNode, depth: number) => {
		const open = expanded.has(branch.id);
		const hasBody = branch.children.length > 0 || branch.propositions.length > 0;
		return (
			<div key={branch.id} className="select-none">
				<div
					className="group flex items-center gap-1 rounded-lg px-1.5 py-1 text-xs hover:bg-accent/60"
					style={{ paddingLeft: `${depth * 12 + 6}px` }}
				>
					<button
						type="button"
						aria-label={open ? `Collapse ${branch.label}` : `Expand ${branch.label}`}
						onClick={() => toggle(branch.id)}
						className="flex size-4 shrink-0 items-center justify-center text-muted-foreground hover:text-foreground"
					>
						{hasBody ? (
							open ? <ChevronDownIcon className="size-3" /> : <ChevronRightIcon className="size-3" />
						) : null}
					</button>
					<button
						type="button"
						onClick={() => {
							if (!open) toggle(branch.id);
							onFocusNodes(branch.allNodeIds);
						}}
						className="min-w-0 flex-1 truncate text-left font-medium text-foreground/90 hover:text-foreground"
						title={`${SEMANTIC_LEVEL_LABELS[branch.level]}: ${branch.path.join(" › ")}`}
					>
						{branch.label}
					</button>
					<span className="shrink-0 text-[10px] tabular-nums text-muted-foreground">
						{branch.allNodeIds.length}
					</span>
				</div>
				{open && (
					<div>
						{branch.children.map((child) => renderSemanticBranch(child, depth + 1))}
						{branch.propositions.map((prop) => (
							<button
								key={prop.id}
								type="button"
								onClick={() => onSelectNode(prop.id)}
								className="flex w-full items-center gap-1.5 rounded-lg py-1 pr-2 text-left text-xs text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
								style={{ paddingLeft: `${(depth + 1) * 12 + 20}px` }}
							>
								<span className="size-1.5 shrink-0 rounded-full bg-foreground/50" />
								<span className="min-w-0 flex-1 truncate">{prop.name}</span>
							</button>
						))}
					</div>
				)}
			</div>
		);
	};

	return (
		<aside
			data-testid="graph-hierarchy-panel"
			aria-label="Knowledge hierarchy"
			className="lh-no-drag absolute bottom-48 left-3 top-24 z-10 flex w-72 max-w-[calc(100%-1.5rem)] flex-col rounded-xl border bg-card/90 shadow-xl backdrop-blur"
		>
			<div className="flex items-center justify-between gap-2 border-b px-2.5 py-2">
				<div role="tablist" className="flex items-center gap-1 rounded-lg bg-muted/50 p-0.5 text-[11px]">
					<button
						type="button"
						role="tab"
						aria-selected={tab === "concepts"}
						onClick={() => setTab("concepts")}
						className={`flex items-center gap-1 rounded-md px-2 py-1 transition-colors ${
							tab === "concepts"
								? "bg-card font-medium text-foreground shadow-xs"
								: "text-muted-foreground hover:text-foreground"
						}`}
					>
						<BookOpenIcon className="size-3" />
						Concepts
					</button>
					<button
						type="button"
						role="tab"
						aria-selected={tab === "classes"}
						onClick={() => setTab("classes")}
						className={`flex items-center gap-1 rounded-md px-2 py-1 transition-colors ${
							tab === "classes"
								? "bg-card font-medium text-foreground shadow-xs"
								: "text-muted-foreground hover:text-foreground"
						}`}
					>
						<GraduationCapIcon className="size-3" />
						Classes
					</button>
				</div>
				<button
					type="button"
					aria-label="Close hierarchy panel"
					onClick={onClose}
					className="flex size-6 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
				>
					<XIcon className="size-3.5" />
				</button>
			</div>

			<div className="min-h-0 flex-1 overflow-y-auto p-2">
				{tab === "concepts" ? (
					semanticTree.roots.length === 0 && semanticTree.uncategorized.length === 0 ? (
						<p className="px-2 py-4 text-xs text-muted-foreground">No propositions yet.</p>
					) : (
						<div className="flex flex-col gap-0.5">
							{semanticTree.roots.map((root) => renderSemanticBranch(root, 0))}
							{semanticTree.uncategorized.length > 0 && (
								<div className="mt-2 border-t pt-2">
									<div className="px-2 pb-1 text-[10px] font-medium uppercase tracking-wide text-muted-foreground">
										Uncategorized ({semanticTree.uncategorized.length})
									</div>
									{semanticTree.uncategorized.map((prop) => (
										<button
											key={prop.id}
											type="button"
											onClick={() => onSelectNode(prop.id)}
											className="flex w-full items-center gap-1.5 rounded-lg px-2 py-1 text-left text-xs text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
										>
											<span className="size-1.5 shrink-0 rounded-full bg-muted-foreground/50" />
											<span className="min-w-0 flex-1 truncate">{prop.name}</span>
										</button>
									))}
								</div>
							)}
						</div>
					)
				) : academicTree.length === 0 ? (
					<div className="px-2 py-4 text-xs text-muted-foreground">
						<p>No class-linked concepts yet.</p>
						<p className="mt-1 text-[11px] opacity-80">
							Start a session inside a class to see Semester › Class › Session paths alongside your conceptual graph.
						</p>
					</div>
				) : (
					<div className="flex flex-col gap-1">
						{academicTree.map((sem) => {
							const semKey = `sem:${sem.semester}`;
							const semOpen = expanded.has(semKey);
							return (
								<div key={semKey} className="select-none">
									<div className="flex items-center gap-1 rounded-lg px-1.5 py-1 text-xs hover:bg-accent/60">
										<button
											type="button"
											onClick={() => toggle(semKey)}
											className="flex size-4 shrink-0 items-center justify-center text-muted-foreground"
										>
											{semOpen ? <ChevronDownIcon className="size-3" /> : <ChevronRightIcon className="size-3" />}
										</button>
										<button
											type="button"
											onClick={() => {
												if (!semOpen) toggle(semKey);
												onFocusNodes(sem.allNodeIds);
											}}
											className="min-w-0 flex-1 truncate text-left font-medium text-foreground/90"
										>
											{sem.semester}
										</button>
										<span className="shrink-0 text-[10px] tabular-nums text-muted-foreground">
											{sem.allNodeIds.length}
										</span>
									</div>
									{semOpen &&
										sem.courses.map((course) => {
											const courseKey = `${semKey}/${course.course}`;
											const courseOpen = expanded.has(courseKey);
											return (
												<div key={courseKey}>
													<div
														className="flex items-center gap-1 rounded-lg px-1.5 py-1 text-xs hover:bg-accent/60"
														style={{ paddingLeft: "18px" }}
													>
														<button
															type="button"
															onClick={() => toggle(courseKey)}
															className="flex size-4 shrink-0 items-center justify-center text-muted-foreground"
														>
															{courseOpen ? (
																<ChevronDownIcon className="size-3" />
															) : (
																<ChevronRightIcon className="size-3" />
															)}
														</button>
														<button
															type="button"
															onClick={() => {
																if (!courseOpen) toggle(courseKey);
																onFocusNodes(course.allNodeIds);
															}}
															className="min-w-0 flex-1 truncate text-left font-medium text-foreground/85"
														>
															{course.course}
														</button>
														<span className="shrink-0 text-[10px] tabular-nums text-muted-foreground">
															{course.allNodeIds.length}
														</span>
													</div>
													{courseOpen &&
														course.sessions.map((session) => {
															const sessKey = `${courseKey}/${session.sessionId}`;
															const sessOpen = expanded.has(sessKey);
															return (
																<div key={sessKey}>
																	<div
																		className="flex items-center gap-1 rounded-lg px-1.5 py-1 text-xs hover:bg-accent/60"
																		style={{ paddingLeft: "30px" }}
																	>
																		<button
																			type="button"
																			onClick={() => toggle(sessKey)}
																			className="flex size-4 shrink-0 items-center justify-center text-muted-foreground"
																		>
																			{sessOpen ? (
																				<ChevronDownIcon className="size-3" />
																			) : (
																				<ChevronRightIcon className="size-3" />
																			)}
																		</button>
																		<button
																			type="button"
																			onClick={() => {
																				if (!sessOpen) toggle(sessKey);
																				onFocusNodes(session.propositions.map((p) => p.id));
																			}}
																			className="min-w-0 flex-1 truncate text-left text-muted-foreground hover:text-foreground"
																		>
																			{session.title}
																		</button>
																		<span className="shrink-0 text-[10px] tabular-nums text-muted-foreground">
																			{session.propositions.length}
																		</span>
																	</div>
																	{sessOpen &&
																		session.propositions.map((prop) => (
																			<button
																				key={prop.id}
																				type="button"
																				onClick={() => onSelectNode(prop.id)}
																				className="flex w-full items-center gap-1.5 rounded-lg py-1 pr-2 text-left text-xs text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
																				style={{ paddingLeft: "50px" }}
																			>
																				<span className="size-1.5 shrink-0 rounded-full bg-foreground/50" />
																				<span className="min-w-0 flex-1 truncate">{prop.name}</span>
																			</button>
																		))}
																</div>
															);
														})}
												</div>
											);
										})}
								</div>
							);
						})}
					</div>
				)}
			</div>
		</aside>
	);
}

/** Semantic breadcrumb + inline editor on the selected node detail card. */
export function NodeTaxonomySection({
	nodeId,
	taxonomy,
	onSaved,
}: {
	nodeId: string;
	taxonomy?: SemanticTaxonomy;
	onSaved: (next: SemanticTaxonomy | undefined) => void;
}) {
	const [editing, setEditing] = useState(false);
	const [domain, setDomain] = useState(taxonomy?.domain ?? "");
	const [discipline, setDiscipline] = useState(taxonomy?.discipline ?? "");
	const [topic, setTopic] = useState(taxonomy?.topic ?? "");
	const [conceptGroup, setConceptGroup] = useState(taxonomy?.conceptGroup ?? "");
	const [saving, setSaving] = useState(false);
	const [error, setError] = useState<string | null>(null);

	const startEdit = () => {
		setDomain(taxonomy?.domain ?? "");
		setDiscipline(taxonomy?.discipline ?? "");
		setTopic(taxonomy?.topic ?? "");
		setConceptGroup(taxonomy?.conceptGroup ?? "");
		setError(null);
		setEditing(true);
	};

	const save = async (e: React.FormEvent) => {
		e.preventDefault();
		setSaving(true);
		setError(null);
		const payload: SemanticTaxonomy | null = domain.trim()
			? {
					domain: domain.trim(),
					...(discipline.trim() ? { discipline: discipline.trim() } : {}),
					...(topic.trim() ? { topic: topic.trim() } : {}),
					...(conceptGroup.trim() ? { conceptGroup: conceptGroup.trim() } : {}),
				}
			: null;
		try {
			const res = await fetch(`/api/graph/nodes/${encodeURIComponent(nodeId)}/taxonomy`, {
				method: "PUT",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ taxonomy: payload }),
			});
			const data = (await res.json()) as { taxonomy?: SemanticTaxonomy | null; error?: string; graphRevision?: number };
			if (!res.ok) {
				setError(data.error ?? "Could not save category");
				return;
			}
			onSaved(data.taxonomy ?? undefined);
			setEditing(false);
			window.dispatchEvent(new CustomEvent("lh:graph-revision", { detail: { graphRevision: data.graphRevision } }));
		} catch {
			setError("Could not reach server");
		} finally {
			setSaving(false);
		}
	};

	if (editing) {
		return (
			<form onSubmit={save} className="mb-2.5 flex flex-col gap-1.5 rounded-lg border bg-background/70 p-2 text-[11px]">
				<input
					value={domain}
					onChange={(e) => setDomain(e.target.value)}
					placeholder="Domain (e.g. Mathematics)"
					aria-label="Domain"
					className="h-6 rounded border bg-background px-1.5 text-xs outline-none focus:border-ring"
					autoFocus
				/>
				<input
					value={discipline}
					onChange={(e) => setDiscipline(e.target.value)}
					placeholder="Discipline (e.g. Calculus)"
					aria-label="Discipline"
					disabled={!domain.trim()}
					className="h-6 rounded border bg-background px-1.5 text-xs outline-none focus:border-ring disabled:opacity-40"
				/>
				<input
					value={topic}
					onChange={(e) => setTopic(e.target.value)}
					placeholder="Topic (e.g. Differential Calculus)"
					aria-label="Topic"
					disabled={!discipline.trim()}
					className="h-6 rounded border bg-background px-1.5 text-xs outline-none focus:border-ring disabled:opacity-40"
				/>
				<input
					value={conceptGroup}
					onChange={(e) => setConceptGroup(e.target.value)}
					placeholder="Concept group (e.g. Differentiation Rules)"
					aria-label="Concept group"
					disabled={!topic.trim()}
					className="h-6 rounded border bg-background px-1.5 text-xs outline-none focus:border-ring disabled:opacity-40"
				/>
				{error && <p className="text-[11px] text-destructive">{error}</p>}
				<div className="flex items-center justify-end gap-1.5 pt-0.5">
					<button
						type="button"
						onClick={() => setEditing(false)}
						className="rounded px-2 py-0.5 text-muted-foreground hover:bg-accent hover:text-foreground"
					>
						Cancel
					</button>
					<button
						type="submit"
						disabled={saving}
						className="rounded bg-foreground px-2 py-0.5 font-medium text-background disabled:opacity-50"
					>
						{saving ? "Saving…" : "Save"}
					</button>
				</div>
			</form>
		);
	}

	const breadcrumb = formatTaxonomyPath(taxonomy);
	return (
		<div className="mb-1.5 flex items-start justify-between gap-2">
			<div className="min-w-0 text-[11px] leading-snug text-muted-foreground">
				{breadcrumb || <span className="italic opacity-70">Uncategorized</span>}
			</div>
			<button
				type="button"
				onClick={startEdit}
				aria-label={breadcrumb ? "Edit semantic category" : "Set semantic category"}
				className="flex shrink-0 items-center gap-1 rounded px-1 py-0.5 text-[10px] text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
			>
				<PencilIcon className="size-2.5" />
				<span>{breadcrumb ? "Edit" : "Categorize"}</span>
			</button>
		</div>
	);
}
