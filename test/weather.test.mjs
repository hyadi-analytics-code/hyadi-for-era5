import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { adapter, toPeriods } from "../server/adapter.mjs";
import { CdsClient } from "../server/client.mjs";
import { validate } from "../server/core/mcp.mjs";
import { createTools, zone } from "../server/core/weather.mjs";
import { made, sample, start } from "./mock.mjs";

const HOUR = 3_600_000;
async function setup(options = {}, client = {}) {
  const mock = await start(options), dir = mkdtempSync(path.join(tmpdir(), "era5-")), cds = new CdsClient({ apiKey: "secret", baseUrl: mock.url, pollMs: 2, cacheDir: path.join(dir, "cache"), now: () => Date.UTC(2026, 11, 24), ...client });
  const tools = createTools(adapter(cds), dir);
  const run = async (name, input) => { const t = tools.find((x) => x.name === name); return t.run(validate(t.inputSchema, input)); };
  return { ...mock, dir, cds, run };
}
const here = [{ name: "A", latitude: 35, longitude: 10, time_zone: "UTC+1" }];
const cell = (t, row, name) => t.rows[row][t.columns.indexOf(name)];
const near = (a, b, by) => assert.ok(Math.abs(a - b) <= by, `${a} is not within ${by} of ${b}`);

test("real ERA5 values: the hour ends at its time stamp", async (t) => {
  const s = await setup(); t.after(s.close);
  const r = await s.run("get_timeseries", { locations: [{ name: "M", latitude: 40.45, longitude: -3.7, time_zone: "UTC" }], start: "2025-06-21", end: "2025-06-22", resolution: "hourly" });
  const raw = sample.data.madrid;
  assert.equal(r.rows.length, 24);
  assert.equal(cell(r, 11, "period_start"), "2025-06-21T11:00:00Z"); assert.equal(cell(r, 11, "period_end"), "2025-06-21T12:00:00Z");
  near(cell(r, 11, "ghi_w_m2"), raw["2025-06-21T12:00:00"].ssrd / 3600, 0.05);
  near(cell(r, 11, "air_temp_c"), (raw["2025-06-21T11:00:00"].t2m + raw["2025-06-21T12:00:00"].t2m) / 2 - 273.15, 0.01);
  // On a mostly clear day, a wrong hour would put the beam far off what clear sky allows.
  for (let h = 6; h < 14; h++) { const dni = cell(r, h, "dni_w_m2"); assert.ok(dni > 550 && dni < 950, `DNI ${dni} at ${h}`); }
});

test("monthly totals match the source, in local months", async (t) => {
  const s = await setup(); t.after(s.close);
  const r = await s.run("get_monthly_summary", { locations: here, start: "2023-01-01", end: "2025-01-01" });
  let sum = 0;
  for (let end = Date.UTC(2023, 1, 28, 23) + HOUR; end <= Date.UTC(2023, 2, 31, 23); end += HOUR) sum += made(end, 35, 10).ssrd / 3.6e6;
  assert.equal(cell(r.months, 2, "period_start"), "2023-03-01"); assert.equal(cell(r.months, 2, "period_end"), "2023-04-01"); near(cell(r.months, 2, "ghi_kwh_m2"), sum, 0.002);
  assert.equal(r.months.rows.length, 24); assert.equal(r.years.rows.length, 2);
  assert.equal(cell(r.months, 0, "complete_percent"), 100); near(cell(r.months, 0, "precipitation_mm"), 74.4, 0.001); assert.equal(cell(r.months, 0, "wind_speed_m_s"), 5);
  assert.equal(r.calendar_months.rows.length, 12); assert.equal(cell(r.calendar_months, 0, "years"), 2);
});

test("missing hours stay missing, and incomplete months do not enter the averages", async (t) => {
  const s = await setup({ drop: (at) => at > Date.UTC(2023, 0, 10) && at < Date.UTC(2023, 0, 20) }); t.after(s.close);
  const r = await s.run("get_monthly_summary", { locations: here, start: "2023-01-01", end: "2025-01-01" });
  assert.ok(cell(r.months, 0, "complete_percent") < 75); assert.equal(cell(r.calendar_months, 0, "years"), 1); assert.ok(r.notes.some((n) => n.includes("missing")));
});

test("daylight saving days have 23 and 25 hours and are complete", async (t) => {
  const s = await setup(); t.after(s.close);
  const at = [{ latitude: 40, longitude: -5, time_zone: "Europe/Madrid" }];
  const r = await s.run("get_timeseries", { locations: at, start: "2024-03-30", end: "2024-04-02" });
  assert.deepEqual(r.rows.map((x) => x[r.columns.indexOf("complete_percent")]), [100, 100, 100]);
  assert.equal((await s.run("get_timeseries", { locations: at, start: "2024-03-31", end: "2024-04-01", resolution: "hourly" })).rows.length, 23);
  assert.equal(zone(undefined, -102.5).name, "UTC-7"); assert.equal(zone("UTC+5:30").offset(0), 5.5 * HOUR); assert.throws(() => zone("Mars/One"), /time zone/);
});

