import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ingest, page, youtubeID } from "../src/server/study-import.ts";
import { observations, recordReview } from "../src/core/review-evidence.ts";
import type { LhMessage } from "../src/core/native-messages.ts";
test("ignore self-report as tutor evidence, schedule delayed independent work separately", () => {
  const assistant = {
    role: "assistant",
    timestamp: 100,
    id: "a",
    content: [
      {
        type: "text",
        text: "Evidence · calculus · Transfer · Independent · derived the rule",
      },
    ],
  };
  const rows = observations(
    [
      assistant,
      { ...assistant, role: "user" },
      { ...assistant, stopReason: "error" },
    ] as LhMessage[],
    "session",
  );
  assert.equal(rows.length, 1);
  const first = recordReview([], rows[0]!)[0]!;
  const later = recordReview([first], { ...first, at: first.due })[0]!;
  assert.equal(later.due - later.at, 6 * 86400000);
  const hinted = recordReview([later], {
    ...later,
    at: later.due,
    result: "Hinted",
  })[0]!;
  assert.equal(hinted.due - hinted.at, 86400000);
});
test("source import preserves text and removes HTML scripts", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "study-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  for (const [name, body] of [
    ["draft.md", "math"],
    ["index.html", "<p>math</p><script>hidden</script>"],
  ]) {
    const saved = await ingest(new File([body!], name!), "", dir);
    assert.equal(await readFile(saved.path, "utf8"), "math");
  }
  await assert.rejects(ingest(new File(["test"], "file.exe"), "", dir));
});
test("public web imports reject local addresses and identify YouTube ids", async () => {
  await assert.rejects(page(new URL("https://127.0.0.1/")));
  assert.equal(
    youtubeID(new URL("https://youtu.be/nfTDljFG2g0?t=11")),
    "nfTDljFG2g0",
  );
});
