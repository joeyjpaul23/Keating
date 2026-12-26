import { MAX_STUDY_BYTES, readStudy, studyFile, studyTag, writeStudy } from "@/src/server";
type Context = { params: Promise<{ key: string }> };
async function resolve(ctx: Context) {
  return studyFile((await ctx.params).key);
}
function reply(raw: string) {
  return new Response(raw, {
    headers: {
      "Content-Type": "application/json",
      "Cache-Control": "no-store",
      ETag: studyTag(raw),
    },
  });
}
export async function GET(_: Request, ctx: Context) {
  const file = await resolve(ctx);
  return file ? reply(readStudy(file)) : new Response(null, { status: 404 });
}
export async function PUT(req: Request, ctx: Context) {
  const file = await resolve(ctx);
  if (!file) return new Response(null, { status: 404 });
  if (req.headers.get("content-type") !== "application/json")
    return new Response(null, { status: 415 });
  const raw = await req.text();
  if (Buffer.byteLength(raw) > MAX_STUDY_BYTES)
    return new Response(null, { status: 413 });
  const { key } = await ctx.params;
  try {
    const value = JSON.parse(raw);
    if (!Array.isArray(key.startsWith("board-") ? value.items : value))
      throw Error();
  } catch {
    return new Response(null, { status: 400 });
  }
  // No await from here on: an agent writes the same board file (see
  // src/store/board.ts), so the check and the write must be one step.
  if (req.headers.get("if-match") !== studyTag(readStudy(file)))
    return new Response(null, { status: 412 });
  writeStudy(file, raw);
  return reply(raw);
}
