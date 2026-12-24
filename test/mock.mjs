// A local stand-in for the Climate Data Store. It answers from real ERA5 values (test/era5-sample.json) or from a simple made-up climate.
import { readFileSync } from "node:fs";
import { createServer } from "node:http";
import path from "node:path";
import { deflateRawSync } from "node:zlib";
import { sunPosition } from "../server/core/solar.mjs";

export const sample = JSON.parse(readFileSync(path.join(import.meta.dirname, "era5-sample.json"), "utf8"));
const HOUR = 3_600_000, NAMES = ["ssrd", "fdir", "t2m", "d2m", "sp", "u10", "v10", "tp", "tcc", "sst"];

// Made-up: 60% of the sun's light on the horizontal reaches the ground, 42% as beam. 20 degrees, 3-4-5 wind, 0.1 mm an hour.
export function made(t, lat, lon) {
  let top = 0;
  for (let i = 0; i < 60; i++) { const s = sunPosition(t - HOUR + (i + 0.5) * 60_000, lat, lon); if (s.apparentZenith < 90) top += (s.extraterrestrial * Math.cos((s.apparentZenith * Math.PI) / 180)) / 60; }
  return { ssrd: top * 0.6 * 3600, fdir: top * 0.42 * 3600, t2m: 293.15, d2m: 283.15, sp: 95_000, u10: 3, v10: 4, tp: 0.0001, tcc: 0.25 };
}

function zip(name, text) { // enough of the format for one file
  const data = deflateRawSync(Buffer.from(text)), n = Buffer.from(name), local = Buffer.alloc(30), central = Buffer.alloc(46), end = Buffer.alloc(22);
  local.writeUInt32LE(0x04034b50); local.writeUInt16LE(8, 8); local.writeUInt16LE(n.length, 26);
  central.writeUInt32LE(0x02014b50); central.writeUInt16LE(8, 10); central.writeUInt32LE(data.length, 20); central.writeUInt16LE(n.length, 28);
  end.writeUInt32LE(0x06054b50); end.writeUInt16LE(1, 10); end.writeUInt32LE(30 + n.length + data.length, 16);
  return Buffer.concat([local, n, data, central, n, end]);
}

export async function start({ key = "secret", polls = 1, licence = true, fail = false, drop = () => false } = {}) {
  const state = { posts: [], downloads: 0, leaked: false, polls, licence, fail }, jobs = new Map();
  const server = createServer(async (req, res) => {
    const json = (status, body) => { res.writeHead(status, { "content-type": "application/json" }); res.end(JSON.stringify(body)); };
    const base = `http://127.0.0.1:${server.address().port}`;
    if (req.url.startsWith("/files/")) {
      state.downloads++;
      if (req.headers["private-token"]) state.leaked = true;
      const { location, date } = jobs.get(req.url.slice(7)), [from, to] = date[0].split("/"), lines = [];
      const known = Object.entries(sample.sites).find(([, p]) => p[0] === location.latitude && p[1] === location.longitude)?.[0];
      for (let t = Date.parse(from); t < Date.parse(to) + 24 * HOUR; t += HOUR) {
        const stamp = new Date(t).toISOString().slice(0, 19), v = (known && sample.data[known][stamp]) || made(t, location.latitude, location.longitude);
        if (!drop(t)) lines.push([stamp.replace("T", " "), ...NAMES.map((n) => v[n] ?? ""), location.latitude, location.longitude].join(","));
      }
      return res.end(zip("data.csv", `valid_time,${NAMES.join(",")},latitude,longitude\n${lines.join("\n")}\n`));
    }
    if (req.headers["private-token"] !== key) return json(401, { title: "Unauthorized" });
    if (req.method === "POST") {
      let text = ""; for await (const part of req) text += part;
      if (!state.licence) return json(403, { title: "required licences not accepted" });
      const id = `job-${state.posts.length + 1}`, { inputs } = JSON.parse(text);
      state.posts.push(inputs); jobs.set(id, { ...inputs, left: state.polls });
      return json(201, { jobID: id, status: "accepted" });
    }
    const [, id, results] = /\/jobs\/([\w-]+)(\/results)?$/.exec(req.url) ?? [], job = jobs.get(id);
    if (!job) return json(404, { title: "Not found" });
    if (results) return state.fail ? json(400, { title: "Failed", detail: "cost limits exceeded" }) : json(200, { asset: { value: { href: `${base}/files/${id}` } } });
    return json(200, { jobID: id, status: state.fail ? "failed" : job.left-- > 0 ? "running" : "successful" });
  });
  await new Promise((ok) => server.listen(0, "127.0.0.1", ok));
  return { state, finish: () => jobs.forEach((j) => { j.left = 0; }), url: `http://127.0.0.1:${server.address().port}`, close: () => server.close() };
}
