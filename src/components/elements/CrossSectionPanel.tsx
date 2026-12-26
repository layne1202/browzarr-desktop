"use client";

import React, { useEffect, useMemo, useRef, useState } from "react";
import { useShallow } from "zustand/shallow";
import { RiCloseLargeLine } from "react-icons/ri";
import { Download, GripHorizontal, SlidersHorizontal } from "lucide-react";
import { Button } from "@/components/ui/button-enhanced";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { useGlobalStore } from "@/stores/GlobalStore";
import { usePlotStore } from "@/stores/PlotStore";
import { useZarrStore } from "@/stores/ZarrStore";
import { useColormapStore } from "@/stores/ColormapStore";
import { useAnalysisStore } from "@/stores/AnalysisStore";
import { useAxisIndices, useGeoDimAxis, useValueScales } from "@/hooks";
import { GetCurrentArray, parseLoc } from "@/lib/helpers";
import { sampleColormap } from "@/gpu/textures/colormap";
import { useLanguageStore } from "@/lib/i18n";
import { useCSSVariable } from "@/components/ui";
import {
  buildGreatCirclePath,
  sampleTransect3D,
  computeSmartContourLevels,
  parseCustomContourValues,
  formatContourLabel,
  computeContours,
  evalPchip1D,
} from "@/lib/transect";
import {
  buildCompanionSliceRequest,
  detectVolumeAxisLayout,
  zIndexToDisplayFrac,
} from "@/lib/axisOrientation";
import { decodeCFTime } from "@/lib/oceanAnalytics";
import { beautifyScientificText, computeNiceLinearTicks } from "@/lib/figureExport";
import { applyUnitConversion, formatConvertedUnit } from "@/lib/unitConversion";
import { normalizeTempToC, sigmaTheta } from "@/lib/seawater";
import { showToast } from "@/lib/toast";
import { computeVolumeLonShift, shiftedColToRawCol } from "@/data/geo/projectionPresets";

const DEPTH_NAME_RE = /^(depth|dep|lev|level|z|plev|pres|pressure|altitude|alt|sigma|eta|s_rho)$/i;
const DEPTH_UNIT_RE = /^(m|meters?|metres?|km|dbar|decibar|hpa|pa|mbar)$/i;

type DepthScaleMode = "index" | "linear" | "log";

function isDepthAxis(name?: string, unit?: string): boolean {
  if (name && DEPTH_NAME_RE.test(name.trim())) return true;
  if (unit && DEPTH_UNIT_RE.test(unit.trim())) return true;
  return false;
}

function hexToRgb(hex: string): [number, number, number] {
  const clean = hex.replace("#", "");
  if (clean.length !== 6) return [216, 220, 226];
  return [
    parseInt(clean.slice(0, 2), 16),
    parseInt(clean.slice(2, 4), 16),
    parseInt(clean.slice(4, 6), 16),
  ];
}

function mapDepthToFrac(
  zVal: number,
  zMin: number,
  zMax: number,
  mode: DepthScaleMode,
  zLogMin: number,
  zLogMax: number
): number {
  if (mode === "log") {
    const floorVal = Math.pow(10, zLogMin);
    const lv = Math.log10(Math.max(zVal, floorVal));
    const span = zLogMax - zLogMin;
    return span > 0 ? Math.max(0, Math.min(1, (lv - zLogMin) / span)) : 0;
  }
  const span = zMax - zMin;
  return span > 0 ? Math.max(0, Math.min(1, (zVal - zMin) / span)) : 0;
}

function fracToZIndex(
  f: number,
  zArr: ArrayLike<number>,
  mode: DepthScaleMode,
  zMin: number,
  zMax: number,
  zLogMin: number,
  zLogMax: number
): number {
  const n = zArr.length;
  if (n <= 1) return 0;
  if (mode === "index") return Math.max(0, Math.min(n - 1, f * (n - 1)));
  const target =
    mode === "log"
      ? Math.pow(10, zLogMin + f * (zLogMax - zLogMin))
      : zMin + f * (zMax - zMin);
  const asc = zArr[0] <= zArr[n - 1];
  let lo = 0;
  let hi = n - 1;
  if (asc ? target <= zArr[0] : target >= zArr[0]) return 0;
  if (asc ? target >= zArr[n - 1] : target <= zArr[n - 1]) return n - 1;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (asc ? zArr[mid] < target : zArr[mid] > target) lo = mid;
    else hi = mid;
  }
  const d = zArr[hi] - zArr[lo];
  return Math.abs(d) < 1e-12 ? lo : lo + (target - zArr[lo]) / d;
}

function fmtCleanTick(val: number | undefined, unit?: string): string {
  if (val === undefined || !Number.isFinite(val)) return "";
  const u = (unit ?? "").toLowerCase();
  if (u.includes("since")) {
    const d = decodeCFTime([val], unit)?.[0];
    return d ? d.label : parseLoc(val, unit, true);
  }
  const isDeg = u.includes("deg") || u.includes("°") || u.includes("north") || u.includes("south") || u.includes("east") || u.includes("west");
  if (isDeg) {
    // Only snap ±0.5° cell-center boundaries near 0°, ±90°, ±180° to crisp integers
    const nearest = Math.round(val);
    if (Math.abs(val - nearest) < 0.05) return `${nearest}°`;
    for (const edge of [-180, -90, 0, 90, 180]) {
      if (Math.abs(val - edge) <= 0.55) return `${edge}°`;
    }
    return `${val.toFixed(1)}°`;
  }
  if (Math.abs(val) >= 1000) return `${Math.round(val)}`;
  if (Math.abs(val - Math.round(val)) < 0.05) return `${Math.round(val)}`;
  return parseLoc(val, unit, true);
}

function fmtCoordWithUnit(val: number | undefined, unit?: string): string {
  if (val === undefined || !Number.isFinite(val)) return "—";
  const base = fmtCleanTick(val, unit);
  const trimmedUnit = (unit ?? "").trim();
  const uLow = trimmedUnit.toLowerCase();
  if (!trimmedUnit || uLow.includes("since") || base.includes("°")) return base;
  if (uLow.includes("deg") || uLow.includes("north") || uLow.includes("south") || uLow.includes("east") || uLow.includes("west")) return base;
  if (base.endsWith(trimmedUnit)) return base;
  return `${base} ${trimmedUnit}`;
}

function alignAxisToCount(arr: ArrayLike<number> | undefined, count: number): number[] | undefined {
  if (!arr || arr.length === 0 || count <= 0) return undefined;
  if (arr.length === count) return Array.from(arr, Number);
  if (count === 1) return [Number(arr[0])];
  const out = new Array<number>(count);
  const maxSrc = arr.length - 1;
  for (let i = 0; i < count; i++) {
    out[i] = Number(arr[Math.round((i / (count - 1)) * maxSrc)]);
  }
  return out;
}

function parseUserCoordInput(raw: string): number {
  const s = raw.trim().replace(/[°\s]/g, "").toUpperCase().replace(/(METERS?|METRES?|DBAR|M|KM|HPA|PA)$/i, "");
  if (!s) return NaN;
  const negDir = s.endsWith("W") || s.endsWith("S");
  const posDir = s.endsWith("E") || s.endsWith("N");
  const core = (negDir || posDir) ? s.slice(0, -1) : s;
  const num = parseFloat(core);
  if (!Number.isFinite(num)) return NaN;
  return negDir ? -Math.abs(num) : num;
}

function fmtGeo(lon: number, lat: number): string {
  const ns = lat >= 0 ? "N" : "S";
  const ew = lon >= 0 ? "E" : "W";
  return `${Math.abs(lat).toFixed(1)}°${ns}, ${Math.abs(lon).toFixed(1)}°${ew}`;
}

