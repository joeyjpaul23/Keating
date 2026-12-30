import { applyChanges, fitLabel, mergeBoards } from "./board-model.js";
const $ = (id) => document.getElementById(id),
  c = document.querySelector("canvas"),
  ctx = c.getContext("2d"),
  // The current tool; the toolbar mirrors it, including programmatic changes.
  tool = {
    current: "Pen",
    get value() {
      return this.current;
    },
    set value(next) {
      this.current = next;
      for (const b of document.querySelectorAll("[data-tool]"))
        b.setAttribute("aria-pressed", String(b.dataset.tool === next));
      const more = $("more");
      more.value = [...more.options].some((o) => o.value === next) ? next : "";
      more.toggleAttribute("data-on", !!more.value);
      $("attach").textContent = region ? "Attach region" : "Attach";
    },
  },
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
const INK = "#18294a";
let night = false,
  page = "white",
  rule = "#d6dfeb";
/* Embedded beside a lecture, the board wears the app's theme. Only the screen
   does: attachments are always drawn dark on white. */
function theme() {
  if (parent === window) return;
  try {
    const css = getComputedStyle(parent.document.documentElement),
      read = (name) => css.getPropertyValue(name).trim(),
      set = (name, value) =>
        document.documentElement.style.setProperty(name, value);
    set("--bg", read("--background"));
    set("--fg", read("--foreground"));
    set("--quiet", read("--muted-foreground"));
    set("--line", read("--border"));
    set("--hover", read("--accent"));
    night = !parent.document.documentElement.classList.contains("light");
    page = read("--card");
    rule = read("--accent");
  } catch {}
}
const images = new Map(),
  touches = new Map();
const isTutor = (a) => a.author === "agent";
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
/* Labels are set by the shared layout with real glyph widths, then kept. */
const SANS = '"Helvetica Neue", Arial, sans-serif',
  SERIF = '"STIX Two Text", "Times New Roman", serif',
  settled = new WeakMap(),
  fontOf = (size, { math, italic, bold } = {}) =>
    (italic ? "italic " : "") +
    (bold ? "bold " : "") +
    size +
    "px " +
    (math ? SERIF : SANS);
