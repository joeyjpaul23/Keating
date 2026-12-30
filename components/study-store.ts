export async function study<T>(
  key: string,
  edit?: (rows: T[]) => T[],
): Promise<T[]> {
  const url = "/api/study/" + key;
  for (let i = 0; i < 4; i++) {
    const res = await fetch(url, { cache: "no-store" });
    if (!res.ok) throw Error("Cannot load " + key);
    const stored = await res.json();
    const rows: T[] =
      stored ?? JSON.parse(localStorage.getItem("keating-" + key) || "[]");
    if (!edit && (stored || !rows.length)) return rows;
    const next = edit ? edit(rows) : rows;
    if (edit && next === rows) return rows;
    const saved = await fetch(url, {
      method: "PUT",
      headers: {
        "Content-Type": "application/json",
        "If-Match": res.headers.get("etag")!,
      },
      body: JSON.stringify(next),
    });
    if (saved.ok) return next;
    if (saved.status !== 412) break;
  }
  throw Error("Could not save " + key + ". Reload and retry.");
}

export type Course = {
  semester: string;
  course: string;
  sources: string;
  sessions: { path: string; title: string }[];
};
