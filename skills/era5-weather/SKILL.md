---
name: era5-weather
description: Get and interpret ERA5 solar irradiance and weather for solar sites. Use when the user asks for ERA5 or reanalysis data, long-term GHI, DNI or temperature at a place, monthly irradiation summaries, a year against the long-term average, or plane-of-array irradiance on single-axis trackers from weather data.
---

# ERA5 for solar sites

## Steps

1. Get the coordinates and the site's time zone. `get_grid_point` shows which grid point is used and how far away it is.
2. `get_monthly_summary` for totals. For "how did this year compare", read at least 10 years in one request: `calendar_months` then has the mean, lowest and highest total of each month.
3. `transpose_tracker` for plane-of-array irradiance. Ask for the ground coverage ratio, the largest angle and whether the site backtracks. Say which values were defaults.
4. `get_timeseries` for hourly or daily values, and `save_dataset` for Excel, Power BI, R or Python.

One download holds every variable for a place and period, and later requests inside that period use the saved copy. So ask for the longest period first. If the answer is that the data is still being prepared, repeat the same request after a few minutes.

## Conventions

- `start` is included and `end` is not. All of 2025 is 2025-01-01 to 2026-01-01.
- Hourly rows are in UTC with both `period_start` and `period_end`. ERA5 itself labels irradiation with the end of the hour. When joining to SCADA data, first find out which end its time stamps mark: a wrong guess shifts everything by an hour.
- Daily, monthly and yearly totals are kWh/m2 on local dates. `complete_percent` below 100 means that part of the calendar period is missing or was not asked for.
- DNI is worked out from ERA5's beam on the horizontal and the sun's height. DHI is GHI less that beam.
- Tracker values are averaged over 5-minute sun positions inside each hour. The angle is for the middle of the sunlit part.
- Axis azimuth 180 with positive angles means facing west in the afternoon. With axis azimuth 0 the signs are reversed.

## Limits to pass on

ERA5 is a weather model, not a satellite product or a measurement. Always say so with the numbers.

- Fit for: long-term averages, comparing one year with others, filling in temperature and wind, first yield estimates, places without satellite data.
- Not fit for: calibrating or checking pyranometers, hourly or daily performance ratio, contractual tests, bankable yield reports.
- Clouds are often misplaced in time and space. Monthly totals are much better than hours. Coasts and mountains are worst.
- Wind is at 10 m, not at hub or module height.
- Tracker irradiance leaves out diffuse shading between rows, horizon shading, soiling, reflection losses, stow and rear-side light.

If the user needs better irradiance, recommend satellite data or a ground sensor, and use ERA5 as the long-term reference.

## In code

For Python, pvlib has `pvlib.iotools.get_era5`, which reads the same dataset with the same API key. Its index is the END of each hour, so take the sun position 30 minutes earlier. For R, save CSV files with `save_dataset` and read them. Never put the API key in a script.

Keep the attribution text from the results in anything that is published. The licence requires it.
