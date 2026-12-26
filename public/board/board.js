const $ = (id) => document.getElementById(id),
  c = document.querySelector("canvas"),
  ctx = c.getContext("2d"),
  tool = $("tool"),
  paper = $("paper"),
  note = $("note");
const key = "keating-board:" + location.search,
  remote = location.hash.slice(1),
  W = 1100;
let items = [],
  past = [],
  future = [],
  selected = [],
  active,
  region,
  scale = 1,
  x = 0,
  y = 0,
  dirty = [],
  socket,
  revision = 0;
const images = new Map(),
  touches = new Map();
const box = (pts) => {
  let l = Infinity,
    t = Infinity,
    r = -Infinity,
    b = -Infinity;
  for (const [a, d] of pts) {
    l = Math.min(l, a);
    r = Math.max(r, a);
    t = Math.min(t, d);
    b = Math.max(b, d);
  }
  return [l, t, r, b];
};
function draw(g, a) {
  const { pts, color, width, type } = a,
    [l, t, r, b] = box(pts);
  g.save();
  g.strokeStyle = color;
  g.lineWidth = width;
  g.lineJoin = g.lineCap = "round";
  if (type === "Highlight") {
    g.globalAlpha = 0.32;
    g.lineWidth = width * 5;
  }
  g.beginPath();
  if (type === "Image") {
    let im = images.get(a.src);
    if (!im && /^data:image\/png;base64,/.test(a.src)) {
      im = new Image();
      im.onload = paint;
      im.src = a.src;
      images.set(a.src, im);
    }
    if (im?.naturalWidth) g.drawImage(im, l, t, r - l, b - t);
  } else if (type === "Rectangle" || type === "Region")
    g.rect(l, t, r - l, b - t);
  else if (type === "Ellipse")
    g.ellipse((l + r) / 2, (t + b) / 2, (r - l) / 2, (b - t) / 2, 0, 0, 7);
  else {
    for (const p of pts) g.lineTo(...p);
    if (type === "Arrow") {
      const [u, v] = pts.at(-1),
        angle = Math.atan2(v - pts[0][1], u - pts[0][0]);
      for (const d of [-0.45, 0.45]) {
        g.moveTo(u, v);
        g.lineTo(u - 20 * Math.cos(angle + d), v - 20 * Math.sin(angle + d));
      }
    }
  }
  g.stroke();
  g.restore();
}
function paint() {
  const d = devicePixelRatio;
  ctx.setTransform(d, 0, 0, d, 0, 0);
  ctx.clearRect(0, 0, c.width, c.height);
  ctx.save();
  ctx.translate(x, y);
  ctx.scale(scale, scale);
  const start = Math.max(0, Math.floor(-y / scale / 28) * 28),
    end = (c.clientHeight - y) / scale;
  ctx.fillStyle = "white";
  ctx.fillRect(0, 0, W, end);
  ctx.beginPath();
  ctx.rect(0, 0, W, end);
  ctx.clip();
  ctx.fillStyle = "#d6dfeb";
  if (paper.value !== "Blank")
    for (let j = start; j < end; j += 28) {
      if (paper.value === "Dots") {
        for (let i = 0; i < W; i += 28) ctx.fillRect(i, j, 2, 2);
      } else ctx.fillRect(0, j, W, 1);
    }
  if (paper.value === "Grid")
    for (let i = 0; i < W; i += 28) ctx.fillRect(i, start, 1, end - start);
  for (const a of items) {
    draw(ctx, a);
    if (selected.includes(a)) {
      const [l, t, r, b] = box(a.pts);
      ctx.strokeStyle = "#008976";
      ctx.strokeRect(l - 4, t - 4, r - l + 8, b - t + 8);
    }
  }
  if (preview) draw(ctx, preview);
  if (active?.pts) draw(ctx, active);
  if (region) draw(ctx, region);
  ctx.restore();
}
function fit() {
  scale = c.clientWidth / W;
  x = 0;
  paint();
}
new ResizeObserver(() => {
  c.width = c.clientWidth * devicePixelRatio;
  c.height = c.clientHeight * devicePixelRatio;
  paint();
}).observe(c);
function zoom(f, u = c.clientWidth / 2, v = c.clientHeight / 2) {
  const z = Math.max(0.2, Math.min(5, scale * f));
  x = u - ((u - x) * z) / scale;
  y = Math.min(0, v - ((v - y) * z) / scale);
  scale = z;
  paint();
}
$("fit").onclick = fit;
$("plus").onclick = () => zoom(1.25);
$("minus").onclick = () => zoom(0.8);
c.onwheel = (e) => {
  e.preventDefault();
  if (e.ctrlKey) zoom(Math.exp(-e.deltaY * 0.01), e.offsetX, e.offsetY);
  else {
    x -= e.deltaX;
    y = Math.min(0, y - e.deltaY);
    paint();
  }
};
const endpoint =
  "/api/study/board-" + encodeURIComponent(location.search.slice(1));
