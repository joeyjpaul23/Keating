"use client";
import { useState } from "react";
import { createPortal } from "react-dom";
import { study } from "./study-store";
import type { LhMessage } from "@/src/core";
import {
  recordReview,
  observations,
  type Observation,
} from "@/src/core/review-evidence";
import { useEffect } from "react";
export function ReviewLog({
  session,
  messages,
}: {
  session: string;
  messages: readonly LhMessage[];
}) {
  const [rows, setRows] = useState<Observation[]>(),
    [error, setError] = useState("");
  useEffect(() => {
    const attempts = observations(messages, session);
    if (!attempts.length) return;
    void study<Observation>("reviews", (old) => {
      let next = old;
      for (const a of attempts)
        if (
          !next.some((r) => r.session === a.session && r.message === a.message)
        )
          next = recordReview(next, a);
      return next === old ? old : next.sort((a, b) => b.at - a.at);
    })
      .then((next) => setRows((prev) => (prev ? next : prev)))
      .catch((e) => setError(String(e)));
  }, [messages, session]);
  return (
    <>
      <button
        className="lh-no-drag text-xs"
        onClick={() =>
          study<Observation>("reviews")
            .then(setRows)
            .catch((e) => alert(e.message))
        }
      >
        Review
      </button>
      {rows &&
        createPortal(
          <aside className="fixed right-3 top-16 z-[9999] max-h-[78vh] w-96 max-w-[95vw] overflow-auto rounded-lg border bg-background p-4 text-sm shadow-xl">
            <button className="float-right" onClick={() => setRows(undefined)}>
              Close
            </button>
            <strong>Evidence of understanding</strong>
            <form
              className="my-4 grid gap-3"
              onSubmit={async (e) => {
                e.preventDefault();
                const form = e.currentTarget,
                  d = new FormData(form),
                  get = (k: string) => String(d.get(k)).trim(),
                  topic = get("topic");
                if (!topic || !get("reason")) return;
                const at = Date.now(),
                  result = get("result"),
                  kind = get("kind");
                try {
                  setRows(
                    await study<Observation>("reviews", (old) =>
                      recordReview(old, {
                        topic,
                        kind,
                        result,
                        session,
                        at,
                        reason: get("reason"),
                      }),
                    ),
                  );
                  form.reset();
                  setError("");
                } catch (e) {
                  setError(String(e));
                }
              }}
            >
              <input
                required
                name="topic"
                list="topics"
                placeholder="Concept"
              />
              <datalist id="topics">
                {[...new Set(rows.map((r) => r.topic))].map((t) => (
                  <option key={t}>{t}</option>
                ))}
              </datalist>
              <select name="kind" aria-label="Evidence type">
                {[
                  "Reconstruction",
                  "Boundary case",
                  "Transfer",
                  "Delayed recall",
                ].map((k) => (
                  <option key={k}>{k}</option>
                ))}
              </select>
              <select name="result" aria-label="Support needed">
                {["Independent", "Hinted", "Shown", "Unresolved"].map((k) => (
                  <option key={k}>{k}</option>
                ))}
              </select>
              <textarea
                name="reason"
                required
                defaultValue={window.getSelection()?.toString()}
                placeholder="What did you derive? What remains uncertain?"
              />
              <button className="rounded border p-2">Record attempt</button>
              {error}
            </form>
            {rows.map((r, i) => (
              <article key={r.at} className="border-t py-2">
                <a href={"/chat/" + r.session}>
                  {r.topic} · {new Date(r.at).toLocaleDateString()}
                </a>
                <p>
                  {r.kind} · {r.result} · {r.message ? "Tutor" : "Self"}
                </p>
                <p>{r.reason}</p>
                {rows.findIndex(
                  (q) => q.topic.toLowerCase() === r.topic.toLowerCase(),
                ) === i && (
                  <a
                    className="underline"
                    href={
                      "/chat/new?mode=practice&review=" +
                      encodeURIComponent(r.topic)
                    }
                  >
                    {r.due <= Date.now()
                      ? "Due now"
                      : "Review " + new Date(r.due).toLocaleDateString()}
                  </a>
                )}
              </article>
            ))}
          </aside>,
          document.body,
        )}
    </>
  );
}
