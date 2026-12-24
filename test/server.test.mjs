import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { createInterface } from "node:readline";
import { test } from "node:test";
import { start } from "./mock.mjs";

test("the server answers over stdio and saves a workbook", async (t) => {
  const mock = await start(), dir = mkdtempSync(path.join(tmpdir(), "era5-"));
  const child = spawn(process.execPath, [path.join(import.meta.dirname, "../server/index.mjs")], { env: { ...process.env, CDS_API_KEY: "secret", ERA5_OUTPUT_DIR: dir, ERA5_TEST_URL: mock.url }, stdio: ["pipe", "pipe", "inherit"] });
  t.after(() => { child.kill(); mock.close(); });
  const waiting = new Map(); let n = 0;
  createInterface({ input: child.stdout }).on("line", (line) => { const m = JSON.parse(line); waiting.get(m.id)(m); });
  const ask = (method, params) => new Promise((ok) => { waiting.set(++n, ok); child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id: n, method, params })}\n`); });
  assert.equal((await ask("initialize", { protocolVersion: "2025-06-18" })).result.serverInfo.name, "era5");
  assert.deepEqual((await ask("tools/list")).result.tools.map((x) => x.name), ["get_grid_point", "get_timeseries", "get_monthly_summary", "transpose_tracker", "save_dataset"]);
  const saved = (await ask("tools/call", { name: "save_dataset", arguments: { locations: [{ name: "A", latitude: 35, longitude: 10 }], start: "2024-01-01", end: "2024-03-01", include_tracker: true } })).result;
  assert.ok(!saved.isError, saved.content[0].text); assert.match(JSON.parse(saved.content[0].text).saved, /\.xlsx$/);
  const wrong = (await ask("tools/call", { name: "get_timeseries", arguments: { latitude: 1 } })).result;
  assert.equal(wrong.isError, true);
});
