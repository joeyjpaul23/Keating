import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { lookup } from "node:dns/promises";
import { get } from "node:https";
import { readFile, readdir, writeFile, mkdir } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { join, extname } from "node:path";
import ipaddr from "ipaddr.js";
import { convert } from "html-to-text";
import { PATHS } from "../../config.ts";
const run = promisify(execFile);
async function command(tool: string, args: string[], cwd: string) {
  const { stdout } = await run(tool, args, {
    cwd,
    timeout: 600000,
    maxBuffer: 12 * 1024 * 1024,
    encoding: "utf8",
  });
  return stdout;
}
export function youtubeID(u: URL) {
  const id =
    u.hostname === "youtu.be"
      ? u.pathname.slice(1)
      : /^(www\.|m\.)?youtube\.com$/.test(u.hostname)
        ? u.searchParams.get("v")
        : null;
  return id && /^[\w-]{11}$/.test(id) ? id : null;
}
export async function page(u: URL, remaining = 4): Promise<string> {
  if (
    remaining < 0 ||
    u.protocol !== "https:" ||
    u.port ||
    u.username ||
    u.password
  )
    throw Error("Use a public HTTPS URL");
  const { address, family } = await lookup(u.hostname);
  if (ipaddr.process(address).range() !== "unicast")
    throw Error("Private addresses are unavailable");
  return new Promise((resolve, reject) => {
    const req = get(
      u,
      {
        family,
        agent: false,
        lookup: (_host, _options, cb) => cb(null, address, family),
        signal: AbortSignal.timeout(15000),
      },
      (res) => {
        if (
          res.statusCode! >= 300 &&
          res.statusCode! < 400 &&
          res.headers.location
        ) {
          res.resume();
          try {
            resolve(page(new URL(res.headers.location, u), remaining - 1));
          } catch (e) {
            reject(e);
          }
          return;
        }
        if (
          res.statusCode !== 200 ||
          !/^text\/(html|plain)/.test(res.headers["content-type"] ?? "")
        ) {
          res.destroy();
          reject(Error("No readable web page"));
          return;
        }
        const chunks: Buffer[] = [];
        let bytes = 0;
        res.on("data", (b) => {
          bytes += b.length;
          if (bytes > 4000000) res.destroy(Error("Page too large"));
          else chunks.push(b);
        });
        res.on("error", reject);
        res.on("end", () => {
          try {
            resolve(convert(Buffer.concat(chunks).toString()));
          } catch (e) {
            reject(e);
          }
        });
      },
    );
    req.on("error", reject);
  });
}
export async function ingest(
  file: File | null,
  url: string,
  base = PATHS.data,
) {
  const id = randomUUID(),
    dir = join(/* turbopackIgnore: true */ base, "study", "sources", id);
  const name = file?.name ?? url,
    ext = file ? extname(name).toLowerCase() : ".txt";
  if (
    !/^\.(txt|md|csv|vtt|srt|html?|pdf|pptx|docx|epub|png|jpe?g|webp|gif|mp3|wav|m4a|ogg|mp4|webm|flac)$/.test(
      ext,
    )
  )
    throw Error("Unsupported format");
  await mkdir(dir, { recursive: true });
  const path = join(/* turbopackIgnore: true */ dir, "source" + ext),
    textPath = join(/* turbopackIgnore: true */ dir, "content.txt");
  let text = "";
  if (!file) {
    const u = new URL(url),
      video = youtubeID(u);
    if (video) {
      await command(
        "yt-dlp",
        [
          "--ignore-config",
          "--no-playlist",
          "--skip-download",
          "--write-subs",
          "--write-auto-subs",
          "--sub-langs",
          "en.*,en",
          "--sub-format",
          "vtt",
          "-o",
          "captions.%(ext)s",
          "https://www.youtube.com/watch?v=" + video,
        ],
        dir,
      );
      const captions = (await readdir(dir)).find((f) => f.endsWith(".vtt"));
      if (!captions) throw Error("No English captions available");
      text = await readFile(join(/* turbopackIgnore: true */ dir, captions), "utf8");
    } else text = await page(u);
  } else {
    await writeFile(path, new Uint8Array(await file.arrayBuffer()), {
      mode: 0o600,
    });
    if (/\.(pptx|docx|epub)$/.test(ext)) {
      const files = (await command("unzip", ["-Z1", path], dir))
        .split("\n")
        .filter((x) =>
          /^(ppt\/slides\/slide\d+\.xml|word\/document.xml|[\w./-]+\.x?html)$/.test(
            x,
          ),
        )
        .sort((a, b) => a.localeCompare(b, "en", { numeric: true }));
      for (const f of files.slice(0, 1000)) {
        const xml = await command("unzip", ["-p", path, f], dir);
        text += "\n" + f + "\n" + convert(xml.replace(/<\/(a|w):p>/g, "<br>"));
        if (text.length > 8000000) throw Error("Book too large");
      }
    } else if (/\.(mp3|wav|m4a|ogg|mp4|webm|flac)$/.test(ext)) {
      await command(
        "uv",
        [
          "run",
          "--no-project",
          "--with",
          "faster-whisper==1.2.1",
          "python",
          "-c",
          "import sys; from faster_whisper import WhisperModel; segments,_=WhisperModel('base',device='cpu',compute_type='int8').transcribe(open(sys.argv[1],'rb'));open('transcript.txt','w').writelines(f'[{s.start:.1f}s] {s.text}\\n' for s in segments)",
          path,
        ],
        dir,
      );
      text = await readFile(join(/* turbopackIgnore: true */ dir, "transcript.txt"), "utf8");
    } else if (/\.(pdf|png|jpe?g|webp|gif)$/.test(ext))
      return { id, name, path, ext };
    else {
      text = await file.text();
      if (ext.startsWith(".htm")) text = convert(text);
    }
  }
  if (!text.trim()) throw Error("No readable text");
  await writeFile(textPath, text, { mode: 0o600 });
  return { id, name, path: textPath, ext: ".txt" };
}
