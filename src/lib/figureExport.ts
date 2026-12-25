import proj4, { type Converter } from 'proj4';
import {
  DEFAULT_NATIVE_CRS,
  PROJECTION_PRESETS,
  detectPresetId,
  normalizeLon180,
  parseCentralLon,
} from '@/data/geo/projectionPresets';

export type ExportBackdrop = 'paper' | 'dark' | 'transparent';
export type ColorbarLocation = 'bottom' | 'top' | 'right' | 'left';
export type ExportPlotKind = 'flat' | 'sphere' | 'volume' | 'point-cloud';

export interface ExportPalette {
  backdrop: ExportBackdrop;
  bgColor: string;
  inkColor: string;
  subColor: string;
  axisColor: string;
  tickColor: string;
  frameColor: string;
  gridColor: string;
  gridAlpha: number;
  cbarBorder: string;
  watermarkColor: string;
}

export function getExportPalette(backdrop: ExportBackdrop): ExportPalette {
  if (backdrop === 'dark') {
    return {
      backdrop,
      bgColor: '#0f172a',
      inkColor: '#f8fafc',
      subColor: '#94a3b8',
      axisColor: '#e2e8f0',
      tickColor: '#cbd5e1',
      frameColor: '#94a3b8',
      gridColor: '#cbd5e1',
      gridAlpha: 0.22,
      cbarBorder: '#94a3b8',
      watermarkColor: '#64748b',
    };
  }
  if (backdrop === 'transparent') {
    return {
      backdrop,
      bgColor: 'transparent',
      inkColor: '#0f172a',
      subColor: '#475569',
      axisColor: '#1e293b',
      tickColor: '#334155',
      frameColor: '#1e293b',
      gridColor: '#334155',
      gridAlpha: 0.20,
      cbarBorder: '#1e293b',
      watermarkColor: '#64748b',
    };
  }
  // Archival white studio paper (default)
  return {
    backdrop: 'paper',
    bgColor: '#ffffff',
    inkColor: '#0f172a',
    subColor: '#475569',
    axisColor: '#1e293b',
    tickColor: '#334155',
    frameColor: '#1e293b',
    gridColor: '#334155',
    gridAlpha: 0.22,
    cbarBorder: '#1e293b',
    watermarkColor: '#94a3b8',
  };
}

export const EXPORT_FONT_FAMILY =
  '"Inter", "Segoe UI", "PingFang SC", "Microsoft YaHei", "Helvetica Neue", Arial, sans-serif';

/** Light typography upgrade for common ocean/atmosphere variables and CF units. */
export function beautifyScientificText(raw?: string | null): string {
  if (!raw) return '';
  let s = raw.trim();
  if (!s) return '';

  // Common unit cleanups
  s = s
    .replace(/\bdegrees?_?(?:east|north|west|south)\b/gi, '°')
    .replace(/\bdegree_?C(?:elsius)?\b|\bdegC\b/gi, '°C')
    .replace(/\bdegree_?K\b|\bdegK\b/gi, 'K')
    .replace(/\bu(atm|mol|g|m|eq)\b/gi, 'μ$1')
    .replace(/\bkg\s*m\s*\^?\s*-2\s*s\s*\^?\s*-1\b/gi, 'kg m⁻² s⁻¹')
    .replace(/\bmol\s*m\s*\^?\s*-2\s*(?:yr|y)\s*\^?\s*-1\b/gi, 'mol m⁻² yr⁻¹')
    .replace(/\bmol\s*m\s*\^?\s*-3\b/gi, 'mol m⁻³')
    .replace(/\bμ?mol\s*kg\s*\^?\s*-1\b/gi, (m) => m.replace(/kg\s*\^?\s*-1/i, 'kg⁻¹'))
    .replace(/\bW\s*m\s*\^?\s*-2\b/gi, 'W m⁻²')
    .replace(/\bm\s*s\s*\^?\s*-1\b/gi, 'm s⁻¹')
    .replace(/\bm\s*s\s*\^?\s*-2\b/gi, 'm s⁻²')
    .replace(/\bmm\s*(?:day|d)\s*\^?\s*-1\b/gi, 'mm d⁻¹')
    .replace(/\bg\s*kg\s*\^?\s*-1\b/gi, 'g kg⁻¹')
    .replace(/\bkm\s*\^?\s*2\b/gi, 'km²')
    .replace(/\bm\s*\^?\s*2\b/gi, 'm²')
    .replace(/\bm\s*\^?\s*3\b/gi, 'm³')
    .replace(/\b([a-zA-Zμ]+)\s*\^?\s*-1\b/g, '$1⁻¹')
    .replace(/\b([a-zA-Zμ]+)\s*\^?\s*-2\b/g, '$1⁻²')
    .replace(/\b([a-zA-Zμ]+)\s*\^?\s*-3\b/g, '$1⁻³');

  // Common trace gas / nutrient chemical formulas (only standalone tokens)
  s = s
    .replace(/\bfCO2\b/g, 'fCO₂')
    .replace(/\bpCO2\b/g, 'pCO₂')
    .replace(/\bCO2\b/g, 'CO₂')
    .replace(/\bN2O\b/g, 'N₂O')
    .replace(/\bCH4\b/g, 'CH₄')
    .replace(/\bH2O\b/g, 'H₂O')
    .replace(/\bNO3\b/g, 'NO₃')
    .replace(/\bPO4\b/g, 'PO₄')
    .replace(/\bSiO4\b/g, 'SiO₄')
    .replace(/\bO2\b/g, 'O₂');

  return s;
}

export function formatAxisTitle(name?: string, unit?: string): string {
  const n = (name ?? '').trim();
  const u = (unit ?? '').trim();
  if (!n) return '';
  const lowerN = n.toLowerCase();
  const lowerU = u.toLowerCase();
  // Clean CF geographic names
  if (/^(lon|longitude|x)$/.test(lowerN) && (!u || lowerU.includes('deg'))) {
    return 'Longitude';
  }
  if (/^(lat|latitude|y)$/.test(lowerN) && (!u || lowerU.includes('deg'))) {
    return 'Latitude';
  }
  const cleanU = lowerU.includes('since') || lowerU.includes('deg') ? '' : beautifyScientificText(u);
  const prettyN = beautifyScientificText(n);
  return cleanU ? `${prettyN} (${cleanU})` : prettyN;
}

/** Format a geographic coordinate nicely: 150°E, 180°, 60°W, 0°, 30°N, 60°S */
export function formatGeoTick(val: number, isLat: boolean): string {
  if (!Number.isFinite(val)) return '';
  let v = val;
  if (!isLat) {
    // Normalize longitudes into [-180, 180]
    if (v > 180.001 || v < -180.001) {
      v = normalizeLon180(v);
    }
  }
  if (Math.abs(v) < 1e-6) return '0°';
  const r = Math.round(v);
  const isInt = Math.abs(v - r) < 0.05;
  const mag = isInt ? String(Math.abs(r)) : Math.abs(v).toFixed(1);
  if (isLat) {
    return `${mag}°${v > 0 ? 'N' : 'S'}`;
  }
  if (Math.abs(Math.abs(v) - 180) < 0.05) return '180°';
  return `${mag}°${v > 0 ? 'E' : 'W'}`;
}

export function formatSciNumber(val: number, decimals?: number): string {
  if (!Number.isFinite(val)) return '';
  if (val === 0) return '0';
  const abs = Math.abs(val);
  if (abs < 1e-3 || abs >= 1e5) {
    const exp = Math.floor(Math.log10(abs));
    const mant = val / Math.pow(10, exp);
    const d = decimals !== undefined ? Math.max(0, Math.min(3, decimals)) : (Math.abs(mant - Math.round(mant)) < 0.01 ? 0 : 1);
    const mantStr = mant.toFixed(d).replace(/\.?0+$/, '') || '0';
    return `${mantStr}×10${toSuperscript(exp)}`;
  }
  if (decimals !== undefined) {
    const fixed = val.toFixed(Math.max(0, Math.min(4, decimals)));
    return fixed === '-0' || fixed === '-0.0' || fixed === '-0.00' ? '0' : fixed;
  }
  return parseFloat(val.toFixed(2)).toString();
}

function toSuperscript(n: number): string {
  const map: Record<string, string> = {
    '-': '⁻', '0': '⁰', '1': '¹', '2': '²', '3': '³', '4': '⁴',
    '5': '⁵', '6': '⁶', '7': '⁷', '8': '⁸', '9': '⁹',
  };
  return String(n).split('').map((c) => map[c] ?? c).join('');
}

export interface ScientificTick {
  value: number;
  frac: number; // 0..1 position along [minVal, maxVal]
  label: string;
}

/**
 * Generates clean, human-readable scientific ticks strictly inside [minVal, maxVal]
 * using {1, 2, 2.5, 5} × 10^k nice step intervals with uniform decimal formatting.
 */
export function computeNiceLinearTicks(
  minVal: number,
  maxVal: number,
  targetCount = 5
): ScientificTick[] {
  if (!Number.isFinite(minVal) || !Number.isFinite(maxVal)) return [];
  const count = Math.max(2, Math.min(15, Math.round(targetCount)));
  const span = maxVal - minVal;
  if (span <= 0 || !Number.isFinite(span)) {
    return [{ value: minVal, frac: 0.5, label: formatSciNumber(minVal) }];
  }

  // Exact symmetric zero-centered tick set when range is symmetric around 0
  const isSymmetric =
    minVal < 0 &&
    maxVal > 0 &&
    Math.abs(Math.abs(minVal) - Math.abs(maxVal)) <= span * 0.02;

  const rawStep = span / Math.max(1, count - 1);
  const mag = Math.pow(10, Math.floor(Math.log10(rawStep)));
  const candidates = [1, 2, 2.5, 5, 10, 0.5, 0.25, 0.2];
  let bestTicks: number[] = [];
  let bestScore = Infinity;

  for (const mult of candidates) {
    const step = mult * mag;
    if (step <= 0 || !Number.isFinite(step)) continue;
    const eps = step * 1e-6;
    const first = isSymmetric
      ? -Math.floor((maxVal + eps) / step) * step
      : Math.ceil((minVal - eps) / step) * step;
    const ticks: number[] = [];
    for (let v = first; v <= maxVal + eps; v += step) {
      const snapped = Math.abs(v) < step * 1e-9 ? 0 : v;
      if (snapped >= minVal - eps && snapped <= maxVal + eps) {
        ticks.push(snapped);
      }
      if (ticks.length > 30) break;
    }
    if (ticks.length < 2) continue;
    const coverage = (ticks[ticks.length - 1] - ticks[0]) / span;
    const countPenalty = Math.abs(ticks.length - count) * 1.15;
    const edgeBonus = coverage < 0.62 ? 4 : coverage < 0.72 ? 1.5 : 0;
    const symBonus = isSymmetric && ticks.includes(0) ? -0.8 : 0;
    const score = countPenalty + edgeBonus + symBonus;
    if (score < bestScore) {
      bestScore = score;
      bestTicks = ticks;
    }
  }

  // Fallback to even spacing if nice ticks produced fewer than 2 ticks
  if (bestTicks.length < 2) {
    bestTicks = Array.from({ length: count }, (_, i) => minVal + (i / (count - 1)) * span);
  }

  // Determine uniform decimal precision matching the tick step
  const maxAbs = Math.max(Math.abs(minVal), Math.abs(maxVal));
  const useSci = maxAbs > 0 && (maxAbs < 1e-3 || maxAbs >= 1e5);
  const stepEst = Math.abs(bestTicks[1] - bestTicks[0]);
  const sharedExp = useSci ? Math.floor(Math.log10(maxAbs)) : 0;

  let decimals = 0;
  if (useSci) {
    const stepScaled = stepEst / Math.pow(10, sharedExp);
    decimals = stepScaled >= 1 ? 0 : stepScaled >= 0.1 ? 1 : 2;
  } else {
    if (stepEst >= 1 - 1e-9 && Math.abs(stepEst - Math.round(stepEst)) < 1e-6) decimals = 0;
    else if (stepEst >= 0.1 - 1e-9 && Math.abs(stepEst * 10 - Math.round(stepEst * 10)) < 1e-6) decimals = 1;
    else if (stepEst >= 0.01 - 1e-9) decimals = 2;
    else if (stepEst >= 0.001 - 1e-9) decimals = 3;
    else decimals = 4;
  }

  // Format uniformly; if scientific notation, put shared ×10^k cleanly on each or compact form
  return bestTicks.map((val) => {
    const frac = Math.max(0, Math.min(1, (val - minVal) / span));
    let label: string;
    if (useSci) {
      if (val === 0) label = '0';
      else {
        const m = val / Math.pow(10, sharedExp);
        label = `${m.toFixed(decimals)}×10${toSuperscript(sharedExp)}`;
      }
    } else {
      const fixed = val.toFixed(decimals);
      label = /^-0(\.0+)?$/.test(fixed) ? '0' : fixed;
    }
    return { value: val, frac, label };
  });
}

