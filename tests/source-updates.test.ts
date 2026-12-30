/** Source-build updates: temporary folders and fake processes only. No build,
 * network, installed app or real profile is touched. */
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { EventEmitter } from "node:events";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, describe, it } from "node:test";

const require = createRequire(import.meta.url);
const { readSourceBuild, cleanEnv, swapArguments, createSourceUpdater } = require("../electron/source-updates.cjs");
const { sourceFiles, fingerprint, syncSource, seedSettings } = await import("../scripts/desktop-source.mjs");

const scratch = mkdtempSync(path.join(tmpdir(), "keating-source-"));
after(() => rmSync(scratch, { recursive: true, force: true }));
let count = 0;
const folder = () => { const dir = path.join(scratch, String(count++)); mkdirSync(dir); return dir; };
const put = (root: string, file: string, text: string) => { mkdirSync(path.dirname(path.join(root, file)), { recursive: true }); writeFileSync(path.join(root, file), text); };
const info = { root: "/checkout", node: "/bin/node", path: "/bin", fingerprint: "abc", version: "1.0.0 (Dec 25)" };

function checkout() {
	const root = folder();
	execFileSync("git", ["init", "-q"], { cwd: root });
	put(root, ".gitignore", "data/\nauth.json\n");
	put(root, "app/page.tsx", "one");
	put(root, "tests/a.test.ts", "test");
	put(root, "data/chats/private.json", "study");
	put(root, "auth.json", "secret");
	return root;
}

describe("source snapshot", () => {
	it("copies new files, never ignored study data or credentials", () => {
		const root = checkout(), work = folder();
		assert.deepEqual(syncSource(root, work), [".gitignore", "app/page.tsx", "tests/a.test.ts"]);
		assert.equal(existsSync(path.join(work, "data")), false);
		assert.equal(existsSync(path.join(work, "auth.json")), false);
	});
	it("follows edits and deletions but keeps build output", () => {
		const root = checkout(), work = folder();
		put(root, "app/old.tsx", "old");
		syncSource(root, work);
		put(work, "node_modules/x/index.js", "dep");
		rmSync(path.join(root, "app/old.tsx"));
		put(root, "app/page.tsx", "two");
		syncSource(root, work);
		assert.equal(existsSync(path.join(work, "app/old.tsx")), false);
		assert.equal(readFileSync(path.join(work, "app/page.tsx"), "utf8"), "two");
		assert.equal(existsSync(path.join(work, "node_modules/x/index.js")), true);
	});
	it("fingerprint follows app source, not tests", () => {
		const root = checkout();
		const print = () => fingerprint(root, sourceFiles(root));
		const before = print();
		put(root, "tests/a.test.ts", "changed");
		assert.equal(print(), before);
		put(root, "app/page.tsx", "changed");
		assert.notEqual(print(), before);
	});
});

describe("first-install settings", () => {
	it("uses Claude Code for every model slot and leaves existing settings alone", () => {
		const home = folder(), file = path.join(home, "data", "settings.json");
		assert.equal(seedSettings(home), true);
		const saved = JSON.parse(readFileSync(file, "utf8"));
		assert.equal(saved.claudeCode.enabled, true);
		assert.deepEqual(Object.keys(saved.models), ["strong", "cheap", "vision"]);
		for (const slot of Object.values(saved.models) as { model: { provider: string } }[]) assert.equal(slot.model.provider, "claude-code");
		writeFileSync(file, "{\"mine\":true}");
		assert.equal(seedSettings(home), false);
		assert.equal(readFileSync(file, "utf8"), "{\"mine\":true}");
	});
});

