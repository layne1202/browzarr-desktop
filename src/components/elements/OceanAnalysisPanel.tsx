"use client";

import React, { useMemo, useRef, useState } from "react";
import { useShallow } from "zustand/shallow";
import { RiCloseLargeLine } from "react-icons/ri";
import { Download, GripHorizontal, AlertTriangle, RotateCcw } from "lucide-react";
import { Button } from "@/components/ui/button-enhanced";
import { useGlobalStore } from "@/stores/GlobalStore";
import { usePlotStore } from "@/stores/PlotStore";
import { useAnalysisStore } from "@/stores/AnalysisStore";
import { useColormapStore } from "@/stores/ColormapStore";
import { useAxisIndices, useDimAxis, useValueScales } from "@/hooks";
import { GetCurrentArray } from "@/lib/helpers";
import { ArrayToTexture, createDataTexture } from "@/gpu/textures";
import { useLanguageStore } from "@/lib/i18n";
import {
  OCEAN_BASINS,
  BASIN_BY_ID,
  applyBasinMaskToArray,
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
    setShowOceanPanel,
    setOceanPanelTab,
    setSelectedBasinId,
    setTemporalMode,
    setTemporalSigMask,
    setCScale,
    setCOffset,
    setCentralLon,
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
      setShowOceanPanel: s.setShowOceanPanel,
      setOceanPanelTab: s.setOceanPanelTab,
      setSelectedBasinId: s.setSelectedBasinId,
      setTemporalMode: s.setTemporalMode,
      setTemporalSigMask: s.setTemporalSigMask,
      setCScale: s.setCScale,
      setCOffset: s.setCOffset,
      setCentralLon: s.setCentralLon,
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
  const { xArray, yArray, zArray } = useDimAxis();
  // GetCurrentArray() is in raw storage row order, whereas useDimAxis().yArray is reversed when flipY=true.
  // Restore rawYArray so North/South basins are never inverted on ERA5/CMIP6/OISST descending-lat files!
  const rawYArray = useMemo(
    () => (flipY && yArray ? [...yArray].reverse() : yArray),
    [flipY, yArray]
  );

  const [panelPos, setPanelPos] = useState<{ x: number; y: number } | null>(null);
  const [busyTemporal, setBusyTemporal] = useState(false);
  const [sigPct, setSigPct] = useState<number | null>(null);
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

  if (!showOceanPanel) return null;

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

  // Compose active Ocean Basin mask + Temporal Mode cleanly without ever overwriting each other
  const applyCombinedField = (basinId: number, mode: TemporalMode) => {
    const effectiveMode: TemporalMode = isDepth || dataShape.length < 3 ? "raw" : mode;
    setSelectedBasinId(basinId);
    setTemporalMode(effectiveMode);
    setSigPct(null);
    // Clear any stale diff overlay banner when switching basin/temporal mode
    if (usePlotStore.getState().diffMeta) {
      usePlotStore.setState({ diffMeta: null });
    }
    if (!rawBase || dataShape.length < 2 || !rawYArray || !xArray) return;

    if (basinId === 0 && effectiveMode === "raw") {
      setTemporalSigMask(null);
      restoreOrigMeta();
      setCScale(1);
      setCOffset(0);
      createDataTexture();
      return;
    }

    saveOrigMetaOnce();
    const run = () => {
      const def = BASIN_BY_ID[basinId];
      if (effectiveMode === "raw") {
        // Pure basin mask on raw field
        setTemporalSigMask(null);
        const origMeta = usePlotStore.getState().origFieldMeta;
        const minV = origMeta?.minVal ?? valueScales.minVal;
        const maxV = origMeta?.maxVal ?? valueScales.maxVal;
        const scaling = origMeta?.scaling ?? (scalingFactors[0] ?? 0);
        const masked = applyBasinMaskToArray(rawBase, dataShape, basinId, rawYArray, xArray);
        useGlobalStore.setState({
          valueScales: [{ minVal: minV, maxVal: maxV }],
          scalingFactors: [scaling],
        });
        useAnalysisStore.setState({
          analysisMode: true,
          analysisArray: masked,
          analysisInfo: { operation: zh ? def.nameZh : def.nameEn, kernelOp: undefined } as any,
        });
        const tex = ArrayToTexture(
          { data: masked, shape: dataShape },
          { minVal: minV, maxVal: maxV },
          useF16Textures
        );
        if (tex) setMainTextures(tex);
        return;
      }

      // Compute temporal transformation, then optionally mask to selected basin
      const res = computeTemporalField(rawBase, dataShape, zArray ?? [], dimUnits[zIdx], effectiveMode);
      if (!res) return;
      const targetShape = res.shape.length === 2 ? [1, res.shape[0], res.shape[1]] : res.shape;
      const finalData = basinId === 0
        ? res.data
        : applyBasinMaskToArray(res.data, targetShape, basinId, rawYArray, xArray);
      let minV = res.minVal;
      let maxV = res.maxVal;
      if (basinId !== 0) {
        minV = Infinity;
        maxV = -Infinity;
        for (let i = 0; i < finalData.length; i++) {
          const v = finalData[i];
          if (Number.isFinite(v)) {
            if (v < minV) minV = v;
            if (v > maxV) maxV = v;
          }
        }
        if (!Number.isFinite(minV) || !Number.isFinite(maxV) || minV === maxV) {
          minV = res.minVal;
          maxV = res.maxVal;
        }
      }
      const modeLbl = zh ? res.labelZh : res.labelEn;
      const opLabel = basinId !== 0 ? `${zh ? def.nameZh : def.nameEn} · ${modeLbl}` : modeLbl;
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
      if (effectiveMode === "anomaly" || effectiveMode === "trend") {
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

    if (effectiveMode === "raw") {
      run();
    } else {
      setBusyTemporal(true);
      requestAnimationFrame(() => {
        try {
          run();
        } finally {
          setBusyTemporal(false);
        }
      });
    }
  };

  // Apply one-click ocean basin view mask & optionally frame Sphere toward basin center
  const handleSelectBasin = (basinId: number) => {
    const def = BASIN_BY_ID[basinId];
    if (def && plotType === "sphere") {
      setCentralLon(def.centerLon);
      const [dx, dy, dz] = lonToSphereDir(def.centerLon);
      const latRad = (def.centerLat * Math.PI) / 180;
      setCameraPreset([
        dx * Math.cos(latRad),
        Math.sin(latRad) * 0.65,
        dz * Math.cos(latRad),
      ]);
    }
    applyCombinedField(basinId, temporalMode);
  };

  // Apply Item 3 temporal transformation (preserving active basin mask)
  const handleTemporalMode = (mode: TemporalMode) => {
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

  return (
    <div
      ref={panelRef}
      style={panelPos ? { left: panelPos.x, top: panelPos.y } : { left: 68, top: 68 }}
      className="fixed z-[62] w-[460px] max-w-[92vw] rounded-2xl border border-border bg-popover/95 backdrop-blur-xl text-popover-foreground shadow-2xl overflow-hidden text-xs select-none"
      onClick={(e) => e.stopPropagation()}
    >
      {/* Draggable header */}
      <div
        className="flex items-center justify-between px-3.5 py-2.5 border-b border-border/70 cursor-move bg-muted/30"
        onPointerDown={onHeaderDown}
        onPointerMove={onHeaderMove}
        onPointerUp={onHeaderUp}
      >
        <div className="flex items-center gap-2">
          <GripHorizontal className="size-3.5 text-muted-foreground" />
          <span className="font-semibold text-xs">
            {zh ? "海洋科研分析工作台" : "Ocean Analytics"}
          </span>
          <span className="font-mono text-[10px] text-muted-foreground">
            {variable ?? ""}
          </span>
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
        <div className="grid grid-cols-4 gap-1 rounded-xl bg-muted/60 p-0.5">
          {([
            [
              "basins",
              seriesCap.seriesKind === "profile"
                ? (zh ? "海盆廓线" : "Basins")
                : seriesCap.seriesKind === "timeseries"
                  ? (zh ? "海盆序列" : "Basins")
                  : (zh ? "海盆分区" : "Basins"),
            ],
            ["temporal", zh ? "气候态/趋势" : "Temporal"],
            ["ts", zh ? "T-S 图" : "T-S"],
            ["qc", zh ? "质检直方图" : "QC"],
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
                <span>{zh ? "Fay & McKinley (2014) 大洋分区（赤道区分南北太/大）" : "Ocean Basins (Equator split Pac/Atl)"}</span>
                {selectedBasinId !== 0 && (
                  <button
                    type="button"
                    onClick={() => handleSelectBasin(0)}
                    className="inline-flex items-center gap-1 text-primary hover:underline cursor-pointer"
                  >
                    <RotateCcw className="size-3" />
                    {zh ? "显示全球" : "Global"}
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

            {seriesCap.canPlotAny1DSeries ? (
              <>
                <div className="flex items-center justify-between text-[10.5px] text-muted-foreground">
                  <span className="font-medium text-foreground">
                    {seriesCap.seriesKind === "profile"
                      ? (zh
                        ? `区域平均垂直廓线（横轴：${dimNames[zIdx] ?? "depth"}${dimUnits[zIdx] ? ` [${dimUnits[zIdx]}]` : ""}）`
                        : `Area-Weighted Vertical Profile (${dimNames[zIdx] ?? "depth"})`)
                      : (zh ? "区域平均时间序列" : "Area-Weighted Time Series")}
                  </span>
                  {seriesCap.seriesKind === "profile" && seriesCap.isSingleTimestep && (
                    <span className="px-1.5 py-0.5 rounded bg-amber-500/15 text-amber-600 dark:text-amber-400 text-[9.5px] font-medium">
                      {zh ? "仅 1 个时间步 · 无时间序列" : "1 timestep · no time series"}
                    </span>
                  )}
                </div>
                {renderSeriesSvg()}
              </>
            ) : (
              <div className="rounded-xl border border-dashed border-border/80 bg-muted/25 px-3 py-4 text-center text-[11px] text-muted-foreground leading-relaxed">
                {zh
                  ? `当前数据仅含 ${seriesCap.timeDimLength ?? seriesCap.zLength} 个时间步 / 单个层级，无法绘制时间序列。仍可使用上方按钮一键查看各海盆空间分布。`
                  : `Only ${seriesCap.timeDimLength ?? seriesCap.zLength} timestep/level available — time series is disabled. Basin map masking remains active.`}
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
            {!seriesCap.canPlotTimeSeries ? (
              <div className="py-6 px-3 text-center text-muted-foreground text-xs leading-relaxed">
                {seriesCap.seriesKind === "profile"
                  ? (zh
                    ? `当前变量为深度维三维场${seriesCap.isSingleTimestep ? "（文件仅含 1 个时间步）" : ""}，无多期时间序列；月气候态 / 去季节距平 / 线性趋势仅适用于时间步 ≥ 2 的变量。`
                    : `Active 3D field is a depth profile${seriesCap.isSingleTimestep ? " (file has only 1 timestep)" : ""}. Climatology / anomaly / trend require a multi-step time axis.`)
                  : (zh
                    ? `当前数据仅含 ${seriesCap.timeDimLength ?? seriesCap.zLength} 个时间步 / 层级，无法计算气候态、距平或线性趋势。`
                    : `Only ${seriesCap.timeDimLength ?? seriesCap.zLength} timestep/level available. Climatology, anomaly, and trend require a multi-step time axis.`)}
              </div>
            ) : (
              <>
                <div className="grid grid-cols-3 gap-1.5">
                  {([
                    ["raw", zh ? "原始场" : "Raw", true],
                    ["climatology", zh ? "月气候态" : "Climatology", seriesCap.canComputeClimatology],
                    ["anomaly", zh ? "去季节距平" : "Anomaly", seriesCap.canComputeClimatology],
                    ["annual", zh ? "多年平均" : "Annual Mean", seriesCap.canComputeAnnualMean],
                    ["djf", zh ? "DJF 冬季" : "DJF Winter", seriesCap.canComputeClimatology],
                    ["mam", zh ? "MAM 春季" : "MAM Spring", seriesCap.canComputeClimatology],
                    ["jja", zh ? "JJA 夏季" : "JJA Summer", seriesCap.canComputeClimatology],
                    ["son", zh ? "SON 秋季" : "SON Autumn", seriesCap.canComputeClimatology],
                    ["trend", zh ? "线性趋势/10yr" : "Trend /10yr", seriesCap.canComputeTrend],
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
                <div className="rounded-xl border border-border/70 bg-muted/35 p-2.5 text-[11px] text-muted-foreground leading-relaxed">
                  {busyTemporal
                    ? (zh ? "正在计算逐格点时间统计…" : "Computing temporal field…")
                    : sigPct !== null
                      ? (zh
                        ? `已完成逐格点线性回归（已自动切换 balance 零对称色标）。显著格点 (p < 0.05) 占比：${sigPct.toFixed(1)}%。`
                        : `OLS trend map ready (auto balance diverging colormap). Significant cells (p < 0.05): ${sigPct.toFixed(1)}%.`)
                      : (zh
                        ? "自动按 CF 日历（standard / noleap / 360_day）解析月份。距平与趋势模式会自动切换 balance 零对称色标。"
                        : "Automatically decodes CF calendar months. Anomaly & trend modes auto-apply zero-symmetric balance palette.")}
                </div>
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

            <div className="flex items-center justify-between text-[11px] font-mono tabular-nums text-muted-foreground">
              <span>{zh ? `有效覆盖: ${(100 - qcStats.nanPct).toFixed(1)}% (${qcStats.validCount.toLocaleString()})` : `Valid: ${(100 - qcStats.nanPct).toFixed(1)}%`}</span>
              <span>NaN: {qcStats.nanPct.toFixed(1)}%</span>
            </div>

            {qcStats.outlierCount > 0 && (
              <div className="flex items-center gap-1.5 rounded-lg border border-amber-500/30 bg-amber-500/10 px-2.5 py-1.5 text-[11px] text-amber-600 dark:text-amber-400">
                <AlertTriangle className="size-3.5 shrink-0" />
                {zh
                  ? `检测到 ${qcStats.outlierCount.toLocaleString()} 个极端离群点 (|z| > 4σ)，可拖动下方直方图竖线裁剪显示范围。`
                  : `${qcStats.outlierCount.toLocaleString()} outliers (|z| > 4σ) detected. Drag handles below to clip range.`}
              </div>
            )}

            {/* Interactive Histogram with draggable min/max handles */}
            <div className="space-y-1">
              <div className="flex items-center justify-between text-[10.5px] text-muted-foreground">
                <span>{zh ? "拖动蓝/橙竖线实时调节色标区间" : "Drag blue/orange handles to adjust colorbar range"}</span>
                <button
                  type="button"
                  onClick={() => { setCScale(1); setCOffset(0); }}
                  className="text-primary hover:underline cursor-pointer"
                >
                  {zh ? "复位范围" : "Reset"}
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
      </div>
    </div>
  );
};
