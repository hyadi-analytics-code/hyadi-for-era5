# Hyadi for ERA5

Ask Claude for solar irradiance and weather at any place since 1940, and for irradiance on single-axis trackers.

**Beta.** The tracker maths is checked against pvlib, and the reading of ERA5's conventions against real ERA5 values. The connection to the Climate Data Store has only been tested against a simulated one, so check the first results.

An independent project by Hyadi Analytics. It is not made or endorsed by the European Union, Copernicus or ECMWF.

## What you can ask

- "What is the long-term GHI by month at 23.1, -102.5, and how did 2025 compare?"
- "Transpose 2025 to a single-axis tracker with a 0.38 ground coverage ratio and 55 degree limit."
- "Save hourly irradiance, temperature and wind for these three sites as an Excel workbook."

## Set up

1. Create a free account at [cds.climate.copernicus.eu](https://cds.climate.copernicus.eu) and copy the API key from your profile.
2. Open the Download tab of [ERA5 hourly time-series data on single levels](https://cds.climate.copernicus.eu/datasets/reanalysis-era5-single-levels-timeseries?tab=download) and accept the licence once.
3. **Claude desktop app:** double-click `hyadi-for-era5.mcpb` and paste the key. For the skill, choose Add > Upload plugin in Customize > Plugins and select `hyadi-for-era5.zip`.
   **Claude Code:** unpack the zip, then run `claude plugin marketplace add ./hyadi-for-era5` and `claude plugin install hyadi-for-era5@hyadi-era5`. This needs Node.js 18 or later.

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

The Climate Data Store describes the time-series dataset as experimental and queues requests, so a first download can take minutes.

## Develop

`npm test` needs only Node.js. `python test/reference.py` rewrites the pvlib reference values. `npm install` and `npm run pack` build the desktop extension. `server/core/` is shared with the other Hyadi weather plugins: do not change it in one of them only.

MIT license.
