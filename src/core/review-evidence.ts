import type { LhMessage } from "./native-messages.ts";
export type Observation = {
  topic: string;
  kind: string;
  result: string;
  reason: string;
  session: string;
  at: number;
  due: number;
  message?: string;
};
export function recordReview(
  old: Observation[],
  entry: Omit<Observation, "due">,
) {
  const last = old.find(
    (r) => r.topic.toLowerCase() === entry.topic.toLowerCase(),
  );
  const days =
    entry.result === "Independent"
      ? last?.result === "Independent" && entry.at >= last.due
        ? Math.min(30, Math.round((last.due - last.at) / 86400000) * 2)
        : 3
      : 1;
  return [{ ...entry, due: entry.at + days * 86400000 }, ...old];
}
export function observations(messages: readonly LhMessage[], session: string) {
  const rows: Omit<Observation, "due">[] = [];
  for (const m of messages) {
    if (
      m.role !== "assistant" ||
      m.stopReason === "error" ||
      m.stopReason === "aborted"
    )
      continue;
    for (const p of m.content) {
      if (p.type !== "text") continue;
      const hit =
        /^Evidence · ([^·\n]{1,120}) · (Reconstruction|Boundary case|Transfer|Delayed recall) · (Independent|Hinted|Shown|Unresolved) · (.{1,600})$/m.exec(
          p.text,
        );
      if (hit) {
        rows.push({
          topic: hit[1]!.trim(),
          kind: hit[2]!,
          result: hit[3]!,
          reason: hit[4]!,
          session,
          at: m.timestamp,
          message: m.id,
        });
        break;
      }
    }
  }
  return rows;
}
