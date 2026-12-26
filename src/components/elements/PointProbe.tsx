"use client";

import React, { useState } from "react";
import { useShallow } from "zustand/shallow";
import { Copy, Check, Pin, X, TrendingUp, Layers } from "lucide-react";
import { usePlotStore } from "@/stores/PlotStore";
import { useGlobalStore } from "@/stores/GlobalStore";
import { useZarrStore } from "@/stores/ZarrStore";
import { useLanguageStore } from "@/lib/i18n";
import { getBasinLabel } from "@/lib/oceanBasins";
import { applyUnitConversion, formatConvertedUnit } from "@/lib/unitConversion";
import { detectVolumeAxisLayout } from "@/lib/axisOrientation";
import { useAxisIndices } from "@/hooks";
import { showToast } from "@/lib/toast";

function fmtDeg(val: number, pos: string, neg: string): string {
  const dir = val >= 0 ? pos : neg;
  return `${Math.abs(val).toFixed(2)}°${dir}`;
}

function fmtDimLabel(label: string): string {
  return label.replace(/(-?\d+\.\d{3,})/g, (m) => {
    const n = Number(m);
    if (!Number.isFinite(n)) return m;
    return Math.abs(n) >= 100 ? n.toFixed(1) : n.toFixed(2);
  });
}

