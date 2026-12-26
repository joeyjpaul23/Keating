// Every app icon, drawn from the orbital mark (orbital-logo.svg), so the
// Dock, installer and in-app planet stay one shape.
//
//   build/icon.icon   macOS 26+: Icon Composer layers, compiled by actool
//   build/icon.icns   older macOS (scripts/after-pack.cjs); needs iconutil
//   build/icon.ico    Windows, 16 to 256
//   build/icon.png    Linux, 512
//   build/icon-flat.svg  the flat drawing the last three are rendered from
//
// Outputs are committed. After changing the mark: node scripts/make-icons.mjs
import { Resvg } from "@resvg/resvg-js";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const build = path.join(path.dirname(path.dirname(fileURLToPath(import.meta.url))), "build");
const INK = "#f4f3ef", PAGE = "#141414";

// ---- The mark, in its own 256 box ----------------------------------------
// Icon Composer layers take plain shapes, not masks, so the ring gap is cut
// here: the planet is the part of the disc above the gap plus the part below.
const C = 128, R = 63;
/** Points along a cubic path given as [start, ...[c1, c2, end]]. */
function curve(start, ...segments) {
	const points = [start];
	let from = start;
	for (const [c1, c2, to] of segments) {
		for (let i = 1; i <= 40; i++) {
			const t = i / 40, u = 1 - t;
			points.push([0, 1].map((k) => u ** 3 * from[k] + 3 * u * u * t * c1[k] + 3 * u * t * t * c2[k] + t ** 3 * to[k]));
		}
		from = to;
	}
	return points;
}
const gapTop = curve([34, 140], [[58, 148], [90, 150], [128, 148]], [[175, 146], [207, 141], [224, 134]]);
const gapBottom = curve([34, 155], [[53, 171], [86, 182], [128, 182]], [[165, 182], [200, 173], [222, 159]]);
const inside = ([x, y]) => Math.hypot(x - C, y - C) < R;
const angle = ([x, y]) => Math.atan2(y - C, x - C);
/** The disc's edge from one angle to another, clockwise on screen. */
function rim(from, to) {
	if (to < from) to += 2 * Math.PI;
	return Array.from({ length: 121 }, (_, i) => {
		const a = from + ((to - from) * i) / 120;
		return [C + R * Math.cos(a), C + R * Math.sin(a)];
	});
}
const draw = (points) => `M${points.map((p) => p.map((n) => n.toFixed(2)).join(" ")).join("L")}Z`;
const top = gapTop.filter(inside), bottom = gapBottom.filter(inside);
const planet = draw([...rim(angle(top[0]), angle(top.at(-1))), ...top.toReversed()])
	+ draw([...rim(angle(bottom.at(-1)), angle(bottom[0])), ...bottom]);
// Rings are a little heavier than in the page mark, so they hold at Dock size.
const back = [[22, 135], ...curve([22, 131], [[22, 114], [69, 100], [128, 100]], [[187, 100], [234, 114], [234, 131]]), [234, 135]]; // ends tuck under the front ring
const HALF = 5;
const offset = (points, d) => points.map((p, i) => {
	const a = points[Math.max(0, i - 1)], b = points[Math.min(points.length - 1, i + 1)];
	const length = Math.hypot(b[0] - a[0], b[1] - a[1]);
	return [p[0] - ((b[1] - a[1]) / length) * d, p[1] + ((b[0] - a[0]) / length) * d];
});
const backRing = draw([...offset(back, HALF), ...offset(back, -HALF).toReversed()]);
const frontRing = draw([
	...curve([17, 131], [[17, 152.5], [67, 171], [128, 171]], [[189, 171], [239, 152.5], [239, 131]]),
	...curve([229, 131], [[229, 143.5], [186, 154.5], [128, 154.5]], [[70, 154.5], [27, 143.5], [27, 131]]),
]);
// One shape, so the lighting macOS adds draws no seam where the halves meet.
const ring = backRing + frontRing;

