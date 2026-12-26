"use client";
import { useState } from "react";
export function SourceImport({ append }: { append: (line: string) => void }) {
  const [url, setUrl] = useState(""),
    [status, setStatus] = useState(""),
    [busy, setBusy] = useState(false);
  async function load(files: (File | string)[]) {
    setBusy(true);
    const errors: string[] = [];
    let count = 0;
    for (const f of files) {
      const name = typeof f === "string" ? f : f.webkitRelativePath || f.name;
      if (
        name.split("/").some((p) => p.startsWith(".") || p === "node_modules")
      )
        continue;
      setStatus("Importing " + name);
      const data = new FormData();
      if (typeof f === "string") data.set("url", f);
      else data.set("file", f);
      try {
        const res = await fetch("/api/study/import", {
          method: "POST",
          headers: { "x-study-import": "1" },
          body: data,
        });
        const r = await res.json();
        if (!res.ok) throw Error(r.error);
        append(name + " [source " + r.id + "] " + r.path);
        count++;
      } catch (e) {
        errors.push(name + " — " + String(e));
      }
    }
    setStatus([count + " imported", ...errors].join("\n"));
    setBusy(false);
  }
  return (
    <fieldset disabled={busy} className="grid gap-2 text-xs">
      <label>
        Files{" "}
        <input
          multiple
          type="file"
          onChange={(e) => void load(Array.from(e.target.files ?? []))}
        />
      </label>
      <label>
        Folder{" "}
        <input
          type="file"
          multiple
          ref={(el) => {
            el?.setAttribute("webkitdirectory", "");
          }}
          onChange={(e) => void load(Array.from(e.target.files ?? []))}
        />
      </label>
      <input
        type="url"
        placeholder="HTTPS webpage or YouTube link"
        value={url}
        onChange={(e) => setUrl(e.target.value)}
      />
      <button type="button" disabled={!url} onClick={() => void load([url])}>
        Import link
      </button>
      <p role="status" className="whitespace-pre-wrap">
        {status}
      </p>
    </fieldset>
  );
}
