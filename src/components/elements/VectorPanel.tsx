"use client";

import React, { useMemo } from "react";
import { RiCloseLargeLine } from "react-icons/ri";
import { Button } from "@/components/ui/button-enhanced";
import { usePlotStore } from "@/stores/PlotStore";
import { useGlobalStore } from "@/stores/GlobalStore";
import { useLanguageStore } from "@/lib/i18n";

const U_RE = /^(u|uo|uwnd|u10|u_vel|tau_x|taux|eastward)/i;
const V_RE = /^(v|vo|vwnd|v10|v_vel|tau_y|tauy|northward)/i;

export const VectorPanel = () => {
  const zh = useLanguageStore((s) => s.language === "zh");
  const {
    showVectorOverlay, vectorMode, vectorUName, vectorVName,
    vectorStride, vectorScale, vectorColor,
    setShowVectorOverlay, setVectorMode, setVectorUName, setVectorVName,
    setVectorStride, setVectorScale, setVectorColor,
  } = usePlotStore();
  const variables = useGlobalStore((s) => s.variables);

  const autoU = useMemo(() => variables.find((v) => U_RE.test(v)) ?? "", [variables]);
  const autoV = useMemo(() => variables.find((v) => V_RE.test(v)) ?? "", [variables]);

  if (!showVectorOverlay) return null;

  return (
    <div className="fixed left-16 top-16 z-[58] w-[260px] rounded-xl border border-border bg-popover/95 backdrop-blur-xl shadow-2xl p-3 text-xs text-popover-foreground space-y-2.5">
      <div className="flex items-center justify-between">
        <span className="font-semibold">{zh ? "矢量场叠加（Arrows / 流线）" : "Vector Field Overlay"}</span>
        <Button size="icon" variant="ghost" className="size-6 rounded-full cursor-pointer" onClick={() => setShowVectorOverlay(false)}>
          <RiCloseLargeLine className="size-3" />
        </Button>
      </div>
      <div className="grid grid-cols-2 gap-1.5 text-[11px]">
        <label className="space-y-0.5">
          <span className="text-muted-foreground">U {zh ? "分量" : "comp"}</span>
          <select value={vectorUName ?? autoU} onChange={(e) => setVectorUName(e.target.value || null)} className="w-full h-7 rounded border border-input bg-background px-1">
            <option value="">{zh ? "自动" : "Auto"}</option>
            {variables.map((v) => <option key={v} value={v}>{v}</option>)}
          </select>
        </label>
        <label className="space-y-0.5">
          <span className="text-muted-foreground">V {zh ? "分量" : "comp"}</span>
          <select value={vectorVName ?? autoV} onChange={(e) => setVectorVName(e.target.value || null)} className="w-full h-7 rounded border border-input bg-background px-1">
            <option value="">{zh ? "自动" : "Auto"}</option>
            {variables.map((v) => <option key={v} value={v}>{v}</option>)}
          </select>
        </label>
      </div>
      <div className="grid grid-cols-2 gap-1 rounded-lg bg-muted/60 p-0.5 text-[11px]">
        {(["arrows", "streamlines"] as const).map((m) => (
          <button
            key={m} type="button" onClick={() => setVectorMode(m)}
            className={`h-6 rounded-md font-medium cursor-pointer ${vectorMode === m ? "bg-background text-foreground shadow-sm" : "text-muted-foreground"}`}
          >
            {m === "arrows" ? (zh ? "箭头" : "Arrows") : (zh ? "流线" : "Streamlines")}
          </button>
        ))}
      </div>
      <label className="block space-y-1">
        <div className="flex justify-between text-[11px]"><span className="text-muted-foreground">{zh ? "抽样间隔" : "Stride"}</span><span className="font-mono">{vectorStride}</span></div>
        <input type="range" min={2} max={18} step={1} value={vectorStride} onChange={(e) => setVectorStride(Number(e.target.value))} className="w-full accent-primary cursor-pointer" />
      </label>
      <label className="block space-y-1">
        <div className="flex justify-between text-[11px]"><span className="text-muted-foreground">{zh ? "缩放长度" : "Scale"}</span><span className="font-mono">{vectorScale.toFixed(1)}×</span></div>
        <input type="range" min={0.3} max={3} step={0.1} value={vectorScale} onChange={(e) => setVectorScale(Number(e.target.value))} className="w-full accent-primary cursor-pointer" />
      </label>
      <div className="flex items-center justify-between text-[11px]">
        <span className="text-muted-foreground">{zh ? "线条颜色" : "Color"}</span>
        <input type="color" value={vectorColor} onChange={(e) => setVectorColor(e.target.value)} className="w-8 h-6 rounded border border-border cursor-pointer bg-transparent" />
      </div>
      {!autoU && !vectorUName && (
        <p className="text-[10.5px] text-amber-400" title={zh ? "当前文件未自动检测到 u/v 矢量分量，请在上方手动选择" : "No u/v variables auto-detected; select manually above."}>
          {zh ? "请手动指定 u/v 分量" : "Select u/v manually"}
        </p>
      )}
    </div>
  );
};
