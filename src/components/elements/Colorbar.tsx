"use client";
import { FaPlus, FaMinus } from "react-icons/fa";
import React, { useEffect, useMemo, useRef, useState } from "react";
import { useAnalysisStore } from "@/stores/AnalysisStore";
import { useGlobalStore } from "@/stores/GlobalStore";
import { usePlotStore } from "@/stores/PlotStore";
import { useShallow } from "zustand/shallow";
import "../layout/css/Colorbar.css";
import Metadata from "../layout/MetaData";
import { LuSettings } from "react-icons/lu";
import { Popover, PopoverTrigger, PopoverContent } from "@/components/ui/popover";
import ColorAdjuster from "./ColorAdjuster";
import { Button } from "@/components/ui";
import { PiSwap } from "react-icons/pi";
import { UnivariateColorbar } from "./UnivariateColorbar";
import { operationMap } from "./colorbarUtils";
import { BivariateColorbar } from "./BivariateColorbar";
import { useIsMobile } from "@/hooks";
import { useColormapStore } from "@/stores/ColormapStore";
import {
  formatConvertedUnit,
  IDENTITY_CONVERSION,
  UNIT_PRESETS,
  suggestConversionsForUnit,
  createCustomConversion,
  withSeawaterDensity,
} from "@/lib/unitConversion";
import { isCvdSafeColormap } from "@/lib/colormapAdvisor";
import { useLanguageStore } from "@/lib/i18n";
import { BASIN_BY_ID } from "@/lib/oceanBasins";
import { showToast } from "@/lib/toast";
import { createDataTexture } from "@/gpu/textures";
import { safeInvalidate } from "@/lib/safeInvalidate";

