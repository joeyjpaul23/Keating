import { createServer } from "node:http";
import { networkInterfaces } from "node:os";
import { randomBytes } from "node:crypto";
import { readFile } from "node:fs/promises";
import { WebSocketServer } from "ws";
import QRCode from "qrcode";
const host = Object.values(networkInterfaces())
  .flat()
  .find(
    (i) =>
      i.family === "IPv4" &&
      !i.internal &&
      /^(192\.168\.|10\.|172\.(1[6-9]|2\d|3[01])\.)/.test(i.address),
  )?.address;
if (!host) throw Error("Join a private Wi-Fi network first");
const pin = randomBytes(6).toString("hex"),
  token = randomBytes(32).toString("hex"),
  url = "http://" + host + ":4872";
const server = createServer(async (req, res) => {
  const file = {
    "/": "index.html",
    "/board.js": "board.js",
    "/board-model.js": "board-model.js",
    "/pdf.min.mjs": "pdf.min.mjs",
    "/pdf.worker.min.mjs": "pdf.worker.min.mjs",
  }[req.url];
  if (typeof file !== "string") {
    res.writeHead(404);
    return res.end();
  }
  res.setHeader(
    "Content-Type",
    (file.endsWith("html") ? "text/html" : "text/javascript") +
      "; charset=utf-8",
  );
  res.end(
    await readFile(
      new URL(
        "../" +
          (file.endsWith("mjs")
            ? "node_modules/pdfjs-dist/build/"
            : "public/board/") +
          file,
        import.meta.url,
      ),
    ),
  );
});
const ws = new WebSocketServer({ server, maxPayload: 16 * 1024 * 1024 });
let desktop,
  tablet,
  state,
  revision = 0;
ws.on("connection", (s, req) => {
  const local = ["127.0.0.1", "::1", "::ffff:127.0.0.1"].includes(
    req.socket.remoteAddress,
  );
  const timer = setTimeout(() => s.close(), 5000);
  s.once("message", async (data) => {
    clearTimeout(timer);
    if (local && data.toString() === pin && !desktop) {
      desktop = s;
      s.once("close", () => process.exit(0));
      s.send(
        JSON.stringify({ qr: await QRCode.toDataURL(url + "/#" + token) }),
      );
    } else if (
      desktop &&
      req.headers.origin === url &&
      data.toString() === token &&
      !tablet
    ) {
      tablet = s;
      s.once("close", () => {
        tablet = null;
      });
      s.send(JSON.stringify({ state, revision }));
    } else return s.close();
    s.on("message", (raw) => {
      try {
        const msg = JSON.parse(raw);
        if (msg.preview) {
          const peer = s === desktop ? tablet : desktop;
          if (peer?.readyState === 1)
            peer.send(JSON.stringify({ preview: msg.preview }));
          return;
        }
        if (!Array.isArray(msg.state?.items) || msg.revision !== revision)
          return s.send(JSON.stringify({ state, revision, conflict: true }));
        state = msg.state;
        revision++;
        for (const peer of [desktop, tablet])
          if (peer?.readyState === 1)
            peer.send(
              JSON.stringify({
                revision,
                state: peer === s ? undefined : state,
              }),
            );
      } catch {
        s.close();
      }
    });
  });
});
server.listen(4872, "0.0.0.0", () =>
  console.log(
    "Board pairing code:",
    pin,
    "• trusted LAN only • Ctrl+C to stop",
  ),
);
