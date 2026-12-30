/* The board's shared rules: how two copies merge and how labels are set.
   Pure and dependency-free. The board page, the paired tablet and the server
   (src/core/board.ts) all import this one file. */

// ── Merging ────────────────────────────────────────────────────────────────
// Items are matched by id. A change made since `base` is always kept, and the
// other copy's additions, changes and removals are applied around it.

const same = (a, b) => a === b || JSON.stringify(a) === JSON.stringify(b);

/** What happened to the items between two copies. */
export function boardChanges(base, next) {
  const before = new Map(base.map((a) => [a.id, a])),
    after = new Set(next.map((a) => a.id)),
    changes = {
      before,
      added: [],
      changed: new Map(),
      removed: new Set(base.filter((a) => !after.has(a.id)).map((a) => a.id)),
    };
  for (const a of next)
    if (!before.has(a.id)) changes.added.push(a);
    else if (!same(before.get(a.id), a)) changes.changed.set(a.id, a);
  return changes;
}

export const noChanges = (c) =>
  !c.added.length && !c.changed.size && !c.removed.size;

/** Replay another copy's changes on these items. Items that differ from the
 *  common base were edited here, so they win. */
export function applyChanges(items, changes) {
  const seen = new Set(),
    out = [];
  for (const a of items) {
    seen.add(a.id);
    const changed = changes.changed.get(a.id),
      removed = changes.removed.has(a.id);
    if ((changed || removed) && same(changes.before.get(a.id), a)) {
      if (changed) out.push(changed);
    } else out.push(a);
  }
  return [...out, ...changes.added.filter((a) => !seen.has(a.id))];
}

/** Three-way merge of whole boards. `pending` says this copy still holds work
 *  the other one lacks. */
export function mergeBoards(base, local, remote) {
  const from = base ?? { items: [], dirty: [] },
    changes = boardChanges(from.items, remote.items),
    items = applyChanges(local.items, changes),
    localDirty = new Set(local.dirty),
    baseDirty = new Set(from.dirty),
    remoteDirty = new Set(remote.dirty),
    dirty = [...new Set([...local.dirty, ...(remote.dirty ?? [])])].filter(
      (id) =>
        baseDirty.has(id)
          ? localDirty.has(id) && remoteDirty.has(id)
          : localDirty.has(id) || remoteDirty.has(id),
    ),
    paper =
      base && local.paper !== base.paper
        ? local.paper
        : (remote.paper ?? local.paper),
    state = { items, paper, dirty };
  const pending =
    !noChanges(boardChanges(remote.items, items)) ||
    paper !== remote.paper ||
    !same([...dirty].sort(), [...(remote.dirty ?? [])].sort());
  return { state, changes, pending };
}

// ── Labels ─────────────────────────────────────────────────────────────────
// Plain text with $inline LaTeX$. Layout produces positioned strings and rules
// so a canvas and an SVG draw the same thing.