test("tracker: summer gain, and the options matter", async (t) => {
  const s = await setup(); t.after(s.close);
  const ask = (more) => s.run("transpose_tracker", { locations: here, start: "2024-06-01", end: "2024-07-01", ...more });
  const base = await ask({}), wide = await ask({ backtrack: false }), flat = await ask({ max_angle: 0 });
  const gain = cell(base, 0, "tracker_gain_percent");
  assert.ok(gain > 15 && gain < 40, `gain ${gain}`); assert.ok(cell(wide, 0, "poa_kwh_m2") > cell(base, 0, "poa_kwh_m2")); near(cell(flat, 0, "tracker_gain_percent"), 0, 1);
  near(["beam", "sky", "ground"].reduce((x, p) => x + cell(base, 0, `poa_${p}_kwh_m2`), 0), cell(base, 0, "poa_kwh_m2"), 0.01);
  assert.equal(s.state.posts.length, 1, "later requests use the saved copy");
});

test("a slow job is picked up again, not queued twice, and the key stays with the CDS", async (t) => {
  const s = await setup({ polls: 1e9 }, { waitMs: 20 }); t.after(s.close);
  const ask = () => s.run("get_timeseries", { locations: here, start: "2024-01-01", end: "2024-01-03" });
  await assert.rejects(ask, /still preparing/);
  s.finish();
  assert.equal((await ask()).rows.length, 2);
  assert.equal(s.state.posts.length, 1);
  const q = await setup(); t.after(q.close);
  await q.run("get_timeseries", { locations: here, start: "2024-01-01", end: "2024-01-03" });
  assert.equal(q.state.leaked, false); assert.deepEqual(q.state.posts[0].date, ["2023-12-31/2024-01-02"]);
});

test("clear messages for a wrong key, licence, failed job, dates and size", async (t) => {
  const day = { locations: here, start: "2024-01-01", end: "2024-01-03" };
  const bad = await setup({}, { apiKey: "wrong" }), none = await setup({}, { apiKey: undefined }), lic = await setup({ licence: false }), fail = await setup({ fail: true }), ok = await setup();
  for (const s of [bad, none, lic, fail, ok]) t.after(s.close);
  await assert.rejects(bad.run("get_timeseries", day), /401.*not valid/); await assert.rejects(none.run("get_timeseries", day), /not set/);
  await assert.rejects(lic.run("get_timeseries", day), /accept its licence/); await assert.rejects(fail.run("get_timeseries", day), /cost limits/);
  await assert.rejects(ok.run("get_timeseries", { ...day, end: "2024-01-01" }), /after the start/); await assert.rejects(ok.run("get_timeseries", { ...day, start: "2024-02-30" }), /not a date/);
  await assert.rejects(ok.run("get_timeseries", { ...day, start: "2026-12-23", end: "2026-12-24" }), /delay/); await assert.rejects(ok.run("get_timeseries", { ...day, end: "2024-06-01", resolution: "hourly" }), /save_dataset/);
  await assert.rejects(ok.run("get_timeseries", { ...day, locations: [...here, ...here] }), /same name/); await assert.rejects(ok.run("get_timeseries", { ...day, locations: [...here, { latitude: 1, longitude: 2 }], max_requests: 1 }), /max_requests/);
  const late = await ok.run("get_timeseries", { ...day, start: "2026-12-10", end: "2026-12-24" });
  assert.ok(late.notes.some((n) => n.includes("stops at 2026-12-18"))); assert.ok(late.notes.some((n) => n.includes("preliminary")));
});

test("saved CSV tables join on site_id", async (t) => {
  const s = await setup(); t.after(s.close);
  const r = await s.run("save_dataset", { locations: [{ ...here[0], site_id: "7", name: "Plant, one" }, { latitude: 36, longitude: 11 }], start: "2024-01-01", end: "2024-02-01", format: "csv", include_tracker: true });
  assert.deepEqual(readdirSync(r.saved).sort(), ["about.csv", "calendar_months.csv", "daily.csv", "monthly.csv", "sites.csv", "timeseries.csv", "yearly.csv"]);
  const monthly = readFileSync(path.join(r.saved, "monthly.csv"), "utf8").split("\r\n");
  assert.ok(monthly[0].startsWith("site_id,site_name,period_start,period_end,complete_percent,ghi_kwh_m2")); assert.ok(monthly[0].includes("poa_kwh_m2")); assert.ok(monthly[1].startsWith('7,"Plant, one",2024-01-01,2024-02-01,100,'));
  assert.equal(r.tables.timeseries, 2 * 744);
});

test("beam above the global value and small negatives do not get through", () => {
  const [p] = toPeriods([{ t: HOUR, ssrd: -1, fdir: 5, t2m: 280 }], 0, HOUR);
  assert.equal(p.ghi, 0); assert.equal(toPeriods([{ t: 0, t2m: 280 }], 0, HOUR).length, 0);
});
