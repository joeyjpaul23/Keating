"use client";
import { useEffect, useRef, useState } from "react";
import { study } from "./study-store";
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
        const data = new FormData();
        data.set("file", e.data.board, "snapshot.png");
        const label = "Board · " + new Date().toLocaleString();
        void fetch("/api/study/import", {
          method: "POST",
          headers: { "x-study-import": "1" },
          body: data,
        })
          .then(async (res) => {
            if (!res.ok) throw Error("Could not archive board snapshot");
            const source = await res.json();
            await study("references", (rows) => [
              {
                id: crypto.randomUUID(),
                label,
                text: label + " [source " + source.id + "] " + source.path,
                path: "/chat/" + path,
                image: "/api/study/source/" + source.id,
              },
              ...rows,
            ]);
          })
          .catch((e) => alert(e.message));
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
