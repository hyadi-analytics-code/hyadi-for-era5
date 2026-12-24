// The actions and tables shared by the Hyadi weather plugins. A platform supplies an adapter:
//   platform, folder, attribution, limits   texts, and the start of file names
//   steps, trackerStep                      native steps in minutes, and the one used for tracker maths. Add 1440 if the platform has its own
//                                           daily totals: they are then read for daily, monthly and yearly results without a tracker
//   variables                               names from MEANS, SUMS and "wind_direction_deg" that it can give besides irradiance
//   site(location)                          extra columns for the sites table, such as the grid point
//   read(location, start, end, step, variables)   { periods, notes }. start and end are in ms. Each period has start and end in ms,
//                                           then ghi with dni and dhi, or with one of bhi (beam on the horizontal), dni, dhi. Missing values are left out or null. A 1440-minute period
//                                           is one local day with mean W/m2, and can also have air_temp_min_c and air_temp_max_c
//   estimate(location, start, end, step, { platformTracker })   API requests this needs, 0 if already saved
//   readTracker(location, start, end, step, tracker)            optional: { periods: [{ start, end, poa }], notes }, the platform's own tracker value
import { save, saveFolder } from "./files.mjs";
import { splitBeam, sunSteps, transpose } from "./solar.mjs";
import { MAX_ROWS, workbook } from "./workbook.mjs";

const HOUR = 3_600_000, DAY = 24 * HOUR, INLINE = 1_500, MAX_SITES = 20;
const MEANS = { air_temp_c: 2, dew_point_c: 2, relative_humidity_percent: 1, wind_speed_m_s: 2, pressure_hpa: 1, cloud_cover_percent: 1 };
const SUMS = { precipitation_mm: 2 };
const LIGHT = ["ghi", "dni", "dhi"], TRACKED = ["poa", "poa_beam", "poa_sky", "poa_ground"], PLATFORM = "platform_poa";
const FINE = { "5minute": 5, "10minute": 10, "15minute": 15, "30minute": 30, hourly: 60 };
const round = (v, digits) => (Number.isFinite(v) ? Number(v.toFixed(digits)) : undefined);
const iso = (ms) => new Date(ms).toISOString().replace(".000", "");

// "Europe/Madrid", "UTC+5:30", or nothing: then a fixed offset from the longitude, so that no solar day is cut in two.
export function zone(name, longitude) {
  if (!name) { const h = Math.round(longitude / 15); name = `UTC${h < 0 ? "-" : "+"}${Math.abs(h)}`; }
  const fixed = /^(?:UTC|GMT)(?:([+-])(\d{1,2})(?::?(\d\d))?)?$/i.exec(name);
  if (fixed) {
    const offset = fixed[1] ? (fixed[1] === "-" ? -1 : 1) * (Number(fixed[2]) * HOUR + Number(fixed[3] ?? 0) * 60_000) : 0;
    if (Math.abs(offset) > 14 * HOUR) throw new Error(`"${name}" is not a time zone.`);
    return { name, offset: () => offset };
  }
  let format;
  try { format = new Intl.DateTimeFormat("en-US", { timeZone: name, hourCycle: "h23", year: "numeric", month: "numeric", day: "numeric", hour: "numeric", minute: "numeric", second: "numeric" }); }
  catch { throw new Error(`"${name}" is not a time zone. Use a name such as America/Mexico_City, or an offset such as UTC-6.`); }
  const known = new Map(); // offsets only change on the quarter hour
  return { name, offset(ms) {
    const slot = Math.floor(ms / 900_000);
    if (!known.has(slot)) {
      const p = Object.fromEntries(format.formatToParts(slot * 900_000).map(({ type, value }) => [type, Number(value)]));
      known.set(slot, Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second) - slot * 900_000);
    }
    return known.get(slot);
  } };
}

// The moment a local date begins.
function midnight(date, tz) {
  const local = /^\d{4}-\d\d-\d\d$/.test(date) ? Date.parse(`${date}T00:00:00Z`) : NaN;
  if (Number.isNaN(local) || new Date(local).toISOString().slice(0, 10) !== date) throw new Error(`"${date}" is not a date. Write it as YYYY-MM-DD.`);
  return local - tz.offset(local - tz.offset(local));
}