export const PointProbe = () => {
  const zh = useLanguageStore((s) => s.language === "zh");
  const { borderCompatible, dimNames, dimUnits } = useGlobalStore(
    useShallow((s) => ({
      borderCompatible: s.borderCompatible,
      dimNames: s.dimNames,
      dimUnits: s.dimUnits,
    }))
  );
  const ncModule = useZarrStore((s) => s.ncModule);
  const { zIdx } = useAxisIndices();
  const { probeInfo, probePinned, unitConversion, layerBarVisible, multiFileInfo, setProbePinned, setProbeInfo, setShowOceanPanel, setOceanPanelTab } = usePlotStore(
    useShallow((s) => ({
      probeInfo: s.probeInfo,
      probePinned: s.probePinned,
      unitConversion: s.unitConversion,
      layerBarVisible: s.layerBarVisible,
      multiFileInfo: s.multiFileInfo,
      setProbePinned: s.setProbePinned,
      setProbeInfo: s.setProbeInfo,
      setShowOceanPanel: s.setShowOceanPanel,
      setOceanPanelTab: s.setOceanPanelTab,
    }))
  );
  const isDepthZ = detectVolumeAxisLayout(dimNames[zIdx], dimUnits[zIdx]) === "depth";
  const canQuickTs = Boolean(ncModule?.isNative && multiFileInfo && multiFileInfo.fileCount > 1 && multiFileInfo.timeDim);
  const canQuickProf = Boolean(ncModule?.isNative && isDepthZ);
  const [copied, setCopied] = useState(false);

  const openGridMode = (mode: "multiTs" | "pointProfile") => {
    if (!probeInfo) return;
    setOceanPanelTab("basins");
    setShowOceanPanel(true);
    window.dispatchEvent(
      new CustomEvent("pelagic:open-grid-analysis", {
        detail: { mode, lat: probeInfo.lat, lon: probeInfo.lon },
      })
    );
  };

  if (!probeInfo) return null;

  const isGeo = borderCompatible && Math.abs(probeInfo.lat) <= 90.5 && Number.isFinite(probeInfo.lon);
  const coordStr = isGeo
    ? `${fmtDeg(probeInfo.lat, "N", "S")}, ${fmtDeg(probeInfo.lon, "E", "W")}`
    : `x=${Math.round(probeInfo.lon)}, y=${Math.round(probeInfo.lat)}`;
  const basinName = isGeo ? getBasinLabel(probeInfo.basinId, zh) : null;
  const valValid = probeInfo.value !== null && Number.isFinite(probeInfo.value);
  const convVal = valValid ? applyUnitConversion(probeInfo.value!, unitConversion) : NaN;
  const convUnit = formatConvertedUnit(probeInfo.unit, unitConversion);
  const valStr = valValid
    ? `${Math.abs(convVal) >= 100 ? convVal.toFixed(2) : convVal.toFixed(3)}${convUnit ? ` ${convUnit}` : ""}`
    : isGeo
      ? (zh ? "NaN / 陆地" : "NaN / Land")
      : "NaN";

  const handleCopy = () => {
    const text = isGeo
      ? `${probeInfo.lat.toFixed(3)}, ${probeInfo.lon.toFixed(3)}, ${valValid ? convVal.toPrecision(6) : "NaN"}${convUnit ? ` ${convUnit}` : ""} (${basinName})`
      : `${Math.round(probeInfo.lon)}, ${Math.round(probeInfo.lat)}, ${valValid ? convVal.toPrecision(6) : "NaN"}${convUnit ? ` ${convUnit}` : ""}`;
    navigator.clipboard?.writeText(text).catch(() => {});
    setCopied(true);
    showToast(zh ? "已复制坐标与数值" : "Copied coordinates & value", "success");
    setTimeout(() => setCopied(false), 1200);
  };

  return (
    <div
      className={`fixed bottom-[68px] left-3 lg:bottom-[58px] lg:left-[136px] z-[64] flex items-center gap-2 rounded-full border border-border/65 bg-popover/85 backdrop-blur-2xl px-3 py-1 text-[11px] text-popover-foreground shadow-xl select-none transition-all duration-200 whitespace-nowrap overflow-hidden ${
        layerBarVisible ? "max-w-[calc(100vw-24px)] lg:max-w-[calc(50vw-355px)]" : "max-w-[calc(100vw-24px)]"
      }`}
      onClick={(e) => e.stopPropagation()}
    >
      <span className={`inline-flex items-center gap-1 font-mono tabular-nums font-medium ${probePinned ? "text-primary" : "text-foreground"}`}>
        {probePinned && <Pin className="size-3 fill-primary/30" />}
        {coordStr}
      </span>
      {basinName && (
        <>
          <span className="h-3 w-px bg-border/80" />
          <span className="text-muted-foreground font-medium">{basinName}</span>
        </>
      )}
      {probeInfo.dimLabel && (
        <>
          <span className="h-3 w-px bg-border/80" />
          <span className="font-mono text-muted-foreground tabular-nums">{fmtDimLabel(probeInfo.dimLabel)}</span>
        </>
      )}
      <span className="h-3 w-px bg-border/80" />
      <span className={`font-mono font-semibold tabular-nums truncate min-w-0 ${valValid ? "text-foreground" : "text-muted-foreground italic"}`}>
        {valStr}
      </span>
      <button
        type="button"
        onClick={handleCopy}
        title={zh ? "复制坐标与数值" : "Copy coords & value"}
        className="ml-0.5 inline-flex items-center justify-center size-5 rounded-full hover:bg-muted text-muted-foreground hover:text-foreground cursor-pointer transition-colors"
      >
        {copied ? <Check className="size-3 text-emerald-500" /> : <Copy className="size-3" />}
      </button>
      {probePinned && (canQuickTs || canQuickProf) && (
        <>
          <span className="h-3 w-px bg-border/80" />
          {canQuickTs && (
            <button
              type="button"
              onClick={() => openGridMode("multiTs")}
              title={zh ? "提取当前格点与深度层的时间序列" : "Extract time series at this grid point"}
              className="inline-flex items-center gap-1 rounded-full bg-sky-500/15 hover:bg-sky-500/25 text-sky-700 dark:text-sky-400 px-2 py-0.5 text-[10px] font-medium cursor-pointer transition-colors"
            >
              <TrendingUp className="size-3" />
              {zh ? "序列" : "TS"}
            </button>
          )}
          {canQuickProf && (
            <button
              type="button"
              onClick={() => openGridMode("pointProfile")}
              title={zh ? "提取当前格点与时间步的垂直深度廓线" : "Extract depth profile at this grid point"}
              className="inline-flex items-center gap-1 rounded-full bg-emerald-500/15 hover:bg-emerald-500/25 text-emerald-700 dark:text-emerald-400 px-2 py-0.5 text-[10px] font-medium cursor-pointer transition-colors"
            >
              <Layers className="size-3" />
              {zh ? "廓线" : "Profile"}
            </button>
          )}
        </>
      )}
      {probePinned && (
        <button
          type="button"
          onClick={() => { setProbePinned(false); setProbeInfo(null); }}
          title={zh ? "取消固定" : "Unpin probe"}
          className="inline-flex items-center justify-center size-5 rounded-full hover:bg-muted text-muted-foreground hover:text-foreground cursor-pointer transition-colors"
        >
          <X className="size-3" />
        </button>
      )}
    </div>
  );
};
