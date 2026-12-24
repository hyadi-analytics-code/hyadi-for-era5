import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { erbs, skyDiffuse, splitBeam, sunPosition, sunSteps, trackerPosition, transpose } from "../server/core/solar.mjs";

const { rows } = JSON.parse(readFileSync(path.join(import.meta.dirname, "reference.json"), "utf8")), RAD = Math.PI / 180;
const near = (a, b, by, what) => assert.ok(Math.abs(a - b) <= by, `${what}: ${a} is not within ${by} of ${b}`);

test("sun position, tracker angles and sky models agree with pvlib", () => {
  assert.equal(rows.length, 600);
  for (const r of rows) {
    const s = sunPosition(Date.parse(r.time), r.lat, r.lon);
    near(s.apparentZenith, r.zenith, 0.02, `zenith ${r.time}`);
    near((((s.azimuth - r.azimuth + 540) % 360) - 180) * Math.sin(r.zenith * RAD), 0, 0.02, `azimuth ${r.time}`);
    near(s.extraterrestrial, r.extra, 0.5, "extraterrestrial");
    const sun = { apparentZenith: r.zenith, azimuth: r.azimuth, extraterrestrial: r.extra }, t = trackerPosition(sun, r.tracker);
    near(t.angle, r.angle, 0.001, `angle ${r.time}`); near(t.tilt, r.tilt, 0.001, "tilt"); near(t.incidence, r.aoi, 0.001, "incidence");
    for (const model of ["perez", "haydavies", "isotropic"]) {
      const poa = Math.max(0, Math.cos(t.incidence * RAD)) * r.dni + skyDiffuse(model, { ...r, sun, ...t }) + (r.ghi * 0.2 * (1 - Math.cos(t.tilt * RAD))) / 2;
      near(poa, r[model], 0.05, `${model} ${r.time}`);
    }
  }
});

test("a tracker that cannot move gives back the horizontal irradiance", () => {
  for (const hour of [5, 6, 12, 18, 19]) {
    const start = Date.UTC(2025, 5, 21, hour), steps = sunSteps(start, start + 3_600_000, 40.5, -3.75), light = splitBeam({ ghi: 100, bhi: 40 }, steps);
    // With the sun almost on the horizon, Perez and Hay-Davies give slightly less than the horizontal value, in pvlib too, so they are checked at midday.
    for (const model of ["perez", "haydavies", "isotropic"]) if (model === "isotropic" || hour === 12) near(transpose(light, steps, { max_angle: 0 }, { model }).poa, 100, 1e-6, `${model} at ${hour}`);
  }
});

test("beam and diffuse add up in hours cut by sunrise, whichever pair is given", () => {
  const start = Date.UTC(2025, 5, 21, 5), end = start + 3_600_000, steps = sunSteps(start, end, 40.5, -3.75), light = splitBeam({ ghi: 70, bhi: 40 }, steps);
  assert.equal(light.dhi, 30);
  near(splitBeam({ ghi: 70, dni: light.dni }, steps).dhi, 30, 1e-9, "from dni");
  near(splitBeam({ ghi: 70, dhi: 30 }, steps).dni, light.dni, 1e-9, "from dhi");
  assert.ok(splitBeam({ ghi: 70 }, steps).dhi > 0); near(erbs(0.8), 0.165, 0.01, "erbs");
  assert.deepEqual(splitBeam({ ghi: 5, bhi: 3 }, { count: 12, up: [] }), { ghi: 5, dni: 0, dhi: 5, limited: false });
});
