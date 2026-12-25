import { describe, it, expect } from 'vitest';
import proj4 from 'proj4';
import {
  beautifyScientificText,
  buildExportFilename,
  buildFigureSvg,
  buildProjectedCartography,
  computeFigureLayout,
  computeNiceLinearTicks,
  factorCommonExponent,
  formatGeoTick,
  getExportPalette,
  validateFigureLayout,
  type ColorbarLocation,
  type ExportBackdrop,
  type ExportPlotKind,
} from '@/lib/figureExport';
import {
  DEFAULT_NATIVE_CRS,
  PROJECTION_PRESETS,
  detectPresetId,
} from '@/data/geo/projectionPresets';

function hexLum(hex: string): number {
  const clean = hex.replace('#', '');
  const r = parseInt(clean.slice(0, 2), 16) / 255;
  const g = parseInt(clean.slice(2, 4), 16) / 255;
  const b = parseInt(clean.slice(4, 6), 16) / 255;
  const toLin = (c: number) => (c <= 0.03928 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4));
  return 0.2126 * toLin(r) + 0.7152 * toLin(g) + 0.0722 * toLin(b);
}
function contrastRatio(a: string, b: string): number {
  const la = hexLum(a);
  const lb = hexLum(b);
  return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
}

function getProjBounds(projStr: string, presetId: string): { xMin: number; xMax: number; yMin: number; yMax: number; aspect: number } {
  const preset = PROJECTION_PRESETS.find((p) => p.id === presetId);
  const p = proj4(DEFAULT_NATIVE_CRS, projStr);
  const latMin = preset?.polarHemisphere === 'north' ? 0 : preset?.latClamp ? preset.latClamp[0] : -89.9;
  const latMax = preset?.polarHemisphere === 'south' ? 0 : preset?.latClamp ? preset.latClamp[1] : 89.9;
  let xMin = Infinity, xMax = -Infinity, yMin = Infinity, yMax = -Infinity;
  for (let i = 0; i <= 36; i++) {
    const lon = -180 + (i / 36) * 360;
    for (let j = 0; j <= 18; j++) {
      const lat = latMin + (j / 18) * (latMax - latMin);
      const [px, py] = p.forward([lon, lat]);
      if (Number.isFinite(px) && Number.isFinite(py)) {
        if (px < xMin) xMin = px;
        if (px > xMax) xMax = px;
        if (py < yMin) yMin = py;
        if (py > yMax) yMax = py;
      }
    }
  }
  return { xMin, xMax, yMin, yMax, aspect: (xMax - xMin) / Math.max(1e-6, yMax - yMin) };
}