const LENGTH = { daily: 10, monthly: 7, yearly: 4 };
const nextLabel = (label) => {
  const [y, m = 1, d = 1] = label.split("-").map(Number);
  return new Date(label.length === 10 ? Date.UTC(y, m - 1, d + 1) : label.length === 7 ? Date.UTC(y, m, 1) : Date.UTC(y + 1, 0, 1)).toISOString().slice(0, 10);
};
const firstDay = (label) => label + "-01-01".slice(label.length === 4 ? 0 : label.length === 7 ? 3 : 6);

// Every period with its light split in beam and diffuse, and the tracker values when one is given.
function enrich(periods, { latitude, longitude, tracker }) {
  let limited = 0;
  const rows = periods.map((given) => {
    const p = Object.fromEntries(Object.entries(given).filter(([, v]) => Number.isFinite(v))), row = { start: p.start, end: p.end };
    for (const name of [...Object.keys(MEANS), ...Object.keys(SUMS), "wind_direction_deg", "air_temp_min_c", "air_temp_max_c"]) if (name in p) row[name] = p[name];
    if (!("ghi" in p)) return row;
    if (p.end - p.start >= DAY) return Object.assign(row, { ghi: p.ghi, dni: p.dni, dhi: p.dhi }); // a daily total cannot be split
    const steps = sunSteps(p.start, p.end, latitude, longitude), light = splitBeam(p, steps);
    if (light.limited) limited++;
    Object.assign(row, { ghi: light.ghi, dni: light.dni, dhi: light.dhi });
    if (tracker) {
      const t = transpose(light, steps, tracker, { model: tracker.sky_model, albedo: tracker.albedo });
      Object.assign(row, { poa: t.poa, poa_beam: t.beam, poa_sky: t.sky, poa_ground: t.ground, tracker_angle_deg: t.angle, incidence_deg: t.incidence, solar_zenith_deg: t.zenith, solar_azimuth_deg: t.azimuth, backtracking: steps.up.length ? t.backtracking : undefined });
    }
    return row;
  });
  return { rows, limited };
}

// Joins short periods into longer ones. A value is left out unless all of its parts are there. Angles are those of the middle part.
export function coarsen(rows, from, to) {
  if (from === to) return rows;
  const groups = new Map(), size = to * 60_000, parts = to / from;
  for (const r of rows) { const key = Math.floor(r.start / size) * size; groups.set(key, [...(groups.get(key) ?? []), r]); }
  return [...groups].map(([start, list]) => {
    const out = { ...(list.length === parts ? list[Math.floor(parts / 2)] : {}), start, end: start + size };
    for (const n of [...LIGHT, ...TRACKED, PLATFORM, ...Object.keys(MEANS), ...Object.keys(SUMS)]) {
      const values = list.map((r) => r[n]).filter(Number.isFinite);
      if (values.length === parts) out[n] = values.reduce((s, v) => s + v, 0) / (n in SUMS ? 1 : parts); else delete out[n];
    }
    return out;
  });
}

const fineColumns = (tracker) => ["site_id", "site_name", "period_start", "period_end", ...LIGHT.map((n) => `${n}_w_m2`), ...(tracker ? [...TRACKED.map((n) => `${n}_w_m2`), "tracker_angle_deg", "incidence_deg", "backtracking", "solar_zenith_deg", "solar_azimuth_deg", `${PLATFORM}_w_m2`] : []), ...Object.keys(MEANS), "wind_direction_deg", ...Object.keys(SUMS)];
const fine = (rows, tracker) => rows.map((r) => {
  const out = { period_start: iso(r.start), period_end: iso(r.end) };
  for (const n of [...LIGHT, ...(tracker ? [...TRACKED, PLATFORM] : [])]) out[`${n}_w_m2`] = round(r[n], 1);
  if (tracker) { for (const n of ["tracker_angle_deg", "incidence_deg", "solar_zenith_deg", "solar_azimuth_deg"]) out[n] = round(r[n], 2); out.backtracking = r.backtracking; }
  for (const [n, digits] of Object.entries({ ...MEANS, wind_direction_deg: 0, ...SUMS })) out[n] = round(r[n], digits);
  return out;
});

const coarseColumns = (tracker) => ["site_id", "site_name", "period_start", "period_end", "complete_percent", ...LIGHT.map((n) => `${n}_kwh_m2`), ...(tracker ? [...TRACKED.map((n) => `${n}_kwh_m2`), "tracker_gain_percent", "poa_weighted_air_temp_c", `${PLATFORM}_kwh_m2`] : []), "air_temp_c", "air_temp_min_c", "air_temp_max_c", ...Object.keys(MEANS).slice(1), ...Object.keys(SUMS)];

