import { readFile } from "node:fs/promises";
export async function GET(
  _request: Request,
  { params }: { params: Promise<{ asset: string }> },
) {
  const { asset } = await params;
  if (!["pdf.min.mjs", "pdf.worker.min.mjs"].includes(asset))
    return new Response(null, { status: 404 });
  return new Response(
    new Uint8Array(
      await readFile(process.cwd() + "/node_modules/pdfjs-dist/build/" + asset),
    ),
    { headers: { "Content-Type": "text/javascript" } },
  );
}
