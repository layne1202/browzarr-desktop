"use client";

import React, { useMemo, useState } from "react";
import { createPortal } from "react-dom";
import { RiCloseLargeLine } from "react-icons/ri";
import { Download } from "lucide-react";
import { Button } from "@/components/ui/button-enhanced";
import { usePlotStore } from "@/stores/PlotStore";
import { useGlobalStore } from "@/stores/GlobalStore";
import { useAxisIndices, useDimAxis } from "@/hooks";
import { GetCurrentArray } from "@/lib/helpers";
import { useLanguageStore } from "@/lib/i18n";
import { applyUnitConversion, formatConvertedUnit } from "@/lib/unitConversion";

const PAGE_ROWS = 28;
const PAGE_COLS = 14;

export const ArrayGridModal = () => {
  const zh = useLanguageStore((s) => s.language === "zh");
  const open = usePlotStore((s) => s.showArrayGrid);
  const setOpen = usePlotStore((s) => s.setShowArrayGrid);
  const unitConv = usePlotStore((s) => s.unitConversion);
  const sliceZPos = usePlotStore((s) => s.sliceZPos);
  const { dataShape, variable, units, dimNames, scalingFactors, flipY } = useGlobalStore();
  const { xArray, yArray, zArray } = useDimAxis();
  const { xIdx, yIdx, zIdx } = useAxisIndices();

  const [rowStart, setRowStart] = useState(0);
  const [colStart, setColStart] = useState(0);
  const [zLevel, setZLevel] = useState(0);

  const is3D = dataShape.length >= 3;
  const nz = is3D ? dataShape[0] : 1;
  const ny = is3D ? dataShape[1] : (dataShape[0] ?? 1);
  const nx = is3D ? dataShape[2] : (dataShape[1] ?? 1);
  const safeZ = Math.max(0, Math.min(nz - 1, zLevel || Math.round(sliceZPos * Math.max(nz - 1, 1))));
  const displayUnit = formatConvertedUnit(units?.[0], unitConv);

  const gridInfo = useMemo(() => {
    if (!open || typeof document === "undefined") return null;
    let raw: ArrayLike<number> | null = null;
    try { raw = GetCurrentArray(); } catch { return null; }
    if (!raw || raw.length === 0) return null;
    const sf = Math.pow(10, scalingFactors?.[0] ?? 0);
    const sliceOffset = is3D ? safeZ * ny * nx : 0;
    let minV = Infinity, maxV = -Infinity, nanCount = 0;
    let sum = 0, valid = 0;
    for (let i = 0; i < ny * nx; i++) {
      const idx = sliceOffset + i;
      if (idx >= raw.length) { nanCount++; continue; }
      const v0 = Number(raw[idx]);
      if (!Number.isFinite(v0)) { nanCount++; continue; }
      const v = applyUnitConversion(v0 * sf, unitConv);
      if (v < minV) minV = v;
      if (v > maxV) maxV = v;
      sum += v;
      valid++;
    }
    const r0 = Math.max(0, Math.min(Math.max(0, ny - 1), rowStart));
    const c0 = Math.max(0, Math.min(Math.max(0, nx - 1), colStart));
    const rEnd = Math.min(ny, r0 + PAGE_ROWS);
    const cEnd = Math.min(nx, c0 + PAGE_COLS);
    const rows: (number | null)[][] = [];
    for (let r = r0; r < rEnd; r++) {
      const rawR = flipY ? ny - 1 - r : r;
      const line: (number | null)[] = [];
      for (let c = c0; c < cEnd; c++) {
        const idx = sliceOffset + rawR * nx + c;
        const v0 = idx < raw.length ? Number(raw[idx]) : NaN;
        line.push(Number.isFinite(v0) ? applyUnitConversion(v0 * sf, unitConv) : null);
      }
      rows.push(line);
    }
    return {
      rows, r0, c0, rEnd, cEnd,
      minV: Number.isFinite(minV) ? minV : null,
      maxV: Number.isFinite(maxV) ? maxV : null,
      meanV: valid > 0 ? sum / valid : null,
      nanCount,
    };
  }, [open, safeZ, ny, nx, is3D, rowStart, colStart, scalingFactors, unitConv, flipY]);

  if (!open || typeof document === "undefined") return null;

  const exportCsv = () => {
    if (!gridInfo) return;
    const header = ["row_coord", ...Array.from({ length: gridInfo.cEnd - gridInfo.c0 }, (_, i) => {
      const c = gridInfo.c0 + i;
      const xv = xArray?.[c];
      return Number.isFinite(xv) ? Number(xv).toFixed(2) : `c${c}`;
    })];
    const lines = [header.join(",")];
    gridInfo.rows.forEach((line, ri) => {
      const r = gridInfo.r0 + ri;
      const yv = yArray?.[r];
      const lbl = Number.isFinite(yv) ? Number(yv).toFixed(2) : `r${r}`;
      lines.push([lbl, ...line.map((v) => (v === null ? "NaN" : v.toPrecision(6)))].join(","));
    });
    const blob = new Blob([lines.join("\n")], { type: "text/csv;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `${variable ?? "grid"}_z${safeZ}_r${gridInfo.r0}_c${gridInfo.c0}.csv`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  };

  return createPortal(
    <div className="fixed inset-0 z-[200] flex items-center justify-center bg-black/55 backdrop-blur-xs p-4" onClick={() => setOpen(false)}>
      <div
        className="w-[min(1060px,96vw)] max-h-[88vh] flex flex-col rounded-2xl border border-border bg-popover text-popover-foreground shadow-2xl overflow-hidden"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between gap-3 px-4 py-3 border-b border-border/70">
          <div className="min-w-0">
            <h3 className="text-sm font-semibold truncate">
              {zh ? "原始数组表格视图（Panoply Array Grid）" : "Array Grid View"} — {variable ?? "—"} {displayUnit ? `[${displayUnit}]` : ""}
            </h3>
            {gridInfo && (
              <p className="text-[11px] font-mono text-muted-foreground tabular-nums mt-0.5">
                shape: {ny}×{nx}{is3D ? ` (z=${safeZ}/${nz - 1}${zArray?.[safeZ] !== undefined ? ` → ${Number(zArray[safeZ]).toFixed(1)}` : ""})` : ""} · NaN: {gridInfo.nanCount} · min: {gridInfo.minV?.toPrecision(5) ?? "—"} · max: {gridInfo.maxV?.toPrecision(5) ?? "—"} · mean: {gridInfo.meanV?.toPrecision(5) ?? "—"}
              </p>
            )}
          </div>
          <div className="flex items-center gap-1.5 shrink-0">
            <Button size="sm" variant="secondary" className="h-7 text-xs gap-1 cursor-pointer" onClick={exportCsv}>
              <Download className="size-3.5" /> {zh ? "导出当前页 CSV" : "Export Page CSV"}
            </Button>
            <Button size="icon" variant="ghost" className="size-7 rounded-full cursor-pointer" onClick={() => setOpen(false)}>
              <RiCloseLargeLine className="size-3.5" />
            </Button>
          </div>
        </div>

        {/* Navigation controls */}
        <div className="flex flex-wrap items-center gap-3 px-4 py-2 border-b border-border/60 bg-muted/25 text-xs">
          {is3D && (
            <label className="inline-flex items-center gap-1.5">
              <span className="text-muted-foreground">{dimNames[zIdx] ?? "Z"}:</span>
              <input
                type="number" min={0} max={Math.max(0, nz - 1)} value={safeZ}
                onChange={(e) => setZLevel(Math.max(0, Math.min(nz - 1, Number(e.target.value) || 0)))}
                className="w-16 h-6 rounded border border-input bg-background px-1.5 font-mono text-xs"
              />
            </label>
          )}
          <label className="inline-flex items-center gap-1.5">
            <span className="text-muted-foreground">{dimNames[yIdx] ?? "Row"}:</span>
            <input
              type="number" min={0} max={Math.max(0, ny - 1)} value={rowStart}
              onChange={(e) => setRowStart(Math.max(0, Math.min(ny - 1, Number(e.target.value) || 0)))}
              className="w-16 h-6 rounded border border-input bg-background px-1.5 font-mono text-xs"
            />
            <button type="button" onClick={() => setRowStart((v) => Math.max(0, v - PAGE_ROWS))} className="px-1.5 py-0.5 rounded bg-muted hover:bg-accent cursor-pointer">▲</button>
            <button type="button" onClick={() => setRowStart((v) => Math.min(Math.max(0, ny - 1), v + PAGE_ROWS))} className="px-1.5 py-0.5 rounded bg-muted hover:bg-accent cursor-pointer">▼</button>
          </label>
          <label className="inline-flex items-center gap-1.5">
            <span className="text-muted-foreground">{dimNames[xIdx] ?? "Col"}:</span>
            <input
              type="number" min={0} max={Math.max(0, nx - 1)} value={colStart}
              onChange={(e) => setColStart(Math.max(0, Math.min(nx - 1, Number(e.target.value) || 0)))}
              className="w-16 h-6 rounded border border-input bg-background px-1.5 font-mono text-xs"
            />
            <button type="button" onClick={() => setColStart((v) => Math.max(0, v - PAGE_COLS))} className="px-1.5 py-0.5 rounded bg-muted hover:bg-accent cursor-pointer">◀</button>
            <button type="button" onClick={() => setColStart((v) => Math.min(Math.max(0, nx - 1), v + PAGE_COLS))} className="px-1.5 py-0.5 rounded bg-muted hover:bg-accent cursor-pointer">▶</button>
          </label>
        </div>

        <div className="flex-1 overflow-auto">
          {gridInfo ? (
            <table className="w-full text-[11px] font-mono tabular-nums border-collapse">
              <thead className="sticky top-0 bg-muted/95 backdrop-blur-sm z-10">
                <tr>
                  <th className="px-2 py-1.5 border border-border/50 text-left text-muted-foreground sticky left-0 bg-muted z-20">
                    {dimNames[yIdx] ?? "y"} \ {dimNames[xIdx] ?? "x"}
                  </th>
                  {Array.from({ length: gridInfo.cEnd - gridInfo.c0 }, (_, i) => {
                    const c = gridInfo.c0 + i;
                    const xv = xArray?.[c];
                    return (
                      <th key={c} className="px-2 py-1.5 border border-border/50 text-right whitespace-nowrap text-muted-foreground">
                        {Number.isFinite(xv) ? Number(xv).toFixed(1) : c}
                      </th>
                    );
                  })}
                </tr>
              </thead>
              <tbody>
                {gridInfo.rows.map((line, ri) => {
                  const r = gridInfo.r0 + ri;
                  const yv = yArray?.[r];
                  return (
                    <tr key={r} className="hover:bg-accent/40">
                      <td className="px-2 py-1 border border-border/40 text-muted-foreground font-medium sticky left-0 bg-popover whitespace-nowrap">
                        {Number.isFinite(yv) ? Number(yv).toFixed(1) : r}
                      </td>
                      {line.map((v, ci) => {
                        const isMax = v !== null && gridInfo.maxV !== null && Math.abs(v - gridInfo.maxV) < 1e-9;
                        const isMin = v !== null && gridInfo.minV !== null && Math.abs(v - gridInfo.minV) < 1e-9;
                        return (
                          <td
                            key={ci}
                            className={`px-2 py-1 border border-border/30 text-right whitespace-nowrap ${
                              v === null
                                ? "text-muted-foreground/45 bg-muted/20"
                                : isMax
                                  ? "text-rose-400 font-semibold bg-rose-500/10"
                                  : isMin
                                    ? "text-sky-400 font-semibold bg-sky-500/10"
                                    : ""
                            }`}
                          >
                            {v === null ? "NaN" : Math.abs(v) >= 1000 ? v.toFixed(1) : v.toPrecision(5)}
                          </td>
                        );
                      })}
                    </tr>
                  );
                })}
              </tbody>
            </table>
          ) : (
            <div className="py-12 text-center text-xs text-muted-foreground">{zh ? "当前无已加载的数值数组" : "No numeric array loaded"}</div>
          )}
        </div>
      </div>
    </div>,
    document.body
  );
};