let etag,
  writing = false,
  pending,
  debounce;
async function sync() {
  if (!etag || writing || !pending) return;
  writing = true;
  const body = pending;
  pending = null;
  try {
    const res = await fetch(endpoint, {
      method: "PUT",
      headers: { "Content-Type": "application/json", "If-Match": etag },
      body,
    });
    if (!res.ok)
      throw Error(
        res.status === 412
          ? "Board changed elsewhere. Reload before editing."
          : "Board too large or server unavailable",
      );
    etag = res.headers.get("etag");
  } catch (e) {
    etag = null;
    note.textContent = String(e) + " Local copy retained.";
  } finally {
    writing = false;
    if (pending) void sync();
  }
}
if (!remote) c.style.pointerEvents = "none";
const db = indexedDB.open("keating-boards", 1);
db.onerror = () => {
  note.textContent = "Local storage unavailable";
  c.style.pointerEvents = "auto";
};
db.onupgradeneeded = () => db.result.createObjectStore("boards");
db.onsuccess = () => {
  if (remote) return;
  const req = db.result.transaction("boards").objectStore("boards").get(key);
  req.onsuccess = async () => {
    try {
      const res = await fetch(endpoint, { cache: "no-store" });
      if (!res.ok) throw Error();
      const state = await res.json();
      etag = res.headers.get("etag");
      if (state) load(state);
      else if (req.result) {
        load(req.result);
        save(false);
      }
    } catch {
      if (req.result) load(req.result);
      note.textContent = "Local board only";
    }
    fit();
    c.style.pointerEvents = "auto";
  };
};
function load(state) {
  items = state.items;
  paper.value = state.paper;
  dirty = state.dirty || [];
  selected = [];
  paint();
}
function save(send = true) {
  const state = { items, paper: paper.value, dirty };
  if (!remote) {
    try {
      pending = JSON.stringify(state);
      clearTimeout(debounce);
      debounce = setTimeout(sync, 120);
      const tx = db.result.transaction("boards", "readwrite");
      tx.onerror = () => (note.textContent = "Board storage failed");
      tx.objectStore("boards").put(state, key);
    } catch {
      note.textContent = "Board storage unavailable";
    }
  }
  if (send) publish();
  paint();
}
function remember() {
  past.push(items);
  if (past.length > 60) past.shift();
  future = [];
}
function history(from, to) {
  if (!from.length) return;
  to.push(items);
  items = from.pop();
  selected = [];
  dirty = items.map((a) => a.id);
  save();
}
$("undo").onclick = () => history(past, future);
$("redo").onclick = () => history(future, past);
$("clear").onclick = () => {
  if (!selected.length && !confirm("Clear the entire board?")) return;
  remember();
  items = items.filter((a) => selected.length && !selected.includes(a));
  selected = [];
  region = null;
  save();
};
paper.onchange = () => save();
const pt = (e) => [
  Math.max(0, Math.min(W, (e.offsetX - x) / scale)),
  Math.max(0, (e.offsetY - y) / scale),
];
function inside([u, v], poly) {
  let hit = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const [a, b] = poly[i],
      [h, k] = poly[j];
    if (b > v !== k > v && u < ((h - a) * (v - b)) / (k - b) + a) hit = !hit;
  }
  return hit;
}
function erase([u, v]) {
  items = items.filter((a) => {
    if (a.type === "Image") return true;
    return !a.pts.some(([h, k], i) => {
      const [j, l] = a.pts[i - 1] || [h, k],
        dx = h - j,
        dy = k - l,
        s = Math.max(
          0,
          Math.min(1, ((u - j) * dx + (v - l) * dy) / (dx * dx + dy * dy || 1)),
        );
      return Math.hypot(u - j - s * dx, v - l - s * dy) < 12 / scale;
    });
  });
}
let last,
  owner,
  preview,
  lastPreview = 0;
