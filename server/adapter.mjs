// Turns ERA5's own variables and conventions into the periods that server/core/weather.mjs expects.
import { DAY, DELAY_DAYS, FINAL_AFTER_DAYS, FIRST_DAY, HOUR, gridPoint, isoDay } from "./client.mjs";

const RAD = Math.PI / 180;
const distanceKm = (a, b, c, d) => {
  const h = Math.sin(((c - a) * RAD) / 2) ** 2 + Math.cos(a * RAD) * Math.cos(c * RAD) * Math.sin(((d - b) * RAD) / 2) ** 2;
  return 2 * 6371 * Math.asin(Math.sqrt(h));
};
const vapour = (c) => Math.exp((17.625 * c) / (243.04 + c)); // Magnus
const mean = (a, b) => (a === undefined ? b : b === undefined ? a : (a + b) / 2);

// ERA5 irradiation is the total of the hour that ENDS at its time stamp. Temperature, wind, pressure and cloud are values at
// the time stamp itself, so the hour gets the mean of its two ends.
export function toPeriods(rows, start, end) {
  const at = new Map(rows.map((r) => [r.t, r])), out = [];
  for (let from = Math.ceil(start / HOUR) * HOUR; from < end; from += HOUR) {
    const a = at.get(from) ?? {}, b = at.get(from + HOUR);
    if (!b) continue;
    const p = { start: from, end: from + HOUR };
    if (b.ssrd !== undefined) p.ghi = Math.max(0, b.ssrd) / 3600;
    if (b.fdir !== undefined) p.bhi = Math.max(0, b.fdir) / 3600;
    const t = mean(a.t2m, b.t2m), d = mean(a.d2m, b.d2m), sp = mean(a.sp, b.sp), cloud = mean(a.tcc, b.tcc), u = mean(a.u10, b.u10), v = mean(a.v10, b.v10);
    const speed = (r) => (r.u10 === undefined || r.v10 === undefined ? undefined : Math.hypot(r.u10, r.v10));
    if (t !== undefined) p.air_temp_c = t - 273.15;
    if (d !== undefined) p.dew_point_c = d - 273.15;
    if (t !== undefined && d !== undefined) p.relative_humidity_percent = Math.min(100, (100 * vapour(p.dew_point_c)) / vapour(p.air_temp_c));
    if (sp !== undefined) p.pressure_hpa = sp / 100;
    if (cloud !== undefined) p.cloud_cover_percent = cloud * 100;
    p.wind_speed_m_s = mean(speed(a), speed(b));
    if (u !== undefined && v !== undefined) p.wind_direction_deg = (Math.atan2(-u, -v) / RAD + 360) % 360;
    if (b.tp !== undefined) p.precipitation_mm = Math.max(0, b.tp) * 1000;
    out.push(p);
  }
  return out;
}

const LIMITS = "ERA5 is a weather model corrected with observations, not a satellite or ground measurement. One value stands for an area of about 28 km. Clouds are often in the wrong place or at the wrong hour, so hourly and daily values can be far from what a site sensor measures. Monthly totals are more reliable. A published comparison with ground stations found that ERA5 irradiance is on average about 4 W/m2 too high, and errors are larger near coasts and mountains. Do not use it to calibrate a pyranometer, or as the irradiance of a contractual performance test.";

export function adapter(client) {
  return {
    platform: "ERA5", folder: "era5", limits: LIMITS, steps: [60], trackerStep: 60,
    variables: ["air_temp_c", "dew_point_c", "relative_humidity_percent", "wind_speed_m_s", "wind_direction_deg", "pressure_hpa", "cloud_cover_percent", "precipitation_mm"],
    attribution: "Contains modified Copernicus Climate Change Service information, from ERA5 hourly time-series data on single levels (doi.org/10.24381/1cf1ad76), CC BY 4.0. Neither the European Commission nor ECMWF is responsible for any use of it.",
    estimate: () => 1, // one download per place, whatever the period
    site({ latitude, longitude }) {
      const grid = gridPoint(latitude, longitude);
      return { grid_latitude: grid.latitude, grid_longitude: grid.longitude, grid_distance_km: Number(distanceKm(latitude, longitude, grid.latitude, grid.longitude).toFixed(1)), first_day: FIRST_DAY, last_day: client.lastDay?.() };
    },
    async read({ name, latitude, longitude }, start, end) {
      const last = Date.parse(client.lastDay()) + DAY - HOUR; // the last hour that has certainly been published
      const until = Math.min(end, last), first = Date.parse(FIRST_DAY);
      if (start < first) throw new Error(`ERA5 starts on ${FIRST_DAY}, in UTC.`);
      if (until <= start) throw new Error(`ERA5 is published with a delay of about ${DELAY_DAYS} days. The last day available now is ${client.lastDay()}.`);
      const { rows, retrieved_at } = await client.hourly(latitude, longitude, isoDay(start), isoDay(until));
      const notes = [];
      if (until < end) notes.push(`ERA5 is published with a delay, so the data stops at ${isoDay(last)}.`);
      if (until > Date.parse(retrieved_at) - FINAL_AFTER_DAYS * DAY) notes.push("The last three months are preliminary and can still change slightly.");
      if (rows.some((r) => r.sst !== undefined)) notes.push(`The grid point for ${name} is at least partly water, so its temperature and wind may not represent a site on land. Compare with a point further inland.`);
      return { periods: toPeriods(rows, start, until), notes };
    },
  };
}
