"use client";

import React, { useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { RiCloseLargeLine } from "react-icons/ri";
import { Button } from "@/components/ui/button-enhanced";
import { usePlotStore } from "@/stores/PlotStore";
import { useGlobalStore } from "@/stores/GlobalStore";
import { useColormapStore } from "@/stores/ColormapStore";
import { useAxisIndices, useGeoDimAxis, useValueScales } from "@/hooks";
import { GetCurrentArray } from "@/lib/helpers";
import { sampleColormap } from "@/gpu/textures/colormap";
import { useLanguageStore } from "@/lib/i18n";
import { applyUnitConversion, formatConvertedUnit } from "@/lib/unitConversion";

function drawSliceCanvas(
  canvas: HTMLCanvasElement | null,
  data: Float32Array,
  rows: number,
  cols: number,
  minV: number,
  maxV: number,
  cmapTex: any,
  hoverFrac: { fx: number; fy: number } | null
) {
  if (!canvas || rows <= 0 || cols <= 0) return;
  const w = 440, h = 230;
  if (canvas.width !== w || canvas.height !== h) {
    canvas.width = w; canvas.height = h;
  }
  const ctx = canvas.getContext("2d");
  if (!ctx) return;
  const img = ctx.createImageData(w, h);
  const d = img.data;
  const span = maxV - minV || 1;
  for (let py = 0; py < h; py++) {
    const r = Math.min(rows - 1, Math.floor(((h - 1 - py) / Math.max(1, h - 1)) * (rows - 1)));
    for (let px = 0; px < w; px++) {
      const c = Math.min(cols - 1, Math.floor((px / Math.max(1, w - 1)) * (cols - 1)));
      const v = data[r * cols + c];
      const off = (py * w + px) * 4;
      if (!Number.isFinite(v)) {
        d[off] = 216; d[off + 1] = 220; d[off + 2] = 226; d[off + 3] = 255;
      } else {
        const t = Math.max(0, Math.min(0.995, (v - minV) / span));
        const rgb = sampleColormap(t, cmapTex);
        d[off] = Math.round(rgb[0] * 255);
        d[off + 1] = Math.round(rgb[1] * 255);
        d[off + 2] = Math.round(rgb[2] * 255);
        d[off + 3] = 255;
      }
    }
  }
  ctx.putImageData(img, 0, 0);
  if (hoverFrac) {
    const x = hoverFrac.fx * w;
    const y = hoverFrac.fy * h;
    ctx.strokeStyle = "rgba(255,255,255,0.85)";
    ctx.lineWidth = 1;
    ctx.setLineDash([4, 3]);
    ctx.beginPath(); ctx.moveTo(x, 0); ctx.lineTo(x, h); ctx.stroke();
    ctx.beginPath(); ctx.moveTo(0, y); ctx.lineTo(w, y); ctx.stroke();
    ctx.setLineDash([]);
  }
}

export const SplitCompareModal = () => {
  const zh = useLanguageStore((s) => s.language === "zh");
  const open = usePlotStore((s) => s.showSplitCompare);
  const setOpen = usePlotStore((s) => s.setShowSplitCompare);
  const unitConv = usePlotStore((s) => s.unitConversion);
  const { dataShape, variable, units, dimNames, scalingFactors, flipY } = useGlobalStore();
  const { colormap } = useColormapStore();
  const { zArray, xArray, yArray } = useGeoDimAxis();
  const { zIdx } = useAxisIndices();
  const valueScales = useValueScales();

  const nz = dataShape.length >= 3 ? dataShape[0] : 1;
  const ny = dataShape.length >= 3 ? dataShape[1] : (dataShape[0] ?? 1);
  const nx = dataShape.length >= 3 ? dataShape[2] : (dataShape[1] ?? 1);
  const [idxA, setIdxA] = useState(0);
  const [idxB, setIdxB] = useState(Math.max(0, nz - 1));
  const [lockScale, setLockScale] = useState(true);
  const [showDiff, setShowDiff] = useState(false);
  const [hoverFrac, setHoverFrac] = useState<{ fx: number; fy: number } | null>(null);

  useEffect(() => {
    setIdxA(0);
    setIdxB(Math.max(0, nz - 1));
    setHoverFrac(null);
  }, [variable, nz]);

  const canvasARef = useRef<HTMLCanvasElement | null>(null);
  const canvasBRef = useRef<HTMLCanvasElement | null>(null);
  const canvasDRef = useRef<HTMLCanvasElement | null>(null);

  const unitLabel = formatConvertedUnit(units?.[0], unitConv);
  const sf = Math.pow(10, scalingFactors?.[0] ?? 0);

  const slices = useMemo(() => {
    if (!open || typeof document === "undefined") return null;
    let raw: ArrayLike<number> | null = null;
    try { raw = GetCurrentArray(); } catch { return null; }
    if (!raw || raw.length === 0) return null;
    const extract = (z: number) => {
      const safeZ = Math.max(0, Math.min(nz - 1, z));
      const out = new Float32Array(ny * nx);
      const base = dataShape.length >= 3 ? safeZ * ny * nx : 0;
      for (let r = 0; r < ny; r++) {
        const rawR = flipY ? ny - 1 - r : r;
        for (let c = 0; c < nx; c++) {
          const v0 = base + rawR * nx + c < raw.length ? Number(raw[base + rawR * nx + c]) : NaN;
          out[r * nx + c] = Number.isFinite(v0) ? applyUnitConversion(v0 * sf, unitConv) : NaN;
        }
      }
      return out;
    };
    const a = extract(idxA);
    const b = extract(idxB);
    const diff = new Float32Array(ny * nx);
    let maxAbs = 0;
    const range = (arr: Float32Array) => {
      let mn = Infinity, mx = -Infinity;
      for (let i = 0; i < arr.length; i++) {
        const v = arr[i];
        if (!Number.isFinite(v)) continue;
        if (v < mn) mn = v;
        if (v > mx) mx = v;
      }
      return [Number.isFinite(mn) ? mn : 0, Number.isFinite(mx) ? mx : 1] as [number, number];
    };
    for (let i = 0; i < diff.length; i++) {
      const d = b[i] - a[i];
      diff[i] = d;
      if (Number.isFinite(d) && Math.abs(d) > maxAbs) maxAbs = Math.abs(d);
    }
    const rA = range(a);
    const rB = range(b);
    const globalMin = applyUnitConversion((valueScales?.minVal ?? 0) * sf, unitConv);
    const globalMax = applyUnitConversion((valueScales?.maxVal ?? 1) * sf, unitConv);
    return { a, b, diff, rA, rB, globalMin, globalMax, maxAbs: maxAbs || 1 };
  }, [open, idxA, idxB, nz, ny, nx, dataShape.length, flipY, sf, unitConv, valueScales]);

  useEffect(() => {
    if (!slices) return;
    const minA = lockScale ? slices.globalMin : slices.rA[0];
    const maxA = lockScale ? slices.globalMax : slices.rA[1];
    const minB = lockScale ? slices.globalMin : slices.rB[0];
    const maxB = lockScale ? slices.globalMax : slices.rB[1];
    drawSliceCanvas(canvasARef.current, slices.a, ny, nx, minA, maxA, colormap, hoverFrac);
    drawSliceCanvas(canvasBRef.current, slices.b, ny, nx, minB, maxB, colormap, hoverFrac);
    if (showDiff) {
      drawSliceCanvas(canvasDRef.current, slices.diff, ny, nx, -slices.maxAbs, slices.maxAbs, colormap, hoverFrac);
    }
  }, [slices, lockScale, showDiff, colormap, ny, nx, hoverFrac]);

  if (!open || typeof document === "undefined") return null;

  const hoverReadout = (() => {
    if (!slices || !hoverFrac) return null;
    const c = Math.min(nx - 1, Math.max(0, Math.round(hoverFrac.fx * (nx - 1))));
    const r = Math.min(ny - 1, Math.max(0, Math.round((1 - hoverFrac.fy) * (ny - 1))));
    const i = r * nx + c;
    const va = slices.a[i], vb = slices.b[i];
    const lon = xArray?.[c], lat = yArray?.[r];
    return `${Number.isFinite(lat) ? lat.toFixed(1) : r}°, ${Number.isFinite(lon) ? lon.toFixed(1) : c}° · A=${Number.isFinite(va) ? va.toPrecision(4) : "NaN"} · B=${Number.isFinite(vb) ? vb.toPrecision(4) : "NaN"} · Δ=${Number.isFinite(vb - va) ? (vb - va).toPrecision(4) : "NaN"} ${unitLabel}`;
  })();

  const onMove = (e: React.MouseEvent<HTMLCanvasElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    setHoverFrac({
      fx: Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width)),
      fy: Math.max(0, Math.min(1, (e.clientY - rect.top) / rect.height)),
    });
  };

  return createPortal(
    <div className="fixed inset-0 z-[200] flex items-center justify-center bg-black/55 backdrop-blur-xs p-4" onClick={() => setOpen(false)}>
      <div className="w-[min(980px,96vw)] max-h-[90vh] flex flex-col rounded-2xl border border-border bg-popover text-popover-foreground shadow-2xl overflow-hidden" onClick={(e) => e.stopPropagation()}>
        <div className="flex items-center justify-between gap-2 px-4 py-3 border-b border-border/70">
          <div>
            <h3 className="text-sm font-semibold">{zh ? "分屏对比" : "Split Compare"} <span className="font-mono text-xs text-muted-foreground font-normal">{variable ?? ""}</span></h3>
            <p className="text-[11px] font-mono text-muted-foreground mt-0.5 tabular-nums">
              {hoverReadout ?? (zh ? "悬停联动显示 A / B / Δ" : "Hover for synced A/B/Δ")}
            </p>
          </div>
          <div className="flex items-center gap-2">
            <label className="text-xs inline-flex items-center gap-1 cursor-pointer">
              <input type="checkbox" checked={lockScale} onChange={(e) => setLockScale(e.target.checked)} className="accent-primary" />
              {zh ? "锁定色标" : "Lock scale"}
            </label>
            <label className="text-xs inline-flex items-center gap-1 cursor-pointer">
              <input type="checkbox" checked={showDiff} onChange={(e) => setShowDiff(e.target.checked)} className="accent-primary" />
              {zh ? "显示 B−A" : "Show B−A"}
            </label>
            <Button size="icon" variant="ghost" className="size-7 rounded-full cursor-pointer" onClick={() => setOpen(false)}>
              <RiCloseLargeLine className="size-3.5" />
            </Button>
          </div>
        </div>

        <div className="p-4 overflow-auto space-y-3">
          <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
            <div className="space-y-1.5 rounded-xl border border-border/60 p-2 bg-muted/20">
              <div className="flex items-center justify-between gap-2 text-xs">
                <span className="font-semibold">A · {dimNames[zIdx] ?? "slice"} = {zArray?.[idxA] !== undefined ? Number(zArray[idxA]).toFixed(1) : idxA}</span>
                <input type="range" min={0} max={Math.max(0, nz - 1)} value={idxA} onChange={(e) => setIdxA(Number(e.target.value))} className="w-36 accent-primary cursor-pointer" />
              </div>
              <canvas ref={canvasARef} className="w-full h-auto rounded-lg cursor-crosshair" onMouseMove={onMove} onMouseLeave={() => setHoverFrac(null)} />
            </div>
            <div className="space-y-1.5 rounded-xl border border-border/60 p-2 bg-muted/20">
              <div className="flex items-center justify-between gap-2 text-xs">
                <span className="font-semibold">B · {dimNames[zIdx] ?? "slice"} = {zArray?.[idxB] !== undefined ? Number(zArray[idxB]).toFixed(1) : idxB}</span>
                <input type="range" min={0} max={Math.max(0, nz - 1)} value={idxB} onChange={(e) => setIdxB(Number(e.target.value))} className="w-36 accent-primary cursor-pointer" />
              </div>
              <canvas ref={canvasBRef} className="w-full h-auto rounded-lg cursor-crosshair" onMouseMove={onMove} onMouseLeave={() => setHoverFrac(null)} />
            </div>
          </div>
          {showDiff && (
            <div className="rounded-xl border border-border/60 p-2 bg-muted/20 max-w-[480px] mx-auto space-y-1">
              <div className="text-xs font-semibold text-center">B − A {unitLabel ? `[${unitLabel}]` : ""} (±{slices?.maxAbs.toPrecision(3)})</div>
              <canvas ref={canvasDRef} className="w-full h-auto rounded-lg cursor-crosshair" onMouseMove={onMove} onMouseLeave={() => setHoverFrac(null)} />
            </div>
          )}
        </div>
      </div>
    </div>,
    document.body
  );
};