/** Check if scientific notation has a common exponent we can factor out cleanly onto colorbar title. */
export function factorCommonExponent(ticks: ScientificTick[]): {
  ticks: ScientificTick[];
  exponentSuffix: string;
} {
  const nonZero = ticks.filter((t) => t.value !== 0 && Number.isFinite(t.value));
  if (nonZero.length === 0) return { ticks, exponentSuffix: '' };
  const maxAbs = Math.max(...nonZero.map((t) => Math.abs(t.value)));
  if (maxAbs >= 1e-3 && maxAbs < 1e5) return { ticks, exponentSuffix: '' };

  const exp = Math.floor(Math.log10(maxAbs));
  const scale = Math.pow(10, exp);
  const scaledVals = ticks.map((t) => t.value / scale);
  const stepEst = ticks.length >= 2 ? Math.abs(scaledVals[1] - scaledVals[0]) : 1;
  const dec = stepEst >= 1 - 1e-6 ? 0 : stepEst >= 0.1 - 1e-6 ? 1 : 2;
  const factored = ticks.map((t, i) => {
    const s = scaledVals[i].toFixed(dec);
    return { ...t, label: /^-0(\.0+)?$/.test(s) ? '0' : s };
  });
  return {
    ticks: factored,
    exponentSuffix: `×10${toSuperscript(exp)}`,
  };
}

export interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface Point2D {
  x: number;
  y: number;
}

export interface TickLabelItem {
  text: string;
  x: number;
  y: number;
  tickX0: number;
  tickY0: number;
  tickX1: number;
  tickY1: number;
  align: 'left' | 'center' | 'right';
  baseline: 'top' | 'middle' | 'bottom';
  /** Subtle backdrop halo for inline labels (e.g. equator longitudes on Mollweide/Sinusoidal) */
  halo?: boolean;
  /** Whether to draw the short tick line segment */
  drawTick?: boolean;
  bbox: Rect;
}

export interface ProjectedCartography {
  isProjected: boolean;
  isPolar: boolean;
  isCurvedBoundary: boolean;
  boundaryPath: Point2D[];
  graticuleLines: Point2D[][];
  xLabels: TickLabelItem[];
  yLabels: TickLabelItem[];
  xAxisTitle: string;
  yAxisTitle: string;
  xAxisTitlePos: Point2D | null;
  yAxisTitlePos: Point2D | null;
  showAxisTitles: boolean;
}

function estimateTextWidth(text: string, fontSize: number): number {
  let w = 0;
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    if (code > 0x2e80) w += fontSize * 0.98; // CJK fullwidth
    else if (text[i] === 'i' || text[i] === 'l' || text[i] === '.' || text[i] === ' ') w += fontSize * 0.34;
    else if (text[i] === 'W' || text[i] === 'M' || text[i] === '×') w += fontSize * 0.82;
    else w += fontSize * 0.56;
  }
  return w;
}

function makeTextBBox(
  text: string,
  x: number,
  y: number,
  fontSize: number,
  align: 'left' | 'center' | 'right',
  baseline: 'top' | 'middle' | 'bottom'
): Rect {
  const w = estimateTextWidth(text, fontSize);
  const h = fontSize * 1.15;
  const rx = align === 'center' ? x - w / 2 : align === 'right' ? x - w : x;
  const ry = baseline === 'middle' ? y - h / 2 : baseline === 'bottom' ? y - h : y;
  return { x: rx, y: ry, w, h };
}

export function rectsOverlap(a: Rect, b: Rect, pad = 1): boolean {
  return !(
    a.x + a.w + pad <= b.x ||
    b.x + b.w + pad <= a.x ||
    a.y + a.h + pad <= b.y ||
    b.y + b.h + pad <= a.y
  );
}

/** Filters label candidates greedily to guarantee zero text overlap. */
function filterNonOverlappingLabels(items: TickLabelItem[], minPad = 4): TickLabelItem[] {
  const kept: TickLabelItem[] = [];
  for (const item of items) {
    if (kept.some((k) => rectsOverlap(k.bbox, item.bbox, minPad))) continue;
    kept.push(item);
  }
  return kept;
}

function splitLineOnJump(pts: Point2D[], maxJump: number): Point2D[][] {
  const segs: Point2D[][] = [];
  let cur: Point2D[] = [];
  for (const p of pts) {
    if (!Number.isFinite(p.x) || !Number.isFinite(p.y)) {
      if (cur.length > 1) segs.push(cur);
      cur = [];
      continue;
    }
    if (cur.length > 0) {
      const prev = cur[cur.length - 1];
      if (Math.hypot(p.x - prev.x, p.y - prev.y) > maxJump) {
        if (cur.length > 1) segs.push(cur);
        cur = [p];
        continue;
      }
    }
    cur.push(p);
  }
  if (cur.length > 1) segs.push(cur);
  return segs;
}

/**
 * Generates exact outer boundary polygon, curved interior graticule, and
 * degree-labeled exterior ticks for ANY of the 13 projections or native Plate Carrée.
 */
