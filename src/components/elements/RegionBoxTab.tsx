"use client";

import React, { useState } from "react";
import { Download, Loader2, BarChart3, Scissors } from "lucide-react";
import { Button } from "@/components/ui/button-enhanced";
import { useGlobalStore } from "@/stores/GlobalStore";
import { usePlotStore } from "@/stores/PlotStore";
import { useZarrStore } from "@/stores/ZarrStore";
import { useLanguageStore } from "@/lib/i18n";
import { useAxisIndices } from "@/hooks";
import { exportSeriesToCsv } from "@/lib/oceanAnalytics";
import { resolveRegionSliceIndices } from "@/lib/axisOrientation";
import { showToast } from "@/lib/toast";
import type { NativeNetCDFClient, RegionStatsResult } from "@/data/loaders/loadNativeNetCDF";

const PRESETS: { id: string; zh: string; en: string; lat: [number, number]; lon: [number, number] }[] = [
  { id: "kuroshio", zh: "黑潮", en: "Kuroshio", lat: [20, 42], lon: [120, 155] },
  { id: "nino34", zh: "Niño3.4", en: "Niño3.4", lat: [-5, 5], lon: [-170, -120] },
  { id: "scs", zh: "南海", en: "SCS", lat: [5, 24], lon: [105, 122] },
  { id: "nwp", zh: "西北太", en: "NW Pac", lat: [10, 50], lon: [120, 175] },
];

const fmt = (v: number | null | undefined, d = 3) => {
  if (v === null || v === undefined || !Number.isFinite(v)) return "—";
  if (Math.abs(v) >= 1000) return v.toFixed(1);
  if (Math.abs(v) >= 10) return v.toFixed(2);
  return v.toFixed(d);
};

