"use client";
import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
export function SessionBoard({ attach }: { attach: (file: File) => boolean }) {
  const frame = useRef<HTMLIFrameElement>(null);
  const [path, setPath] = useState("");
  const [mounted, setMounted] = useState(false);
  const [open, setOpen] = useState(false);
  useEffect(() => {
    if (typeof location === "undefined") return;
    const match = location.pathname.match(/^\/chat\/([\w-]+)$/);
    if (match && match[1] !== "new") setPath(match[1]!);
  }, []);
  useEffect(() => {
    if (!open) return;
    function receive(e: MessageEvent) {
      if (
        e.origin !== location.origin ||
        e.source !== frame.current?.contentWindow ||
        !(e.data?.board instanceof Blob)
      )
        return;
      if (
        attach(
          new File([e.data.board], "board-" + Date.now() + ".png", {
            type: "image/png",
          }),
        )
      ) {
        frame.current?.contentWindow?.postMessage("attached", location.origin);
        setOpen(false);
      } else alert("Image too large. Select a smaller region.");
    }
    window.addEventListener("message", receive);
    return () => window.removeEventListener("message", receive);
  }, [open, attach]);
  if (!path) return null;
  return (
    <>
      <button
        type="button"
        className="rounded border px-3 py-1 text-sm"
        onClick={() => {
          setMounted(true);
          setOpen(true);
        }}
      >
        Board
      </button>
      {mounted &&
        createPortal(
          <div
            style={
              open ? undefined : { visibility: "hidden", pointerEvents: "none" }
            }
            className="fixed inset-2 z-[9999] flex flex-col rounded-xl border bg-background p-2 shadow-xl"
          >
            <button className="self-end p-2" onClick={() => setOpen(false)}>
              Close board
            </button>
            <iframe
              title="Session board"
              ref={frame}
              className="min-h-0 flex-1"
              src={"/board/index.html?" + path}
            />
          </div>,
          document.body,
        )}
    </>
  );
}
