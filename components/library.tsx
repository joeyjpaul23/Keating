"use client";
import { createContext, useContext, useEffect, useState, useCallback, useMemo, useRef } from "react";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import Link from "next/link";
import { BookOpen, Orbit, PanelLeftClose, Plus, Settings, Dumbbell, X } from "lucide-react";
import { ActivitySection } from "./activity-dock";
import { PluginSidebarActions } from "./plugin-chrome";
import { SessionKindIcon, useKindCatalog } from "./session-kind-icon";
import { study, type Course } from "./study-store";
import { useServerEvent, useServerResync } from "./server-events";
import { LectureList, SidebarToggle, useSidebar } from "./sidebar";
import { useSettingsDialog } from "./settings/settings-dialog";
import { LhMark } from "./lh-mark";
const courseKey = (c: Course) => JSON.stringify([c.course, c.semester]);
const lecturesUrl = (c?: Course) => "/?view=lectures" + (c ? "&class=" + encodeURIComponent(courseKey(c)) : "");
function draft(c?: Course, practice = false) {
	const params = new URLSearchParams();
	if (c) {
		params.set("course", c.course);
		params.set("semester", c.semester);
	}

	if (practice) params.set("mode", "practice");
	return params.size ? "/chat/new?" + params : "/chat/new";
}

function useLibraryData() {
	const [classes, setCourses] = useState<Course[]>([]);
	const [ready, setReady] = useState(false);
	const [error, setError] = useState(false);
	const version = useRef(0);
	const path = usePathname();
	const { open } = useSidebar();
	const enabled = open || path === "/" || !!path?.startsWith("/chat/");
	const params = useSearchParams();
	const view = path === "/" ? params.get("view") : null;
	const reload = useCallback(() => {
		if (!enabled) return;
		const request = ++version.current;
		study<Course>("classes")
			.then((rows) => {
				if (request !== version.current) return;
				setCourses(rows);
				setReady(true);
				setError(false);
			})
			.catch(() => {
				if (request === version.current) setError(true);
			});
	}, [enabled, path, view]);
	useEffect(() => {
		setReady(false);
		reload();
	}, [reload]);
	useServerEvent("chats-changed", reload);
	useServerResync(reload);
	const selected = classes.find((c) => courseKey(c) === params.get("class"));
	return { classes, selected, ready, view, error, reload, setCourses };
}
const LibraryContext = createContext<ReturnType<typeof useLibraryData> | null>(null);
export function LibraryProvider({ children }: { children: React.ReactNode }) {
	return <LibraryContext.Provider value={useLibraryData()}>{children}</LibraryContext.Provider>;
}
/** The way back from a lecture to its class, while the sidebar is closed. */
export function LectureCrumb({ chatId }: { chatId: string }) {
	const course = useContext(LibraryContext)?.classes.find((c) => c.sessions.some((s) => s.path === `/chat/${chatId}`));
	if (!course) return null;
	return (
		<Link href={lecturesUrl(course)} className="k-crumb" aria-label={`Back to ${course.course}`}>
			{course.course}
		</Link>
	);
}

const lectureCount = (c: Course) => `${c.sessions.length} ${c.sessions.length === 1 ? "lecture" : "lectures"}`;

/** Classes under their semester, in saved order. */
function bySemester(classes: Course[]) {
	const terms = new Map<string, Course[]>();
	for (const c of classes) terms.set(c.semester, [...(terms.get(c.semester) ?? []), c]);
	return [...terms];
}

