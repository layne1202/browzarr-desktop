"use client";
import React, { useEffect, useMemo, useState } from "react";
import { useShallow } from "zustand/shallow";
import { RiCloseLargeLine } from "react-icons/ri";
import { Check, Copy, Download } from "lucide-react";
import { Button } from "@/components/ui/button-enhanced";
import { useGlobalStore } from "@/stores/GlobalStore";
import { usePlotStore } from "@/stores/PlotStore";
import { useZarrStore } from "@/stores/ZarrStore";
import { useAnalysisStore } from "@/stores/AnalysisStore";
import { GetCurrentArray } from "@/lib/helpers";
import { useLanguageStore } from "@/lib/i18n";

function fmtVal(val: any): string {
  if (val === null || val === undefined) return "—";
  if (Array.isArray(val)) return val.length === 1 ? String(val[0]) : `[${val.join(", ")}]`;
  if (typeof val === "object") {
    try { return JSON.stringify(val); } catch { return String(val); }
  }
  return String(val);
}

export const MetadataModal = () => {
  const zh = useLanguageStore((s) => s.language === "zh");
  const { showMetaModal, setShowMetaModal } = usePlotStore(
    useShallow((s) => ({ showMetaModal: s.showMetaModal, setShowMetaModal: s.setShowMetaModal }))
  );
  const { variable, variables, dataShape, dimNames, dimUnits, units, metadata, zMeta, scalingFactors, initStore } = useGlobalStore(
    useShallow((s) => ({
      variable: s.variable,
      variables: s.variables,
      dataShape: s.dataShape,
      dimNames: s.dimNames,
      dimUnits: s.dimUnits,
      units: s.units,
      metadata: s.metadata,
      zMeta: s.zMeta,
      scalingFactors: s.scalingFactors,
      initStore: s.initStore,
    }))
  );
  const ncModule = useZarrStore((s) => s.ncModule);
  const { analysisMode, analysisArray } = useAnalysisStore(
    useShallow((s) => ({ analysisMode: s.analysisMode, analysisArray: s.analysisArray }))
  );

  const [tab, setTab] = useState<"structure" | "vars" | "allvars" | "global">("structure");
  const [globalAttrs, setGlobalAttrs] = useState<Record<string, any> | null>(null);
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    if (!showMetaModal) return;
    let cancelled = false;
    if (ncModule && typeof ncModule.getGlobalAttributes === "function") {
      Promise.resolve(ncModule.getGlobalAttributes())
        .then((res) => { if (!cancelled) setGlobalAttrs(res && typeof res === "object" ? res : {}); })
        .catch(() => { if (!cancelled) setGlobalAttrs({}); });
    } else {
      setGlobalAttrs(metadata?.globalAttributes ?? null);
    }
    return () => { cancelled = true; };
  }, [showMetaModal, ncModule, metadata]);

  const stats = useMemo(() => {
    if (!showMetaModal) return null;
    const raw = analysisMode ? analysisArray : GetCurrentArray();
    if (!raw || raw.length === 0) return null;
    const sf = Math.pow(10, scalingFactors?.[0] ?? 0);
    let min = Infinity, max = -Infinity, sum = 0, valid = 0, nans = 0;
    const stride = Math.max(1, Math.floor(raw.length / 250000));
    for (let i = 0; i < raw.length; i += stride) {
      const v = raw[i];
      if (!Number.isFinite(v)) { nans++; continue; }
      const pv = v * sf;
      if (pv < min) min = pv;
      if (pv > max) max = pv;
      sum += pv;
      valid++;
    }
    if (valid === 0) return { min: NaN, max: NaN, mean: NaN, nanPct: 100, count: raw.length, sampled: stride > 1 };
    return {
      min,
      max,
      mean: sum / valid,
      nanPct: (nans / (valid + nans)) * 100,
      count: raw.length,
      sampled: stride > 1,
    };
  }, [showMetaModal, analysisMode, analysisArray, scalingFactors]);

  const currentVarAttrs = useMemo(() => {
    const zEntry = Array.isArray(zMeta) ? (zMeta as any[]).find((m) => m?.name === variable) : null;
    const attrObj = zEntry?.attributes ?? (metadata?.[variable ?? ""]?.attributes) ?? metadata?.attributes ?? metadata;
    if (!attrObj || typeof attrObj !== "object") return [];
    return Object.entries(attrObj).filter(([k, v]) => k !== "globalAttributes" && v !== undefined && typeof v !== "function");
  }, [zMeta, metadata, variable]);

  const allVarRows = useMemo(() => {
    if (Array.isArray(zMeta) && zMeta.length > 0) {
      return (zMeta as any[]).map((m) => ({
        name: String(m?.name ?? ""),
        dims: Array.isArray(m?.dimensions)
          ? m.dimensions.map((d: any) => (typeof d === "string" ? d : d?.name)).filter(Boolean)
          : Array.isArray(m?.dims)
            ? m.dims.map((d: any) => d?.name).filter(Boolean)
            : [],
        dimsMeta: Array.isArray(m?.dims) ? m.dims : [],
        shape: Array.isArray(m?.shape) ? m.shape.map(Number) : [],
        dtype: String(m?.dtype ?? ""),
        units: fmtVal(m?.attributes?.units ?? ""),
        longName: fmtVal(m?.attributes?.long_name ?? ""),
        chunked: Boolean(m?.chunked),
        chunks: Array.isArray(m?.chunks) ? m.chunks : [],
        attributes: m?.attributes && typeof m.attributes === "object" ? Object.entries(m.attributes) : [],
      }));
    }
    return variables.map((v) => ({
      name: v,
      dims: [] as string[],
      dimsMeta: [] as any[],
      shape: [] as number[],
      dtype: "",
      units: "",
      longName: "",
      chunked: false,
      chunks: [] as number[],
      attributes: [] as [string, any][],
    }));
  }, [zMeta, variables]);

  const uniqueDimensions = useMemo(() => {
    const map = new Map<string, { name: string; len: number; unlimited: boolean | null }>();
    for (const row of allVarRows) {
      if (row.dimsMeta.length > 0) {
        for (const d of row.dimsMeta) {
          if (!d?.name) continue;
          if (!map.has(d.name)) {
            map.set(d.name, {
              name: String(d.name),
              len: Number(d.len ?? 0),
              unlimited: typeof d.unlimited === "boolean" ? d.unlimited : null,
            });
          }
        }
      } else {
        row.dims.forEach((dname: string, idx: number) => {
          if (!map.has(dname)) {
            map.set(dname, { name: dname, len: row.shape[idx] ?? 0, unlimited: null });
          }
        });
      }
    }
    return Array.from(map.values());
  }, [allVarRows]);

  const globalEntries = useMemo(() => {
    if (!globalAttrs || typeof globalAttrs !== "object") return [];
    return Object.entries(globalAttrs);
  }, [globalAttrs]);

  // Exact plain-text structure dump matching Python netCDF4 inspection output
  const structureText = useMemo(() => {
    const label = initStore?.replace(/^local:/, "") || "dataset";
    const sep = "=".repeat(50);
    const lines: string[] = [];
    lines.push(sep);
    lines.push(`${zh ? "文件结构" : "File Structure"}: ${label}`);
    lines.push(sep);

    lines.push("");
    lines.push(zh ? "全局属性:" : "Global Attributes:");
    if (globalEntries.length === 0) {
      lines.push(zh ? "  (无)" : "  (none)");
    } else {
      for (const [k, v] of globalEntries) {
        lines.push(`  ${k}: ${fmtVal(v)}`);
      }
    }

    lines.push("");
    lines.push(zh ? "维度:" : "Dimensions:");
    if (uniqueDimensions.length === 0) {
      lines.push(zh ? "  (无)" : "  (none)");
    } else {
      for (const d of uniqueDimensions) {
        const unlim = d.unlimited === null ? (zh ? "未知" : "unknown") : d.unlimited ? (zh ? "是" : "True") : (zh ? "否" : "False");
        lines.push(`  ${d.name}: ${d.len} (${zh ? "无限" : "unlimited"}: ${unlim})`);
      }
    }

    lines.push("");
    lines.push(zh ? "变量:" : "Variables:");
    for (const v of allVarRows) {
      lines.push(`  ${v.name}:`);
      lines.push(`     ${zh ? "类型" : "dtype"}: ${v.dtype || "—"}`);
      lines.push(`     ${zh ? "维度" : "dimensions"}: (${v.dims.map((d: string) => `'${d}'`).join(", ")}${v.dims.length === 1 ? "," : ""})`);
      lines.push(`     ${zh ? "形状" : "shape"}: (${v.shape.join(", ")}${v.shape.length === 1 ? "," : ""})`);
      if (v.chunked && v.chunks.length > 0) {
        lines.push(`     ${zh ? "分块" : "chunks"}: (${v.chunks.join(", ")})`);
      }
      lines.push(`     ${zh ? "属性" : "attributes"}:`);
      if (v.attributes.length === 0) {
        lines.push(`        ${zh ? "(无)" : "(none)"}`);
      } else {
        for (const [ak, av] of v.attributes) {
          lines.push(`        ${ak}: ${fmtVal(av)}`);
        }
      }
    }
    return lines.join("\n");
  }, [initStore, globalEntries, uniqueDimensions, allVarRows, zh]);

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(structureText);
      setCopied(true);
      setTimeout(() => setCopied(false), 1600);
    } catch {
      // Fallback textarea copy
      const ta = document.createElement("textarea");
      ta.value = structureText;
      document.body.appendChild(ta);
      ta.select();
      document.execCommand("copy");
      document.body.removeChild(ta);
      setCopied(true);
      setTimeout(() => setCopied(false), 1600);
    }
  };

  const handleDownloadTxt = () => {
    const base = (initStore?.replace(/^local:/, "") || "dataset").replace(/\.[^.]+$/, "");
    const blob = new Blob([structureText], { type: "text/plain;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `${base}_structure.txt`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  };

  if (!showMetaModal) return null;

  return (
    <div
      className="fixed inset-0 z-[90] flex items-center justify-center bg-black/55 backdrop-blur-sm p-4"
      onClick={() => setShowMetaModal(false)}
    >
      <div
        className="w-full max-w-[780px] max-h-[84vh] flex flex-col rounded-2xl border border-border bg-popover text-popover-foreground shadow-2xl overflow-hidden"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between px-5 py-3.5 border-b border-border/80">
          <div className="flex items-center gap-2.5 min-w-0">
            <h2 className="text-sm font-semibold tracking-tight truncate">
              {zh ? "文件结构与元数据" : "Dataset Structure & Metadata"}
            </h2>
            {variable && (
              <span className="text-[11px] font-mono px-2 py-0.5 rounded-full bg-primary/10 text-primary border border-primary/20 shrink-0">
                {variable}{units?.[0] ? ` · ${units[0]}` : ""}
              </span>
            )}
          </div>
          <Button
            variant="ghost"
            size="icon"
            className="h-7 w-7 rounded-full cursor-pointer text-muted-foreground hover:text-foreground shrink-0"
            onClick={() => setShowMetaModal(false)}
            aria-label={zh ? "关闭" : "Close"}
          >
            <RiCloseLargeLine className="size-3.5" />
          </Button>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-2 px-5 pt-3.5">
          <div className="inline-flex flex-wrap items-center rounded-xl bg-muted/65 p-1 gap-0.5">
            {([
              ["vars", zh ? "当前变量" : "Active Variable"],
              ["allvars", zh ? `全部变量 (${allVarRows.length})` : `Variables (${allVarRows.length})`],
              ["global", zh ? `全局属性 (${globalEntries.length})` : `Global (${globalEntries.length})`],
              ["structure", zh ? "文件结构" : "Structure"],
            ] as const).map(([key, label]) => (
              <button
                key={key}
                type="button"
                onClick={() => setTab(key)}
                className={`h-7 px-3 rounded-lg text-xs font-medium cursor-pointer transition-all ${
                  tab === key
                    ? "bg-background text-foreground shadow-sm"
                    : "text-muted-foreground hover:text-foreground"
                }`}
              >
                {label}
              </button>
            ))}
          </div>
          {tab === "structure" && (
            <div className="flex items-center gap-1.5">
              <Button size="sm" variant="secondary" className="h-7 px-2.5 text-xs cursor-pointer gap-1.5" onClick={handleCopy}>
                {copied ? <Check className="size-3.5 text-emerald-500" /> : <Copy className="size-3.5" />}
                {copied ? (zh ? "已复制" : "Copied") : (zh ? "复制" : "Copy")}
              </Button>
              <Button size="sm" variant="outline" className="h-7 px-2.5 text-xs cursor-pointer gap-1.5" onClick={handleDownloadTxt}>
                <Download className="size-3.5" />
                TXT
              </Button>
            </div>
          )}
        </div>

        <div className="flex-1 overflow-y-auto px-5 py-4 space-y-4 text-xs">
          {tab === "structure" && (
            <pre className="rounded-xl border border-border/80 bg-muted/40 p-4 font-mono text-[11.5px] leading-relaxed text-foreground whitespace-pre overflow-x-auto select-text">
              {structureText}
            </pre>
          )}

          {tab === "vars" && (
            <>
              {stats && (
                <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
                  {[
                    { label: zh ? "最小值" : "Min", val: Number.isFinite(stats.min) ? stats.min.toPrecision(5) : "NaN" },
                    { label: zh ? "最大值" : "Max", val: Number.isFinite(stats.max) ? stats.max.toPrecision(5) : "NaN" },
                    { label: zh ? "均值" : "Mean", val: Number.isFinite(stats.mean) ? stats.mean.toPrecision(5) : "NaN" },
                    { label: zh ? "缺测占比" : "NaN %", val: `${stats.nanPct.toFixed(1)}%` },
                  ].map((item) => (
                    <div key={item.label} className="rounded-xl border border-border/70 bg-muted/40 px-3 py-2.5">
                      <div className="text-[10px] font-medium text-muted-foreground">{item.label}</div>
                      <div className="font-mono text-sm font-semibold text-foreground mt-0.5 tabular-nums">{item.val}</div>
                    </div>
                  ))}
                </div>
              )}

              <div className="rounded-xl border border-border/70 bg-muted/30 px-3.5 py-3 space-y-2">
                <div className="font-medium text-foreground">{zh ? "当前切片维度" : "Active Dimensions"}</div>
                <div className="flex flex-wrap gap-1.5">
                  {dimNames.map((name, i) => (
                    <span key={name + i} className="px-2 py-0.5 rounded-md bg-background border border-border/80 font-mono text-[11px] tabular-nums">
                      {name}: {dataShape[i] ?? "?"}{dimUnits[i] ? ` (${dimUnits[i]})` : ""}
                    </span>
                  ))}
                </div>
                <div className="text-[11px] text-muted-foreground tabular-nums">
                  {zh ? `总像元数：${(stats?.count ?? 0).toLocaleString()}` : `Total elements: ${(stats?.count ?? 0).toLocaleString()}`}
                  {stats?.sampled ? (zh ? "（等距抽样统计）" : " (sampled)") : ""}
                </div>
              </div>

              <div className="rounded-xl border border-border/70 overflow-hidden">
                <div className="bg-muted/50 px-3.5 py-2 font-medium border-b border-border/60">
                  {zh ? "变量属性" : "Variable Attributes"}
                </div>
                {currentVarAttrs.length === 0 ? (
                  <div className="p-3.5 text-muted-foreground">{zh ? "未读取到额外变量属性" : "No variable attributes found"}</div>
                ) : (
                  <table className="w-full text-[11px]">
                    <tbody>
                      {currentVarAttrs.map(([k, v]) => (
                        <tr key={k} className="border-t border-border/40 first:border-t-0 hover:bg-muted/30 transition-colors">
                          <td className="px-3.5 py-2 font-mono font-medium text-primary align-top whitespace-nowrap w-[160px]">{k}</td>
                          <td className="px-3.5 py-2 text-foreground break-all">{fmtVal(v)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                )}
              </div>
            </>
          )}

          {tab === "allvars" && (
            <div className="rounded-xl border border-border/70 overflow-x-auto">
              <table className="w-full text-[11px]">
                <thead className="bg-muted/55 text-muted-foreground border-b border-border/60">
                  <tr>
                    <th className="text-left font-medium px-3 py-2">{zh ? "变量名" : "Name"}</th>
                    <th className="text-left font-medium px-3 py-2">{zh ? "维度" : "Dims"}</th>
                    <th className="text-left font-medium px-3 py-2">{zh ? "形状" : "Shape"}</th>
                    <th className="text-left font-medium px-3 py-2">{zh ? "类型" : "Type"}</th>
                    <th className="text-left font-medium px-3 py-2">{zh ? "单位" : "Units"}</th>
                    <th className="text-left font-medium px-3 py-2">{zh ? "说明" : "Long Name"}</th>
                  </tr>
                </thead>
                <tbody>
                  {allVarRows.map((row) => (
                    <tr
                      key={row.name}
                      className={`border-t border-border/40 hover:bg-muted/30 transition-colors ${row.name === variable ? "bg-primary/5" : ""}`}
                    >
                      <td className="px-3 py-2 font-mono font-medium text-primary whitespace-nowrap">{row.name}</td>
                      <td className="px-3 py-2 font-mono text-muted-foreground whitespace-nowrap">{row.dims.join(", ") || "—"}</td>
                      <td className="px-3 py-2 font-mono whitespace-nowrap tabular-nums">{row.shape.join(" × ") || "—"}</td>
                      <td className="px-3 py-2 font-mono whitespace-nowrap">{row.dtype || "—"}</td>
                      <td className="px-3 py-2 whitespace-nowrap">{row.units || "—"}</td>
                      <td className="px-3 py-2 text-muted-foreground">{row.longName || "—"}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}

          {tab === "global" && (
            <div className="rounded-xl border border-border/70 overflow-hidden">
              {globalEntries.length === 0 ? (
                <div className="p-6 text-muted-foreground text-center">
                  {zh ? "当前数据源未提供全局属性" : "No global attributes available"}
                </div>
              ) : (
                <table className="w-full text-[11px]">
                  <tbody>
                    {globalEntries.map(([k, v]) => (
                      <tr key={k} className="border-t border-border/40 first:border-t-0 hover:bg-muted/30 transition-colors">
                        <td className="px-3.5 py-2 font-mono font-medium text-primary align-top whitespace-nowrap w-[180px]">{k}</td>
                        <td className="px-3.5 py-2 text-foreground break-all">{fmtVal(v)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
