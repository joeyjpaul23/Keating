/**
 * Build and install the Mac app from this checkout.
 *
 *   npm run desktop:install   build, replace /Applications/Keating.app, open it
 *   npm run desktop:build     build only; the app offers it at the next check
 *
 * The installed app runs `build` itself from Check for Updates
 * (electron/source-updates.cjs). Work happens on a copy in
 * ~/Library/Caches/Keating-build, so edits made during a build and a running
 * `npm run dev` cannot affect the result. Only files git would track are
 * copied: study data and credentials are ignored by git and never leave here.
 */
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import * as fs from "node:fs";
import { createRequire } from "node:module";
import * as path from "node:path";
import { fileURLToPath } from "node:url";

const { SOURCE_BUILD_FILE, RESULT_PREFIX, buildHome, readSourceBuild, cleanEnv, swapArguments } = createRequire(import.meta.url)("../electron/source-updates.cjs");
const ROOT = path.resolve(import.meta.dirname, "..");
const HOME = buildHome();
const WORK = path.join(HOME, "work");
const STAGED = path.join(HOME, "staged", "Keating.app");
const TARGET = "/Applications/Keating.app";
const USER_DATA = path.join(process.env.HOME, "Library", "Application Support", "Keating");

const say = (message) => console.error(`[desktop] ${message}`);
const report = (result) => console.log(RESULT_PREFIX + JSON.stringify(result));

