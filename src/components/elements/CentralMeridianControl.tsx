"use client";

import React, { useEffect, useState } from "react";
import { Compass } from "lucide-react";
import { usePlotStore } from "@/stores/PlotStore";
import { useGlobalStore } from "@/stores/GlobalStore";
import { useLanguageStore } from "@/lib/i18n";
import {
  DEFAULT_NATIVE_CRS,
  PROJECTION_PRESETS,
  QUICK_CENTRAL_LONS,
  detectPresetId,
  formatLonLabel,
  lonToSphereDir,
  normalizeLon180,
} from "@/data/geo/projectionPresets";
import { reproject } from "@/gpu/textures/ProjectionTexture";
import { safeInvalidate as invalidate } from "@/lib/safeInvalidate";
import { showToast } from "@/lib/toast";
import { useAxisIndices } from "@/hooks";

export function applyCentralMeridian(rawLon: number, zh: boolean, res = 360) {
  const lon = Math.round(normalizeLon180(rawLon) * 10) / 10;
  const ps = usePlotStore.getState();
  const gs = useGlobalStore.getState();
  ps.setCentralLon(lon);

  if (ps.plotType === "flat" && gs.borderCompatible) {
    const presetId = detectPresetId(ps.destCRS) ?? (ps.preferredFlatPreset !== "native" ? ps.preferredFlatPreset : "eqc");
    const preset = PROJECTION_PRESETS.find((p) => p.id === presetId) ?? PROJECTION_PRESETS.find((p) => p.id === "eqc");
    if (preset && preset.supportsCentralLon) {
      if (!ps.nativeCRS) usePlotStore.setState({ nativeCRS: DEFAULT_NATIVE_CRS });
      usePlotStore.setState({ destCRS: preset.buildProj(lon) });
      requestAnimationFrame(() => reproject(res));
    }
  } else if (ps.plotType === "sphere") {
    ps.setCameraPreset(lonToSphereDir(lon), [0, 1, 0]);
  } else {
    invalidate();
  }

  showToast(
    zh ? `中心经线已设为 ${formatLonLabel(lon)}` : `Central meridian set to ${formatLonLabel(lon)}`,
    "info"
  );
}

export const CentralMeridianControl: React.FC<{ compact?: boolean; repRes?: number }> = ({
  compact = false,
  repRes = 360,
}) => {
  const zh = useLanguageStore((s) => s.language === "zh");
  const centralLon = usePlotStore((s) => s.centralLon);
  const is360Deg = usePlotStore((s) => s.is360Deg);
  const borderCompatible = useGlobalStore((s) => s.borderCompatible);
  const dimArrays = useGlobalStore((s) => s.dimArrays);
  const { xIdx } = useAxisIndices();
  const [inputVal, setInputVal] = useState(String(centralLon));

  useEffect(() => {
    setInputVal(String(centralLon));
  }, [centralLon]);

  if (!borderCompatible) return null;
  const xArr = dimArrays[xIdx];
  const lonSpan = xArr?.length >= 2 ? Math.abs(Number(xArr[xArr.length - 1]) - Number(xArr[0])) : 0;
  if (!is360Deg && lonSpan < 350) return null;

  const commitInput = () => {
    const num = Number(inputVal.trim().replace(/[°度]/g, ""));
    if (!Number.isFinite(num)) {
      setInputVal(String(centralLon));
      return;
    }
    applyCentralMeridian(num, zh, repRes);
  };

  return (
    <div className={compact ? "space-y-1.5 rounded-lg border border-border/50 bg-muted/25 p-2" : "space-y-1.5 border-b border-border/50 pb-2.5"}>
      <div className="flex items-center justify-between gap-2 text-[11px]">
        <span className="inline-flex items-center gap-1 font-medium text-foreground/90">
          <Compass className="size-3.5 text-sky-400" />
          {zh ? "中心经线" : "Central Meridian"}
        </span>
        <span className="font-mono tabular-nums text-[10.5px] text-sky-400 font-semibold">
          {formatLonLabel(centralLon)}
        </span>
      </div>

      <div className="flex flex-wrap gap-1">
        {QUICK_CENTRAL_LONS.map((item) => {
          const active = Math.abs(centralLon - item.lon) < 0.05;
          return (
            <button
              key={item.lon}
              type="button"
              onClick={() => applyCentralMeridian(item.lon, zh, repRes)}
              className={`h-6 px-1.5 rounded-md border text-[10px] font-mono tabular-nums cursor-pointer transition-colors ${
                active
                  ? "bg-primary/20 border-primary/50 text-primary font-semibold"
                  : "bg-background/60 border-border/60 text-muted-foreground hover:text-foreground hover:bg-muted"
              }`}
            >
              {zh ? item.labelZh : item.labelEn}
            </button>
          );
        })}
      </div>

      <div className="flex items-center gap-1.5">
        <input
          type="number"
          min={-180}
          max={180}
          step={1}
          value={inputVal}
          onChange={(e) => setInputVal(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter") {
              e.preventDefault();
              commitInput();
            }
          }}
          placeholder="-160"
          aria-label={zh ? "自定义中心经线 (-180 到 180)" : "Custom central meridian (-180 to 180)"}
          className="flex-1 min-w-0 h-6 rounded-md border border-input bg-background/70 px-2 font-mono text-[10.5px] outline-none focus:ring-1 focus:ring-primary/50"
        />
        <button
          type="button"
          onClick={commitInput}
          className="h-6 px-2 rounded-md border border-border/70 bg-secondary hover:bg-accent text-[10.5px] font-medium cursor-pointer transition-colors whitespace-nowrap"
        >
          {zh ? "应用" : "Apply"}
        </button>
      </div>
    </div>
  );
};
