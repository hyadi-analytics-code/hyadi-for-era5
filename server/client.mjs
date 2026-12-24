// Reads ERA5 hourly time series for one point from the Copernicus Climate Data Store (CDS).
import { createHash } from "node:crypto";
import { mkdir, readFile, readdir, rename, writeFile } from "node:fs/promises";
import path from "node:path";
import { unzip } from "./unzip.mjs";

const DATASET = "reanalysis-era5-single-levels-timeseries";
const HOST = "https://cds.climate.copernicus.eu";
export const HOUR = 3_600_000, DAY = 24 * HOUR, FIRST_DAY = "1940-01-01", DELAY_DAYS = 6, FINAL_AFTER_DAYS = 100;

// ERA5 short name in the CSV -> name used in requests. All are always read, so that one download serves every action.
export const VARIABLES = {
  ssrd: "surface_solar_radiation_downwards", fdir: "total_sky_direct_solar_radiation_at_surface",
  t2m: "2m_temperature", d2m: "2m_dewpoint_temperature", sp: "surface_pressure",
  u10: "10m_u_component_of_wind", v10: "10m_v_component_of_wind",
  tp: "total_precipitation", tcc: "total_cloud_cover", sst: "sea_surface_temperature",
};

export class ApiError extends Error { constructor(message, status) { super(message); this.status = status; } }

// An unset option can reach us empty or as the literal "${...}" placeholder.
export const setting = (name, env = process.env) => {
  const value = (env[name] ?? "").trim();
  return value === "" || value.startsWith("${") ? undefined : value;
};
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
export const isoDay = (ms) => new Date(ms).toISOString().slice(0, 10);

// The nearest point of the 0.25 degree grid.
export const gridPoint = (lat, lon) => {
  const snap = (v) => Math.round(v * 4) / 4 + 0;
  const x = snap(lon);
  return { latitude: snap(lat), longitude: x >= 180 ? x - 360 : x };
};

const HINTS = {
  401: "The CDS API key is missing or not valid. Copy it again from your profile on cds.climate.copernicus.eu.",
  403: "Sign in at cds.climate.copernicus.eu, open the Download tab of 'ERA5 hourly time-series data on single levels', and accept its licence once. Then try again.",
};

export function parseCsv(text) {
  const [head, ...lines] = text.replace(/^\uFEFF/, "").trim().split(/\r?\n/), names = head.split(",").map((n) => n.trim());
  const at = names.indexOf("valid_time");
  if (at < 0) throw new Error("The ERA5 file has no valid_time column, so its layout may have changed.");
  return lines.map((line) => {
    const cells = line.split(","), stamp = cells[at].trim().replace(" ", "T").replace(/(\.\d+)?Z?$/, "");
    const row = { t: Date.parse(`${stamp.length === 10 ? `${stamp}T00:00:00` : stamp}Z`) };
    if (Number.isNaN(row.t)) throw new Error(`Could not read the time "${cells[at]}" in the ERA5 file.`);
    names.forEach((n, i) => { if (i !== at && cells[i]?.trim() && Number.isFinite(Number(cells[i]))) row[n] = Number(cells[i]); });
    return row;
  });
}

export class CdsClient {
  constructor({ apiKey, cacheDir, baseUrl = HOST, waitMs = 45_000, pollMs = 1_500, now = Date.now } = {}) {
    Object.assign(this, { apiKey, cacheDir, api: `${baseUrl}/api/retrieve/v1`, waitMs, pollMs, now, jobs: new Map(), busy: new Map() });
    this.local = /^http:\/\/(127\.0\.0\.1|localhost)(:|$)/.test(baseUrl);
  }

  async call(url, options = {}) {
    if (!this.apiKey) throw new ApiError("The CDS API key is not set. Create a free account at cds.climate.copernicus.eu, copy the API key from your profile, and add it in the plugin settings.");
    // Checked here because fetch would repeat such a key, in full, in its own error message
    if (!/^[\x21-\x7e]+$/.test(this.apiKey)) throw new ApiError("The CDS API key contains a space, a line break or another character that does not belong in a key. Copy it again and enter it in the plugin settings.");
    for (let attempt = 0; ; attempt++) {
      // Redirects are refused so that the key can never follow one to another host.
      const res = await fetch(url, { ...options, redirect: "error", signal: AbortSignal.timeout(60_000), headers: { "PRIVATE-TOKEN": this.apiKey, accept: "application/json", ...options.headers } });
      if (res.ok) return res.json();
      const text = await res.text();
      let body = {};
      try { body = JSON.parse(text); } catch { /* not JSON */ }
      // A repeated POST could queue the same job twice, so only 429, which means it was not accepted, is tried again.
      if ((res.status === 429 || (!options.method && res.status >= 502 && res.status <= 504)) && attempt < 4) {
        await sleep(Math.min(Number(res.headers.get("retry-after")) || 2 ** attempt, 30) * (this.local ? 1 : 1000));
        continue;
      }
      const detail = [body.title, body.detail].filter((v) => typeof v === "string").join(": ") || text.slice(0, 300);
      throw new ApiError(`The Climate Data Store returned HTTP ${res.status}. ${HINTS[res.status] ? `${HINTS[res.status]} ` : ""}${detail.slice(0, 400)}`.trim(), res.status);
    }
  }

  lastDay() { return isoDay(this.now() - DELAY_DAYS * DAY); }