const GREEK = {
  alpha: "α", beta: "β", gamma: "γ", delta: "δ", epsilon: "ϵ", varepsilon: "ε",
  zeta: "ζ", eta: "η", theta: "θ", vartheta: "ϑ", iota: "ι", kappa: "κ",
  lambda: "λ", mu: "μ", nu: "ν", xi: "ξ", pi: "π", rho: "ρ", sigma: "σ",
  tau: "τ", upsilon: "υ", phi: "ϕ", varphi: "φ", chi: "χ", psi: "ψ", omega: "ω",
  Gamma: "Γ", Delta: "Δ", Theta: "Θ", Lambda: "Λ", Xi: "Ξ", Pi: "Π",
  Sigma: "Σ", Upsilon: "Υ", Phi: "Φ", Psi: "Ψ", Omega: "Ω",
};
const OPERATORS = {
  cdot: "·", times: "×", div: "÷", pm: "±", mp: "∓", ast: "∗", circ: "∘",
  leq: "≤", le: "≤", geq: "≥", ge: "≥", neq: "≠", ne: "≠", approx: "≈",
  equiv: "≡", sim: "∼", propto: "∝", ll: "≪", gg: "≫", to: "→",
  rightarrow: "→", leftarrow: "←", leftrightarrow: "↔", mapsto: "↦",
  Rightarrow: "⇒", implies: "⇒", Leftarrow: "⇐", iff: "⇔",
  Leftrightarrow: "⇔", in: "∈", notin: "∉", subset: "⊂", subseteq: "⊆",
  cup: "∪", cap: "∩", wedge: "∧", land: "∧", vee: "∨", lor: "∨",
  oplus: "⊕", otimes: "⊗", perp: "⊥", parallel: "∥", mid: "∣",
};
const SYMBOLS = {
  infty: "∞", partial: "∂", nabla: "∇", forall: "∀", exists: "∃", neg: "¬",
  emptyset: "∅", hbar: "ℏ", ell: "ℓ", angle: "∠", degree: "°", ldots: "…",
  dots: "…", cdots: "⋯", vdots: "⋮", prime: "′", therefore: "∴",
  langle: "⟨", rangle: "⟩", "{": "{", "}": "}", "%": "%", $: "$", "#": "#",
  "&": "&", _: "_", "|": "‖",
};
const BIG = { sum: "∑", prod: "∏", int: "∫", iint: "∬", oint: "∮" };
const NAMES = new Set(
  ("sin cos tan cot sec csc arcsin arccos arctan sinh cosh tanh ln log exp " +
    "lim max min sup inf det dim ker gcd arg deg").split(" "),
);
const SPACES = { ",": 0.17, ":": 0.22, ";": 0.28, "!": -0.17, " ": 0.3, quad: 1, qquad: 2 };
const ACCENTS = { vec: "vec", hat: "hat", widehat: "hat", bar: "bar", overline: "bar", dot: "dot", ddot: "ddot", tilde: "tilde" };
const FENCES = { "(": "(", ")": ")", "[": "[", "]": "]", "|": "|", ".": "", "/": "/", "\\{": "{", "\\}": "}", "\\langle": "⟨", "\\rangle": "⟩", "\\|": "‖", "\\vert": "|" };