export const CrossSectionPanel = () => {
  const zh = useLanguageStore((s) => s.language === "zh");
  const {
    showCrossSection,
    crossSectionAxis,
    sliceXPos,
    sliceYPos,
    sliceZPos,
    nanColor,
    cScale,
    cOffset,
    is360Deg,
    centralLon,
    transectMode,
    transectPoints,
    depthInterpMode,
    unitConversion,
    setShowCrossSection,
    setCrossSectionAxis,
    selectCrossSectionAxis,
    closeCrossSection,
    setSliceXPos,
    setSliceYPos,
    setSliceZPos,
    setShowSliceX,
    setShowSliceY,
    setShowSliceZ,
    setTransectMode,
    clearTransectPoints,
    setDepthInterpMode,
  } = usePlotStore(
    useShallow((s) => ({
      showCrossSection: s.showCrossSection,
      crossSectionAxis: s.crossSectionAxis,
      sliceXPos: s.sliceXPos,
      sliceYPos: s.sliceYPos,
      sliceZPos: s.sliceZPos,
      nanColor: s.nanColor,
      cScale: s.cScale,
      cOffset: s.cOffset,
      is360Deg: s.is360Deg,
      centralLon: s.centralLon,
      transectMode: s.transectMode,
      transectPoints: s.transectPoints,
      depthInterpMode: s.depthInterpMode,
      unitConversion: s.unitConversion,
      setShowCrossSection: s.setShowCrossSection,
      setCrossSectionAxis: s.setCrossSectionAxis,
      selectCrossSectionAxis: s.selectCrossSectionAxis,
      closeCrossSection: s.closeCrossSection,
      setSliceXPos: s.setSliceXPos,
      setSliceYPos: s.setSliceYPos,
      setSliceZPos: s.setSliceZPos,
      setShowSliceX: s.setShowSliceX,
      setShowSliceY: s.setShowSliceY,
      setShowSliceZ: s.setShowSliceZ,
      setTransectMode: s.setTransectMode,
      clearTransectPoints: s.clearTransectPoints,
      setDepthInterpMode: s.setDepthInterpMode,
    }))
  );

  const {
    dataShape,
    dimNames,
    dimUnits,
    variable,
    variables,
    units,
    isFlat,
    plotOn,
    scalingFactors,
    flipY,
    mainTextures,
  } = useGlobalStore(
    useShallow((s) => ({
      dataShape: s.dataShape,
      dimNames: s.dimNames,
      dimUnits: s.dimUnits,
      variable: s.variable,
      variables: s.variables,
      units: s.units,
      isFlat: s.isFlat,
      plotOn: s.plotOn,
      scalingFactors: s.scalingFactors,
      flipY: s.flipY,
      mainTextures: s.mainTextures,
    }))
  );
  const silentReFetchNonce = useZarrStore((s) => s.silentReFetchNonce);
  const ndSlices = useZarrStore((s) => s.ndSlices);
  const axisMapping = useZarrStore((s) => s.axisMapping);

  const { colormap, colormapName, flipColormap } = useColormapStore(
    useShallow((s) => ({
      colormap: s.colormap,
      colormapName: s.colormapName,
      flipColormap: s.flipColormap,
    }))
  );
  const { analysisMode, analysisArray } = useAnalysisStore(
    useShallow((s) => ({ analysisMode: s.analysisMode, analysisArray: s.analysisArray }))
  );
  const { xIdx, yIdx, zIdx } = useAxisIndices();
  const { xArray, yArray, zArray } = useGeoDimAxis();
  const valueScales = useValueScales();
  const bgVar = useCSSVariable("--background");
  const isLightTheme = (bgVar ?? "").trim().toLowerCase() === "white" || (bgVar ?? "").includes("255, 255, 255");

  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const offscreenCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const panelRef = useRef<HTMLDivElement | null>(null);

  const [smooth, setSmooth] = useState(true);
  const [showContours, setShowContours] = useState(true);
  const [showOmzLines, setShowOmzLines] = useState(false);
  const [showSigma0, setShowSigma0] = useState(false);
  const [showMldLine, setShowMldLine] = useState(false);
  const [sigmaGrid, setSigmaGrid] = useState<{ data: Float32Array; rows: number; cols: number } | null>(null);
  const [mldCurve, setMldCurve] = useState<(number | null)[] | null>(null);

  const isOxygenVar = useMemo(() => {
    const vn = (variable ?? "").toLowerCase();
    const un = (units[0] ?? "").toLowerCase();
    return /(^|_)(o2|oxy|doxy|oxygen)(_|$)/i.test(vn) || un.includes("umol") || un.includes("μmol");
  }, [variable, units]);

  const companionTS = useMemo(() => {
    const vars = variables || [];
    const tName = vars.find((v) => /^(thetao|temp|temperature|t_an|to|t)$/i.test(v)) ?? null;
    const sName = vars.find((v) => /^(so|sal|salinity|s_an|psal|s)$/i.test(v)) ?? null;
    return { tName, sName };
  }, [variables]);

  const lonShift = useMemo(() => {
    if (isFlat || !xArray || xArray.length < 2) return 0;
    return computeVolumeLonShift({
      lonMinDeg: Number(xArray[0]),
      lonMaxDeg: Number(xArray[xArray.length - 1]),
      is360Deg,
      centralLon,
    });
  }, [isFlat, xArray, is360Deg, centralLon]);

  // Fetch matching 2D slice of companion T/S on demand for σ₀ isopycnals & MLD line
  // Supports 3D [depth, lat, lon] and 4D [time, depth, lat, lon], plus flips lat order to match flipY
  useEffect(() => {
    const zLayout = detectVolumeAxisLayout(dimNames[zIdx], dimUnits[zIdx]);
    if (
      (!showSigma0 && !showMldLine) ||
      !showCrossSection ||
      crossSectionAxis === "z" ||
      crossSectionAxis === "transect" ||
      zLayout !== "depth"
    ) {
      setSigmaGrid(null);
      setMldCurve(null);
      return;
    }
    const { tName, sName } = companionTS;
    const ncMod = useZarrStore.getState().ncModule as any;
    if (!tName || !sName || !ncMod?.getSlicedVariableArray) {
      setSigmaGrid(null);
      setMldCurve(null);
      return;
    }
    const nz = dataShape[0] ?? 1;
    const ny = dataShape[1] ?? 1;
    const nx = dataShape[2] ?? 1;
    if (nz < 2 || dataShape.length < 3) return;
    const sliceIdx =
      crossSectionAxis === "x"
        ? shiftedColToRawCol(Math.max(0, Math.min(nx - 1, Math.round(sliceXPos * (nx - 1)))), nx, lonShift)
        : Math.max(0, Math.min(ny - 1, Math.round(sliceYPos * (ny - 1))));
    let cancelled = false;
    (async () => {
      try {
        const [tMeta, sMeta] = await Promise.all([
          ncMod.getVariableInfo?.(tName),
          ncMod.getVariableInfo?.(sName),
        ]);
        if (cancelled) return;
        const reqT = buildCompanionSliceRequest({
          axis: crossSectionAxis,
          targetShape: tMeta?.shape,
          activeShape: dataShape,
          sliceIndex: sliceIdx,
          dimNames,
          dimUnits,
          ndSlices,
          axisMapping,
        });
        const reqS = buildCompanionSliceRequest({
          axis: crossSectionAxis,
          targetShape: sMeta?.shape,
          activeShape: dataShape,
          sliceIndex: sliceIdx,
          dimNames,
          dimUnits,
          ndSlices,
          axisMapping,
        });
        if (!reqT || !reqS || reqT.rows !== reqS.rows || reqT.cols !== reqS.cols) {
          setSigmaGrid(null);
          setMldCurve(null);
          showToast(
            useLanguageStore.getState().language === "zh"
              ? "伴随 T/S 变量维度与当前截面不匹配，无法叠加 σ₀ / MLD"
              : "Companion T/S grid shape does not match active section",
            "warn"
          );
          return;
        }
        const [tArr, sArr] = await Promise.all([
          ncMod.getSlicedVariableArray(tName, reqT.starts, reqT.counts) as Promise<Float32Array>,
          ncMod.getSlicedVariableArray(sName, reqS.starts, reqS.counts) as Promise<Float32Array>,
        ]);
        if (cancelled) return;
        const { rows, cols } = reqT;
        if (!tArr || !sArr || tArr.length < rows * cols || sArr.length < rows * cols) {
          setSigmaGrid(null);
          setMldCurve(null);
          return;
        }
        const tUnit = String(tMeta?.attributes?.units ?? "");
        const sig = new Float32Array(rows * cols);
        for (let r = 0; r < rows; r++) {
          const dstOff = r * cols;
          for (let c = 0; c < cols; c++) {
            const rawC = crossSectionAxis === "x"
              ? (flipY ? (cols - 1 - c) : c)
              : shiftedColToRawCol(c, cols, lonShift);
            const srcIdx = dstOff + rawC;
            const tc = normalizeTempToC(Number(tArr[srcIdx]), tUnit);
            const sv = Number(sArr[srcIdx]);
            sig[dstOff + c] = sigmaTheta(sv, tc);
          }
        }
        setSigmaGrid({ data: sig, rows, cols });
        const curve: (number | null)[] = new Array(cols).fill(null);
        for (let c = 0; c < cols; c++) {
          let refR = 0;
          for (let r = 0; r < rows; r++) {
            if (Number.isFinite(sig[r * cols + c])) { refR = r; break; }
          }
          const refSig = sig[refR * cols + c];
          if (!Number.isFinite(refSig)) continue;
          for (let r = refR + 1; r < rows; r++) {
            const curSig = sig[r * cols + c];
            if (Number.isFinite(curSig) && curSig - refSig >= 0.03) {
              curve[c] = r;
              break;
            }
          }
        }
        setMldCurve(curve);
      } catch {
        if (!cancelled) {
          setSigmaGrid(null);
          setMldCurve(null);
          showToast(
            useLanguageStore.getState().language === "zh"
              ? "读取伴随 T/S 切片失败，已隐藏 σ₀ / MLD"
              : "Failed to load companion T/S slice for σ₀ / MLD",
            "warn"
          );
        }
      }
    })();
    return () => { cancelled = true; };
  }, [showSigma0, showMldLine, showCrossSection, crossSectionAxis, sliceXPos, sliceYPos, companionTS, dataShape, dimNames, dimUnits, zIdx, ndSlices, axisMapping, flipY, silentReFetchNonce, lonShift]);
  const [contourMode, setContourMode] = useState<"auto" | "step" | "values">("auto");
  const [contourCount, setContourCount] = useState<number>(8);
  const [contourRangeSrc, setContourRangeSrc] = useState<"slice" | "colorbar">("slice");
  const [contourStepInput, setContourStepInput] = useState<string>("");
  const [contourValuesInput, setContourValuesInput] = useState<string>("");
  const [contourShowLabels, setContourShowLabels] = useState<boolean>(true);
  const [contourDashNeg, setContourDashNeg] = useState<boolean>(true);
  const [contourColorMode, setContourColorMode] = useState<"dark" | "light">("dark");
  const [contourMeta, setContourMeta] = useState<{
    minV: number; maxV: number; step: number; count: number; suggested: number[]; activeLevels: number[];
  }>({ minV: 0, maxV: 0, step: 0, count: 0, suggested: [], activeLevels: [] });
  const [depthMode, setDepthMode] = useState<DepthScaleMode>("index");
  const [invertVert, setInvertVert] = useState<boolean | null>(null);
  const [hoverInfo, setHoverInfo] = useState<{ hLabel: string; vLabel: string; val: string } | null>(null);
  const [editingCoord, setEditingCoord] = useState(false);
  const [coordInputVal, setCoordInputVal] = useState("");
  const coordCommittedRef = useRef(false);

  // Draggable & resizable state (null pos = default bottom-right dock, clear of main plot, right toolbar & footer)
  const [panelWidth, setPanelWidth] = useState(520);
  const [panelPos, setPanelPos] = useState<{ x: number; y: number } | null>(null);
  const dragRef = useRef<{ startX: number; startY: number; origX: number; origY: number } | null>(null);
  const resizeRef = useRef<{ startX: number; origW: number; fromLeft: boolean } | null>(null);

  const autoInvertVert = useMemo(
    () => isDepthAxis(dimNames[zIdx], dimUnits[zIdx]),
    [dimNames, dimUnits, zIdx]
  );
  const isDepthVol = useMemo(
    () => detectVolumeAxisLayout(dimNames[zIdx], dimUnits[zIdx]) === "depth",
    [dimNames, dimUnits, zIdx]
  );
  const shouldInvertVert = invertVert ?? autoInvertVert;

  const is3D = !isFlat && plotOn && dataShape.length >= 3;
  const nz = is3D ? dataShape[0] : 1;
  const ny = is3D ? dataShape[1] : 1;
  const nx = is3D ? dataShape[2] : 1;

  // Always align coordinate arrays to the ACTIVE dataShape [nz, ny, nx] so coarsened or cropped grids
  // show full true lon/lat/depth coordinates and match the 3D slice frame position 1:1.
  const alignedXRaw = useMemo(() => alignAxisToCount(xArray, nx), [xArray, nx]);
  const alignedX = useMemo(() => {
    if (!alignedXRaw || !lonShift || alignedXRaw.length < 2) return alignedXRaw;
    const out: number[] = new Array(alignedXRaw.length);
    for (let i = 0; i < alignedXRaw.length; i++) {
      out[i] = alignedXRaw[shiftedColToRawCol(i, alignedXRaw.length, lonShift)];
    }
    return out;
  }, [alignedXRaw, lonShift]);
  const alignedY = useMemo(() => alignAxisToCount(yArray, ny), [yArray, ny]);
  const alignedZ = useMemo(() => alignAxisToCount(zArray, nz), [zArray, nz]);
  const alignedRawY = useMemo(
    () => (flipY && alignedY ? [...alignedY].reverse() : alignedY),
    [flipY, alignedY]
  );

  const zMetrics = useMemo(() => {
    const arr = alignedZ && alignedZ.length >= nz ? alignedZ : Array.from({ length: nz }, (_, i) => i);
    let zMin = Infinity;
    let zMax = -Infinity;
    let minPos = Infinity;
    for (let i = 0; i < arr.length; i++) {
      const v = arr[i];
      if (!Number.isFinite(v)) continue;
      if (v < zMin) zMin = v;
      if (v > zMax) zMax = v;
      if (v > 0 && v < minPos) minPos = v;
    }
    if (!Number.isFinite(zMin)) { zMin = 0; zMax = Math.max(1, nz - 1); }
    const logFloor = Number.isFinite(minPos) ? Math.min(minPos, Math.max(1e-2, zMax * 1e-3)) : 1;
    const zLogMin = Math.log10(Math.max(logFloor, 1e-3));
    const zLogMax = Math.log10(Math.max(zMax, logFloor * 10));
    const isNonUniform = arr.length > 2 && Math.abs(arr[arr.length - 1] - arr[0]) > 0;
    return { arr, zMin, zMax, zLogMin, zLogMax, isNonUniform };
  }, [alignedZ, nz]);

  const effectiveDepthMode: DepthScaleMode =
    !isDepthVol
      ? "index"
      : depthMode === "log" && zMetrics.zMax <= 0
        ? "linear"
        : depthMode;

  const isHorizSlice = crossSectionAxis === "z";
  const pos = crossSectionAxis === "y" ? sliceYPos : crossSectionAxis === "z" ? sliceZPos : sliceXPos;
  const setPos = (val: number) => {
    const clamped = Math.max(0, Math.min(1, val));
    if (crossSectionAxis === "y") {
      setSliceYPos(clamped);
      selectCrossSectionAxis("y");
    } else if (crossSectionAxis === "z") {
      setSliceZPos(clamped);
      selectCrossSectionAxis("z");
    } else if (crossSectionAxis === "x") {
      setSliceXPos(clamped);
      selectCrossSectionAxis("x");
    }
  };

  const sliceLen = crossSectionAxis === "y" ? ny : crossSectionAxis === "z" ? nz : nx;
  const sliceIndex = useMemo(() => {
    return Math.max(0, Math.min(sliceLen - 1, Math.round(pos * Math.max(sliceLen - 1, 1))));
  }, [sliceLen, pos]);

  const fixedDimName =
    crossSectionAxis === "y" ? dimNames[yIdx] : crossSectionAxis === "z" ? dimNames[zIdx] : dimNames[xIdx];
  const fixedDimUnit =
    crossSectionAxis === "y" ? dimUnits[yIdx] : crossSectionAxis === "z" ? dimUnits[zIdx] : dimUnits[xIdx];
  // Matches DataCube.tsx: when flipY=true, raw row 0 is at sliceYPos=0 inside scale.y=-1 group
  const fixedCoordArr =
    crossSectionAxis === "y" ? alignedRawY : crossSectionAxis === "z" ? zMetrics.arr : alignedX;
  const fixedCoordLabel = fmtCoordWithUnit(Number(fixedCoordArr?.[sliceIndex]), fixedDimUnit);

  const horizArray = isHorizSlice || crossSectionAxis === "y" ? alignedX : alignedY;
  const horizName =
    crossSectionAxis === "transect"
      ? (zh ? "大圆距离" : "Distance")
      : isHorizSlice || crossSectionAxis === "y"
        ? dimNames[xIdx]
        : dimNames[yIdx];
  const horizUnit =
    crossSectionAxis === "transect"
      ? "km"
      : isHorizSlice || crossSectionAxis === "y"
        ? dimUnits[xIdx]
        : dimUnits[yIdx];
  const vertName = isHorizSlice ? (dimNames[yIdx] ?? (zh ? "纬度" : "Latitude")) : (dimNames[zIdx] ?? (zh ? "深度/层" : "Depth/Level"));
  const vertUnit = isHorizSlice ? (dimUnits[yIdx] ?? "") : (dimUnits[zIdx] ?? "");
  const isTimeVert = !isHorizSlice && (vertUnit ?? "").toLowerCase().includes("since");
  const yAsc = useMemo(() => {
    if (!yArray || yArray.length < 2) return true;
    return Number(yArray[0]) <= Number(yArray[yArray.length - 1]);
  }, [yArray]);

  const transectPath = useMemo(() => {
    if (crossSectionAxis !== "transect" || transectPoints.length < 2) return null;
    return buildGreatCirclePath(transectPoints[0], transectPoints[1], 120);
  }, [crossSectionAxis, transectPoints]);

  // Raw storage-order latitude array (matches GetCurrentArray() rows when flipY=true)
  const rawYArray = alignedRawY;

  // Build 2D section data (cols = horiz, rows = vert)
  const section = useMemo(() => {
    if (!showCrossSection || !is3D) return null;
    const raw = analysisMode && analysisArray.length > 1 ? analysisArray : GetCurrentArray();
    if (!raw || raw.length === 0) return null;
    const sliceStride = nx * ny;
    const effNz = sliceStride > 0 ? Math.max(1, Math.min(nz, Math.floor(raw.length / sliceStride))) : 1;
    const sf = Math.pow(10, scalingFactors?.[0] ?? 0);
    const minV = applyUnitConversion((valueScales?.minVal ?? 0) * sf, unitConversion);
    const maxV = applyUnitConversion((valueScales?.maxVal ?? 1) * sf, unitConversion);
    const rangeV = maxV - minV || 1;
    const conv = (v: number) => (Number.isFinite(v) ? applyUnitConversion(v, unitConversion) : NaN);

    if (crossSectionAxis === "transect") {
      if (!transectPath) return null;
      const values = sampleTransect3D(raw, effNz, ny, nx, alignedXRaw ?? [], rawYArray ?? [], transectPath, sf, is360Deg);
      for (let i = 0; i < values.length; i++) values[i] = conv(values[i]);
      return { values, rows: effNz, cols: transectPath.length, minV, maxV, rangeV, path: transectPath };
    }

    if (crossSectionAxis === "z") {
      const cols = nx;
      const rows = ny;
      const values = new Float32Array(rows * cols);
      const safeZ = Math.min(effNz - 1, sliceIndex);
      const zOff = safeZ * sliceStride;
      for (let r = 0; r < rows; r++) {
        const rawR = flipY ? (rows - 1 - r) : r;
        const dstOff = r * cols;
        const srcOff = zOff + rawR * nx;
        for (let c = 0; c < cols; c++) {
          const rawLonC = shiftedColToRawCol(c, nx, lonShift);
          const v = raw[srcOff + rawLonC];
          values[dstOff + c] = Number.isFinite(v) ? conv(v * sf) : NaN;
        }
      }
      return { values, rows, cols, minV, maxV, rangeV, path: null };
    }

    const cols = crossSectionAxis === "y" ? nx : ny;
    const rows = effNz;
    const values = new Float32Array(rows * cols);
    // Match DataCube.tsx sliceYPos directly to raw storage row index and sliceXPos via lonShift
    const rawSliceY = sliceIndex;
    const rawSliceX = shiftedColToRawCol(sliceIndex, nx, lonShift);
    for (let z = 0; z < effNz; z++) {
      const zOff = z * sliceStride;
      for (let c = 0; c < cols; c++) {
        const rawC = crossSectionAxis === "x"
          ? (flipY ? (ny - 1 - c) : c)
          : shiftedColToRawCol(c, nx, lonShift);
        const idx = crossSectionAxis === "y" ? zOff + rawSliceY * nx + rawC : zOff + rawC * nx + rawSliceX;
        const v = raw[idx];
        values[z * cols + c] = Number.isFinite(v) ? conv(v * sf) : NaN;
      }
    }
    return { values, rows, cols, minV, maxV, rangeV, path: null };
  }, [
    showCrossSection, is3D, analysisMode, analysisArray, crossSectionAxis,
    sliceIndex, nx, ny, nz, flipY, scalingFactors, valueScales, transectPath, alignedXRaw, rawYArray, is360Deg, unitConversion, mainTextures, silentReFetchNonce, lonShift,
  ]);

  // Logical canvas coordinates (kept crisp at DPR)
  const cssW = 580;
  const cssH = 340;
  const padL = isTimeVert ? 78 : 62, padR = 76, padT = 36, padB = 46;
  const plotW = cssW - padL - padR;
  const plotH = cssH - padT - padB;

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || !section) return;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    if (canvas.width !== cssW * dpr || canvas.height !== cssH * dpr) {
      canvas.width = cssW * dpr;
      canvas.height = cssH * dpr;
    }
    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    // Theme-matched journal canvas palette (Light = white paper, Dark = refined slate)
    const cBg = isLightTheme ? "#ffffff" : "#14161a";
    const cFrame = isLightTheme ? "rgba(15, 23, 42, 0.35)" : "rgba(255, 255, 255, 0.28)";
    const cTitle = isLightTheme ? "#0f172a" : "#f4f4f5";
    const cAxis = isLightTheme ? "#1e293b" : "#e4e4e7";
    const cTick = isLightTheme ? "#475569" : "#a1a1aa";
    const cSub = isLightTheme ? "#64748b" : "#a1a1aa";

    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, cssW, cssH);
    ctx.fillStyle = cBg;
    ctx.fillRect(0, 0, cssW, cssH);

    // Precompute resampled grid mapped to uniform visual vertical coordinates
    // using real depth-axis interpolation for vertical sections, or direct lat-lon orientation (north UP) for depth layers
    const activeInterp = !isHorizSlice && isDepthVol ? depthInterpMode : "none";
    const drawRows = isHorizSlice
      ? section.rows
      : Math.max(
          section.rows,
          effectiveDepthMode === "index" && activeInterp === "none" ? section.rows : 180
        );
    const drawCols = section.cols;
    const mappedGrid = new Float32Array(drawRows * drawCols);

    if (isHorizSlice) {
      for (let r = 0; r < drawRows; r++) {
        const srcR = yAsc ? drawRows - 1 - r : r;
        const srcOff = srcR * drawCols;
        const dstOff = r * drawCols;
        for (let c = 0; c < drawCols; c++) {
          mappedGrid[dstOff + c] = section.values[srcOff + c];
        }
      }
    } else {
      for (let r = 0; r < drawRows; r++) {
        const f = drawRows > 1 ? r / (drawRows - 1) : 0;
        const vf = shouldInvertVert ? f : 1 - f;
        const fz = fracToZIndex(
          vf, zMetrics.arr, effectiveDepthMode,
          zMetrics.zMin, zMetrics.zMax, zMetrics.zLogMin, zMetrics.zLogMax
        );
        const z0 = Math.max(0, Math.min(section.rows - 1, Math.floor(fz)));
        const z1 = Math.min(section.rows - 1, z0 + 1);
        const zm1 = Math.max(0, z0 - 1);
        const zp2 = Math.min(section.rows - 1, z1 + 1);
        const tz = fz - z0;
        for (let c = 0; c < drawCols; c++) {
          if (activeInterp === "none") {
            const zn = tz < 0.5 ? z0 : z1;
            mappedGrid[r * drawCols + c] = section.values[zn * drawCols + c];
          } else if (activeInterp === "pchip" && section.rows >= 4) {
            mappedGrid[r * drawCols + c] = evalPchip1D(
              section.values[zm1 * drawCols + c],
              section.values[z0 * drawCols + c],
              section.values[z1 * drawCols + c],
              section.values[zp2 * drawCols + c],
              tz
            );
          } else {
            const v0 = section.values[z0 * drawCols + c];
            const v1 = section.values[z1 * drawCols + c];
            if (!Number.isFinite(v0) && !Number.isFinite(v1)) {
              mappedGrid[r * drawCols + c] = NaN;
            } else if (!Number.isFinite(v0)) {
              mappedGrid[r * drawCols + c] = tz >= 0.5 ? v1 : NaN;
            } else if (!Number.isFinite(v1)) {
              mappedGrid[r * drawCols + c] = tz <= 0.5 ? v0 : NaN;
            } else {
              mappedGrid[r * drawCols + c] = v0 * (1 - tz) + v1 * tz;
            }
          }
        }
      }
    }

    // Reuse persistent offscreen canvas across renders (eliminates 60 DOM canvas allocs/sec while scrubbing)
    let off = offscreenCanvasRef.current;
    if (!off) {
      off = document.createElement("canvas");
      offscreenCanvasRef.current = off;
    }
    if (off.width !== drawCols || off.height !== drawRows) {
      off.width = drawCols;
      off.height = drawRows;
    }
    const octx = off.getContext("2d");
    if (!octx) return;
    const img = octx.createImageData(drawCols, drawRows);
    const [nanR, nanG, nanB] = hexToRgb(nanColor);

    for (let r = 0; r < drawRows; r++) {
      for (let c = 0; c < drawCols; c++) {
        const rawV = mappedGrid[r * drawCols + c];
        const pIdx = (r * drawCols + c) * 4;
        if (!Number.isFinite(rawV)) {
          img.data[pIdx] = nanR;
          img.data[pIdx + 1] = nanG;
          img.data[pIdx + 2] = nanB;
          img.data[pIdx + 3] = 255;
        } else {
          const norm = (rawV - section.minV) / section.rangeV;
          const mapped = Math.max(0, Math.min(0.995, norm * cScale + cOffset));
          const [rr, gg, bb] = sampleColormap(mapped, colormap);
          img.data[pIdx] = Math.round(rr * 255);
          img.data[pIdx + 1] = Math.round(gg * 255);
          img.data[pIdx + 2] = Math.round(bb * 255);
          img.data[pIdx + 3] = 255;
        }
      }
    }
    octx.putImageData(img, 0, 0);

    // Time dimension must NEVER be smoothed/interpolated (keep discrete time steps crisp)
    ctx.imageSmoothingEnabled = isDepthVol ? smooth : false;
    ctx.drawImage(off, padL, padT, plotW, plotH);

    // Optional Adaptive / Custom Marching Squares Contour Overlay
    const span = section.rangeV / Math.max(cScale, 1e-6);
    const cbMin = section.minV - cOffset * span;
    const cbMax = cbMin + span;
    if (showContours) {
      // Measure actual finite range of THIS active 2D slice (much smarter than global colorbar extremes!)
      let sMin = Infinity;
      let sMax = -Infinity;
      for (let i = 0; i < mappedGrid.length; i++) {
        const v = mappedGrid[i];
        if (!Number.isFinite(v)) continue;
        if (v < sMin) sMin = v;
        if (v > sMax) sMax = v;
      }
      const useSlice = contourRangeSrc === "slice" && Number.isFinite(sMin) && Number.isFinite(sMax) && sMax > sMin;
      const rMin = useSlice ? sMin : cbMin;
      const rMax = useSlice ? sMax : cbMax;

      let levels: number[] = [];
      let activeStep = 0;
      let suggested: number[] = [];
      if (contourMode === "values") {
        levels = parseCustomContourValues(contourValuesInput);
        activeStep = levels.length >= 2 ? Math.abs(levels[1] - levels[0]) : Math.max(0, (rMax - rMin) / 8);
        suggested = computeSmartContourLevels(rMin, rMax, contourCount).suggestedSteps;
      } else {
        const parsedStep = contourMode === "step" ? parseFloat(contourStepInput) : undefined;
        const smart = computeSmartContourLevels(
          rMin,
          rMax,
          contourCount,
          parsedStep !== undefined && Number.isFinite(parsedStep) && parsedStep > 0 ? parsedStep : undefined
        );
        levels = smart.levels;
        activeStep = smart.step;
        suggested = smart.suggestedSteps;
      }
      setContourMeta((prev) => {
        if (
          Math.abs(prev.minV - rMin) < 1e-9 &&
          Math.abs(prev.maxV - rMax) < 1e-9 &&
          Math.abs(prev.step - activeStep) < 1e-9 &&
          prev.count === levels.length
        ) {
          return prev;
        }
        return { minV: rMin, maxV: rMax, step: activeStep, count: levels.length, suggested, activeLevels: levels };
      });

      const contours = computeContours(mappedGrid, drawRows, drawCols, levels);
      const sx = plotW / Math.max(drawCols - 1, 1);
      const sy = plotH / Math.max(drawRows - 1, 1);
      const strokeBase = contourColorMode === "light" ? "rgba(255, 255, 255, 0.85)" : "rgba(15, 23, 42, 0.78)";
      const labelFill = contourColorMode === "light" ? "rgba(15, 23, 42, 0.96)" : "rgba(255, 255, 255, 0.96)";
      const labelHalo = contourColorMode === "light" ? "rgba(255, 255, 255, 0.88)" : "rgba(15, 23, 42, 0.84)";
      const placedLabels: [number, number][] = [];

      ctx.save();
      ctx.beginPath();
      ctx.rect(padL, padT, plotW, plotH);
      ctx.clip();
      for (const lvl of contours) {
        const isZero = Math.abs(lvl.level) < Math.max(1e-12, activeStep * 1e-6);
        const isNeg = lvl.level < -Math.max(1e-12, activeStep * 1e-6);
        ctx.strokeStyle = strokeBase;
        ctx.lineWidth = isZero ? 1.55 : 0.95;
        ctx.setLineDash(contourDashNeg && isNeg ? [4, 3] : []);
        ctx.beginPath();
        for (const seg of lvl.segments) {
          ctx.moveTo(padL + seg.x0 * sx, padT + seg.y0 * sy);
          ctx.lineTo(padL + seg.x1 * sx, padT + seg.y1 * sy);
        }
        ctx.stroke();

        // Pick interior segment closest to center of plot and prevent overlapping labels
        if (contourShowLabels && lvl.segments.length >= 2) {
          const cx = padL + plotW * 0.5;
          const cy = padT + plotH * 0.5;
          let bestPt: [number, number] | null = null;
          let bestScore = Infinity;
          const stepSample = Math.max(1, Math.floor(lvl.segments.length / 24));
          for (let i = 0; i < lvl.segments.length; i += stepSample) {
            const seg = lvl.segments[i];
            const px = padL + ((seg.x0 + seg.x1) * 0.5) * sx;
            const py = padT + ((seg.y0 + seg.y1) * 0.5) * sy;
            if (px < padL + 22 || px > padL + plotW - 22 || py < padT + 14 || py > padT + plotH - 14) continue;
            const collides = placedLabels.some(([ox, oy]) => Math.hypot(px - ox, py - oy) < 30);
            if (collides) continue;
            const score = Math.hypot(px - cx, py - cy);
            if (score < bestScore) {
              bestScore = score;
              bestPt = [px, py];
            }
          }
          if (bestPt) {
            placedLabels.push(bestPt);
            const lbl = formatContourLabel(lvl.level, activeStep);
            ctx.setLineDash([]);
            ctx.font = isZero ? "bold 9.5px system-ui, sans-serif" : "600 9px system-ui, sans-serif";
            ctx.textAlign = "center";
            ctx.textBaseline = "middle";
            ctx.lineWidth = 2.8;
            ctx.lineJoin = "round";
            ctx.strokeStyle = labelHalo;
            ctx.strokeText(lbl, bestPt[0], bestPt[1]);
            ctx.fillStyle = labelFill;
            ctx.fillText(lbl, bestPt[0], bestPt[1]);
          }
        }
      }
      ctx.setLineDash([]);
      ctx.restore();
    }

    // OMZ (20 / 60 µmol/kg) oxygen minimum zone reference contours
    if (showOmzLines && isOxygenVar) {
      const omzContours = computeContours(mappedGrid, drawRows, drawCols, [20, 60]);
      const sxO = plotW / Math.max(drawCols - 1, 1);
      const syO = plotH / Math.max(drawRows - 1, 1);
      ctx.save();
      ctx.beginPath();
      ctx.rect(padL, padT, plotW, plotH);
      ctx.clip();
      for (const lvl of omzContours) {
        ctx.strokeStyle = lvl.level <= 25 ? "rgba(244, 63, 94, 0.95)" : "rgba(251, 191, 36, 0.95)";
        ctx.lineWidth = lvl.level <= 25 ? 1.8 : 1.4;
        ctx.setLineDash(lvl.level <= 25 ? [] : [5, 3]);
        ctx.beginPath();
        for (const seg of lvl.segments) {
          ctx.moveTo(padL + seg.x0 * sxO, padT + seg.y0 * syO);
          ctx.lineTo(padL + seg.x1 * sxO, padT + seg.y1 * syO);
        }
        ctx.stroke();
      }
      ctx.setLineDash([]);
      ctx.restore();
    }

    // σ₀ isopycnal reference contours & MLD dashed curve (from companion T & S)
    // Uses zIndexToDisplayFrac so overlays stay locked to index / linear / log depth axes
    if ((showSigma0 || showMldLine) && sigmaGrid && crossSectionAxis !== "z" && crossSectionAxis !== "transect") {
      const { data: sd, rows: sr, cols: sc } = sigmaGrid;
      const sxS = plotW / Math.max(sc - 1, 1);
      const mapRowY = (rIdx: number) => {
        const f = zIndexToDisplayFrac(
          rIdx,
          zMetrics.arr,
          effectiveDepthMode,
          zMetrics.zMin,
          zMetrics.zMax,
          zMetrics.zLogMin,
          zMetrics.zLogMax
        );
        return shouldInvertVert ? padT + f * plotH : padT + (1 - f) * plotH;
      };
      ctx.save();
      ctx.beginPath();
      ctx.rect(padL, padT, plotW, plotH);
      ctx.clip();
      if (showSigma0) {
        const sigLevels = [22, 23, 24, 24.5, 25, 25.5, 26, 26.5, 27, 27.5, 27.8];
        const sigContours = computeContours(sd, sr, sc, sigLevels);
        ctx.strokeStyle = "rgba(255, 255, 255, 0.85)";
        ctx.lineWidth = 1.15;
        ctx.setLineDash([]);
        for (const lvl of sigContours) {
          ctx.beginPath();
          for (const seg of lvl.segments) {
            ctx.moveTo(padL + seg.x0 * sxS, mapRowY(seg.y0));
            ctx.lineTo(padL + seg.x1 * sxS, mapRowY(seg.y1));
          }
          ctx.stroke();
          if (lvl.segments.length >= 2) {
            const mid = lvl.segments[Math.floor(lvl.segments.length / 2)];
            const lx = padL + ((mid.x0 + mid.x1) * 0.5) * sxS;
            const ly = mapRowY((mid.y0 + mid.y1) * 0.5);
            ctx.font = "600 9px system-ui, sans-serif";
            ctx.strokeStyle = "rgba(15, 23, 42, 0.85)";
            ctx.lineWidth = 2.6;
            ctx.strokeText(`σ₀ ${lvl.level}`, lx, ly);
            ctx.fillStyle = "#ffffff";
            ctx.fillText(`σ₀ ${lvl.level}`, lx, ly);
            ctx.strokeStyle = "rgba(255, 255, 255, 0.85)";
            ctx.lineWidth = 1.15;
          }
        }
      }
      if (showMldLine && mldCurve && mldCurve.length === sc) {
        ctx.strokeStyle = "#fbbf24";
        ctx.lineWidth = 1.8;
        ctx.setLineDash([6, 3]);
        ctx.beginPath();
        let pen = false;
        for (let c = 0; c < sc; c++) {
          const rVal = mldCurve[c];
          if (rVal === null) { pen = false; continue; }
          const px = padL + c * sxS;
          const py = mapRowY(rVal);
          if (!pen) { ctx.moveTo(px, py); pen = true; } else { ctx.lineTo(px, py); }
        }
        ctx.stroke();
        ctx.setLineDash([]);
      }
      ctx.restore();
    }

    // Plot border frame
    ctx.strokeStyle = cFrame;
    ctx.lineWidth = 1;
    ctx.strokeRect(padL, padT, plotW, plotH);

    // Title (beautified chemical formulas & units)
    ctx.fillStyle = cTitle;
    ctx.font = "600 13px system-ui, -apple-system, sans-serif";
    ctx.textAlign = "center";
    const prettyVar = beautifyScientificText(variable ?? "Var");
    let titleText: string;
    if (crossSectionAxis === "transect" && transectPoints.length >= 2) {
      const a = transectPoints[0];
      const b = transectPoints[1];
      titleText = `${prettyVar} — A(${fmtGeo(a.lon, a.lat)}) → B(${fmtGeo(b.lon, b.lat)})`;
    } else {
      const axisTitle = crossSectionAxis === "y"
        ? (isDepthVol ? (zh ? "沿纬线剖面" : "Zonal") : (zh ? "沿纬线时间剖面" : "Zonal Hovmöller"))
        : crossSectionAxis === "z"
          ? (zh ? "水平深度切片" : "Depth Layer")
          : (isDepthVol ? (zh ? "沿经线剖面" : "Meridional") : (zh ? "沿经线时间剖面" : "Merid. Hovmöller"));
      titleText = `${prettyVar} — ${axisTitle} (${fixedDimName} = ${fixedCoordLabel})`;
    }
    ctx.fillText(titleText, padL + plotW / 2, 22);

    // Horizontal ticks
    const hTicks = 5;
    ctx.font = "11px system-ui, -apple-system, sans-serif";
    ctx.fillStyle = cTick;
    ctx.textAlign = "center";
    for (let i = 0; i < hTicks; i++) {
      const f = i / (hTicks - 1);
      const x = padL + f * plotW;
      const idx = Math.round(f * (section.cols - 1));
      const label =
        crossSectionAxis === "transect" && section.path
          ? `${section.path[idx].distKm.toFixed(0)}`
          : fmtCleanTick(horizArray?.[idx], horizUnit);
      ctx.beginPath();
      ctx.moveTo(x, padT + plotH);
      ctx.lineTo(x, padT + plotH + 4);
      ctx.stroke();
      ctx.fillText(label, x, padT + plotH + 17);
    }
    ctx.fillStyle = cAxis;
    ctx.font = "500 11.5px system-ui, -apple-system, sans-serif";
    ctx.fillText(
      `${horizName ?? ""}${horizUnit && !(horizUnit.toLowerCase().includes("deg")) ? ` [${horizUnit}]` : ""}`,
      padL + plotW / 2,
      cssH - 10
    );

    // Vertical ticks obeying chosen scale mode (or latitude north-up for horizontal depth layers)
    const vTicks = 5;
    ctx.textAlign = "right";
    ctx.font = "11px system-ui, -apple-system, sans-serif";
    ctx.fillStyle = cTick;
    for (let i = 0; i < vTicks; i++) {
      const f = i / (vTicks - 1);
      const y = padT + f * plotH;
      let label: string;
      if (isHorizSlice) {
        const srcIdx = Math.min(
          section.rows - 1,
          Math.max(0, Math.round((yAsc ? 1 - f : f) * (section.rows - 1)))
        );
        label = fmtCleanTick(alignedY?.[srcIdx], vertUnit);
      } else {
        const vf = shouldInvertVert ? f : 1 - f;
        let zLabelVal: number;
        if (effectiveDepthMode === "index") {
          const z = Math.min(section.rows - 1, Math.max(0, Math.round(vf * (section.rows - 1))));
          zLabelVal = zMetrics.arr[z];
        } else if (effectiveDepthMode === "log") {
          zLabelVal = Math.pow(10, zMetrics.zLogMin + vf * (zMetrics.zLogMax - zMetrics.zLogMin));
        } else {
          zLabelVal = zMetrics.zMin + vf * (zMetrics.zMax - zMetrics.zMin);
        }
        label = fmtCleanTick(zLabelVal, vertUnit);
      }
      ctx.beginPath();
      ctx.moveTo(padL - 4, y);
      ctx.lineTo(padL, y);
      ctx.stroke();
      ctx.fillText(label, padL - 8, y + 4);
    }
    ctx.save();
    ctx.translate(14, padT + plotH / 2);
    ctx.rotate(-Math.PI / 2);
    ctx.textAlign = "center";
    ctx.fillStyle = cAxis;
    ctx.font = "500 11.5px system-ui, -apple-system, sans-serif";
    const scaleTag = !isHorizSlice && isDepthVol && effectiveDepthMode === "log" ? " (log)" : "";
    const cleanVertUnit =
      vertUnit && !vertUnit.toLowerCase().includes("since") && !vertUnit.toLowerCase().includes("deg")
        ? ` [${vertUnit}]`
        : "";
    ctx.fillText(`${vertName}${cleanVertUnit}${scaleTag}`, 0, 0);
    ctx.restore();

    // Right vertical colorbar
    const cbX = padL + plotW + 14;
    const cbW = 14;
    for (let py = 0; py < plotH; py++) {
      const f = 1 - py / Math.max(plotH - 1, 1);
      const [r, g, b] = sampleColormap(Math.max(0, Math.min(0.995, f)), colormap);
      ctx.fillStyle = `rgb(${Math.round(r * 255)},${Math.round(g * 255)},${Math.round(b * 255)})`;
      ctx.fillRect(cbX, padT + py, cbW, 1.5);
    }
    ctx.strokeStyle = cFrame;
    ctx.lineWidth = 0.9;
    ctx.strokeRect(cbX, padT, cbW, plotH);
    ctx.textAlign = "left";
    ctx.fillStyle = cTick;
    ctx.font = "10.5px system-ui, -apple-system, sans-serif";
    const niceCbTicks = computeNiceLinearTicks(cbMin, cbMax, 5);
    for (const tk of niceCbTicks) {
      const ty = padT + (1 - tk.frac) * plotH;
      ctx.beginPath();
      ctx.moveTo(cbX + cbW, ty);
      ctx.lineTo(cbX + cbW + 3, ty);
      ctx.stroke();
      ctx.fillText(tk.label, cbX + cbW + 5, ty + 3.5);
    }
    const dispUnitStr = formatConvertedUnit(units?.[0], unitConversion);
    if (dispUnitStr) {
      ctx.fillStyle = cSub;
      ctx.font = "10px system-ui, -apple-system, sans-serif";
      ctx.textAlign = "center";
      ctx.fillText(beautifyScientificText(dispUnitStr), cbX + cbW / 2, padT - 6);
    }
  }, [
    section, colormap, colormapName, flipColormap, nanColor, cScale, cOffset,
    smooth, showContours, showOmzLines, showSigma0, showMldLine, sigmaGrid, mldCurve, isOxygenVar, contourMode, contourCount, contourRangeSrc, contourStepInput, contourValuesInput, contourShowLabels, contourDashNeg, contourColorMode,
    shouldInvertVert, effectiveDepthMode, zMetrics,
    crossSectionAxis, isHorizSlice, yAsc, alignedY, fixedDimName, fixedCoordLabel, horizArray, horizName, horizUnit,
    vertName, vertUnit, variable, units, zh, transectPoints, isDepthVol, depthInterpMode, isLightTheme, unitConversion,
  ]);

  const handleMouseMove = (e: React.MouseEvent<HTMLCanvasElement>) => {
    const canvas = canvasRef.current;
    if (!canvas || !section) return;
    const rect = canvas.getBoundingClientRect();
    const cx = ((e.clientX - rect.left) / rect.width) * cssW;
    const cy = ((e.clientY - rect.top) / rect.height) * cssH;
    if (cx < padL || cx > padL + plotW || cy < padT || cy > padT + plotH) {
      setHoverInfo(null);
      usePlotStore.getState().setHoverCoord(null);
      return;
    }
    const fx = (cx - padL) / plotW;
    const fy = (cy - padT) / plotH;
    const col = Math.min(section.cols - 1, Math.max(0, Math.round(fx * (section.cols - 1))));
    const hLabel =
      crossSectionAxis === "transect" && section.path
        ? `${section.path[col].distKm.toFixed(0)} km`
        : fmtCoordWithUnit(horizArray?.[col], horizUnit);
    if (isHorizSlice) {
      const rowIdx = Math.min(section.rows - 1, Math.max(0, Math.round((yAsc ? 1 - fy : fy) * (section.rows - 1))));
      const physVal = section.values[rowIdx * section.cols + col];
      const dispUnit = formatConvertedUnit(units?.[0], unitConversion);
      const realVal = Number.isNaN(physVal)
        ? "NaN"
        : `${physVal.toFixed(Math.abs(physVal) >= 100 ? 2 : 3)}${dispUnit ? ` ${dispUnit}` : ""}`;
      setHoverInfo({
        hLabel,
        vLabel: fmtCoordWithUnit(alignedY?.[rowIdx], vertUnit),
        val: realVal,
      });
      usePlotStore.getState().setHoverCoord({
        axis: "z",
        fracX: fx,
        fracY: yAsc ? 1 - fy : fy,
        fracZ: sliceZPos,
      });
      return;
    }
    const vf = shouldInvertVert ? fy : 1 - fy;
    const fz = fracToZIndex(vf, zMetrics.arr, effectiveDepthMode, zMetrics.zMin, zMetrics.zMax, zMetrics.zLogMin, zMetrics.zLogMax);
    const z = Math.min(section.rows - 1, Math.max(0, Math.round(fz)));
    const physVal = section.values[z * section.cols + col];
    const dispUnit = formatConvertedUnit(units?.[0], unitConversion);
    const realVal = Number.isNaN(physVal)
      ? "NaN"
      : `${physVal.toFixed(Math.abs(physVal) >= 100 ? 2 : 3)}${dispUnit ? ` ${dispUnit}` : ""}`;
    setHoverInfo({
      hLabel,
      vLabel: fmtCoordWithUnit(Number(zMetrics.arr[z]), vertUnit),
      val: realVal,
    });
    if (crossSectionAxis === "y" || crossSectionAxis === "x") {
      usePlotStore.getState().setHoverCoord({
        axis: crossSectionAxis,
        fracX: crossSectionAxis === "y" ? fx : sliceXPos,
        fracY: crossSectionAxis === "x" ? fx : sliceYPos,
        fracZ: z / Math.max(1, section.rows - 1),
      });
    }
  };

  // Helper: ensure switching to lat/lon/depth cross-section always returns to 3D Volume mode
  const switchToVolSection = (axis: "x" | "y" | "z") => {
    const ps = usePlotStore.getState();
    ps.setTransectMode(false);
    if (ps.plotType !== "volume") {
      ps.setPlotType("volume");
      ps.setUseOrtho(false);
    }
    selectCrossSectionAxis(axis);
  };

  // Snap user-typed coordinate value (supports 120, -120, 120W, 60E, 30N, 45S, 500m) to nearest aligned grid index
  const commitCoordInput = () => {
    if (coordCommittedRef.current) return;
    coordCommittedRef.current = true;
    setEditingCoord(false);
    const num = parseUserCoordInput(coordInputVal);
    if (!Number.isFinite(num) || !fixedCoordArr || fixedCoordArr.length < 2) return;
    let bestIdx = 0;
    let bestDist = Infinity;
    for (let i = 0; i < fixedCoordArr.length; i++) {
      const v = Number(fixedCoordArr[i]);
      let d = Math.abs(v - num);
      // Handle 0..360 vs -180..180 longitude wrap cleanly
      if (crossSectionAxis === "x") {
        const wrappedD = Math.abs((((v - num + 540) % 360) + 360) % 360 - 180);
        if (wrappedD < d) d = wrappedD;
      }
      if (d < bestDist) {
        bestDist = d;
        bestIdx = i;
      }
    }
    const nextPos = fixedCoordArr.length > 1 ? bestIdx / (fixedCoordArr.length - 1) : 0;
    setPos(nextPos);
  };

  const handleExportPNG = () => {
    const canvas = canvasRef.current;
    if (!canvas || !section) return;
    const dpr = Math.min(Math.max(window.devicePixelRatio || 1, 2), 3);
    const out = document.createElement("canvas");
    out.width = cssW * dpr;
    out.height = cssH * dpr;
    const ctx = out.getContext("2d");
    if (!ctx) return;

    // Always export Cross-Section PNG with a crisp pure-white archival background
    const cBg = "#ffffff";
    const cFrame = "rgba(15, 23, 42, 0.45)";
    const cTitle = "#0f172a";
    const cAxis = "#1e293b";
    const cTick = "#334155";
    const cSub = "#475569";

    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.fillStyle = cBg;
    ctx.fillRect(0, 0, cssW, cssH);

    // Draw the active plotted image interior directly from the live canvas (avoids duplicating marching-squares logic)
    // Re-tint dark frame background outside plot area cleanly to pure white:
    const srcScaleX = canvas.width / cssW;
    const srcScaleY = canvas.height / cssH;
    ctx.drawImage(
      canvas,
      padL * srcScaleX,
      padT * srcScaleY,
      plotW * srcScaleX,
      plotH * srcScaleY,
      padL,
      padT,
      plotW,
      plotH
    );

    // Pure white border & crisp dark journal title/axes/ticks/colorbar
    ctx.strokeStyle = cFrame;
    ctx.lineWidth = 1.0;
    ctx.strokeRect(padL, padT, plotW, plotH);

    ctx.fillStyle = cTitle;
    ctx.font = "600 13px system-ui, -apple-system, sans-serif";
    ctx.textAlign = "center";
    const niceVar = beautifyScientificText(variable ?? "");
    const titleStr =
      crossSectionAxis === "transect"
        ? `${niceVar} — ${zh ? "A→B 大圆断面" : "A→B Transect"}`
        : crossSectionAxis === "y"
          ? `${niceVar} — ${zh ? "沿纬线剖面" : "Zonal Section"} (${fixedDimName} = ${fixedCoordLabel})`
          : crossSectionAxis === "x"
            ? `${niceVar} — ${zh ? "沿经线剖面" : "Meridional Section"} (${fixedDimName} = ${fixedCoordLabel})`
            : `${niceVar} — ${zh ? "水平深度切片" : "Horizontal Slice"} (${fixedDimName} = ${fixedCoordLabel})`;
    ctx.fillText(titleStr, padL + plotW / 2, 22);

    // X ticks
    const xTicks = 5;
    ctx.strokeStyle = cFrame;
    ctx.fillStyle = cTick;
    ctx.font = "10.5px system-ui, -apple-system, sans-serif";
    ctx.textAlign = "center";
    for (let i = 0; i <= xTicks; i++) {
      const f = i / xTicks;
      const x = padL + f * plotW;
      const cIdx = Math.min(section.cols - 1, Math.max(0, Math.round(f * (section.cols - 1))));
      const lbl =
        crossSectionAxis === "transect" && section.path
          ? `${Math.round(section.path[cIdx].distKm)}`
          : fmtCleanTick(horizArray?.[cIdx], horizUnit);
      ctx.beginPath();
      ctx.moveTo(x, padT + plotH);
      ctx.lineTo(x, padT + plotH + 4);
      ctx.stroke();
      ctx.fillText(lbl, x, padT + plotH + 16);
    }
    ctx.fillStyle = cAxis;
    ctx.font = "500 11.5px system-ui, -apple-system, sans-serif";
    ctx.fillText(
      horizUnit && !horizUnit.toLowerCase().includes("deg") ? `${horizName} [${horizUnit}]` : horizName,
      padL + plotW / 2,
      cssH - 10
    );

    // Y ticks
    const yTicks = 4;
    ctx.textAlign = "right";
    ctx.fillStyle = cTick;
    ctx.font = "10.5px system-ui, -apple-system, sans-serif";
    for (let i = 0; i <= yTicks; i++) {
      const f = i / yTicks;
      const y = padT + f * plotH;
      let lbl = "";
      if (isHorizSlice) {
        const srcIdx = Math.min(section.rows - 1, Math.max(0, Math.round((yAsc ? 1 - f : f) * (section.rows - 1))));
        lbl = fmtCleanTick(alignedY?.[srcIdx], vertUnit);
      } else {
        const vf = shouldInvertVert ? f : 1 - f;
        let zv: number;
        if (effectiveDepthMode === "index") {
          const z = Math.min(section.rows - 1, Math.max(0, Math.round(vf * (section.rows - 1))));
          zv = zMetrics.arr[z];
        } else if (effectiveDepthMode === "log") {
          zv = Math.pow(10, zMetrics.zLogMin + vf * (zMetrics.zLogMax - zMetrics.zLogMin));
        } else {
          zv = zMetrics.zMin + vf * (zMetrics.zMax - zMetrics.zMin);
        }
        lbl = fmtCleanTick(zv, vertUnit);
      }
      ctx.beginPath();
      ctx.moveTo(padL - 4, y);
      ctx.lineTo(padL, y);
      ctx.stroke();
      ctx.fillText(lbl, padL - 8, y + 4);
    }
    ctx.save();
    ctx.translate(14, padT + plotH / 2);
    ctx.rotate(-Math.PI / 2);
    ctx.textAlign = "center";
    ctx.fillStyle = cAxis;
    ctx.font = "500 11.5px system-ui, -apple-system, sans-serif";
    const scaleTag = !isHorizSlice && isDepthVol && effectiveDepthMode === "log" ? " (log)" : "";
    const cleanVertUnit =
      vertUnit && !vertUnit.toLowerCase().includes("since") && !vertUnit.toLowerCase().includes("deg")
        ? ` [${vertUnit}]`
        : "";
    ctx.fillText(`${vertName}${cleanVertUnit}${scaleTag}`, 0, 0);
    ctx.restore();

    // Right colorbar
    const span = section.rangeV / Math.max(cScale, 1e-6);
    const cbMin = section.minV - cOffset * span;
    const cbMax = cbMin + span;
    const cbX = padL + plotW + 14;
    const cbW = 14;
    for (let py = 0; py < plotH; py++) {
      const f = 1 - py / Math.max(plotH - 1, 1);
      const [r, g, b] = sampleColormap(Math.max(0, Math.min(0.995, f)), colormap);
      ctx.fillStyle = `rgb(${Math.round(r * 255)},${Math.round(g * 255)},${Math.round(b * 255)})`;
      ctx.fillRect(cbX, padT + py, cbW, 1.5);
    }
    ctx.strokeStyle = cFrame;
    ctx.lineWidth = 0.9;
    ctx.strokeRect(cbX, padT, cbW, plotH);
    ctx.textAlign = "left";
    ctx.fillStyle = cTick;
    ctx.font = "10.5px system-ui, -apple-system, sans-serif";
    for (const tk of computeNiceLinearTicks(cbMin, cbMax, 5)) {
      const ty = padT + (1 - tk.frac) * plotH;
      ctx.beginPath();
      ctx.moveTo(cbX + cbW, ty);
      ctx.lineTo(cbX + cbW + 3, ty);
      ctx.stroke();
      ctx.fillText(tk.label, cbX + cbW + 5, ty + 3.5);
    }
    const dispUnitStr = formatConvertedUnit(units?.[0], unitConversion);
    if (dispUnitStr) {
      ctx.fillStyle = cSub;
      ctx.font = "10px system-ui, -apple-system, sans-serif";
      ctx.textAlign = "center";
      ctx.fillText(beautifyScientificText(dispUnitStr), cbX + cbW / 2, padT - 6);
    }

    const link = document.createElement("a");
    link.download = `${variable ?? "section"}_${crossSectionAxis}_${crossSectionAxis === "transect" ? "AB" : sliceIndex}.png`;
    link.href = out.toDataURL("image/png");
    link.click();
  };

  // Drag handlers
  const onHeaderPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if ((e.target as HTMLElement).closest("button")) return;
    const el = panelRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    dragRef.current = {
      startX: e.clientX,
      startY: e.clientY,
      origX: rect.left,
      origY: rect.top,
    };
    e.currentTarget.setPointerCapture(e.pointerId);
  };
  const onHeaderPointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    const d = dragRef.current;
    if (!d) return;
    const maxX = Math.max(0, window.innerWidth - 160);
    const maxY = Math.max(0, window.innerHeight - 100);
    const nx = Math.max(0, Math.min(maxX, d.origX + (e.clientX - d.startX)));
    const ny = Math.max(0, Math.min(maxY, d.origY + (e.clientY - d.startY)));
    setPanelPos({ x: nx, y: ny });
  };
  const onHeaderPointerUp = (e: React.PointerEvent<HTMLDivElement>) => {
    if (dragRef.current) {
      dragRef.current = null;
      e.currentTarget.releasePointerCapture(e.pointerId);
    }
  };

  // Corner resize handlers (top-left when docked bottom-right, bottom-right when freely dragged)
  const onResizePointerDown = (fromLeft: boolean) => (e: React.PointerEvent<HTMLDivElement>) => {
    e.stopPropagation();
    resizeRef.current = { startX: e.clientX, origW: panelWidth, fromLeft };
    e.currentTarget.setPointerCapture(e.pointerId);
  };
  const onResizePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    const r = resizeRef.current;
    if (!r) return;
    const dx = e.clientX - r.startX;
    const maxW = r.fromLeft ? window.innerWidth - 96 : window.innerWidth - 32;
    const nextW = Math.max(400, Math.min(maxW, r.fromLeft ? r.origW - dx : r.origW + dx));
    setPanelWidth(nextW);
  };
  const onResizePointerUp = (e: React.PointerEvent<HTMLDivElement>) => {
    if (resizeRef.current) {
      resizeRef.current = null;
      e.currentTarget.releasePointerCapture(e.pointerId);
    }
  };

  if (!showCrossSection || !is3D) return null;

  const stylePos: React.CSSProperties = panelPos
    ? { left: panelPos.x, top: panelPos.y, width: `min(${panelWidth}px, calc(100vw - 32px))` }
    : { bottom: 60, right: 76, width: `min(${panelWidth}px, calc(100vw - 96px))` };

  return (
    <div
      ref={panelRef}
      className="fixed z-[60] rounded-2xl border border-border/60 bg-popover/88 backdrop-blur-2xl shadow-2xl p-3 text-popover-foreground select-none animate-in fade-in duration-150"
      style={stylePos}
    >
      {/* Draggable Apple-style segmented toolbar (double-click to re-dock bottom-right) */}
      <div
        className="flex items-center justify-between gap-1.5 mb-2.5 cursor-move flex-wrap sm:flex-nowrap"
        onPointerDown={onHeaderPointerDown}
        onPointerMove={onHeaderPointerMove}
        onPointerUp={onHeaderPointerUp}
        onDoubleClick={() => setPanelPos(null)}
        title={zh ? "拖拽移动；双击停靠右下角" : "Drag to move; double-click to dock bottom-right"}
      >
        <div className="flex flex-wrap items-center gap-1 min-w-0 flex-1">
          <GripHorizontal className="size-3.5 text-muted-foreground mr-0.5 shrink-0" />
          {/* Axis mode group */}
          <div className="inline-flex items-center rounded-lg bg-muted/70 p-0.5 text-[11px]">
            <button
              type="button"
              onClick={() => switchToVolSection("y")}
              className={`px-2 py-0.5 rounded-md font-medium cursor-pointer transition-all ${
                crossSectionAxis === "y" ? "bg-background text-foreground shadow-sm" : "text-muted-foreground hover:text-foreground"
              }`}
            >
              {zh ? "纬线" : "Zonal"}
            </button>
            <button
              type="button"
              onClick={() => switchToVolSection("x")}
              className={`px-2 py-0.5 rounded-md font-medium cursor-pointer transition-all ${
                crossSectionAxis === "x" ? "bg-background text-foreground shadow-sm" : "text-muted-foreground hover:text-foreground"
              }`}
            >
              {zh ? "经线" : "Merid."}
            </button>
            {isDepthVol && (
              <button
                type="button"
                onClick={() => switchToVolSection("z")}
                title={zh ? "固定深度层绘制水平分布图（联动 3D 蓝色 Z 切片面）" : "Horizontal depth-layer slice (linked to 3D Z plane)"}
                className={`px-2 py-0.5 rounded-md font-medium cursor-pointer transition-all ${
                  crossSectionAxis === "z" ? "bg-background text-foreground shadow-sm" : "text-muted-foreground hover:text-foreground"
                }`}
              >
                {zh ? "深度" : "Depth"}
              </button>
            )}
            <button
              type="button"
              onClick={() => {
                selectCrossSectionAxis("transect");
                if (transectPoints.length >= 2) {
                  setTransectMode(false);
                } else {
                  setTransectMode(true);
                  const ps = usePlotStore.getState();
                  if (ps.plotType === "volume" || ps.plotType === "point-cloud") {
                    ps.setPlotType("flat");
                    ps.setUseOrtho(true);
                  }
                }
              }}
              title={zh ? "在地球或平面地图上点选 A、B 两点绘制任意大圆断面" : "Pick points A & B on map for great-circle transect"}
              className={`px-2 py-0.5 rounded-md font-medium cursor-pointer transition-all ${
                crossSectionAxis === "transect" || transectMode ? "bg-background text-foreground shadow-sm" : "text-muted-foreground hover:text-foreground"
              }`}
            >
              {zh ? "A→B" : "A→B"}
            </button>
          </div>

          {!isHorizSlice && isDepthVol && (
            <>
              <span className="w-px h-4 bg-border/80" />

              {/* Depth scale group (depth axis ONLY — never shown on time axis!) */}
              <div className="inline-flex items-center rounded-lg bg-muted/70 p-0.5 text-[10.5px]">
                {(["index", "linear", "log"] as DepthScaleMode[]).map((m) => (
                  <button
                    key={m}
                    type="button"
                    onClick={() => setDepthMode(m)}
                    title={
                      m === "index"
                        ? (zh ? "按层索引等距" : "Uniform index spacing")
                        : m === "linear"
                          ? (zh ? "按真实物理深度比例" : "True linear depth")
                          : (zh ? "对数深度（放大表层跃层）" : "Logarithmic depth")
                    }
                    className={`px-1.5 py-0.5 rounded-md font-medium cursor-pointer transition-all ${
                      effectiveDepthMode === m ? "bg-background text-foreground shadow-sm" : "text-muted-foreground hover:text-foreground"
                    }`}
                  >
                    {m === "index" ? (zh ? "索引" : "Idx") : m === "linear" ? (zh ? "真实" : "Lin") : (zh ? "对数" : "Log")}
                  </button>
                ))}
              </div>

              {/* Depth-only vertical interpolation group */}
              {isDepthVol && (
                <div className="inline-flex items-center rounded-lg bg-muted/70 p-0.5 text-[10.5px]">
                  {(["none", "linear", "pchip"] as const).map((m) => (
                    <button
                      key={m}
                      type="button"
                      onClick={() => setDepthInterpMode(m)}
                      title={
                        m === "none"
                          ? (zh ? "原始离散深度层" : "Raw discrete layers")
                          : m === "linear"
                            ? (zh ? "深度维线性插值（零过冲）" : "Linear depth interpolation")
                            : (zh ? "PCHIP 保形三次插值（C¹ 平滑、零过冲、无负氧）" : "Monotone PCHIP interpolation (zero overshoot)")
                      }
                      className={`px-1.5 py-0.5 rounded-md font-medium cursor-pointer transition-all ${
                        depthInterpMode === m ? "bg-background text-foreground shadow-sm" : "text-muted-foreground hover:text-foreground"
                      }`}
                    >
                      {m === "none" ? (zh ? "原层" : "Raw") : m === "linear" ? (zh ? "线性" : "Lin") : "PCHIP"}
                    </button>
                  ))}
                </div>
              )}
            </>
          )}

          <span className="w-px h-4 bg-border/80" />

          {/* Decluttered options popover (smoothing + physical reference overlays) */}
          <div className="inline-flex items-center gap-1">
            {(isDepthVol || isOxygenVar || (companionTS.tName && companionTS.sName && crossSectionAxis !== "z" && crossSectionAxis !== "transect")) && (
              <Popover>
                <PopoverTrigger asChild>
                  <button
                    type="button"
                    title={zh ? "显示与物理参考线选项（平滑 / OMZ / σ₀ / MLD）" : "Display & reference overlays"}
                    className={`h-6 px-2 rounded-md text-[10.5px] font-medium border cursor-pointer transition-all inline-flex items-center gap-1 ${
                      (showOmzLines || showSigma0 || showMldLine || (isDepthVol && smooth))
                        ? "bg-primary/12 text-primary border-primary/30"
                        : "bg-transparent text-muted-foreground border-border/70 hover:text-foreground"
                    }`}
                  >
                    <SlidersHorizontal className="size-3" />
                    <span>{zh ? "选项" : "Opts"}</span>
                  </button>
                </PopoverTrigger>
                <PopoverContent
                  align="end"
                  sideOffset={6}
                  className="w-[216px] p-2.5 rounded-xl border border-border bg-popover/95 backdrop-blur-xl text-popover-foreground shadow-2xl space-y-1.5 text-[11px] z-[80]"
                >
                  {isDepthVol && (
                    <button
                      type="button"
                      onClick={() => setSmooth((s) => !s)}
                      className={`w-full h-7 px-2.5 rounded-lg flex items-center justify-between cursor-pointer transition-colors ${smooth ? "bg-primary/15 text-primary" : "hover:bg-muted/60 text-foreground"}`}
                    >
                      <span>{zh ? "二维平滑抗锯齿" : "2D Smoothing"}</span>
                      <span className="font-mono text-[10px]">{smooth ? "ON" : "OFF"}</span>
                    </button>
                  )}
                  {isOxygenVar && (
                    <button
                      type="button"
                      onClick={() => setShowOmzLines((s) => !s)}
                      className={`w-full h-7 px-2.5 rounded-lg flex items-center justify-between cursor-pointer transition-colors ${showOmzLines ? "bg-rose-500/18 text-rose-300" : "hover:bg-muted/60 text-foreground"}`}
                    >
                      <span>{zh ? "OMZ 阈值线 (20/60)" : "OMZ Lines (20/60)"}</span>
                      <span className="font-mono text-[10px]">{showOmzLines ? "ON" : "OFF"}</span>
                    </button>
                  )}
                  {companionTS.tName && companionTS.sName && crossSectionAxis !== "z" && crossSectionAxis !== "transect" && (
                    <>
                      <button
                        type="button"
                        onClick={() => setShowSigma0((s) => !s)}
                        className={`w-full h-7 px-2.5 rounded-lg flex items-center justify-between cursor-pointer transition-colors ${showSigma0 ? "bg-sky-500/18 text-sky-300" : "hover:bg-muted/60 text-foreground"}`}
                      >
                        <span>{zh ? "σ₀ 等密线 (T/S)" : "σ₀ Isopycnals"}</span>
                        <span className="font-mono text-[10px]">{showSigma0 ? "ON" : "OFF"}</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => setShowMldLine((s) => !s)}
                        className={`w-full h-7 px-2.5 rounded-lg flex items-center justify-between cursor-pointer transition-colors ${showMldLine ? "bg-amber-500/18 text-amber-300" : "hover:bg-muted/60 text-foreground"}`}
                      >
                        <span>{zh ? "MLD 混合层深度" : "MLD Depth"}</span>
                        <span className="font-mono text-[10px]">{showMldLine ? "ON" : "OFF"}</span>
                      </button>
                    </>
                  )}
                </PopoverContent>
              </Popover>
            )}
            <div className="inline-flex items-center">
              <button
                type="button"
                onClick={() => setShowContours((s) => !s)}
                className={`h-6 px-2 text-[10.5px] font-medium border cursor-pointer transition-all ${
                  showContours
                    ? "rounded-l-md bg-primary/10 text-primary border-primary/25 border-r-0"
                    : "rounded-md bg-transparent text-muted-foreground border-border/70 hover:text-foreground"
                }`}
              >
                {zh ? "等值线" : "Contour"}
              </button>
              {showContours && (
                <Popover>
                  <PopoverTrigger asChild>
                    <button
                      type="button"
                      title={zh ? "等值线设置（自动适配/自定义间距/阈值）" : "Contour settings (auto/step/values)"}
                      className="h-6 px-1.5 rounded-r-md border border-primary/25 bg-primary/10 text-primary hover:bg-primary/20 cursor-pointer transition-all inline-flex items-center"
                    >
                      <SlidersHorizontal className="size-3" />
                    </button>
                  </PopoverTrigger>
                  <PopoverContent
                    align="end"
                    sideOffset={6}
                    className="w-[272px] p-3 rounded-xl border border-border bg-popover text-popover-foreground shadow-2xl space-y-2.5 text-[11px] z-[80]"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-semibold text-xs">{zh ? "等值线设置" : "Contour Settings"}</span>
                      <span className="text-[10px] font-mono text-muted-foreground tabular-nums">
                        {contourMeta.count > 0
                          ? (zh ? `步长 ${formatContourLabel(contourMeta.step, contourMeta.step)} · ${contourMeta.count} 条` : `step ${formatContourLabel(contourMeta.step, contourMeta.step)} · ${contourMeta.count}`)
                          : (zh ? "无有效线" : "No lines")}
                      </span>
                    </div>

                    {/* Current active range readout */}
                    {contourMeta.maxV > contourMeta.minV && (
                      <div className="text-[10px] font-mono text-muted-foreground bg-muted/50 rounded-md px-2 py-1 tabular-nums flex justify-between">
                        <span>{contourRangeSrc === "slice" ? (zh ? "当前剖面" : "Slice") : (zh ? "全局色标" : "Colorbar")}</span>
                        <span>{formatContourLabel(contourMeta.minV, contourMeta.step)} ~ {formatContourLabel(contourMeta.maxV, contourMeta.step)}</span>
                      </div>
                    )}

                    {/* Mode switch */}
                    <div className="grid grid-cols-3 gap-0.5 rounded-lg bg-muted/60 p-0.5">
                      {([
                        ["auto", zh ? "自动" : "Auto"],
                        ["step", zh ? "自定义间距" : "Step"],
                        ["values", zh ? "自定义值" : "Values"],
                      ] as const).map(([m, lbl]) => (
                        <button
                          key={m}
                          type="button"
                          onClick={() => setContourMode(m)}
                          className={`h-6 rounded-md font-medium cursor-pointer transition-all ${
                            contourMode === m ? "bg-background text-foreground shadow-sm" : "text-muted-foreground hover:text-foreground"
                          }`}
                        >
                          {lbl}
                        </button>
                      ))}
                    </div>

                    {contourMode === "auto" && (
                      <div className="space-y-2">
                        <div className="flex items-center justify-between gap-1.5">
                          <span className="text-muted-foreground shrink-0">{zh ? "密度" : "Density"}</span>
                          <div className="grid grid-cols-3 gap-1 flex-1">
                            {([
                              [5, zh ? "稀疏" : "Sparse"],
                              [8, zh ? "标准" : "Normal"],
                              [14, zh ? "密集" : "Dense"],
                            ] as const).map(([cnt, lbl]) => (
                              <button
                                key={cnt}
                                type="button"
                                onClick={() => setContourCount(cnt)}
                                className={`h-6 rounded-md border text-[10.5px] font-medium cursor-pointer transition-all ${
                                  contourCount === cnt
                                    ? "bg-primary text-primary-foreground border-primary"
                                    : "border-border/70 text-muted-foreground hover:text-foreground"
                                }`}
                              >
                                {lbl}
                              </button>
                            ))}
                          </div>
                        </div>
                        <div className="flex items-center justify-between gap-1.5">
                          <span className="text-muted-foreground shrink-0">{zh ? "范围" : "Range"}</span>
                          <div className="grid grid-cols-2 gap-1 flex-1">
                            {([
                              ["slice", zh ? "当前剖面" : "Slice"],
                              ["colorbar", zh ? "全局色标" : "Colorbar"],
                            ] as const).map(([src, lbl]) => (
                              <button
                                key={src}
                                type="button"
                                onClick={() => setContourRangeSrc(src)}
                                className={`h-6 rounded-md border text-[10.5px] font-medium cursor-pointer transition-all ${
                                  contourRangeSrc === src
                                    ? "bg-primary/15 text-primary border-primary/40"
                                    : "border-border/70 text-muted-foreground hover:text-foreground"
                                }`}
                              >
                                {lbl}
                              </button>
                            ))}
                          </div>
                        </div>
                      </div>
                    )}

                    {contourMode === "step" && (
                      <div className="space-y-1.5">
                        <div className="flex items-center gap-1.5">
                          <span className="text-muted-foreground shrink-0">{zh ? "间距" : "Interval"}</span>
                          <input
                            type="number"
                            step="any"
                            min="0"
                            placeholder={contourMeta.suggested[1] ? String(contourMeta.suggested[1]) : "10"}
                            value={contourStepInput}
                            onChange={(e) => setContourStepInput(e.target.value)}
                            className="flex-1 h-7 rounded-md bg-background border border-input px-2 text-xs font-mono text-foreground focus:outline-none focus:ring-1 focus:ring-ring"
                          />
                        </div>
                        {contourMeta.suggested.length > 0 && (
                          <div className="flex items-center gap-1 flex-wrap">
                            <span className="text-[10px] text-muted-foreground">{zh ? "推荐:" : "Presets:"}</span>
                            {contourMeta.suggested.map((s) => (
                              <button
                                key={s}
                                type="button"
                                onClick={() => setContourStepInput(String(s))}
                                className="px-1.5 py-0.5 rounded bg-muted hover:bg-accent text-[10px] font-mono cursor-pointer transition-colors"
                              >
                                {formatContourLabel(s, s)}
                              </button>
                            ))}
                          </div>
                        )}
                      </div>
                    )}

                    {contourMode === "values" && (
                      <div className="space-y-1.5">
                        <div className="flex items-center justify-between">
                          <span className="text-muted-foreground">{zh ? "阈值列表（逗号或空格分隔）" : "Levels (comma/space)"}</span>
                          {contourMeta.activeLevels.length > 0 && (
                            <button
                              type="button"
                              onClick={() =>
                                setContourValuesInput(
                                  contourMeta.activeLevels.map((v) => formatContourLabel(v, contourMeta.step)).join(", ")
                                )
                              }
                              className="text-[10px] text-primary hover:underline cursor-pointer"
                            >
                              {zh ? "填入自动值" : "Fill auto"}
                            </button>
                          )}
                        </div>
                        <input
                          type="text"
                          placeholder={zh ? "例：20, 60, 100, 150, 200" : "e.g. 20, 60, 100, 150, 200"}
                          value={contourValuesInput}
                          onChange={(e) => setContourValuesInput(e.target.value)}
                          className="w-full h-7 rounded-md bg-background border border-input px-2 text-[11px] font-mono text-foreground focus:outline-none focus:ring-1 focus:ring-ring"
                        />
                      </div>
                    )}

                    <div className="pt-1.5 border-t border-border/60 flex items-center justify-between gap-2">
                      <div className="inline-flex items-center rounded-md bg-muted/60 p-0.5 text-[10px]">
                        <button
                          type="button"
                          onClick={() => setContourColorMode("dark")}
                          className={`px-1.5 py-0.5 rounded cursor-pointer ${contourColorMode === "dark" ? "bg-background text-foreground shadow-sm" : "text-muted-foreground"}`}
                        >
                          {zh ? "深线" : "Dark"}
                        </button>
                        <button
                          type="button"
                          onClick={() => setContourColorMode("light")}
                          className={`px-1.5 py-0.5 rounded cursor-pointer ${contourColorMode === "light" ? "bg-background text-foreground shadow-sm" : "text-muted-foreground"}`}
                        >
                          {zh ? "浅线" : "Light"}
                        </button>
                      </div>
                      <label className="inline-flex items-center gap-1 cursor-pointer text-[10.5px] text-muted-foreground">
                        <input
                          type="checkbox"
                          checked={contourShowLabels}
                          onChange={(e) => setContourShowLabels(e.target.checked)}
                          className="accent-primary"
                        />
                        {zh ? "标签" : "Labels"}
                      </label>
                      <label className="inline-flex items-center gap-1 cursor-pointer text-[10.5px] text-muted-foreground">
                        <input
                          type="checkbox"
                          checked={contourDashNeg}
                          onChange={(e) => setContourDashNeg(e.target.checked)}
                          className="accent-primary"
                        />
                        {zh ? "负值虚线" : "Dash <0"}
                      </label>
                    </div>
                  </PopoverContent>
                </Popover>
              )}
            </div>
            {!isHorizSlice && (
              <button
                type="button"
                onClick={() => setInvertVert(!shouldInvertVert)}
                title={isDepthVol ? (zh ? "切换深度向上/向下" : "Flip depth direction") : (zh ? "反转时间方向" : "Flip time direction")}
                className="h-6 w-6 rounded-md text-[11px] font-medium border border-border/70 text-muted-foreground hover:text-foreground hover:bg-muted/60 cursor-pointer transition-all"
              >
                {shouldInvertVert ? "↓" : "↑"}
              </button>
            )}
          </div>
        </div>
        <div className="flex items-center gap-1 shrink-0 ml-1">
          <Button
            size="sm"
            variant="ghost"
            className="h-6 px-1.5 text-[10.5px] font-mono cursor-pointer gap-1 text-muted-foreground hover:text-foreground shrink-0 whitespace-nowrap"
            onClick={handleExportPNG}
            title={zh ? "导出纯白背景高清 PNG（含当前等值线与色标）" : "Export pure-white background PNG"}
          >
            <Download className="size-3" />PNG
          </Button>
          <Button
            size="icon"
            variant="ghost"
            className="h-6 w-6 rounded-full cursor-pointer text-muted-foreground hover:text-foreground shrink-0"
            onClick={() => closeCrossSection()}
            aria-label={zh ? "关闭截面图" : "Close section"}
          >
            <RiCloseLargeLine className="size-3" />
          </Button>
        </div>
      </div>

      {/* Section Canvas or Transect prompt */}
      {crossSectionAxis === "transect" && transectPoints.length < 2 ? (
        <div className="py-10 text-center text-xs text-muted-foreground space-y-2 border border-dashed border-border rounded-xl bg-muted/25">
          <p className="text-foreground font-medium">
            {zh ? "点击地图选择 A → B" : "Click A → B on map"}
          </p>
          <p className="text-[11px] text-primary font-mono">
            {transectPoints.length === 1
              ? `${zh ? "已选 A：" : "Point A: "}${fmtGeo(transectPoints[0].lon, transectPoints[0].lat)}`
              : (zh ? "等待选择 A…" : "Waiting for A…")}
          </p>
        </div>
      ) : (
        <canvas
          ref={canvasRef}
          className="w-auto max-w-full h-auto max-h-[38vh] rounded-lg border border-border/50 cursor-crosshair block mx-auto"
          onMouseMove={handleMouseMove}
          onMouseLeave={() => { setHoverInfo(null); usePlotStore.getState().setHoverCoord(null); }}
        />
      )}

      {/* Bottom Slider / Transect Info & Hover Readout */}
      <div className="flex items-center gap-3 mt-2.5 text-xs pr-4">
        {crossSectionAxis === "transect" ? (
          <div className="flex-1 flex items-center gap-2 min-w-0 text-[11px] text-muted-foreground">
            <span className="truncate font-mono tabular-nums">
              {transectPath
                ? `${zh ? "总长" : "Total"} ${transectPath[transectPath.length - 1].distKm.toFixed(0)} km`
                : (zh ? "大圆斜向断面" : "Great-circle transect")}
            </span>
            <button
              type="button"
              className="px-2 py-0.5 rounded-md bg-secondary hover:bg-accent text-secondary-foreground text-[10.5px] font-medium cursor-pointer shrink-0 transition-colors"
              onClick={() => { clearTransectPoints(); setTransectMode(true); }}
            >
              {zh ? "重选 A/B" : "Re-pick"}
            </button>
          </div>
        ) : (
          <>
            <div className="shrink-0 font-medium text-muted-foreground min-w-[118px] tabular-nums flex items-center gap-1">
              <span>{fixedDimName}:</span>
              {editingCoord ? (
                <input
                  type="text"
                  inputMode="decimal"
                  autoFocus
                  value={coordInputVal}
                  onChange={(e) => setCoordInputVal(e.target.value)}
                  onBlur={() => {
                    if (!coordCommittedRef.current) commitCoordInput();
                  }}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") {
                      e.preventDefault();
                      e.stopPropagation();
                      commitCoordInput();
                    } else if (e.key === "Escape") {
                      e.preventDefault();
                      e.stopPropagation();
                      coordCommittedRef.current = true;
                      setEditingCoord(false);
                    }
                  }}
                  className="w-[72px] h-5 px-1.5 rounded border border-primary/60 bg-background text-foreground font-mono text-[11px] outline-none"
                />
              ) : (
                <button
                  type="button"
                  onClick={() => {
                    const raw = Number(fixedCoordArr?.[sliceIndex]);
                    coordCommittedRef.current = false;
                    setCoordInputVal(Number.isFinite(raw) ? String(Number(raw.toFixed(2))) : "");
                    setEditingCoord(true);
                  }}
                  title={zh ? "点击输入数值后按回车（支持如 120、-60、120W、500m）" : "Click to type exact coordinate and press Enter"}
                  className="text-foreground font-mono px-1.5 py-0.5 rounded border border-dashed border-border/70 hover:border-primary/70 hover:bg-primary/10 hover:text-primary cursor-pointer transition-colors"
                >
                  {fixedCoordLabel}
                </button>
              )}
            </div>
            <input
              type="range"
              min={0}
              max={1}
              step={1 / Math.max(sliceLen - 1, 1)}
              value={pos}
              onChange={(e) => setPos(parseFloat(e.target.value))}
              onWheel={(e) => {
                e.preventDefault();
                const d = (e.shiftKey ? 0.25 : 1) / Math.max(sliceLen - 1, 1);
                setPos(Math.max(0, Math.min(1, pos + (e.deltaY < 0 ? d : -d))));
              }}
              className="flex-1 h-1.5 accent-primary cursor-pointer"
              title={zh ? "滚动滚轮可精细微调（按住 Shift 更细）" : "Scroll to fine-tune (hold Shift for finer step)"}
            />
          </>
        )}
        <span className="shrink-0 text-right text-muted-foreground min-w-[152px] font-mono text-[11px] tabular-nums">
          {hoverInfo ? `${hoverInfo.hLabel}, ${hoverInfo.vLabel}: ${hoverInfo.val}` : (zh ? "悬停查看数值" : "Hover for value")}
        </span>
      </div>

      {/* Corner resize handle: top-left when docked bottom-right, bottom-right when dragged freely */}
      {panelPos === null ? (
        <div
          className="absolute left-1.5 top-1.5 w-3.5 h-3.5 cursor-nwse-resize opacity-40 hover:opacity-90 transition-opacity"
          onPointerDown={onResizePointerDown(true)}
          onPointerMove={onResizePointerMove}
          onPointerUp={onResizePointerUp}
          title={zh ? "向左拖拽放大窗口" : "Drag left to resize"}
        >
          <svg viewBox="0 0 12 12" className="w-full h-full stroke-muted-foreground" strokeWidth="1.5">
            <line x1="1" y1="9" x2="9" y2="1" />
            <line x1="1" y1="5" x2="5" y2="1" />
          </svg>
        </div>
      ) : (
        <div
          className="absolute right-1.5 bottom-1.5 w-3.5 h-3.5 cursor-nwse-resize opacity-40 hover:opacity-90 transition-opacity"
          onPointerDown={onResizePointerDown(false)}
          onPointerMove={onResizePointerMove}
          onPointerUp={onResizePointerUp}
          title={zh ? "拖拽缩放窗口" : "Drag to resize"}
        >
          <svg viewBox="0 0 12 12" className="w-full h-full stroke-muted-foreground" strokeWidth="1.5">
            <line x1="3" y1="11" x2="11" y2="3" />
            <line x1="7" y1="11" x2="11" y2="7" />
          </svg>
        </div>
      )}
    </div>
  );
};
