/** The learner's study records (data/study/<key>.json): class lists,
 *  references, reviews and session boards, as opaque JSON text with a
 *  content tag for optimistic writes. */
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { PATHS } from "../../config.ts";
import { writeFileAtomicSync } from "./atomic-write.ts";

const DIR = join(/* turbopackIgnore: true */ PATHS.data, "study");
/** The request limit for one record, and so for one board. */
export const MAX_STUDY_BYTES = 16 * 1024 * 1024;

export function studyFile(key: string): string | null {
	return /^(classes|references|reviews|board-[\w-]{1,128})$/.test(key) ? join(/* turbopackIgnore: true */ DIR, key + ".json") : null;
}

/** The stored text, or "null" before the first write. */
export function readStudy(file: string): string {
	return existsSync(file) ? readFileSync(file, "utf8") : "null";
}

export function writeStudy(file: string, raw: string): void {
	mkdirSync(DIR, { recursive: true });
	writeFileAtomicSync(file, raw, { mode: 0o600 });
}

export function studyTag(raw: string): string {
	return '"' + createHash("sha256").update(raw).digest("hex") + '"';
}
