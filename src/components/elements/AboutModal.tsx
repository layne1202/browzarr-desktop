"use client";

import React, { useEffect, useMemo, useState } from "react";
import { createPortal } from "react-dom";
import { X, Copy, Check } from "lucide-react";
import { usePlotStore } from "@/stores/PlotStore";
import { useLanguageStore } from "@/lib/i18n";

export const AboutModal: React.FC = () => {
  const zh = useLanguageStore((s) => s.language === "zh");
  const open = usePlotStore((s) => s.showAboutModal);
  const setOpen = usePlotStore((s) => s.setShowAboutModal);
  const [copied, setCopied] = useState(false);

  const appVer = process.env.NEXT_PUBLIC_APP_VERSION || "0.12.1";

  const envInfo = useMemo(() => {
    if (typeof window === "undefined") return { platform: "—", ram: "—" };
    const bridge = (window as any).browzarrDesktop;
    const platMap: Record<string, string> = {
      win32: "Windows (x64)",
      darwin: "macOS",
      linux: "Linux",
    };
    const p = bridge?.platform ? (platMap[bridge.platform] || bridge.platform) : "Web Browser";
    const ram = bridge?.totalMemGB ? `${bridge.totalMemGB} GB` : "—";
    return { platform: p, ram };
  }, [open]);

  useEffect(() => {
    if (!open) return;
    setCopied(false);
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpen(false);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, setOpen]);

  if (!open || typeof document === "undefined") return null;

  const handleCopyDiag = async () => {
    const text = `Pelagic v${appVer}\nPlatform: ${envInfo.platform}\nRAM: ${envInfo.ram}\nEngine: WebGPU + native netCDF4/HDF5`;
    try {
      await navigator.clipboard.writeText(text);
    } catch {
      const ta = document.createElement("textarea");
      ta.value = text;
      document.body.appendChild(ta);
      ta.select();
      document.execCommand("copy");
      document.body.removeChild(ta);
    }
    setCopied(true);
    setTimeout(() => setCopied(false), 1600);
  };

  return createPortal(
    <div
      className="fixed inset-0 z-[85] flex items-center justify-center bg-black/45 backdrop-blur-[3px] p-4"
      onClick={(e) => {
        if (e.target === e.currentTarget) setOpen(false);
      }}
    >
      <div className="relative w-[min(390px,94vw)] rounded-2xl border border-border/70 bg-popover/95 backdrop-blur-2xl shadow-2xl overflow-hidden text-popover-foreground">
        <button
          type="button"
          onClick={() => setOpen(false)}
          className="absolute top-3.5 right-3.5 h-7 w-7 rounded-lg inline-flex items-center justify-center text-muted-foreground hover:text-foreground hover:bg-muted/60 cursor-pointer transition-colors z-10"
          aria-label="Close"
        >
          <X className="size-4" />
        </button>

        {/* Hero */}
        <div className="relative px-6 pt-8 pb-6 flex flex-col items-center text-center bg-gradient-to-b from-sky-500/[0.06] via-transparent to-transparent">
          <div className="size-[76px] rounded-[20px] overflow-hidden shadow-[0_12px_32px_-8px_rgba(0,0,0,0.45)] ring-1 ring-white/10 mb-4 bg-background/40">
            <img src="./pelagic-icon.png" alt="Pelagic" className="w-full h-full object-cover" />
          </div>
          <div className="flex items-center gap-2">
            <h2 className="text-xl font-semibold tracking-tight">Pelagic</h2>
            <span className="px-2 py-0.5 rounded-full text-[10.5px] font-mono font-medium bg-sky-500/12 text-sky-700 dark:text-sky-400 border border-sky-500/25">
              v{appVer}
            </span>
          </div>
          <p className="mt-2 text-xs text-muted-foreground leading-relaxed max-w-[300px]">
            {zh
              ? "面向海洋与大气科研的高性能多维 NetCDF4 / HDF5 与 WebGPU 可视化桌面端。"
              : "High-performance desktop visualization toolkit for multidimensional NetCDF4 / HDF5 ocean & atmospheric datasets."}
          </p>
        </div>

        {/* Spec card */}
        <div className="px-5 pb-5 space-y-3">
          <div className="rounded-xl border border-border/60 bg-muted/35 divide-y divide-border/50 text-xs">
            <div className="flex items-center justify-between px-3.5 py-2">
              <span className="text-muted-foreground">{zh ? "作者" : "Author"}</span>
              <span className="font-medium">layne</span>
            </div>
            <div className="flex items-center justify-between px-3.5 py-2">
              <span className="text-muted-foreground">{zh ? "运行平台" : "Platform"}</span>
              <span className="font-mono text-[11px]">{envInfo.platform}</span>
            </div>
            <div className="flex items-center justify-between px-3.5 py-2">
              <span className="text-muted-foreground">{zh ? "系统内存" : "Memory"}</span>
              <span className="font-mono text-[11px] tabular-nums">{envInfo.ram}</span>
            </div>
            <div className="flex items-center justify-between px-3.5 py-2">
              <span className="text-muted-foreground">{zh ? "开源许可" : "License"}</span>
              <span className="font-mono text-[11px]">Apache-2.0</span>
            </div>
          </div>

          <div className="flex flex-wrap justify-center gap-1.5">
            {["WebGPU", "Three.js TSL", "netCDF4 / HDF5", "Electron"].map((tag) => (
              <span
                key={tag}
                className="px-2 py-0.5 rounded-md bg-muted/60 border border-border/50 text-[10px] font-mono text-muted-foreground"
              >
                {tag}
              </span>
            ))}
          </div>

          <div className="flex items-center justify-between pt-2 border-t border-border/50">
            <span className="text-[10.5px] text-muted-foreground">© 2026 layne</span>
            <button
              type="button"
              onClick={handleCopyDiag}
              className="inline-flex items-center gap-1 h-7 px-2.5 rounded-lg text-[11px] font-medium text-muted-foreground hover:text-foreground hover:bg-muted/60 cursor-pointer transition-colors"
            >
              {copied ? <Check className="size-3 text-emerald-400" /> : <Copy className="size-3" />}
              {copied ? (zh ? "已复制" : "Copied") : (zh ? "复制环境信息" : "Copy Diagnostics")}
            </button>
          </div>
        </div>
      </div>
    </div>,
    document.body
  );
};