function parseTex(source, problems) {
  let i = 0;
  const problem = (text) => problems.push(text);
  const skip = () => {
    while (/\s/.test(source[i] ?? "")) i++;
  };
  const command = () => {
    const name = /^\\([a-zA-Z]+|[^a-zA-Z])/.exec(source.slice(i));
    if (!name) {
      i++;
      return "";
    }
    i += name[0].length;
    return name[1];
  };
  const group = () => {
    skip();
    if (source[i] === "{") {
      i++;
      return row("}");
    }
    const node = atom();
    return node ?? { k: "row", c: [] };
  };
  const raw = () => {
    skip();
    if (source[i] !== "{") return source[i++] ?? "";
    let depth = 0,
      text = "";
    for (; i < source.length; i++) {
      if (source[i] === "{" && depth++ === 0) continue;
      if (source[i] === "}" && --depth === 0) {
        i++;
        return text;
      }
      text += source[i];
    }
    problem("missing }");
    return text;
  };
  const fence = () => {
    skip();
    const mark = source[i] === "\\" ? "\\" + command() : source[i++];
    if (!(mark in FENCES)) problem("\\left/\\right cannot take " + (mark ?? "nothing"));
    return FENCES[mark] ?? "";
  };
  function atom() {
    skip();
    const ch = source[i];
    if (ch === undefined) return null;
    if (ch === "{") return group();
    if (ch !== "\\") {
      i++;
      if (/[0-9.]/.test(ch)) {
        const digits = /^[0-9.]*/.exec(source.slice(i))[0];
        i += digits.length;
        return { k: "run", s: ch + digits };
      }
      if (/[a-zA-Z]/.test(ch)) return { k: "run", s: ch, i: true };
      if ("=<>+-*".includes(ch))
        return { k: "op", s: { "-": "−", "*": "∗" }[ch] ?? ch };
      if (ch === ",") return { k: "row", c: [{ k: "run", s: "," }, { k: "space", w: 0.17 }] };
      if (ch === "&" || ch === "~") return { k: "space", w: 0.3 };
      return { k: "run", s: ch };
    }
    const name = command();
    if (name in GREEK)
      return { k: "run", s: GREEK[name], i: name[0] === name[0].toLowerCase() };
    if (name in OPERATORS) return { k: "op", s: OPERATORS[name] };
    if (name in SYMBOLS) return { k: "run", s: SYMBOLS[name] };
    if (name in BIG) return { k: "big", s: BIG[name] };
    if (NAMES.has(name)) return { k: "name", s: name };
    if (name in SPACES) return { k: "space", w: SPACES[name] };
    if (name in ACCENTS) return { k: "accent", a: ACCENTS[name], c: group() };
    if (["frac", "dfrac", "tfrac"].includes(name))
      return { k: "frac", n: group(), d: group() };
    if (name === "sqrt") return { k: "sqrt", c: group() };
    if (name === "operatorname") return { k: "name", s: raw() };
    if (["text", "mathrm", "textrm"].includes(name)) return { k: "run", s: raw() };
    if (["mathbf", "textbf", "boldsymbol"].includes(name))
      return { k: "run", s: raw(), b: true };
    if (["displaystyle", "textstyle", "limits"].includes(name)) return { k: "space", w: 0 };
    if (name === "left") {
      const open = fence(),
        body = row("\\right");
      return { k: "fence", l: open, r: fence(), c: body };
    }
    problem("\\" + name + " is not supported");
    return { k: "run", s: "\\" + name };
  }
  function row(end) {
    const c = [];
    for (;;) {
      skip();
      if (i >= source.length) {
        if (end) problem("missing " + end);
        break;
      }
      if (end && source.startsWith(end, i)) {
        i += end.length;
        break;
      }
      const ch = source[i];
      if (ch === "}") {
        problem("unexpected }");
        i++;
        continue;
      }
      if (ch === "^" || ch === "_" || ch === "'") {
        i++;
        let base = c.pop() ?? { k: "row", c: [] };
        if (base.k !== "script") base = { k: "script", b: base };
        if (ch === "'")
          base.sup = { k: "row", c: [...(base.sup ? [base.sup] : []), { k: "run", s: "′" }] };
        else {
          const key = ch === "^" ? "sup" : "sub",
            script = group();
          base[key] = base[key] ? { k: "row", c: [base[key], script] } : script;
        }
        c.push(base);
        continue;
      }
      const node = atom();
      if (node) c.push(node);
    }
    return { k: "row", c };
  }
  return row();
}

/** Split a label into plain and $math$ segments. An unpaired $ is a dollar. */
function segments(text) {
  const out = [];
  let last = 0;
  for (const m of text.matchAll(/(?<!\\)\$((?:[^$\\]|\\[\s\S])+)\$/g)) {
    if (m.index > last) out.push({ text: text.slice(last, m.index) });
    out.push({ tex: m[1] });
    last = m.index + m[0].length;
  }
  if (last < text.length) out.push({ text: text.slice(last) });
  for (const s of out) if (s.text) s.text = s.text.replaceAll("\\$", "$");
  return out;
}

/** Why a label could not be drawn as written; empty when it can. */
export function labelProblems(text) {
  const problems = [];
  for (const s of segments(text)) if (s.tex) parseTex(s.tex, problems);
  return [...new Set(problems)];
}

/** Approximate glyph widths where no canvas exists. Errs wide: whoever draws
 *  the label shrinks it into the reserved box, never past it. */
