"use client";

import React, { useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { Files, AlertTriangle, CheckCircle2, Loader2, X } from "lucide-react";
import { Button } from "@/components/ui/button-enhanced";
import { usePlotStore } from "@/stores/PlotStore";
import { useGlobalStore } from "@/stores/GlobalStore";
import { useZarrStore } from "@/stores/ZarrStore";
import { useLanguageStore } from "@/lib/i18n";
import {
  inspectMultiNativeNetCDF,
  loadMultiNativeNetCDF,
  type MultiInspectResult,
} from "@/data/loaders/loadNativeNetCDF";

export const MultiFilePreviewModal: React.FC = () => {
  const zh = useLanguageStore((s) => s.language === "zh");
  const pendingPaths = usePlotStore((s) => s.pendingMultiFiles);
  const setPendingPaths = usePlotStore((s) => s.setPendingMultiFiles);
  const [info, setInfo] = useState<MultiInspectResult | null>(null);
  const [loading, setLoading] = useState(false);
  const [merging, setMerging] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  useEffect(() => {
    if (!pendingPaths || pendingPaths.length === 0) {
      setInfo(null);
      setErr(null);
      return;
    }
    let cancelled = false;
    setLoading(true);
    setErr(null);
    inspectMultiNativeNetCDF(pendingPaths)
      .then((res) => {
        if (!cancelled) setInfo(res);
      })
      .catch((e) => {
        if (!cancelled) setErr(e instanceof Error ? e.message : String(e));
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !merging) setPendingPaths(null);
    };
    window.addEventListener("keydown", onKey);
    return () => {
      cancelled = true;
      window.removeEventListener("keydown", onKey);
    };
  }, [pendingPaths, merging, setPendingPaths]);

  if (!pendingPaths || pendingPaths.length === 0 || typeof document === "undefined") return null;

  const handleConfirm = async () => {
    const targets = info?.keptPaths?.length ? info.keptPaths : pendingPaths;
    setMerging(true);
    setErr(null);
    try {
      const ok = await loadMultiNativeNetCDF(targets);
      if (ok) {
        setPendingPaths(null);
        useGlobalStore.setState({ variable: undefined, openVariables: true });
        useZarrStore.getState().ReFetch();
      } else {
        setErr(zh ? "合并失败，请检查文件是否损坏" : "Merge failed; please verify selected files.");
      }
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e));
    } finally {
      setMerging(false);
    }
  };

  return createPortal(
    <div
      className="fixed inset-0 z-[200] flex items-center justify-center bg-black/45 backdrop-blur-[3px] p-4"
      onClick={(e) => {
        if (e.target === e.currentTarget && !merging) setPendingPaths(null);
      }}
    >
      <div className="w-[min(500px,95vw)] rounded-2xl border border-border/70 bg-popover/95 backdrop-blur-2xl shadow-2xl p-4 text-popover-foreground space-y-3">
        <div className="flex items-center justify-between border-b border-border/50 pb-2.5">
          <div className="flex items-center gap-2 text-sm font-semibold">
            <Files className="size-4 text-sky-400" />
            <span>{zh ? "多文件合并预览" : "Multi-File Merge Preview"}</span>
          </div>
          <button
            type="button"
            disabled={merging}
            onClick={() => setPendingPaths(null)}
            className="h-7 w-7 rounded-lg inline-flex items-center justify-center text-muted-foreground hover:text-foreground hover:bg-muted/60 cursor-pointer disabled:opacity-40"
            aria-label="Close"
          >
            <X className="size-4" />
          </button>
        </div>

        {loading ? (
          <div className="py-8 flex flex-col items-center gap-2 text-xs text-muted-foreground">
            <Loader2 className="size-6 animate-spin text-sky-400" />
            <span>{zh ? `正在快速检查 ${pendingPaths.length} 个文件头信息…` : `Inspecting ${pendingPaths.length} file headers…`}</span>
          </div>
        ) : err ? (
          <div className="rounded-xl border border-rose-500/30 bg-rose-500/10 p-3 text-xs text-rose-300">
            {err}
          </div>
        ) : info ? (
          <div className="space-y-3 text-xs">
            <div className="grid grid-cols-2 gap-2">
              <div className="rounded-xl border border-border/50 bg-background/50 p-2.5">
                <div className="text-[10.5px] text-muted-foreground">{zh ? "待合并文件数" : "Files to merge"}</div>
                <div className="text-base font-semibold tabular-nums">
                  {info.keptCount}
                  {info.skippedFiles.length > 0 && (
                    <span className="ml-1.5 text-[10.5px] font-normal text-amber-400">
                      ({zh ? `跳过 ${info.skippedFiles.length}` : `${info.skippedFiles.length} skipped`})
                    </span>
                  )}
                </div>
              </div>
              <div className="rounded-xl border border-border/50 bg-background/50 p-2.5">
                <div className="text-[10.5px] text-muted-foreground">{zh ? "时间跨度" : "Time span"}</div>
                <div className="text-[12.5px] font-semibold tabular-nums mt-0.5">
                  {info.timeStart && info.timeEnd ? `${info.timeStart} → ${info.timeEnd}` : (zh ? "未识别日期" : "Undetected")}
                </div>
              </div>
              <div className="rounded-xl border border-border/50 bg-background/50 p-2.5">
                <div className="text-[10.5px] text-muted-foreground">{zh ? "网格一致性" : "Grid consistency"}</div>
                <div className="mt-0.5 flex items-center gap-1 font-medium">
                  {info.gridConsistent ? (
                    <>
                      <CheckCircle2 className="size-3.5 text-emerald-400" />
                      <span className="text-emerald-400">{zh ? "一致" : "Consistent"}</span>
                    </>
                  ) : (
                    <>
                      <AlertTriangle className="size-3.5 text-amber-400" />
                      <span className="text-amber-400">{zh ? "存在差异" : "Mismatch"}</span>
                    </>
                  )}
                  {info.sampleShape && (
                    <span className="ml-1 text-[10.5px] text-muted-foreground font-mono">
                      [{info.sampleShape.join("×")}]
                    </span>
                  )}
                </div>
              </div>
              <div className="rounded-xl border border-border/50 bg-background/50 p-2.5">
                <div className="text-[10.5px] text-muted-foreground">{zh ? "缺月检测" : "Missing months"}</div>
                <div className="mt-0.5 font-medium tabular-nums">
                  {info.missingCount === 0 ? (
                    <span className="text-emerald-400">{zh ? "无缺测" : "None"}</span>
                  ) : (
                    <span className="text-amber-400">
                      {zh ? `缺失 ${info.missingCount} 个月` : `${info.missingCount} gap(s)`}
                    </span>
                  )}
                </div>
              </div>
            </div>

            {info.missingMonths.length > 0 && (
              <div className="rounded-xl border border-amber-500/30 bg-amber-500/10 px-2.5 py-2 text-[11px] text-amber-200 leading-relaxed">
                <span className="font-semibold">{zh ? "缺测月份：" : "Missing: "}</span>
                {info.missingMonths.slice(0, 12).join(", ")}
                {info.missingMonths.length > 12 ? ` … (+${info.missingMonths.length - 12})` : ""}
              </div>
            )}

            {info.skippedFiles.length > 0 && (
              <div className="rounded-xl border border-border/50 bg-background/40 px-2.5 py-2 text-[11px] text-muted-foreground">
                <span className="font-medium text-foreground/80">{zh ? "已自动过滤非同序列文件：" : "Skipped non-matching files: "}</span>
                {info.skippedFiles.slice(0, 5).join(", ")}
                {info.skippedFiles.length > 5 ? ` …` : ""}
              </div>
            )}

            {info.commonVars.length > 0 && (
              <div className="text-[11px] text-muted-foreground">
                <span className="font-medium text-foreground/80">{zh ? "共同变量：" : "Shared variables: "}</span>
                <span className="font-mono">{info.commonVars.slice(0, 10).join(", ")}{info.commonVars.length > 10 ? ` (+${info.commonVars.length - 10})` : ""}</span>
              </div>
            )}
          </div>
        ) : null}

        <div className="flex items-center justify-end gap-2 pt-1 border-t border-border/50">
          <Button type="button" size="sm" variant="ghost" disabled={merging} onClick={() => setPendingPaths(null)} className="cursor-pointer">
            {zh ? "取消" : "Cancel"}
          </Button>
          <Button
            type="button"
            size="sm"
            variant="default"
            disabled={loading || merging || Boolean(err)}
            onClick={handleConfirm}
            className="cursor-pointer"
          >
            {merging ? (
              <>
                <Loader2 className="size-3.5 animate-spin mr-1" />
                {zh ? "合并中…" : "Merging…"}
              </>
            ) : zh ? (
              `确认合并 (${info?.keptCount ?? pendingPaths.length})`
            ) : (
              `Merge (${info?.keptCount ?? pendingPaths.length})`
            )}
          </Button>
        </div>
      </div>
    </div>,
    document.body
  );
};
