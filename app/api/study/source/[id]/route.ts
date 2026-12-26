import { readFile, readdir } from "node:fs/promises";
import { join, extname } from "node:path";
import { PATHS } from "../../../../../config.ts";
export async function GET(
  _: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const { id } = await params;
  if (!/^[a-f0-9-]{36}$/.test(id)) return new Response(null, { status: 404 });
  try {
    const dir = join(
      /* turbopackIgnore: true */ PATHS.data,
      "study",
      "sources",
      id,
    );
    const files = await readdir(dir);
    const name = files.includes("content.txt")
      ? "content.txt"
      : files.find((f) => /^source\.(pdf|png|jpg|jpeg|gif|webp)$/.test(f));
    if (!name) throw Error();
    const ext = extname(name).slice(1);
    return new Response(new Uint8Array(await readFile(join(/* turbopackIgnore: true */ dir, name))), {
      headers: {
        "Content-Type":
          ext === "pdf"
            ? "application/pdf"
            : ext === "txt"
              ? "text/plain; charset=utf-8"
              : "image/" + (ext === "jpg" ? "jpeg" : ext),
        "X-Content-Type-Options": "nosniff",
        "Cache-Control": "private, no-store",
      },
    });
  } catch {
    return new Response(null, { status: 404 });
  }
}