describe("source build metadata", () => {
	it("is absent for release builds and damaged files", () => {
		const dir = folder();
		assert.equal(readSourceBuild(undefined), null);
		assert.equal(readSourceBuild(dir), null);
		put(dir, "source-build.json", "{\"root\":\"/x\"}");
		assert.equal(readSourceBuild(dir), null);
		put(dir, "source-build.json", JSON.stringify(info));
		assert.deepEqual(readSourceBuild(dir), info);
	});
	it("does not pass API keys to the build or relaunched app", () => {
		process.env.ANTHROPIC_API_KEY = "test-only";
		try { assert.equal("ANTHROPIC_API_KEY" in cleanEnv(), false); } finally { delete process.env.ANTHROPIC_API_KEY; }
	});
});

describe("bundle swap", () => {
	const swap = (home: string, target: string) => spawnSync("/bin/sh", swapArguments({ pid: 0, target, home, relaunch: false }), { encoding: "utf8" });
	it("installs the staged build and keeps the previous one", () => {
		const home = folder(), target = path.join(folder(), "Keating app.app");
		mkdirSync(path.join(home, "previous"));
		put(target, "v", "old");
		put(home, "staged/Keating.app/v", "new");
		assert.equal(swap(home, target).status, 0);
		assert.equal(readFileSync(path.join(target, "v"), "utf8"), "new");
		assert.equal(readFileSync(path.join(home, "previous/Keating.app/v"), "utf8"), "old");
	});
	it("leaves the installed app in place when there is no finished build", () => {
		const home = folder(), target = path.join(folder(), "Keating.app");
		put(target, "v", "old");
		assert.equal(swap(home, target).status, 1);
		assert.equal(readFileSync(path.join(target, "v"), "utf8"), "old");
	});
});

describe("source updater", () => {
	function fixture() {
		const app = Object.assign(new EventEmitter(), { quits: 0, quit() { this.quits++; } });
		const spawned: { command: string; args: string[]; child: any }[] = [];
		const updater = createSourceUpdater(info, {
			app, home: folder(), target: "/fixture/Keating.app",
			spawnProcess: (command: string, args: string[]) => {
				const child = Object.assign(new EventEmitter(), { stdout: Object.assign(new EventEmitter(), { setEncoding() {} }), unref() {} });
				spawned.push({ command, args, child });
				return child;
			},
		});
		updater.autoInstallOnAppQuit = true;
		const events: string[] = [];
		for (const name of ["checking-for-update", "update-available", "update-downloaded", "update-not-available"]) updater.on(name, () => events.push(name));
		const finish = (...results: object[]) => {
			const { child } = spawned[0]!;
			for (const result of results) child.stdout.emit("data", `KEATING_RESULT ${JSON.stringify(result)}\n`);
			child.emit("close", results.length ? 0 : 1);
		};
		return { app, spawned, updater, events, finish };
	}
	it("builds from the checkout, then installs on restart", async () => {
		const f = fixture();
		const check = f.updater.checkForUpdates();
		assert.equal(f.updater.checkForUpdates(), check, "a second check joins the running build");
		f.finish({ status: "building", version: "2" }, { status: "staged", version: "2" });
		await check;
		assert.deepEqual(f.events, ["checking-for-update", "update-available", "update-downloaded"]);
		assert.deepEqual(f.spawned[0]!.args, ["/checkout/scripts/desktop-source.mjs", "build", "--installed", "abc"]);
		f.updater.quitAndInstall();
		f.app.emit("quit");
		assert.equal(f.app.quits, 1);
		assert.equal(f.spawned.length, 2, "one swap, even though quit also fires");
		assert.equal(f.spawned[1]!.command, "/bin/sh");
	});
	it("an unchanged checkout installs nothing", async () => {
		const f = fixture();
		const check = f.updater.checkForUpdates();
		f.finish({ status: "current", version: "1" });
		await check;
		f.app.emit("quit");
		assert.deepEqual(f.events, ["checking-for-update", "update-not-available"]);
		assert.equal(f.spawned.length, 1);
	});
	it("a failed build rejects and installs nothing", async () => {
		const f = fixture();
		const check = f.updater.checkForUpdates();
		f.finish();
		await assert.rejects(check, /build stopped/);
		f.app.emit("quit");
		assert.equal(f.spawned.length, 1);
	});
});