  // Hourly rows for whole UTC days, both included: { grid, rows: [{ t, ssrd, ... }], retrieved_at }
  async hourly(lat, lon, from, to) {
    const grid = gridPoint(lat, lon), key = `${grid.latitude}_${grid.longitude}`;
    const cached = await this.fromCache(key, from, to);
    if (cached) return { grid, ...cached };
    const id = `${key}_${from}_${to}`;
    if (!this.busy.has(id)) this.busy.set(id, this.download(id, grid, from, to).finally(() => this.busy.delete(id)));
    return { grid, ...(await this.busy.get(id)) };
  }

  async download(id, grid, from, to) {
    const job = this.jobs.get(id) ?? (await this.call(`${this.api}/processes/${DATASET}/execution`, {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ inputs: { variable: Object.values(VARIABLES), location: grid, date: [`${from}/${to}`], data_format: "csv" } }),
    })).jobID;
    if (!/^[\w-]+$/.test(job ?? "")) throw new Error("The Climate Data Store did not return a job number.");
    this.jobs.set(id, job);
    const started = Date.now();
    for (let pause = this.pollMs; ; pause = Math.min(pause * 1.4, 10_000)) {
      const { status } = await this.call(`${this.api}/jobs/${job}`);
      if (status === "successful") break;
      if (!["accepted", "running"].includes(status)) {
        this.jobs.delete(id);
        const why = await this.call(`${this.api}/jobs/${job}/results`).then(() => "", (err) => err.message);
        throw new Error(`The Climate Data Store could not finish this request (${status}). ${why}`.trim());
      }
      if (Date.now() - started > this.waitMs) throw new Error(`The Climate Data Store is still preparing this data (${status}). Nothing is lost: repeat the same request in a few minutes and it continues with the same job.`);
      await sleep(pause);
    }
    const href = (await this.call(`${this.api}/jobs/${job}/results`)).asset?.value?.href;
    const url = new URL(href, this.api);
    if (url.protocol !== "https:" && !this.local) throw new Error("The download address does not use https.");
    const res = await fetch(url, { signal: AbortSignal.timeout(300_000) }); // the file store needs no key, so it gets none
    if (!res.ok) { this.jobs.delete(id); throw new ApiError(`The ERA5 file could not be downloaded (HTTP ${res.status}). Try again.`, res.status); }
    const body = Buffer.from(await res.arrayBuffer());
    const files = body.subarray(0, 2).toString("latin1") === "PK" ? unzip(body).filter((f) => f.name.endsWith(".csv")).map((f) => f.data) : [body];
    const byTime = new Map();
    for (const file of files) for (const row of parseCsv(file.toString("utf8"))) byTime.set(row.t, { ...byTime.get(row.t), ...row });
    const all = [...byTime.values()].sort((a, b) => a.t - b.t);
    if (!all.length) throw new Error("ERA5 returned no values for this place and period.");
    const { latitude, longitude } = all[0];
    if (Math.abs(latitude - grid.latitude) > 0.13 || Math.abs(((longitude - grid.longitude + 540) % 360) - 180) > 0.13) throw new Error("ERA5 returned a different place than the one asked for.");
    const rows = all.map(({ latitude: _a, longitude: _b, ...row }) => row);
    for (const name of ["ssrd", "fdir", "t2m"]) if (!rows.some((r) => name in r)) throw new Error(`ERA5 returned no ${VARIABLES[name]}, so the layout of the file may have changed.`);
    const result = { rows, retrieved_at: new Date(this.now()).toISOString() };
    await this.toCache(id, result);
    this.jobs.delete(id);
    return result;
  }

  async fromCache(key, from, to) {
    if (!this.cacheDir) return undefined;
    for (const name of await readdir(this.cacheDir).catch(() => [])) {
      const m = /^(.+)_(\d{4}-\d\d-\d\d)_(\d{4}-\d\d-\d\d)-([0-9a-f]{8})\.json$/.exec(name);
      if (!m || m[1] !== key || m[2] > from || m[3] < to || m[4] !== LAYOUT) continue;
      try {
        const saved = JSON.parse(await readFile(path.join(this.cacheDir, name), "utf8")), got = Date.parse(saved.retrieved_at);
        // Recent months are preliminary and can still be corrected, so they are read again after a day.
        if (Date.parse(to) > got - FINAL_AFTER_DAYS * DAY && this.now() - got > DAY) continue;
        const a = Date.parse(from), b = Date.parse(to) + DAY;
        const rows = saved.t.map((t, i) => ({ t, ...Object.fromEntries(Object.entries(saved.values).flatMap(([n, v]) => (v[i] === null ? [] : [[n, v[i]]]))) }));
        return { rows: rows.filter((r) => r.t >= a && r.t < b), retrieved_at: saved.retrieved_at };
      } catch { /* a damaged file is read again from the source */ }
    }
    return undefined;
  }

  async toCache(id, { rows, retrieved_at }) {
    if (!this.cacheDir) return;
    const values = Object.fromEntries(Object.keys(VARIABLES).map((n) => [n, rows.map((r) => r[n] ?? null)]));
    try {
      await mkdir(this.cacheDir, { recursive: true });
      const file = path.join(this.cacheDir, `${id}-${LAYOUT}.json`), part = `${file}.${process.pid}.part`;
      await writeFile(part, JSON.stringify({ retrieved_at, t: rows.map((r) => r.t), values }));
      await rename(part, file);
    } catch { /* the cache only saves time */ }
  }
}
const LAYOUT = createHash("sha256").update(JSON.stringify(VARIABLES)).digest("hex").slice(0, 8);
