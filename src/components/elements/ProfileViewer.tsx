"use client";

import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { X, ChevronLeft, ChevronRight, Download, MapPin, Layers, LineChart, Plus, Trash2 } from "lucide-react";
import { usePlotStore } from "@/stores/PlotStore";
import { useZarrStore } from "@/stores/ZarrStore";
import { useLanguageStore } from "@/lib/i18n";

interface ProfileVarMeta {
  name: string;
  units: string;
  longName: string;
  shape: number[];
  dimensions: string[];
}

interface StationPoint {
  idx: number;
  lon: number;
  lat: number;
  val: number | null;
  date: string;
  cycle: number;
}

interface ProfileCurve {
  profIdx: number;
  lon: number | null;
  lat: number | null;
  date: string;
  cycle: number;
  platform: string;
  depths: number[];
  values: number[];
  min: number | null;
  max: number | null;
  mean: number | null;
  count: number;
}

interface SectionData {
  variable: string;
  units: string;
  depthUnit: string;
  sortBy: string;
  zGrid: number[];
  xLabels: string[];
  xIndices: number[];
  grid: (number | null)[][];
  minVal: number;
  maxVal: number;
}

const OVERLAY_COLORS = ["#0ea5e9", "#f97316", "#10b981", "#a855f7", "#e11d48"];

function spectralColor(t: number): string {
  const x = Math.max(0, Math.min(1, t));
  const stops = [
    [94, 79, 162],
    [50, 136, 189],
    [102, 194, 165],
    [254, 224, 139],
    [244, 109, 67],
    [158, 1, 66],
  ];
  const scaled = x * (stops.length - 1);
  const i = Math.min(stops.length - 2, Math.floor(scaled));
  const f = scaled - i;
  const r = Math.round(stops[i][0] + (stops[i + 1][0] - stops[i][0]) * f);
  const g = Math.round(stops[i][1] + (stops[i + 1][1] - stops[i][1]) * f);
  const b = Math.round(stops[i][2] + (stops[i + 1][2] - stops[i][2]) * f);
  return `rgb(${r},${g},${b})`;
}

