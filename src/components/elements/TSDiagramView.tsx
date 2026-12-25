"use client";

import React, { useEffect, useMemo, useRef, useState } from "react";
import { useGlobalStore } from "@/stores/GlobalStore";
import { useZarrStore } from "@/stores/ZarrStore";
import { useDimAxis, useAxisIndices } from "@/hooks";
import { GetCurrentArray } from "@/lib/helpers";
import { useLanguageStore } from "@/lib/i18n";
import {
  buildTSPoints,
  computeProfileDerivedMetrics,
  normalizeTempToC,
  sigmaTheta,
} from "@/lib/seawater";

const TEMP_RE = /^(temp|temperature|thetao|tos|t_an|t_mn|sst|wt|t)$/i;
const SAL_RE = /^(sal|salinity|so|sss|psal|s_an|s_mn|salt|s)$/i;

export const TSDiagramView = () => {
  const zh = useLanguageStore((s) => s.language === "zh");
  const { variables, variable, units, dataShape, dimNames, dimUnits, scalingFactors } = useGlobalStore();
  const ncModule = useZarrStore((s) => s.ncModule);
  const { zArray } = useDimAxis();
  const { zIdx } = useAxisIndices();
  const canvasRef = useRef<HTMLCanvasElement | null>(null);

  const tempCandidates = useMemo(() => variables.filter((v) => TEMP_RE.test(v)), [variables]);
  const salCandidates = useMemo(() => variables.filter((v) => SAL_RE.test(v)), [variables]);
  const [tempVar, setTempVar] = useState<string>(() => tempCandidates[0] || variable || "");
  const [salVar, setSalVar] = useState<string>(() => salCandidates[0] || "");
  const [loading, setLoading] = useState(false);
  const [salArr, setSalArr] = useState<ArrayLike<number> | null>(null);
  const [tempArr, setTempArr] = useState<ArrayLike<number> | null>(null);
  const [tempUnit, setTempUnit] = useState<string | undefined>(units?.[0]);
  const [errMsg, setErrMsg] = useState<string | null>(null);

  useEffect(() => {
    if (!salVar && salCandidates[0]) setSalVar(salCandidates[0]);
    if (!tempVar && tempCandidates[0]) setTempVar(tempCandidates[0]);
  }, [tempCandidates, salCandidates, tempVar, salVar]);

  const loadPair = async () => {
    setErrMsg(null);
    setLoading(true);
    try {
      const sf = Math.pow(10, scalingFactors?.[0] ?? 0);
      // Fast path: if active variable matches tempVar, reuse GetCurrentArray
      let tData: ArrayLike<number> | null = null;
      if (variable && tempVar === variable) {
        const raw = GetCurrentArray();
        if (raw && raw.length > 0) {
          tData = Float32Array.from(raw as any, (v: number) => (Number.isFinite(v) ? v * sf : NaN));
          setTempUnit(units?.[0]);
        }
      } else if (ncModule && tempVar) {
        const info = await ncModule.getVariableInfo?.(tempVar);
        tData = await ncModule.getVariableArray(tempVar);
        setTempUnit(info?.attributes?.units ?? undefined);
      }

      let sData: ArrayLike<number> | null = null;
      if (variable && salVar === variable) {
        const raw = GetCurrentArray();
        if (raw && raw.length > 0) {
          sData = Float32Array.from(raw as any, (v: number) => (Number.isFinite(v) ? v * sf : NaN));
        }
      } else if (ncModule && salVar) {
        sData = await ncModule.getVariableArray(salVar);
      }
      if (!tData && !sData) {
        setErrMsg(zh ? "无法读取温度/盐度数组，请先绘制其中一个变量或确认数据集包含温盐变量。" : "Unable to read T/S arrays.");
      }
      setTempArr(tData);
      setSalArr(sData);
    } catch (e) {
      setErrMsg(e instanceof Error ? e.message : String(e));
    } finally {
      setLoading(false);
    }
  };

  // Compute vertical mean profile metrics (MLD / thermocline / column integral) from currently plotted array
  const profileMetrics = useMemo(() => {
    if (dataShape.length < 3 || !zArray || zArray.length < 2) return null;
    let raw: ArrayLike<number> | null = null;
    try { raw = GetCurrentArray(); } catch { return null; }
    if (!raw || raw.length === 0) return null;
    const nz = dataShape[0], ny = dataShape[1], nx = dataShape[2];
    const sf = Math.pow(10, scalingFactors?.[0] ?? 0);
    const meanVals = new Float64Array(nz);
    const meanSal = salArr && salArr.length >= nz * ny * nx ? new Float64Array(nz) : null;
    const slice = ny * nx;
    for (let z = 0; z < nz; z++) {
      let sum = 0, cnt = 0, sSum = 0, sCnt = 0;
      const off = z * slice;
      for (let i = 0; i < slice; i++) {
        const v = Number(raw[off + i]);
        if (Number.isFinite(v)) { sum += v * sf; cnt++; }
        if (meanSal) {
          const sv = Number(salArr![off + i]);
          if (Number.isFinite(sv)) { sSum += sv; sCnt++; }
        }
      }
      meanVals[z] = cnt > 0 ? sum / cnt : NaN;
      if (meanSal) meanSal[z] = sCnt > 0 ? sSum / sCnt : NaN;
    }
    const isTemp = TEMP_RE.test(variable ?? "") || /(temp|sst|theta)/i.test(variable ?? "");
    return {
      isTemp,
      metrics: computeProfileDerivedMetrics(zArray, meanVals, meanSal, units?.[0], isTemp ? "temp" : "generic"),
      zUnit: dimUnits[zIdx] ?? "m",
    };
  }, [dataShape, zArray, variable, units, dimUnits, zIdx, scalingFactors, salArr]);

  const tsPoints = useMemo(() => {
    if (!tempArr || !salArr) return [];
    return buildTSPoints(tempArr, salArr, dataShape, zArray, tempUnit, 5000);
  }, [tempArr, salArr, dataShape, zArray, tempUnit]);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || tsPoints.length === 0) return;
    const w = 360, h = 230;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    canvas.width = w * dpr; canvas.height = h * dpr;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.fillStyle = "#14161a";
    ctx.fillRect(0, 0, w, h);

    const padL = 42, padR = 14, padT = 18, padB = 34;
    const pw = w - padL - padR, ph = h - padT - padB;
    let sMin = Infinity, sMax = -Infinity, tMin = Infinity, tMax = -Infinity, zMax = 1;
    for (const p of tsPoints) {
      if (p.s < sMin) sMin = p.s; if (p.s > sMax) sMax = p.s;
      if (p.t < tMin) tMin = p.t; if (p.t > tMax) tMax = p.t;
      if (p.z > zMax) zMax = p.z;
    }
    const sPad = Math.max(0.2, (sMax - sMin) * 0.08);
    const tPad = Math.max(0.5, (tMax - tMin) * 0.08);
    sMin -= sPad; sMax += sPad; tMin -= tPad; tMax += tPad;
    const sx = (s: number) => padL + ((s - sMin) / (sMax - sMin)) * pw;
    const sy = (t: number) => padT + (1 - (t - tMin) / (tMax - tMin)) * ph;

    // Draw EOS-80 sigma_theta isopycnals
    ctx.strokeStyle = "rgba(148, 163, 184, 0.35)";
    ctx.lineWidth = 0.8;
    ctx.font = "9px monospace";
    ctx.fillStyle = "rgba(203, 213, 225, 0.7)";
    for (let targetSig = Math.floor(sigmaTheta(sMin, tMax)); targetSig <= Math.ceil(sigmaTheta(sMax, tMin)) + 1; targetSig += 1) {
      ctx.beginPath();
      let started = false;
      let lastX = 0, lastY = 0;
      for (let i = 0; i <= 40; i++) {
        const S = sMin + (i / 40) * (sMax - sMin);
        // Binary search T in [tMin, tMax] for sigmaTheta(S, T) == targetSig
        let lo = tMin, hi = tMax;
        const sLo = sigmaTheta(S, lo), sHi = sigmaTheta(S, hi);
        if (targetSig > sLo || targetSig < sHi) continue;
        for (let it = 0; it < 12; it++) {
          const mid = 0.5 * (lo + hi);
          if (sigmaTheta(S, mid) > targetSig) lo = mid; else hi = mid;
        }
        const x = sx(S), y = sy(0.5 * (lo + hi));
        if (!started) { ctx.moveTo(x, y); started = true; } else ctx.lineTo(x, y);
        lastX = x; lastY = y;
      }
      if (started) {
        ctx.stroke();
        if (targetSig % 2 === 0 && lastX > padL + 10 && lastY > padT + 8 && lastY < padT + ph - 4) {
          ctx.fillText(`${targetSig}`, Math.min(w - 22, lastX - 10), Math.max(padT + 9, lastY - 2));
        }
      }
    }

    // Scatter points colored by depth (shallow cyan -> deep amber/red)
    for (const p of tsPoints) {
      const f = Math.max(0, Math.min(1, p.z / zMax));
      const r = Math.round(56 + f * 190);
      const g = Math.round(189 - f * 120);
      const b = Math.round(248 - f * 180);
      ctx.fillStyle = `rgba(${r},${g},${b},0.65)`;
      ctx.fillRect(sx(p.s) - 1, sy(p.t) - 1, 2.2, 2.2);
    }

    // Axes frame
    ctx.strokeStyle = "rgba(255,255,255,0.3)";
    ctx.lineWidth = 1;
    ctx.strokeRect(padL, padT, pw, ph);
    ctx.fillStyle = "#e4e4e7";
    ctx.font = "10px system-ui, sans-serif";
    ctx.textAlign = "center";
    ctx.fillText(zh ? "盐度 Salinity (PSU)" : "Salinity (PSU)", padL + pw / 2, h - 6);
    ctx.save();
    ctx.translate(12, padT + ph / 2);
    ctx.rotate(-Math.PI / 2);
    ctx.fillText(zh ? "温度 (°C)" : "Temperature (°C)", 0, 0);
    ctx.restore();
    ctx.fillStyle = "#a1a1aa";
    ctx.font = "9px monospace";
    ctx.fillText(sMin.toFixed(1), padL, padT + ph + 12);
    ctx.fillText(sMax.toFixed(1), padL + pw - 8, padT + ph + 12);
    ctx.textAlign = "right";
    ctx.fillText(tMax.toFixed(1), padL - 4, padT + 6);
    ctx.fillText(tMin.toFixed(1), padL - 4, padT + ph);
    ctx.textAlign = "left";
    ctx.fillStyle = "#94a3b8";
    ctx.fillText(`σθ EOS-80 · n=${tsPoints.length}`, padL + 4, padT - 5);
  }, [tsPoints, zh]);

  return (
    <div className="space-y-2.5 text-[11px]">
      <div className="grid grid-cols-2 gap-1.5">
        <label className="space-y-0.5">
          <span className="text-muted-foreground">{zh ? "温度变量 (T)" : "Temperature (T)"}</span>
          <select
            value={tempVar}
            onChange={(e) => setTempVar(e.target.value)}
            className="w-full h-7 rounded-md border border-input bg-background px-1.5 text-[11px]"
          >
            <option value="">{zh ? "选择…" : "Select…"}</option>
            {variables.map((v) => <option key={v} value={v}>{v}</option>)}
          </select>
        </label>
        <label className="space-y-0.5">
          <span className="text-muted-foreground">{zh ? "盐度变量 (S)" : "Salinity (S)"}</span>
          <select
            value={salVar}
            onChange={(e) => setSalVar(e.target.value)}
            className="w-full h-7 rounded-md border border-input bg-background px-1.5 text-[11px]"
          >
            <option value="">{zh ? "选择…" : "Select…"}</option>
            {variables.map((v) => <option key={v} value={v}>{v}</option>)}
          </select>
        </label>
      </div>
      <button
        type="button"
        onClick={loadPair}
        disabled={loading || !tempVar || !salVar}
        className="w-full h-7 rounded-md bg-primary text-primary-foreground text-xs font-medium cursor-pointer disabled:opacity-50"
      >
        {loading ? (zh ? "计算中…" : "Computing…") : (zh ? "生成 T-S 图与等位密度线 σθ" : "Plot T-S Diagram & σθ")}
      </button>
      {errMsg && <p className="text-rose-400 text-[10.5px]">{errMsg}</p>}
      {tsPoints.length > 0 && (
        <canvas ref={canvasRef} className="w-full h-auto rounded-lg border border-border/60 block" />
      )}
      {profileMetrics && (
        <div className="rounded-lg border border-border/60 bg-muted/30 p-2 space-y-1 font-mono text-[10.5px] tabular-nums">
          <div className="text-muted-foreground font-sans font-medium text-[11px]">
            {zh ? `垂向特征量（基于 ${variable ?? "当前变量"} 全球平均廓线）` : `Derived Depth Metrics (${variable ?? "current"})`}
          </div>
          {profileMetrics.isTemp && (
            <>
              <div className="flex justify-between">
                <span className="text-muted-foreground">MLD (ΔT=0.2°C):</span>
                <span>{profileMetrics.metrics.mldByTemp !== null ? `${profileMetrics.metrics.mldByTemp.toFixed(1)} ${profileMetrics.zUnit}` : "—"}</span>
              </div>
              <div className="flex justify-between">
                <span className="text-muted-foreground">MLD (Δσθ=0.03):</span>
                <span>{profileMetrics.metrics.mldByDensity !== null ? `${profileMetrics.metrics.mldByDensity.toFixed(1)} ${profileMetrics.zUnit}` : "—"}</span>
              </div>
              <div className="flex justify-between">
                <span className="text-muted-foreground">{zh ? "温跃层深度:" : "Thermocline:"}</span>
                <span>{profileMetrics.metrics.thermoclineDepth !== null ? `${profileMetrics.metrics.thermoclineDepth.toFixed(1)} ${profileMetrics.zUnit}` : "—"}</span>
              </div>
            </>
          )}
          <div className="flex justify-between">
            <span className="text-muted-foreground">{zh ? "柱积分 ∫X dz:" : "Col. Integral ∫X dz:"}</span>
            <span>{profileMetrics.metrics.columnIntegral !== null ? profileMetrics.metrics.columnIntegral.toExponential(3) : "—"}</span>
          </div>
          {dimNames[zIdx] && (
            <div className="flex justify-between text-muted-foreground text-[10px]">
              <span>{zh ? "表层 / 底层:" : "Surface / Deep:"}</span>
              <span>
                {profileMetrics.metrics.surfaceVal !== null ? normalizeTempToC(profileMetrics.metrics.surfaceVal, units?.[0]).toFixed(2) : "—"} / {profileMetrics.metrics.deepVal !== null ? normalizeTempToC(profileMetrics.metrics.deepVal, units?.[0]).toFixed(2) : "—"}
              </span>
            </div>
          )}
        </div>
      )}
    </div>
  );
};
