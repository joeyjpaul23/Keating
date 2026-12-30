"use client";
import { useEffect, useState, type RefObject } from "react";
import { createPortal } from "react-dom";
import { study } from "./study-store";
type Ref = {
  id?: string;
  text: string;
  path: string;
  label: string;
  image?: string;
  source?: string;
  anchor?: string;
};
export function References({
  scope,
  insert,
}: {
  scope: RefObject<HTMLDivElement | null>;
  insert: (text: string) => void;
}) {
  const [refs, setRefs] = useState<Ref[]>([]),
    [peek, setPeek] = useState<Ref>(),
    [open, setOpen] = useState(false),
    [pinned, setPinned] = useState(false);
  function show(r: Ref) {
    setPeek(r);
    setPinned(true);
    setOpen(true);
  }
  function save(r: Ref) {
    const ref = { ...r, id: crypto.randomUUID() };
    study<Ref>("references", (rows) => [ref, ...rows])
      .then((rows) => {
        setRefs(rows);
        show(ref);
      })
      .catch((e) => alert(e.message));
  }
  useEffect(() => {
    if (typeof location === "undefined") return;
    void study<Ref>("references").then(setRefs).catch(console.error);
    function preview(e: Event) {
      const code = String((e as CustomEvent).detail),
        [kind, id, page] = code.split(" ");
      if (!id) return;
      if (
        kind === "video" &&
        /^[\w-]{11}$/.test(id) &&
        page &&
        /^\d+$/.test(page)
      )
        show({
          text: code,
          label: "Video · " + page + "s",
          path: location.pathname,
          source:
            "https://www.youtube-nocookie.com/embed/" + id + "?start=" + page,
        });
      if (kind === "source" && /^[a-f0-9-]{36}$/.test(id))
        show({
          text: code,
          label: code,
          path: location.pathname,
          source:
            "/api/study/source/" + id + (page ? "#page=" + Number(page) : ""),
        });
      if (kind === "ref")
        void study<Ref>("references").then((rows) => {
          const found = rows.find((r) => r.id === id);
          if (found) show(found);
          else alert("Reference unavailable");
        });
      if (kind === "claim")
        void fetch("/api/graph")
          .then((r) => r.json())
          .then((g) => {
            const n = g.propositions.find((n: { id: string }) => n.id === id);
            if (n) show({ text: n.statement, label: n.name, path: "/" });
          });
    }
    function selected(e: MouseEvent) {
      if (
        !e.altKey ||
        !(e.target instanceof Element) ||
        !scope.current?.contains(e.target)
      )
        return;
      const item =
        e.target.closest(".katex") ?? e.target.closest("img,svg,math,canvas");
      if (!item) return;
      e.preventDefault();
      e.stopPropagation();
      const equation = item
        .closest(".katex,math")
        ?.querySelector("annotation")?.textContent;
      if (equation)
        return save({
          text: equation,
          path: location.pathname,
          label: "Equation",
        });
      const rect = item.getBoundingClientRect(),
        canvas = document.createElement("canvas");
      canvas.width = Math.min(1800, Math.ceil(rect.width * 2));
      canvas.height = Math.ceil((canvas.width * rect.height) / rect.width);
      const image = new Image();
      image.onload = () => {
        try {
          canvas
            .getContext("2d")!
            .drawImage(image, 0, 0, canvas.width, canvas.height);
          save({
            text: "Figure",
            label: "Figure",
            path: location.pathname,
            image: canvas.toDataURL(),
          });
        } catch {
          alert("Image unavailable");
        }
      };
      image.src =
        item instanceof HTMLImageElement
          ? item.src
          : item instanceof HTMLCanvasElement
            ? item.toDataURL()
            : "data:image/svg+xml;charset=utf-8," +
              encodeURIComponent(new XMLSerializer().serializeToString(item));
    }
    window.addEventListener("study-preview", preview);
    document.addEventListener("click", selected, true);
    return () => {
      window.removeEventListener("study-preview", preview);
      document.removeEventListener("click", selected, true);
    };
  }, [scope]);
  function capture() {
    const sel = window.getSelection();
    if (!sel?.toString().trim() || !scope.current?.contains(sel.anchorNode)) {
      setOpen(true);
      void study<Ref>("references").then(setRefs);
      return;
    }
    const text = sel.toString().trim(),
      anchor = sel.anchorNode?.parentElement?.closest(
        "[data-source-message-id]",
      )?.id;
    save({ text, label: text.slice(0, 52), path: location.pathname, anchor });
  }
  return (
    <>
      <button
        className="lh-no-drag text-xs"
        onMouseDown={(e) => e.preventDefault()}
        onClick={capture}
      >
        References
      </button>
      {open &&
        createPortal(
          <aside className="fixed right-3 top-16 z-[9998] max-h-[75vh] w-[28rem] max-w-[95vw] overflow-auto rounded-xl border bg-background p-4 text-sm shadow-lg">
            <button className="float-right" onClick={() => setOpen(false)}>
              Close
            </button>
            <strong>References</strong>
            <p>
              Select a passage and press References, or Alt-click an equation or
              figure.
            </p>
            <form
              className="my-2 flex gap-2"
              onSubmit={(e) => {
                e.preventDefault();
                const value = String(
                  new FormData(e.currentTarget).get("target"),
                ).trim();
                const video = value.match(
                  /^https:\/\/(?:www\.)?(?:youtube\.com\/watch\?v=|youtu\.be\/)([\w-]{11}).*?[?&]t=(\d+)/,
                );
                if (video)
                  return save({
                    label: "Video · " + video[2] + "s",
                    text: value,
                    path: location.pathname,
                    source:
                      "https://www.youtube-nocookie.com/embed/" +
                      video[1] +
                      "?start=" +
                      video[2],
                  });
                if (/^(source [a-f0-9-]{36}( \d+)?|claim [\w-]+)$/.test(value))
                  window.dispatchEvent(
                    new CustomEvent("study-preview", { detail: value }),
                  );
                else
                  alert(
                    "Use source ID page, claim ID or a YouTube URL with &t=seconds",
                  );
              }}
            >
              <input
                name="target"
                placeholder="source ID page · claim ID · video URL"
              />
              <button>Preview</button>
            </form>
            {peek && (
              <section className="space-y-2 border-y py-3">
                <blockquote className="whitespace-pre-wrap">
                  {peek.text}
                </blockquote>
                {peek.image && <img src={peek.image} alt={peek.label} />}
                {peek.source && (
                  <iframe
                    title="Source preview"
                    src={peek.source}
                    className="h-72 w-full"
                    sandbox={
                      peek.source.startsWith("https:")
                        ? "allow-scripts allow-same-origin"
                        : undefined
                    }
                  />
                )}
                <div className="flex flex-wrap gap-3">
                  <button onClick={() => setPinned(!pinned)}>
                    {pinned ? "Unpin" : "Pin"}
                  </button>
                  <button
                    onClick={() =>
                      insert(
                        "“" +
                          peek.text +
                          "” " +
                          (peek.id ? "**ref " + peek.id + "**" : "") +
                          " (" +
                          peek.path +
                          ")",
                      )
                    }
                  >
                    Cite
                  </button>
                  <a href={peek.path + (peek.anchor ? "#" + peek.anchor : "")}>
                    Source session
                  </a>
                  {peek.id ? (
                    <button
                      onClick={() =>
                        study<Ref>("references", (rows) =>
                          rows.filter((r) => r.id !== peek.id),
                        ).then((rows) => {
                          setRefs(rows);
                          setPeek(undefined);
                          setPinned(false);
                        })
                      }
                    >
                      Remove
                    </button>
                  ) : (
                    <button onClick={() => save(peek)}>Save</button>
                  )}
                </div>
              </section>
            )}
            {refs.map((r, i) => (
              <button
                key={r.id ?? i}
                className="block w-full truncate border-b py-2 text-left"
                onMouseEnter={() => {
                  if (!pinned) setPeek(r);
                }}
                onClick={() => show(r)}
              >
                {r.label}
              </button>
            ))}
          </aside>,
          document.body,
        )}
    </>
  );
}
