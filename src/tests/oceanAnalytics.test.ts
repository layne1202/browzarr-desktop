import { describe, it, expect } from 'vitest';
import {
  decodeCFTime,
  computeOLS,
  computeTemporalField,
  computeAreaWeightedSeries,
} from '@/lib/oceanAnalytics';
import { applyBasinMaskToArray, lookupBasinId } from '@/lib/oceanBasins';
import { ToFloat16 } from '@/data/zarr/utils';
import { getSeriesAxisCapability } from '@/lib/axisOrientation';

describe('Ocean analytics & scientific invariants', () => {
  it('decodes CF standard, noleap, and 360_day calendars accurately', () => {
    const std = decodeCFTime([0, 31], 'days since 2020-01-01 00:00:00', 'standard');
    expect(std?.[0].label).toBe('2020-01');
    expect(std?.[1].label).toBe('2020-02');

    const nl = decodeCFTime([0, 365], 'days since 2020-01-01', 'noleap');
    expect(nl?.[0].year).toBe(2020);
    expect(nl?.[1].year).toBe(2021);

    const d360 = decodeCFTime([0, 360], 'days since 2000-01-01', '360_day');
    expect(d360?.[0].year).toBe(2000);
    expect(d360?.[1].year).toBe(2001);
  });

  it('tiled single-pass OLS trend matches 2-pass computeOLS exactly across full and gapped series', () => {
    const nz = 48, ny = 8, nx = 10;
    const stride = ny * nx;
    const zArr = Array.from({ length: nz }, (_, i) => i * 30.4375);
    const zUnits = 'days since 2020-01-15';
    const dates = decodeCFTime(zArr, zUnits)!;
    const yearFracs = dates.map((d) => d.yearFrac);

    const data = new Float32Array(nz * stride);
    for (let i = 0; i < stride; i++) {
      const isLand = i % 7 === 0;
      const isGapped = i % 5 === 0;
      const slopeYr = ((i % 9) - 4) * 0.75;
      for (let z = 0; z < nz; z++) {
        if (isLand || (isGapped && z % 6 === 0)) {
          data[z * stride + i] = NaN;
        } else {
          data[z * stride + i] = 380 + slopeYr * (yearFracs[z] - 2020) + 2.5 * Math.sin(z * 0.5);
        }
      }
    }

    const res = computeTemporalField(data, [nz, ny, nx], zArr, zUnits, 'trend');
    expect(res).not.toBeNull();

    for (let i = 0; i < stride; i++) {
      const ys = Array.from({ length: nz }, (_, z) => data[z * stride + i]);
      const valid = ys.filter(Number.isFinite).length;
      if (valid < 6) {
        expect(Number.isNaN(res!.data[i])).toBe(true);
      } else {
        const ref = computeOLS(yearFracs, ys)!;
        expect(Math.abs(res!.data[i] - ref.slope * 10)).toBeLessThan(1e-4);
        expect(res!.sigMask![i]).toBe(ref.pValue < 0.05 ? 1 : 0);
      }
    }
  });

  it('basin masking respects descending latitudes (flipY=true) so North Pacific stays strictly north of equator', () => {
    // Descending latitude (+85 .. -85) as in ERA5/CMIP6/OISST raw arrays
    const rawLats = [60, 40, 20, -20, -40, -60];
    const lons = [160, -150, -30, 80]; // 160E & 150W are Pacific; 30W Atlantic; 80E Indian
    const ny = rawLats.length, nx = lons.length;
    const raw = new Float32Array(ny * nx).fill(400);

    // Basin ID 2 = North Pacific (ID 6 = South Pacific, ID 3 = North Atlantic, ID 7 = South Atlantic)
    expect(lookupBasinId(160, 20)).toBe(2);
    expect(lookupBasinId(160, -20)).toBe(6);
    expect(lookupBasinId(-40, 32)).toBe(3);
    expect(lookupBasinId(-18, -24)).toBe(7);

    const masked = applyBasinMaskToArray(raw, [ny, nx], 2, rawLats, lons);
    for (let y = 0; y < ny; y++) {
      for (let x = 0; x < nx; x++) {
        const v = masked[y * nx + x];
        if (rawLats[y] < 0) {
          // Southern hemisphere MUST be NaN when North Pacific is selected
          expect(Number.isNaN(v)).toBe(true);
        }
      }
    }
    // Central North Pacific (20N, 160E) MUST remain finite
    expect(masked[2 * nx + 0]).toBe(400);

    // Area-weighted series using rawLats must report finite mean=400 for North Pacific
    const series = computeAreaWeightedSeries(raw, [1, ny, nx], [0], rawLats, lons, undefined, 2, false);
    expect(series.values[0]).toBeCloseTo(400, 4);
    expect(series.validPixels).toBeGreaterThan(0);
  });

  it('ToFloat16 scalingFactor recovers true physical units via stored * 10^(+scalingFactor)', () => {
    // Extreme small CMIP6 flux (~2.45e-9)
    const smallRaw = new Float32Array([2.45e-9, -1.2e-9, 0, NaN]);
    const [smallF16, smallSf] = ToFloat16(smallRaw);
    expect(smallSf).toBeDefined();
    expect(smallSf!).toBeLessThan(0);
    const smallRec = smallF16[0] * Math.pow(10, smallSf ?? 0);
    expect(Math.abs(smallRec - 2.45e-9) / 2.45e-9).toBeLessThan(1e-2);

    // Large surface pressure (~101325 Pa)
    const largeRaw = new Float32Array([101325, 98500, NaN]);
    const [largeF16, largeSf] = ToFloat16(largeRaw);
    expect(largeSf).toBeGreaterThan(0);
    const largeRec = largeF16[0] * Math.pow(10, largeSf ?? 0);
    expect(Math.abs(largeRec - 101325) / 101325).toBeLessThan(1e-2);
  });

  it('classifies time-series vs depth-profile vs single-timestep datasets universally', () => {
    // 1. GLOBAL_DO (time=1, depth=176, lat=545, lon=720) -> depth profile only, NO time series!
    const doCap = getSeriesAxisCapability({
      dataShape: [176, 545, 720],
      isFlat: false,
      zDimName: 'depth',
      zDimUnit: 'm',
      zAxisIdx: 0,
      variable: 'OXY',
      zMeta: [{
        name: 'OXY',
        dims: [
          { name: 'time', len: 1, units: 'days since 1950-01-01T00:00:00Z' },
          { name: 'depth', len: 176, units: 'm' },
          { name: 'latitude', len: 545, units: 'degree_north' },
          { name: 'longitude', len: 720, units: 'degree_east' },
        ],
      }],
    });
    expect(doCap.canPlotTimeSeries).toBe(false);
    expect(doCap.canPlotDepthProfile).toBe(true);
    expect(doCap.canPlotAny1DSeries).toBe(true);
    expect(doCap.seriesKind).toBe('profile');
    expect(doCap.isSingleTimestep).toBe(true);
    expect(doCap.canComputeClimatology).toBe(false);
    expect(doCap.canComputeTrend).toBe(false);

    // 2. fCO2 (time=516, lat=180, lon=360) -> full time series + climatology + trend
    const fcCap = getSeriesAxisCapability({
      dataShape: [516, 180, 360],
      isFlat: false,
      zDimName: 'time',
      zDimUnit: 'days since 1970-01-01',
      zAxisIdx: 0,
    });
    expect(fcCap.canPlotTimeSeries).toBe(true);
    expect(fcCap.seriesKind).toBe('timeseries');
    expect(fcCap.isSingleTimestep).toBe(false);
    expect(fcCap.canComputeClimatology).toBe(true);
    expect(fcCap.canComputeTrend).toBe(true);

    // 3. Single-timestep snapshot (time=1, lat=180, lon=360) -> NO 1D series at all
    const snapCap = getSeriesAxisCapability({
      dataShape: [1, 180, 360],
      isFlat: false,
      zDimName: 'time',
      zDimUnit: 'days since 2024-01-01',
      zAxisIdx: 0,
    });
    expect(snapCap.canPlotTimeSeries).toBe(false);
    expect(snapCap.canPlotAny1DSeries).toBe(false);
    expect(snapCap.seriesKind).toBe('none');
    expect(snapCap.isSingleTimestep).toBe(true);

    // 4. Short 3-month series -> curve OK, climatology & trend disabled
    const shortCap = getSeriesAxisCapability({
      dataShape: [3, 180, 360],
      isFlat: false,
      zDimName: 'time',
      zDimUnit: 'days since 2024-01-01',
      zAxisIdx: 0,
    });
    expect(shortCap.canPlotTimeSeries).toBe(true);
    expect(shortCap.canComputeAnnualMean).toBe(true);
    expect(shortCap.canComputeClimatology).toBe(false);
    expect(shortCap.canComputeTrend).toBe(false);

    // 5. Pure 2D grid -> disabled
    const flatCap = getSeriesAxisCapability({
      dataShape: [180, 360],
      isFlat: true,
    });
    expect(flatCap.canPlotAny1DSeries).toBe(false);
    expect(flatCap.seriesKind).toBe('none');
  });
});