function measure(text, size, style) {
  ctx.save();
  ctx.font = fontOf(size, style);
  const { width } = ctx.measureText(text);
  ctx.restore();
  return width;
}
function drawText(g, a) {
  if (!Array.isArray(a.lines) || !(a.size > 0)) return;
  let set = settled.get(a);
  if (!set) settled.set(a, (set = fitLabel(a, measure)));
  g.translate(set.x, set.y);
  g.scale(set.scale, set.scale);
  g.textBaseline = "alphabetic";
  for (const op of set.ops)
    if (op.line) {
      g.lineWidth = op.width;
      g.beginPath();
      for (const p of op.line) g.lineTo(...p);
      g.stroke();
    } else {
      g.font = fontOf(op.size, op);
      g.fillText(op.text, op.x, op.y);
    }
}
function draw(g, a) {
  const { pts, color, width, type } = a,
    [l, t, r, b] = box(pts);
  g.save();
  g.strokeStyle = g.fillStyle =
    night && g === ctx && color === INK
      ? getComputedStyle(document.documentElement).getPropertyValue("--fg")
      : color;
  if (type === "Text") {
    drawText(g, a);
    g.restore();
    return;
  }
  if (a.dash) g.setLineDash([9, 7]);
  g.lineWidth = width;
  g.lineJoin = g.lineCap = "round";
  if (type === "Highlight") {
    g.globalAlpha = 0.32;
    g.lineWidth = width * 5;
  }
  g.beginPath();
  if (type === "Image") {
    let im = images.get(a.src);
    if (!im && /^data:image\/(png|jpeg);base64,/.test(a.src)) {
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
  else if (type === "Segments")
    pts.forEach((p, i) => (i % 2 ? g.lineTo(...p) : g.moveTo(...p)));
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
  if (a.fill) {
    g.save();
    g.globalAlpha = a.fill;
    g.fill();
    g.restore();
  }
  g.stroke();
  g.restore();
}
function paint() {
  $("clear-tutor").hidden = !items.some(isTutor);
  const d = devicePixelRatio;
  ctx.setTransform(d, 0, 0, d, 0, 0);
  ctx.clearRect(0, 0, c.width, c.height);
  ctx.save();
  ctx.translate(x, y);
  ctx.scale(scale, scale);
  const start = Math.max(0, Math.floor(-y / scale / 28) * 28),
    end = (c.clientHeight - y) / scale;
  ctx.fillStyle = page;
  ctx.fillRect(0, 0, W, end);
  ctx.beginPath();
  ctx.rect(0, 0, W, end);
  ctx.clip();
  ctx.fillStyle = rule;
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
let fitted = 0;
new ResizeObserver(() => {
  // A page still at its fitted width follows the panel; a chosen zoom stays.
  if (x === 0 && Math.abs(scale - fitted / W) < 0.001)
    scale = c.clientWidth / W;
  fitted = c.clientWidth;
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
/* The server copy can change under us: the tutor draws, or another window does.
   `base` is the last version both sides agreed on. Whatever changed here since
   is kept, and whatever changed there is merged around it. */
const snapshot = () => ({ items, paper: paper.value, dirty: [...dirty] });
let etag,
  base = null,
  syncing = false,
  unsaved = false,
  stale = false,
  debounce,
  target,
  touched = 0,
  trouble = "";
/** Bring another copy's changes in without disturbing work in progress. */
function merge(from, theirs) {
  const { state, changes, pending } = mergeBoards(from, snapshot(), theirs),
    ids = new Set(selected.map((a) => a.id));
  // Undo must not bring back what they removed, or drop what they added.
  past = past.map((old) => applyChanges(old, changes));
  future = future.map((old) => applyChanges(old, changes));
  items = state.items;
  dirty = state.dirty;
  if (state.paper) paper.value = state.paper;
  selected = items.filter((a) => ids.has(a.id));
  paint();
  return pending;
}
function store() {
  try {
    const tx = db.result.transaction("boards", "readwrite");
    tx.onerror = () => (note.textContent = "Board storage failed");
    tx.objectStore("boards").put(snapshot(), key);
  } catch {
    note.textContent = "Board storage unavailable";
  }
}
async function pull() {
  const res = await fetch(endpoint, { cache: "no-store" });
  if (!res.ok) throw Error("Server unavailable.");
  const tag = res.headers.get("etag"),
    theirs = await res.json();
  if (tag !== etag && theirs) {
    if (merge(base, theirs)) unsaved = true;
    base = theirs;
    store();
    publish();
  }
  etag = tag;
}
async function sync() {
  if (remote || syncing) return;
  syncing = true;
  clearTimeout(debounce);
  try {
    for (let n = 0; (stale || unsaved) && n < 12; n++) {
      if (stale) {
        stale = false; // first: news during the pull means another one
        await pull();
        continue;
      }
      unsaved = false;
      const sent = snapshot(),
        res = await fetch(endpoint, {
          method: "PUT",
          headers: { "Content-Type": "application/json", "If-Match": etag },
          body: JSON.stringify(sent),
        }).catch(() => ({ status: 0 }));
      if (res.ok) {
        base = sent;
        etag = res.headers.get("etag");
        continue;
      }
      unsaved = stale = true;
      if (res.status !== 412)
        throw Error(
          res.status === 413 ? "Board too large." : "Server unavailable.",
        );
    }
    if (trouble) note.textContent = trouble = "";
    reveal();
  } catch (e) {
    // The next change tries again, starting from a fresh copy.
    stale = true;
    note.textContent = trouble = e.message + " Local copy retained.";
  } finally {
    syncing = false;
    if (!trouble && (stale || unsaved)) debounce = setTimeout(sync, 500);
  }
}
/** Scroll to marks the lecture asked to show, once they are here. */
function reveal() {
  if (!target || active || !c.clientWidth) return;
  const [l, t, r, b] = target;
  target = null;
  if (l * scale + x < 0 || r * scale + x > c.clientWidth) {
    scale = c.clientWidth / W;
    x = 0;
  }
  const top = t * scale + y,
    bottom = b * scale + y;
  if (top < 0 || bottom > c.clientHeight)
    y = Math.min(
      0,
      Math.max(24, (c.clientHeight - (b - t) * scale) / 2) - t * scale,
    );
  paint();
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
      const state = await res.json(),
        tag = res.headers.get("etag");
      if (req.result && (!state || state.seeded)) {
        // Work from before the server kept boards. The tutor may have been
        // the first to write the server copy, so join the two.
        // Only the learner's: tutor marks missing there were cleared there.
        load(
          state
            ? { ...req.result, items: req.result.items.filter((a) => !isTutor(a)) }
            : req.result,
        );
        if (state) merge(null, state);
        base = state;
        etag = tag;
        save(false);
      } else {
        if (state) load(state);
        base = state;
        etag = tag;
      }
    } catch {
      if (req.result) load(req.result);
      note.textContent = trouble = "Local board only";
      stale = true;
    }
    fit();
    c.style.pointerEvents = "auto";
    if (stale) void sync();
    else reveal();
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
  if (!remote) {
    unsaved = true;
    clearTimeout(debounce);
    debounce = setTimeout(sync, 120);
    store();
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
  dirty = items.filter((a) => !isTutor(a)).map((a) => a.id);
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
$("clear-tutor").onclick = () => {
  remember();
  items = items.filter((a) => !isTutor(a));
  selected = selected.filter((a) => !isTutor(a));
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
    // A tutor's figure is there to draw on, so rubbing out leaves it alone.
    if (a.type === "Image" || isTutor(a)) return true;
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
  touched = Date.now();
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
  touched = Date.now();
  if (a.type === "Lasso") {
    const caught = items.filter((b) => b.pts.some((p) => inside(p, a.pts))),
      own = caught.filter((b) => !isTutor(b)),
      groups = new Set(caught.map((b) => b.group));
    // Your own work first; circling only tutor marks takes the whole figure.
    selected = own.length
      ? own
      : items.filter((b) => isTutor(b) && groups.has(b.group));
    tool.value = "Move";
  } else if (a.type === "Region") {
    region = a;
    tool.value = "Pen";
  } else if (a.type === "Move")
    dirty.push(...selected.filter((a) => !isTutor(a)).map((a) => a.id));
  else if (!["Pan", "Eraser"].includes(a.type)) {
    remember();
    items = [...items, a];
    dirty.push(a.id);
  }
  save();
  reveal();
};
/** Tutor figures these marks were drawn on: an answer includes its question. */
function drawnOn(marks) {
  const groups = new Map();
  for (const a of items)
    if (isTutor(a)) groups.set(a.group, [...(groups.get(a.group) ?? []), a]);
  return [...groups.values()].filter((group) => {
    const [l, t, r, b] = box(group.flatMap((a) => a.pts));
    return marks.some((a) =>
      a.pts.some(([u, v]) => u >= l && u <= r && v >= t && v <= b),
    );
  });
}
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
    targets = changed.length
      ? [...changed, ...drawnOn(changed).flat()]
      : items;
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
    e.data?.board === "sync"
  ) {
    // Unasked, the page moves only when no one is writing on it.
    if (e.data.focus && (e.data.asked || Date.now() - touched > 8000))
      target = e.data.focus;
    stale = true;
    // Before the first load finishes, that load is the fresh copy.
    if (etag || trouble) void sync();
    return;
  }
  if (
    e.source === parent &&
    e.origin === location.origin &&
    e.data === "attached"
  ) {
    dirty = [];
    region = null;
    tool.value = tool.value;
    save();
  }
};
for (const b of document.querySelectorAll("[data-tool]"))
  b.onclick = () => (tool.value = b.dataset.tool);
$("more").onchange = (e) => (tool.value = e.target.value || "Pen");
function ink(color) {
  $("ink").value = color;
  for (const b of document.querySelectorAll("[data-ink]"))
    b.setAttribute("aria-pressed", String(b.dataset.ink === color));
}
for (const b of document.querySelectorAll("[data-ink]"))
  b.onclick = () => {
    ink(b.dataset.ink);
    if (tool.value === "Eraser") tool.value = "Pen";
  };
$("ink").oninput = (e) => ink(e.target.value);
ink(INK);
tool.value = "Pen";
theme();
if (parent !== window)
  try {
    new MutationObserver(() => {
      theme();
      paint();
    }).observe(parent.document.documentElement, {
      attributes: true,
      attributeFilter: ["class", "style"],
    });
  } catch {}
fit();
let waiting = false,
  queued = false,
  sent,
  agreed = null; // the last board the relay confirmed or sent
function publish() {
  if (socket?.readyState !== 1) return;
  if (waiting) {
    queued = true;
    return;
  }
  waiting = true;
  sent = snapshot();
  socket.send(JSON.stringify({ state: sent, revision }));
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
    if (msg.conflict) waiting = queued = false;
    if (msg.state) {
      // Both devices may have drawn at once; keep both.
      const ours = merge(agreed, msg.state);
      agreed = msg.state;
      note.textContent = "Connected";
      save(false);
      if (ours) publish();
    } else {
      if (waiting) agreed = sent;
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