describe('Publication-grade figureExport stress suite (200+ scenarios)', () => {
  const issues: string[] = [];

  it('passes WCAG AA contrast (>= 4.5:1) on paper and dark studio backdrops', () => {
    for (const bd of ['paper', 'dark'] as ExportBackdrop[]) {
      const pal = getExportPalette(bd);
      expect(contrastRatio(pal.inkColor, pal.bgColor)).toBeGreaterThanOrEqual(7);
      expect(contrastRatio(pal.subColor, pal.bgColor)).toBeGreaterThanOrEqual(4.5);
      expect(contrastRatio(pal.axisColor, pal.bgColor)).toBeGreaterThanOrEqual(7);
      expect(contrastRatio(pal.tickColor, pal.bgColor)).toBeGreaterThanOrEqual(4.5);
    }
  });

  it('formats chemical formulas, CF units, and geographic degree labels cleanly', () => {
    expect(beautifyScientificText('fCO2')).toBe('fCO₂');
    expect(beautifyScientificText('pCO2')).toBe('pCO₂');
    expect(beautifyScientificText('umol kg-1')).toBe('μmol kg⁻¹');
    expect(beautifyScientificText('uatm')).toBe('μatm');
    expect(beautifyScientificText('W m-2')).toBe('W m⁻²');
    expect(beautifyScientificText('degC')).toBe('°C');
    expect(formatGeoTick(0, false)).toBe('0°');
    expect(formatGeoTick(-0, true)).toBe('0°');
    expect(formatGeoTick(150, false)).toBe('150°E');
    expect(formatGeoTick(-60, false)).toBe('60°W');
    expect(formatGeoTick(180, false)).toBe('180°');
    expect(formatGeoTick(210, false)).toBe('150°W');
    expect(formatGeoTick(30, true)).toBe('30°N');
    expect(formatGeoTick(-60, true)).toBe('60°S');
  });

  it('generates clean nice ticks and common exponents for extreme ranges', () => {
    const cases: [number, number, number][] = [
      [117.57, 604.17, 5],
      [0, 391.32, 5],
      [-2.1, 32.4, 5],
      [-4.8, 4.8, 5],
      [-2.4e-9, 2.4e-9, 5],
      [98000, 103500, 5],
      [0.0001, 0.0009, 5],
      [42, 42, 5],
    ];
    for (const [minV, maxV, n] of cases) {
      const raw = computeNiceLinearTicks(minV, maxV, n);
      expect(raw.length).toBeGreaterThanOrEqual(minV === maxV ? 1 : 2);
      for (const tk of raw) {
        expect(tk.frac).toBeGreaterThanOrEqual(-1e-6);
        expect(tk.frac).toBeLessThanOrEqual(1 + 1e-6);
        expect(tk.label).not.toContain('NaN');
        expect(tk.label).not.toContain('Infinity');
      }
      const factored = factorCommonExponent(raw);
      if (Math.max(Math.abs(minV), Math.abs(maxV)) < 1e-3 && maxV !== minV) {
        expect(factored.exponentSuffix).toMatch(/×10/);
      }
    }
    // Symmetric anomaly range must contain exact 0 tick
    const sym = computeNiceLinearTicks(-4.8, 4.8, 5);
    expect(sym.some((t) => Math.abs(t.value) < 1e-9)).toBe(true);
  });

  it('builds valid projected cartography across all 13 presets × 4 central meridians (52 projections)', () => {
    const lons = [150, 180, 0, -60];
    const failures: string[] = [];
    for (const preset of PROJECTION_PRESETS) {
      for (const lon0 of lons) {
        const crs = preset.buildProj(lon0);
        expect(detectPresetId(crs)).toBe(preset.id);
        const b = getProjBounds(crs, preset.id);
        const layout = computeFigureLayout({
          width: 1600,
          height: 1000,
          plotKind: 'flat',
          srcAspect: b.aspect,
          title: `fCO₂ — ${preset.nameEn} (${lon0}°)`,
          subtitle: '2024-12 · Global Ocean',
          includeTitle: true,
          includeSubtitle: true,
          includeAxis: true,
          includeGraticule: true,
          includeColorbar: true,
          includeWatermark: false,
          cbarLoc: 'bottom',
          cbarNum: 6,
          cbarTitle: 'fCO₂ [μatm]',
          minVal: 117.57,
          maxVal: 604.17,
          extendArrows: true,
          discreteLevels: 0,
          isProjected: true,
          isPolar: preset.category === 'polar',
        });
        const carto = buildProjectedCartography({
          destCRS: crs,
          nativeCRS: DEFAULT_NATIVE_CRS,
          xMin: b.xMin,
          xMax: b.xMax,
          yMin: b.yMin,
          yMax: b.yMax,
          mapRect: layout.mapRect,
          scale: layout.scale,
          includeGraticule: true,
          includeAxis: true,
        });
        expect(carto.boundaryPath.length).toBeGreaterThanOrEqual(4);
        expect(carto.graticuleLines.length).toBeGreaterThanOrEqual(4);
        // Every global/polar projection MUST keep >= 5 legible longitude ticks (catches pole-collapse!)
        expect(carto.xLabels.length).toBeGreaterThanOrEqual(5);
        if (preset.category !== 'polar') {
          expect(carto.yLabels.length).toBeGreaterThanOrEqual(3);
        }
        // No projected meter ticks ending in "M" or "k"
        for (const lbl of [...carto.xLabels, ...carto.yLabels]) {
          expect(lbl.text).toMatch(/°/);
        }
        const val = validateFigureLayout(layout, carto);
        if (!val.ok) {
          failures.push(`${preset.id}@${lon0}: overlaps=${val.overlaps.join(',')} oob=${val.outOfBounds.join(',')}`);
        }
        const svg = buildFigureSvg(layout, getExportPalette('paper'), 'data:image/png;base64,AA==', carto, ['#2b83ba', '#ffffbf', '#d7191c']);
        expect(svg).toContain('<svg');
        expect(svg).toContain('clipPath');
        expect(svg).not.toContain('NaN');
        expect(svg).not.toContain('undefined');
      }
    }
    expect(failures).toEqual([]);
  });

  it('passes 128-case layout matrix: 4 plotKinds × 4 cbarLocs × 4 resolutions × 2 data ranges', () => {
    const plotKinds: ExportPlotKind[] = ['flat', 'sphere', 'volume', 'point-cloud'];
    const cbarLocs: ColorbarLocation[] = ['bottom', 'top', 'right', 'left'];
    const sizes: [number, number][] = [
      [640, 480],
      [1280, 800],
      [1000, 1000],
      [2560, 1440],
    ];
    const ranges: [string, number, number, string][] = [
      ['fCO₂ [μatm]', 117.57, 604.17, 'Global Ocean Surface fCO₂'],
      ['Flux [mol m⁻² yr⁻¹]', -2.4e-9, 2.4e-9, '全球海气 CO₂ 通量异常（非常长的主标题用来检验自动缩放不溢出边界）'],
    ];

    const failures: string[] = [];
    let count = 0;
    for (const pk of plotKinds) {
      for (const loc of cbarLocs) {
        for (const [w, h] of sizes) {
          for (const [cbarTitle, minV, maxV, title] of ranges) {
            count++;
            const srcAspect = pk === 'flat' ? 2.0 : pk === 'sphere' ? 1.0 : 1.25;
            const layout = computeFigureLayout({
              width: w,
              height: h,
              plotKind: pk,
              srcAspect,
              title,
              subtitle: '2024-12 · Linear Trend (/decade) · North Pacific',
              includeTitle: true,
              includeSubtitle: true,
              includeAxis: pk === 'flat',
              includeGraticule: pk === 'flat',
              includeColorbar: true,
              includeWatermark: true,
              cbarLoc: loc,
              cbarNum: 7,
              cbarTitle,
              minVal: minV,
              maxVal: maxV,
              extendArrows: true,
              discreteLevels: count % 2 === 0 ? 9 : 0,
              isProjected: false,
              isPolar: false,
            });
            const carto = pk === 'flat'
              ? buildProjectedCartography({
                  xMin: -179.5,
                  xMax: 179.5,
                  yMin: -89.5,
                  yMax: 89.5,
                  mapRect: layout.mapRect,
                  scale: layout.scale,
                  includeGraticule: true,
                  includeAxis: true,
                })
              : undefined;
            const val = validateFigureLayout(layout, carto);
            if (!val.ok) {
              failures.push(`${pk}/${loc}/${w}x${h}/${minV}: overlaps=${val.overlaps.join(',')} oob=${val.outOfBounds.join(',')}`);
            }
          }
        }
      }
    }
    expect(count).toBe(128);
    if (failures.length > 0) {
      issues.push(...failures);
    }
    expect(failures).toEqual([]);
  });

  it('passes 32-case regional, extreme-aspect, discrete-band, and backdrop matrix', () => {
    const cases: { name: string; w: number; h: number; xMin: number; xMax: number; yMin: number; yMax: number; bd: ExportBackdrop; cbarNum: number; discrete: number }[] = [];
    const bds: ExportBackdrop[] = ['paper', 'dark', 'transparent'];
    const dims: [number, number][] = [[900, 1200], [2100, 900], [3840, 2160], [800, 520]];
    const regions: [number, number, number, number][] = [
      [100, 160, 0, 50],
      [-180, 180, -80, 80],
    ];
    let i = 0;
    for (const [w, h] of dims) {
      for (const [xMin, xMax, yMin, yMax] of regions) {
        for (const bd of bds) {
          i++;
          if (cases.length >= 24) break;
          cases.push({
            name: `${w}x${h}_${bd}_${xMin}..${xMax}`,
            w, h, xMin, xMax, yMin, yMax, bd,
            cbarNum: i % 2 === 0 ? 11 : 5,
            discrete: i % 3 === 0 ? 12 : 0,
          });
        }
      }
    }
    // Add 8 extreme pressure/SST/tiny-flux cases
    const extra: [number, number, string][] = [
      [98000, 103500, 'SLP [Pa]'],
      [-1.8, 31.2, 'SST [°C]'],
      [0, 391.32, 'OXY [μmol kg⁻¹]'],
      [-0.0005, 0.0005, 'dC/dt'],
      [0, 1, 'Mask'],
      [100, 100.01, 'Tight'],
      [-500, -100, 'Neg'],
      [0.01, 100, 'Wide'],
    ];
    const failures: string[] = [];
    for (const c of cases) {
      const aspect = (c.xMax - c.xMin) / (c.yMax - c.yMin);
      const layout = computeFigureLayout({
        width: c.w,
        height: c.h,
        plotKind: 'flat',
        srcAspect: aspect,
        title: 'Surface Dissolved Oxygen',
        subtitle: '2024-01-15 · Depth: 10 m',
        includeTitle: true,
        includeSubtitle: true,
        includeAxis: true,
        includeGraticule: true,
        includeColorbar: true,
        includeWatermark: false,
        cbarLoc: 'bottom',
        cbarNum: c.cbarNum,
        cbarTitle: 'OXY [μmol kg⁻¹]',
        minVal: 0,
        maxVal: 391.32,
        extendArrows: true,
        discreteLevels: c.discrete,
        isProjected: false,
        isPolar: false,
      });
      const carto = buildProjectedCartography({
        xMin: c.xMin, xMax: c.xMax, yMin: c.yMin, yMax: c.yMax,
        mapRect: layout.mapRect, scale: layout.scale,
        includeGraticule: true, includeAxis: true,
      });
      const val = validateFigureLayout(layout, carto);
      if (!val.ok) failures.push(`${c.name}: overlaps=${val.overlaps.join(',')} oob=${val.outOfBounds.join(',')}`);
    }
    for (const [minV, maxV, label] of extra) {
      const layout = computeFigureLayout({
        width: 1400, height: 900, plotKind: 'flat', srcAspect: 2,
        title: label, subtitle: '', includeTitle: true, includeSubtitle: false,
        includeAxis: true, includeGraticule: true, includeColorbar: true, includeWatermark: false,
        cbarLoc: 'right', cbarNum: 7, cbarTitle: label,
        minVal: minV, maxVal: maxV, extendArrows: true, discreteLevels: 0,
        isProjected: false, isPolar: false,
      });
      const val = validateFigureLayout(layout);
      if (!val.ok) failures.push(`extra/${label}: overlaps=${val.overlaps.join(',')} oob=${val.outOfBounds.join(',')}`);
    }
    expect(failures).toEqual([]);
  });

  it('produces clean descriptive export filenames', () => {
    const fn = buildExportFilename('fCO2', 'flat', '+proj=robin +lon_0=150 +datum=WGS84', '2024-12', 'png');
    expect(fn).toBe('fCO2_flat_robin_150E_2024-12.png');
    const fn2 = buildExportFilename('OXY', 'volume', undefined, 'depth 10m', 'svg');
    expect(fn2).toBe('OXY_volume_depth_10m.svg');
  });
});
