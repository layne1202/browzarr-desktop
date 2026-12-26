"use client";

import React, { useEffect, useMemo, useRef, useState } from "react";
import { useShallow } from "zustand/shallow";
import { ChevronLeft, ChevronRight, Clock, Layers, Pause, Play, Files, Settings2 } from "lucide-react";
import { safeInvalidate as invalidate } from "@/lib/safeInvalidate";
import { Slider } from "@/components/ui";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { useGlobalStore } from "@/stores/GlobalStore";
import { usePlotStore } from "@/stores/PlotStore";
import { useZarrStore } from "@/stores/ZarrStore";
import { useAxisIndices } from "@/hooks";
import { useLanguageStore } from "@/lib/i18n";
import { detectVolumeAxisLayout } from "@/lib/axisOrientation";
import { computeTemporalField, decodeCFTime } from "@/lib/oceanAnalytics";
import { useAnalysisStore } from "@/stores/AnalysisStore";
import { useColormapStore } from "@/stores/ColormapStore";
import { ArrayToTexture, createDataTexture } from "@/gpu/textures";
import { GetCurrentArray } from "@/lib/helpers";
import { coarsenFlatArray, parseLoc } from "@/lib/helpers";
import { prefetchMultiFileSlice } from "@/data/zarr/GetArray";
import { showToast } from "@/lib/toast";

function formatStepLabel(
  value: number | undefined,
  unit: string | undefined,
  isTime: boolean,
  isDepth: boolean,
  idx: number
): string {
  if (value === undefined || !Number.isFinite(value)) return `#${idx + 1}`;
  if (isTime && (unit ?? "").toLowerCase().includes("since")) {
    const decoded = decodeCFTime([value], unit)?.[0];
    if (decoded?.label) return decoded.label;
  }
  if (isDepth) {
    const absV = Math.abs(value);
    const numStr = absV >= 100 ? value.toFixed(0) : absV >= 10 ? value.toFixed(1) : value.toFixed(2);
    const rawUnit = (unit ?? "").trim();
    const low = rawUnit.toLowerCase();
    const cleanUnit =
      !rawUnit || low.includes("since")
        ? "m"
        : /^met(re|er)s?$/.test(low)
          ? "m"
          : rawUnit;
    return `${numStr} ${cleanUnit}`;
  }
  return parseLoc(value, unit, true);
}

/**
 * Sleek macOS-style floating bottom Layer / Time / Depth / Multi-file scrubber.
 * - On Flat & Sphere views: scrubs the active 3D GPU texture slice instantly (0 refetch, 60 FPS).
 * - On 4D datasets & Multi-file merged time series: provides lazy single-step switching for
 *   collapsed dimensions (e.g. time across 120 merged NetCDF files) without loading all files into RAM.
 */
