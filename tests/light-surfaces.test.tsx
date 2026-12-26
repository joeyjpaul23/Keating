/**
 * The surfaces that hardcoded dark (light-mode wave, 2026-10-29): each now
 * reads the active palette or the rendered mode.
 */

import React from "react";
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import { readFileSync } from "node:fs";
import { confidenceRailStyle } from "../components/confidence-rail.tsx";
import { MERMAID_FONT_SIZE, PELE_RENDER_OPTIONS, renderMermaid } from "../components/mermaid-render.ts";
import { GROUP_COLORS } from "../components/cluster-geometry.ts";
import { LhMark } from "../components/lh-mark.tsx";

describe("confidence rail", () => {
	it("sits on the page background, ticks in the foreground ink", () => {
		const style = confidenceRailStyle(50);
		assert.equal(style.backgroundColor, "var(--background)");
		const tick = "color-mix(in oklab, var(--foreground) 35%, transparent)";
		assert.ok(String(style.backgroundImage).includes(`linear-gradient(90deg, ${tick}, ${tick})`));
		assert.ok(!String(style.backgroundImage).includes("rgba(230,230,230"));
	});
});

describe("chat diagrams (pele)", () => {
	it("pins base fontSize, disabled external links/images, Temml trust/XSS safety, and house --pele-* tokens", () => {
		assert.equal(PELE_RENDER_OPTIONS.fontSize, MERMAID_FONT_SIZE);
		assert.equal(PELE_RENDER_OPTIONS.images, false);
		assert.equal(PELE_RENDER_OPTIONS.links, false);
		const inlineMath = renderMermaid('flowchart LR\nA["$$x^2$$"]');
		assert.equal(inlineMath.error, null);
		assert.ok(inlineMath.svg?.includes('xmlns="http://www.w3.org/1998/Math/MathML"'), "emits XML-namespaced MathML");
		assert.ok(!inlineMath.svg?.includes('display="block"'), "labels stay inline (displayMode: false)");
		// Temml's real isTrusted gates: \includegraphics and \style (both succeed if trust: true).
		const blockedImg = renderMermaid('flowchart LR\nA["$$\\includegraphics{https://example.invalid/x.png}$$"]');
		assert.equal(blockedImg.error, null);
		assert.ok(!blockedImg.svg?.includes("<img"), "trust: false rejects \\includegraphics");
		assert.ok(!blockedImg.svg?.includes('class="pele-math"'), "untrusted \\includegraphics falls back cleanly");
		const blockedStyle = renderMermaid('flowchart LR\nA["$$\\style{color:red}{x}$$"]');
		assert.equal(blockedStyle.error, null);
		assert.ok(!blockedStyle.svg?.includes('class="pele-math"'), "trust: false rejects \\style");
		const xssAttempt = renderMermaid('flowchart LR\nA["$$\\text{</math><script>alert(1)</script>}$$"]');
		assert.equal(xssAttempt.error, null);
		assert.ok(!xssAttempt.svg?.includes("<script"), "script tag inside \\text is escaped");
		const css = readFileSync("app/globals.css", "utf8");
		assert.ok(css.includes("--pele-font: var(--font-prose);"), "globals.css binds --pele-font to reading font");
		assert.ok(css.includes(".pele-math math {"), "globals.css scopes MathML rules under .pele-math");
		assert.ok(css.includes("[data-streamdown=\"mermaid\"] svg.pele {"), "globals.css scales svg.pele to its em holder");
		for (const token of ["--pele-bg:", "--pele-fg:", "--pele-line:", "--pele-surface:", "--pele-border:", "--pele-accent:"]) {
			assert.ok(css.includes(token), `globals.css defines ${token}`);
		}
	});
});

describe("graph group colors", () => {
	const luminance = (hex: string) => {
		const [r, g, b] = [1, 3, 5].map((at) => {
			const c = Number.parseInt(hex.slice(at, at + 2), 16) / 255;
			return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
		});
		return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
	};
	it("every group name reads on its page (4.5:1)", () => {
		const page = { dark: luminance("#131313"), light: luminance("#f5f1e8") };
		for (const mode of ["dark", "light"] as const) {
			for (const color of GROUP_COLORS[mode]) {
				const l = luminance(color);
				const ratio = (Math.max(l, page[mode]) + 0.05) / (Math.min(l, page[mode]) + 0.05);
				assert.ok(ratio >= 4.5, `${mode} ${color}: ${ratio.toFixed(2)}`);
			}
		}
	});
});

describe("LH mark", () => {
	it("the ringed planet follows the strong line ink; the ring gap is the page", () => {
		const html = renderToStaticMarkup(<LhMark />);
		assert.ok(html.includes("fill:var(--lh-line-strong)"));
		assert.ok(html.includes("stroke:var(--lh-line-strong)"));
		assert.ok(html.includes("fill:var(--background)"));
		assert.ok(!html.includes("#fff"));
		assert.ok(html.includes('viewBox="0 0 256 256"'));
		assert.ok(html.includes("M22 131c0-17 47-31 106-31s106 14 106 31"));
	});
});
