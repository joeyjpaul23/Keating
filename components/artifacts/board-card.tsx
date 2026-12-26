"use client";

import { PenLineIcon } from "lucide-react";
import { ToolCallCard } from "@/components/artifacts/tool-call-card";
import { HostMarkdown } from "@/components/host-markdown";
import { showOnBoard } from "@/components/session-board";
import type { ArtifactPartProps, BoardMarkDetails } from "@/src/core";

/** What the tutor put on the board, as one line that opens the board there.
 *  A failed or running call keeps the quiet tool-call card. */
function isBoardMark(value: unknown): value is BoardMarkDetails {
	const v = value as Partial<BoardMarkDetails> | null | undefined;
	return typeof v?.id === "string" && typeof v.title === "string" && Array.isArray(v.region) && v.region.length === 4 && v.region.every(Number.isFinite);
}

export function BoardCard({ part }: ArtifactPartProps) {
	const mark = part.output;
	if (part.state !== "output-available" || !isBoardMark(mark)) return <ToolCallCard part={part} />;
	const what = mark.ask ? "Your turn on the board" : part.type === "tool-board_point" ? "Marked on the board" : "On the board";
	return (
		<button
			type="button"
			data-testid="board-card"
			onClick={() => showOnBoard(mark.region)}
			className="flex w-full max-w-2xl cursor-pointer items-center gap-3 rounded-lg border bg-card px-3.5 py-2.5 text-left transition-colors hover:bg-accent"
		>
			<PenLineIcon aria-hidden className="size-4 shrink-0 text-primary" />
			<div className="min-w-0 flex-1 text-sm">
				<div className="text-xs text-muted-foreground">{what}</div>
				<HostMarkdown text={mark.title} passiveLinks />
			</div>
			<span className="shrink-0 text-sm text-muted-foreground">Open</span>
		</button>
	);
}
