# Hyadi for ERA5

Ask Claude for solar irradiance and weather at any place since 1940, and for irradiance on single-axis trackers.

**Status: beta, version 0.1.1.** The tracker maths is checked against pvlib. On 27 December 2026 we ran it on live data from the Climate Data Store, from a Mac. See [What we have tested](#what-we-have-tested).

An independent project by Hyadi Analytics, made with help from Claude. It is not made or endorsed by the European Union, Copernicus or ECMWF.

## What you can ask

- "What is the long-term GHI by month at 23.1, -102.5, and how did 2025 compare?"
- "Transpose 2025 to a single-axis tracker with a 0.38 ground coverage ratio and 55 degree limit."
- "Save hourly irradiance, temperature and wind for these three sites as an Excel workbook."

## What we have tested

| Tested on live data | Not tested yet |
|---|---|
| Monthly and yearly totals, 2015 to 2025, for Madrid | Excel and CSV files from live data, which have only been made from simulated data |
| Hourly irradiance for one day in Madrid, against Google's public copy of ERA5 | Windows |
| Single-axis tracker irradiance for all of 2025, at eight places on five continents | A pyranometer mounted on a tracker |

## Set up

1. Create a free account at [cds.climate.copernicus.eu](https://cds.climate.copernicus.eu) and copy the API key from your profile.
2. Open the Download tab of [ERA5 hourly time-series data on single levels](https://cds.climate.copernicus.eu/datasets/reanalysis-era5-single-levels-timeseries?tab=download) and accept the licence once.
3. **Claude desktop app:** download [`hyadi-for-era5.mcpb`](https://github.com/hyadi-analytics-code/hyadi-for-era5/raw/main/download/hyadi-for-era5.mcpb), double-click it and paste the key in the window that opens. Keep the key out of the chat. For the guide that helps Claude read the results, go to Plugins > Add > Add marketplace and enter `hyadi-analytics-code/hyadi-for-era5`.
   **Claude Code:** the plugin is enough. You need Node.js 18 or later:

   ```
   claude plugin marketplace add hyadi-analytics-code/hyadi-for-era5
   claude plugin install hyadi-for-era5@hyadi-era5
   ```
4. **Check that it works.** Start a new chat and ask: "Get monthly GHI from ERA5 for Madrid (40.4, -3.7) for 2025." Every month should have `complete_percent` at 100.

## Tools

| Tool | What it does |
|---|---|
| get_grid_point | The grid point and dates used for a place |
| get_timeseries | GHI, DNI, DHI, temperature, humidity, wind, pressure, cloud and precipitation, hourly to yearly |
| get_monthly_summary | Monthly and yearly totals, and each calendar month's mean, lowest and highest |
| transpose_tracker | Irradiance on a single-axis tracker, with angles and backtracking |
| save_dataset | All tables as an Excel workbook or CSV files |

## How it works

- **Source:** the ERA5 hourly time series of the nearest 0.25 degree grid point, about 5 to 6 days behind today. Free, also for commercial use, with attribution (CC BY 4.0).
- **Beam and diffuse:** DNI comes from ERA5's direct radiation on the horizontal divided by the sun's height through the hour. DHI is the rest.
- **Tracker:** true tracking and backtracking after Anderson and Mikofski, as in pvlib. Perez sky model by default, Hay-Davies as an option. Each hour is averaged over 5-minute sun positions.
- **Files:** saved in `Downloads/era5` unless you choose another folder. Downloaded data is kept in its `cache` folder, which you can delete at any time.
- **Privacy:** coordinates and dates go to the Climate Data Store, and results go to Claude. Hyadi Analytics receives nothing.

## Limits

ERA5 is a weather model corrected with observations. It is good for long-term averages and comparing years. It is not good enough for checking pyranometers, hourly or daily performance ratio, contractual tests or bankable reports. [A comparison with ground stations](https://publications.jrc.ec.europa.eu/repository/handle/JRC108636) found that its irradiance is on average about 4 W/m2 too high worldwide.

The values are ERA5's own, with no correction towards other sources. ERA5 tends to give too much direct beam and too little diffuse light: [a NOAA study](https://repository.library.noaa.gov/view/noaa/67979) found this at a ground station in Pennsylvania. That raises DNI and tracker irradiance more than GHI.

The Climate Data Store describes the time-series dataset as experimental and queues requests, so a first download can take minutes.

## Develop

`npm test` needs only Node.js. `python test/reference.py` rewrites the pvlib reference values. `npm install` and `npm run pack` build the desktop extension. Copy it to `download/` with each new version. `server/core/` is shared with the other Hyadi weather plugins: do not change it in one of them only.

MIT license.
