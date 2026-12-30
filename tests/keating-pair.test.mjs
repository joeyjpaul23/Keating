import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import WebSocket from "ws";
test(
  "pairing rejects a bad code and returns a QR to the host",
  { timeout: 8000 },
  async (t) => {
    const child = spawn(process.execPath, ["scripts/board-pair.mjs"]);
    t.after(() => child.kill());
    const pin = String((await once(child.stdout, "data"))[0]).split(" ")[3];
    const connect = async (code) => {
      const s = new WebSocket("ws://127.0.0.1:4872");
      t.after(() => s.terminate());
      await once(s, "open");
      s.send(code);
      return s;
    };
    await once(await connect("bad"), "close");
    const s = await connect(pin);
    const [m] = await once(s, "message");
    assert.match(JSON.parse(m).qr, /^data:image\/png/);
    // The tablet page imports the merge and label rules it shares with the Mac.
    const model = await fetch("http://127.0.0.1:4872/board-model.js");
    assert.equal(model.status, 200);
    assert.match(await model.text(), /export function mergeBoards/);
  },
);