export function SessionsSidebar() {
	const catalog = useKindCatalog();
	const { classes, selected, view, setCourses } = useContext(LibraryContext)!;
	const { open, toggle } = useSidebar();
	const { open: settings } = useSettingsDialog();
	const router = useRouter();
	const modal = useRef<HTMLDialogElement>(null);
	const [saving, setSaving] = useState(false);
	const [message, setMessage] = useState("");
	const path = usePathname();
	const closeMobile = () => {
		if (open && window.innerWidth <= 760) toggle();
	};
	return (
		<>
			{open && <button className="k-shade" aria-label="Dismiss sidebar" onClick={toggle} />}
			<aside data-lh-panel="sidebar" className="k-ui k-side sidebar-motion" inert={!open} data-open={open}>
				<div className="k-inner">
					<div data-lh-sidebar-top="" className="k-brand lh-drag">
						<Link href="/" onClick={closeMobile}>
							<LhMark className="size-11" />
							Keating
						</Link>
						<button onClick={toggle} aria-label="Close sidebar">
							<PanelLeftClose />
						</button>
					</div>
					<nav>
						<Link href={draft(selected)} data-testid="new-session" onClick={closeMobile}>
							<Plus />
							New lecture
						</Link>
						<Link href={draft(selected, true)} data-testid="new-session-practice" onClick={closeMobile}>
							<Dumbbell /> Practice
						</Link>
						<Link href="/" onClick={closeMobile} aria-current={path === "/" && !view ? "page" : undefined}>
							<Orbit />
							Knowledge graph
						</Link>
						<Link
							href={lecturesUrl()}
							onClick={closeMobile}
							aria-current={view === "lectures" && !selected ? "page" : undefined}
						>
							<BookOpen />
							Lectures
						</Link>
					</nav>
					<PluginSidebarActions>
						{catalog.sessionKinds.map((kind) => (
							<Link
								key={kind.id}
								href={`/chat/new?kind=${encodeURIComponent(kind.id)}`}
								data-testid={`new-session-kind-${kind.id}`}
								onClick={closeMobile}
								className="flex min-w-0 items-center gap-2 py-1 text-muted-foreground hover:text-foreground"
							>
								<SessionKindIcon icon={kind.icon} className="size-4" />
								<span className="truncate">{kind.label}</span>
							</Link>
						))}
					</PluginSidebarActions>
					<div className="k-section">
						Classes
						{!!classes.length && (
							<button aria-label="Add class" onClick={() => modal.current?.showModal()}>
								<Plus />
							</button>
						)}
					</div>
					<nav className="k-classes">
						{bySemester(classes).map(([term, rows]) => (
							<div key={term} role="group" aria-label={term || "No semester"}>
								{term && <small>{term}</small>}
								{rows.map((c) => (
									<Link
										onClick={closeMobile}
										key={courseKey(c)}
										href={lecturesUrl(c)}
										aria-current={selected === c ? "page" : undefined}
									>
										<span>{c.course}</span>
										{!!c.sessions.length && <i aria-label={lectureCount(c)}>{c.sessions.length}</i>}
									</Link>
								))}
							</div>
						))}
						{!classes.length && (
							<button onClick={() => modal.current?.showModal()}>
								<Plus />
								Add class
							</button>
						)}
					</nav>
					{view !== "lectures" && <LectureList />}
					<div className="k-bottom">
						<ActivitySection />
						<nav>
							<button data-testid="settings-entry" onClick={() => settings()}>
								<Settings />
								Settings
							</button>
						</nav>
					</div>
				</div>
			</aside>
			<dialog ref={modal} className="k-ui k-dialog" onClose={() => setMessage("")}>
				<form
					onSubmit={async (e) => {
						e.preventDefault();
						const form = e.currentTarget;
						const data = new FormData(form);
						const c = {
							course: String(data.get("name")).trim(),
							semester: String(data.get("term")).trim(),
							sources: "",
							sessions: [],
						};
						if (!c.course) return;
						setSaving(true);
						try {
							const rows = await study<Course>("classes", (old) => {
								if (old.some((row) => courseKey(row) === courseKey(c))) throw Error("This class already exists.");
								return [...old, c];
							});
							setCourses(rows);
							modal.current?.close();
							form.reset();
							closeMobile();
							router.push(lecturesUrl(c));
						} catch (e) {
							setMessage(String(e));
						} finally {
							setSaving(false);
						}
					}}
				>
					<button type="button" aria-label="Close" onClick={() => modal.current?.close()}>
						<X />
					</button>
					<h2>New class</h2>
					<label>
						Class name
						<input name="name" required autoFocus />
					</label>
					<label>
						Semester (optional)
						<input name="term" />
					</label>

					{message && <p role="alert">{message}</p>}
					<button className="k-primary" disabled={saving}>
						Add class
					</button>
				</form>
			</dialog>
		</>
	);
}

export function LibraryHome({ children }: { children: React.ReactNode }) {
	const { classes, selected, ready, view, error, reload } = useContext(LibraryContext)!;
	const courseNames = useMemo(
		() => new Map(classes.flatMap((c) => c.sessions.map((s) => [s.path, c.course] as const))),
		[classes],
	);
	const coursePaths = useMemo(() => selected && new Set(selected.sessions.map((s) => s.path)), [selected]);
	if (view !== "lectures") return children;
	return (
		<main data-lh-panel="main" className="k-ui k-home">
			<header className="lh-drag">
				<SidebarToggle />
				<div className="k-heading">
					<h1>{selected?.course ?? "Lectures"}</h1>
					{selected && <p>{[selected.semester, selected.sessions.length ? lectureCount(selected) : "No lectures yet"].filter(Boolean).join(" · ")}</p>}
				</div>
				<Link href={draft(selected, true)} className="k-practice" aria-label="Practice">
					<Dumbbell />
					<span>Practice</span>
				</Link>
				<Link href={draft(selected)} className="k-primary">
					<Plus />
					New lecture
				</Link>
			</header>
			{error ? (
				<button className="m-auto" onClick={reload}>
					Couldn’t load library. Retry
				</button>
			) : !ready ? (
				<p className="m-auto">Loading…</p>
			) : selected && !selected.sessions.length ? (
				<div className="k-list k-class-empty">
					<h2>Start the first lecture</h2>
					<p>Bring a topic or the class material. The teacher begins with what you already know.</p>
					<Link href={draft(selected)}>New lecture in {selected.course}</Link>
				</div>
			) : (
				<LectureList
					key={selected ? courseKey(selected) : "all"}
					fullPage
					coursePaths={coursePaths}
					courseNames={selected ? undefined : courseNames}
				/>
			)}
		</main>
	);
}
