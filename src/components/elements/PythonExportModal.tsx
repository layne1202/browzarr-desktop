"use client";

import React, { useMemo, useState } from "react";
import { createPortal } from "react-dom";
import { RiCloseLargeLine } from "react-icons/ri";
import { Check, Copy, Download } from "lucide-react";
import { Button } from "@/components/ui/button-enhanced";
import { usePlotStore } from "@/stores/PlotStore";
import { useGlobalStore } from "@/stores/GlobalStore";
import { useColormapStore } from "@/stores/ColormapStore";
import { useAxisIndices, useValueScales } from "@/hooks";
import { useLanguageStore } from "@/lib/i18n";
import { generatePythonPlotScript } from "@/lib/pythonScriptExport";
import { applyUnitConversion, formatConvertedUnit } from "@/lib/unitConversion";

export const PythonExportModal = () => {
  const zh = useLanguageStore((s) => s.language === "zh");
  const open = usePlotStore((s) => s.showPythonExportModal);
  const setOpen = usePlotStore((s) => s.setShowPythonExportModal);
  const {
    activeFilePaths, centralLon, destCRS, sliceZPos, unitConversion,
    exportBbox, exportGridStep,
  } = usePlotStore();
  const { variable, units, dimNames, dataShape, scalingFactors } = useGlobalStore();
  const { colormapName, flipColormap } = useColormapStore();
  const { xIdx, yIdx, zIdx } = useAxisIndices();
  const valueScales = useValueScales();
  const [copied, setCopied] = useState(false);

  const script = useMemo(() => {
    if (!open) return "";
    const sf = Math.pow(10, scalingFactors?.[0] ?? 0);
    const vmin = applyUnitConversion((valueScales?.minVal ?? 0) * sf, unitConversion);
    const vmax = applyUnitConversion((valueScales?.maxVal ?? 1) * sf, unitConversion);
    const nz = dataShape.length >= 3 ? dataShape[0] : 1;
    const zIndex = Math.max(0, Math.min(nz - 1, Math.round(sliceZPos * Math.max(nz - 1, 1))));
    return generatePythonPlotScript({
      filePath: activeFilePaths[0],
      filePaths: activeFilePaths,
      variable: variable ?? undefined,
      originalUnit: units?.[0],
      convertedUnit: formatConvertedUnit(units?.[0], unitConversion),
      convScale: unitConversion.scale,
      convOffset: unitConversion.offset,
      zDimName: dataShape.length >= 3 ? dimNames[zIdx] : undefined,
      zIndex,
      lonDimName: dimNames[xIdx] ?? "lon",
      latDimName: dimNames[yIdx] ?? "lat",
      colormap: colormapName === "Default" ? "Spectral" : colormapName,
      flipColormap,
      vmin,
      vmax,
      centralLon,
      projection: destCRS,
      bbox: exportBbox,
      gridStepDeg: exportGridStep,
    });
  }, [
    open, activeFilePaths, variable, units, unitConversion, dataShape, dimNames,
    xIdx, yIdx, zIdx, sliceZPos, colormapName, flipColormap, valueScales,
    scalingFactors, centralLon, destCRS, exportBbox, exportGridStep,
  ]);

  if (!open || typeof document === "undefined") return null;

  const handleCopy = () => {
    navigator.clipboard?.writeText(script).then(() => {
      setCopied(true);
      setTimeout(() => setCopied(false), 1600);
    });
  };
  const handleDownload = () => {
    const blob = new Blob([script], { type: "text/x-python;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `plot_${(variable ?? "field").replace(/[^a-zA-Z0-9_-]/g, "_")}.py`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  };

  return createPortal(
    <div className="fixed inset-0 z-[200] flex items-center justify-center bg-black/55 backdrop-blur-xs p-4" onClick={() => setOpen(false)}>
      <div
        className="w-[min(760px,94vw)] max-h-[84vh] flex flex-col rounded-2xl border border-border bg-popover text-popover-foreground shadow-2xl overflow-hidden"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between px-4 py-3 border-b border-border/70">
          <div>
            <h3 className="text-sm font-semibold">{zh ? "导出可复现 Python 绘图脚本" : "Export Reproducible Python Script"}</h3>
            <p className="text-[11px] text-muted-foreground">xarray + matplotlib + cartopy {zh ? "· 已同步当前投影、区域裁剪、色标与单位换算" : "· synced with projection, bbox, colormap & units"}</p>
          </div>
          <div className="flex items-center gap-1.5">
            <Button size="sm" variant="secondary" className="h-7 text-xs gap-1 cursor-pointer" onClick={handleCopy}>
              {copied ? <Check className="size-3.5 text-emerald-400" /> : <Copy className="size-3.5" />}
              {copied ? (zh ? "已复制" : "Copied") : (zh ? "复制" : "Copy")}
            </Button>
            <Button size="sm" variant="default" className="h-7 text-xs gap-1 cursor-pointer" onClick={handleDownload}>
              <Download className="size-3.5" /> .py
            </Button>
            <Button size="icon" variant="ghost" className="size-7 rounded-full cursor-pointer" onClick={() => setOpen(false)}>
              <RiCloseLargeLine className="size-3.5" />
            </Button>
          </div>
        </div>
        <pre className="flex-1 overflow-auto p-4 text-[11.5px] leading-relaxed font-mono bg-muted/35 select-text">
          <code>{script}</code>
        </pre>
      </div>
    </div>,
    document.body
  );
};