// Totals and means by local day, month or year. period_end is the first day after it. complete_percent is the share of the whole calendar period that has irradiance.
export function group(rows, resolution, tz, tracker) {
  const groups = new Map();
  for (const r of rows) {
    const label = new Date(r.start + tz.offset(r.start)).toISOString().slice(0, LENGTH[resolution]);
    let g = groups.get(label);
    if (!g) groups.set(label, (g = { sums: {}, hours: {}, warm: 0, low: Infinity, high: -Infinity }));
    const hours = (r.end - r.start) / HOUR, add = (n, v) => { if (Number.isFinite(v)) { g.sums[n] = (g.sums[n] ?? 0) + v; g.hours[n] = (g.hours[n] ?? 0) + hours; } };
    for (const n of [...LIGHT, ...TRACKED, PLATFORM]) add(n, (r[n] * hours) / 1000);
    for (const n of Object.keys(MEANS)) add(n, r[n] * hours);
    for (const n of Object.keys(SUMS)) add(n, r[n]);
    if (Number.isFinite(r.air_temp_c)) { g.low = Math.min(g.low, r.air_temp_min_c ?? r.air_temp_c); g.high = Math.max(g.high, r.air_temp_max_c ?? r.air_temp_c); if (Number.isFinite(r.poa)) { add("warm", r.poa * r.air_temp_c); add("weight", r.poa); } }
  }
  return [...groups].map(([period, g]) => {
    const out = { period_start: firstDay(period), period_end: nextLabel(period) }, whole = (midnight(nextLabel(period), tz) - midnight(firstDay(period), tz)) / HOUR;
    for (const n of [...LIGHT, ...(tracker ? [...TRACKED, PLATFORM] : [])]) out[`${n}_kwh_m2`] = round(g.sums[n], 3);
    if (tracker) { out.tracker_gain_percent = g.sums.ghi > 0 ? round((g.sums.poa / g.sums.ghi - 1) * 100, 1) : undefined; out.poa_weighted_air_temp_c = g.sums.weight > 0 ? round(g.sums.warm / g.sums.weight, 2) : undefined; }
    for (const [n, digits] of Object.entries(MEANS)) out[n] = round(g.sums[n] / g.hours[n], digits);
    out.air_temp_min_c = round(g.low, 2); out.air_temp_max_c = round(g.high, 2);
    for (const [n, digits] of Object.entries(SUMS)) out[n] = round(g.sums[n], digits);
    out.complete_percent = round(((g.hours.ghi ?? 0) / whole) * 100, 1);
    return out;
  });
}

// Each calendar month over all its complete years.
export function calendarMonths(monthly, tracker) {
  const names = [...LIGHT, ...(tracker ? ["poa"] : [])].map((n) => `${n}_kwh_m2`);
  return Array.from({ length: 12 }, (_, i) => {
    const rows = monthly.filter((r) => Number(r.period_start.slice(5, 7)) === i + 1 && r.complete_percent >= 99), out = { month: i + 1, years: rows.length };
    if (!rows.length) return undefined;
    const mean = (n) => rows.reduce((s, r) => s + r[n], 0) / rows.length;
    for (const n of names) out[`${n}_mean`] = round(mean(n), 1);
    const main = names.at(tracker ? -1 : 0);
    for (const [k, best] of [["min", Math.min], ["max", Math.max]]) out[`${main}_${k}`] = round(best(...rows.map((r) => r[main])), 1);
    out.air_temp_c_mean = round(mean("air_temp_c"), 2);
    return out;
  }).filter(Boolean);
}

const csv = (columns, rows) => `${[columns, ...rows.map((r) => columns.map((c) => r[c]))].map((line) => line.map((v) => { const t = v === undefined || v === null ? "" : String(v); return /[",\n\r]/.test(t) ? `"${t.replaceAll('"', '""')}"` : t; }).join(",")).join("\r\n")}\r\n`;