export function estimateWidth(text, size) {
  let em = 0;
  for (const ch of text)
    em += /[ijlI.,;:'|!()[\]ftr ]/.test(ch) ? 0.34
      : /[mwMW@%—]/.test(ch) ? 0.92
      : /[A-Z]/.test(ch) ? 0.74
      : /[\u2190-\u22ff∑∏⇒]/.test(ch) ? 0.85
      : /[\u1100-\u9fff\uac00-\ud7af\uff00-\uffef]|\p{Extended_Pictographic}/u.test(ch) ? 1.1
      : 0.58;
  return em * size;
}

const shift = (ops, dx, dy) =>
  ops.map((o) =>
    o.line
      ? { ...o, line: o.line.map(([a, b]) => [a + dx, b + dy]) }
      : { ...o, x: o.x + dx, y: o.y + dy },
  );

/** Lay a node out from a baseline origin: width, height above, depth below. */
function set(node, size, measure) {
  const run = (s, style = {}) => ({
    w: measure(s, style.size ?? size, style),
    up: 0.74 * (style.size ?? size),
    down: 0.22 * (style.size ?? size),
    ops: s ? [{ x: 0, y: 0, text: s, size, math: true, ...style }] : [],
  });
  const rule = Math.max(1, size * 0.05);
  switch (node.k) {
    case "run":
      return run(node.s, { italic: node.i, bold: node.b, math: true });
    case "op":
    case "name":
      return run(node.s, { math: true });
    case "big": {
      const big = run(node.s, { size: size * 1.35, math: true });
      return { ...big, ops: shift(big.ops, 0, size * 0.12), down: size * 0.42 };
    }
    case "space":
      return { w: node.w * size, up: 0, down: 0, ops: [] };
    case "row": {
      const out = { w: 0, up: 0, down: 0, ops: [] };
      node.c.forEach((child, n) => {
        const box = set(child, size, measure),
          kind = (child.k === "script" ? child.b : child).k,
          before = node.c[n - 1],
          binary = kind === "op" && before && before.k !== "op" &&
            !(before.k === "run" && /^[([{,]$/.test(before.s)),
          pad = binary ? 0.24 * size : 0,
          thin = (kind === "name" || kind === "big") && before && before.k !== "op" ? 0.16 * size : 0;
        out.w += pad + thin;
        out.ops.push(...shift(box.ops, out.w, 0));
        out.w += box.w + pad;
        const after = node.c[n + 1];
        if ((kind === "name" || kind === "big") && after && !(after.k === "run" && after.s === "("))
          out.w += 0.16 * size;
        out.up = Math.max(out.up, box.up);
        out.down = Math.max(out.down, box.down);
      });
      return out;
    }
    case "frac": {
      const n = set(node.n, size * 0.86, measure),
        d = set(node.d, size * 0.86, measure),
        w = Math.max(n.w, d.w) + 0.24 * size,
        bar = -0.26 * size,
        gap = 0.12 * size,
        top = bar - gap - n.down,
        bottom = bar + gap + d.up;
      return {
        w: w + 0.12 * size,
        up: n.up - top,
        down: bottom + d.down,
        ops: [
          ...shift(n.ops, (w - n.w) / 2 + 0.06 * size, top),
          { line: [[0.06 * size, bar], [w + 0.06 * size, bar]], width: rule },
          ...shift(d.ops, (w - d.w) / 2 + 0.06 * size, bottom),
        ],
      };
    }
    case "sqrt": {
      const c = set(node.c, size, measure),
        top = -Math.max(c.up, 0.74 * size) - 0.12 * size,
        low = Math.max(c.down, 0.1 * size);
      return {
        w: c.w + 0.72 * size,
        up: -top + rule,
        down: low,
        ops: [
          { line: [[0.04 * size, -0.28 * size], [0.16 * size, -0.34 * size], [0.32 * size, low], [0.52 * size, top], [c.w + 0.66 * size, top]], width: rule },
          ...shift(c.ops, 0.58 * size, 0),
        ],
      };
    }
    case "script": {
      const b = set(node.b, size, measure),
        out = { w: b.w, up: b.up, down: b.down, ops: [...b.ops] };
      for (const [key, sign] of [["sup", -1], ["sub", 1]]) {
        if (!node[key]) continue;
        const s = set(node[key], size * 0.7, measure),
          y = sign < 0
            ? -Math.max(0.4 * size, b.up - 0.36 * size)
            : Math.max(0.2 * size, b.down);
        out.ops.push(...shift(s.ops, b.w + 0.03 * size, y));
        out.w = Math.max(out.w, b.w + s.w + 0.06 * size);
        out.up = Math.max(out.up, s.up - y);
        out.down = Math.max(out.down, s.down + y);
      }
      return out;
    }
    case "accent": {
      const c = set(node.c, size, measure),
        single = node.c.k === "run" && /^[a-z]$/.test(node.c.s) && !/[bdfhklt]/.test(node.c.s),
        y = -(single ? 0.6 * size : c.up + 0.02 * size),
        mid = c.w / 2,
        half = Math.max(0.18 * size, node.a === "bar" || node.a === "vec" ? c.w / 2 : 0),
        lines = {
          bar: [[[mid - half, y], [mid + half, y]]],
          vec: [
            [[mid - half, y], [mid + half, y]],
            [[mid + half - 0.12 * size, y - 0.09 * size], [mid + half, y], [mid + half - 0.12 * size, y + 0.09 * size]],
          ],
          hat: [[[mid - 0.18 * size, y], [mid, y - 0.16 * size], [mid + 0.18 * size, y]]],
          tilde: [[[mid - 0.2 * size, y], [mid - 0.08 * size, y - 0.1 * size], [mid + 0.08 * size, y], [mid + 0.2 * size, y - 0.1 * size]]],
          dot: [[[mid, y - 0.04 * size], [mid, y - 0.05 * size]]],
          ddot: [-0.1, 0.1].map((d) => [[mid + d * size, y - 0.04 * size], [mid + d * size, y - 0.05 * size]]),
        }[node.a],
        width = node.a.endsWith("dot") ? rule * 2.4 : rule;
      return {
        w: c.w,
        up: -y + 0.2 * size,
        down: c.down,
        ops: [...c.ops, ...lines.map((line) => ({ line, width }))],
      };
    }
    case "fence": {
      const c = set(node.c, size, measure),
        tall = Math.max(size, (c.up + c.down) * 1.05),
        y = (c.down - c.up) / 2 + 0.26 * tall,
        l = run(node.l, { size: tall, math: true }),
        r = run(node.r, { size: tall, math: true });
      return {
        w: l.w + c.w + r.w,
        up: Math.max(c.up, l.up - y),
        down: Math.max(c.down, l.down + y),
        ops: [...shift(l.ops, 0, y), ...shift(c.ops, l.w, 0), ...shift(r.ops, l.w + c.w, y)],
      };
    }
  }
}

function setLine(line, size, measure) {
  const out = { w: 0, up: 0.8 * size, down: 0.24 * size, ops: [] };
  for (const s of segments(line)) {
    const box = s.tex
      ? set(parseTex(s.tex, []), size * 1.06, measure)
      : { w: measure(s.text, size, {}), up: 0, down: 0, ops: [{ x: 0, y: 0, text: s.text, size }] };
    out.ops.push(...shift(box.ops, out.w, 0));
    out.w += box.w;
    out.up = Math.max(out.up, box.up);
    out.down = Math.max(out.down, box.down);
  }
  return out;
}

/** Set wrapped lines as one block with its origin at the top left. */
export function layoutLabel(lines, size, measure) {
  const out = { width: 0, height: 0, ops: [] };
  for (const line of lines) {
    const box = setLine(line, size, measure);
    out.ops.push(...shift(box.ops, 0, out.height + 0.12 * size + box.up));
    out.height += box.up + box.down + 0.28 * size;
    out.width = Math.max(out.width, box.w);
  }
  return out;
}

/** Break text on spaces, never inside $math$. */
export function wrapLabel(text, size, width, measure = estimateWidth) {
  const lines = [];
  for (const paragraph of text.split("\n")) {
    const words = [""];
    for (const s of segments(paragraph)) {
      if (s.tex) words[words.length - 1] += "$" + s.tex + "$";
      else {
        const [first, ...rest] = s.text.replaceAll("$", "\\$").split(/\s+/);
        words[words.length - 1] += first;
        words.push(...rest);
      }
    }
    let line = "";
    for (const word of words) {
      const next = line ? line + " " + word : word;
      if (line && setLine(next, size, measure).w > width) {
        lines.push(line);
        line = word;
      } else line = next;
    }
    lines.push(line);
  }
  return lines;
}

/** Fit a label's ops into its box: scale and offset for whoever draws it. */
export function fitLabel(item, measure) {
  const [[l, t], [r, b]] = item.pts,
    block = layoutLabel(item.lines, item.size, measure),
    scale = Math.min(1, (r - l) / (block.width || 1), (b - t) / (block.height || 1)),
    slack = r - l - block.width * scale;
  return {
    ops: block.ops,
    scale,
    x: l + (item.align === "center" ? slack / 2 : item.align === "right" ? slack : 0),
    y: t,
  };
}
