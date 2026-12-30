import { ingest } from "../../../../src/server/study-import.ts";
export async function POST(req: Request) {
  if (req.headers.get("x-study-import") !== "1")
    return new Response(null, { status: 403 });
  try {
    const form = await req.formData(),
      file = form.get("file");
    return Response.json(
      await ingest(
        file instanceof File ? file : null,
        String(form.get("url") ?? ""),
      ),
    );
  } catch (e) {
    return Response.json(
      { error: String(e).split("\n")[0]?.slice(0, 180) },
      { status: 422 },
    );
  }
}