export function buildProjectedCartography(params: {
  destCRS?: string;
  nativeCRS?: string;
  /** Bounds matching axisDimArrays (projected meters if destCRS active, else degrees) */
  xMin: number;
  xMax: number;
  yMin: number;
  yMax: number;
  mapRect: Rect;
  scale: number;
  includeGraticule: boolean;
  includeAxis: boolean;
  xAxisName?: string;
  yAxisName?: string;
  xAxisUnit?: string;
  yAxisUnit?: string;
  /** Whether data represents a geographic lon/lat grid */
  isGeographic?: boolean;
}): ProjectedCartography {
  const {
    destCRS,
    nativeCRS = DEFAULT_NATIVE_CRS,
    xMin,
    xMax,
    yMin,
    yMax,
    mapRect,
    scale,
    includeGraticule,
    includeAxis,
    xAxisName,
    yAxisName,
    xAxisUnit,
    yAxisUnit,
    isGeographic = true,
  } = params;

  const tickFontSize = Math.round(11.5 * scale);
  const axisFontSize = Math.round(12.5 * scale);
  const tickLen = Math.round(4.5 * scale);
  const tickGap = Math.round(6.5 * scale);
  const xSpan = Math.max(1e-6, xMax - xMin);
  const ySpan = Math.max(1e-6, yMax - yMin);

  const toPx = (mx: number, my: number): Point2D => ({
    x: mapRect.x + ((mx - xMin) / xSpan) * mapRect.w,
    y: mapRect.y + (1 - (my - yMin) / ySpan) * mapRect.h,
  });

  // ---- CASE 1: Native Equirectangular / Plate Carrée (or non-geographic 2D slice) ---- //
  if (!destCRS) {
    const boundaryPath: Point2D[] = [
      { x: mapRect.x, y: mapRect.y },
      { x: mapRect.x + mapRect.w, y: mapRect.y },
      { x: mapRect.x + mapRect.w, y: mapRect.y + mapRect.h },
      { x: mapRect.x, y: mapRect.y + mapRect.h },
    ];
    const graticuleLines: Point2D[][] = [];
    const xLabels: TickLabelItem[] = [];
    const yLabels: TickLabelItem[] = [];

    const lonSpan = xMax - xMin;
    const latSpan = yMax - yMin;
    const lonStep = isGeographic
      ? (lonSpan >= 300 ? 60 : lonSpan >= 140 ? 30 : lonSpan >= 60 ? 15 : lonSpan >= 20 ? 5 : 2)
      : 0;
    const latStep = isGeographic
      ? (latSpan >= 140 ? 30 : latSpan >= 70 ? 15 : latSpan >= 30 ? 10 : latSpan >= 10 ? 2 : 1)
      : 0;

    if (isGeographic && lonStep > 0) {
      const edgeTol = Math.min(0.6, lonStep * 0.05);
      const startLon = Math.ceil((xMin - edgeTol) / lonStep) * lonStep;
      for (let lo = startLon; lo <= xMax + edgeTol; lo += lonStep) {
        const f = (lo - xMin) / xSpan;
        if (f < -0.04 || f > 1.04) continue;
        const fc = Math.max(0, Math.min(1, f));
        const px = mapRect.x + fc * mapRect.w;
        if (includeGraticule && fc > 0.01 && fc < 0.99) {
          graticuleLines.push([
            { x: px, y: mapRect.y },
            { x: px, y: mapRect.y + mapRect.h },
          ]);
        }
        if (includeAxis) {
          const text = formatGeoTick(lo, false);
          const ty = mapRect.y + mapRect.h + tickLen + tickGap;
          xLabels.push({
            text,
            x: px,
            y: ty,
            tickX0: px,
            tickY0: mapRect.y + mapRect.h,
            tickX1: px,
            tickY1: mapRect.y + mapRect.h + tickLen,
            align: 'center',
            baseline: 'top',
            bbox: makeTextBBox(text, px, ty, tickFontSize, 'center', 'top'),
          });
        }
      }
    } else {
      const niceX = computeNiceLinearTicks(xMin, xMax, 6);
      for (const tk of niceX) {
        const px = mapRect.x + tk.frac * mapRect.w;
        if (includeGraticule && tk.frac > 0.02 && tk.frac < 0.98) {
          graticuleLines.push([{ x: px, y: mapRect.y }, { x: px, y: mapRect.y + mapRect.h }]);
        }
        if (includeAxis) {
          const ty = mapRect.y + mapRect.h + tickLen + tickGap;
          xLabels.push({
            text: tk.label,
            x: px, y: ty,
            tickX0: px, tickY0: mapRect.y + mapRect.h, tickX1: px, tickY1: mapRect.y + mapRect.h + tickLen,
            align: 'center', baseline: 'top',
            bbox: makeTextBBox(tk.label, px, ty, tickFontSize, 'center', 'top'),
          });
        }
      }
    }

    if (isGeographic && latStep > 0) {
      const edgeTol = Math.min(0.6, latStep * 0.05);
      const startLat = Math.ceil((yMin - edgeTol) / latStep) * latStep;
      for (let la = startLat; la <= yMax + edgeTol; la += latStep) {
        const f = 1 - (la - yMin) / ySpan;
        if (f < -0.04 || f > 1.04) continue;
        const fc = Math.max(0, Math.min(1, f));
        const py = mapRect.y + fc * mapRect.h;
        if (includeGraticule && fc > 0.01 && fc < 0.99) {
          graticuleLines.push([
            { x: mapRect.x, y: py },
            { x: mapRect.x + mapRect.w, y: py },
          ]);
        }
        if (includeAxis) {
          const text = formatGeoTick(la, true);
          const tx = mapRect.x - tickLen - tickGap;
          yLabels.push({
            text,
            x: tx,
            y: py,
            tickX0: mapRect.x - tickLen,
            tickY0: py,
            tickX1: mapRect.x,
            tickY1: py,
            align: 'right',
            baseline: 'middle',
            bbox: makeTextBBox(text, tx, py, tickFontSize, 'right', 'middle'),
          });
        }
      }
    } else {
      const niceY = computeNiceLinearTicks(yMin, yMax, 5);
      for (const tk of niceY) {
        const py = mapRect.y + (1 - tk.frac) * mapRect.h;
        if (includeGraticule && tk.frac > 0.02 && tk.frac < 0.98) {
          graticuleLines.push([{ x: mapRect.x, y: py }, { x: mapRect.x + mapRect.w, y: py }]);
        }
        if (includeAxis) {
          const tx = mapRect.x - tickLen - tickGap;
          yLabels.push({
            text: tk.label,
            x: tx, y: py,
            tickX0: mapRect.x - tickLen, tickY0: py, tickX1: mapRect.x, tickY1: py,
            align: 'right', baseline: 'middle',
            bbox: makeTextBBox(tk.label, tx, py, tickFontSize, 'right', 'middle'),
          });
        }
      }
    }

    const cleanX = filterNonOverlappingLabels(xLabels, Math.round(6 * scale));
    const cleanY = filterNonOverlappingLabels(yLabels, Math.round(4 * scale));
    const showAxisTitles = includeAxis;
    return {
      isProjected: false,
      isPolar: false,
      isCurvedBoundary: false,
      boundaryPath,
      graticuleLines,
      xLabels: cleanX,
      yLabels: cleanY,
      xAxisTitle: formatAxisTitle(xAxisName ?? (isGeographic ? 'longitude' : ''), xAxisUnit),
      yAxisTitle: formatAxisTitle(yAxisName ?? (isGeographic ? 'latitude' : ''), yAxisUnit),
      xAxisTitlePos: showAxisTitles
        ? { x: mapRect.x + mapRect.w / 2, y: mapRect.y + mapRect.h + tickLen + tickGap + Math.round(21 * scale) }
        : null,
      yAxisTitlePos: showAxisTitles
        ? { x: Math.max(Math.round(14 * scale), mapRect.x - Math.round(60 * scale)), y: mapRect.y + mapRect.h / 2 }
        : null,
      showAxisTitles,
    };
  }

  // ---- CASE 2: Projected Scientific Map (Robinson, Equal Earth, Mollweide, Polar, etc.) ---- //
  const presetId = detectPresetId(destCRS);
  const preset = PROJECTION_PRESETS.find((p) => p.id === presetId);
  const lon0 = parseCentralLon(destCRS) ?? 0;
  const isPolar = preset?.category === 'polar';
  const polarHemi = preset?.polarHemisphere;
  const isCylindricalRect = ['eqc', 'merc', 'mill', 'cea'].includes(presetId ?? '');
  const isCurvedBoundary = !isCylindricalRect;

  let proj: Converter | null = null;
  try {
    proj = proj4(nativeCRS, destCRS);
  } catch {
    proj = null;
  }

  if (!proj) {
    // Graceful rectangle fallback if custom CRS string failed to instantiate
    return buildProjectedCartography({ ...params, destCRS: undefined, isGeographic: false });
  }

  const fwdPx = (lon: number, lat: number): Point2D | null => {
    try {
      const [px, py] = proj!.forward([lon, lat]);
      if (!Number.isFinite(px) || !Number.isFinite(py)) return null;
      return toPx(px, py);
    } catch {
      return null;
    }
  };

  const maxJump = Math.max(mapRect.w, mapRect.h) * 0.35;
  const boundaryPath: Point2D[] = [];
  const graticuleLines: Point2D[][] = [];
  const xLabels: TickLabelItem[] = [];
  const yLabels: TickLabelItem[] = [];

  if (isPolar && polarHemi) {
    // Circular polar boundary at equator (0°)
    const rSamples = 180;
    for (let i = 0; i <= rSamples; i++) {
      const lon = -180 + (i / rSamples) * 360;
      const p = fwdPx(lon, 0);
      if (p) boundaryPath.push(p);
    }
    const center = fwdPx(lon0, polarHemi === 'north' ? 90 : -90) ?? {
      x: mapRect.x + mapRect.w / 2,
      y: mapRect.y + mapRect.h / 2,
    };

    if (includeGraticule) {
      // Latitude rings: 30°, 60° (and 75° subtle)
      for (const absLat of [30, 60]) {
        const lat = polarHemi === 'north' ? absLat : -absLat;
        const pts: Point2D[] = [];
        for (let i = 0; i <= 180; i++) {
          const p = fwdPx(-180 + (i / 180) * 360, lat);
          if (p) pts.push(p);
        }
        graticuleLines.push(...splitLineOnJump(pts, maxJump));
      }
      // Radial meridians every 45°
      for (let lon = -180; lon < 180; lon += 45) {
        const pts: Point2D[] = [];
        for (let s = 0; s <= 40; s++) {
          const lat = polarHemi === 'north' ? (s / 40) * 89.5 : -(s / 40) * 89.5;
          const p = fwdPx(lon, lat);
          if (p) pts.push(p);
        }
        graticuleLines.push(...splitLineOnJump(pts, maxJump));
      }
    }

    if (includeAxis) {
      const labelLons = [-135, -90, -45, 0, 45, 90, 135, 180];
      for (const lon of labelLons) {
        const edge = fwdPx(lon, 0);
        if (!edge) continue;
        const dx = edge.x - center.x;
        const dy = edge.y - center.y;
        const len = Math.hypot(dx, dy) || 1;
        const nx = dx / len;
        const ny = dy / len;
        const lx = edge.x + nx * (tickLen + tickGap + 2 * scale);
        const ly = edge.y + ny * (tickLen + tickGap + 2 * scale);
        const align: 'left' | 'center' | 'right' =
          nx > 0.3 ? 'left' : nx < -0.3 ? 'right' : 'center';
        const baseline: 'top' | 'middle' | 'bottom' =
          ny > 0.3 ? 'top' : ny < -0.3 ? 'bottom' : 'middle';
        const text = formatGeoTick(lon, false);
        xLabels.push({
          text,
          x: lx, y: ly,
          tickX0: edge.x, tickY0: edge.y,
          tickX1: edge.x + nx * tickLen, tickY1: edge.y + ny * tickLen,
          align, baseline,
          bbox: makeTextBBox(text, lx, ly, tickFontSize, align, baseline),
        });
      }
    }

    return {
      isProjected: true,
      isPolar: true,
      isCurvedBoundary: true,
      boundaryPath,
      graticuleLines,
      xLabels: filterNonOverlappingLabels(xLabels, Math.round(5 * scale)),
      yLabels: [],
      xAxisTitle: '',
      yAxisTitle: '',
      xAxisTitlePos: null,
      yAxisTitlePos: null,
      showAxisTitles: false,
    };
  }

  // Global cylindrical & pseudo-cylindrical projections
  const latMinG = preset?.latClamp ? preset.latClamp[0] : -89.9;
  const latMaxG = preset?.latClamp ? preset.latClamp[1] : 89.9;
  const seamEps = 0.05;

  if (isCylindricalRect) {
    boundaryPath.push(
      { x: mapRect.x, y: mapRect.y },
      { x: mapRect.x + mapRect.w, y: mapRect.y },
      { x: mapRect.x + mapRect.w, y: mapRect.y + mapRect.h },
      { x: mapRect.x, y: mapRect.y + mapRect.h }
    );
  } else {
    // Sweep closed outline clockwise: top pole -> right edge -> bottom pole -> left edge
    const stepsLat = 72;
    const stepsLon = 48;
    for (let i = 0; i <= stepsLon; i++) {
      const p = fwdPx(lon0 - 180 + seamEps + (i / stepsLon) * (360 - 2 * seamEps), latMaxG);
      if (p) boundaryPath.push(p);
    }
    for (let i = 0; i <= stepsLat; i++) {
      const lat = latMaxG - (i / stepsLat) * (latMaxG - latMinG);
      const p = fwdPx(lon0 + 180 - seamEps, lat);
      if (p) boundaryPath.push(p);
    }
    for (let i = 0; i <= stepsLon; i++) {
      const p = fwdPx(lon0 + 180 - seamEps - (i / stepsLon) * (360 - 2 * seamEps), latMinG);
      if (p) boundaryPath.push(p);
    }
    for (let i = 0; i <= stepsLat; i++) {
      const lat = latMinG + (i / stepsLat) * (latMaxG - latMinG);
      const p = fwdPx(lon0 - 180 + seamEps, lat);
      if (p) boundaryPath.push(p);
    }
  }

  // Interior curved meridians & parallels
  const lonOffsets = [-120, -60, 0, 60, 120];
  const graticuleLats = preset?.latClamp ? [-60, -30, 0, 30, 60] : [-60, -30, 0, 30, 60];
  if (includeGraticule) {
    // Meridians (relative to central meridian for clean visual symmetry!)
    for (const off of lonOffsets) {
      const lon = normalizeLon180(lon0 + off);
      const pts: Point2D[] = [];
      for (let s = 0; s <= 64; s++) {
        const lat = latMinG + (s / 64) * (latMaxG - latMinG);
        const p = fwdPx(lon, lat);
        if (p) pts.push(p);
      }
      graticuleLines.push(...splitLineOnJump(pts, maxJump));
    }
    // Parallels
    for (const lat of graticuleLats) {
      const pts: Point2D[] = [];
      for (let s = 0; s <= 96; s++) {
        const lon = lon0 - 180 + seamEps + (s / 96) * (360 - 2 * seamEps);
        const p = fwdPx(lon, lat);
        if (p) pts.push(p);
      }
      graticuleLines.push(...splitLineOnJump(pts, maxJump));
    }
  }

  // Exterior degree tick labels along bottom pole edge (or crisp inline equator for pointed-pole projections) & left limb
  if (includeAxis) {
    // Detect whether bottom pole edge collapses to a point (e.g. Mollweide, Sinusoidal, Van der Grinten)
    const pEdgeL = fwdPx(lon0 - 180 + seamEps, latMinG);
    const pEdgeR = fwdPx(lon0 + 180 - seamEps, latMinG);
    const bottomEdgeWidth = pEdgeL && pEdgeR ? Math.abs(pEdgeR.x - pEdgeL.x) : 0;
    const pBotSpreadL = fwdPx(normalizeLon180(lon0 - 120), latMinG);
    const pBotSpreadR = fwdPx(normalizeLon180(lon0 + 120), latMinG);
    const spread120 = pBotSpreadL && pBotSpreadR ? Math.abs(pBotSpreadR.x - pBotSpreadL.x) : 0;
    const useEquatorInline = !isCylindricalRect && (bottomEdgeWidth < mapRect.w * 0.25 || spread120 < mapRect.w * 0.28);

    const lonOffsetsLbl = isCylindricalRect
      ? [-180, -120, -60, 0, 60, 120, 180]
      : [-120, -60, 0, 60, 120];
    for (const off of lonOffsetsLbl) {
      const trueLon = normalizeLon180(lon0 + off);
      const sampleLon = off === -180 ? lon0 - 180 + seamEps : off === 180 ? lon0 + 180 - seamEps : trueLon;
      const text = formatGeoTick(trueLon, false);
      if (useEquatorInline) {
        const pEq = fwdPx(sampleLon, 0);
        if (!pEq) continue;
        xLabels.push({
          text,
          x: pEq.x,
          y: pEq.y,
          tickX0: pEq.x, tickY0: pEq.y, tickX1: pEq.x, tickY1: pEq.y,
          align: 'center',
          baseline: 'middle',
          halo: true,
          drawTick: false,
          bbox: makeTextBBox(text, pEq.x, pEq.y, tickFontSize, 'center', 'middle'),
        });
      } else {
        const pBot = fwdPx(sampleLon, latMinG);
        if (!pBot) continue;
        const yAnchor = isCylindricalRect ? mapRect.y + mapRect.h : Math.min(mapRect.y + mapRect.h, pBot.y);
        const ty = yAnchor + tickLen + tickGap;
        xLabels.push({
          text,
          x: pBot.x, y: ty,
          tickX0: pBot.x, tickY0: yAnchor, tickX1: pBot.x, tickY1: yAnchor + tickLen,
          align: 'center', baseline: 'top',
          drawTick: true,
          bbox: makeTextBBox(text, pBot.x, ty, tickFontSize, 'center', 'top'),
        });
      }
    }

    const latLbls = [-60, -30, 0, 30, 60];
    for (const lat of latLbls) {
      const pLeft = fwdPx(lon0 - 180 + seamEps, lat);
      if (!pLeft) continue;
      const xAnchor = isCylindricalRect ? mapRect.x : pLeft.x;
      const text = formatGeoTick(lat, true);
      const tx = xAnchor - tickLen - tickGap;
      yLabels.push({
        text,
        x: tx, y: pLeft.y,
        tickX0: xAnchor - tickLen, tickY0: pLeft.y, tickX1: xAnchor, tickY1: pLeft.y,
        align: 'right', baseline: 'middle',
        drawTick: true,
        bbox: makeTextBBox(text, tx, pLeft.y, tickFontSize, 'right', 'middle'),
      });
    }
  }

  return {
    isProjected: true,
    isPolar: false,
    isCurvedBoundary,
    boundaryPath,
    graticuleLines,
    xLabels: filterNonOverlappingLabels(xLabels, Math.round(6 * scale)),
    yLabels: filterNonOverlappingLabels(yLabels, Math.round(4 * scale)),
    xAxisTitle: '',
    yAxisTitle: '',
    xAxisTitlePos: null,
    yAxisTitlePos: null,
    showAxisTitles: false, // Self-explanatory °E/°W/°N/°S ticks make raw projected figures far cleaner!
  };
}

