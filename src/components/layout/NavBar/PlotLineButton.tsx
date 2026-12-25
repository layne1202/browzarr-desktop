"use client";

import React, { useEffect, useMemo } from "react";
import { VscGraphLine } from "react-icons/vsc";
import { usePlotStore } from "@/stores/PlotStore";
import { useShallow } from "zustand/shallow";
import "../css/PlotLineButton.css";
import { Button } from "@/components/ui/button-enhanced";
import { useGlobalStore } from "@/stores/GlobalStore";
import { QuickTip } from "@/components/widgets/QuickTip";
import { useT } from "@/lib/i18n";
import { useAxisIndices } from "@/hooks";
import { getSeriesAxisCapability } from "@/lib/axisOrientation";
import { prepareCleanToolMode } from "@/lib/resetState";

const PlotLineButton = () => {
  const { t } = useT();
  const zh = t.plot === "绘图";
  const { selectTS, resetAnim, displaceFaces, plotType, setSelectTS, setResetAnim } = usePlotStore(
    useShallow((s) => s)
  );
  const { isFlat, dataShape, dimNames, dimUnits, zMeta, variable } = useGlobalStore(
    useShallow((s) => ({
      isFlat: s.isFlat,
      dataShape: s.dataShape,
      dimNames: s.dimNames,
      dimUnits: s.dimUnits,
      zMeta: s.zMeta,
      variable: s.variable,
    }))
  );
  const { zIdx } = useAxisIndices();
  const cap = useMemo(
    () =>
      getSeriesAxisCapability({
        dataShape,
        isFlat,
        zDimName: dimNames[zIdx],
        zDimUnit: dimUnits[zIdx],
        zAxisIdx: zIdx,
        zMeta,
        variable,
      }),
    [dataShape, isFlat, dimNames, dimUnits, zIdx, zMeta, variable]
  );

  const instanced = ["sphere", "flat"].includes(plotType) && displaceFaces;
  const disabled = instanced || isFlat || !cap.canPlotAny1DSeries;

  useEffect(() => {
    if (disabled && selectTS) {
      setSelectTS(false);
    }
  }, [disabled, selectTS, setSelectTS]);

  const tooltipMsg = () => {
    if (isFlat) return t.transectFlatWarn;
    if (instanced) return t.transectInstancedWarn;
    if (!cap.canPlotAny1DSeries) {
      return zh
        ? "当前数据仅含单一时间步或层级，无法绘制时间序列"
        : "Dataset has only 1 timestep/level; no time series available.";
    }
    if (cap.seriesKind === "profile") {
      return cap.isSingleTimestep
        ? zh
          ? "提取垂直深度廓线（当前仅含 1 个时间步，无时间序列）"
          : "Extract vertical depth profile (single timestep, no time series)"
        : zh
          ? "提取垂直深度廓线（点击三维数据沿深度轴采样）"
          : "Extract vertical depth profile along depth axis";
    }
    return zh
      ? `提取时间序列（共 ${cap.zLength} 个时间步）`
      : `Extract time series (${cap.zLength} timesteps)`;
  };

  return (
    <QuickTip message={tooltipMsg()}>
      <div>
        <Button
          variant="ghost"
          size="icon"
          className="size-10 cursor-pointer"
          disabled={disabled}
          onClick={() => {
            if (disabled) return;
            const next = !selectTS;
            if (next) {
              prepareCleanToolMode("series");
            }
            setResetAnim(!resetAnim);
            setSelectTS(next);
          }}
        >
          <VscGraphLine
            className="size-6"
            style={{
              color: selectTS ? "gold" : "var(--text-plot)",
              filter: selectTS ? "drop-shadow(0px 0px 10px gold)" : "",
            }}
          />
        </Button>
      </div>
    </QuickTip>
  );
};

export default PlotLineButton;