export const LayerBar: React.FC = () => {
  const zh = useLanguageStore((s) => s.language === "zh");
  const { plotOn, dataShape, dimArrays, dimNames, dimUnits, axisDimArrays, variable, zMeta } =
    useGlobalStore(
      useShallow((s) => ({
        plotOn: s.plotOn,
        dataShape: s.dataShape,
        dimArrays: s.dimArrays,
        dimNames: s.dimNames,
        dimUnits: s.dimUnits,
        axisDimArrays: s.axisDimArrays,
        variable: s.variable,
        zMeta: s.zMeta,
      }))
    );

  const { plotType, animProg, zSlice, coarsen, kernel, animate, activeFilePaths, multiFileInfo, sparseInfo, sparseViewMode, temporalMode, setAnimProg, setAnimate } =
    usePlotStore(
      useShallow((s) => ({
        plotType: s.plotType,
        animProg: s.animProg,
        zSlice: s.zSlice,
        coarsen: s.coarsen,
        kernel: s.kernel,
        animate: s.animate,
        activeFilePaths: s.activeFilePaths,
        multiFileInfo: s.multiFileInfo,
        sparseInfo: s.sparseInfo,
        sparseViewMode: s.sparseViewMode,
        temporalMode: s.temporalMode,
        setAnimProg: s.setAnimProg,
        setAnimate: s.setAnimate,
      }))
    );

  const { ndSlices, axisMapping, isSilentFetching, triggerSilentReFetch, setNdSlices } = useZarrStore(
    useShallow((s) => ({
      ndSlices: s.ndSlices,
      axisMapping: s.axisMapping,
      isSilentFetching: s.isSilentFetching,
      triggerSilentReFetch: s.triggerSilentReFetch,
      setNdSlices: s.setNdSlices,
    }))
  );

  const { zIdx } = useAxisIndices();
  const [fps, setFps] = useState(4);
  const [playingCollapsedDim, setPlayingCollapsedDim] = useState<number | null>(null);
  const [scrubMap, setScrubMap] = useState<Record<number, number | null>>({});
  const timerRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const mfTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const stepRef = useRef(0);

  // Active loaded 3D Z axis (instant GPU switching on Flat/Sphere)
  const zValues = useMemo(() => {
    const raw = axisDimArrays[zIdx] ?? dimArrays[zIdx];
    if (!raw || raw.length === 0) return [];
    const sliced = Array.from(raw).slice(zSlice[0], zSlice[1] ?? undefined);
    if (coarsen && kernel?.kernelDepth > 1) {
      return Array.from(coarsenFlatArray(sliced, kernel.kernelDepth));
    }
    return sliced;
  }, [axisDimArrays, dimArrays, zIdx, zSlice, coarsen, kernel?.kernelDepth]);

  const zDimName = dimNames[zIdx] ?? "";
  const zDimUnit = dimUnits[zIdx] ?? "";
  const zLayout = detectVolumeAxisLayout(zDimName, zDimUnit);
  const isZTime = zLayout === "time";
  const isZDepth = zLayout === "depth";
  const loadedZCount = dataShape.length >= 3 ? dataShape[0] : 1;
  const hasZLayers =
    plotType !== "volume" &&
    sparseViewMode !== "composite" &&
    dataShape.length >= 3 &&
    loadedZCount > 1 &&
    zValues.length > 1;

  // Collapsed 4D / Multi-file dimensions (not currently mapped to x, y, z and length > 1)
  const collapsedDims = useMemo(() => {
    const meta = (zMeta as any[])?.find((m) => m?.name === variable);
    const fullShape: number[] = Array.isArray(meta?.shape) ? meta.shape : [];
    const rank = fullShape.length || dimNames.length;
    if (rank < 3) return [];

    // Resolve active x, y, z indices exactly like GetArray.ts
    const mapped = [axisMapping.x, axisMapping.y, axisMapping.z].map((v) =>
      Number.isInteger(v) && v >= 0 && v < rank ? v : -1
    );
    const free = Array.from({ length: rank }, (_, i) => rank - 1 - i).filter(
      (i) => !mapped.includes(i)
    );
    const active = mapped.map((m) => (m >= 0 ? m : free.shift() ?? -1));

    const extras: {
      dimIdx: number;
      name: string;
      unit: string;
      length: number;
      values: ArrayLike<number>;
      curIdx: number;
      isTime: boolean;
      isDepth: boolean;
    }[] = [];

    for (let d = 0; d < rank; d++) {
      if (active.includes(d)) continue;
      const len = fullShape[d] ?? dimArrays[d]?.length ?? 0;
      if (len <= 1) continue;
      const name = dimNames[d] ?? `dim${d}`;
      const unit = dimUnits[d] ?? "";
      const layout = detectVolumeAxisLayout(name, unit);
      const sl = ndSlices?.[d];
      const curIdx = Array.isArray(sl)
        ? Math.max(0, Math.min(len - 1, sl[0] ?? 0))
        : typeof sl === "number"
          ? Math.max(0, Math.min(len - 1, sl))
          : 0;
      extras.push({
        dimIdx: d,
        name,
        unit,
        length: len,
        values: dimArrays[d] ?? [],
        curIdx,
        isTime: layout === "time",
        isDepth: layout === "depth",
      });
    }
    return extras;
  }, [zMeta, variable, dimNames, dimUnits, dimArrays, axisMapping, ndSlices]);

  const isMultiFile = activeFilePaths.length > 1;
  const visible = plotOn && (hasZLayers || collapsedDims.length > 0);

  // Publish visibility so PointProbe cleanly stacks above LayerBar
  useEffect(() => {
    usePlotStore.setState({ layerBarVisible: visible });
    return () => {
      usePlotStore.setState({ layerBarVisible: false });
    };
  }, [visible]);

  const maxZIdx = Math.max(0, zValues.length - 1);
  const curZIdx = Math.max(0, Math.min(maxZIdx, Math.round(animProg * maxZIdx)));
  stepRef.current = curZIdx;

  // Lightweight playback loop when user clicks Play on LayerBar
  useEffect(() => {
    if (!animate || !hasZLayers) {
      if (timerRef.current) {
        clearInterval(timerRef.current);
        timerRef.current = null;
      }
      return;
    }
    const ms = Math.max(80, Math.round(1000 / fps));
    timerRef.current = setInterval(() => {
      const next = (stepRef.current + 1) % Math.max(1, maxZIdx + 1);
      stepRef.current = next;
      setAnimProg(maxZIdx > 0 ? next / maxZIdx : 0);
      invalidate();
    }, ms);
    return () => {
      if (timerRef.current) {
        clearInterval(timerRef.current);
        timerRef.current = null;
      }
    };
  }, [animate, hasZLayers, maxZIdx, fps, setAnimProg]);

  const setZIdx = (idx: number) => {
    const clamped = Math.max(0, Math.min(maxZIdx, idx));
    stepRef.current = clamped;
    setAnimProg(maxZIdx > 0 ? clamped / maxZIdx : 0);
    invalidate();
  };

  const setCollapsedStep = (dimIdx: number, nextIdx: number, length: number, stopPlayback = true) => {
    const clamped = Math.max(0, Math.min(length - 1, nextIdx));
    const meta = (zMeta as any[])?.find((m) => m?.name === variable);
    const fullShape: number[] = Array.isArray(meta?.shape) ? meta.shape : [];
    const rank = Math.max(fullShape.length, dimNames.length, ndSlices.length);
    const nextSlices: [number, number][] = Array.from({ length: rank }, (_, i) => {
      const existing = ndSlices[i];
      if (Array.isArray(existing)) return [existing[0], existing[1]];
      if (typeof existing === "number") return [existing, existing + 1];
      return [0, fullShape[i] ?? 1];
    });
    nextSlices[dimIdx] = [clamped, clamped + 1];
    if (stopPlayback) {
      setAnimate(false);
      setPlayingCollapsedDim(null);
    }
    setNdSlices(nextSlices);
    // Seamless in-place update: preserves OMZ valueRange clipping, camera, depth layer, colorbar & crop!
    triggerSilentReFetch();
  };

  // Sequential async playback loop for multi-file merged time (works in Flat, Sphere & Volume!)
  // Waits for each GPU upload to finish before advancing so requests never pile up.
  useEffect(() => {
    if (playingCollapsedDim === null) {
      if (mfTimerRef.current) {
        clearTimeout(mfTimerRef.current);
        mfTimerRef.current = null;
      }
      return;
    }
    if (isSilentFetching) return;
    const dim = collapsedDims.find((d) => d.dimIdx === playingCollapsedDim);
    if (!dim || dim.length <= 1) {
      setPlayingCollapsedDim(null);
      return;
    }
    const delayMs = Math.max(120, Math.round(1000 / Math.max(1, fps)));
    // Lookahead prefetch: warm next 2 merged time frames in background while current frame displays
    const prefetch1 = (dim.curIdx + 1) % dim.length;
    const prefetch2 = (dim.curIdx + 2) % dim.length;
    prefetchMultiFileSlice(dim.dimIdx, prefetch1).then(() => {
      if (dim.length > 2 && prefetch2 !== prefetch1) {
        prefetchMultiFileSlice(dim.dimIdx, prefetch2);
      }
    });
    mfTimerRef.current = setTimeout(() => {
      const next = (dim.curIdx + 1) % dim.length;
      setCollapsedStep(dim.dimIdx, next, dim.length, false);
    }, delayMs);
    return () => {
      if (mfTimerRef.current) {
        clearTimeout(mfTimerRef.current);
        mfTimerRef.current = null;
      }
    };
  }, [playingCollapsedDim, isSilentFetching, collapsedDims, fps]);

  if (!visible) return null;

  const zLabel = formatStepLabel(zValues[curZIdx], zDimUnit, isZTime, isZDepth, curZIdx);
  const zKindText = isZTime ? (zh ? "时间" : "Time") : isZDepth ? (zh ? "深度" : "Depth") : zDimName || (zh ? "层" : "Layer");

  const showCoverageStrip =
    hasZLayers &&
    Boolean(sparseInfo) &&
    sparseInfo!.validCounts.length > 4 &&
    sparseInfo!.validCounts.length === zValues.length;
  const maxCov = showCoverageStrip
    ? Math.max(1, ...sparseInfo!.validCounts)
    : 1;

  return (
    <div
      className="fixed bottom-[56px] left-1/2 -translate-x-1/2 z-[56] flex flex-col items-center gap-1 max-w-[calc(100vw-240px)] select-none"
      onClick={(e) => e.stopPropagation()}
    >
      {/* Mini observation coverage sparkline for sparse datasets (e.g. SOCATv2025 660 months) */}
      {showCoverageStrip && (
        <div
          className="flex items-end gap-px h-[18px] w-[min(420px,62vw)] px-2 py-0.5 rounded-t-xl rounded-b-sm border border-[var(--glass-border)] bg-[var(--glass-bg)] backdrop-blur-xl cursor-pointer shadow-sm"
          title={zh ? `观测覆盖率时间条（共 ${sparseInfo!.emptyCount} 个空月；点击任意位置跳转）` : `Observation coverage (${sparseInfo!.emptyCount} empty slices; click to jump)`}
          onClick={(e) => {
            const rect = e.currentTarget.getBoundingClientRect();
            const frac = Math.max(0, Math.min(1, (e.clientX - rect.left) / Math.max(1, rect.width)));
            setAnimate(false);
            setZIdx(Math.round(frac * maxZIdx));
          }}
        >
          {(() => {
            const counts = sparseInfo!.validCounts;
            const n = counts.length;
            const bins = Math.min(n, 132);
            return Array.from({ length: bins }, (_, bi) => {
              const i0 = Math.floor((bi * n) / bins);
              const i1 = Math.max(i0 + 1, Math.floor(((bi + 1) * n) / bins));
              let best = 0;
              let hasCur = false;
              let hasPeak = false;
              for (let k = i0; k < i1; k++) {
                if (counts[k] > best) best = counts[k];
                if (k === curZIdx) hasCur = true;
                if (k === sparseInfo!.peakIdx) hasPeak = true;
              }
              const hPct = best > 0 ? Math.max(18, Math.round((best / maxCov) * 100)) : 0;
              return (
                <div
                  key={bi}
                  className={`flex-1 rounded-[1px] transition-colors ${
                    hasCur
                      ? "bg-slate-900 dark:bg-white"
                      : best === 0
                        ? "bg-rose-500/20 h-[2px]"
                        : hasPeak
                          ? "bg-amber-400/90"
                          : "bg-sky-400/75"
                  }`}
                  style={best > 0 || hasCur ? { height: `${Math.max(hasCur ? 100 : hPct, 18)}%` } : undefined}
                />
              );
            });
          })()}
        </div>
      )}
    <div
      className="flex items-center gap-2.5 max-w-full rounded-full border border-[var(--glass-border)] bg-[var(--glass-bg)] backdrop-blur-2xl px-3 py-1.5 text-[11px] text-popover-foreground shadow-[0_8px_24px_var(--glass-shadow)] transition-all duration-200"
    >
      {/* Active GPU Z-layer scrubber (instant 60 FPS on Flat & Sphere) */}
      {hasZLayers && (
        <div className="flex items-center gap-2 min-w-0">
          <span className="inline-flex items-center gap-1 text-muted-foreground font-medium shrink-0">
            {isZTime ? <Clock className="size-3.5 text-sky-400" /> : <Layers className="size-3.5 text-sky-400" />}
            <span className="hidden sm:inline">{zKindText}</span>
          </span>

          <div className="inline-flex items-center gap-0.5 shrink-0">
            <button
              type="button"
              onClick={() => { setAnimate(false); setZIdx(curZIdx - 1); }}
              disabled={curZIdx <= 0}
              className="size-6 rounded-full inline-flex items-center justify-center hover:bg-muted disabled:opacity-35 cursor-pointer transition-colors"
              title={zh ? "上一层" : "Previous layer"}
            >
              <ChevronLeft className="size-3.5" />
            </button>
            <button
              type="button"
              onClick={() => setAnimate(!animate)}
              className="size-6 rounded-full inline-flex items-center justify-center bg-primary/15 hover:bg-primary/25 text-primary cursor-pointer transition-colors"
              title={animate ? (zh ? "暂停" : "Pause") : (zh ? "播放" : "Play")}
            >
              {animate ? <Pause className="size-3" /> : <Play className="size-3 translate-x-[0.5px]" />}
            </button>
            <button
              type="button"
              onClick={() => { setAnimate(false); setZIdx(curZIdx + 1); }}
              disabled={curZIdx >= maxZIdx}
              className="size-6 rounded-full inline-flex items-center justify-center hover:bg-muted disabled:opacity-35 cursor-pointer transition-colors"
              title={zh ? "下一层" : "Next layer"}
            >
              <ChevronRight className="size-3.5" />
            </button>
          </div>

          <Slider
            value={[curZIdx]}
            min={0}
            max={maxZIdx}
            step={1}
            className="w-28 sm:w-44 md:w-52 shrink-0"
            onValueChange={(vals: number[]) => {
              const v = Array.isArray(vals) ? vals[0] : 0;
              setAnimate(false);
              setZIdx(v);
            }}
          />

          <span className="font-mono tabular-nums font-semibold text-foreground whitespace-nowrap">
            {zLabel}
          </span>
          <span className="font-mono tabular-nums text-[10px] text-muted-foreground whitespace-nowrap">
            {curZIdx + 1}/{zValues.length}
          </span>
        </div>
      )}

      {/* Collapsed 4D / Multi-file merged time dimension (lazy single-step loader) */}
      {collapsedDims.map((d, idx) => {
        const previewIdx = scrubMap[d.dimIdx] ?? d.curIdx;
        const label = formatStepLabel(d.values[previewIdx], d.unit, d.isTime, d.isDepth, previewIdx);
        const kind = d.isTime ? (zh ? "时间" : "Time") : d.isDepth ? (zh ? "深度" : "Depth") : d.name;
        const showMultiBadge = isMultiFile && (d.isTime || idx === 0);
        const skippedCount = multiFileInfo?.skippedFiles?.length ?? 0;
        const fileCountDisp = multiFileInfo?.fileCount ?? activeFilePaths.length;
        const useSlider = d.length > 24;
        return (
          <React.Fragment key={d.dimIdx}>
            {(hasZLayers || idx > 0) && <span className="h-4 w-px bg-border/70 shrink-0" />}
            <div
              className="flex items-center gap-1.5 shrink-0"
              title={
                showMultiBadge
                  ? zh
                    ? `多文件虚拟合并（${fileCountDisp} 个文件${multiFileInfo?.dateStart && multiFileInfo?.dateEnd ? `，${multiFileInfo.dateStart} ~ ${multiFileInfo.dateEnd}` : ""}）${skippedCount > 0 ? `\n已自动跳过 ${skippedCount} 个异构文件：${multiFileInfo!.skippedFiles.slice(0, 3).join("、")}` : ""}\n拖动松手后按需懒加载当前时间步`
                    : `Virtual multi-file merge (${fileCountDisp} files)${skippedCount > 0 ? ` · skipped ${skippedCount} mismatched file(s)` : ""}`
                  : undefined
              }
            >
              {showMultiBadge && (
                <span className="inline-flex items-center gap-1 rounded-full bg-sky-500/15 border border-sky-500/30 px-2 py-0.5 text-[10px] font-mono tabular-nums font-medium text-sky-700 dark:text-sky-400 whitespace-nowrap">
                  <Files className="size-3" />
                  {fileCountDisp}
                  {skippedCount > 0 && (
                    <span className="text-amber-700 dark:text-amber-400">-{skippedCount}</span>
                  )}
                </span>
              )}
              <span className="text-muted-foreground font-medium whitespace-nowrap">{kind}</span>
              <button
                type="button"
                onClick={() => setCollapsedStep(d.dimIdx, d.curIdx - 1, d.length)}
                disabled={d.curIdx <= 0}
                className="size-6 rounded-full inline-flex items-center justify-center hover:bg-muted disabled:opacity-35 cursor-pointer transition-colors"
                title={zh ? "上一步（无缝切换）" : "Previous step"}
              >
                <ChevronLeft className="size-3.5" />
              </button>
              <button
                type="button"
                onClick={() => setPlayingCollapsedDim((cur) => (cur === d.dimIdx ? null : d.dimIdx))}
                className="size-6 rounded-full inline-flex items-center justify-center bg-primary/15 hover:bg-primary/25 text-primary cursor-pointer transition-colors"
                title={
                  playingCollapsedDim === d.dimIdx
                    ? (zh ? "暂停多文件时间播放" : "Pause time playback")
                    : (zh ? "按时间播放（保留当前深度层 / 体渲染 OMZ 裁剪）" : "Play across merged time (preserves depth & OMZ clip)")
                }
              >
                {playingCollapsedDim === d.dimIdx ? <Pause className="size-3" /> : <Play className="size-3 translate-x-[0.5px]" />}
              </button>
              {useSlider ? (
                <>
                  <Slider
                    value={[previewIdx]}
                    min={0}
                    max={Math.max(0, d.length - 1)}
                    step={1}
                    className="w-24 sm:w-32 shrink-0"
                    onValueChange={(vals: number[]) => {
                      const v = Array.isArray(vals) ? vals[0] : 0;
                      setScrubMap((prev) => ({ ...prev, [d.dimIdx]: v }));
                    }}
                    onValueCommit={(vals: number[]) => {
                      const v = Array.isArray(vals) ? vals[0] : 0;
                      setScrubMap((prev) => ({ ...prev, [d.dimIdx]: null }));
                      if (v !== d.curIdx) setCollapsedStep(d.dimIdx, v, d.length);
                    }}
                  />
                  <span className="font-mono tabular-nums font-semibold text-foreground whitespace-nowrap">
                    {label}
                  </span>
                </>
              ) : (
                <select
                  value={d.curIdx}
                  onChange={(e) => setCollapsedStep(d.dimIdx, Number(e.target.value), d.length)}
                  className="h-6 rounded-full bg-muted/70 border border-border/50 px-2 text-[10.5px] font-mono tabular-nums text-foreground outline-none cursor-pointer max-w-[130px]"
                  aria-label={kind}
                >
                  {Array.from({ length: d.length }, (_, k) => (
                    <option key={k} value={k}>
                      {formatStepLabel(d.values[k], d.unit, d.isTime, d.isDepth, k)}
                    </option>
                  ))}
                </select>
              )}
              <button
                type="button"
                onClick={() => setCollapsedStep(d.dimIdx, d.curIdx + 1, d.length)}
                disabled={d.curIdx >= d.length - 1}
                className="size-6 rounded-full inline-flex items-center justify-center hover:bg-muted disabled:opacity-35 cursor-pointer transition-colors"
                title={zh ? "下一步（懒加载）" : "Next step"}
              >
                <ChevronRight className="size-3.5" />
              </button>
              <span className="font-mono tabular-nums text-[10px] text-muted-foreground whitespace-nowrap">
                {previewIdx + 1}/{d.length}
              </span>
            </div>
          </React.Fragment>
        );
      })}

      {/* One-click Raw / Anomaly / Detrended residual toggle for 3D time data */}
      {isZTime && zValues.length >= 6 && (
        <>
          <span className="h-4 w-px bg-border/70 shrink-0" />
          <div className="flex items-center gap-0.5 rounded-full bg-muted/60 p-0.5 shrink-0" title={zh ? "一键切换原始值 / 月距平 / 去趋势残差（自动使用对称发散色标）" : "Quick toggle Raw / Anomaly / Detrended"}>
            {([
              ["raw", zh ? "原始" : "Raw"],
              ["anomaly", zh ? "距平" : "Anom"],
              ["detrended", zh ? "去趋势" : "Detr"],
            ] as const).map(([mKey, mLbl]) => {
              const active = temporalMode === mKey;
              return (
                <button
                  key={mKey}
                  type="button"
                  onClick={() => {
                    const p = usePlotStore.getState();
                    const g = useGlobalStore.getState();
                    const cm = useColormapStore.getState();
                    if (mKey === "raw") {
                      p.setTemporalMode("raw");
                      p.setTemporalSigMask(null);
                      if (p.origFieldMeta) {
                        useGlobalStore.setState({
                          valueScales: [{ minVal: p.origFieldMeta.minVal, maxVal: p.origFieldMeta.maxVal }],
                          scalingFactors: [p.origFieldMeta.scaling],
                        });
                        cm.setFlipColormap(p.origFieldMeta.flipColormap);
                        cm.setColormapName(p.origFieldMeta.colormapName);
                        p.setOrigFieldMeta(null);
                      }
                      useAnalysisStore.setState({
                        analysisMode: false,
                        analysisArray: new Uint8Array(1),
                        analysisInfo: { operation: undefined, kernelOp: undefined } as any,
                      });
                      p.setCScale(1);
                      p.setCOffset(0);
                      createDataTexture();
                      invalidate();
                      showToast(zh ? "已恢复原始场" : "Restored raw field", "info");
                      return;
                    }
                    let raw: ArrayLike<number> | null = null;
                    try { raw = GetCurrentArray(); } catch { raw = null; }
                    if (!raw || g.dataShape.length !== 3) return;
                    if (!p.origFieldMeta) {
                      p.setOrigFieldMeta({
                        minVal: g.valueScales[0]?.minVal ?? 0,
                        maxVal: g.valueScales[0]?.maxVal ?? 1,
                        scaling: g.scalingFactors[0] ?? 0,
                        colormapName: cm.colormapName,
                        flipColormap: cm.flipColormap,
                      });
                    }
                    const res = computeTemporalField(raw, g.dataShape, g.dimArrays[zIdx] ?? [], g.dimUnits[zIdx], mKey);
                    if (!res) {
                      showToast(zh ? "当前时间序列不足以计算该场" : "Insufficient time steps for this mode", "warn");
                      return;
                    }
                    const sym = Math.max(Math.abs(res.minVal), Math.abs(res.maxVal)) || 1;
                    p.setTemporalMode(mKey);
                    useAnalysisStore.setState({
                      analysisMode: true,
                      analysisArray: res.data,
                      analysisInfo: { operation: zh ? res.labelZh : res.labelEn, kernelOp: undefined } as any,
                    });
                    useGlobalStore.setState({ valueScales: [{ minVal: -sym, maxVal: sym }] });
                    cm.setColormapName("balance");
                    p.setCScale(1);
                    p.setCOffset(0);
                    const tex = ArrayToTexture({ data: res.data, shape: res.shape }, { minVal: -sym, maxVal: sym }, g.useF16Textures);
                    if (tex) g.setMainTextures(tex);
                    invalidate();
                    showToast(zh ? `已切换至${res.labelZh}` : `Switched to ${res.labelEn}`, "success");
                  }}
                  className={`h-5 px-2 rounded-full text-[10px] font-medium cursor-pointer transition-all ${
                    active ? "bg-background text-foreground shadow-xs" : "text-muted-foreground hover:text-foreground"
                  }`}
                >
                  {mLbl}
                </button>
              );
            })}
          </div>
        </>
      )}

      {/* Unified playback speed settings popover (replaces redundant right-rail PlayButton) */}
      <span className="h-4 w-px bg-border/70 shrink-0" />
      <Popover>
        <PopoverTrigger asChild>
          <button
            type="button"
            className="size-6 rounded-full inline-flex items-center justify-center text-muted-foreground hover:text-foreground hover:bg-muted/70 cursor-pointer transition-colors shrink-0"
            title={zh ? "播放速度设置" : "Playback speed"}
          >
            <Settings2 className="size-3.5" />
          </button>
        </PopoverTrigger>
        <PopoverContent side="top" align="end" sideOffset={8} className="w-[180px] p-2.5 text-[11px] space-y-2 rounded-xl border border-border bg-popover shadow-xl z-[70]">
          <div className="flex items-center justify-between font-medium">
            <span>{zh ? "播放帧率" : "Speed (FPS)"}</span>
            <span className="font-mono text-primary">{fps} fps</span>
          </div>
          <div className="grid grid-cols-5 gap-1">
            {[1, 2, 4, 6, 10].map((v) => (
              <button
                key={v}
                type="button"
                onClick={() => setFps(v)}
                className={`h-6 rounded font-mono text-[10.5px] cursor-pointer transition-colors ${
                  fps === v ? "bg-primary text-primary-foreground" : "bg-muted/60 hover:bg-muted text-foreground"
                }`}
              >
                {v}
              </button>
            ))}
          </div>
        </PopoverContent>
      </Popover>
    </div>
    </div>
  );
};