export const ProfileViewer: React.FC = () => {
  const zh = useLanguageStore((s) => s.language === "zh");
  const pv = usePlotStore((s) => s.profileViewer);
  const setPV = usePlotStore((s) => s.setProfileViewer);
  const ncModule = useZarrStore((s) => s.ncModule) as any;

  const [tab, setTab] = useState<"curve" | "map" | "section">("curve");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [activeVar, setActiveVar] = useState<string>("");
  const [vars, setVars] = useState<ProfileVarMeta[]>([]);
  const [units, setUnits] = useState("");
  const [longName, setLongName] = useState("");
  const [depthUnit, setDepthUnit] = useState("dbar");
  const [nProf, setNProf] = useState(0);
  const [nLevels, setNLevels] = useState(0);
  const [downsampled, setDownsampled] = useState(false);
  const [stations, setStations] = useState<StationPoint[]>([]);
  const [stats, setStats] = useState<{ min: number | null; p2: number | null; p98: number | null; max: number | null }>({ min: null, p2: null, p98: null, max: null });
  const [currentProfile, setCurrentProfile] = useState<ProfileCurve | null>(null);
  const [overlays, setOverlays] = useState<ProfileCurve[]>([]);
  const [hoverIdx, setHoverIdx] = useState<number | null>(null);
  const [coastlines, setCoastlines] = useState<number[][][]>([]);
  const [section, setSection] = useState<SectionData | null>(null);
  const [sortBy, setSortBy] = useState<"index" | "lat" | "lon">("index");
  const sectionCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const curveSvgRef = useRef<SVGSVGElement | null>(null);
  const summaryReqIdRef = useRef(0);
  const profileReqIdRef = useRef(0);

  const loadSummary = useCallback(async (varOverride?: string) => {
    if (!ncModule?.queryProfileTable) return;
    const reqId = ++summaryReqIdRef.current;
    // Invalidate any in-flight single-profile request for the previous variable
    profileReqIdRef.current++;
    setLoading(true);
    setError("");
    try {
      const res = await ncModule.queryProfileTable({
        action: "summary",
        variable: varOverride ?? pv.varName ?? undefined,
      });
      if (reqId !== summaryReqIdRef.current) return;
      setActiveVar(res.variable);
      setVars(res.variables || []);
      setUnits(res.units || "");
      setLongName(res.longName || res.variable);
      setDepthUnit(res.depthUnit || "dbar");
      setNProf(res.nProf || 0);
      setNLevels(res.nLevels || 0);
      setDownsampled(Boolean(res.downsampled));
      setStations(res.stations || []);
      setStats(res.stats || { min: null, p2: null, p98: null, max: null });
      setCurrentProfile(res.initialProfile || null);
      setOverlays([]);
      setSection(null);
      setHoverIdx(null);
    } catch (err) {
      if (reqId !== summaryReqIdRef.current) return;
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      if (reqId === summaryReqIdRef.current) setLoading(false);
    }
  }, [ncModule, pv.varName]);

  const loadSingleProfile = useCallback(async (profIdx: number) => {
    if (!ncModule?.queryProfileTable || !activeVar) return;
    const reqId = ++profileReqIdRef.current;
    try {
      const res = await ncModule.queryProfileTable({
        action: "profile",
        variable: activeVar,
        profIdx,
      });
      if (reqId !== profileReqIdRef.current) return;
      setCurrentProfile(res.profile);
      setHoverIdx(null);
    } catch (err) {
      if (reqId !== profileReqIdRef.current) return;
      setError(err instanceof Error ? err.message : String(err));
    }
  }, [ncModule, activeVar]);

  useEffect(() => {
    if (!pv.active) return;
    setTab("curve");
    loadSummary(pv.varName ?? undefined);
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setPV({ varName: null, active: false });
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [pv.active, pv.varName, loadSummary, setPV]);

  // Lazy load bundled Natural Earth 110m coastlines for station map
  useEffect(() => {
    if (!pv.active || tab !== "map" || coastlines.length > 0) return;
    fetch("./ne_110m_coastline.json")
      .then((r) => r.json())
      .then((geo) => {
        const segs: number[][][] = [];
        for (const f of geo?.features || []) {
          const g = f?.geometry;
          if (!g) continue;
          if (g.type === "LineString") segs.push(g.coordinates);
          else if (g.type === "MultiLineString") segs.push(...g.coordinates);
        }
        setCoastlines(segs);
      })
      .catch(() => {});
  }, [pv.active, tab, coastlines.length]);

  // Lazy load section matrix
  useEffect(() => {
    if (!pv.active || tab !== "section" || !activeVar || !ncModule?.queryProfileTable) return;
    if (section && section.variable === activeVar && section.sortBy === sortBy) return;
    let cancelled = false;
    setLoading(true);
    ncModule.queryProfileTable({ action: "section", variable: activeVar, sortBy })
      .then((res: SectionData) => { if (!cancelled) setSection(res); })
      .catch((err: any) => { if (!cancelled) setError(err instanceof Error ? err.message : String(err)); })
      .finally(() => { if (!cancelled) setLoading(false); });
    return () => { cancelled = true; };
  }, [pv.active, tab, activeVar, sortBy, ncModule, section]);

  // Render section canvas
  useEffect(() => {
    if (tab !== "section" || !section || !sectionCanvasRef.current) return;
    const canvas = sectionCanvasRef.current;
    const nx = section.grid.length;
    const nz = section.zGrid.length;
    if (nx === 0 || nz === 0) return;
    canvas.width = nx;
    canvas.height = nz;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    ctx.clearRect(0, 0, nx, nz);
    const span = Math.max(1e-6, section.maxVal - section.minVal);
    for (let xi = 0; xi < nx; xi++) {
      const col = section.grid[xi];
      for (let zi = 0; zi < nz; zi++) {
        const v = col[zi];
        if (v === null || v === undefined || !Number.isFinite(v)) continue;
        ctx.fillStyle = spectralColor((v - section.minVal) / span);
        ctx.fillRect(xi, zi, 1, 1);
      }
    }
  }, [tab, section]);

  const mapBounds = useMemo(() => {
    if (!stations.length) return { lonMin: -180, lonMax: 180, latMin: -90, latMax: 90 };
    let loMin = Infinity, loMax = -Infinity, laMin = Infinity, laMax = -Infinity;
    for (const s of stations) {
      if (s.lon < loMin) loMin = s.lon;
      if (s.lon > loMax) loMax = s.lon;
      if (s.lat < laMin) laMin = s.lat;
      if (s.lat > laMax) laMax = s.lat;
    }
    const lonSpan = Math.max(12, loMax - loMin);
    const latSpan = Math.max(8, laMax - laMin);
    const padX = Math.max(4, lonSpan * 0.18);
    const padY = Math.max(3, latSpan * 0.22);
    // Keep global context if trajectory spans wide region
    if (lonSpan > 220) return { lonMin: -180, lonMax: 180, latMin: -85, latMax: 85 };
    return {
      lonMin: Math.max(-180, loMin - padX),
      lonMax: Math.min(180, loMax + padX),
      latMin: Math.max(-85, laMin - padY),
      latMax: Math.min(85, laMax + padY),
    };
  }, [stations]);

  const curveBounds = useMemo(() => {
    const all = [currentProfile, ...overlays].filter(Boolean) as ProfileCurve[];
    let vMin = Infinity, vMax = -Infinity, dMin = Infinity, dMax = -Infinity;
    for (const p of all) {
      for (const v of p.values) { if (v < vMin) vMin = v; if (v > vMax) vMax = v; }
      for (const d of p.depths) { if (d < dMin) dMin = d; if (d > dMax) dMax = d; }
    }
    if (!Number.isFinite(vMin)) return { vMin: 0, vMax: 1, dMin: 0, dMax: 100 };
    const vPad = Math.max((vMax - vMin) * 0.08, 1e-3);
    const dPad = Math.max((dMax - dMin) * 0.04, 1);
    return { vMin: vMin - vPad, vMax: vMax + vPad, dMin: Math.max(0, dMin - dPad), dMax: dMax + dPad };
  }, [currentProfile, overlays]);

  const exportCurvePNG = () => {
    if (!curveSvgRef.current || !currentProfile) return;
    const svg = curveSvgRef.current;
    const clone = svg.cloneNode(true) as SVGSVGElement;
    clone.setAttribute("xmlns", "http://www.w3.org/2000/svg");
    clone.querySelectorAll("[data-theme-text]").forEach((el) => el.setAttribute("fill", "#111827"));
    clone.querySelectorAll("[data-theme-muted]").forEach((el) => el.setAttribute("fill", "#4b5563"));
    clone.querySelectorAll("[data-theme-grid]").forEach((el) => el.setAttribute("stroke", "#e5e7eb"));
    const str = new XMLSerializer().serializeToString(clone);
    const img = new Image();
    img.onload = () => {
      const c = document.createElement("canvas");
      c.width = 1440;
      c.height = 960;
      const ctx = c.getContext("2d");
      if (!ctx) return;
      ctx.fillStyle = "#ffffff";
      ctx.fillRect(0, 0, c.width, c.height);
      ctx.fillStyle = "#111827";
      ctx.font = "600 26px system-ui, sans-serif";
      ctx.fillText(`${activeVar} (${units}) — Profile #${currentProfile.cycle}  ${currentProfile.date.slice(0, 10)}`, 60, 56);
      ctx.drawImage(img, 40, 80, 1360, 840);
      const a = document.createElement("a");
      a.href = c.toDataURL("image/png");
      a.download = `${activeVar}_profile_${currentProfile.cycle}.png`;
      a.click();
    };
    img.src = "data:image/svg+xml;charset=utf-8," + encodeURIComponent(str);
  };

  if (!pv.active || typeof document === "undefined") return null;

  const pinCurrent = () => {
    if (!currentProfile) return;
    setOverlays((prev) => {
      if (prev.some((p) => p.profIdx === currentProfile.profIdx)) return prev;
      return [...prev.slice(-3), currentProfile];
    });
  };

  const W = 720, H = 430, ML = 64, MR = 28, MT = 24, MB = 52;
  const PW = W - ML - MR, PH = H - MT - MB;
  const xOf = (v: number) => ML + ((v - curveBounds.vMin) / Math.max(1e-9, curveBounds.vMax - curveBounds.vMin)) * PW;
  const yOf = (d: number) => MT + ((d - curveBounds.dMin) / Math.max(1e-9, curveBounds.dMax - curveBounds.dMin)) * PH;

  const vTicks = Array.from({ length: 6 }, (_, i) => curveBounds.vMin + (i / 5) * (curveBounds.vMax - curveBounds.vMin));
  const dTicks = Array.from({ length: 6 }, (_, i) => curveBounds.dMin + (i / 5) * (curveBounds.dMax - curveBounds.dMin));

  const mapW = 720, mapH = 400;
  const mx = (lon: number) => ((lon - mapBounds.lonMin) / Math.max(1e-6, mapBounds.lonMax - mapBounds.lonMin)) * mapW;
  const my = (lat: number) => (1 - (lat - mapBounds.latMin) / Math.max(1e-6, mapBounds.latMax - mapBounds.latMin)) * mapH;
  const sLo = stats.p2 ?? stats.min ?? 0;
  const sHi = stats.p98 ?? stats.max ?? 1;
  const sSpan = Math.max(1e-6, sHi - sLo);

  const curStationIdx = currentProfile?.profIdx ?? 0;
  const hoverPt = currentProfile && hoverIdx !== null && hoverIdx >= 0 && hoverIdx < currentProfile.depths.length
    ? { d: currentProfile.depths[hoverIdx], v: currentProfile.values[hoverIdx] }
    : null;

  return createPortal(
    <div
      className="fixed inset-0 z-[82] flex items-center justify-center bg-black/50 backdrop-blur-[4px] p-4"
      onClick={(e) => {
        if (e.target === e.currentTarget) setPV({ varName: null, active: false });
      }}
    >
      <div className="w-[min(920px,96vw)] max-h-[90vh] flex flex-col rounded-2xl border border-border/70 bg-popover/96 backdrop-blur-2xl shadow-2xl overflow-hidden text-popover-foreground">
        {/* Header */}
        <div className="flex flex-wrap items-center justify-between gap-2 px-5 py-3.5 border-b border-border/60">
          <div className="flex items-center gap-2.5 min-w-0">
            <span className="px-2 py-0.5 rounded-full text-[10px] font-medium bg-sky-500/12 text-sky-400 border border-sky-500/25 shrink-0">
              {zh ? "剖面观测" : "Profile Obs"}
            </span>
            <select
              value={activeVar}
              onChange={(e) => loadSummary(e.target.value)}
              className="h-7 rounded-lg border border-input bg-background/80 px-2 text-xs font-mono font-semibold outline-none focus:ring-2 focus:ring-primary/40 cursor-pointer max-w-[240px]"
            >
              {vars.map((v) => (
                <option key={v.name} value={v.name}>
                  {v.name}{v.units ? ` (${v.units})` : ""}
                </option>
              ))}
            </select>
            <span className="text-[11px] text-muted-foreground font-mono tabular-nums truncate">
              {nProf} {zh ? "站" : "stns"} × {nLevels} {zh ? "层" : "lev"}
            </span>
          </div>

          <div className="flex items-center gap-2">
            <div className="inline-flex items-center rounded-xl bg-muted/65 p-0.5 gap-0.5">
              {([
                ["curve", zh ? "垂直廓线" : "Profile", LineChart],
                ["map", zh ? "站位分布" : "Stations", MapPin],
                ["section", zh ? "剖面矩阵" : "Section", Layers],
              ] as const).map(([key, label, Icon]) => (
                <button
                  key={key}
                  type="button"
                  onClick={() => setTab(key)}
                  className={`inline-flex items-center gap-1 h-7 px-2.5 rounded-lg text-[11.5px] font-medium cursor-pointer transition-all ${
                    tab === key ? "bg-background text-foreground shadow-sm" : "text-muted-foreground hover:text-foreground"
                  }`}
                >
                  <Icon className="size-3.5" />
                  {label}
                </button>
              ))}
            </div>
            <button
              type="button"
              onClick={() => setPV({ varName: null, active: false })}
              className="h-7 w-7 rounded-lg inline-flex items-center justify-center text-muted-foreground hover:text-foreground hover:bg-muted/60 cursor-pointer"
              aria-label="Close"
            >
              <X className="size-4" />
            </button>
          </div>
        </div>

        {/* Body */}
        <div className="flex-1 overflow-y-auto px-5 py-4 space-y-3">
          {error && (
            <div className="rounded-xl border border-rose-500/30 bg-rose-500/10 px-3.5 py-2 text-xs text-rose-400">
              {error}
            </div>
          )}

          {tab === "curve" && (
            <>
              {/* Compact metadata & stats bar */}
              <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                <div className="flex flex-wrap items-center gap-2 text-muted-foreground font-mono text-[11px] tabular-nums">
                  {currentProfile && (
                    <>
                      <span className="text-foreground font-semibold">
                        #{currentProfile.cycle}
                      </span>
                      {currentProfile.date && <span>{currentProfile.date.slice(0, 10)}</span>}
                      {currentProfile.lat !== null && currentProfile.lon !== null && (
                        <span>
                          {Math.abs(currentProfile.lat).toFixed(2)}°{currentProfile.lat >= 0 ? "N" : "S"},{" "}
                          {Math.abs(currentProfile.lon).toFixed(2)}°{currentProfile.lon >= 0 ? "E" : "W"}
                        </span>
                      )}
                      {currentProfile.platform && <span className="opacity-75">WMO {currentProfile.platform}</span>}
                      <span className="px-1.5 py-0.5 rounded bg-muted/60 text-foreground">
                        {currentProfile.count} pts
                      </span>
                    </>
                  )}
                </div>
                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    onClick={pinCurrent}
                    className="inline-flex items-center gap-1 h-7 px-2.5 rounded-lg border border-border/70 bg-muted/40 hover:bg-muted text-[11px] font-medium cursor-pointer transition-colors"
                  >
                    <Plus className="size-3" />
                    {zh ? "叠加对比" : "Overlay"}
                  </button>
                  {overlays.length > 0 && (
                    <button
                      type="button"
                      onClick={() => setOverlays([])}
                      className="inline-flex items-center gap-1 h-7 px-2 rounded-lg border border-border/70 bg-muted/40 hover:bg-muted text-[11px] text-muted-foreground hover:text-foreground cursor-pointer"
                    >
                      <Trash2 className="size-3" />
                      {overlays.length}
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={exportCurvePNG}
                    className="inline-flex items-center gap-1 h-7 px-2.5 rounded-lg border border-border/70 bg-muted/40 hover:bg-muted text-[11px] font-medium cursor-pointer transition-colors"
                  >
                    <Download className="size-3" />
                    PNG
                  </button>
                </div>
              </div>

              {/* Main SVG Profile Plot */}
              <div className="rounded-xl border border-border/60 bg-background/50 p-2 relative">
                {loading && (
                  <div className="absolute inset-0 flex items-center justify-center bg-background/60 backdrop-blur-[1px] rounded-xl text-xs text-muted-foreground">
                    {zh ? "读取剖面中…" : "Loading profiles…"}
                  </div>
                )}
                <svg
                  ref={curveSvgRef}
                  viewBox={`0 0 ${W} ${H}`}
                  className="w-full h-auto block select-none"
                  onMouseMove={(e) => {
                    if (!currentProfile || !currentProfile.depths.length) return;
                    const rect = e.currentTarget.getBoundingClientRect();
                    const sy = ((e.clientY - rect.top) / rect.height) * H;
                    const dHover = curveBounds.dMin + ((sy - MT) / PH) * (curveBounds.dMax - curveBounds.dMin);
                    let best = 0, bestDiff = Infinity;
                    for (let i = 0; i < currentProfile.depths.length; i++) {
                      const df = Math.abs(currentProfile.depths[i] - dHover);
                      if (df < bestDiff) { bestDiff = df; best = i; }
                    }
                    setHoverIdx(best);
                  }}
                  onMouseLeave={() => setHoverIdx(null)}
                >
                  {/* Grid lines */}
                  {vTicks.map((t, i) => (
                    <g key={`v${i}`}>
                      <line data-theme-grid x1={xOf(t)} y1={MT} x2={xOf(t)} y2={H - MB} stroke="currentColor" strokeOpacity={0.1} strokeDasharray="3 3" />
                      <text data-theme-muted x={xOf(t)} y={H - MB + 18} textAnchor="middle" fontSize="11" fill="currentColor" opacity={0.65} fontFamily="monospace">
                        {t.toFixed(Math.abs(t) < 10 ? 2 : 1)}
                      </text>
                    </g>
                  ))}
                  {dTicks.map((d, i) => (
                    <g key={`d${i}`}>
                      <line data-theme-grid x1={ML} y1={yOf(d)} x2={W - MR} y2={yOf(d)} stroke="currentColor" strokeOpacity={0.1} strokeDasharray="3 3" />
                      <text data-theme-muted x={ML - 8} y={yOf(d) + 4} textAnchor="end" fontSize="11" fill="currentColor" opacity={0.65} fontFamily="monospace">
                        {d.toFixed(0)}
                      </text>
                    </g>
                  ))}
                  <rect data-theme-grid x={ML} y={MT} width={PW} height={PH} fill="none" stroke="currentColor" strokeOpacity={0.22} />

                  {/* Axis Labels */}
                  <text data-theme-text x={ML + PW / 2} y={H - 12} textAnchor="middle" fontSize="12" fontWeight="500" fill="currentColor">
                    {activeVar}{units ? ` [${units}]` : ""}
                  </text>
                  <text
                    data-theme-text
                    transform={`translate(18, ${MT + PH / 2}) rotate(-90)`}
                    textAnchor="middle"
                    fontSize="12"
                    fontWeight="500"
                    fill="currentColor"
                  >
                    {zh ? `深度 / 压力 [${depthUnit}]` : `Depth / Pressure [${depthUnit}]`}
                  </text>

                  {/* Pinned overlay profiles */}
                  {overlays.map((ov, oi) => {
                    const col = OVERLAY_COLORS[(oi + 1) % OVERLAY_COLORS.length];
                    const pts = ov.depths.map((d, k) => `${xOf(ov.values[k]).toFixed(1)},${yOf(d).toFixed(1)}`).join(" ");
                    return (
                      <polyline key={ov.profIdx} points={pts} fill="none" stroke={col} strokeWidth={1.6} strokeOpacity={0.65} />
                    );
                  })}

                  {/* Active profile */}
                  {currentProfile && currentProfile.depths.length > 0 && (
                    <>
                      <polyline
                        points={currentProfile.depths.map((d, k) => `${xOf(currentProfile.values[k]).toFixed(1)},${yOf(d).toFixed(1)}`).join(" ")}
                        fill="none"
                        stroke={OVERLAY_COLORS[0]}
                        strokeWidth={2.4}
                        strokeLinejoin="round"
                      />
                      {currentProfile.depths.map((d, k) => (
                        <circle key={k} cx={xOf(currentProfile.values[k])} cy={yOf(d)} r={currentProfile.depths.length > 180 ? 1.5 : 2.6} fill={OVERLAY_COLORS[0]} opacity={0.85} />
                      ))}
                    </>
                  )}

                  {/* Crosshair */}
                  {hoverPt && (
                    <g>
                      <line x1={ML} y1={yOf(hoverPt.d)} x2={W - MR} y2={yOf(hoverPt.d)} stroke="#0ea5e9" strokeOpacity={0.5} strokeDasharray="3 3" />
                      <circle cx={xOf(hoverPt.v)} cy={yOf(hoverPt.d)} r={4.5} fill="#0ea5e9" stroke="#ffffff" strokeWidth={1.5} />
                    </g>
                  )}
                </svg>

                {hoverPt && (
                  <div className="pointer-events-none absolute top-4 right-5 rounded-lg border border-border/70 bg-popover/92 px-2.5 py-1.5 text-[11px] font-mono shadow-md tabular-nums">
                    <div className="text-sky-400 font-semibold">{hoverPt.v.toFixed(3)} {units}</div>
                    <div className="text-muted-foreground">{hoverPt.d.toFixed(1)} {depthUnit}</div>
                  </div>
                )}
              </div>

              {/* Station Scrubber */}
              <div className="flex items-center gap-2.5">
                <button
                  type="button"
                  disabled={curStationIdx <= 0}
                  onClick={() => loadSingleProfile(curStationIdx - 1)}
                  className="h-8 w-8 rounded-lg border border-border/70 bg-muted/40 hover:bg-muted inline-flex items-center justify-center disabled:opacity-35 cursor-pointer"
                >
                  <ChevronLeft className="size-4" />
                </button>
                <input
                  type="range"
                  min={0}
                  max={Math.max(0, nProf - 1)}
                  value={curStationIdx}
                  onChange={(e) => loadSingleProfile(Number(e.target.value))}
                  className="flex-1 accent-sky-500 cursor-pointer"
                />
                <span className="text-[11px] font-mono tabular-nums text-muted-foreground min-w-[68px] text-right">
                  {curStationIdx + 1} / {nProf}
                </span>
                <button
                  type="button"
                  disabled={curStationIdx >= nProf - 1}
                  onClick={() => loadSingleProfile(curStationIdx + 1)}
                  className="h-8 w-8 rounded-lg border border-border/70 bg-muted/40 hover:bg-muted inline-flex items-center justify-center disabled:opacity-35 cursor-pointer"
                >
                  <ChevronRight className="size-4" />
                </button>
              </div>
              {overlays.length > 0 && (
                <div className="flex flex-wrap gap-1.5 pt-0.5">
                  {overlays.map((ov, oi) => (
                    <span
                      key={ov.profIdx}
                      className="inline-flex items-center gap-1.5 px-2 py-0.5 rounded-full text-[10.5px] font-mono border border-border/60 bg-muted/40"
                    >
                      <span className="size-2 rounded-full" style={{ backgroundColor: OVERLAY_COLORS[(oi + 1) % OVERLAY_COLORS.length] }} />
                      #{ov.cycle} {ov.date.slice(0, 10)}
                    </span>
                  ))}
                </div>
              )}
              <div className="text-[11px] text-muted-foreground font-mono flex flex-wrap justify-between gap-2 pt-0.5">
                <span>{longName}</span>
                <span className="tabular-nums">
                  {zh ? "全集范围" : "Range"}: {stats.min ?? "—"} ~ {stats.max ?? "—"} {units}
                </span>
              </div>
            </>
          )}

          {tab === "map" && (
            <div className="space-y-2.5">
              <div className="rounded-xl border border-border/60 bg-background/50 overflow-hidden">
                <svg viewBox={`0 0 ${mapW} ${mapH}`} className="w-full h-auto block">
                  {/* Lat/Lon Graticule for open-ocean context */}
                  {Array.from({ length: 5 }, (_, i) => {
                    const lon = mapBounds.lonMin + ((i + 0.5) / 5) * (mapBounds.lonMax - mapBounds.lonMin);
                    const x = mx(lon);
                    const lbl = `${Math.abs(lon).toFixed(lon % 1 === 0 ? 0 : 1)}°${lon >= 0 ? "E" : "W"}`;
                    return (
                      <g key={`glon${i}`}>
                        <line x1={x} y1={0} x2={x} y2={mapH} stroke="currentColor" strokeOpacity={0.09} strokeDasharray="3 4" />
                        <text x={x} y={mapH - 8} textAnchor="middle" fontSize="10" fill="currentColor" opacity={0.48} fontFamily="monospace">{lbl}</text>
                      </g>
                    );
                  })}
                  {Array.from({ length: 4 }, (_, i) => {
                    const lat = mapBounds.latMin + ((i + 0.5) / 4) * (mapBounds.latMax - mapBounds.latMin);
                    const y = my(lat);
                    const lbl = `${Math.abs(lat).toFixed(lat % 1 === 0 ? 0 : 1)}°${lat >= 0 ? "N" : "S"}`;
                    return (
                      <g key={`glat${i}`}>
                        <line x1={0} y1={y} x2={mapW} y2={y} stroke="currentColor" strokeOpacity={0.09} strokeDasharray="3 4" />
                        <text x={8} y={y - 4} fontSize="10" fill="currentColor" opacity={0.48} fontFamily="monospace">{lbl}</text>
                      </g>
                    );
                  })}
                  {/* Coastlines */}
                  {coastlines.map((line, i) => {
                    const d = line.map((pt, k) => `${k === 0 ? "M" : "L"}${mx(pt[0]).toFixed(1)},${my(pt[1]).toFixed(1)}`).join(" ");
                    return <path key={i} d={d} fill="none" stroke="currentColor" strokeOpacity={0.28} strokeWidth={0.9} />;
                  })}
                  {/* Float trajectory polyline when <= 400 stations */}
                  {stations.length > 1 && stations.length <= 400 && (
                    <polyline
                      points={stations.map((s) => `${mx(s.lon).toFixed(1)},${my(s.lat).toFixed(1)}`).join(" ")}
                      fill="none"
                      stroke="#38bdf8"
                      strokeOpacity={0.35}
                      strokeWidth={1.2}
                    />
                  )}
                  {/* Station markers */}
                  {stations.map((s) => {
                    const isSel = s.idx === curStationIdx;
                    const col = s.val !== null ? spectralColor((s.val - sLo) / sSpan) : "#94a3b8";
                    return (
                      <circle
                        key={s.idx}
                        cx={mx(s.lon)}
                        cy={my(s.lat)}
                        r={isSel ? 6.5 : 4}
                        fill={col}
                        stroke={isSel ? "#ffffff" : "rgba(0,0,0,0.45)"}
                        strokeWidth={isSel ? 2.2 : 0.8}
                        className="cursor-pointer transition-transform"
                        onClick={() => {
                          loadSingleProfile(s.idx);
                          setTab("curve");
                        }}
                      >
                        <title>{`#${s.cycle} (${s.date}) · ${s.lat.toFixed(2)}°, ${s.lon.toFixed(2)}° · ${s.val ?? "NaN"} ${units}`}</title>
                      </circle>
                    );
                  })}
                </svg>
              </div>
              <div className="flex items-center justify-between text-[11px] text-muted-foreground">
                <span>
                  {zh ? "点击任意站位点即可跳转查看其垂直廓线" : "Click any station dot to inspect its vertical profile"}
                  {downsampled ? (zh ? `（已抽样显示 ${stations.length} / ${nProf} 站）` : ` (showing ${stations.length} / ${nProf})`) : ""}
                </span>
                <div className="flex items-center gap-1.5 font-mono tabular-nums">
                  <span>{sLo.toFixed(1)}</span>
                  <div className="w-24 h-2 rounded-full" style={{ background: `linear-gradient(to right, ${[0, 0.25, 0.5, 0.75, 1].map((t) => spectralColor(t)).join(",")})` }} />
                  <span>{sHi.toFixed(1)} {units}</span>
                </div>
              </div>
            </div>
          )}

          {tab === "section" && (
            <div className="space-y-2.5">
              <div className="flex items-center justify-between text-xs">
                <div className="inline-flex items-center gap-1.5">
                  <span className="text-muted-foreground text-[11px]">{zh ? "横轴排序" : "Sort by"}:</span>
                  {(["index", "lat", "lon"] as const).map((k) => (
                    <button
                      key={k}
                      type="button"
                      onClick={() => setSortBy(k)}
                      className={`h-6 px-2 rounded-md text-[11px] cursor-pointer transition-colors ${
                        sortBy === k ? "bg-sky-500/20 text-sky-400 font-medium" : "text-muted-foreground hover:bg-muted"
                      }`}
                    >
                      {k === "index" ? (zh ? "站序 / 时间" : "Time / Index") : k === "lat" ? (zh ? "纬度" : "Lat") : (zh ? "经度" : "Lon")}
                    </button>
                  ))}
                </div>
                {section && (
                  <div className="flex items-center gap-1.5 font-mono text-[11px] text-muted-foreground tabular-nums">
                    <span>{section.minVal.toFixed(1)}</span>
                    <div className="w-24 h-2 rounded-full" style={{ background: `linear-gradient(to right, ${[0, 0.25, 0.5, 0.75, 1].map((t) => spectralColor(t)).join(",")})` }} />
                    <span>{section.maxVal.toFixed(1)} {units}</span>
                  </div>
                )}
              </div>

              <div className="rounded-xl border border-border/60 bg-background/50 p-3 relative">
                {loading && (
                  <div className="absolute inset-0 flex items-center justify-center bg-background/60 rounded-xl text-xs text-muted-foreground">
                    {zh ? "生成剖面矩阵中…" : "Computing section…"}
                  </div>
                )}
                <div className="flex gap-2">
                  <div className="flex flex-col justify-between text-[10px] font-mono text-muted-foreground tabular-nums py-0.5 text-right w-12 shrink-0">
                    <span>{section?.zGrid?.[0]?.toFixed(0) ?? 0}</span>
                    <span>{section?.zGrid?.[Math.floor((section.zGrid.length - 1) / 2)]?.toFixed(0) ?? ""}</span>
                    <span>{section?.zGrid?.[section.zGrid.length - 1]?.toFixed(0) ?? ""} {depthUnit}</span>
                  </div>
                  <canvas
                    ref={sectionCanvasRef}
                    className="flex-1 h-[340px] rounded-lg border border-border/40 cursor-pointer"
                    style={{ imageRendering: "pixelated" }}
                    onClick={(e) => {
                      if (!section || !section.xIndices.length) return;
                      const rect = e.currentTarget.getBoundingClientRect();
                      const xi = Math.max(0, Math.min(section.xIndices.length - 1, Math.floor(((e.clientX - rect.left) / rect.width) * section.xIndices.length)));
                      loadSingleProfile(section.xIndices[xi]);
                      setTab("curve");
                    }}
                  />
                </div>
                {section && section.xLabels.length > 0 && (
                  <div className="flex justify-between text-[10px] font-mono text-muted-foreground pl-14 pt-1.5">
                    <span>{section.xLabels[0]}</span>
                    <span>{section.xLabels[Math.floor(section.xLabels.length / 2)]}</span>
                    <span>{section.xLabels[section.xLabels.length - 1]}</span>
                  </div>
                )}
              </div>
              <p className="text-[11px] text-muted-foreground">
                {zh ? "点击剖面图任意列可跳转查看对应站位的垂直廓线。" : "Click any column to open that station's vertical profile."}
              </p>
            </div>
          )}
        </div>
      </div>
    </div>,
    document.body
  );
};
