"use client";

import React, { useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Search, Command } from "lucide-react";
import { usePlotStore } from "@/stores/PlotStore";
import { useGlobalStore } from "@/stores/GlobalStore";
import { useColormapStore } from "@/stores/ColormapStore";
import { useLanguageStore } from "@/lib/i18n";
import { IDENTITY_CONVERSION, UNIT_PRESETS } from "@/lib/unitConversion";
import { performFullReset, prepareCleanToolMode } from "@/lib/resetState";
import { lonToSphereDir } from "@/data/geo/projectionPresets";
import { BASIN_BY_ID } from "@/lib/oceanBasins";

interface CmdItem {
  id: string;
  keywords: string;
  labelZh: string;
  labelEn: string;
  categoryZh: string;
  categoryEn: string;
  run: () => void;
}

export const CommandPalette = () => {
  const zh = useLanguageStore((s) => s.language === "zh");
  const open = usePlotStore((s) => s.showCommandPalette);
  const setOpen = usePlotStore((s) => s.setShowCommandPalette);
  const [query, setQuery] = useState("");
  const [activeIdx, setActiveIdx] = useState(0);
  const inputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        setOpen(!usePlotStore.getState().showCommandPalette);
      } else if (e.key === "Escape" && usePlotStore.getState().showCommandPalette) {
        setOpen(false);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [setOpen]);

  useEffect(() => {
    if (open) {
      setQuery("");
      setActiveIdx(0);
      setTimeout(() => inputRef.current?.focus(), 20);
    }
  }, [open]);

  const commands = useMemo<CmdItem[]>(() => {
    const ps = usePlotStore.getState;
    const cm = useColormapStore.getState;
    const gs = useGlobalStore.getState;

    const items: CmdItem[] = [
      // Views
      { id: "view-sphere", keywords: "sphere globe 球面", labelZh: "切换到球面地球视图", labelEn: "Switch to Sphere Globe", categoryZh: "视图", categoryEn: "View", run: () => { ps().setPlotType("sphere"); ps().setUseOrtho(false); } },
      { id: "view-flat", keywords: "flat map 平面", labelZh: "切换到平面地图视图", labelEn: "Switch to Flat Map", categoryZh: "视图", categoryEn: "View", run: () => { ps().setPlotType("flat"); ps().setUseOrtho(true); } },
      { id: "view-vol", keywords: "volume 3d cube 体渲染", labelZh: "切换到 3D 体渲染视图", labelEn: "Switch to 3D Volume", categoryZh: "视图", categoryEn: "View", run: () => { ps().setPlotType("volume"); ps().setUseOrtho(false); } },
      { id: "reset-all", keywords: "reset r 重置 初始", labelZh: "完全重置视图与叠加态", labelEn: "Full Reset View & Overlays", categoryZh: "视图", categoryEn: "View", run: () => performFullReset() },

      // Basins (actually isolate selected basin via instant GPU mask + frame Sphere without hijacking centralLon)
      ...([
        { id: "basin-all", bid: 0, kw: "global all basin 全球", zh: "显示全球海域", en: "Show Global Ocean" },
        { id: "basin-npac", bid: 2, kw: "pac npac pacific 北太平洋 太平洋", zh: "隔离并定位：北太平洋", en: "Isolate & Focus: North Pacific" },
        { id: "basin-spac", bid: 6, kw: "spac pacific 南太平洋 太平洋", zh: "隔离并定位：南太平洋", en: "Isolate & Focus: South Pacific" },
        { id: "basin-natl", bid: 3, kw: "atl natl atlantic 北大西洋 大西洋", zh: "隔离并定位：北大西洋", en: "Isolate & Focus: North Atlantic" },
        { id: "basin-satl", bid: 7, kw: "satl atlantic 南大西洋 大西洋", zh: "隔离并定位：南大西洋", en: "Isolate & Focus: South Atlantic" },
        { id: "basin-ind", bid: 4, kw: "ind indian 印度洋", zh: "隔离并定位：印度洋", en: "Isolate & Focus: Indian Ocean" },
        { id: "basin-so", bid: 5, kw: "so southern 南大洋", zh: "隔离并定位：南大洋", en: "Isolate & Focus: Southern Ocean" },
        { id: "basin-arc", bid: 1, kw: "arctic 北冰洋", zh: "隔离并定位：北冰洋", en: "Isolate & Focus: Arctic Ocean" },
      ].map((b) => ({
        id: b.id,
        keywords: b.kw,
        labelZh: b.zh,
        labelEn: b.en,
        categoryZh: "海盆",
        categoryEn: "Basin",
        run: () => {
          prepareCleanToolMode("ocean");
          ps().setShowOceanPanel(true);
          ps().setOceanPanelTab("basins");
          ps().setSelectedBasinId(b.bid);
          const def = BASIN_BY_ID[b.bid];
          if (def && ps().plotType === "sphere") {
            const [dx, , dz] = lonToSphereDir(def.centerLon);
            const latRad = (def.centerLat * Math.PI) / 180;
            ps().setCameraPreset([
              dx * Math.cos(latRad),
              Math.sin(latRad) * 0.65,
              dz * Math.cos(latRad),
            ]);
          }
        },
      }))),

      // Analysis & view tools
      { id: "tool-stats", keywords: "stats compute math operation mean std slope corr 统计 运算 计算 均值", labelZh: "统计与运算（GPU 降维 / 卷积 / 相关性）", labelEn: "Stats & Compute (GPU Ops)", categoryZh: "工具", categoryEn: "Tools", run: () => {
        if (!useGlobalStore.getState().plotOn) return;
        prepareCleanToolMode("modal");
        import("@/stores/AnalysisStore").then(({ useAnalysisStore }) => useAnalysisStore.getState().setShowAnalysisPanel(true));
      } },
      { id: "tool-xsec", keywords: "section slice 截面 剖面", labelZh: "打开/关闭 2D/3D 截面图", labelEn: "Toggle Cross-Section Panel", categoryZh: "工具", categoryEn: "Tools", run: () => {
        const next = !ps().showCrossSection;
        if (next) {
          prepareCleanToolMode("section");
          if (!useGlobalStore.getState().isFlat && ps().plotType !== "volume") {
            ps().setPlotType("volume");
            ps().setUseOrtho(false);
          }
          ps().selectCrossSectionAxis(ps().crossSectionAxis === "transect" ? "y" : ps().crossSectionAxis);
          ps().setShowCrossSection(true);
        } else {
          ps().closeCrossSection();
        }
      } },
      { id: "tool-ts", keywords: "ts t-s diagram mld 温盐 混合层", labelZh: "打开温盐图（T-S Diagram）与混合层分析", labelEn: "Open T-S Diagram & MLD Analysis", categoryZh: "工具", categoryEn: "Tools", run: () => { prepareCleanToolMode("ocean"); ps().setShowOceanPanel(true); ps().setOceanPanelTab("ts"); } },
      { id: "tool-grid", keywords: "grid table array 表格 矩阵 数值", labelZh: "原始数组表格", labelEn: "Array Grid", categoryZh: "工具", categoryEn: "Tools", run: () => { prepareCleanToolMode("modal"); ps().setShowArrayGrid(true); } },
      { id: "tool-split", keywords: "split compare side 分屏 并排 对比", labelZh: "打开分屏并排对比视图", labelEn: "Open Split-View Comparison", categoryZh: "工具", categoryEn: "Tools", run: () => { prepareCleanToolMode("modal"); ps().setShowSplitCompare(true); } },
      { id: "tool-diff", keywords: "diff compare 差值 双文件", labelZh: "打开双文件差值对比", labelEn: "Open Dual-File Diff", categoryZh: "工具", categoryEn: "Tools", run: () => { prepareCleanToolMode("modal"); ps().setShowDiffModal(true); } },
      { id: "tool-py", keywords: "python xarray cartopy script 脚本 导出", labelZh: "导出可复现 Python 绘图脚本", labelEn: "Export Reproducible Python Script", categoryZh: "工具", categoryEn: "Tools", run: () => { prepareCleanToolMode("modal"); ps().setShowPythonExportModal(true); } },
      { id: "tool-meta", keywords: "meta structure header 元数据 结构", labelZh: "查看 NetCDF 文件结构与属性", labelEn: "Inspect NetCDF Structure", categoryZh: "工具", categoryEn: "Tools", run: () => { prepareCleanToolMode("modal"); ps().setShowMetaModal(true); } },
      { id: "tool-vec", keywords: "vec vector arrow stream 矢量 流线 风场 海流", labelZh: "开关矢量场/流线叠加", labelEn: "Toggle Vector / Streamline Overlay", categoryZh: "工具", categoryEn: "Tools", run: () => { const next = !ps().showVectorOverlay; if (next) prepareCleanToolMode("vector"); ps().setShowVectorOverlay(next); } },
      { id: "tool-iso", keywords: "iso isosurface 等值面 3d", labelZh: "开关 3D 等值面", labelEn: "Toggle 3D Isosurface", categoryZh: "工具", categoryEn: "Tools", run: () => ps().setShowIsoSurface(!ps().showIsoSurface) },
      { id: "tool-saveproj", keywords: "save project bzproj 保存 工程", labelZh: "保存工作区工程 (.bzproj)", labelEn: "Save Workspace Project (.bzproj)", categoryZh: "工程", categoryEn: "Project", run: () => window.dispatchEvent(new CustomEvent("browzarr:save-project")) },

      // Depth interpolation
      { id: "interp-pchip", keywords: "pchip interp 插值 保形", labelZh: "深度插值：PCHIP 保形三次", labelEn: "Depth Interp: PCHIP", categoryZh: "插值", categoryEn: "Depth", run: () => ps().setDepthInterpMode("pchip") },
      { id: "interp-lin", keywords: "lin linear interp 线性", labelZh: "深度插值：线性", labelEn: "Depth Interp: Linear", categoryZh: "插值", categoryEn: "Depth", run: () => ps().setDepthInterpMode("linear") },
      { id: "interp-none", keywords: "raw none idx 原层", labelZh: "深度插值：关闭（原层）", labelEn: "Depth Interp: Raw", categoryZh: "插值", categoryEn: "Depth", run: () => ps().setDepthInterpMode("none") },

      // Unit conversions
      { id: "unit-reset", keywords: "unit original reset 单位 原始", labelZh: "单位换算：恢复原始单位", labelEn: "Units: Reset to Original", categoryZh: "单位", categoryEn: "Units", run: () => ps().setUnitConversion(IDENTITY_CONVERSION) },
      ...UNIT_PRESETS.slice(0, 10).map((u) => ({
        id: `unit-${u.id}`,
        keywords: `unit conv ${u.label} ${u.id} 单位 换算`,
        labelZh: `单位换算：${u.labelZh}`,
        labelEn: `Unit Conversion: ${u.label}`,
        categoryZh: "单位",
        categoryEn: "Units",
        run: () => ps().setUnitConversion(u),
      })),

      // Colormaps
      ...["Spectral", "thermal", "haline", "oxy", "algae", "balance", "viridis", "cividis", "deep", "speed", "ice"].map((name) => ({
        id: `cmap-${name}`,
        keywords: `cmap color palette 色标 ${name}`,
        labelZh: `色标：${name}`,
        labelEn: `Colormap: ${name}`,
        categoryZh: "色标",
        categoryEn: "Color",
        run: () => {
          cm().setColormapName(name);
          if (gs().variable) { /* trigger UI refresh via zustand */ }
        },
      })),
    ];
    return items;
  }, []);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return commands;
    return commands.filter(
      (c) =>
        c.keywords.toLowerCase().includes(q) ||
        c.labelZh.toLowerCase().includes(q) ||
        c.labelEn.toLowerCase().includes(q) ||
        c.categoryZh.toLowerCase().includes(q) ||
        c.categoryEn.toLowerCase().includes(q)
    );
  }, [commands, query]);

  if (!open || typeof document === "undefined") return null;

  const exec = (cmd: CmdItem | undefined) => {
    if (!cmd) return;
    setOpen(false);
    cmd.run();
  };

  return createPortal(
    <div
      className="fixed inset-0 z-[200] flex items-start justify-center pt-[14vh] bg-black/55 backdrop-blur-xs"
      onClick={() => setOpen(false)}
    >
      <div
        className="w-[min(560px,92vw)] rounded-2xl border border-border bg-popover text-popover-foreground shadow-2xl overflow-hidden animate-in fade-in zoom-in-95 duration-120"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center gap-2.5 px-4 py-3 border-b border-border/70">
          <Search className="size-4 text-muted-foreground shrink-0" />
          <input
            ref={inputRef}
            value={query}
            onChange={(e) => { setQuery(e.target.value); setActiveIdx(0); }}
            onKeyDown={(e) => {
              if (e.key === "ArrowDown") {
                e.preventDefault();
                setActiveIdx((i) => Math.min(filtered.length - 1, i + 1));
              } else if (e.key === "ArrowUp") {
                e.preventDefault();
                setActiveIdx((i) => Math.max(0, i - 1));
              } else if (e.key === "Enter") {
                e.preventDefault();
                exec(filtered[activeIdx]);
              }
            }}
            placeholder={zh ? "输入命令：pac / K->C / ts / grid / split / py / iso / vec…" : "Type command: pac / K->C / ts / grid / split / py / iso / vec…"}
            className="flex-1 bg-transparent text-sm focus:outline-none placeholder:text-muted-foreground"
          />
          <kbd className="text-[10px] px-1.5 py-0.5 rounded bg-muted text-muted-foreground font-mono">ESC</kbd>
        </div>
        <div className="max-h-[54vh] overflow-y-auto p-1.5">
          {filtered.length === 0 ? (
            <div className="py-8 text-center text-xs text-muted-foreground">
              {zh ? "没有匹配的命令" : "No matching commands"}
            </div>
          ) : (
            filtered.slice(0, 40).map((cmd, idx) => (
              <button
                key={cmd.id}
                type="button"
                onMouseEnter={() => setActiveIdx(idx)}
                onClick={() => exec(cmd)}
                className={`w-full flex items-center justify-between gap-2 px-3 py-2 rounded-lg text-left text-xs cursor-pointer transition-colors ${
                  idx === activeIdx ? "bg-accent text-accent-foreground" : "hover:bg-muted/60"
                }`}
              >
                <span className="truncate font-medium">{zh ? cmd.labelZh : cmd.labelEn}</span>
                <span className="shrink-0 text-[10px] px-1.5 py-0.5 rounded bg-muted/80 text-muted-foreground">
                  {zh ? cmd.categoryZh : cmd.categoryEn}
                </span>
              </button>
            ))
          )}
        </div>
        <div className="flex items-center justify-between px-4 py-2 border-t border-border/60 text-[10.5px] text-muted-foreground bg-muted/25">
          <span className="inline-flex items-center gap-1"><Command className="size-3" /> Ctrl+K {zh ? "打开命令面板" : "toggle palette"}</span>
          <span>↑↓ {zh ? "选择 · Enter 执行" : "navigate · Enter run"}</span>
        </div>
      </div>
    </div>,
    document.body
  );
};