export interface FigureLayoutSpec {
  width: number;
  height: number;
  plotKind: ExportPlotKind;
  srcAspect: number; // srcW / srcH
  title: string;
  subtitle: string;
  includeTitle: boolean;
  includeSubtitle: boolean;
  includeAxis: boolean;
  includeGraticule: boolean;
  includeColorbar: boolean;
  includeWatermark: boolean;
  cbarLoc: ColorbarLocation;
  cbarNum: number;
  cbarTitle: string;
  minVal: number;
  maxVal: number;
  extendArrows: boolean;
  discreteLevels: number;
  isProjected: boolean;
  isPolar: boolean;
}

export interface FigureLayout {
  width: number;
  height: number;
  scale: number;
  plotKind: ExportPlotKind;
  title: { text: string; fontSize: number; x: number; y: number; align: 'center'; bbox: Rect } | null;
  subtitle: { text: string; fontSize: number; x: number; y: number; align: 'center'; bbox: Rect } | null;
  mapRect: Rect;
  colorbar: {
    x: number;
    y: number;
    w: number;
    h: number;
    orientation: 'horizontal' | 'vertical';
    ticks: ScientificTick[];
    titleText: string;
    titleFontSize: number;
    tickFontSize: number;
    titlePos: Point2D;
    titleAlign: 'center' | 'left' | 'right';
    titleRotateDeg: number;
    extendSize: number;
    extendArrows: boolean;
    discreteLevels: number;
    bbox: Rect;
    tickBoxes: Rect[];
    titleBox: Rect;
  } | null;
  watermark: { text: string; fontSize: number; x: number; y: number; bbox: Rect } | null;
  /** Reserved outer margins for axis ticks & titles (used by Flat cartography) */
  axisMargins: { left: number; bottom: number; right: number; top: number };
}

/**
 * Unified, balanced, non-overlapping layout solver for Flat, Projected, Polar, Sphere,
 * Volume, and Point-Cloud exports across any aspect ratio (640px to 4800px).
 */