export const RegionBoxTab: React.FC = () => {
  const zh = useLanguageStore((s) => s.language === "zh");
  const variable = useGlobalStore((s) => s.variable);
  const units = useGlobalStore((s) => s.units);
  const dataShape = useGlobalStore((s) => s.dataShape);
  const dimNames = useGlobalStore((s) => s.dimNames);
  const dimUnits = useGlobalStore((s) => s.dimUnits);
  const zMeta = useGlobalStore((s) => s.zMeta);
  const ncModule = useZarrStore((s) => s.ncModule) as NativeNetCDFClient | null;
  const ndSlices = useZarrStore((s) => s.ndSlices);
  const axisMapping = useZarrStore((s) => s.axisMapping);
  const animProg = usePlotStore((s) => s.animProg);
  const { zIdx } = useAxisIndices();

  const [latMin, setLatMin] = useState("-5");
  const [latMax, setLatMax] = useState("5");
  const [lonMin, setLonMin] = useState("-170");
  const [lonMax, setLonMax] = useState("-120");
  const [busy, setBusy] = useState(false);
  const [cropBusy, setCropBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [msg, setMsg] = useState<string | null>(null);
  const [res, setRes] = useState<RegionStatsResult | null>(null);

  const isNative = Boolean(ncModule && (ncModule as any).isNative && typeof ncModule.getRegionStats === "function");

  const getBounds = () => {
    const rawLatMin = Number(latMin);
    const rawLatMax = Number(latMax);
    const rawLonMin = Number(lonMin);
    const rawLonMax = Number(lonMax);
    return {
      latMin: rawLatMin,
      latMax: rawLatMax,
      lonMin: rawLonMin,
      lonMax: rawLonMax,
    };
  };

  const handleCompute = async () => {
    if (!variable || !isNative || !ncModule) {
      setErr(zh ? "仅原生 NetCDF 桌面端支持框选统计与裁剪导出" : "Requires native NetCDF desktop backend.");
      return;
    }
    const b = getBounds();
    if (![b.latMin, b.latMax, b.lonMin, b.lonMax].every(Number.isFinite)) {
      setErr(zh ? "请输入有效的经纬度数值" : "Enter valid numeric lat/lon bounds.");
      return;
    }
    if (b.latMin === b.latMax || b.lonMin === b.lonMax) {
      setErr(zh ? "经纬度上下界不能相同" : "Latitude/longitude min and max must differ.");
      return;
    }
    const normLatMin = Math.min(b.latMin, b.latMax);
    const normLatMax = Math.max(b.latMin, b.latMax);
    if (normLatMin !== b.latMin) {
      setLatMin(String(normLatMin));
      setLatMax(String(normLatMax));
    }
    setBusy(true);
    setErr(null);
    setMsg(null);
    try {
      const metaEntry = (Array.isArray(zMeta) ? zMeta.find((m: any) => m?.name === variable) : null) as { shape?: number[] } | null;
      const { depthIdx, timeIdx } = resolveRegionSliceIndices({
        dimNames,
        dimUnits,
        zIdx,
        dataShape,
        animProg,
        axisMapping,
        ndSlices,
        fullShape: Array.isArray(metaEntry?.shape) ? metaEntry.shape : undefined,
      });
      const data = await ncModule.getRegionStats({
        variable,
        latMin: normLatMin,
        latMax: normLatMax,
        lonMin: b.lonMin,
        lonMax: b.lonMax,
        depthIdx,
        timeIdx,
      });
      setRes(data);
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  const handleExportCsv = () => {
    if (!res) return;
    if (res.seriesLabels.length > 0) {
      exportSeriesToCsv(
        `${res.variable}_box_timeseries.csv`,
        "time",
        `${res.variable}${res.unit ? `(${res.unit})` : ""}`,
        res.seriesLabels,
        res.seriesValues.map((v) => (v === null ? NaN : v))
      );
    } else {
      exportSeriesToCsv(
        `${res.variable}_box_stats.csv`,
        "metric",
        "value",
        ["mean", "std", "min", "max", "validCount"],
        [res.mean ?? NaN, res.std ?? NaN, res.min ?? NaN, res.max ?? NaN, res.validCount]
      );
    }
    showToast(zh ? "已导出区域统计 CSV" : "Exported region CSV", "success");
  };

  const handleCropNc = async () => {
    if (!variable || !isNative || !ncModule) return;
    const b = getBounds();
    if (![b.latMin, b.latMax, b.lonMin, b.lonMax].every(Number.isFinite)) {
      setErr(zh ? "请输入有效的经纬度数值" : "Enter valid numeric lat/lon bounds.");
      return;
    }
    const bridge = (window as any).browzarrDesktop;
    setCropBusy(true);
    setErr(null);
    setMsg(null);
    try {
      let outPath = "";
      if (bridge?.saveFileDialog) {
        const picked = await bridge.saveFileDialog({
          title: zh ? "保存裁剪后的 NetCDF 文件" : "Save Cropped NetCDF",
          defaultPath: `${variable}_crop.nc`,
          filters: [{ name: "NetCDF4", extensions: ["nc"] }],
          skipWrite: true,
        });
        outPath = typeof picked === "string" ? picked : picked?.filePath || "";
      }
      if (!outPath) {
        setCropBusy(false);
        return;
      }
      const saved = await ncModule.cropExportNetCDF({
        variable,
        latMin: Math.min(b.latMin, b.latMax),
        latMax: Math.max(b.latMin, b.latMax),
        lonMin: b.lonMin,
        lonMax: b.lonMax,
        outPath,
      });
      const doneText = zh
        ? `已导出裁剪 .nc（[${saved.shape.join("×")}] · ${(saved.bytesWritten / 1024).toFixed(1)} KB）`
        : `Saved cropped .nc ([${saved.shape.join("×")}] · ${(saved.bytesWritten / 1024).toFixed(1)} KB)`;
      setMsg(doneText);
      showToast(doneText, "success");
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e));
    } finally {
      setCropBusy(false);
    }
  };

  // Inline sparkline for time series
  const renderSparkline = () => {
    if (!res || res.seriesValues.length < 2) return null;
    const vals = res.seriesValues.filter((v): v is number => v !== null && Number.isFinite(v));
    if (vals.length < 2) return null;
    const min = Math.min(...vals);
    const max = Math.max(...vals);
    const span = max - min || 1;
    const w = 310, h = 64, p = 6;
    const pts: string[] = [];
    res.seriesValues.forEach((v, i) => {
      if (v === null || !Number.isFinite(v)) return;
      const x = p + (i / Math.max(1, res.seriesValues.length - 1)) * (w - p * 2);
      const y = p + (1 - (v - min) / span) * (h - p * 2);
      pts.push(`${pts.length === 0 ? "M" : "L"}${x.toFixed(1)},${y.toFixed(1)}`);
    });
    return (
      <svg viewBox={`0 0 ${w} ${h}`} className="w-full h-16 rounded-lg border border-border/50 bg-muted/30">
        <path d={pts.join("")} fill="none" stroke="#38bdf8" strokeWidth={1.6} />
      </svg>
    );
  };

  return (
    <div className="space-y-2.5">
      <div className="flex flex-wrap gap-1">
        {PRESETS.map((pr) => (
          <button
            key={pr.id}
            type="button"
            onClick={() => {
              setLatMin(String(pr.lat[0]));
              setLatMax(String(pr.lat[1]));
              setLonMin(String(pr.lon[0]));
              setLonMax(String(pr.lon[1]));
              setErr(null);
              setMsg(null);
            }}
            className="h-6 px-2 rounded-md border border-border/60 bg-background/60 hover:bg-muted text-[10.5px] cursor-pointer"
          >
            {zh ? pr.zh : pr.en}
          </button>
        ))}
      </div>

      <div className="grid grid-cols-2 gap-2 text-[11px]">
        <label className="space-y-0.5">
          <span className="text-muted-foreground">{zh ? "南纬 (Lat Min)" : "Lat Min"}</span>
          <input
            value={latMin}
            onChange={(e) => { setLatMin(e.target.value); setErr(null); setMsg(null); }}
            onKeyDown={(e) => { if (e.key === "Enter") void handleCompute(); }}
            className="w-full h-7 rounded-md border border-input bg-background/70 px-2 font-mono text-[11px]"
          />
        </label>
        <label className="space-y-0.5">
          <span className="text-muted-foreground">{zh ? "北纬 (Lat Max)" : "Lat Max"}</span>
          <input
            value={latMax}
            onChange={(e) => { setLatMax(e.target.value); setErr(null); setMsg(null); }}
            onKeyDown={(e) => { if (e.key === "Enter") void handleCompute(); }}
            className="w-full h-7 rounded-md border border-input bg-background/70 px-2 font-mono text-[11px]"
          />
        </label>
        <label className="space-y-0.5">
          <span className="text-muted-foreground">{zh ? "西经 (Lon Min)" : "Lon Min"}</span>
          <input
            value={lonMin}
            onChange={(e) => { setLonMin(e.target.value); setErr(null); setMsg(null); }}
            onKeyDown={(e) => { if (e.key === "Enter") void handleCompute(); }}
            className="w-full h-7 rounded-md border border-input bg-background/70 px-2 font-mono text-[11px]"
          />
        </label>
        <label className="space-y-0.5">
          <span className="text-muted-foreground">{zh ? "东经 (Lon Max)" : "Lon Max"}</span>
          <input
            value={lonMax}
            onChange={(e) => { setLonMax(e.target.value); setErr(null); setMsg(null); }}
            onKeyDown={(e) => { if (e.key === "Enter") void handleCompute(); }}
            className="w-full h-7 rounded-md border border-input bg-background/70 px-2 font-mono text-[11px]"
          />
        </label>
      </div>

      <div className="flex items-center gap-1.5">
        <Button size="sm" variant="default" className="flex-1 h-7 text-[11px] cursor-pointer" onClick={handleCompute} disabled={busy || !variable}>
          {busy ? <Loader2 className="size-3.5 animate-spin mr-1" /> : <BarChart3 className="size-3.5 mr-1" />}
          {zh ? "区域加权统计" : "Compute Stats"}
        </Button>
        <Button size="sm" variant="outline" className="h-7 text-[11px] cursor-pointer px-2.5" onClick={handleCropNc} disabled={cropBusy || !isNative || !variable}>
          {cropBusy ? <Loader2 className="size-3.5 animate-spin mr-1" /> : <Scissors className="size-3.5 mr-1" />}
          {zh ? "裁剪 .nc" : "Crop .nc"}
        </Button>
      </div>

      {err && <div className="text-[11px] text-rose-400 bg-rose-500/10 border border-rose-500/25 rounded-md px-2 py-1">{err}</div>}
      {msg && <div className="text-[11px] text-emerald-400 bg-emerald-500/10 border border-emerald-500/25 rounded-md px-2 py-1">{msg}</div>}

      {res && (
        <div className="space-y-2 rounded-xl border border-border/60 bg-background/40 p-2.5">
          <div className="grid grid-cols-2 gap-x-3 gap-y-1 text-[11px] tabular-nums">
            <div className="flex justify-between"><span className="text-muted-foreground">{zh ? "加权均值" : "Mean"}</span><span className="font-mono font-semibold">{fmt(res.mean)} {res.unit || units[0] || ""}</span></div>
            <div className="flex justify-between"><span className="text-muted-foreground">{zh ? "标准差" : "Std"}</span><span className="font-mono">{fmt(res.std)}</span></div>
            <div className="flex justify-between"><span className="text-muted-foreground">{zh ? "最小" : "Min"}</span><span className="font-mono">{fmt(res.min)}</span></div>
            <div className="flex justify-between"><span className="text-muted-foreground">{zh ? "最大" : "Max"}</span><span className="font-mono">{fmt(res.max)}</span></div>
            <div className="flex justify-between"><span className="text-muted-foreground">{zh ? "有效格点" : "Valid"}</span><span className="font-mono">{res.validCount}/{res.totalCount}</span></div>
            {res.trendPerDecade !== null && (
              <div className="flex justify-between"><span className="text-muted-foreground">{zh ? "趋势/10a" : "Trend/dec"}</span><span className="font-mono text-amber-300">{fmt(res.trendPerDecade)}</span></div>
            )}
          </div>
          {renderSparkline()}
          <Button size="sm" variant="ghost" className="w-full h-6 text-[10.5px] cursor-pointer" onClick={handleExportCsv}>
            <Download className="size-3 mr-1" />
            {zh ? "导出区域统计 / 时间序列 CSV" : "Export CSV"}
          </Button>
        </div>
      )}
    </div>
  );
};
