"use client";

import React, { useMemo, useRef, useState } from "react";
import { useShallow } from "zustand/shallow";
import { RiCloseLargeLine } from "react-icons/ri";
import { Download, GripHorizontal, AlertTriangle, RotateCcw, Loader2, Files } from "lucide-react";
import { Button } from "@/components/ui/button-enhanced";
import { InfoTip } from "./InfoTip";
import { useGlobalStore } from "@/stores/GlobalStore";
import { usePlotStore } from "@/stores/PlotStore";
import { useAnalysisStore } from "@/stores/AnalysisStore";
import { useColormapStore } from "@/stores/ColormapStore";
import { useZarrStore } from "@/stores/ZarrStore";
import { useAxisIndices, useGeoDimAxis, useValueScales } from "@/hooks";
import { invalidate } from "@react-three/fiber";
import { GetCurrentArray } from "@/lib/helpers";
import { ArrayToTexture, createDataTexture } from "@/gpu/textures";
import { useLanguageStore } from "@/lib/i18n";
import { decodeCFTime } from "@/lib/oceanAnalytics";
import {
  OCEAN_BASINS,
  BASIN_BY_ID,
} from "@/lib/oceanBasins";
import {
  computeAreaWeightedSeries,
  computeQCStats,
  computeTemporalField,
  exportSeriesToCsv,
  TemporalMode,
} from "@/lib/oceanAnalytics";
import { detectVolumeAxisLayout, getSeriesAxisCapability } from "@/lib/axisOrientation";
import { lonToSphereDir } from "@/data/geo/projectionPresets";
import { TSDiagramView } from "./TSDiagramView";
import { RegionBoxTab } from "./RegionBoxTab";

const fmtNum = (v: number | null | undefined, digits = 2): string => {
  if (v === null || v === undefined || !Number.isFinite(v)) return "—";
  if (Math.abs(v) >= 1000) return v.toFixed(0);
  if (Math.abs(v) >= 10) return v.toFixed(digits);
  return v.toFixed(Math.max(digits, 3));
};

