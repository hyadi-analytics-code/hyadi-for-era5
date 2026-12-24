"""Writes test/reference.json: expected values from pvlib. Run again only when the maths changes: python test/reference.py"""
import json, pathlib
import numpy as np, pandas as pd, pvlib

rng = np.random.default_rng(1)
rows = []
sites = [(40.4, -3.7), (23.1, -102.5), (-30.5, 151.6), (-22.9, -69.4), (55.9, -3.2), (1.3, 36.8)]
trackers = [dict(axis_azimuth=180, axis_tilt=0, max_angle=60, gcr=.4, backtrack=True, cross_axis_tilt=0),
            dict(axis_azimuth=0, axis_tilt=0, max_angle=52, gcr=.33, backtrack=True, cross_axis_tilt=0),
            dict(axis_azimuth=195, axis_tilt=5, max_angle=55, gcr=.45, backtrack=True, cross_axis_tilt=3),
            dict(axis_azimuth=180, axis_tilt=0, max_angle=45, gcr=.4, backtrack=False, cross_axis_tilt=0)]
for lat, lon in sites:
    t = pd.DatetimeIndex(pd.to_datetime("2015-01-01", utc=True) + pd.to_timedelta(rng.integers(0, 11 * 365 * 1440, 400), unit="min"))
    sp = pvlib.solarposition.get_solarposition(t, lat, lon, pressure=101325, temperature=12)
    keep = (sp.apparent_zenith < 89).to_numpy()
    sp = sp[keep].iloc[:100]; t = sp.index
    dni = pd.Series(rng.uniform(0, 950, len(t)), t); dhi = pd.Series(rng.uniform(20, 400, len(t)), t)
    ghi = dhi + dni * np.cos(np.radians(sp.apparent_zenith))
    extra = pvlib.irradiance.get_extra_radiation(t, method="nrel", solar_constant=1361)
    am = pvlib.atmosphere.get_relative_airmass(sp.apparent_zenith)
    for n, tr in enumerate(trackers):
        rot = pvlib.tracking.singleaxis(sp.apparent_zenith, sp.azimuth, **tr)
        tot = {m: pvlib.irradiance.get_total_irradiance(rot.surface_tilt, rot.surface_azimuth, sp.apparent_zenith, sp.azimuth, dni, ghi, dhi,
               dni_extra=extra, airmass=am, albedo=.2, model=m) for m in ("perez", "haydavies", "isotropic")}
        for i in range(n, len(t), 4):
            r = lambda v: round(float(v), 5)
            rows.append(dict(time=t[i].isoformat(), lat=lat, lon=lon, tracker={k: v for k, v in tr.items()}, dni=r(dni.iloc[i]), dhi=r(dhi.iloc[i]), ghi=r(ghi.iloc[i]),
                zenith=r(sp.apparent_zenith.iloc[i]), azimuth=r(sp.azimuth.iloc[i]), extra=r(extra.iloc[i]), angle=r(rot.tracker_theta.iloc[i]), tilt=r(rot.surface_tilt.iloc[i]),
                surface_azimuth=r(rot.surface_azimuth.iloc[i]), aoi=r(rot.aoi.iloc[i]), **{m: r(v.poa_global.iloc[i]) for m, v in tot.items()}))
pathlib.Path(__file__).with_name("reference.json").write_text(json.dumps(dict(pvlib=pvlib.__version__, rows=rows)))
print(len(rows))
