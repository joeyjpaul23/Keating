"use strict";
/**
 * Updates for a copy of Keating built from the owner's own checkout.
 *
 * `npm run desktop:install` writes source-build.json into the bundle: which
 * checkout it came from, and a fingerprint of the source. A bundle with that
 * file updates from the checkout and never contacts the release feed, which
 * belongs to upstream LearnHarness.
 *
 * createSourceUpdater() has the part of electron-updater's interface that
 * main.cjs uses, so the menu, Settings row, banner and install-on-quit are
 * shared. "Downloading" here means building in a separate folder
 * (scripts/desktop-source.mjs). The installed app is untouched until the
 * finished build has started successfully and the user restarts or quits.
 */
const { spawn } = require("node:child_process");
const { EventEmitter } = require("node:events");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const SOURCE_BUILD_FILE = "source-build.json";
const RESULT_PREFIX = "KEATING_RESULT ";
/** Same volume as /Applications, so the swap is two renames. */
const buildHome = (home = os.homedir()) => path.join(home, "Library", "Caches", "Keating-build");

/** Bundle metadata, or null for a release build. */
function readSourceBuild(resourcesPath) {
	if (typeof resourcesPath !== "string") return null;
	try {
		const info = JSON.parse(fs.readFileSync(path.join(resourcesPath, SOURCE_BUILD_FILE), "utf8"));
		return ["root", "node", "path", "fingerprint", "version"].every((key) => typeof info?.[key] === "string" && info[key]) ? info : null;
	} catch {
		return null;
	}
}

/** The caller's shell or agent variables must not reach the app: an API key
 *  there could change how Claude Code bills. */
function cleanEnv(extra = {}) {
	const env = { PATH: "/usr/bin:/bin:/usr/sbin:/sbin" };
	for (const name of ["HOME", "USER", "LOGNAME", "SHELL", "TMPDIR", "LANG"]) if (process.env[name]) env[name] = process.env[name];
	return { ...env, ...extra };
}

/** Waits for the app to exit, swaps bundles, and restores the old one if the
 *  swap fails. Arguments are positional; no path is interpolated. */
const SWAP_SCRIPT = `
pid="$1"; target="$2"; staged="$3"; previous="$4"; relaunch="$5"
if [ "$pid" != 0 ]; then
	tries=0
	while kill -0 "$pid" 2>/dev/null; do
		tries=$((tries + 1)); [ "$tries" -gt 150 ] && { echo "Keating did not quit; update not installed"; exit 1; }
		sleep 0.2
	done
fi
status=0
if [ ! -d "$staged" ]; then
	echo "no finished build at $staged"; status=1
elif ! rm -rf "$previous" || { [ -e "$target" ] && ! mv "$target" "$previous"; }; then
	echo "could not move the installed app"; status=1
elif ! mv "$staged" "$target"; then
	echo "could not install the new build; restoring the old one"; status=1
	[ -e "$previous" ] && mv "$previous" "$target"
else
	echo "installed $target"
fi
[ "$relaunch" = 1 ] && /usr/bin/open "$target"
exit $status
`;

function swapArguments({ pid, target, home = buildHome(), relaunch }) {
	return ["-c", SWAP_SCRIPT, "keating-swap", String(pid), target,
		path.join(home, "staged", "Keating.app"), path.join(home, "previous", "Keating.app"), relaunch ? "1" : "0"];
}

function createSourceUpdater(info, { app, spawnProcess = spawn, home = buildHome(), logFile = path.join(home, "update.log"), target = path.resolve(process.resourcesPath, "..", "..") }) {
	const updater = new EventEmitter();
	let running = null;
	let child = null;
	let staged = false;
	let swapping = false;
	const openLog = () => {
		fs.mkdirSync(home, { recursive: true });
		return fs.openSync(logFile, "a");
	};

	function run() {
		return new Promise((resolve, reject) => {
			const log = openLog();
			let output = "";
			// Own process group, so quitting stops the whole build.
			child = spawnProcess(info.node, [path.join(info.root, "scripts", "desktop-source.mjs"), "build", "--installed", info.fingerprint], {
				cwd: info.root, env: cleanEnv({ PATH: info.path }), detached: true, stdio: ["ignore", "pipe", log],
			});
			fs.closeSync(log);
			child.stdout.setEncoding("utf8");
			child.stdout.on("data", (chunk) => {
				output += chunk;
				let end;
				while ((end = output.indexOf("\n")) !== -1) {
					const line = output.slice(0, end);
					output = output.slice(end + 1);
					if (!line.startsWith(RESULT_PREFIX)) continue;
					const result = JSON.parse(line.slice(RESULT_PREFIX.length));
					if (result.status === "building") updater.emit("update-available", { version: result.version });
					else resolve(result);
				}
			});
			child.once("error", reject);
			child.once("close", (code) => {
				child = null;
				reject(new Error(`build stopped (exit ${code}); see ${logFile}`)); // no-op after a result
			});
		});
	}

	updater.checkForUpdates = () => {
		if (running) return running;
		updater.emit("checking-for-update");
		running = run().then((result) => {
			if (result.status === "staged") {
				staged = true;
				updater.emit("update-downloaded", { version: result.version });
			} else {
				// The checkout was put back to what is installed.
				staged = false;
				updater.emit("update-not-available", { version: info.version });
			}
			return { updateInfo: { version: result.version } };
		}).finally(() => { running = null; });
		return running;
	};

	function swap(relaunch) {
		if (swapping) return;
		swapping = true;
		const log = openLog();
		spawnProcess("/bin/sh", swapArguments({ pid: process.pid, target, home, relaunch }), {
			cwd: "/", env: cleanEnv(), detached: true, stdio: ["ignore", log, log],
		}).unref();
		fs.closeSync(log);
	}
	updater.quitAndInstall = () => {
		swap(true); // also reopens the app if the finished build has since gone
		app.quit();
	};
	app.on("quit", () => {
		if (child?.pid) {
			try { process.kill(-child.pid, "SIGTERM"); } catch { /* already gone */ }
		} else if (staged && updater.autoInstallOnAppQuit) swap(false);
	});
	return updater;
}

module.exports = { SOURCE_BUILD_FILE, RESULT_PREFIX, buildHome, readSourceBuild, cleanEnv, swapArguments, createSourceUpdater };