export const OceanAnalysisPanel = () => {
  const zh = useLanguageStore((s) => s.language === "zh");
  const {
    showOceanPanel,
    oceanPanelTab,
    selectedBasinId,
    temporalMode,
    cScale,
    cOffset,
    plotType,
    animProg,
    probeInfo,
    multiFileInfo,
    setShowOceanPanel,
    setOceanPanelTab,
    setSelectedBasinId,
    setTemporalMode,
    setTemporalSigMask,
    setCScale,
    setCOffset,
    setCameraPreset,
  } = usePlotStore(
    useShallow((s) => ({
      showOceanPanel: s.showOceanPanel,
      oceanPanelTab: s.oceanPanelTab,
      selectedBasinId: s.selectedBasinId,
      temporalMode: s.temporalMode,
      cScale: s.cScale,
      cOffset: s.cOffset,
      plotType: s.plotType,
      animProg: s.animProg,
      probeInfo: s.probeInfo,
      multiFileInfo: s.multiFileInfo,
      setShowOceanPanel: s.setShowOceanPanel,
      setOceanPanelTab: s.setOceanPanelTab,
      setSelectedBasinId: s.setSelectedBasinId,
      setTemporalMode: s.setTemporalMode,
      setTemporalSigMask: s.setTemporalSigMask,
      setCScale: s.setCScale,
      setCOffset: s.setCOffset,
      setCameraPreset: s.setCameraPreset,
    }))
  );
  const {
    dataShape,
    dimNames,
    dimUnits,
    variable,
    units,
    scalingFactors,
    flipY,
    isFlat,
    zMeta,
    initStore,
    useF16Textures,
    setMainTextures,
  } = useGlobalStore(
    useShallow((s) => ({
      dataShape: s.dataShape,
      dimNames: s.dimNames,
      dimUnits: s.dimUnits,
      variable: s.variable,
      units: s.units,
      scalingFactors: s.scalingFactors,
      flipY: s.flipY,
      isFlat: s.isFlat,
      zMeta: s.zMeta,
      initStore: s.initStore,
      useF16Textures: s.useF16Textures,
      setMainTextures: s.setMainTextures,
    }))
  );
  const { analysisMode, analysisArray } = useAnalysisStore(
    useShallow((s) => ({
      analysisMode: s.analysisMode,
      analysisArray: s.analysisArray,
    }))
  );
  const valueScales = useValueScales();
  const { xIdx, yIdx, zIdx } = useAxisIndices();
  // Always read geographic dimArrays (degrees matching dataShape), never reprojected axisDimArrays (meters).
  const { xArray, rawYArray, zArray } = useGeoDimAxis();

  const [panelPos, setPanelPos] = useState<{ x: number; y: number } | null>(null);
  const [busyTemporal, setBusyTemporal] = useState(false);
  const [temporalProgress, setTemporalProgress] = useState<{
    done: number;
    total: number;
    pct: number;
    currentLabel: string;
    elapsedMs: number;
    etaMs: number | null;
    cached: boolean;
  } | null>(null);
  const temporalAbortRef = useRef<AbortController | null>(null);
  const [sigPct, setSigPct] = useState<number | null>(null);
  const [temporalMsg, setTemporalMsg] = useState<string | null>(null);
  // Multi-file merged time-series, grid-point vertical profile & streaming climatology/trend controls
  const [basinSeriesTab, setBasinSeriesTab] = useState<"profile" | "multiTs" | "pointProfile">("profile");
  const [mfYearStart, setMfYearStart] = useState<number>(2015);
  const [mfYearEnd, setMfYearEnd] = useState<number>(2024);
  const [mfStride, setMfStride] = useState<number>(3);
  const [mfMonth, setMfMonth] = useState<number>(1);
  const [mfDepthIdx, setMfDepthIdx] = useState<number>(0);
  const [mfTimeIdx, setMfTimeIdx] = useState<number>(0);
  const [gridLat, setGridLat] = useState<string>("");
  const [gridLon, setGridLon] = useState<string>("");
  const [mfBusyTs, setMfBusyTs] = useState(false);
  const [mfBusyProf, setMfBusyProf] = useState(false);
  const [mfError, setMfError] = useState<string | null>(null);
  const [mfProfError, setMfProfError] = useState<string | null>(null);
  const [mfTsResult, setMfTsResult] = useState<{
    variable: string;
    lat: number;
    lon: number;
    depth: number | null;
    depthUnit: string;
    unit: string;
    labels: string[];
    xValues: number[];
    values: (number | null)[];
    validCount: number;
    sampledCount: number;
    trend: { slopePerYear: number; slopePerDecade: number; intercept: number; r2: number; pValue: number; n: number } | null;
    elapsedMs: number;
  } | null>(null);
  const [mfProfResult, setMfProfResult] = useState<{
    variable: string;
    lat: number;
    lon: number;
    latIdx: number;
    lonIdx: number;
    timeIdx: number;
    timeLabel: string;
    depthUnit: string;
    unit: string;
    depths: number[];
    values: (number | null)[];
    validCount: number;
    totalCount: number;
    min: number | null;
    max: number | null;
    mean: number | null;
    surfaceVal: number | null;
    bottomVal: number | null;
    elapsedMs: number;
  } | null>(null);
  const dragRef = useRef<{ sx: number; sy: number; ox: number; oy: number } | null>(null);
  const panelRef = useRef<HTMLDivElement | null>(null);
  const histDragRef = useRef<"min" | "max" | null>(null);
  const svgRef = useRef<SVGSVGElement | null>(null);

  const isDepth = useMemo(
    () => detectVolumeAxisLayout(dimNames[zIdx], dimUnits[zIdx]) === "depth",
    [dimNames, dimUnits, zIdx]
  );
  const seriesCap = useMemo(
    () =>
      getSeriesAxisCapability({
        dataShape,
        isFlat,
        zDimName: dimNames[zIdx],
        zDimUnit: dimUnits[zIdx],
        zAxisIdx: zIdx,
        zMeta,
        variable,
      }),
    [dataShape, isFlat, dimNames, dimUnits, zIdx, zMeta, variable]
  );
  const sf = Math.pow(10, scalingFactors[0] ?? 0);
  const rawScaling =
    usePlotStore.getState().origFieldMeta?.scaling ??
    useAnalysisStore.getState().originalScalingFactor ??
    (scalingFactors[0] ?? 0);
  const rawSf = Math.pow(10, rawScaling);
  const rawBase = useMemo(() => {
    if (!showOceanPanel) return null;
    try {
      return GetCurrentArray();
    } catch {
      return null;
    }
  }, [showOceanPanel, initStore, variable, dataShape, temporalMode]);

  const activeData = analysisMode && analysisArray.length > 1 ? analysisArray : rawBase;

  const series = useMemo(() => {
    if (!showOceanPanel || oceanPanelTab !== "basins" || !rawBase || !seriesCap.canPlotAny1DSeries) return null;
    return computeAreaWeightedSeries(
      rawBase,
      dataShape,
      zArray ?? [],
      rawYArray ?? [],
      xArray ?? [],
      dimUnits[zIdx],
      selectedBasinId,
      isDepth
    );
  }, [showOceanPanel, oceanPanelTab, rawBase, seriesCap.canPlotAny1DSeries, dataShape, zArray, rawYArray, xArray, dimUnits, zIdx, selectedBasinId, isDepth]);

  const qcStats = useMemo(() => {
    if (!showOceanPanel || oceanPanelTab !== "qc" || !activeData) return null;
    return computeQCStats(activeData, 48);
  }, [showOceanPanel, oceanPanelTab, activeData]);

  const saveOrigMetaOnce = () => {
    const p = usePlotStore.getState();
    if (p.origFieldMeta) return;
    const g = useGlobalStore.getState();
    const cm = useColormapStore.getState();
    p.setOrigFieldMeta({
      minVal: g.valueScales[0]?.minVal ?? 0,
      maxVal: g.valueScales[0]?.maxVal ?? 1,
      scaling: g.scalingFactors[0] ?? 0,
      colormapName: cm.colormapName,
      flipColormap: cm.flipColormap,
    });
  };

  const restoreOrigMeta = () => {
    const p = usePlotStore.getState();
    const meta = p.origFieldMeta;
    if (meta) {
      useGlobalStore.setState({
        valueScales: [{ minVal: meta.minVal, maxVal: meta.maxVal }],
        scalingFactors: [meta.scaling],
      });
      const cm = useColormapStore.getState();
      cm.setFlipColormap(meta.flipColormap);
      cm.setColormapName(meta.colormapName);
      p.setOrigFieldMeta(null);
    }
    useAnalysisStore.setState({
      analysisMode: false,
      analysisArray: new Uint8Array(1),
      analysisInfo: { operation: undefined, kernelOp: undefined } as any,
    });
  };

  // Apply temporal transformation cleanly on CPU without baking any basin mask into the texture;
  // GPU basinMaskTexture isolates basins instantly (<0.2ms) on top of raw, temporal, and diff fields.
  const applyCombinedField = (_basinId: number, mode: TemporalMode) => {
    const effectiveMode: TemporalMode = isDepth || dataShape.length < 3 ? "raw" : mode;
    setTemporalMode(effectiveMode);
    setSigPct(null);
    if (usePlotStore.getState().diffMeta) {
      usePlotStore.setState({ diffMeta: null });
    }
    if (!rawBase || dataShape.length < 2) return;

    if (effectiveMode === "raw") {
      setTemporalSigMask(null);
      restoreOrigMeta();
      setCScale(1);
      setCOffset(0);
      createDataTexture();
      return;
    }

    saveOrigMetaOnce();
    const run = () => {
      const res = computeTemporalField(rawBase, dataShape, zArray ?? [], dimUnits[zIdx], effectiveMode);
      if (!res) return;
      const targetShape = res.shape.length === 2 ? [1, res.shape[0], res.shape[1]] : res.shape;
      const finalData = res.data;
      const minV = res.minVal;
      const maxV = res.maxVal;
      const opLabel = zh ? res.labelZh : res.labelEn;
      useAnalysisStore.setState({
        analysisMode: true,
        analysisArray: finalData,
        analysisInfo: { operation: opLabel, kernelOp: undefined } as any,
      });
      const origMeta = usePlotStore.getState().origFieldMeta;
      const temporalScaling = origMeta?.scaling ?? (scalingFactors[0] ?? 0);
      useGlobalStore.setState({
        valueScales: [{ minVal: minV, maxVal: maxV }],
        scalingFactors: [temporalScaling],
      });
      if (effectiveMode === "anomaly" || effectiveMode === "detrended" || effectiveMode === "trend") {
        useColormapStore.getState().setColormapName("balance");
        const sym = Math.max(Math.abs(minV), Math.abs(maxV));
        const span = maxV - minV;
        if (sym > 0 && span > 0) {
          setCScale(span / (2 * sym));
          setCOffset(-(-sym - minV) / (2 * sym));
        }
      } else {
        setCScale(1);
        setCOffset(0);
      }
      if (res.sigMask) {
        setTemporalSigMask(res.sigMask);
        let sig = 0, fin = 0;
        for (let i = 0; i < res.sigMask.length; i++) {
          if (Number.isFinite(finalData[i])) {
            fin++;
            if (res.sigMask[i]) sig++;
          }
        }
        setSigPct(fin > 0 ? (sig / fin) * 100 : 0);
      } else {
        setTemporalSigMask(null);
      }
      const tex = ArrayToTexture(
        { data: finalData, shape: targetShape },
        { minVal: minV, maxVal: maxV },
        useF16Textures
      );
      if (tex) setMainTextures(tex);
    };

    setBusyTemporal(true);
    requestAnimationFrame(() => {
      try {
        run();
      } finally {
        setBusyTemporal(false);
      }
    });
  };

  // Instant (<0.2ms) GPU ocean basin isolation across Sphere, Flat Map, 3D Volume,
  // Temporal Modes & Multi-file datasets — without mutating user's centralLon meridian.
  const handleSelectBasin = (basinId: number) => {
    setSelectedBasinId(basinId);
    const def = BASIN_BY_ID[basinId];
    if (def && plotType === "sphere") {
      const [dx, , dz] = lonToSphereDir(def.centerLon);
      const latRad = (def.centerLat * Math.PI) / 180;
      setCameraPreset([
        dx * Math.cos(latRad),
        Math.sin(latRad) * 0.65,
        dz * Math.cos(latRad),
      ]);
    }
    try { invalidate(); } catch {}
  };

  const ncModule = useZarrStore((s) => s.ncModule);
  const ndSlices = useZarrStore((s) => s.ndSlices);
  const allDimArrays = useGlobalStore((s) => s.dimArrays);
  const isMultiTimeMerged = Boolean(
    ncModule?.isNative &&
    multiFileInfo &&
    multiFileInfo.fileCount > 1 &&
    multiFileInfo.timeDim
  );
  const canExtractPointProfile = Boolean(
    ncModule?.getPointProfile &&
    isDepth &&
    zArray &&
    zArray.length > 1
  );

  // Locate genuine time dimension metadata (strict match so pure depth-only files never show a fake time slider)
  const timeDimInfo = useMemo(() => {
    const strictTimeRe = /^(time|t|date|datetime|year|month|day|hour|mon|times)$/i;
    const tIdx = dimNames.findIndex((n, i) => {
      const name = (n ?? "").trim();
      const unit = (dimUnits[i] ?? "").trim().toLowerCase();
      return strictTimeRe.test(name) || unit.includes("since");
    });
    if (tIdx < 0) return null;
    const arr = allDimArrays[tIdx] ?? [];
    const unit = dimUnits[tIdx] ?? "";
    const decoded = unit.toLowerCase().includes("since") ? decodeCFTime(arr, unit) : null;
    const meta = (zMeta as any[])?.find((m) => m?.name === variable);
    const len = Number(meta?.shape?.[tIdx] ?? arr.length ?? multiFileInfo?.fileCount ?? 1);
    const labels = Array.from({ length: len }, (_, k) =>
      decoded?.[k]?.label ?? (arr[k] !== undefined ? String(arr[k]) : `#${k + 1}`)
    );
    const sl = ndSlices?.[tIdx];
    const curIdx = Array.isArray(sl)
      ? Math.max(0, Math.min(len - 1, sl[0] ?? 0))
      : typeof sl === "number"
        ? Math.max(0, Math.min(len - 1, sl))
        : 0;
    return { tIdx, len, labels, curIdx, unit };
  }, [dimNames, dimUnits, allDimArrays, zMeta, variable, multiFileInfo?.fileCount, ndSlices]);

  // Sync default year range, depth layer & time index whenever a new multi-file dataset is opened
  React.useEffect(() => {
    if (!multiFileInfo) {
      setMfTsResult(null);
      setMfProfResult(null);
      setBasinSeriesTab("profile");
      setMfError(null);
      setMfProfError(null);
      return;
    }
    const yMax = multiFileInfo.yearMax ?? 2024;
    const yMin = multiFileInfo.yearMin ?? Math.max(1900, yMax - 9);
    setMfYearEnd(yMax);
    setMfYearStart(Math.max(yMin, yMax - 9));
    setMfStride(multiFileInfo.fileCount > 180 ? 3 : 1);
    setMfTsResult(null);
    setMfProfResult(null);
    setMfError(null);
    setMfProfError(null);
  }, [multiFileInfo?.dateStart, multiFileInfo?.dateEnd, multiFileInfo?.fileCount, variable]);

  React.useEffect(() => {
    if (!isDepth || !zArray || zArray.length === 0) return;
    const idx = Math.max(0, Math.min(zArray.length - 1, Math.round(animProg * (zArray.length - 1))));
    setMfDepthIdx(idx);
  }, [animProg, isDepth, zArray?.length]);

  React.useEffect(() => {
    if (!timeDimInfo) return;
    setMfTimeIdx(timeDimInfo.curIdx);
  }, [timeDimInfo?.curIdx]);

  const nearestIdx = (arr: ArrayLike<number> | undefined, target: number): number => {
    if (!arr || arr.length === 0) return 0;
    let best = 0;
    let bestD = Infinity;
    for (let i = 0; i < arr.length; i++) {
      const d = Math.abs(Number(arr[i]) - target);
      if (d < bestD) { bestD = d; best = i; }
    }
    return best;
  };

  const resolveGridTargetIndices = (overrideLat?: number, overrideLon?: number) => {
    const parsedLat = gridLat.trim() !== "" ? Number(gridLat) : NaN;
    const parsedLon = gridLon.trim() !== "" ? Number(gridLon) : NaN;
    const targetLat =
      overrideLat !== undefined && Number.isFinite(overrideLat)
        ? overrideLat
        : Number.isFinite(parsedLat)
          ? parsedLat
          : probeInfo && Number.isFinite(probeInfo.lat)
            ? probeInfo.lat
            : 0;
    let targetLon =
      overrideLon !== undefined && Number.isFinite(overrideLon)
        ? overrideLon
        : Number.isFinite(parsedLon)
          ? parsedLon
          : probeInfo && Number.isFinite(probeInfo.lon)
            ? probeInfo.lon
            : -150;
    // Match dataset longitude convention (0..360 vs -180..180)
    if (xArray && xArray.length >= 2) {
      const xMax = Number(xArray[xArray.length - 1]);
      const xMin = Number(xArray[0]);
      if (xMin >= -1 && xMax > 180 && targetLon < 0) targetLon += 360;
      else if (xMin < 0 && xMax <= 181 && targetLon > 180) targetLon -= 360;
    }
    return {
      li: nearestIdx(rawYArray, targetLat),
      lo: nearestIdx(xArray, targetLon),
      targetLat,
      targetLon,
    };
  };

  const handleExtractMultiPointTs = async (overrideLat?: number, overrideLon?: number, overrideDepth?: number) => {
    if (!ncModule?.getPointTimeSeries || !variable) return;
    setMfBusyTs(true);
    setMfError(null);
    try {
      const { li, lo } = resolveGridTargetIndices(overrideLat, overrideLon);
      const res = await ncModule.getPointTimeSeries({
        variable,
        latIdx: li,
        lonIdx: lo,
        depthIdx: isDepth ? (overrideDepth ?? mfDepthIdx) : null,
        yearStart: mfYearStart || null,
        yearEnd: mfYearEnd || null,
        stride: mfStride,
      });
      setMfTsResult(res);
      setGridLat(res.lat.toFixed(2));
      setGridLon(res.lon.toFixed(2));
    } catch (e: any) {
      setMfError(e?.message ?? String(e));
    } finally {
      setMfBusyTs(false);
    }
  };

  const handleExtractPointProfile = async (overrideLat?: number, overrideLon?: number, overrideTimeIdx?: number) => {
    if (!ncModule?.getPointProfile || !variable) return;
    setMfBusyProf(true);
    setMfProfError(null);
    try {
      const { li, lo } = resolveGridTargetIndices(overrideLat, overrideLon);
      const res = await ncModule.getPointProfile({
        variable,
        latIdx: li,
        lonIdx: lo,
        timeIdx: overrideTimeIdx ?? mfTimeIdx,
      });
      setMfProfResult(res);
      setGridLat(res.lat.toFixed(2));
      setGridLon(res.lon.toFixed(2));
    } catch (e: any) {
      setMfProfError(e?.message ?? String(e));
    } finally {
      setMfBusyProf(false);
    }
  };

  // Respond to PointProbe one-click "序列" / "廓线" buttons
  React.useEffect(() => {
    const onOpenGrid = (ev: Event) => {
      const detail = (ev as CustomEvent<{ mode: "multiTs" | "pointProfile"; lat?: number; lon?: number }>).detail;
      if (!detail) return;
      if (detail.lat !== undefined && Number.isFinite(detail.lat)) setGridLat(detail.lat.toFixed(2));
      if (detail.lon !== undefined && Number.isFinite(detail.lon)) setGridLon(detail.lon.toFixed(2));
      setBasinSeriesTab(detail.mode);
      if (detail.mode === "multiTs") {
        void handleExtractMultiPointTs(detail.lat, detail.lon);
      } else {
        void handleExtractPointProfile(detail.lat, detail.lon);
      }
    };
    window.addEventListener("pelagic:open-grid-analysis", onOpenGrid);
    return () => window.removeEventListener("pelagic:open-grid-analysis", onOpenGrid);
  });

  const handleMultiTemporalMode = async (mode: TemporalMode) => {
    if (mode === "raw") {
      setTemporalMsg(null);
      setSigPct(null);
      setTemporalMode("raw");
      setTemporalSigMask(null);
      restoreOrigMeta();
      setCScale(1);
      setCOffset(0);
      createDataTexture();
      return;
    }
    if (!ncModule?.getTemporalField || !variable) return;
    temporalAbortRef.current?.abort();
    const abortCtrl = new AbortController();
    temporalAbortRef.current = abortCtrl;
    setBusyTemporal(true);
    setTemporalProgress({ done: 0, total: 0, pct: 0, currentLabel: "", elapsedMs: 0, etaMs: null, cached: false });
    setTemporalMsg(null);
    setSigPct(null);
    try {
      saveOrigMetaOnce();
      // Resolve actual merged time dimension index (never hardcode axis 0)
      const tDimIdx = dimNames.findIndex((n, i) => detectVolumeAxisLayout(n, dimUnits[i]) === "time");
      const activeTimeAxis = tDimIdx >= 0 ? tDimIdx : 0;
      const tSlice = ndSlices?.[activeTimeAxis];
      const curTimeIdx = Array.isArray(tSlice) ? (tSlice[0] ?? 0) : typeof tSlice === "number" ? tSlice : 0;
      const activeDepthIdx = isDepth
        ? Math.max(0, Math.min(Math.max(0, (dataShape[0] ?? 1) - 1), mfDepthIdx))
        : null;
      const { data: arr2d, sigMask, meta } = await ncModule.getTemporalField(
        {
          variable,
          mode,
          depthIdx: activeDepthIdx,
          targetMonth: mode === "climatology" ? mfMonth : null,
          targetTimeIdx: mode === "anomaly" ? curTimeIdx : null,
          yearStart: mfYearStart || null,
          yearEnd: mfYearEnd || null,
          stride: mfStride,
        },
        {
          signal: abortCtrl.signal,
          onProgress: (p: {
            done: number;
            total: number;
            pct: number;
            currentLabel: string;
            elapsedMs: number;
            etaMs: number | null;
            cached: boolean;
          }) => setTemporalProgress(p),
        }
      );
      if (abortCtrl.signal.aborted) return;
      const ny = Number(meta.shape?.[0] ?? dataShape[dataShape.length - 2] ?? 1);
      const nx = Number(meta.shape?.[1] ?? dataShape[dataShape.length - 1] ?? 1);
      const targetShape = [1, ny, nx];
      const finalData = arr2d;
      const minV = Number(meta.minVal ?? 0);
      const maxV = Number(meta.maxVal ?? 1);
      setTemporalMode(mode);
      useAnalysisStore.setState({
        analysisMode: true,
        analysisArray: finalData,
        analysisInfo: { operation: zh ? meta.labelZh : meta.labelEn, kernelOp: undefined } as any,
      });
      // Streaming backend returns physical float32 values (scaling = 0)
      useGlobalStore.setState({
        valueScales: [{ minVal: minV, maxVal: maxV }],
        scalingFactors: [0],
      });
      if (mode === "anomaly" || mode === "trend") {
        useColormapStore.getState().setColormapName("balance");
        const sym = Math.max(Math.abs(minV), Math.abs(maxV));
        const span = maxV - minV;
        if (sym > 0 && span > 0) {
          setCScale(span / (2 * sym));
          setCOffset(-(-sym - minV) / (2 * sym));
        }
      } else {
        setCScale(1);
        setCOffset(0);
      }
      setTemporalSigMask(sigMask);
      if (meta.sigPct !== null && meta.sigPct !== undefined) setSigPct(Number(meta.sigPct));
      setTemporalMsg(
        zh
          ? `${meta.cached ? "命中缓存 · " : "流式计算完成 · "}${meta.sampledCount} 步 · ${(meta.elapsedMs / 1000).toFixed(2)}s · ${meta.yearStart ?? ""}–${meta.yearEnd ?? ""}${meta.depth !== null && meta.depth !== undefined ? ` · depth=${Number(meta.depth).toFixed(1)}` : ""}`
          : `${meta.cached ? "Cached · " : "Complete · "}${meta.sampledCount} steps · ${(meta.elapsedMs / 1000).toFixed(2)}s`
      );
      const tex = ArrayToTexture(
        { data: finalData, shape: targetShape },
        { minVal: minV, maxVal: maxV },
        useF16Textures
      );
      if (tex) setMainTextures(tex);
    } catch (e: any) {
      if (e?.name === "AbortError") {
        setTemporalMsg(zh ? "已取消计算" : "Cancelled");
      } else {
        setTemporalMsg(zh ? `计算失败：${e?.message ?? e}` : `Error: ${e?.message ?? e}`);
      }
    } finally {
      if (temporalAbortRef.current === abortCtrl) {
        temporalAbortRef.current = null;
        setBusyTemporal(false);
        setTemporalProgress(null);
      }
    }
  };

  // Apply Item 3 temporal transformation (preserving active basin mask)
  const handleTemporalMode = (mode: TemporalMode) => {
    if (isMultiTimeMerged) {
      void handleMultiTemporalMode(mode);
      return;
    }
    applyCombinedField(selectedBasinId, mode);
  };

  // Drag panel header (never capture pointer when clicking buttons like Close ×)
  const onHeaderDown = (e: React.PointerEvent) => {
    if ((e.target as HTMLElement).closest("button")) return;
    const rect = panelRef.current?.getBoundingClientRect();
    if (!rect) return;
    dragRef.current = { sx: e.clientX, sy: e.clientY, ox: rect.left, oy: rect.top };
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
  };
  const onHeaderMove = (e: React.PointerEvent) => {
    if (!dragRef.current) return;
    const x = Math.max(8, Math.min(window.innerWidth - 120, dragRef.current.ox + (e.clientX - dragRef.current.sx)));
    const y = Math.max(8, Math.min(window.innerHeight - 80, dragRef.current.oy + (e.clientY - dragRef.current.sy)));
    setPanelPos({ x, y });
  };
  const onHeaderUp = () => { dragRef.current = null; };

  // Histogram interactive drag logic
  const origMin = valueScales.minVal;
  const origMax = valueScales.maxVal;
  const origSpan = origMax - origMin;
  const curSpan = cScale > 0 ? origSpan / cScale : origSpan;
  const curMin = origMin - cOffset * curSpan;
  const curMax = curMin + curSpan;

  const updateHistFromPointer = (e: React.PointerEvent, which: "min" | "max") => {
    if (!qcStats || !svgRef.current) return;
    const rect = svgRef.current.getBoundingClientRect();
    const frac = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
    const val = qcStats.histMin + frac * (qcStats.histMax - qcStats.histMin);
    let nMin = which === "min" ? val : curMin;
    let nMax = which === "max" ? val : curMax;
    if (nMax <= nMin) return;
    const nSpan = nMax - nMin;
    if (origSpan <= 0 || nSpan <= 0) return;
    setCScale(origSpan / nSpan);
    setCOffset(-(nMin - origMin) / nSpan);
  };

  // Series chart SVG path
  const renderSeriesSvg = () => {
    if (!series || series.values.length < 2) return null;
    const w = 410, h = 138, pL = 42, pR = 12, pT = 10, pB = 22;
    const plotW = w - pL - pR;
    const plotH = h - pT - pB;
    const finite = series.values.filter(Number.isFinite);
    if (finite.length === 0) return null;
    let yMin = Math.min(...finite);
    let yMax = Math.max(...finite);
    if (yMax === yMin) { yMin -= 1; yMax += 1; }
    const pad = (yMax - yMin) * 0.08;
    yMin -= pad; yMax += pad;
    const xMin = Math.min(...series.xValues);
    const xMax = Math.max(...series.xValues);
    const xSpan = xMax - xMin || 1;
    const toX = (x: number) => pL + ((x - xMin) / xSpan) * plotW;
    const toY = (y: number) => pT + (1 - (y - yMin) / (yMax - yMin)) * plotH;

    let d = "";
    let pen = false;
    for (let i = 0; i < series.values.length; i++) {
      const v = series.values[i];
      if (!Number.isFinite(v)) { pen = false; continue; }
      d += `${pen ? "L" : "M"}${toX(series.xValues[i]).toFixed(1)},${toY(v).toFixed(1)}`;
      pen = true;
    }

    return (
      <svg viewBox={`0 0 ${w} ${h}`} className="w-full h-[138px] rounded-lg bg-muted/30 border border-border/60">
        {[0, 0.5, 1].map((f) => {
          const y = pT + f * plotH;
          const v = (yMax - f * (yMax - yMin)) * rawSf;
          return (
            <g key={f}>
              <line x1={pL} x2={pL + plotW} y1={y} y2={y} stroke="currentColor" strokeOpacity={0.1} />
              <text x={pL - 5} y={y + 3} textAnchor="end" fontSize={9} className="fill-muted-foreground font-mono">
                {fmtNum(v, 1)}
              </text>
            </g>
          );
        })}
        <path d={d} fill="none" stroke="#38bdf8" strokeWidth={1.6} />
        {series.trend && (
          <line
            x1={toX(xMin)}
            y1={toY(series.trend.intercept + series.trend.slope * xMin)}
            x2={toX(xMax)}
            y2={toY(series.trend.intercept + series.trend.slope * xMax)}
            stroke="#f97316"
            strokeWidth={1.4}
            strokeDasharray="4 3"
          />
        )}
        <text x={pL} y={h - 6} fontSize={9} className="fill-muted-foreground font-mono">
          {series.labels[0]}
        </text>
        <text x={pL + plotW} y={h - 6} textAnchor="end" fontSize={9} className="fill-muted-foreground font-mono">
          {series.labels[series.labels.length - 1]}
        </text>
      </svg>
    );
  };

  // Early return strictly AFTER all React hooks (prevents Error #310 crash when opening panel)
  if (!showOceanPanel) return null;

  return (
    <div
      ref={panelRef}
      style={panelPos ? { left: panelPos.x, top: panelPos.y } : { left: 68, top: 68 }}
      className="fixed z-[62] w-[376px] max-w-[92vw] rounded-2xl border border-border/70 bg-popover/85 backdrop-blur-2xl text-popover-foreground shadow-2xl overflow-hidden text-xs select-none"
      onClick={(e) => e.stopPropagation()}
    >
      {/* Draggable header */}
      <div
        className="flex items-center justify-between px-3 py-2 border-b border-border/60 cursor-move bg-muted/20"
        onPointerDown={onHeaderDown}
        onPointerMove={onHeaderMove}
        onPointerUp={onHeaderUp}
      >
        <div className="flex items-center gap-1.5">
          <GripHorizontal className="size-3.5 text-muted-foreground/70" />
          <span className="font-semibold text-xs">
            {zh ? "分析" : "Analytics"}
          </span>
          {variable && (
            <span className="font-mono text-[10px] px-1.5 py-0 rounded-md bg-muted/70 text-muted-foreground">
              {variable}
            </span>
          )}
        </div>
        <Button
          variant="ghost"
          size="icon"
          className="h-6 w-6 rounded-full cursor-pointer"
          onPointerDown={(e) => e.stopPropagation()}
          onClick={(e) => {
            e.stopPropagation();
            setShowOceanPanel(false);
          }}
          aria-label={zh ? "关闭面板" : "Close panel"}
        >
          <RiCloseLargeLine className="size-3" />
        </Button>
      </div>

      {/* Segmented tabs */}
      <div className="px-3.5 pt-2.5">
        <div className="grid grid-cols-5 gap-1 rounded-xl bg-muted/60 p-0.5">
          {([
            [
              "basins",
              seriesCap.seriesKind === "profile"
                ? (zh ? "海盆" : "Basins")
                : seriesCap.seriesKind === "timeseries"
                  ? (zh ? "海盆" : "Basins")
                  : (zh ? "海盆" : "Basins"),
            ],
            ["box", zh ? "框选" : "Box"],
            ["temporal", zh ? "距平/趋势" : "Temporal"],
            ["ts", zh ? "T-S" : "T-S"],
            ["qc", zh ? "质检" : "QC"],
          ] as const).map(([key, label]) => (
            <button
              key={key}
              type="button"
              onClick={() => setOceanPanelTab(key)}
              className={`h-7 rounded-lg text-[11px] font-medium cursor-pointer transition-all ${
                oceanPanelTab === key
                  ? "bg-background text-foreground shadow-sm"
                  : "text-muted-foreground hover:text-foreground"
              }`}
            >
              {label}
            </button>
          ))}
        </div>
      </div>

      {/* Body */}
      <div className="p-3.5 space-y-3">
        {oceanPanelTab === "basins" && (
          <>
            <div className="space-y-1.5">
              <div className="flex items-center justify-between text-[11px] text-muted-foreground">
                <span className="inline-flex items-center gap-1 font-medium">
                  {zh ? "海盆" : "Basin"}
                  <InfoTip
                    content={
                      zh
                        ? "基于 Fay & McKinley (2014) 大洋生物区，并沿赤道进一步区分南北太平洋与南北大西洋。"
                        : "Fay & McKinley (2014) ocean biomes, split along the equator for North/South Pacific & Atlantic."
                    }
                  />
                </span>
                {selectedBasinId !== 0 && (
                  <button
                    type="button"
                    onClick={() => handleSelectBasin(0)}
                    className="inline-flex items-center gap-1 text-primary hover:underline cursor-pointer text-[10.5px]"
                  >
                    <RotateCcw className="size-3" />
                    {zh ? "全球" : "Global"}
                  </button>
                )}
              </div>
              <div className="grid grid-cols-4 gap-1.5">
                {OCEAN_BASINS.map((b) => {
                  const active = selectedBasinId === b.id;
                  return (
                    <button
                      key={b.id}
                      type="button"
                      onClick={() => handleSelectBasin(b.id)}
                      className={`h-7 px-2 rounded-lg border text-[11px] font-medium cursor-pointer transition-all flex items-center justify-center gap-1.5 ${
                        active
                          ? "border-primary bg-primary text-primary-foreground shadow-sm"
                          : "border-border/70 bg-background/60 hover:bg-muted text-foreground"
                      }`}
                    >
                      <span
                        className="w-2 h-2 rounded-full shrink-0"
                        style={{ backgroundColor: active ? "#ffffff" : b.color }}
                      />
                      <span>{zh ? b.shortZh : b.nameEn.split(" ")[0]}</span>
                    </button>
                  );
                })}
              </div>
            </div>

            {(isMultiTimeMerged || canExtractPointProfile) && (
              <div className={`grid gap-1 rounded-lg bg-muted/60 p-0.5 ${isMultiTimeMerged && canExtractPointProfile ? "grid-cols-3" : "grid-cols-2"}`}>
                <button
                  type="button"
                  onClick={() => setBasinSeriesTab("profile")}
                  className={`h-6.5 rounded-md text-[10.5px] font-medium cursor-pointer transition-all ${
                    basinSeriesTab === "profile" ? "bg-background text-foreground shadow-sm" : "text-muted-foreground hover:text-foreground"
                  }`}
                >
                  {seriesCap.canPlotDepthProfile ? (zh ? "海盆均值" : "Basin Mean") : (zh ? "海盆廓线" : "Basin")}
                </button>
                {isMultiTimeMerged && (
                  <button
                    type="button"
                    onClick={() => setBasinSeriesTab("multiTs")}
                    className={`h-6.5 rounded-md text-[10.5px] font-medium cursor-pointer transition-all inline-flex items-center justify-center gap-1 ${
                      basinSeriesTab === "multiTs" ? "bg-background text-foreground shadow-sm" : "text-muted-foreground hover:text-foreground"
                    }`}
                  >
                    <Files className="size-3 text-sky-700 dark:text-sky-400" />
                    {zh ? "格点序列" : "Point TS"}
                  </button>
                )}
                {canExtractPointProfile && (
                  <button
                    type="button"
                    onClick={() => setBasinSeriesTab("pointProfile")}
                    className={`h-6.5 rounded-md text-[10.5px] font-medium cursor-pointer transition-all ${
                      basinSeriesTab === "pointProfile" ? "bg-background text-foreground shadow-sm" : "text-muted-foreground hover:text-foreground"
                    }`}
                  >
                    {zh ? "格点廓线" : "Point Profile"}
                  </button>
                )}
              </div>
            )}

            {isMultiTimeMerged && basinSeriesTab === "multiTs" ? (
              <div className="space-y-2.5 rounded-xl border border-border/70 bg-muted/25 p-2.5">
                <div className="grid grid-cols-3 gap-1.5 text-[10.5px]">
                  <label className="flex flex-col gap-0.5">
                    <span className="text-muted-foreground">{zh ? "起始年" : "Start"}</span>
                    <input
                      type="number"
                      value={mfYearStart}
                      min={multiFileInfo?.yearMin ?? 1800}
                      max={mfYearEnd}
                      onChange={(e) => setMfYearStart(Number(e.target.value))}
                      className="h-6 rounded border border-border bg-background px-1.5 font-mono tabular-nums"
                    />
                  </label>
                  <label className="flex flex-col gap-0.5">
                    <span className="text-muted-foreground">{zh ? "结束年" : "End"}</span>
                    <input
                      type="number"
                      value={mfYearEnd}
                      min={mfYearStart}
                      max={multiFileInfo?.yearMax ?? 2100}
                      onChange={(e) => setMfYearEnd(Number(e.target.value))}
                      className="h-6 rounded border border-border bg-background px-1.5 font-mono tabular-nums"
                    />
                  </label>
                  <label className="flex flex-col gap-0.5">
                    <span className="text-muted-foreground">{zh ? "采样步长" : "Stride"}</span>
                    <select
                      value={mfStride}
                      onChange={(e) => setMfStride(Number(e.target.value))}
                      className="h-6 rounded border border-border bg-background px-1 font-mono"
                    >
                      <option value={1}>{zh ? "逐月 (1)" : "1 mo"}</option>
                      <option value={3}>{zh ? "逐季 (3)" : "3 mo"}</option>
                      <option value={6}>{zh ? "半年 (6)" : "6 mo"}</option>
                      <option value={12}>{zh ? "逐年 (12)" : "12 mo"}</option>
                    </select>
                  </label>
                </div>

                {isDepth && zArray && zArray.length > 0 && (
                  <div className="flex items-center justify-between gap-2 text-[10.5px]">
                    <span className="text-muted-foreground shrink-0">{zh ? "深度层" : "Depth"}</span>
                    <select
                      value={mfDepthIdx}
                      onChange={(e) => setMfDepthIdx(Number(e.target.value))}
                      className="h-6 flex-1 rounded border border-border bg-background px-1.5 font-mono tabular-nums"
                    >
                      {Array.from(zArray).map((zv, zi) => (
                        <option key={zi} value={zi}>
                          #{zi + 1} · {Number(zv).toFixed(1)} {dimUnits[zIdx] || "m"}
                        </option>
                      ))}
                    </select>
                  </div>
                )}

                <div className="flex items-center gap-1.5 text-[10.5px]">
                  <span className="text-muted-foreground shrink-0">{zh ? "纬度" : "Lat"}</span>
                  <input
                    type="text"
                    value={gridLat}
                    placeholder={probeInfo && Number.isFinite(probeInfo.lat) ? probeInfo.lat.toFixed(1) : "0"}
                    onChange={(e) => setGridLat(e.target.value)}
                    className="h-6 w-16 rounded border border-border bg-background px-1.5 font-mono tabular-nums"
                  />
                  <span className="text-muted-foreground shrink-0">{zh ? "经度" : "Lon"}</span>
                  <input
                    type="text"
                    value={gridLon}
                    placeholder={probeInfo && Number.isFinite(probeInfo.lon) ? probeInfo.lon.toFixed(1) : "-150"}
                    onChange={(e) => setGridLon(e.target.value)}
                    className="h-6 w-16 rounded border border-border bg-background px-1.5 font-mono tabular-nums"
                  />
                  <Button
                    size="sm"
                    disabled={mfBusyTs}
                    onClick={() => void handleExtractMultiPointTs()}
                    className="h-6.5 px-2.5 text-[10.5px] gap-1 ml-auto shrink-0 cursor-pointer"
                  >
                    {mfBusyTs && <Loader2 className="size-3 animate-spin" />}
                    {zh ? "提取序列" : "Extract"}
                  </Button>
                </div>

                {mfError && (
                  <div className="text-[10.5px] text-rose-700 dark:text-rose-400 bg-rose-500/10 border border-rose-500/30 rounded px-2 py-1">
                    {mfError}
                  </div>
                )}

                {mfTsResult && (() => {
                  const pts = mfTsResult.values.map((v, i) => ({ x: mfTsResult.xValues[i], y: v })).filter((p): p is { x: number; y: number } => p.y !== null && Number.isFinite(p.y));
                  if (pts.length < 2) {
                    return (
                      <div className="inline-flex items-center justify-center gap-1 w-full text-[10.5px] text-muted-foreground py-3">
                        <span>{zh ? "陆地 / 缺测" : "Land / NaN"}</span>
                        <InfoTip content={zh ? "请点击海域像元或修改经纬度后重试。" : "Click an ocean cell or adjust lat/lon."} />
                      </div>
                    );
                  }
                  const w = 410, h = 132, pL = 42, pR = 12, pT = 10, pB = 22;
                  const pW = w - pL - pR, pH = h - pT - pB;
                  const yMin0 = Math.min(...pts.map((p) => p.y));
                  const yMax0 = Math.max(...pts.map((p) => p.y));
                  const pad = (yMax0 - yMin0 || 1) * 0.08;
                  const yMin = yMin0 - pad, yMax = yMax0 + pad;
                  const xMin = pts[0].x, xMax = pts[pts.length - 1].x;
                  const spanYr = xMax - xMin;
                  const toX = (x: number) => pL + ((x - xMin) / (spanYr || 1)) * pW;
                  const toY = (y: number) => pT + (1 - (y - yMin) / (yMax - yMin || 1)) * pH;
                  let dPath = "";
                  mfTsResult.values.forEach((v, i) => {
                    if (v === null || !Number.isFinite(v)) return;
                    dPath += `${dPath ? "L" : "M"}${toX(mfTsResult.xValues[i]).toFixed(1)},${toY(v).toFixed(1)}`;
                  });
                  return (
                    <div className="space-y-1.5">
                      <svg viewBox={`0 0 ${w} ${h}`} className="w-full h-[132px] rounded-lg bg-background/60 border border-border/60">
                        {[0, 0.5, 1].map((f) => (
                          <g key={f}>
                            <line x1={pL} x2={pL + pW} y1={pT + f * pH} y2={pT + f * pH} stroke="currentColor" strokeOpacity={0.1} />
                            <text x={pL - 5} y={pT + f * pH + 3} textAnchor="end" fontSize={9} className="fill-muted-foreground font-mono">
                              {fmtNum(yMax - f * (yMax - yMin), 2)}
                            </text>
                          </g>
                        ))}
                        <path d={dPath} fill="none" stroke="#38bdf8" strokeWidth={1.6} />
                        {mfTsResult.values.length <= 24 && mfTsResult.values.map((v, i) =>
                          v !== null && Number.isFinite(v) ? (
                            <circle key={i} cx={toX(mfTsResult.xValues[i])} cy={toY(v)} r={2.3} fill="#38bdf8" />
                          ) : null
                        )}
                        {mfTsResult.trend && spanYr >= 2 && (
                          <line
                            x1={toX(xMin)} y1={toY(mfTsResult.trend.intercept + mfTsResult.trend.slopePerYear * xMin)}
                            x2={toX(xMax)} y2={toY(mfTsResult.trend.intercept + mfTsResult.trend.slopePerYear * xMax)}
                            stroke="#f97316" strokeWidth={1.4} strokeDasharray="4 3"
                          />
                        )}
                        <text x={pL} y={h - 6} fontSize={9} className="fill-muted-foreground font-mono">{mfTsResult.labels[0]}</text>
                        <text x={pL + pW} y={h - 6} textAnchor="end" fontSize={9} className="fill-muted-foreground font-mono">{mfTsResult.labels[mfTsResult.labels.length - 1]}</text>
                      </svg>
                      <div className="flex items-center justify-between gap-2 text-[10px] font-mono tabular-nums text-muted-foreground">
                        <span className="truncate">
                          {mfTsResult.lat.toFixed(1)}°, {mfTsResult.lon.toFixed(1)}°
                          {mfTsResult.depth !== null ? ` · ${mfTsResult.depth.toFixed(1)}m` : ""}
                          {` · ${mfTsResult.validCount}pts · ${(mfTsResult.elapsedMs / 1000).toFixed(2)}s`}
                          {mfTsResult.trend && (
                            spanYr >= 2
                              ? ` · ${mfTsResult.trend.slopePerDecade.toFixed(3)}/10yr (p=${mfTsResult.trend.pValue < 0.001 ? "<0.001" : mfTsResult.trend.pValue.toFixed(3)})`
                              : (zh ? " · 单年内季节变化" : " · intra-annual")
                          )}
                        </span>
                        <Button
                          variant="outline"
                          size="sm"
                          className="h-6 px-2 text-[10px] gap-1 shrink-0 cursor-pointer"
                          onClick={() =>
                            exportSeriesToCsv(
                              `${mfTsResult.variable}_timeseries_${mfTsResult.lat.toFixed(1)}_${mfTsResult.lon.toFixed(1)}.csv`,
                              "date",
                              `${mfTsResult.variable}${mfTsResult.unit ? `_${mfTsResult.unit}` : ""}`,
                              mfTsResult.labels,
                              mfTsResult.values.map((v) => (v === null ? NaN : v))
                            )
                          }
                        >
                          <Download className="size-3" />
                          CSV
                        </Button>
                      </div>
                    </div>
                  );
                })()}
              </div>
            ) : canExtractPointProfile && basinSeriesTab === "pointProfile" ? (
              <div className="space-y-2.5 rounded-xl border border-border/70 bg-muted/25 p-2.5">
                {timeDimInfo && timeDimInfo.len > 1 && (
                  <div className="flex items-center justify-between gap-2 text-[10.5px]">
                    <span className="text-muted-foreground shrink-0">{zh ? "时间步" : "Time"}</span>
                    <div className="flex items-center gap-1 flex-1 min-w-0">
                      <button
                        type="button"
                        disabled={mfTimeIdx <= 0 || mfBusyProf}
                        onClick={() => {
                          const n = Math.max(0, mfTimeIdx - 1);
                          setMfTimeIdx(n);
                          if (mfProfResult) void handleExtractPointProfile(undefined, undefined, n);
                        }}
                        className="h-6 w-6 rounded border border-border bg-background hover:bg-muted disabled:opacity-40 cursor-pointer"
                      >
                        ‹
                      </button>
                      {timeDimInfo.len <= 24 ? (
                        <select
                          value={mfTimeIdx}
                          onChange={(e) => {
                            const n = Number(e.target.value);
                            setMfTimeIdx(n);
                            if (mfProfResult) void handleExtractPointProfile(undefined, undefined, n);
                          }}
                          className="h-6 flex-1 rounded border border-border bg-background px-1.5 font-mono tabular-nums"
                        >
                          {timeDimInfo.labels.map((lbl, k) => (
                            <option key={k} value={k}>
                              {lbl} ({k + 1}/{timeDimInfo.len})
                            </option>
                          ))}
                        </select>
                      ) : (
                        <div className="flex items-center gap-1.5 flex-1 min-w-0">
                          <input
                            type="range"
                            min={0}
                            max={timeDimInfo.len - 1}
                            value={mfTimeIdx}
                            onChange={(e) => setMfTimeIdx(Number(e.target.value))}
                            className="flex-1"
                          />
                          <span className="font-mono tabular-nums text-[10px] shrink-0">
                            {timeDimInfo.labels[mfTimeIdx]}
                          </span>
                        </div>
                      )}
                      <button
                        type="button"
                        disabled={mfTimeIdx >= timeDimInfo.len - 1 || mfBusyProf}
                        onClick={() => {
                          const n = Math.min(timeDimInfo.len - 1, mfTimeIdx + 1);
                          setMfTimeIdx(n);
                          if (mfProfResult) void handleExtractPointProfile(undefined, undefined, n);
                        }}
                        className="h-6 w-6 rounded border border-border bg-background hover:bg-muted disabled:opacity-40 cursor-pointer"
                      >
                        ›
                      </button>
                    </div>
                  </div>
                )}

                <div className="flex items-center gap-1.5 text-[10.5px]">
                  <span className="text-muted-foreground shrink-0">{zh ? "纬度" : "Lat"}</span>
                  <input
                    type="text"
                    value={gridLat}
                    placeholder={probeInfo && Number.isFinite(probeInfo.lat) ? probeInfo.lat.toFixed(1) : "0"}
                    onChange={(e) => setGridLat(e.target.value)}
                    className="h-6 w-16 rounded border border-border bg-background px-1.5 font-mono tabular-nums"
                  />
                  <span className="text-muted-foreground shrink-0">{zh ? "经度" : "Lon"}</span>
                  <input
                    type="text"
                    value={gridLon}
                    placeholder={probeInfo && Number.isFinite(probeInfo.lon) ? probeInfo.lon.toFixed(1) : "-150"}
                    onChange={(e) => setGridLon(e.target.value)}
                    className="h-6 w-16 rounded border border-border bg-background px-1.5 font-mono tabular-nums"
                  />
                  <Button
                    size="sm"
                    disabled={mfBusyProf}
                    onClick={() => void handleExtractPointProfile()}
                    className="h-6.5 px-2.5 text-[10.5px] gap-1 ml-auto shrink-0 cursor-pointer"
                  >
                    {mfBusyProf && <Loader2 className="size-3 animate-spin" />}
                    {zh ? "提取廓线" : "Extract"}
                  </Button>
                </div>

                {mfProfError && (
                  <div className="text-[10.5px] text-rose-700 dark:text-rose-400 bg-rose-500/10 border border-rose-500/30 rounded px-2 py-1">
                    {mfProfError}
                  </div>
                )}

                {mfProfResult && (() => {
                  const pts = mfProfResult.depths
                    .map((d, i) => ({ depth: d, val: mfProfResult.values[i] }))
                    .filter((p): p is { depth: number; val: number } => p.val !== null && Number.isFinite(p.val));
                  if (pts.length < 2) {
                    return (
                      <div className="inline-flex items-center justify-center gap-1 w-full text-[10.5px] text-muted-foreground py-3">
                        <span>{zh ? "陆地 / 缺测" : "Land / NaN"}</span>
                        <InfoTip content={zh ? "该格点有效深度层不足，请选择海域格点。" : "Insufficient wet depth levels; pick an ocean cell."} />
                      </div>
                    );
                  }
                  const w = 410, h = 166, pL = 48, pR = 14, pT = 18, pB = 22;
                  const pW = w - pL - pR, pH = h - pT - pB;
                  const vMin0 = Math.min(...pts.map((p) => p.val));
                  const vMax0 = Math.max(...pts.map((p) => p.val));
                  const vPad = (vMax0 - vMin0 || 1) * 0.08;
                  const vMin = vMin0 - vPad, vMax = vMax0 + vPad;
                  const dMin = Math.min(...pts.map((p) => p.depth));
                  const dMax = Math.max(...pts.map((p) => p.depth));
                  const toX = (v: number) => pL + ((v - vMin) / (vMax - vMin || 1)) * pW;
                  // Oceanographic convention: depth increases DOWNWARD
                  const toY = (d: number) => pT + ((d - dMin) / (dMax - dMin || 1)) * pH;
                  const dPath = pts.map((p, i) => `${i === 0 ? "M" : "L"}${toX(p.val).toFixed(1)},${toY(p.depth).toFixed(1)}`).join("");
                  const unitStr = mfProfResult.unit || "";
                  return (
                    <div className="space-y-1.5">
                      <svg viewBox={`0 0 ${w} ${h}`} className="w-full h-[166px] rounded-lg bg-background/60 border border-border/60">
                        {/* X-axis value ticks along top */}
                        {[0, 0.5, 1].map((f) => {
                          const x = pL + f * pW;
                          return (
                            <g key={`x${f}`}>
                              <line x1={x} x2={x} y1={pT} y2={pT + pH} stroke="currentColor" strokeOpacity={0.08} />
                              <text x={x} y={pT - 5} textAnchor={f === 0 ? "start" : f === 1 ? "end" : "middle"} fontSize={9} className="fill-muted-foreground font-mono">
                                {fmtNum(vMin + f * (vMax - vMin), 2)}
                              </text>
                            </g>
                          );
                        })}
                        {/* Y-axis depth ticks downward */}
                        {[0, 0.25, 0.5, 0.75, 1].map((f) => {
                          const y = pT + f * pH;
                          const dv = dMin + f * (dMax - dMin);
                          return (
                            <g key={`y${f}`}>
                              <line x1={pL} x2={pL + pW} y1={y} y2={y} stroke="currentColor" strokeOpacity={0.1} />
                              <text x={pL - 5} y={y + 3} textAnchor="end" fontSize={9} className="fill-muted-foreground font-mono">
                                {dv >= 100 ? dv.toFixed(0) : dv.toFixed(1)}
                              </text>
                            </g>
                          );
                        })}
                        <path d={dPath} fill="none" stroke="#10b981" strokeWidth={1.8} />
                        {pts.map((p, i) => (
                          <circle key={i} cx={toX(p.val)} cy={toY(p.depth)} r={2.0} fill="#10b981" />
                        ))}
                        <text x={pL + pW / 2} y={h - 5} textAnchor="middle" fontSize={9} className="fill-muted-foreground font-mono">
                          {`${mfProfResult.variable}${unitStr ? ` [${unitStr}]` : ""} · ${mfProfResult.timeLabel}`}
                        </text>
                      </svg>
                      <div className="flex items-center justify-between gap-2 text-[10px] font-mono tabular-nums text-muted-foreground">
                        <span className="truncate">
                          {mfProfResult.lat.toFixed(1)}°, {mfProfResult.lon.toFixed(1)}° · {mfProfResult.timeLabel} · {mfProfResult.validCount}/{mfProfResult.totalCount}层
                          {mfProfResult.surfaceVal !== null && ` · 表${fmtNum(mfProfResult.surfaceVal, 2)}`}
                          {mfProfResult.bottomVal !== null && ` · 底${fmtNum(mfProfResult.bottomVal, 2)}`}
                        </span>
                        <Button
                          variant="outline"
                          size="sm"
                          className="h-6 px-2 text-[10px] gap-1 shrink-0 cursor-pointer"
                          onClick={() =>
                            exportSeriesToCsv(
                              `${mfProfResult.variable}_profile_${mfProfResult.timeLabel}_${mfProfResult.lat.toFixed(1)}_${mfProfResult.lon.toFixed(1)}.csv`,
                              `depth_${mfProfResult.depthUnit || "m"}`,
                              `${mfProfResult.variable}${mfProfResult.unit ? `_${mfProfResult.unit}` : ""}`,
                              mfProfResult.depths.map((d) => String(d)),
                              mfProfResult.values.map((v) => (v === null ? NaN : v))
                            )
                          }
                        >
                          <Download className="size-3" />
                          CSV
                        </Button>
                      </div>
                    </div>
                  );
                })()}
              </div>
            ) : seriesCap.canPlotAny1DSeries ? (
              <>
                <div className="flex items-center justify-between text-[10.5px] text-muted-foreground">
                  <span className="inline-flex items-center gap-1.5 font-medium text-foreground">
                    <span>
                      {seriesCap.seriesKind === "profile"
                        ? (zh ? "均值廓线" : "Mean Profile")
                        : (zh ? "均值序列" : "Mean Series")}
                    </span>
                    {seriesCap.seriesKind === "profile" && (
                      <span className="font-mono text-[9.5px] text-muted-foreground font-normal">
                        {dimNames[zIdx] ?? "depth"}{dimUnits[zIdx] ? ` · ${dimUnits[zIdx]}` : ""}
                      </span>
                    )}
                    <InfoTip
                      content={
                        zh
                          ? "按 cos(纬度) 面积加权计算当前选中海盆的区域平均值。"
                          : "cos(lat) area-weighted mean over the selected basin."
                      }
                    />
                  </span>
                  {seriesCap.seriesKind === "profile" && seriesCap.isSingleTimestep && !isMultiTimeMerged && (
                    <span
                      title={zh ? "文件仅含 1 个时间步，无时间序列" : "Single timestep — no time series"}
                      className="px-1.5 py-0.5 rounded-md bg-muted/70 text-muted-foreground text-[9.5px] font-medium"
                    >
                      {zh ? "单期" : "1 step"}
                    </span>
                  )}
                </div>
                {renderSeriesSvg()}
              </>
            ) : (
              <div className="rounded-xl border border-dashed border-border/70 bg-muted/20 px-3 py-3 text-center text-[11px] text-muted-foreground inline-flex items-center justify-center gap-1.5 w-full">
                <span>{zh ? "单期数据" : "Single Step"}</span>
                <InfoTip
                  content={
                    zh
                      ? `仅含 ${seriesCap.timeDimLength ?? seriesCap.zLength} 个时间步/层级，无法绘制曲线；上方海盆空间隔离仍正常可用。`
                      : `Only ${seriesCap.timeDimLength ?? seriesCap.zLength} step available; curve disabled, basin masking stays active.`
                  }
                />
              </div>
            )}

            {series && (
              <div className="flex items-center justify-between gap-2 text-[10.5px] font-mono tabular-nums text-muted-foreground">
                <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                  <span>{zh ? "像元" : "Cells"}: {series.validPixels.toLocaleString()}</span>
                  {series.areaKm2 > 0 && (
                    <span>{zh ? "面积" : "Area"}: {(series.areaKm2 / 1e6).toFixed(1)}×10⁶ km²</span>
                  )}
                  {seriesCap.canComputeTrend && series.trend && (
                    <span className="text-orange-500 font-semibold">
                      {zh ? "趋势" : "Trend"}: {((series.slopePerDecade ?? 0) * rawSf).toFixed(3)}/10yr · R²={series.trend.r2.toFixed(2)} · p={series.trend.pValue < 0.001 ? "<0.001" : series.trend.pValue.toFixed(3)}
                    </span>
                  )}
                </div>
                <Button
                  variant="outline"
                  size="sm"
                  className="h-6 px-2 text-[10.5px] gap-1 shrink-0 cursor-pointer"
                  onClick={() =>
                    exportSeriesToCsv(
                      `${variable ?? "var"}_${seriesCap.seriesKind}_${BASIN_BY_ID[selectedBasinId]?.key ?? "global"}.csv`,
                      isDepth ? (dimNames[zIdx] ?? "depth") : "time",
                      `${variable ?? "value"}${units[0] ? `_${units[0]}` : ""}`,
                      series.labels,
                      series.values.map((v) => v * rawSf)
                    )
                  }
                >
                  <Download className="size-3" />
                  CSV
                </Button>
              </div>
            )}
          </>
        )}

        {oceanPanelTab === "temporal" && (
          <div className="space-y-3">
            {!seriesCap.canPlotTimeSeries && !isMultiTimeMerged ? (
              <div className="py-6 px-3 text-center text-muted-foreground text-xs inline-flex items-center justify-center gap-1.5 w-full">
                <span>{zh ? "无多期时间维" : "No Time Series"}</span>
                <InfoTip
                  content={
                    seriesCap.seriesKind === "profile"
                      ? (zh
                        ? "当前变量为深度维三维场且仅含 1 个时间步；气候态 / 距平 / 趋势需时间步 ≥ 2。"
                        : "3D depth-only field (1 timestep). Climatology / anomaly / trend require ≥ 2 steps.")
                      : (zh
                        ? `仅含 ${seriesCap.timeDimLength ?? seriesCap.zLength} 个时间步/层级，无法计算气候态、距平或线性趋势。`
                        : `Only ${seriesCap.timeDimLength ?? seriesCap.zLength} step available.`)
                  }
                />
              </div>
            ) : (
              <>
                {isMultiTimeMerged && (
                  <div className="rounded-xl border border-sky-500/25 bg-sky-500/10 p-2.5 space-y-2">
                    <div className="flex items-center justify-between text-[10.5px]">
                      <span className="inline-flex items-center gap-1 font-medium text-sky-700 dark:text-sky-400">
                        <Files className="size-3.5" />
                        {zh
                          ? `多文件流式统计 · ${multiFileInfo!.fileCount} 个文件（${multiFileInfo?.yearMin ?? ""}–${multiFileInfo?.yearMax ?? ""}）`
                          : `Streaming Multi-File · ${multiFileInfo!.fileCount} files`}
                      </span>
                      <span className="text-[10px] text-muted-foreground">
                        {zh ? "峰值内存 <20MB" : "<20MB RAM"}
                      </span>
                    </div>
                    <div className="grid grid-cols-4 gap-1.5 text-[10px]">
                      <label className="flex flex-col gap-0.5">
                        <span className="text-muted-foreground">{zh ? "起始年" : "Start"}</span>
                        <input
                          type="number"
                          value={mfYearStart}
                          min={multiFileInfo?.yearMin ?? 1800}
                          max={mfYearEnd}
                          onChange={(e) => setMfYearStart(Number(e.target.value))}
                          className="h-6 rounded border border-border bg-background px-1 font-mono tabular-nums"
                        />
                      </label>
                      <label className="flex flex-col gap-0.5">
                        <span className="text-muted-foreground">{zh ? "结束年" : "End"}</span>
                        <input
                          type="number"
                          value={mfYearEnd}
                          min={mfYearStart}
                          max={multiFileInfo?.yearMax ?? 2100}
                          onChange={(e) => setMfYearEnd(Number(e.target.value))}
                          className="h-6 rounded border border-border bg-background px-1 font-mono tabular-nums"
                        />
                      </label>
                      <label className="flex flex-col gap-0.5">
                        <span className="text-muted-foreground">{zh ? "步长" : "Stride"}</span>
                        <select
                          value={mfStride}
                          onChange={(e) => setMfStride(Number(e.target.value))}
                          className="h-6 rounded border border-border bg-background px-1 font-mono"
                        >
                          <option value={1}>1m</option>
                          <option value={3}>3m</option>
                          <option value={6}>6m</option>
                          <option value={12}>12m</option>
                        </select>
                      </label>
                      <label className="flex flex-col gap-0.5">
                        <span className="text-muted-foreground">{zh ? "气候态月" : "Month"}</span>
                        <select
                          value={mfMonth}
                          onChange={(e) => setMfMonth(Number(e.target.value))}
                          className="h-6 rounded border border-border bg-background px-1 font-mono"
                        >
                          {Array.from({ length: 12 }, (_, m) => (
                            <option key={m + 1} value={m + 1}>{m + 1}{zh ? "月" : ""}</option>
                          ))}
                        </select>
                      </label>
                    </div>
                    {isDepth && zArray && zArray.length > 0 && (
                      <div className="flex items-center gap-2 text-[10px]">
                        <span className="text-muted-foreground shrink-0">{zh ? "计算深度层" : "Depth"}</span>
                        <select
                          value={mfDepthIdx}
                          onChange={(e) => setMfDepthIdx(Number(e.target.value))}
                          className="h-6 flex-1 rounded border border-border bg-background px-1.5 font-mono tabular-nums"
                        >
                          {Array.from(zArray).map((zv, zi) => (
                            <option key={zi} value={zi}>
                              #{zi + 1} · {Number(zv).toFixed(1)} {dimUnits[zIdx] || "m"}
                            </option>
                          ))}
                        </select>
                      </div>
                    )}
                  </div>
                )}

                <div className="grid grid-cols-3 gap-1.5">
                  {([
                    ["raw", zh ? "原始场" : "Raw", true],
                    ["climatology", zh ? "月气候态" : "Climatology", isMultiTimeMerged || seriesCap.canComputeClimatology],
                    ["anomaly", zh ? "去季节距平" : "Anomaly", isMultiTimeMerged || seriesCap.canComputeClimatology],
                    ["detrended", zh ? "去趋势残差" : "Detrended", !isMultiTimeMerged && seriesCap.canComputeClimatology],
                    ["annual", zh ? "多年平均" : "Annual Mean", isMultiTimeMerged || seriesCap.canComputeAnnualMean],
                    ["djf", zh ? "DJF 冬季" : "DJF Winter", isMultiTimeMerged || seriesCap.canComputeClimatology],
                    ["mam", zh ? "MAM 春季" : "MAM Spring", isMultiTimeMerged || seriesCap.canComputeClimatology],
                    ["jja", zh ? "JJA 夏季" : "JJA Summer", isMultiTimeMerged || seriesCap.canComputeClimatology],
                    ["son", zh ? "SON 秋季" : "SON Autumn", isMultiTimeMerged || seriesCap.canComputeClimatology],
                    ["trend", zh ? "线性趋势/10yr" : "Trend /10yr", isMultiTimeMerged || seriesCap.canComputeTrend],
                  ] as [TemporalMode, string, boolean][]).map(([m, label, enabled]) => (
                    <button
                      key={m}
                      type="button"
                      disabled={busyTemporal || !enabled}
                      onClick={() => handleTemporalMode(m)}
                      className={`h-8 rounded-lg border text-[11px] font-medium cursor-pointer transition-all disabled:opacity-40 disabled:cursor-not-allowed ${
                        temporalMode === m
                          ? "border-primary bg-primary text-primary-foreground shadow-sm"
                          : "border-border/70 bg-background/60 hover:bg-muted text-foreground"
                      }`}
                    >
                      {label}
                    </button>
                  ))}
                </div>
                <div className="flex items-center justify-between text-[10.5px] text-muted-foreground px-0.5">
                  <span className="inline-flex items-center gap-1">
                    {zh ? "统计模式" : "Mode"}
                    <InfoTip
                      content={
                        zh
                          ? "按文件名与 CF 日历解析月份；距平与趋势自动切换 balance 零对称色标。趋势已采用中心化 OLS 提高数值精度，但未扣除月度季节循环与时间自相关（p < 0.05 仅供参考）。"
                          : "Decodes CF/filename months. Anomaly & trend use diverging balance palette. Trend uses centered OLS; monthly seasonality & autocorrelation are not removed (p < 0.05 is indicative)."
                      }
                    />
                  </span>
                  {busyTemporal ? (
                    <span className="inline-flex items-center gap-1.5 text-sky-700 dark:text-sky-400">
                      <Loader2 className="size-3 animate-spin" />
                      <span className="font-mono tabular-nums text-[10px]">
                        {temporalProgress && temporalProgress.total > 0
                          ? `${temporalProgress.done}/${temporalProgress.total} · ${temporalProgress.pct}%`
                          : (zh ? "准备中…" : "Starting…")}
                      </span>
                      <button
                        type="button"
                        onClick={() => temporalAbortRef.current?.abort()}
                        className="px-1.5 py-0.5 rounded bg-rose-500/15 hover:bg-rose-500/25 text-rose-400 text-[10px] font-medium cursor-pointer transition-colors"
                      >
                        {zh ? "取消" : "Cancel"}
                      </button>
                    </span>
                  ) : sigPct !== null ? (
                    <span
                      title={temporalMsg ?? (zh ? "显著格点占比（OLS 双尾检验）" : "Significant grid cells (OLS two-tailed)")}
                      className="px-1.5 py-0.5 rounded-md bg-orange-500/15 text-orange-400 font-mono tabular-nums text-[10px]"
                    >
                      p&lt;0.05: {sigPct.toFixed(1)}%
                    </span>
                  ) : temporalMsg ? (
                    <span
                      title={temporalMsg}
                      className="px-1.5 py-0.5 rounded-md bg-muted/70 text-foreground font-mono text-[10px] truncate max-w-[210px]"
                    >
                      {temporalMsg}
                    </span>
                  ) : null}
                </div>
                {busyTemporal && (
                  <div className="space-y-1 px-0.5">
                    <div className="h-1.5 w-full rounded-full bg-muted overflow-hidden">
                      <div
                        className="h-full rounded-full bg-gradient-to-r from-sky-500 to-cyan-400 transition-all duration-200"
                        style={{ width: `${Math.max(4, Math.min(100, temporalProgress?.pct ?? 0))}%` }}
                      />
                    </div>
                    <div className="flex items-center justify-between text-[9.5px] font-mono tabular-nums text-muted-foreground">
                      <span className="truncate">
                        {temporalProgress?.currentLabel
                          ? `${zh ? "正在读取" : "Reading"} ${temporalProgress.currentLabel}`
                          : (zh ? "正在初始化流式任务…" : "Initializing stream…")}
                      </span>
                      <span className="shrink-0 ml-2">
                        {temporalProgress?.etaMs && temporalProgress.etaMs > 0
                          ? `${zh ? "剩余约" : "ETA"} ${(temporalProgress.etaMs / 1000).toFixed(0)}s`
                          : ""}
                      </span>
                    </div>
                  </div>
                )}
              </>
            )}
          </div>
        )}

        {oceanPanelTab === "qc" && qcStats && (
          <div className="space-y-3">
            {/* KPI grid */}
            <div className="grid grid-cols-4 gap-1.5 font-mono tabular-nums text-[10.5px]">
              {[
                ["Min", fmtNum(qcStats.min * sf)],
                ["Max", fmtNum(qcStats.max * sf)],
                ["Mean", fmtNum(qcStats.mean * sf)],
                ["Std", fmtNum(qcStats.std * sf)],
                ["P1", fmtNum(qcStats.p1 * sf)],
                ["P5", fmtNum(qcStats.p5 * sf)],
                ["P95", fmtNum(qcStats.p95 * sf)],
                ["P99", fmtNum(qcStats.p99 * sf)],
              ].map(([k, v]) => (
                <div key={k} className="rounded-lg border border-border/60 bg-muted/35 px-2 py-1.5">
                  <div className="text-[9.5px] text-muted-foreground">{k}</div>
                  <div className="font-semibold text-foreground mt-0.5">{v}</div>
                </div>
              ))}
            </div>

            <div className="flex items-center justify-between text-[10.5px] font-mono tabular-nums text-muted-foreground">
              <span>{zh ? `有效 ${(100 - qcStats.nanPct).toFixed(1)}%` : `Valid ${(100 - qcStats.nanPct).toFixed(1)}%`}</span>
              <span className="flex items-center gap-2">
                {qcStats.outlierCount > 0 && (
                  <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-md bg-amber-500/15 text-amber-500 text-[10px]">
                    <AlertTriangle className="size-3" />
                    {zh ? `离群 ${qcStats.outlierCount.toLocaleString()}` : `${qcStats.outlierCount.toLocaleString()} outliers`}
                    <InfoTip
                      iconSize={11}
                      content={
                        zh
                          ? "检测到 |z| > 4σ 的极端离群点，可拖动下方蓝/橙竖线实时裁剪色标范围。"
                          : "Extreme outliers (|z| > 4σ) detected. Drag blue/orange handles below to clip range."
                      }
                    />
                  </span>
                )}
                <span>NaN {qcStats.nanPct.toFixed(1)}%</span>
              </span>
            </div>

            {/* Interactive Histogram with draggable min/max handles */}
            <div className="space-y-1">
              <div className="flex items-center justify-between text-[10.5px] text-muted-foreground">
                <span className="inline-flex items-center gap-1">
                  {zh ? "分布直方图" : "Distribution"}
                  <InfoTip
                    content={
                      zh
                        ? "拖动蓝线（下限）或橙线（上限）可实时裁剪色标区间。"
                        : "Drag blue (min) or orange (max) handles to clip colorbar range live."
                    }
                  />
                </span>
                <button
                  type="button"
                  onClick={() => { setCScale(1); setCOffset(0); }}
                  className="text-primary hover:underline cursor-pointer"
                >
                  {zh ? "复位" : "Reset"}
                </button>
              </div>
              {(() => {
                const maxC = Math.max(1, ...qcStats.histCounts);
                const span = qcStats.histMax - qcStats.histMin || 1;
                const xMin = Math.max(0, Math.min(100, ((curMin - qcStats.histMin) / span) * 100));
                const xMax = Math.max(0, Math.min(100, ((curMax - qcStats.histMin) / span) * 100));
                return (
                  <svg
                    ref={svgRef}
                    viewBox="0 0 100 42"
                    preserveAspectRatio="none"
                    className="w-full h-[88px] rounded-lg border border-border/60 bg-muted/25 touch-none cursor-ew-resize"
                    onPointerMove={(e) => {
                      if (histDragRef.current) updateHistFromPointer(e, histDragRef.current);
                    }}
                    onPointerUp={() => { histDragRef.current = null; }}
                    onPointerLeave={() => { histDragRef.current = null; }}
                  >
                    {qcStats.histCounts.map((c, i) => {
                      const bw = 100 / qcStats.histCounts.length;
                      const bh = (c / maxC) * 36;
                      const bx = i * bw;
                      const inside = bx + bw * 0.5 >= xMin && bx + bw * 0.5 <= xMax;
                      return (
                        <rect
                          key={i}
                          x={bx + 0.15}
                          y={40 - bh}
                          width={Math.max(0.2, bw - 0.3)}
                          height={bh}
                          rx={0.3}
                          fill={inside ? "#38bdf8" : "#64748b"}
                          opacity={inside ? 0.85 : 0.3}
                        />
                      );
                    })}
                    {/* Min handle */}
                    <line
                      x1={xMin} x2={xMin} y1={0} y2={42}
                      stroke="#2563eb" strokeWidth={1.1}
                      className="cursor-ew-resize"
                      onPointerDown={(e) => {
                        histDragRef.current = "min";
                        (e.currentTarget as Element).setPointerCapture?.(e.pointerId);
                      }}
                    />
                    {/* Max handle */}
                    <line
                      x1={xMax} x2={xMax} y1={0} y2={42}
                      stroke="#f97316" strokeWidth={1.1}
                      className="cursor-ew-resize"
                      onPointerDown={(e) => {
                        histDragRef.current = "max";
                        (e.currentTarget as Element).setPointerCapture?.(e.pointerId);
                      }}
                    />
                  </svg>
                );
              })()}
            </div>
          </div>
        )}

        {oceanPanelTab === "ts" && <TSDiagramView />}
        {oceanPanelTab === "box" && <RegionBoxTab />}
      </div>
    </div>
  );
};
