"use client";

import React, { useState } from "react";
import { useShallow } from "zustand/shallow";
import { Copy, Check, Pin, X } from "lucide-react";
import { usePlotStore } from "@/stores/PlotStore";
import { useGlobalStore } from "@/stores/GlobalStore";
import { useLanguageStore } from "@/lib/i18n";
import { getBasinLabel } from "@/lib/oceanBasins";
import { applyUnitConversion, formatConvertedUnit } from "@/lib/unitConversion";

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
  const borderCompatible = useGlobalStore((s) => s.borderCompatible);
  const { probeInfo, probePinned, unitConversion, layerBarVisible, setProbePinned, setProbeInfo } = usePlotStore(
    useShallow((s) => ({
      probeInfo: s.probeInfo,
      probePinned: s.probePinned,
      unitConversion: s.unitConversion,
      layerBarVisible: s.layerBarVisible,
      setProbePinned: s.setProbePinned,
      setProbeInfo: s.setProbeInfo,
    }))
  );
  const [copied, setCopied] = useState(false);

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
    setTimeout(() => setCopied(false), 1200);
  };

  return (
    <div
      className={`fixed left-1/2 -translate-x-1/2 z-[64] flex items-center gap-2.5 rounded-full border border-border/65 bg-popover/88 backdrop-blur-2xl px-3.5 py-1.5 text-[11px] text-popover-foreground shadow-xl select-none transition-all duration-200 ${
        layerBarVisible ? "bottom-[104px]" : "bottom-[56px]"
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
      <span className={`font-mono font-semibold tabular-nums ${valValid ? "text-foreground" : "text-muted-foreground italic"}`}>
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
