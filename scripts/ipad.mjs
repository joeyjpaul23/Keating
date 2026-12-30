import { createServer } from "node:https";
import { request } from "node:http";
import { networkInterfaces, tmpdir } from "node:os";
import { randomBytes, X509Certificate } from "node:crypto";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import QRCode from "qrcode";
const ip = Object.values(networkInterfaces())
  .flat()
  .find(
    (i) =>
      i.family === "IPv4" &&
      !i.internal &&
      /^(192\.168\.|10\.|172\.(1[6-9]|2\d|3[01])\.)/.test(i.address),
  )?.address;
if (!ip) throw Error("Join private Wi-Fi first");
const host = ip + ":4873",
  origin = "https://" + host,
  local = "http://localhost:3000",
  secret = () => randomBytes(32).toString("hex");
const temp = mkdtempSync(join(tmpdir(), "keating-ipad-"));
let key, cert;
try {
  execFileSync(
    "openssl",
    [
      "req",
      "-new",
      "-x509",
      "-newkey",
      "rsa:2048",
      "-nodes",
      "-days",
      "1",
      "-subj",
      "/CN=" + ip,
      "-addext",
      "subjectAltName=IP:" + ip,
      "-keyout",
      "key",
      "-out",
      "cert",
    ],
    { cwd: temp, stdio: "ignore" },
  );
  key = readFileSync(join(temp, "key"));
  cert = readFileSync(join(temp, "cert"));
} finally {
  rmSync(temp, { recursive: true, force: true });
}
const cookie = "__Host-keating=" + secret(),
  token = secret();
let used = false;
const server = createServer({ key, cert }, (req, res) => {
  const deny = () => {
    res.writeHead(403);
    res.end("Pair from the Mac again.");
  };
  if (
    req.headers.host !== host ||
    (req.headers.origin && req.headers.origin !== origin)
  )
    return deny();
  if (req.url === "/pair/" + token && !used && req.method === "GET") {
    used = true;
    res.writeHead(303, {
      "set-cookie":
        cookie + "; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=14400",
      location: "/",
      "Cache-Control": "no-store",
      "Referrer-Policy": "no-referrer",
    });
    return res.end();
  }
  if (!req.headers.cookie?.split("; ").includes(cookie)) return deny();
  if (!["GET", "HEAD"].includes(req.method) && req.headers.origin !== origin)
    return deny();
  if (
    !req.url.startsWith("/") ||
    req.url.startsWith("//") ||
    /[\\%]/.test(req.url.split("?")[0])
  )
    return deny();
  const path = new URL(req.url, origin).pathname;
  if (
    path.startsWith("/api/") &&
    !(
      req.method === "GET" && ["/api/settings", "/api/themes"].includes(path)
    ) &&
    !/^\/api\/(chat|chats|events|graph|activity|models|search|jobs|study)(\/|$)/.test(
      path,
    )
  )
    return deny();
  if (path.startsWith("/api/models") && req.method !== "GET") return deny();
  if (!path.startsWith("/api/") && !["GET", "HEAD"].includes(req.method))
    return deny();
  const headers = {
    host: "localhost:3000",
    origin: local,
    "sec-fetch-site": "same-origin",
  };
  for (const h of [
    "accept",
    "content-type",
    "rsc",
    "next-router-state-tree",
    "next-url",
    "last-event-id",
    "if-match",
    "x-study-import",
    "range",
  ])
    if (req.headers[h]) headers[h] = req.headers[h];
  const upstream = request(
    local,
    { path: req.url, method: req.method, headers },
    (r) => {
      const h = { ...r.headers };
      delete h["set-cookie"];
      h["cache-control"] = "no-store";
      h["referrer-policy"] = "no-referrer";
      res.writeHead(r.statusCode, h);
      r.pipe(res);
    },
  );
  upstream.on("error", () => {
    if (!res.headersSent) res.writeHead(502);
    res.end("Start Keating on localhost:3000 first.");
  });
  res.on("close", () => upstream.destroy());
  req.pipe(upstream);
});
server.listen(4873, ip, async () => {
  console.log(
    "Verify this temporary certificate fingerprint before pairing:",
    new X509Certificate(cert).fingerprint256,
  );
  console.log(
    await QRCode.toString(origin + "/pair/" + token, {
      type: "terminal",
      small: true,
    }),
  );
  console.log("Single-use pairing. Trusted Wi-Fi only. Stop with Ctrl+C.");
});
setTimeout(() => process.exit(0), 4 * 60 * 60 * 1000);