c.onpointerdown = (e) => {
  c.setPointerCapture(e.pointerId);
  if (e.pointerType === "touch") {
    if (!active) touches.set(e.pointerId, [e.offsetX, e.offsetY]);
    return;
  }
  if (active) return;
  touches.clear();
  owner = e.pointerId;
  last = pt(e);
  const type = tool.value;
  active = {
    type,
    id: Math.random().toString(36).slice(2),
    color: $("ink").value,
    width: +$("size").value,
    pts: [last, last],
  };
  if (type === "Eraser" || type === "Move") {
    remember();
    if (type === "Eraser") erase(last);
  }
  if (type !== "Move") selected = [];
  if (type === "Region") region = null;
  paint();
};
c.onpointermove = (e) => {
  if (touches.has(e.pointerId)) {
    const dist = () => {
      const [a, b] = touches.values();
      return b ? Math.hypot(a[0] - b[0], a[1] - b[1]) : 0;
    };
    const prev = touches.get(e.pointerId),
      d = dist();
    touches.set(e.pointerId, [e.offsetX, e.offsetY]);
    if (d) zoom(dist() / d, e.offsetX, e.offsetY);
    else {
      x += e.offsetX - prev[0];
      y = Math.min(0, y + e.offsetY - prev[1]);
      paint();
    }
    return;
  }
  if (!active || owner !== e.pointerId) return;
  const p = pt(e),
    type = active.type;
  if (type === "Pan") {
    x += e.movementX;
    y = Math.min(0, y + e.movementY);
  } else if (type === "Move") {
    const next = [];
    items = items.map((a) => {
      if (!selected.includes(a)) return a;
      const b = {
        ...a,
        pts: a.pts.map(([u, v]) => [u + p[0] - last[0], v + p[1] - last[1]]),
      };
      next.push(b);
      return b;
    });
    selected = next;
    last = p;
  } else if (type === "Eraser") erase(p);
  else if (["Pen", "Highlight", "Lasso"].includes(type)) active.pts.push(p);
  else active.pts[1] = p;
  if (
    socket?.readyState === 1 &&
    performance.now() - lastPreview > 50 &&
    ["Pen", "Highlight", "Arrow", "Line", "Rectangle", "Ellipse"].includes(type)
  ) {
    lastPreview = performance.now();
    socket.send(JSON.stringify({ preview: active }));
  }
  paint();
};
c.onpointerup = c.onpointercancel = (e) => {
  touches.delete(e.pointerId);
  if (!active || owner !== e.pointerId) return;
  const a = active;
  active = null;
  if (a.type === "Lasso") {
    selected = items.filter((b) => b.pts.some((p) => inside(p, a.pts)));
    tool.value = "Move";
  } else if (a.type === "Region") {
    region = a;
    $("attach").textContent = "Attach region";
    tool.value = "Pen";
  } else if (a.type === "Move") dirty.push(...selected.map((a) => a.id));
  else if (!["Pan", "Eraser"].includes(a.type)) {
    remember();
    items = [...items, a];
    dirty.push(a.id);
  }
  save();
};
$("insert").onclick = () => $("file").click();
$("file").onchange = async (e) => {
  const file = e.target.files[0];
  if (!file) return;
  e.target.value = "";
  try {
    const tmp = document.createElement("canvas"),
      g = tmp.getContext("2d");
    if (file.type === "application/pdf") {
      const pdf = await import("./pdf.min.mjs");
      pdf.GlobalWorkerOptions.workerSrc = new URL(
        "./pdf.worker.min.mjs",
        location.href,
      ).href;
      const doc = await pdf.getDocument({ data: await file.arrayBuffer() })
          .promise,
        page = await doc.getPage(
          Number(prompt("Page (1–" + doc.numPages + ")", "1")),
        ),
        viewport = page.getViewport({ scale: 1.6 });
      tmp.width = viewport.width;
      tmp.height = viewport.height;
      await page.render({ canvasContext: g, viewport }).promise;
      await doc.destroy();
    } else {
      const im = await createImageBitmap(file),
        f = Math.min(1, 1800 / Math.max(im.width, im.height));
      tmp.width = im.width * f;
      tmp.height = im.height * f;
      g.drawImage(im, 0, 0, tmp.width, tmp.height);
      im.close();
    }
    const top = -y / scale + 20,
      a = {
        id: String(Date.now()),
        type: "Image",
        src: tmp.toDataURL(),
        pts: [
          [40, top],
          [1060, top + (1020 * tmp.height) / tmp.width],
        ],
      };
    remember();
    items = [...items, a];
    dirty.push(a.id);
    save();
  } catch {
    note.textContent = "Unable to insert this page or image";
  }
};
$("attach").onclick = () => {
  const changed = items.filter((a) => dirty.includes(a.id)),
    targets = changed.length ? changed : items;
  if (!targets.length) return;
  const [l, t, r, b] = box(region ? region.pts : targets.flatMap((a) => a.pts)),
    pad = region ? 0 : 36;
  const out = document.createElement("canvas"),
    g = out.getContext("2d"),
    w = r - l + 2 * pad,
    h = b - t + 2 * pad,
    f = Math.min(2, 2400 / Math.max(w, h));
  if (!w || !h) return;
  out.width = Math.ceil(w * f);
  out.height = Math.ceil(h * f);
  g.fillStyle = "white";
  g.fillRect(0, 0, out.width, out.height);
  g.scale(f, f);
  g.translate(pad - l, pad - t);
  items.forEach((a) => draw(g, a));
  out.toBlob((blob) => parent.postMessage({ board: blob }, location.origin));
};
window.onmessage = (e) => {
  if (
    e.source === parent &&
    e.origin === location.origin &&
    e.data === "attached"
  ) {
    dirty = [];
    save();
  }
};
fit();
let waiting = false,
  queued = false;
