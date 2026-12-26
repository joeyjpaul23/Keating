"use client";
import { useEffect, useState, type RefObject } from "react";
import { createPortal } from "react-dom";
type Ref = { text: string; path: string; label: string };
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
  useEffect(() => {
    try {
      setRefs(JSON.parse(localStorage.getItem("keating-references") || "[]"));
    } catch {}
  }, []);
  function update(next: Ref[]) {
    setRefs(next);
    localStorage.setItem("keating-references", JSON.stringify(next));
  }
  function capture() {
    const sel = window.getSelection();
    if (!sel?.toString().trim() || !scope.current?.contains(sel.anchorNode))
      return setOpen(true);
    const text = sel.toString().trim(),
      ref = { text, path: location.pathname, label: text.slice(0, 52) };
    update([ref, ...refs]);
    setPeek(ref);
    setOpen(true);
  }
  return (
    <>
      <button
        className="lh-no-drag text-xs"
        title="Select a transcript passage to save it, or open saved references"
        onMouseDown={(e) => e.preventDefault()}
        onClick={capture}
      >
        References
      </button>
      {open &&
        createPortal(
          <aside
            className="fixed right-3 top-16 z-[9998] max-h-[65vh] w-80 max-w-[90vw] overflow-auto rounded-xl border bg-background p-4 text-sm shadow-lg"
            onMouseLeave={() => {
              if (!pinned) setPeek(undefined);
            }}
          >
            <button className="float-right" onClick={() => setOpen(false)}>
              Close
            </button>
            <strong>References</strong>
            {!refs.length && (
              <p>Select a passage in the lesson, then press References.</p>
            )}
            {refs.map((r, i) => (
              <button
                key={i}
                className="block w-full truncate border-b py-2 text-left"
                onMouseEnter={() => {
                  if (!pinned) setPeek(r);
                }}
                onClick={() => {
                  setPeek(r);
                  setPinned(true);
                }}
              >
                {r.label}
              </button>
            ))}
            {peek && (
              <div className="space-y-3 pt-3">
                <blockquote className="whitespace-pre-wrap">
                  {peek.text}
                </blockquote>
                <div className="flex flex-wrap gap-3">
                  <button onClick={() => setPinned(!pinned)}>
                    {pinned ? "Unpin" : "Pin"}
                  </button>
                  <button
                    onClick={() =>
                      insert("“" + peek.text + "” (" + peek.path + ")")
                    }
                  >
                    Cite
                  </button>
                  <a href={peek.path}>Source session</a>
                  <button
                    onClick={() => {
                      update(refs.filter((r) => r !== peek));
                      setPeek(undefined);
                      setPinned(false);
                    }}
                  >
                    Remove
                  </button>
                </div>
              </div>
            )}
          </aside>,
          document.body,
        )}
    </>
  );
}