const Colorbar = ({ metadata }: { metadata: Record<string, any> }) => {
  const zh = useLanguageStore((s) => s.language === "zh");
  const { variable, variable2, bivariate, units: unitList } = useGlobalStore(
    useShallow((s) => ({
      variable: s.variable,
      variable2: s.variable2,
      bivariate: s.bivariate,
      units: s.units,
    }))
  );
  const colorScale = usePlotStore((s) => s.colorScale);
  const selectedBasinId = usePlotStore((s) => s.selectedBasinId);
  const temporalMode = usePlotStore((s) => s.temporalMode);
  const unitConversion = usePlotStore((s) => s.unitConversion);
  const setUnitConversion = usePlotStore((s) => s.setUnitConversion);
  const colormapName = useColormapStore((s) => s.colormapName);
  const { variable2: analysisVar2, analysisMode, analysisInfo, execute } = useAnalysisStore(
    useShallow((s) => s)
  );
  const { operation, kernelOp } = analysisInfo ?? {
    operation: undefined,
    kernelOp: undefined,
  };
  const [bivariateSelection, setBivariateSelection] = useState(0);
  const thisVariable = [variable, variable2][bivariateSelection];
  const rawUnits = unitList[bivariateSelection];
  const displayUnit = formatConvertedUnit(rawUnits, unitConversion);
  const cvdSafe = useMemo(
    () => isCvdSafeColormap(colormapName === "Default" ? "Spectral" : colormapName),
    [colormapName]
  );

  const [unitOpen, setUnitOpen] = useState(false);
  const [customScale, setCustomScale] = useState("1");
  const [customOffset, setCustomOffset] = useState("0");
  const [customUnit, setCustomUnit] = useState("");
  const [density, setDensity] = useState("1025");
  const suggestedUnits = useMemo(
    () => suggestConversionsForUnit(rawUnits, thisVariable ?? undefined),
    [rawUnits, thisVariable]
  );

  // --- Tick State --- //
  const [tickCount, setTickCount] = useState<number>(5);
  // --- Title States --- //
  const colorString = colorScale ? `(${colorScale?.slice(0, -1)})` : "";
  const basinBadge =
    selectedBasinId !== 0
      ? (zh ? BASIN_BY_ID[selectedBasinId]?.shortZh : BASIN_BY_ID[selectedBasinId]?.nameEn)
      : undefined;
  const analysisSuffix = useMemo(() => {
    if (analysisMode) {
      const twoVar = Boolean(analysisVar2);
      const thisOperation = operation === "Convolution" ? kernelOp : operation;
      const theseUnits =
        operationMap[thisOperation as keyof typeof operationMap] ??
        (thisOperation || "");
      return twoVar
        ? `+ ${analysisVar2}${theseUnits ? ` · ${theseUnits}` : ""}`
        : `${theseUnits ? `${theseUnits}` : ""}`;
    }
    return "";
  }, [analysisMode, execute, kernelOp, operation, analysisVar2]);
  const showUnitButton = !bivariate && !(analysisMode && Boolean(analysisVar2));

  const isMobile = useIsMobile();
  const thisWidth = isMobile ? 200 : 512;

  const prevVarKeyRef = useRef<string | null>(null);
  useEffect(() => {
    const nextKey = `${variable ?? ""}::${variable2 ?? ""}::${bivariate ? 1 : 0}`;
    if (prevVarKeyRef.current === null) {
      prevVarKeyRef.current = nextKey;
      return;
    }
    if (prevVarKeyRef.current === nextKey) return;
    prevVarKeyRef.current = nextKey;
    // Reset color & variable-scoped overlay states when switching variable or bivariate mode
    usePlotStore.setState({
      cScale: 1,
      cOffset: 0,
      colorScale: undefined,
      unitConversion: IDENTITY_CONVERSION,
      selectedBasinId: 0,
      temporalMode: "raw",
      temporalSigMask: null,
      origFieldMeta: null,
      diffMeta: null,
      probePinned: false,
      probeInfo: null,
    });
  }, [variable, variable2, bivariate]);

  return (
    <>
      <div className="colorbar">
        <div className="colorbar-title">
          {bivariate && (
            <Button
              className="p-0 py-0 my-0"
              onClick={() => setBivariateSelection((x) => (x + 1) % 2)}
              variant="ghost"
              size="sm"
            >
              <PiSwap className="m-0 p-0" />
            </Button>
          )}
          <span className="font-semibold flex items-center">
            <Metadata data={metadata} variable={thisVariable} isMobile={true} />
          </span>

          {showUnitButton ? (
            <Popover open={unitOpen} onOpenChange={setUnitOpen}>
              <PopoverTrigger asChild>
                <button
                  type="button"
                  title={zh ? "点击切换显示单位" : "Click to convert display units"}
                  className="inline-flex items-center px-1.5 py-0 rounded-md border border-dashed border-muted-foreground/40 hover:border-primary/70 hover:bg-primary/10 text-[12px] font-medium cursor-pointer transition-colors"
                >
                  {displayUnit ? `[${displayUnit}]` : zh ? "[单位]" : "[unit]"}
                </button>
              </PopoverTrigger>
              <PopoverContent
                align="center"
                sideOffset={44}
                className="w-[264px] p-3 rounded-xl border border-border bg-popover text-popover-foreground shadow-2xl space-y-2.5 text-[11px] z-[80]"
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="font-semibold text-xs">
                    {zh ? "单位换算" : "Unit Conversion"}
                  </span>
                  {unitConversion.id !== "none" && (
                    <button
                      type="button"
                      onClick={() => {
                        setUnitConversion(IDENTITY_CONVERSION);
                        setUnitOpen(false);
                      }}
                      className="text-[10.5px] text-primary hover:underline cursor-pointer"
                    >
                      {zh ? "恢复原始" : "Reset"}
                    </button>
                  )}
                </div>

                <div className="text-[10.5px] text-muted-foreground">
                  {zh ? `原始单位：${rawUnits || "无"}` : `Source: ${rawUnits || "none"}`}
                </div>

                <select
                  value={unitConversion.id}
                  onChange={(e) => {
                    const id = e.target.value;
                    if (id === "none") {
                      setUnitConversion(IDENTITY_CONVERSION);
                      setUnitOpen(false);
                      return;
                    }
                    if (id === "custom") {
                      setUnitConversion(
                        createCustomConversion(
                          Number(customScale) || 1,
                          Number(customOffset) || 0,
                          customUnit
                        )
                      );
                      return;
                    }
                    const p = suggestedUnits.find((x) => x.id === id) ?? UNIT_PRESETS.find((x) => x.id === id);
                    if (p) {
                      setUnitConversion(
                        p.densityRef
                          ? withSeawaterDensity(p, Number(density) || 1025)
                          : p
                      );
                      if (!p.densityRef) setUnitOpen(false);
                    }
                  }}
                  className="w-full h-7 rounded-md border border-input bg-background px-1.5 text-[11px]"
                >
                  <option value="none">
                    {zh
                      ? `原始单位${rawUnits ? ` (${rawUnits})` : ""}`
                      : `Original${rawUnits ? ` (${rawUnits})` : ""}`}
                  </option>
                  {suggestedUnits.map((p) => (
                    <option key={p.id} value={p.id}>
                      {zh ? p.labelZh : p.label}
                    </option>
                  ))}
                  <option value="custom">
                    {zh ? "自定义 (a·x + b)" : "Custom (a·x + b)"}
                  </option>
                </select>

                {unitConversion.densityRef !== undefined && (
                  <label className="flex items-center justify-between gap-2 text-[10.5px] text-muted-foreground">
                    <span>{zh ? "海水密度 ρ (kg/m³)" : "Density ρ (kg/m³)"}</span>
                    <input
                      type="number"
                      value={density}
                      onChange={(e) => {
                        setDensity(e.target.value);
                        const d = Number(e.target.value);
                        if (d > 900 && d < 1200) {
                          setUnitConversion(withSeawaterDensity(unitConversion, d));
                        }
                      }}
                      className="w-20 h-6 rounded border border-input bg-background px-1.5 font-mono text-right text-foreground"
                    />
                  </label>
                )}

                {unitConversion.id === "custom" && (
                  <div className="grid grid-cols-3 gap-1.5">
                    <input
                      type="number"
                      step="any"
                      placeholder="a"
                      value={customScale}
                      onChange={(e) => {
                        setCustomScale(e.target.value);
                        setUnitConversion(
                          createCustomConversion(
                            Number(e.target.value) || 1,
                            Number(customOffset) || 0,
                            customUnit
                          )
                        );
                      }}
                      className="h-6 rounded border border-input bg-background px-1.5 font-mono text-[10.5px] text-foreground"
                    />
                    <input
                      type="number"
                      step="any"
                      placeholder="b"
                      value={customOffset}
                      onChange={(e) => {
                        setCustomOffset(e.target.value);
                        setUnitConversion(
                          createCustomConversion(
                            Number(customScale) || 1,
                            Number(e.target.value) || 0,
                            customUnit
                          )
                        );
                      }}
                      className="h-6 rounded border border-input bg-background px-1.5 font-mono text-[10.5px] text-foreground"
                    />
                    <input
                      type="text"
                      placeholder={zh ? "目标单位" : "unit"}
                      value={customUnit}
                      onChange={(e) => {
                        setCustomUnit(e.target.value);
                        setUnitConversion(
                          createCustomConversion(
                            Number(customScale) || 1,
                            Number(customOffset) || 0,
                            e.target.value
                          )
                        );
                      }}
                      className="h-6 rounded border border-input bg-background px-1.5 text-[10.5px] text-foreground"
                    />
                  </div>
                )}
              </PopoverContent>
            </Popover>
          ) : (
            displayUnit && <span>[{displayUnit}]</span>
          )}

          {basinBadge && (
            <span className="text-[11px] font-medium text-sky-400/90 ml-0.5">
              · {basinBadge}
            </span>
          )}
          {analysisSuffix && (
            <span className="text-[11px] font-normal text-muted-foreground ml-0.5">
              · {analysisSuffix}
            </span>
          )}
          {colorString && <span className="text-[11px] text-muted-foreground">{colorString}</span>}
          {!bivariate && cvdSafe && (
            <span
              title={
                zh
                  ? "感知均匀 / 色盲友好色标（CVD-safe）"
                  : "Colorblind-friendly (CVD-safe) colormap"
              }
              className="ml-1 inline-flex items-center px-1.5 py-0 rounded-full text-[9.5px] font-medium bg-emerald-500/15 text-emerald-400 border border-emerald-500/30"
            >
              CVD ✓
            </span>
          )}
        </div>

        {bivariate ? (
          <BivariateColorbar
            width={thisWidth}
            height={24}
            bivariateSelection={bivariateSelection}
            tickCount={tickCount}
          />
        ) : (
          <UnivariateColorbar
            width={thisWidth}
            height={24}
            tickCount={tickCount}
          />
        )}
        <div
          className="opacity-55 hover:opacity-100 transition-opacity"
          style={{
            position: "absolute",
            right: "0%",
            bottom: "112%",
            display: "flex",
            width: "36px",
            justifyContent: "space-between",
          }}
        >
          <FaMinus
            size={10}
            className="cursor-pointer"
            title={zh ? "减少刻度" : "Fewer ticks"}
            onClick={() => setTickCount(Math.max(tickCount - 1, 2))}
          />
          <FaPlus
            size={10}
            className="cursor-pointer"
            title={zh ? "增加刻度" : "More ticks"}
            onClick={() => setTickCount(Math.min(tickCount + 1, 10))}
          />
        </div>
        {!bivariate && (
          <Popover>
            <PopoverTrigger asChild>
              <LuSettings
                className="opacity-60 hover:opacity-100 transition-opacity"
                title={zh ? "色标变换与精度" : "Color scale & precision"}
                style={{
                  position: "absolute",
                  right: "102%",
                  bottom: "50%",
                  cursor: "pointer",
                  transform: "translatey(50%)",
                }}
                size={16}
              />
            </PopoverTrigger>
            <PopoverContent>
              <ColorAdjuster />
            </PopoverContent>
          </Popover>
        )}
      <div className="flex flex-wrap items-center justify-center gap-1 w-full">
        {temporalMode !== "raw" && (
          <button
            type="button"
            onClick={() => {
              const p = usePlotStore.getState();
              p.setTemporalMode("raw");
              p.setTemporalSigMask(null);
              if (p.origFieldMeta) {
                useGlobalStore.setState({
                  valueScales: [{ minVal: p.origFieldMeta.minVal, maxVal: p.origFieldMeta.maxVal }],
                  scalingFactors: [p.origFieldMeta.scaling],
                });
                const cm = useColormapStore.getState();
                cm.setFlipColormap(p.origFieldMeta.flipColormap);
                cm.setColormapName(p.origFieldMeta.colormapName);
                p.setOrigFieldMeta(null);
              }
              useAnalysisStore.setState({ analysisMode: false, analysisArray: new Uint8Array(1) });
              p.setCScale(1);
              p.setCOffset(0);
              createDataTexture();
              safeInvalidate();
              showToast(zh ? "已还原为原始场" : "Restored raw field", "info");
            }}
            className="inline-flex items-center gap-1 rounded-full border border-sky-400/35 bg-sky-500/12 px-2 py-0 text-[10px] font-medium text-sky-300 hover:bg-sky-500/20 cursor-pointer"
          >
            {zh ? ({ anomaly: "月距平", detrended: "去趋势", climatology: "月气候态", trend: "趋势", annual: "多年平均", djf: "DJF", mam: "MAM", jja: "JJA", son: "SON" } as Record<string, string>)[temporalMode] ?? temporalMode : temporalMode} ×
          </button>
        )}
        {selectedBasinId !== 0 && basinBadge && (
          <button
            type="button"
            onClick={() => {
              usePlotStore.getState().setSelectedBasinId(0);
              safeInvalidate();
              showToast(zh ? "已切换回全球范围" : "Restored global view", "info");
            }}
            className="inline-flex items-center gap-1 rounded-full border border-amber-400/35 bg-amber-500/12 px-2 py-0 text-[10px] font-medium text-amber-300 hover:bg-amber-500/20 cursor-pointer"
          >
            {basinBadge} ×
          </button>
        )}
        {unitConversion.id !== "none" && (
          <button
            type="button"
            onClick={() => {
              setUnitConversion(IDENTITY_CONVERSION);
              showToast(zh ? "已恢复原始单位" : "Restored source units", "info");
            }}
            className="inline-flex items-center gap-1 rounded-full border border-emerald-400/35 bg-emerald-500/12 px-2 py-0 text-[10px] font-medium text-emerald-300 hover:bg-emerald-500/20 cursor-pointer"
          >
            {displayUnit} ×
          </button>
        )}
      </div>
      </div>
    </>
  );
};

export default React.memo(Colorbar);