/** Tracked and new files, without ignored or deleted ones. */
export function sourceFiles(root) {
	const result = spawnSync("git", ["ls-files", "-z", "--cached", "--others", "--exclude-standard"], { cwd: root, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
	if (result.status !== 0) throw new Error(`git could not list ${root}: ${result.stderr || result.error}`);
	return [...new Set(result.stdout.split("\0"))].filter((file) => file && fs.lstatSync(path.join(root, file), { throwIfNoEntry: false })?.isFile()).sort();
}

/** Tests and CI are not part of the app, so changing them is not an update. */
export function fingerprint(root, files) {
	const hash = createHash("sha256");
	for (const file of files) {
		if (/^(tests|\.github)\//.test(file)) continue;
		hash.update(file).update("\0").update(createHash("sha256").update(fs.readFileSync(path.join(root, file))).digest());
	}
	return hash.digest("hex");
}

/** Mirror the source, leaving build output and dependencies in place. */
export function syncSource(root, work) {
	fs.mkdirSync(work, { recursive: true });
	const manifest = path.join(work, ".keating-files.json");
	const before = fs.existsSync(manifest) ? JSON.parse(fs.readFileSync(manifest, "utf8")) : [];
	const files = sourceFiles(root);
	const current = new Set(files);
	for (const file of before) if (!current.has(file)) fs.rmSync(path.join(work, file), { force: true });
	// Written first: an interrupted copy still knows what it may need to remove.
	fs.writeFileSync(manifest, JSON.stringify([...new Set([...before, ...files])]));
	for (const file of files) {
		const from = path.join(root, file), to = path.join(work, file);
		const source = fs.readFileSync(from);
		if (fs.existsSync(to) && source.equals(fs.readFileSync(to))) continue;
		fs.mkdirSync(path.dirname(to), { recursive: true });
		fs.writeFileSync(to, source, { mode: fs.statSync(from).mode });
	}
	fs.writeFileSync(manifest, JSON.stringify(files));
	return files;
}

/** The app's dependencies and each plugin's own (npm run plugins:setup). */
function syncDependencies() {
	const plugins = fs.readdirSync(path.join(ROOT, "plugins"), { withFileTypes: true })
		.filter((entry) => entry.isDirectory() && fs.existsSync(path.join(ROOT, "plugins", entry.name, "node_modules")))
		.map((entry) => path.join("plugins", entry.name));
	for (const owner of [".", ...plugins]) {
		const from = path.join(ROOT, owner, "node_modules"), to = path.join(WORK, owner, "node_modules");
		const installed = path.join(from, ".package-lock.json");
		if (!fs.existsSync(installed)) {
			if (owner === ".") throw new Error("node_modules is missing. Run npm install in the checkout first.");
			continue;
		}
		const key = createHash("sha256").update(fs.readFileSync(installed)).digest("hex");
		const marker = path.join(to, ".keating-key");
		if (fs.existsSync(marker) && fs.readFileSync(marker, "utf8") === key) continue;
		say(`copying dependencies (${owner})`);
		fs.rmSync(to, { recursive: true, force: true });
		run("/bin/cp", ["-cRp", from, path.dirname(to)], ROOT); // -c: APFS clone, uses almost no space
		fs.writeFileSync(marker, key);
	}
}

function run(command, args, cwd = WORK, extra = {}) {
	const result = spawnSync(command, args, {
		cwd, stdio: ["ignore", 2, 2],
		env: cleanEnv({ PATH: `${path.dirname(process.execPath)}:${process.env.PATH}`, NEXT_TELEMETRY_DISABLED: "1", ...extra }),
	});
	if (result.status !== 0) throw new Error(`${path.basename(command)} ${args[0]} failed (${result.error?.message ?? result.signal ?? `exit ${result.status}`})`);
}

/** One build at a time, whether started by the app or a terminal. */
function lock() {
	const file = path.join(HOME, "build.pid");
	fs.mkdirSync(HOME, { recursive: true });
	const owner = Number(fs.readFileSync(file, { encoding: "utf8", flag: "a+" }));
	let alive = false;
	if (owner && owner !== process.pid) try { process.kill(owner, 0); alive = true; } catch { /* stale */ }
	if (alive) throw new Error(`another Keating build is running (process ${owner})`);
	fs.writeFileSync(file, String(process.pid));
	process.on("exit", () => fs.rmSync(file, { force: true }));
}

/** Returns "current" when nothing changed, otherwise leaves a verified app in STAGED. */
function build(installed) {
	lock();
	const files = syncSource(ROOT, WORK);
	const print = fingerprint(WORK, files);
	const base = JSON.parse(fs.readFileSync(path.join(WORK, "package.json"), "utf8")).version;
	if (print === installed) {
		fs.rmSync(STAGED, { recursive: true, force: true });
		return { status: "current", version: base };
	}
	const ready = readSourceBuild(path.join(STAGED, "Contents", "Resources"));
	if (ready?.fingerprint === print) return { status: "staged", version: ready.version };

	const stamp = new Date().toLocaleString("en-US", { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
	const version = `${base} (${stamp})`;
	report({ status: "building", version });
	say(`building ${version}`);
	syncDependencies();
	for (const output of ["dist", ".next/standalone"]) fs.rmSync(path.join(WORK, output), { recursive: true, force: true });
	const npm = path.join(path.dirname(process.execPath), "npm");
	const runNpm = (script, cwd) => run(fs.existsSync(npm) ? npm : "npm", ["run", script], cwd);
	// Generated from this source and type-checked with it, but ignored by git.
	for (const plugin of fs.readdirSync(path.join(WORK, "plugins"))) {
		const manifest = path.join(WORK, "plugins", plugin, "package.json");
		if (fs.existsSync(manifest) && JSON.parse(fs.readFileSync(manifest, "utf8")).scripts?.sdk) runNpm("sdk", path.dirname(manifest));
	}
	runNpm("build");
	run(process.execPath, ["scripts/smoke-provider-runtime.mjs"]);
	run(process.execPath, ["scripts/build-server.mjs"]);
	say("starting the new server once to check it");
	run(process.execPath, ["scripts/smoke-server.mjs", "--electron"]);
	say("packaging");
	run(process.execPath, ["node_modules/electron-builder/cli.js", "--mac", "dir", "--arm64", "--publish", "never",
		"-c.mac.identity=null", "-c.mac.notarize=false", "-c.npmRebuild=false"], WORK,
	{ CSC_IDENTITY_AUTO_DISCOVERY: "false", DEVELOPER_DIR: process.env.DEVELOPER_DIR ?? "/Applications/Xcode.app/Contents/Developer" });

	const app = path.join(WORK, "dist", "mac-arm64", "Keating.app");
	// npm and coding agents add temporary folders of their own to PATH.
	const userPath = process.env.PATH.split(":").filter((dir) => dir && !/node_modules\/|node-gyp-bin|\/\.claude\//.test(dir)).join(":");
	fs.writeFileSync(path.join(app, "Contents", "Resources", SOURCE_BUILD_FILE), JSON.stringify({
		root: ROOT, node: process.execPath, path: userPath, fingerprint: print, version,
	}, null, "\t"));
	// Local signature, no developer certificate. Must follow every bundle write.
	run("/usr/bin/codesign", ["--force", "--deep", "--sign", "-", app]);
	run("/usr/bin/codesign", ["--verify", "--deep", "--strict", app]);
	fs.rmSync(STAGED, { recursive: true, force: true });
	fs.mkdirSync(path.dirname(STAGED), { recursive: true });
	fs.renameSync(app, STAGED);
	return { status: "staged", version };
}

/** First install only: run every agent on the signed-in Claude Code account.
 *  An existing settings file is the user's and is never changed. */
export function seedSettings(userData) {
	const file = path.join(userData, "data", "settings.json");
	if (fs.existsSync(file)) return false;
	const slot = (id) => ({ model: { provider: "claude-code", id } });
	fs.mkdirSync(path.dirname(file), { recursive: true });
	fs.writeFileSync(file, JSON.stringify({
		version: 1,
		// Build when asked, not at every launch while work is half finished.
		general: { autoUpdate: false },
		claudeCode: { enabled: true },
		models: { strong: slot("opus"), cheap: slot("sonnet"), vision: slot("sonnet") },
	}, null, "\t"));
	return true;
}

function install() {
	const result = build(readSourceBuild(path.join(TARGET, "Contents", "Resources"))?.fingerprint);
	if (seedSettings(USER_DATA)) say("agents set to use your Claude Code account (Settings → Models to change)");
	if (result.status === "current") {
		say("the installed app already matches this checkout");
		run("/usr/bin/open", [TARGET], "/");
		return result;
	}
	const running = spawnSync("/usr/bin/pgrep", ["-fx", `${TARGET}/Contents/MacOS/Keating`], { encoding: "utf8" }).stdout.trim().split("\n")[0];
	if (running) {
		say("quitting the running app");
		process.kill(Number(running), "SIGTERM");
	}
	fs.mkdirSync(path.join(HOME, "previous"), { recursive: true });
	const swap = spawnSync("/bin/sh", swapArguments({ pid: running || 0, target: TARGET, relaunch: true }), { cwd: "/", env: cleanEnv(), stdio: ["ignore", 2, 2] });
	if (swap.status !== 0) throw new Error("the new build was not installed");
	return result;
}

if (process.argv[1] && fs.realpathSync(process.argv[1]) === fs.realpathSync(fileURLToPath(import.meta.url))) {
	const [command, flag, value] = process.argv.slice(2);
	try {
		if (process.platform !== "darwin" || process.arch !== "arm64") throw new Error("source builds support Apple Silicon Macs only");
		if (command === "build") report(build(flag === "--installed" ? value : undefined));
		else if (command === "install") report(install());
		else throw new Error("usage: desktop-source.mjs build | install");
	} catch (error) {
		say(`FAILED: ${error.message}`);
		process.exitCode = 1;
	}
}
