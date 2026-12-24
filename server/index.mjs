import path from "node:path";
import { adapter } from "./adapter.mjs";
import { CdsClient, setting } from "./client.mjs";
import { outputDir } from "./core/files.mjs";
import { serve } from "./core/mcp.mjs";
import { createTools } from "./core/weather.mjs";

const dir = outputDir(setting("ERA5_OUTPUT_DIR"), "era5");
// ERA5_TEST_URL exists for the tests. It is ignored unless it points at this computer.
const test = setting("ERA5_TEST_URL"), local = test && ["127.0.0.1", "localhost"].includes(new URL(test).hostname);
const client = new CdsClient({ apiKey: setting("CDS_API_KEY"), cacheDir: path.join(dir, "cache"), ...(local ? { baseUrl: new URL(test).origin, pollMs: 20 } : {}) });

serve({
  name: "era5", version: "0.1.1", platform: "The Climate Data Store", tools: createTools(adapter(client), dir),
  instructions: "ERA5 reanalysis weather and solar irradiance for any place since 1940, and irradiance on single-axis trackers. ERA5 is a weather model, not a measurement: say so, and pass on the notes in each result. Prefer monthly and yearly values. The start date is included and the end date is not. The first request for a place and period waits in the Climate Data Store's queue; if it is not ready, repeat the same request after a few minutes instead of changing it.",
});