export function computeFigureLayout(spec: FigureLayoutSpec): FigureLayout {
  const width = Math.max(480, Math.round(spec.width));
  const height = Math.max(360, Math.round(spec.height));
  const refDim = Math.min(width * 0.72, height);
  const scale = Math.max(0.72, Math.min(3.8, refDim / 760));

  const outerPad = Math.round(24 * scale);
  const titleText = spec.includeTitle ? spec.title.trim() : '';
  const subtitleText = spec.includeSubtitle ? spec.subtitle.trim() : '';

  // Auto-fit title/subtitle font size so ultra-long strings NEVER clip outside canvas edges
  const maxHeaderW = width - outerPad * 2;
  let titleFontSize = Math.round(22 * scale);
  if (titleText) {
    const estW = estimateTextWidth(titleText, titleFontSize);
    if (estW > maxHeaderW) {
      titleFontSize = Math.max(Math.round(12 * scale), Math.floor(titleFontSize * (maxHeaderW / estW)));
    }
  }
  let subFontSize = Math.round(13 * scale);
  if (subtitleText) {
    const estW = estimateTextWidth(subtitleText, subFontSize);
    if (estW > maxHeaderW) {
      subFontSize = Math.max(Math.round(9.5 * scale), Math.floor(subFontSize * (maxHeaderW / estW)));
    }
  }

  let curTop = outerPad;
  let title: FigureLayout['title'] = null;
  if (titleText) {
    const ty = curTop;
    title = {
      text: titleText,
      fontSize: titleFontSize,
      x: width / 2,
      y: ty,
      align: 'center',
      bbox: makeTextBBox(titleText, width / 2, ty, titleFontSize, 'center', 'top'),
    };
    curTop += Math.round(titleFontSize * 1.25);
  }
  let subtitle: FigureLayout['subtitle'] = null;
  if (subtitleText) {
    const sy = curTop + (title ? Math.round(4 * scale) : 0);
    subtitle = {
      text: subtitleText,
      fontSize: subFontSize,
      x: width / 2,
      y: sy,
      align: 'center',
      bbox: makeTextBBox(subtitleText, width / 2, sy, subFontSize, 'center', 'top'),
    };
    curTop = sy + Math.round(subFontSize * 1.28);
  }

  const headerBottom = title || subtitle ? curTop + Math.round(14 * scale) : outerPad;

  // Colorbar reserved bands (clean, generous whitespace!)
  const cbTitleFont = Math.round(13 * scale);
  const cbTickFont = Math.round(11.5 * scale);
  const cbThick = Math.round(15 * scale);
  const extSz = spec.extendArrows ? Math.round(10 * scale) : 0;
  const rawTicks = computeNiceLinearTicks(spec.minVal, spec.maxVal, spec.cbarNum || 5);
  const { ticks: factoredTicks, exponentSuffix } = factorCommonExponent(rawTicks);
  const fullCbTitle = exponentSuffix
    ? `${spec.cbarTitle} (${exponentSuffix})`.trim()
    : spec.cbarTitle.trim();

  let cbTopReserve = 0;
  let cbBotReserve = 0;
  let cbLeftReserve = 0;
  let cbRightReserve = 0;
  const verticalCb = spec.cbarLoc === 'left' || spec.cbarLoc === 'right';
  const maxTickTextW = factoredTicks.reduce(
    (m, tk) => Math.max(m, estimateTextWidth(tk.label, cbTickFont)),
    Math.round(28 * scale)
  );
  if (spec.includeColorbar) {
    if (spec.cbarLoc === 'bottom') {
      cbBotReserve = Math.round(18 * scale) + (fullCbTitle ? Math.round(cbTitleFont * 1.3 + 6 * scale) : 0) + cbThick + Math.round(6 * scale + cbTickFont * 1.35 + 8 * scale);
    } else if (spec.cbarLoc === 'top') {
      cbTopReserve = Math.round(10 * scale) + (fullCbTitle ? Math.round(cbTitleFont * 1.3 + 6 * scale) : 0) + cbThick + Math.round(6 * scale + cbTickFont * 1.35 + 12 * scale);
    } else if (spec.cbarLoc === 'right') {
      cbRightReserve = Math.round(20 * scale) + cbThick + Math.round(10 * scale) + maxTickTextW + (fullCbTitle ? Math.round(cbTitleFont * 1.45 + 12 * scale) : 0);
    } else {
      cbLeftReserve = Math.round(20 * scale) + cbThick + Math.round(10 * scale) + maxTickTextW + (fullCbTitle ? Math.round(cbTitleFont * 1.45 + 12 * scale) : 0);
    }
  }

  // Axis tick margins (only for Flat maps)
  const isFlat = spec.plotKind === 'flat';
  const showAxisTitles = isFlat && spec.includeAxis && !spec.isProjected;
  const axisMargins = {
    left: isFlat && spec.includeAxis
      ? (spec.isPolar ? Math.round(38 * scale) : showAxisTitles ? Math.round(76 * scale) : Math.round(48 * scale))
      : Math.round(10 * scale),
    right: isFlat && spec.includeAxis
      ? (spec.isPolar ? Math.round(38 * scale) : Math.round(26 * scale))
      : Math.round(10 * scale),
    top: isFlat && spec.includeAxis && spec.isPolar ? Math.round(26 * scale) : Math.round(4 * scale),
    bottom: isFlat && spec.includeAxis
      ? (spec.isPolar ? Math.round(28 * scale) : showAxisTitles ? Math.round(48 * scale) : Math.round(28 * scale))
      : Math.round(6 * scale),
  };

  const wmReserve = spec.includeWatermark ? Math.round(18 * scale) : 0;
  const padL = outerPad + axisMargins.left + cbLeftReserve;
  const padR = outerPad + axisMargins.right + cbRightReserve;
  const padT = headerBottom + axisMargins.top + cbTopReserve;
  const padB = outerPad + wmReserve + axisMargins.bottom + cbBotReserve;

  const availW = Math.max(120, width - padL - padR);
  const availH = Math.max(100, height - padT - padB);
  const safeAspect = Number.isFinite(spec.srcAspect) && spec.srcAspect > 0.05 ? spec.srcAspect : 1.8;

  let mapW = availW;
  let mapH = mapW / safeAspect;
  if (mapH > availH) {
    mapH = availH;
    mapW = mapH * safeAspect;
  }
  const mapX = Math.round(padL + (availW - mapW) / 2);
  const mapY = Math.round(padT + (availH - mapH) / 2);
  const mapRect: Rect = { x: mapX, y: mapY, w: Math.round(mapW), h: Math.round(mapH) };

  // Build exact non-overlapping Colorbar geometry anchored cleanly to mapRect
  let colorbar: FigureLayout['colorbar'] = null;
  if (spec.includeColorbar) {
    let cbX = 0, cbY = 0, cbW = 0, cbH = 0;
    let titlePos: Point2D = { x: 0, y: 0 };
    let titleAlign: 'center' | 'left' | 'right' = 'center';
    let titleRotateDeg = 0;
    let titleBox: Rect = { x: 0, y: 0, w: 0, h: 0 };
    const tickBoxes: Rect[] = [];

    if (!verticalCb) {
      const maxBarW = Math.max(120, width - outerPad * 2 - extSz * 2 - 20 * scale);
      cbW = Math.round(Math.min(Math.max(mapRect.w * 0.72, Math.min(280 * scale, maxBarW)), 560 * scale, maxBarW));
      cbH = cbThick;
      cbX = Math.round(mapRect.x + (mapRect.w - cbW) / 2);
      // Clamp inside outer pads even on narrow asymmetric layouts
      cbX = Math.max(outerPad + extSz, Math.min(width - outerPad - extSz - cbW, cbX));
      if (spec.cbarLoc === 'bottom') {
        const belowAxisY = mapRect.y + mapRect.h + axisMargins.bottom + Math.round(14 * scale);
        cbY = belowAxisY + (fullCbTitle ? Math.round(cbTitleFont * 1.3 + 5 * scale) : 0);
      } else {
        const aboveMapY = mapRect.y - axisMargins.top - Math.round(16 * scale) - Math.round(cbTickFont * 1.3 + 6 * scale) - cbH;
        cbY = Math.max(headerBottom + (fullCbTitle ? Math.round(cbTitleFont * 1.3 + 5 * scale) : 0), aboveMapY);
      }
      titlePos = { x: cbX + cbW / 2, y: cbY - Math.round(6 * scale) };
      titleAlign = 'center';
      titleBox = fullCbTitle
        ? makeTextBBox(fullCbTitle, titlePos.x, titlePos.y, cbTitleFont, 'center', 'bottom')
        : { x: cbX, y: cbY, w: 0, h: 0 };
    } else {
      cbW = cbThick;
      cbH = Math.round(Math.min(Math.max(mapRect.h * 0.76, 120 * scale), 420 * scale, availH));
      cbY = Math.round(mapRect.y + (mapRect.h - cbH) / 2);
      if (spec.cbarLoc === 'right') {
        cbX = mapRect.x + mapRect.w + axisMargins.right + Math.round(12 * scale);
        titlePos = {
          x: cbX + cbW + Math.round(12 * scale) + maxTickTextW + Math.round(cbTitleFont * 0.9),
          y: cbY + cbH / 2,
        };
        titleRotateDeg = 90;
      } else {
        cbX = mapRect.x - axisMargins.left - Math.round(12 * scale) - cbW;
        titlePos = {
          x: cbX - Math.round(12 * scale) - maxTickTextW - Math.round(cbTitleFont * 0.9),
          y: cbY + cbH / 2,
        };
        titleRotateDeg = -90;
      }
      const tw = estimateTextWidth(fullCbTitle, cbTitleFont);
      titleBox = fullCbTitle
        ? { x: titlePos.x - cbTitleFont * 0.65, y: titlePos.y - tw / 2, w: cbTitleFont * 1.3, h: tw }
        : { x: cbX, y: cbY, w: 0, h: 0 };
    }

    // Collision-filter colorbar ticks cleanly
    const keptTicks: ScientificTick[] = [];
    for (const tk of factoredTicks) {
      let bx: Rect;
      if (!verticalCb) {
        const tx = cbX + tk.frac * cbW;
        const ty = cbY + cbH + Math.round(6 * scale);
        bx = makeTextBBox(tk.label, tx, ty, cbTickFont, 'center', 'top');
      } else {
        const ty = cbY + (1 - tk.frac) * cbH;
        if (spec.cbarLoc === 'right') {
          bx = makeTextBBox(tk.label, cbX + cbW + Math.round(7 * scale), ty, cbTickFont, 'left', 'middle');
        } else {
          bx = makeTextBBox(tk.label, cbX - Math.round(7 * scale), ty, cbTickFont, 'right', 'middle');
        }
      }
      const pad = Math.round(4 * scale);
      if (tickBoxes.some((prev) => rectsOverlap(prev, bx, pad))) continue;
      keptTicks.push(tk);
      tickBoxes.push(bx);
    }

    const cbBBox: Rect = {
      x: verticalCb ? cbX : cbX - extSz,
      y: verticalCb ? cbY - extSz : cbY,
      w: verticalCb ? cbW : cbW + extSz * 2,
      h: verticalCb ? cbH + extSz * 2 : cbH,
    };

    colorbar = {
      x: cbX,
      y: cbY,
      w: cbW,
      h: cbH,
      orientation: verticalCb ? 'vertical' : 'horizontal',
      ticks: keptTicks,
      titleText: fullCbTitle,
      titleFontSize: cbTitleFont,
      tickFontSize: cbTickFont,
      titlePos,
      titleAlign,
      titleRotateDeg,
      extendSize: extSz,
      extendArrows: spec.extendArrows,
      discreteLevels: spec.discreteLevels,
      bbox: cbBBox,
      tickBoxes,
      titleBox,
    };
  }

  let watermark: FigureLayout['watermark'] = null;
  if (spec.includeWatermark) {
    const wf = Math.max(9, Math.round(10.5 * scale));
    const wx = outerPad;
    const wy = height - Math.round(8 * scale);
    watermark = {
      text: 'Browzarr',
      fontSize: wf,
      x: wx,
      y: wy,
      bbox: makeTextBBox('Browzarr', wx, wy, wf, 'left', 'bottom'),
    };
  }

  return {
    width,
    height,
    scale,
    plotKind: spec.plotKind,
    title,
    subtitle,
    mapRect,
    colorbar,
    watermark,
    axisMargins,
  };
}

export interface LayoutValidation {
  ok: boolean;
  overlaps: string[];
  outOfBounds: string[];
  tickCollisions: number;
}

/** Mathematical invariant verifier used by our automated 150+ figure test suite. */
export function validateFigureLayout(
  layout: FigureLayout,
  carto?: ProjectedCartography
): LayoutValidation {
  const overlaps: string[] = [];
  const outOfBounds: string[] = [];
  let tickCollisions = 0;

  const boxes: [string, Rect][] = [['mapRect', layout.mapRect]];
  if (layout.title) boxes.push(['title', layout.title.bbox]);
  if (layout.subtitle) boxes.push(['subtitle', layout.subtitle.bbox]);
  if (layout.colorbar) {
    boxes.push(['colorbarBar', layout.colorbar.bbox]);
    if (layout.colorbar.titleText) boxes.push(['colorbarTitle', layout.colorbar.titleBox]);
    layout.colorbar.tickBoxes.forEach((b, i) => boxes.push([`colorbarTick${i}`, b]));
    // Check colorbar tick pairwise overlaps
    for (let i = 0; i < layout.colorbar.tickBoxes.length; i++) {
      for (let j = i + 1; j < layout.colorbar.tickBoxes.length; j++) {
        if (rectsOverlap(layout.colorbar.tickBoxes[i], layout.colorbar.tickBoxes[j], 0)) {
          tickCollisions++;
          overlaps.push(`colorbarTick${i}<->colorbarTick${j}`);
        }
      }
    }
  }
  if (layout.watermark) boxes.push(['watermark', layout.watermark.bbox]);

  // Bounds check (allow tiny 1.5px subpixel tolerance)
  for (const [name, b] of boxes) {
    if (b.x < -1.5 || b.y < -1.5 || b.x + b.w > layout.width + 1.5 || b.y + b.h > layout.height + 1.5) {
      outOfBounds.push(`${name}(${Math.round(b.x)},${Math.round(b.y)},${Math.round(b.w)}x${Math.round(b.h)})`);
    }
  }

  // Major cross-band overlap checks
  const checkPair = (aName: string, a: Rect | undefined, bName: string, b: Rect | undefined) => {
    if (!a || !b) return;
    if (rectsOverlap(a, b, 0)) overlaps.push(`${aName}<->${bName}`);
  };
  checkPair('title', layout.title?.bbox, 'subtitle', layout.subtitle?.bbox);
  checkPair('title', layout.title?.bbox, 'mapRect', layout.mapRect);
  checkPair('subtitle', layout.subtitle?.bbox, 'mapRect', layout.mapRect);
  checkPair('mapRect', layout.mapRect, 'colorbarBar', layout.colorbar?.bbox);
  checkPair('mapRect', layout.mapRect, 'colorbarTitle', layout.colorbar?.titleBox);
  checkPair('subtitle', layout.subtitle?.bbox, 'colorbarTitle', layout.colorbar?.titleBox);
  checkPair('colorbarBar', layout.colorbar?.bbox, 'colorbarTitle', layout.colorbar?.titleBox);
  layout.colorbar?.tickBoxes.forEach((tb, i) => {
    checkPair('colorbarBar', layout.colorbar?.bbox, `colorbarTick${i}`, tb);
    checkPair('mapRect', layout.mapRect, `colorbarTick${i}`, tb);
  });

  if (carto) {
    for (let i = 0; i < carto.xLabels.length; i++) {
      const xl = carto.xLabels[i];
      if (xl.bbox.x < -1.5 || xl.bbox.y < -1.5 || xl.bbox.x + xl.bbox.w > layout.width + 1.5 || xl.bbox.y + xl.bbox.h > layout.height + 1.5) {
        outOfBounds.push(`xTick${i}(${xl.text})`);
      }
      if (layout.title && rectsOverlap(xl.bbox, layout.title.bbox, 0)) overlaps.push(`xTick${i}<->title`);
      if (layout.subtitle && rectsOverlap(xl.bbox, layout.subtitle.bbox, 0)) overlaps.push(`xTick${i}<->subtitle`);
      for (let j = i + 1; j < carto.xLabels.length; j++) {
        if (rectsOverlap(xl.bbox, carto.xLabels[j].bbox, 0)) {
          tickCollisions++;
          overlaps.push(`xTick${i}<->xTick${j}`);
        }
      }
      if (layout.colorbar) {
        if (rectsOverlap(xl.bbox, layout.colorbar.titleBox, 0)) {
          overlaps.push(`xTick${i}<->colorbarTitle`);
        }
        if (rectsOverlap(xl.bbox, layout.colorbar.bbox, 0)) {
          overlaps.push(`xTick${i}<->colorbarBar`);
        }
      }
    }
    for (let i = 0; i < carto.yLabels.length; i++) {
      const yl = carto.yLabels[i];
      if (yl.bbox.x < -1.5 || yl.bbox.y < -1.5 || yl.bbox.x + yl.bbox.w > layout.width + 1.5 || yl.bbox.y + yl.bbox.h > layout.height + 1.5) {
        outOfBounds.push(`yTick${i}(${yl.text})`);
      }
      for (let j = i + 1; j < carto.yLabels.length; j++) {
        if (rectsOverlap(yl.bbox, carto.yLabels[j].bbox, 0)) {
          tickCollisions++;
          overlaps.push(`yTick${i}<->yTick${j}`);
        }
      }
    }
  }

  return {
    ok: overlaps.length === 0 && outOfBounds.length === 0 && tickCollisions === 0,
    overlaps,
    outOfBounds,
    tickCollisions,
  };
}