const object = (properties, required = []) => ({ type: "object", properties, required, additionalProperties: false });
const LOCATIONS = { type: "array", minItems: 1, maxItems: MAX_SITES, description: "One or more places.", items: object({
  name: { type: "string", description: "Name shown in the results." },
  site_id: { type: "string", description: "Use the site's ID from a monitoring platform to join the tables. If left out, the name is used." },
  latitude: { type: "number", minimum: -90, maximum: 90, description: "Degrees, north is positive." },
  longitude: { type: "number", minimum: -180, maximum: 180, description: "Degrees, east is positive." },
  time_zone: { type: "string", description: "Used to cut days and months, such as America/Mexico_City or UTC-6. If left out, a whole-hour offset from the longitude is used." },
}, ["latitude", "longitude"]) };
const PERIOD = {
  locations: LOCATIONS,
  start: { type: "string", description: "First day, YYYY-MM-DD, in each site's own time." },
  end: { type: "string", description: "Day after the last one, YYYY-MM-DD. It is not included: for all of 2025 use 2025-01-01 and 2026-01-01." },
  max_requests: { type: "integer", minimum: 1, maximum: 10_000, default: 40, description: "Stop before starting if more requests to the platform would be needed." },
};
const TRACKER = {
  axis_azimuth: { type: "number", minimum: 0, maximum: 360, default: 180, description: "Direction of the tracker axis, clockwise from north. 180 or 0 for rows that run north to south." },
  axis_tilt: { type: "number", minimum: 0, maximum: 45, default: 0, description: "Slope of the axis in degrees, downwards in the direction of axis_azimuth." },
  max_angle: { type: "number", minimum: 0, maximum: 90, default: 60, description: "Largest rotation from flat, in degrees." },
  backtrack: { type: "boolean", default: true, description: "Turn back at low sun to avoid shade between rows." },
  gcr: { type: "number", minimum: 0.01, maximum: 1, default: 0.4, description: "Ground coverage ratio: module width across the row divided by the distance between rows." },
  cross_axis_tilt: { type: "number", minimum: -45, maximum: 45, default: 0, description: "Slope of the ground across the rows. Leave at 0 on flat ground." },
  albedo: { type: "number", minimum: 0, maximum: 1, default: 0.2, description: "Share of light the ground reflects." },
  sky_model: { type: "string", enum: ["perez", "haydavies", "isotropic"], default: "perez", description: "How diffuse light is spread over the sky." },
};
const READ = { readOnlyHint: true, openWorldHint: true };
const NEEDED = ["locations", "start", "end"];