// ---- Icon canvas ----------------------------------------------------------
const SPAN = 0.76; // ring tip to ring tip, as a share of the icon
const scale = (1024 * SPAN) / 222;
const place = `translate(512 512) scale(${scale.toFixed(4)}) rotate(-27) translate(${-C} ${-C - 2})`;
const svg = (body) => `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1024 1024" width="1024" height="1024">${body}</svg>\n`;
const layer = (d) => `<g transform="${place}"><path d="${d}" fill="${INK}"/></g>`;
/** Continuous-corner square, like a macOS icon tile. */
const tile = (() => {
	const n = 5, points = [];
	for (let i = 0; i < 240; i++) {
		const a = (i / 240) * 2 * Math.PI, x = Math.cos(a), y = Math.sin(a);
		points.push([512 + 512 * Math.sign(x) * Math.abs(x) ** (2 / n), 512 + 512 * Math.sign(y) * Math.abs(y) ** (2 / n)]);
	}
	return draw(points);
})();
const art = `<path d="${tile}" fill="${PAGE}"/>${layer(ring)}${layer(planet)}`;
const flat = svg(art);
writeFileSync(path.join(build, "icon-flat.svg"), flat);
const render = (source, size) => new Resvg(source, { fitTo: { mode: "width", value: size } }).render().asPng();

// ---- macOS 26+: front layer first -----------------------------------------
const assets = path.join(build, "icon.icon", "Assets");
rmSync(assets, { recursive: true, force: true });
mkdirSync(assets, { recursive: true });
const layers = { planet, ring };
for (const [name, d] of Object.entries(layers)) writeFileSync(path.join(assets, `${name}.svg`), svg(layer(d)));
writeFileSync(path.join(build, "icon.icon", "icon.json"), `${JSON.stringify({
	fill: { "automatic-gradient": "srgb:0.07843,0.07843,0.07843,1.00000" },
	groups: [{
		layers: Object.keys(layers).map((name) => ({ "image-name": `${name}.svg`, name })),
		shadow: { kind: "neutral", opacity: 0.5 },
		translucency: { enabled: false, value: 0.3 },
	}],
	"supported-platforms": { circles: ["watchOS"], squares: "shared" },
}, null, 2)}\n`);

// ---- Older macOS: the tile sits inside Apple's 824/1024 margin --------------
if (process.platform === "darwin") {
	const inset = svg(`<g transform="translate(100 100) scale(${824 / 1024})">${art}</g>`);
	const set = path.join(mkdtempSync(path.join(tmpdir(), "keating-icon-")), "icon.iconset");
	mkdirSync(set);
	for (const size of [16, 32, 128, 256, 512]) {
		writeFileSync(path.join(set, `icon_${size}x${size}.png`), render(inset, size));
		writeFileSync(path.join(set, `icon_${size}x${size}@2x.png`), render(inset, size * 2));
	}
	const result = spawnSync("iconutil", ["-c", "icns", set, "-o", path.join(build, "icon.icns")], { stdio: "inherit" });
	rmSync(path.dirname(set), { recursive: true, force: true });
	if (result.status !== 0) throw new Error("iconutil failed");
}

// ---- Windows: ICONDIR + PNG entries ----------------------------------------
const ICO_SIZES = [16, 24, 32, 48, 64, 128, 256];
const pngs = ICO_SIZES.map((size) => render(flat, size));
const header = Buffer.alloc(6 + ICO_SIZES.length * 16);
header.writeUInt16LE(1, 2); // type: icon
header.writeUInt16LE(ICO_SIZES.length, 4);
let position = header.length;
ICO_SIZES.forEach((size, i) => {
	const entry = 6 + i * 16;
	header.writeUInt8(size === 256 ? 0 : size, entry); // 0 encodes 256
	header.writeUInt8(size === 256 ? 0 : size, entry + 1);
	header.writeUInt16LE(1, entry + 4); // planes
	header.writeUInt16LE(32, entry + 6); // bits per pixel
	header.writeUInt32LE(pngs[i].length, entry + 8);
	header.writeUInt32LE(position, entry + 12);
	position += pngs[i].length;
});
writeFileSync(path.join(build, "icon.ico"), Buffer.concat([header, ...pngs]));
writeFileSync(path.join(build, "icon.png"), render(flat, 512));
console.log(`icons written to ${build}: ${readdirSync(build).filter((name) => name.startsWith("icon")).join(", ")}`);
