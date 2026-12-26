import { PATHS } from "../../../../config.ts";
import { writeFileAtomicSync } from "../../../../src/store/atomic-write.ts";
import { mkdirSync, readFileSync, existsSync } from "node:fs";
import { join } from "node:path";
import { createHash } from "node:crypto";
type Context = { params: Promise<{ key: string }> };
const dir = join(/* turbopackIgnore: true */ PATHS.data, "study");
async function resolve(ctx: Context) {
  const { key } = await ctx.params;
  return /^(classes|references|reviews|board-[\w-]{1,128})$/.test(key)
    ? join(/* turbopackIgnore: true */ dir, key + ".json")
    : null;
}
function read(file: string) {
  return existsSync(file) ? readFileSync(file, "utf8") : "null";
}
function tag(raw: string) {
  return '"' + createHash("sha256").update(raw).digest("hex") + '"';
}
function reply(raw: string) {
  return new Response(raw, {
    headers: {
      "Content-Type": "application/json",
      "Cache-Control": "no-store",
      ETag: tag(raw),
    },
  });
}
export async function GET(_: Request, ctx: Context) {
  const file = await resolve(ctx);
  return file ? reply(read(file)) : new Response(null, { status: 404 });
}
export async function PUT(req: Request, ctx: Context) {
  const file = await resolve(ctx);
  if (!file) return new Response(null, { status: 404 });
  if (req.headers.get("content-type") !== "application/json")
    return new Response(null, { status: 415 });
  const raw = await req.text();
  if (Buffer.byteLength(raw) > 16 * 1024 * 1024)
    return new Response(null, { status: 413 });
  try {
    const value = JSON.parse(raw);
    if (
      !Array.isArray(
        (await ctx.params).key.startsWith("board-") ? value.items : value,
      )
    )
      throw Error();
  } catch {
    return new Response(null, { status: 400 });
  }
  if (req.headers.get("if-match") !== tag(read(file)))
    return new Response(null, { status: 412 });
  mkdirSync(dir, { recursive: true });
  writeFileAtomicSync(file, raw, { mode: 0o600 });
  return reply(raw);
}
