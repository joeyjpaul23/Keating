"use client";
import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { Maximize2, Minimize2, PenLine, X } from "lucide-react";
import { createPortal } from "react-dom";
import { cn } from "@/lib/utils";
import type { BoardRegion } from "@/src/core";
import { useServerEvent, useServerResync } from "./server-events";
import { study } from "./study-store";

/* The composer, question and problem docks swap places during a lecture. The
   board outlives all of them: each dock offers a button and an attach target,
   while one panel per session owns the drawing. */
type Attach = (file: File) => boolean;
const targets = new Map<HTMLElement, Attach>();
const listeners = new Set<() => void>();
let openFor: string | null = null;
/** Tutor marks the learner has not been to see. Opening the board goes there. */
let news: { session: string; focus?: BoardRegion } | null = null;
function setOpenFor(next: string | null) {
	openFor = next;
	for (const notify of listeners) notify();
}
function setNews(next: typeof news) {
	news = next;
	for (const notify of listeners) notify();
}
function subscribe(notify: () => void) {
	listeners.add(notify);
	return () => listeners.delete(notify);
}
const useOpenBoard = () => useSyncExternalStore(subscribe, () => openFor, () => null);

const useNews = () => useSyncExternalStore(subscribe, () => news, () => null);

/** Open this session's board at some marks, from a card in the lecture. */
export function showOnBoard(focus: BoardRegion) {
	const session = sessionOf(location.pathname);
	if (!session) return;
	news = { session, focus };
	setOpenFor(session);
}

/** The attach target the learner can currently see. */
function visibleTarget(): Attach | undefined {
	for (const [element, attach] of targets) {
		if (element.closest("[inert]") || element.checkVisibility?.({ visibilityProperty: true }) === false) continue;
		return attach;
	}
}

const sessionOf = (path: string) => {
	const id = path.match(/^\/chat\/([\w-]+)$/)?.[1];
	return id && id !== "new" ? id : null;
};

export function BoardButton({ attach, compact = false }: { attach: Attach; compact?: boolean }) {
	const button = useRef<HTMLButtonElement>(null);
	const [session, setSession] = useState<string | null>(null);
	const open = useOpenBoard() === session && session !== null;
	const waiting = useNews()?.session === session && session !== null && !open;
	useEffect(() => {
		if (typeof location !== "undefined") setSession(sessionOf(location.pathname));
	}, []);
	useEffect(() => {
		const element = button.current;
		if (!element) return;
		targets.set(element, attach);
		return () => void targets.delete(element);
	}, [attach, session]);
	if (!session) return null;
	return (
		<button
			ref={button}
			type="button"
			aria-label={waiting ? "Board, with new marks from the tutor" : "Board"}
			aria-expanded={open}
			title={waiting ? "The tutor added something to the board" : "Work it out on the board"}
			className={cn(
				"flex shrink-0 cursor-pointer items-center justify-center gap-2 rounded-md text-muted-foreground transition-colors hover:bg-accent hover:text-foreground",
				compact ? "size-10" : "h-9 px-2.5 font-ui text-sm",
				open && "bg-accent text-foreground",
			)}
			onClick={() => setOpenFor(open ? null : session)}
		>
			<span className="relative">
				<PenLine className="size-4" />
				{waiting && <span data-testid="board-news" aria-hidden className="absolute -top-1 -right-1 size-2 rounded-full bg-primary" />}
			</span>
			{!compact && "Use the board"}
		</button>
	);
}

/** The drawing panel. Beside the lecture on wide windows, over it on small ones. */
export function SessionBoard({ chatId }: { chatId: string }) {
	const frame = useRef<HTMLIFrameElement>(null);
	const open = useOpenBoard() === chatId;
	const [mounted, setMounted] = useState(false);
	const [full, setFull] = useState(false);
	const close = useCallback(() => setOpenFor(null), []);
	const loaded = useRef(false);
	const pending = useNews();
	/** Have the board fetch and merge the saved copy, then bring `focus` into
	 *  view. Unless the learner asked, it leaves a page being written on alone. */
	const refresh = useCallback((focus?: BoardRegion, asked = false) => {
		if (loaded.current) frame.current?.contentWindow?.postMessage({ board: "sync", focus, asked }, location.origin);
	}, []);
	const visit = useCallback(() => {
		if (openFor !== chatId || !loaded.current || news?.session !== chatId) return;
		refresh(news.focus, true);
		setNews(null);
	}, [chatId, refresh]);
	useEffect(visit, [open, pending, visit]);
	useServerEvent("board-changed", (event) => {
		if (event.chatId !== chatId) return;
		refresh(event.focus);
		if (event.focus && openFor !== chatId) setNews({ session: chatId, focus: event.focus });
	});
	useServerResync(() => refresh());
	useEffect(() => {
		if (open) setMounted(true);
	}, [open]);
	useEffect(() => () => {
		if (openFor === chatId) setOpenFor(null);
		if (news?.session === chatId) setNews(null);
	}, [chatId]);
	useEffect(() => {
		if (!open) return;
		document.documentElement.dataset.board = full ? "full" : "split";
		return () => void delete document.documentElement.dataset.board;
	}, [open, full]);
	useEffect(() => {
		if (!open) return;
		function receive(e: MessageEvent) {
			if (e.origin !== location.origin || e.source !== frame.current?.contentWindow || !(e.data?.board instanceof Blob)) return;
			const attach = visibleTarget();
			if (!attach) return alert("This question does not take an image.");
			if (!attach(new File([e.data.board], "board-" + Date.now() + ".png", { type: "image/png" })))
				return alert("Image too large. Select a smaller region.");
			const data = new FormData();
			data.set("file", e.data.board, "snapshot.png");
			const label = "Board · " + new Date().toLocaleString();
			void fetch("/api/study/import", { method: "POST", headers: { "x-study-import": "1" }, body: data })
				.then(async (res) => {
					if (!res.ok) throw Error("Could not archive board snapshot");
					const source = await res.json();
					await study("references", (rows) => [
						{
							id: crypto.randomUUID(),
							label,
							text: label + " [source " + source.id + "] " + source.path,
							path: "/chat/" + chatId,
							image: "/api/study/source/" + source.id,
						},
						...rows,
					]);
				})
				.catch((error) => alert(error.message));
			frame.current?.contentWindow?.postMessage("attached", location.origin);
			// Beside the lecture the board can stay; covering it, it must yield to the answer.
			if (full || window.innerWidth <= 1000) close();
		}
		window.addEventListener("message", receive);
		return () => window.removeEventListener("message", receive);
	}, [open, full, chatId, close]);
	if (!mounted) return null;
	return createPortal(
		<section aria-label="Board" className="k-ui k-board" data-open={open} data-full={full} inert={!open}>
			<header className="lh-no-drag">
				<span>Board</span>
				<button type="button" className="k-board-size" aria-label={full ? "Show lecture beside board" : "Expand board"} onClick={() => setFull(!full)}>
					{full ? <Minimize2 /> : <Maximize2 />}
				</button>
				<button type="button" aria-label="Close board" onClick={close}>
					<X />
				</button>
			</header>
			<iframe title="Session board" ref={frame} src={"/board/index.html?" + chatId} onLoad={() => { loaded.current = true; refresh(); visit(); }} />
		</section>,
		document.body,
	);
}