/** Extract clean RGB stops from a Three.js colormap DataTexture buffer. */
export function extractColormapStops(srcData: Uint8Array | undefined, count = 33): string[] {
  if (!srcData || srcData.length < 16) return ['#2b83ba', '#abdda4', '#ffffbf', '#fdae61', '#d7191c'];
  const totalValid = Math.min(255, Math.floor(srcData.length / 4) - 1);
  const out: string[] = [];
  for (let k = 0; k < count; k++) {
    const f = count > 1 ? k / (count - 1) : 0;
    const ci = Math.min(totalValid - 1, Math.round(f * (totalValid - 1)));
    out.push(`rgb(${srcData[ci * 4]}, ${srcData[ci * 4 + 1]}, ${srcData[ci * 4 + 2]})`);
  }
  return out;
}

/** Draw complete crisp archival figure onto any Canvas2D context (shared PNG path). */
export function drawFigureOnCanvas(
  ctx: CanvasRenderingContext2D,
  layout: FigureLayout,
  palette: ExportPalette,
  imageSource: CanvasImageSource | null,
  srcRect: Rect | null,
  carto: ProjectedCartography | null,
  colormapStops: string[]
): void {
  const { width, height, scale, mapRect } = layout;
  ctx.save();
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';

  // Background
  if (palette.backdrop === 'transparent') {
    ctx.clearRect(0, 0, width, height);
  } else {
    ctx.fillStyle = palette.bgColor;
    ctx.fillRect(0, 0, width, height);
  }

  // Draw map / globe / cube content inside exact mapRect
  if (imageSource) {
    if (srcRect) {
      ctx.drawImage(
        imageSource,
        srcRect.x, srcRect.y, srcRect.w, srcRect.h,
        mapRect.x, mapRect.y, mapRect.w, mapRect.h
      );
    } else {
      ctx.drawImage(imageSource, mapRect.x, mapRect.y, mapRect.w, mapRect.h);
    }
  }

  // Cartographic graticule, exact projection boundary, and degree ticks (Flat maps)
  if (carto) {
    const traceBoundary = () => {
      if (carto.boundaryPath.length < 3) return;
      ctx.beginPath();
      ctx.moveTo(carto.boundaryPath[0].x, carto.boundaryPath[0].y);
      for (let i = 1; i < carto.boundaryPath.length; i++) {
        ctx.lineTo(carto.boundaryPath[i].x, carto.boundaryPath[i].y);
      }
      ctx.closePath();
    };

    // Subtle dashed interior graticule clipped cleanly to the projection silhouette
    if (carto.graticuleLines.length > 0) {
      ctx.save();
      traceBoundary();
      ctx.clip();
      ctx.strokeStyle = palette.gridColor;
      ctx.globalAlpha = palette.gridAlpha;
      ctx.lineWidth = Math.max(0.7, scale * 0.65);
      ctx.setLineDash([3.5 * scale, 3.5 * scale]);
      for (const seg of carto.graticuleLines) {
        if (seg.length < 2) continue;
        ctx.beginPath();
        ctx.moveTo(seg[0].x, seg[0].y);
        for (let i = 1; i < seg.length; i++) ctx.lineTo(seg[i].x, seg[i].y);
        ctx.stroke();
      }
      ctx.restore();
    }

    // Crisp outer boundary stroke (oval/circular for projected globes, sharp rect for Plate Carrée)
    ctx.save();
    ctx.strokeStyle = palette.frameColor;
    ctx.lineWidth = Math.max(1.0, scale * 1.15);
    ctx.lineJoin = 'round';
    traceBoundary();
    ctx.stroke();
    ctx.restore();

    // Ticks & degree labels (with optional crisp halo for inline equator labels)
    const tickFont = Math.round(11.5 * scale);
    ctx.save();
    ctx.font = `500 ${tickFont}px ${EXPORT_FONT_FAMILY}`;
    ctx.fillStyle = palette.tickColor;
    ctx.strokeStyle = palette.frameColor;
    ctx.lineWidth = Math.max(0.85, scale * 0.9);
    for (const tk of [...carto.xLabels, ...carto.yLabels]) {
      if (tk.drawTick !== false) {
        ctx.beginPath();
        ctx.moveTo(tk.tickX0, tk.tickY0);
        ctx.lineTo(tk.tickX1, tk.tickY1);
        ctx.stroke();
      }
      ctx.textAlign = tk.align;
      ctx.textBaseline = tk.baseline;
      if (tk.halo) {
        ctx.save();
        ctx.font = `600 ${Math.round(10.5 * scale)}px ${EXPORT_FONT_FAMILY}`;
        ctx.strokeStyle = palette.backdrop === 'dark' ? 'rgba(15,23,42,0.85)' : 'rgba(255,255,255,0.88)';
        ctx.lineWidth = Math.max(2.6, scale * 3.0);
        ctx.lineJoin = 'round';
        ctx.strokeText(tk.text, tk.x, tk.y);
        ctx.fillStyle = palette.backdrop === 'dark' ? '#e2e8f0' : '#1e293b';
        ctx.fillText(tk.text, tk.x, tk.y);
        ctx.restore();
      } else {
        ctx.fillText(tk.text, tk.x, tk.y);
      }
    }

    // Axis titles (only on unprojected Plate Carrée / regional slices)
    if (carto.showAxisTitles) {
      const axisFont = Math.round(12.5 * scale);
      ctx.font = `600 ${axisFont}px ${EXPORT_FONT_FAMILY}`;
      ctx.fillStyle = palette.axisColor;
      if (carto.xAxisTitle && carto.xAxisTitlePos) {
        ctx.textAlign = 'center';
        ctx.textBaseline = 'top';
        ctx.fillText(carto.xAxisTitle, carto.xAxisTitlePos.x, carto.xAxisTitlePos.y);
      }
      if (carto.yAxisTitle && carto.yAxisTitlePos) {
        ctx.save();
        ctx.translate(carto.yAxisTitlePos.x, carto.yAxisTitlePos.y);
        ctx.rotate(-Math.PI / 2);
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(carto.yAxisTitle, 0, 0);
        ctx.restore();
      }
    }
    ctx.restore();
  }

  // Title & Subtitle
  if (layout.title) {
    ctx.fillStyle = palette.inkColor;
    ctx.font = `700 ${layout.title.fontSize}px ${EXPORT_FONT_FAMILY}`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'top';
    ctx.fillText(layout.title.text, layout.title.x, layout.title.y);
  }
  if (layout.subtitle) {
    ctx.fillStyle = palette.subColor;
    ctx.font = `500 ${layout.subtitle.fontSize}px ${EXPORT_FONT_FAMILY}`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'top';
    ctx.fillText(layout.subtitle.text, layout.subtitle.x, layout.subtitle.y);
  }

  // Vector Colorbar (continuous or crisp discrete bands + seamless extend arrows)
  if (layout.colorbar) {
    const cb = layout.colorbar;
    const isVert = cb.orientation === 'vertical';
    const firstCol = colormapStops[0] ?? '#2b83ba';
    const lastCol = colormapStops[colormapStops.length - 1] ?? '#d7191c';

    // Colorbar fill
    if (cb.discreteLevels >= 2) {
      const n = cb.discreteLevels;
      for (let b = 0; b < n; b++) {
        const ci = Math.min(colormapStops.length - 1, Math.round((b / Math.max(1, n - 1)) * (colormapStops.length - 1)));
        ctx.fillStyle = colormapStops[ci];
        if (!isVert) {
          const bw = cb.w / n;
          ctx.fillRect(cb.x + b * bw, cb.y, bw + 0.5, cb.h);
          if (b > 0) {
            ctx.fillStyle = 'rgba(15, 23, 42, 0.28)';
            ctx.fillRect(cb.x + b * bw, cb.y, Math.max(0.8, scale * 0.75), cb.h);
          }
        } else {
          const bh = cb.h / n;
          const by = cb.y + cb.h - (b + 1) * bh;
          ctx.fillRect(cb.x, by, cb.w, bh + 0.5);
          if (b > 0) {
            ctx.fillStyle = 'rgba(15, 23, 42, 0.28)';
            ctx.fillRect(cb.x, by + bh, cb.w, Math.max(0.8, scale * 0.75));
          }
        }
      }
    } else {
      const grad = isVert
        ? ctx.createLinearGradient(0, cb.y + cb.h, 0, cb.y)
        : ctx.createLinearGradient(cb.x, 0, cb.x + cb.w, 0);
      colormapStops.forEach((col, i) => {
        grad.addColorStop(colormapStops.length > 1 ? i / (colormapStops.length - 1) : 0, col);
      });
      ctx.fillStyle = grad;
      ctx.fillRect(cb.x, cb.y, cb.w, cb.h);
    }

    // Crisp extend arrows
    ctx.strokeStyle = palette.cbarBorder;
    ctx.lineWidth = Math.max(0.85, scale * 0.85);
    ctx.lineJoin = 'round';
    if (cb.extendArrows && cb.extendSize > 0) {
      const t = cb.extendSize;
      if (!isVert) {
        ctx.fillStyle = firstCol;
        ctx.beginPath();
        ctx.moveTo(cb.x, cb.y); ctx.lineTo(cb.x - t, cb.y + cb.h / 2); ctx.lineTo(cb.x, cb.y + cb.h); ctx.closePath();
        ctx.fill(); ctx.stroke();
        ctx.fillStyle = lastCol;
        ctx.beginPath();
        ctx.moveTo(cb.x + cb.w, cb.y); ctx.lineTo(cb.x + cb.w + t, cb.y + cb.h / 2); ctx.lineTo(cb.x + cb.w, cb.y + cb.h); ctx.closePath();
        ctx.fill(); ctx.stroke();
      } else {
        ctx.fillStyle = firstCol;
        ctx.beginPath();
        ctx.moveTo(cb.x, cb.y + cb.h); ctx.lineTo(cb.x + cb.w / 2, cb.y + cb.h + t); ctx.lineTo(cb.x + cb.w, cb.y + cb.h); ctx.closePath();
        ctx.fill(); ctx.stroke();
        ctx.fillStyle = lastCol;
        ctx.beginPath();
        ctx.moveTo(cb.x, cb.y); ctx.lineTo(cb.x + cb.w / 2, cb.y - t); ctx.lineTo(cb.x + cb.w, cb.y); ctx.closePath();
        ctx.fill(); ctx.stroke();
      }
    }
    ctx.strokeRect(cb.x, cb.y, cb.w, cb.h);

    // Colorbar ticks
    ctx.fillStyle = palette.tickColor;
    ctx.font = `500 ${cb.tickFontSize}px ${EXPORT_FONT_FAMILY}`;
    const tLen = Math.round(4 * scale);
    for (const tk of cb.ticks) {
      if (!isVert) {
        const tx = cb.x + tk.frac * cb.w;
        ctx.beginPath();
        ctx.moveTo(tx, cb.y + cb.h);
        ctx.lineTo(tx, cb.y + cb.h + tLen);
        ctx.stroke();
        ctx.textAlign = 'center';
        ctx.textBaseline = 'top';
        ctx.fillText(tk.label, tx, cb.y + cb.h + Math.round(6 * scale));
      } else {
        const ty = cb.y + (1 - tk.frac) * cb.h;
        if (cb.titleRotateDeg > 0) {
          ctx.beginPath();
          ctx.moveTo(cb.x + cb.w, ty);
          ctx.lineTo(cb.x + cb.w + tLen, ty);
          ctx.stroke();
          ctx.textAlign = 'left';
          ctx.textBaseline = 'middle';
          ctx.fillText(tk.label, cb.x + cb.w + Math.round(7 * scale), ty);
        } else {
          ctx.beginPath();
          ctx.moveTo(cb.x - tLen, ty);
          ctx.lineTo(cb.x, ty);
          ctx.stroke();
          ctx.textAlign = 'right';
          ctx.textBaseline = 'middle';
          ctx.fillText(tk.label, cb.x - Math.round(7 * scale), ty);
        }
      }
    }

    // Colorbar title
    if (cb.titleText) {
      ctx.save();
      ctx.fillStyle = palette.axisColor;
      ctx.font = `600 ${cb.titleFontSize}px ${EXPORT_FONT_FAMILY}`;
      if (cb.titleRotateDeg !== 0) {
        ctx.translate(cb.titlePos.x, cb.titlePos.y);
        ctx.rotate((cb.titleRotateDeg * Math.PI) / 180);
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(cb.titleText, 0, 0);
      } else {
        ctx.textAlign = 'center';
        ctx.textBaseline = 'bottom';
        ctx.fillText(cb.titleText, cb.titlePos.x, cb.titlePos.y);
      }
      ctx.restore();
    }
  }

  // Optional subtle watermark
  if (layout.watermark) {
    ctx.fillStyle = palette.watermarkColor;
    ctx.font = `500 ${layout.watermark.fontSize}px ${EXPORT_FONT_FAMILY}`;
    ctx.textAlign = 'left';
    ctx.textBaseline = 'bottom';
    ctx.fillText(layout.watermark.text, layout.watermark.x, layout.watermark.y);
  }
  ctx.restore();
}

