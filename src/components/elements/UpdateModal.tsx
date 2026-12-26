"use client";

import React, { useCallback, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { X, RefreshCw, CheckCircle2, ArrowDownToLine, ExternalLink, AlertTriangle, ArrowRight } from "lucide-react";
import { Button } from "@/components/ui/button-enhanced";
import { usePlotStore } from "@/stores/PlotStore";
import { useLanguageStore } from "@/lib/i18n";

interface UpdateInfo {
  ok: boolean;
  hasUpdate?: boolean;
  currentVersion?: string;
  latestVersion?: string;
  releaseUrl?: string;
  notes?: string;
  assetName?: string | null;
  assetUrl?: string | null;
  assetSize?: number;
  error?: string;
}

export const UpdateModal: React.FC = () => {
  const zh = useLanguageStore((s) => s.language === "zh");
  const open = usePlotStore((s) => s.showUpdateModal);
  const setOpen = usePlotStore((s) => s.setShowUpdateModal);
  const pendingInfo = usePlotStore((s) => s.pendingUpdateInfo);
  const setPendingInfo = usePlotStore((s) => s.setPendingUpdateInfo);
  const setSkippedUpdateVersion = usePlotStore((s) => s.setSkippedUpdateVersion);

  const [phase, setPhase] = useState<"checking" | "uptodate" | "available" | "downloading" | "error">("checking");
  const phaseRef = useRef(phase);
  phaseRef.current = phase;
  const zhRef = useRef(zh);
  zhRef.current = zh;
  const usedPendingRef = useRef(false);
  const [info, setInfo] = useState<UpdateInfo | null>(null);
  const [progress, setProgress] = useState({ pct: 0, recv: 0, total: 0 });
  const [errorMsg, setErrorMsg] = useState("");

  const appVer = process.env.NEXT_PUBLIC_APP_VERSION || "0.12.7";

  const runCheck = useCallback(async () => {
    setPhase("checking");
    setErrorMsg("");
    setProgress({ pct: 0, recv: 0, total: 0 });
    const bridge = (window as any).browzarrDesktop;
    if (!bridge?.checkUpdates) {
      setInfo({
        ok: true,
        hasUpdate: false,
        currentVersion: appVer,
        latestVersion: appVer,
        releaseUrl: "https://github.com/layne1202/pelagic/releases",
      });
      setPhase("uptodate");
      return;
    }
    try {
      const res: UpdateInfo = await bridge.checkUpdates();
      if (!res?.ok) {
        setErrorMsg(res?.error || (zhRef.current ? "无法连接更新服务器" : "Unable to reach update server"));
        setPhase("error");
        return;
      }
      setInfo(res);
      setPhase(res.hasUpdate ? "available" : "uptodate");
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
      setPhase("error");
    }
  }, [appVer]);

  // One-shot silent update check on app launch (6s delay; no recurring background polling)
  useEffect(() => {
    const bridge = (window as any).browzarrDesktop;
    if (!bridge?.checkUpdates) return;
    let cancelled = false;
    const timer = setTimeout(async () => {
      try {
        const res: UpdateInfo = await bridge.checkUpdates();
        if (cancelled || !res?.ok || !res.hasUpdate || !res.latestVersion) return;
        const skipped = usePlotStore.getState().skippedUpdateVersion;
        if (skipped && skipped === res.latestVersion) return;
        if (usePlotStore.getState().showUpdateModal) return;
        setPendingInfo(res as Record<string, any>);
        setOpen(true);
      } catch {
        // Silent when offline or rate-limited
      }
    }, 6000);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [setOpen, setPendingInfo]);

  useEffect(() => {
    if (!open) {
      usedPendingRef.current = false;
      return;
    }
    if (pendingInfo) {
      usedPendingRef.current = true;
      setInfo(pendingInfo as UpdateInfo);
      setPhase(pendingInfo.hasUpdate ? "available" : "uptodate");
      setPendingInfo(null);
      return;
    }
    if (usedPendingRef.current) return;
    runCheck();
  }, [open, pendingInfo, setPendingInfo, runCheck]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && phaseRef.current !== "downloading") setOpen(false);
    };
    window.addEventListener("keydown", onKey);
    const bridge = (window as any).browzarrDesktop;
    const offProg = bridge?.onUpdateProgress?.((p: { pct: number; received: number; total: number }) => {
      setProgress({ pct: p.pct ?? 0, recv: p.received ?? 0, total: p.total ?? 0 });
    });
    return () => {
      window.removeEventListener("keydown", onKey);
      if (typeof offProg === "function") offProg();
    };
  }, [open, setOpen]);

  if (!open || typeof document === "undefined") return null;

  const handleDownload = async () => {
    const bridge = (window as any).browzarrDesktop;
    if (!info?.assetUrl || !info?.assetName || !bridge?.downloadUpdate) {
      if (info?.releaseUrl && /^https:\/\//i.test(info.releaseUrl)) window.open(info.releaseUrl, "_blank", "noopener,noreferrer");
      return;
    }
    setPhase("downloading");
    setErrorMsg("");
    try {
      const res = await bridge.downloadUpdate({
        url: info.assetUrl,
        name: info.assetName,
        size: info.assetSize || 0,
      });
      if (!res?.ok) {
        setErrorMsg(res?.error || (zh ? "下载失败，请稍后重试" : "Download failed"));
        setPhase("error");
      }
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
      setPhase("error");
    }
  };

  const fmtMB = (bytes: number) => `${(bytes / (1024 * 1024)).toFixed(1)} MB`;

  return createPortal(
    <div
      className="fixed inset-0 z-[85] flex items-center justify-center bg-black/45 backdrop-blur-[3px] p-4"
      onClick={(e) => {
        if (e.target === e.currentTarget && phase !== "downloading") setOpen(false);
      }}
    >
      <div className="w-[min(420px,94vw)] rounded-2xl border border-border/70 bg-popover/95 backdrop-blur-2xl shadow-2xl overflow-hidden text-popover-foreground">
        {/* Header */}
        <div className="flex items-center justify-between px-5 py-3.5 border-b border-border/50">
          <div className="flex items-center gap-2 text-sm font-semibold tracking-tight">
            <RefreshCw className={`size-4 text-sky-400 ${phase === "checking" ? "animate-spin" : ""}`} />
            <span>{zh ? "检查更新" : "Software Update"}</span>
          </div>
          <button
            type="button"
            disabled={phase === "downloading"}
            onClick={() => setOpen(false)}
            className="h-7 w-7 rounded-lg inline-flex items-center justify-center text-muted-foreground hover:text-foreground hover:bg-muted/60 disabled:opacity-40 cursor-pointer transition-colors"
            aria-label="Close"
          >
            <X className="size-4" />
          </button>
        </div>

        {/* Body */}
        <div className="px-5 py-6">
          {phase === "checking" && (
            <div className="flex flex-col items-center text-center gap-3 py-4">
              <div className="size-12 rounded-2xl bg-sky-500/10 border border-sky-500/20 flex items-center justify-center">
                <RefreshCw className="size-5 text-sky-400 animate-spin" />
              </div>
              <div className="space-y-1">
                <p className="text-sm font-medium">{zh ? "正在检查新版本…" : "Checking for updates…"}</p>
                <p className="text-[11px] font-mono text-muted-foreground">Pelagic v{appVer}</p>
              </div>
            </div>
          )}

          {phase === "uptodate" && (
            <div className="flex flex-col items-center text-center gap-3 py-2">
              <div className="size-12 rounded-2xl bg-emerald-500/12 border border-emerald-500/25 flex items-center justify-center">
                <CheckCircle2 className="size-6 text-emerald-400" />
              </div>
              <div className="space-y-1">
                <p className="text-[15px] font-semibold tracking-tight">
                  {zh ? "当前已是最新版本" : "You're up to date"}
                </p>
                <p className="text-xs text-muted-foreground">
                  {zh
                    ? `正在运行 Pelagic v${info?.currentVersion || appVer}`
                    : `Pelagic v${info?.currentVersion || appVer} is the newest version available.`}
                </p>
              </div>
              <div className="flex items-center gap-2 pt-3">
                <Button size="sm" variant="ghost" className="cursor-pointer text-xs" onClick={runCheck}>
                  <RefreshCw className="size-3.5 mr-1.5" />
                  {zh ? "重新检查" : "Check Again"}
                </Button>
                <Button size="sm" variant="default" className="cursor-pointer px-5 text-xs" onClick={() => setOpen(false)}>
                  {zh ? "完成" : "Done"}
                </Button>
              </div>
            </div>
          )}

          {phase === "available" && info && (
            <div className="space-y-4">
              <div className="flex items-center gap-3.5">
                <div className="size-12 shrink-0 rounded-2xl bg-sky-500/12 border border-sky-500/25 flex items-center justify-center">
                  <ArrowDownToLine className="size-5 text-sky-400" />
                </div>
                <div className="min-w-0 space-y-1">
                  <p className="text-[15px] font-semibold tracking-tight">
                    {zh ? `发现新版本 v${info.latestVersion}` : `Update available: v${info.latestVersion}`}
                  </p>
                  <div className="inline-flex items-center gap-1.5 text-[11px] font-mono text-muted-foreground bg-muted/60 px-2 py-0.5 rounded-full">
                    <span>v{info.currentVersion || appVer}</span>
                    <ArrowRight className="size-3 opacity-60" />
                    <span className="text-sky-400 font-medium">v{info.latestVersion}</span>
                  </div>
                </div>
              </div>

              {info.notes && (
                <div className="rounded-xl border border-border/60 bg-muted/35 p-3 max-h-[140px] overflow-y-auto text-[11.5px] leading-relaxed text-muted-foreground whitespace-pre-wrap">
                  {info.notes.slice(0, 1200)}
                </div>
              )}

              <div className="flex items-center justify-between pt-1">
                {info.releaseUrl ? (
                  <a
                    href={info.releaseUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex items-center gap-1 text-[11px] text-muted-foreground hover:text-foreground transition-colors"
                  >
                    <ExternalLink className="size-3" />
                    {zh ? "发布说明" : "Release Notes"}
                  </a>
                ) : (
                  <span />
                )}
                <div className="flex items-center gap-1.5">
                  <Button
                    size="sm"
                    variant="ghost"
                    className="cursor-pointer text-[11px] text-muted-foreground hover:text-foreground"
                    onClick={() => {
                      if (info?.latestVersion) setSkippedUpdateVersion(info.latestVersion);
                      setOpen(false);
                    }}
                  >
                    {zh ? "跳过此版本" : "Skip"}
                  </Button>
                  <Button size="sm" variant="ghost" className="cursor-pointer text-xs" onClick={() => setOpen(false)}>
                    {zh ? "稍后" : "Later"}
                  </Button>
                  <Button size="sm" variant="default" className="cursor-pointer text-xs" onClick={handleDownload}>
                    <ArrowDownToLine className="size-3.5 mr-1.5" />
                    {info.assetUrl
                      ? (zh ? "下载并安装" : "Download & Install")
                      : (zh ? "前往下载" : "Open Download")}
                  </Button>
                </div>
              </div>
            </div>
          )}

          {phase === "downloading" && (
            <div className="space-y-4 py-2">
              <div className="flex items-center justify-between text-xs">
                <span className="font-medium">
                  {zh ? `正在下载 v${info?.latestVersion}…` : `Downloading v${info?.latestVersion}…`}
                </span>
                <span className="font-mono tabular-nums text-sky-400 font-semibold">{progress.pct}%</span>
              </div>
              <div className="h-2 rounded-full bg-muted overflow-hidden">
                <div
                  className="h-full rounded-full bg-gradient-to-r from-sky-500 to-cyan-400 transition-all duration-200"
                  style={{ width: `${Math.max(2, Math.min(100, progress.pct))}%` }}
                />
              </div>
              <p className="text-[11px] font-mono text-muted-foreground tabular-nums text-center">
                {progress.total > 0
                  ? `${fmtMB(progress.recv)} / ${fmtMB(progress.total)}`
                  : (zh ? "正在准备安装包…" : "Preparing installer…")}
              </p>
              <p className="text-[11px] text-muted-foreground text-center">
                {zh ? "下载完成后将自动静默安装并重启。" : "Installer will launch automatically when finished."}
              </p>
            </div>
          )}

          {phase === "error" && (
            <div className="flex flex-col items-center text-center gap-3 py-2">
              <div className="size-12 rounded-2xl bg-amber-500/12 border border-amber-500/25 flex items-center justify-center">
                <AlertTriangle className="size-5 text-amber-400" />
              </div>
              <div className="space-y-1">
                <p className="text-sm font-semibold">
                  {zh ? "暂时无法完成检查" : "Update check failed"}
                </p>
                <p className="text-[11.5px] text-muted-foreground max-w-[300px] break-words">
                  {errorMsg}
                </p>
              </div>
              <div className="flex items-center gap-2 pt-2">
                <Button size="sm" variant="ghost" className="cursor-pointer text-xs" onClick={() => setOpen(false)}>
                  {zh ? "关闭" : "Close"}
                </Button>
                <Button size="sm" variant="default" className="cursor-pointer text-xs" onClick={runCheck}>
                  <RefreshCw className="size-3.5 mr-1.5" />
                  {zh ? "重试" : "Retry"}
                </Button>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>,
    document.body
  );
};