export function createTools(adapter, dir) {
  const { platform, steps, trackerStep } = adapter;
  const fineNames = Object.keys(FINE).filter((name) => steps.some((n) => FINE[name] % n === 0));

  function places(locations) {
    const seen = new Set();
    return locations.map((l) => {
      const name = l.name?.trim() || `${l.latitude}, ${l.longitude}`, id = l.site_id?.trim() || name;
      if (seen.has(id)) throw new Error(`Two locations have the same name or site_id: ${id}.`);
      seen.add(id);
      return { ...l, name, site_id: id, tz: zone(l.time_zone, l.longitude) };
    });
  }
  const siteRow = (l) => ({ site_id: l.site_id, site_name: l.name, latitude: l.latitude, longitude: l.longitude, time_zone: l.tz.name, ...adapter.site(l) });
  // The step to read: as asked for, or for tracker maths no coarser than trackerStep.
  function readStep(resolution, tracker) {
    if (!(resolution in FINE) && !tracker && steps.includes(DAY / 60_000)) return DAY / 60_000;
    const wanted = FINE[resolution] ?? 60, fit = steps.filter((n) => wanted % n === 0);
    return Math.max(...(tracker ? fit.filter((n) => n <= trackerStep || n === Math.min(...fit)) : fit));
  }

  async function load(input, resolution, tracker) {
    const sites = places(input.locations), step = readStep(resolution, tracker), platformTracker = Boolean(tracker && input.compare_with_platform);
    for (const l of sites) {
      l.start = midnight(input.start, l.tz); l.end = midnight(input.end, l.tz);
      if (l.end <= l.start) throw new Error("The end must be after the start. The end day itself is not included.");
    }
    const requests = (await Promise.all(sites.map((l) => adapter.estimate(l, l.start, l.end, step, { platformTracker })))).reduce((a, b) => a + b, 0);
    if (requests > input.max_requests) throw new Error(`This needs about ${requests} requests to ${platform}, more than max_requests (${input.max_requests}). Ask the user before raising it, or use a shorter period or fewer places.`);
    // All places start together, and one that fails does not stop the others from being saved for the next try.
    const done = await Promise.allSettled(sites.map(async (l) => {
      const { periods, notes } = await adapter.read(l, l.start, l.end, step, adapter.variables), all = [...notes];
      const { rows, limited } = enrich(periods, { ...l, tracker });
      if (platformTracker) {
        const own = await adapter.readTracker(l, l.start, l.end, step, tracker), at = new Map(own.periods.map((p) => [p.start, p.poa]));
        for (const r of rows) r[PLATFORM] = at.get(r.start);
        all.push(...own.notes);
      }
      if (!rows.length) throw new Error(`${l.name}: there are no values in this period.`);
      const missing = 1 - rows.filter((r) => r.ghi !== undefined).reduce((s, r) => s + r.end - r.start, 0) / (l.end - l.start);
      const about = sites.length > 1 ? `${l.name}: ` : "";
      if (missing > 0.0005) all.push(`${about}Irradiance is missing for ${(missing * 100).toFixed(1)}% of the period that was asked for. Totals cover only what is there.`);
      if (limited) all.push(`${about}The beam was above what a clear sky allows in ${limited} of ${rows.length} periods, normally around sunrise and sunset. The excess was counted as diffuse.`);
      if (!l.time_zone) all.push(`${about}No time zone was given, so days and months use ${l.tz.name}, from the longitude.`);
      return { ...l, step, rows, notes: all };
    }));
    const failed = done.find((d) => d.status === "rejected");
    if (failed) throw failed.reason;
    const loaded = done.map((d) => d.value), notes = [adapter.limits, ...loaded.flatMap((l) => l.notes)];
    if (tracker) notes.push("Tracker irradiance is modelled for the front of the modules, for ideal tracking. It leaves out diffuse shading between rows, horizon shading, soiling, reflection losses and stow events.");
    return { loaded, about: { platform, start: input.start, end: input.end, ...(tracker ? { tracker } : {}), sites: loaded.map(siteRow), notes: [...new Set(notes)], attribution: adapter.attribution } };
  }

  const named = (l, rows) => rows.map((r) => ({ site_id: l.site_id, site_name: l.name, ...r }));
  const shape = (loaded, resolution, tracker) => ({
    columns: (resolution in FINE ? fineColumns(tracker) : coarseColumns(tracker)).filter((c) => adapter.readTracker || !c.startsWith(PLATFORM)),
    rows: loaded.flatMap((l) => named(l, resolution in FINE ? fine(coarsen(l.rows, l.step, FINE[resolution]), tracker) : group(l.rows, resolution, l.tz, tracker))),
  });
  const typicalOf = (loaded, tracker) => loaded.flatMap((l) => named(l, calendarMonths(group(l.rows, "monthly", l.tz, tracker), tracker)));
  // Column names once, then plain rows, to keep results short. Site names are in the sites list.
  const table = ({ columns, rows }) => {
    if (rows.length > INLINE) throw new Error(`This would return ${rows.length} rows. Ask for at most ${INLINE}, use a coarser resolution, or use save_dataset to get all of them in a file.`);
    const used = columns.filter((c) => c !== "site_name" && rows.some((r) => r[c] !== undefined));
    return { columns: used, rows: rows.map((r) => used.map((c) => r[c] ?? null)) };
  };
  const RESOLUTION = { type: "string", enum: [...fineNames, "daily", "monthly", "yearly"], default: "daily", description: "Up to hourly gives mean W/m2 in UTC. The others give kWh/m2 on local dates, where period_end is the day after the last one." };
  const COMPARE = adapter.readTracker ? { compare_with_platform: { type: "boolean", default: false, description: `Also read ${platform}'s own tracker irradiance, as platform_poa. This needs more requests.` } } : {};
  const pickTracker = (input) => Object.fromEntries(Object.keys(TRACKER).map((k) => [k, input[k]]));

  return [
    { name: "get_grid_point", title: "Show what is used for a place", annotations: { readOnlyHint: true, openWorldHint: false },
      description: `Show which ${platform} point and dates stand for each place, and the limits of the data. Downloads nothing.`,
      inputSchema: object({ locations: LOCATIONS }, ["locations"]),
      run: async ({ locations }) => ({ platform, sites: places(locations).map(siteRow), limits: adapter.limits, attribution: adapter.attribution }) },
    { name: "get_timeseries", title: "Get irradiance and weather over time", annotations: READ,
      description: `Get irradiance (GHI, DNI, DHI) and weather from ${platform} for one or more places. If the data is not ready, repeat the same request.`,
      inputSchema: object({ ...PERIOD, resolution: RESOLUTION }, NEEDED),
      run: async (input) => { const { loaded, about } = await load(input, input.resolution); return { ...about, resolution: input.resolution, ...table(shape(loaded, input.resolution)) }; } },
    { name: "get_monthly_summary", title: "Summarize irradiance and weather by month", annotations: READ,
      description: "Monthly and yearly irradiation with mean, lowest and highest temperature and other weather. With more than one year, also each calendar month's mean, lowest and highest total over its complete years. Use whole calendar months.",
      inputSchema: object(PERIOD, NEEDED),
      run: async (input) => {
        const { loaded, about } = await load(input, "monthly"), typical = typicalOf(loaded);
        return { ...about, months: table(shape(loaded, "monthly")), years: table(shape(loaded, "yearly")), ...(typical.some((m) => m.years > 1) ? { calendar_months: table({ columns: Object.keys(typical[0]), rows: typical }) } : {}) };
      } },
    { name: "transpose_tracker", title: "Calculate irradiance on a single-axis tracker", annotations: READ,
      description: "Calculate plane-of-array irradiance on a single-axis tracker, with tracker angles and backtracking. Ask the user for the ground coverage ratio and the largest angle if they are not known, and say so when a default was used.",
      inputSchema: object({ ...PERIOD, resolution: { ...RESOLUTION, default: "monthly" }, ...TRACKER, ...COMPARE }, NEEDED),
      run: async (input) => { const tracker = pickTracker(input), { loaded, about } = await load(input, input.resolution, tracker); return { ...about, resolution: input.resolution, ...table(shape(loaded, input.resolution, tracker)) }; } },
    { name: "save_dataset", title: "Save the data as an Excel workbook or CSV files", annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true },
      description: "Save sites, time series, daily, monthly and yearly tables, and calendar-month averages, as one Excel workbook or a folder of CSV files. Set include_tracker to add irradiance on a single-axis tracker to every table.",
      inputSchema: object({ ...PERIOD, format: { type: "string", enum: ["xlsx", "csv"], default: "xlsx" }, resolution: { type: "string", enum: fineNames, default: "hourly", description: "Resolution of the timeseries table." }, include_tracker: { type: "boolean", default: false, description: "Add single-axis tracker irradiance, using the tracker options below." }, ...TRACKER, ...COMPARE }, NEEDED),
      run: async (input) => {
        const tracker = input.include_tracker ? pickTracker(input) : undefined, { loaded, about } = await load(input, input.resolution, tracker);
        const { notes, sites, tracker: _t, ...facts } = about;
        const lines = [...Object.entries(facts), ...Object.entries(tracker ?? {}).map(([k, v]) => [`tracker_${k}`, v]), ["times", "period_start and period_end are in UTC; daily, monthly and yearly periods are local"], ...notes.map((n) => ["note", n])];
        const tables = [
          { name: "about", columns: ["item", "value"], rows: lines.map(([item, value]) => ({ item, value })) },
          { name: "sites", columns: Object.keys(sites[0]), rows: sites },
          { name: "timeseries", ...shape(loaded, input.resolution, tracker) },
          ...["daily", "monthly", "yearly"].map((name) => ({ name, ...shape(loaded, name, tracker) })),
        ];
        const typical = typicalOf(loaded, tracker);
        if (typical.length) tables.push({ name: "calendar_months", columns: Object.keys(typical[0]), rows: typical });
        const name = `${adapter.folder}-${input.start}-${input.end}`;
        if (input.format === "xlsx" && tables[2].rows.length > MAX_ROWS) throw new Error("This is too long for an Excel sheet. Use the csv format.");
        const dated = (t) => (t.name === "timeseries" ? { ...t, rows: t.rows.map((r) => ({ ...r, period_start: new Date(r.period_start), period_end: new Date(r.period_end) })) } : t);
        const saved = input.format === "csv" ? await saveFolder(dir, name, Object.fromEntries(tables.map((t) => [`${t.name}.csv`, csv(t.columns, t.rows)]))) : await save(dir, name, "xlsx", workbook(tables.map(dated)));
        return { saved, tables: Object.fromEntries(tables.map((t) => [t.name, t.rows.length])), ...about };
      } },
  ];
}