function publish() {
  if (socket?.readyState !== 1) return;
  if (waiting) {
    queued = true;
    return;
  }
  waiting = true;
  socket.send(
    JSON.stringify({ state: { items, paper: paper.value, dirty }, revision }),
  );
}
function connect(code) {
  socket = new WebSocket(
    remote ? "ws://" + location.host : "ws://127.0.0.1:4872",
  );
  socket.onopen = () => socket.send(code);
  socket.onclose = () => {
    note.textContent = "Disconnected";
    waiting = queued = false;
    if (remote) setTimeout(() => connect(remote), 2500);
  };
  socket.onmessage = (e) => {
    const msg = JSON.parse(e.data);
    if (msg.qr) {
      $("qr").querySelector("img").src = msg.qr;
      $("qr").showModal();
      publish();
      return;
    }
    if (msg.preview) {
      preview = msg.preview;
      paint();
      return;
    }
    preview = null;
    revision = msg.revision;
    if (msg.state) {
      if (msg.conflict) {
        past.push(items);
        note.textContent = "Concurrent edit. Undo to recover";
        waiting = queued = false;
      } else {
        past = [];
        future = [];
        note.textContent = "Connected";
      }
      load(msg.state);
      save(false);
    } else {
      waiting = false;
      if (queued) {
        queued = false;
        publish();
      }
    }
  };
}
$("qr").querySelector("button").onclick = () => $("qr").close();
$("pair").onclick = () => {
  if (socket?.readyState === 1) return $("qr").showModal();
  const code = prompt(
    "On your Mac run npm run board:pair on trusted Wi-Fi. Enter the pairing code.",
  );
  if (code) connect(code.trim());
};
if (remote) {
  $("attach").hidden = $("pair").hidden = true;
  connect(remote);
}

window.addEventListener("pagehide", () => void sync());