function xmlEsc(s: string): string {
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

/** Generate pixel-identical, valid Vector SVG sharing exact FigureLayout & ProjectedCartography. */
export function buildFigureSvg(
  layout: FigureLayout,
  palette: ExportPalette,
  imageHref: string,
  carto: ProjectedCartography | null,
  colormapStops: string[]
): string {
  const { width, height, scale, mapRect } = layout;
  const defs: string[] = [];
  const body: string[] = [];

  if (palette.backdrop !== 'transparent') {
    body.push(`<rect width="${width}" height="${height}" fill="${palette.bgColor}"/>`);
  }

  body.push(
    `<image href="${imageHref}" x="${mapRect.x}" y="${mapRect.y}" width="${mapRect.w}" height="${mapRect.h}" preserveAspectRatio="xMidYMid meet"/>`
  );

  if (carto && carto.boundaryPath.length >= 3) {
    const dPath = carto.boundaryPath
      .map((p, i) => `${i === 0 ? 'M' : 'L'}${p.x.toFixed(1)},${p.y.toFixed(1)}`)
      .join('') + 'Z';
    defs.push(`<clipPath id="mapClip"><path d="${dPath}"/></clipPath>`);
    // Replace unclipped image with clipped image for razor-clean projection edges
    body[body.length - 1] = `<image clip-path="url(#mapClip)" href="${imageHref}" x="${mapRect.x}" y="${mapRect.y}" width="${mapRect.w}" height="${mapRect.h}" preserveAspectRatio="xMidYMid meet"/>`;

    if (carto.graticuleLines.length > 0) {
      const lines = carto.graticuleLines
        .filter((seg) => seg.length >= 2)
        .map((seg) => {
          const d = seg.map((p, i) => `${i === 0 ? 'M' : 'L'}${p.x.toFixed(1)},${p.y.toFixed(1)}`).join('');
          return `<path d="${d}" fill="none" stroke="${palette.gridColor}" stroke-opacity="${palette.gridAlpha}" stroke-width="${(scale * 0.65).toFixed(2)}" stroke-dasharray="${(3.5 * scale).toFixed(1)} ${(3.5 * scale).toFixed(1)}"/>`;
        })
        .join('\n    ');
      body.push(`<g clip-path="url(#mapClip)">\n    ${lines}\n  </g>`);
    }

    body.push(
      `<path d="${dPath}" fill="none" stroke="${palette.frameColor}" stroke-width="${(scale * 1.15).toFixed(2)}" stroke-linejoin="round"/>`
    );

    const tickFont = Math.round(11.5 * scale);
    const tickEls: string[] = [];
    for (const tk of [...carto.xLabels, ...carto.yLabels]) {
      const anchor = tk.align === 'center' ? 'middle' : tk.align === 'right' ? 'end' : 'start';
      const yAdj = tk.baseline === 'top' ? tk.y + tickFont * 0.56 : tk.baseline === 'bottom' ? tk.y - tickFont * 0.25 : tk.y;
      const domBase = tk.baseline === 'bottom' ? 'alphabetic' : 'central';
      if (tk.drawTick !== false) {
        tickEls.push(
          `<line x1="${tk.tickX0.toFixed(1)}" y1="${tk.tickY0.toFixed(1)}" x2="${tk.tickX1.toFixed(1)}" y2="${tk.tickY1.toFixed(1)}" stroke="${palette.frameColor}" stroke-width="${(scale * 0.9).toFixed(2)}"/>`
        );
      }
      if (tk.halo) {
        const haloCol = palette.backdrop === 'dark' ? '#0f172a' : '#ffffff';
        const fgCol = palette.backdrop === 'dark' ? '#e2e8f0' : '#1e293b';
        tickEls.push(
          `<text x="${tk.x.toFixed(1)}" y="${yAdj.toFixed(1)}" text-anchor="${anchor}" dominant-baseline="${domBase}" font-size="${Math.round(10.5 * scale)}" font-weight="600" fill="${fgCol}" stroke="${haloCol}" stroke-opacity="0.88" stroke-width="${Math.max(2.6, scale * 3.0).toFixed(1)}" paint-order="stroke fill" stroke-linejoin="round">${xmlEsc(tk.text)}</text>`
        );
      } else {
        tickEls.push(
          `<text x="${tk.x.toFixed(1)}" y="${yAdj.toFixed(1)}" text-anchor="${anchor}" dominant-baseline="${domBase}" font-size="${tickFont}" font-weight="500" fill="${palette.tickColor}">${xmlEsc(tk.text)}</text>`
        );
      }
    }
    if (carto.showAxisTitles) {
      const axisFont = Math.round(12.5 * scale);
      if (carto.xAxisTitle && carto.xAxisTitlePos) {
        tickEls.push(
          `<text x="${carto.xAxisTitlePos.x.toFixed(1)}" y="${(carto.xAxisTitlePos.y + axisFont * 0.56).toFixed(1)}" text-anchor="middle" dominant-baseline="central" font-size="${axisFont}" font-weight="600" fill="${palette.axisColor}">${xmlEsc(carto.xAxisTitle)}</text>`
        );
      }
      if (carto.yAxisTitle && carto.yAxisTitlePos) {
        tickEls.push(
          `<text x="${carto.yAxisTitlePos.x.toFixed(1)}" y="${carto.yAxisTitlePos.y.toFixed(1)}" text-anchor="middle" dominant-baseline="central" font-size="${axisFont}" font-weight="600" fill="${palette.axisColor}" transform="rotate(-90 ${carto.yAxisTitlePos.x.toFixed(1)} ${carto.yAxisTitlePos.y.toFixed(1)})">${xmlEsc(carto.yAxisTitle)}</text>`
        );
      }
    }
    body.push(`<g>\n    ${tickEls.join('\n    ')}\n  </g>`);
  }

  if (layout.title) {
    body.push(
      `<text x="${layout.title.x.toFixed(1)}" y="${(layout.title.y + layout.title.fontSize * 0.56).toFixed(1)}" text-anchor="middle" dominant-baseline="central" font-size="${layout.title.fontSize}" font-weight="700" fill="${palette.inkColor}">${xmlEsc(layout.title.text)}</text>`
    );
  }
  if (layout.subtitle) {
    body.push(
      `<text x="${layout.subtitle.x.toFixed(1)}" y="${(layout.subtitle.y + layout.subtitle.fontSize * 0.56).toFixed(1)}" text-anchor="middle" dominant-baseline="central" font-size="${layout.subtitle.fontSize}" font-weight="500" fill="${palette.subColor}">${xmlEsc(layout.subtitle.text)}</text>`
    );
  }

  if (layout.colorbar) {
    const cb = layout.colorbar;
    const isVert = cb.orientation === 'vertical';
    const firstCol = colormapStops[0] ?? '#2b83ba';
    const lastCol = colormapStops[colormapStops.length - 1] ?? '#d7191c';
    const cbEls: string[] = [];

    if (cb.discreteLevels >= 2) {
      const n = cb.discreteLevels;
      for (let b = 0; b < n; b++) {
        const ci = Math.min(colormapStops.length - 1, Math.round((b / Math.max(1, n - 1)) * (colormapStops.length - 1)));
        if (!isVert) {
          const bw = cb.w / n;
          cbEls.push(`<rect x="${(cb.x + b * bw).toFixed(2)}" y="${cb.y}" width="${(bw + 0.3).toFixed(2)}" height="${cb.h}" fill="${colormapStops[ci]}"/>`);
          if (b > 0) cbEls.push(`<line x1="${(cb.x + b * bw).toFixed(2)}" y1="${cb.y}" x2="${(cb.x + b * bw).toFixed(2)}" y2="${cb.y + cb.h}" stroke="#0f172a" stroke-opacity="0.28" stroke-width="${(scale * 0.75).toFixed(2)}"/>`);
        } else {
          const bh = cb.h / n;
          const by = cb.y + cb.h - (b + 1) * bh;
          cbEls.push(`<rect x="${cb.x}" y="${by.toFixed(2)}" width="${cb.w}" height="${(bh + 0.3).toFixed(2)}" fill="${colormapStops[ci]}"/>`);
          if (b > 0) cbEls.push(`<line x1="${cb.x}" y1="${(by + bh).toFixed(2)}" x2="${cb.x + cb.w}" y2="${(by + bh).toFixed(2)}" stroke="#0f172a" stroke-opacity="0.28" stroke-width="${(scale * 0.75).toFixed(2)}"/>`);
        }
      }
    } else {
      const stops = colormapStops
        .map((c, i) => `<stop offset="${((colormapStops.length > 1 ? i / (colormapStops.length - 1) : 0) * 100).toFixed(1)}%" stop-color="${c}"/>`)
        .join('');
      const gradAttrs = isVert ? 'x1="0%" y1="100%" x2="0%" y2="0%"' : 'x1="0%" y1="0%" x2="100%" y2="0%"';
      defs.push(`<linearGradient id="cbGrad" ${gradAttrs}>${stops}</linearGradient>`);
      cbEls.push(`<rect x="${cb.x}" y="${cb.y}" width="${cb.w}" height="${cb.h}" fill="url(#cbGrad)"/>`);
    }

    const sw = Math.max(0.85, scale * 0.85).toFixed(2);
    if (cb.extendArrows && cb.extendSize > 0) {
      const t = cb.extendSize;
      if (!isVert) {
        cbEls.push(`<polygon points="${cb.x},${cb.y} ${cb.x - t},${cb.y + cb.h / 2} ${cb.x},${cb.y + cb.h}" fill="${firstCol}" stroke="${palette.cbarBorder}" stroke-width="${sw}" stroke-linejoin="round"/>`);
        cbEls.push(`<polygon points="${cb.x + cb.w},${cb.y} ${cb.x + cb.w + t},${cb.y + cb.h / 2} ${cb.x + cb.w},${cb.y + cb.h}" fill="${lastCol}" stroke="${palette.cbarBorder}" stroke-width="${sw}" stroke-linejoin="round"/>`);
      } else {
        cbEls.push(`<polygon points="${cb.x},${cb.y + cb.h} ${cb.x + cb.w / 2},${cb.y + cb.h + t} ${cb.x + cb.w},${cb.y + cb.h}" fill="${firstCol}" stroke="${palette.cbarBorder}" stroke-width="${sw}" stroke-linejoin="round"/>`);
        cbEls.push(`<polygon points="${cb.x},${cb.y} ${cb.x + cb.w / 2},${cb.y - t} ${cb.x + cb.w},${cb.y}" fill="${lastCol}" stroke="${palette.cbarBorder}" stroke-width="${sw}" stroke-linejoin="round"/>`);
      }
    }
    cbEls.push(`<rect x="${cb.x}" y="${cb.y}" width="${cb.w}" height="${cb.h}" fill="none" stroke="${palette.cbarBorder}" stroke-width="${sw}"/>`);

    const tLen = Math.round(4 * scale);
    for (const tk of cb.ticks) {
      if (!isVert) {
        const tx = cb.x + tk.frac * cb.w;
        cbEls.push(`<line x1="${tx.toFixed(1)}" y1="${cb.y + cb.h}" x2="${tx.toFixed(1)}" y2="${cb.y + cb.h + tLen}" stroke="${palette.cbarBorder}" stroke-width="${sw}"/>`);
        cbEls.push(`<text x="${tx.toFixed(1)}" y="${(cb.y + cb.h + Math.round(6 * scale) + cb.tickFontSize * 0.56).toFixed(1)}" text-anchor="middle" dominant-baseline="central" font-size="${cb.tickFontSize}" font-weight="500" fill="${palette.tickColor}">${xmlEsc(tk.label)}</text>`);
      } else {
        const ty = cb.y + (1 - tk.frac) * cb.h;
        if (cb.titleRotateDeg > 0) {
          cbEls.push(`<line x1="${cb.x + cb.w}" y1="${ty.toFixed(1)}" x2="${cb.x + cb.w + tLen}" y2="${ty.toFixed(1)}" stroke="${palette.cbarBorder}" stroke-width="${sw}"/>`);
          cbEls.push(`<text x="${cb.x + cb.w + Math.round(7 * scale)}" y="${ty.toFixed(1)}" text-anchor="start" dominant-baseline="central" font-size="${cb.tickFontSize}" font-weight="500" fill="${palette.tickColor}">${xmlEsc(tk.label)}</text>`);
        } else {
          cbEls.push(`<line x1="${cb.x - tLen}" y1="${ty.toFixed(1)}" x2="${cb.x}" y2="${ty.toFixed(1)}" stroke="${palette.cbarBorder}" stroke-width="${sw}"/>`);
          cbEls.push(`<text x="${cb.x - Math.round(7 * scale)}" y="${ty.toFixed(1)}" text-anchor="end" dominant-baseline="central" font-size="${cb.tickFontSize}" font-weight="500" fill="${palette.tickColor}">${xmlEsc(tk.label)}</text>`);
        }
      }
    }
    if (cb.titleText) {
      if (cb.titleRotateDeg !== 0) {
        cbEls.push(
          `<text x="${cb.titlePos.x.toFixed(1)}" y="${cb.titlePos.y.toFixed(1)}" text-anchor="middle" dominant-baseline="central" font-size="${cb.titleFontSize}" font-weight="600" fill="${palette.axisColor}" transform="rotate(${cb.titleRotateDeg} ${cb.titlePos.x.toFixed(1)} ${cb.titlePos.y.toFixed(1)})">${xmlEsc(cb.titleText)}</text>`
        );
      } else {
        cbEls.push(
          `<text x="${cb.titlePos.x.toFixed(1)}" y="${cb.titlePos.y.toFixed(1)}" text-anchor="middle" dominant-baseline="auto" font-size="${cb.titleFontSize}" font-weight="600" fill="${palette.axisColor}">${xmlEsc(cb.titleText)}</text>`
        );
      }
    }
    body.push(`<g>\n    ${cbEls.join('\n    ')}\n  </g>`);
  }

  if (layout.watermark) {
    body.push(
      `<text x="${layout.watermark.x}" y="${layout.watermark.y}" text-anchor="start" dominant-baseline="auto" font-size="${layout.watermark.fontSize}" font-weight="500" fill="${palette.watermarkColor}">${xmlEsc(layout.watermark.text)}</text>`
    );
  }

  return `<?xml version="1.0" encoding="UTF-8"?>
<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}" font-family="${xmlEsc(EXPORT_FONT_FAMILY)}">
  ${defs.length ? `<defs>\n    ${defs.join('\n    ')}\n  </defs>` : ''}
  ${body.join('\n  ')}
</svg>`;
}

/** Tightly finds opaque pixel bounding box on a transparent-background WebGL snapshot (for Sphere/Volume). */
export function autoCropOpaqueBounds(
  canvas: HTMLCanvasElement,
  alphaThreshold = 8,
  padPx = 6
): Rect | null {
  const w = canvas.width;
  const h = canvas.height;
  if (w < 8 || h < 8) return null;
  const probeW = Math.min(w, 640);
  const scale = w / probeW;
  const probeH = Math.max(1, Math.round(h / scale));
  const tmp = document.createElement('canvas');
  tmp.width = probeW;
  tmp.height = probeH;
  const ctx = tmp.getContext('2d', { willReadFrequently: true });
  if (!ctx) return null;
  ctx.drawImage(canvas, 0, 0, probeW, probeH);
  const data = ctx.getImageData(0, 0, probeW, probeH).data;
  let minX = probeW, maxX = -1, minY = probeH, maxY = -1;
  for (let y = 0; y < probeH; y++) {
    const rowOff = y * probeW * 4;
    for (let x = 0; x < probeW; x++) {
      if (data[rowOff + x * 4 + 3] > alphaThreshold) {
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
      }
    }
  }
  if (maxX <= minX || maxY <= minY) return null;
  const sx = Math.max(0, Math.floor(minX * scale) - padPx);
  const sy = Math.max(0, Math.floor(minY * scale) - padPx);
  const ex = Math.min(w, Math.ceil((maxX + 1) * scale) + padPx);
  const ey = Math.min(h, Math.ceil((maxY + 1) * scale) + padPx);
  return { x: sx, y: sy, w: Math.max(16, ex - sx), h: Math.max(16, ey - sy) };
}

export function buildExportFilename(
  variable?: string,
  plotKind?: ExportPlotKind,
  destCRS?: string,
  tag?: string,
  ext: 'png' | 'svg' = 'png'
): string {
  const clean = (s?: string) => (s ?? '').replace(/[^a-zA-Z0-9._-]+/g, '_').replace(/^_+|_+$/g, '');
  const parts = [clean(variable) || 'browzarr'];
  if (plotKind) parts.push(clean(plotKind));
  const presetId = destCRS ? detectPresetId(destCRS) : null;
  if (presetId) parts.push(presetId);
  if (destCRS) {
    const lon0 = parseCentralLon(destCRS);
    if (lon0 !== null) parts.push(`${Math.abs(lon0)}${lon0 >= 0 ? 'E' : 'W'}`);
  }
  if (tag) parts.push(clean(tag).slice(0, 24));
  return `${parts.filter(Boolean).join('_')}.${ext}`;
}
