"use client";
import React, { useEffect, useState } from "react";
import { IoImage } from "react-icons/io5";
import { Popover, PopoverTrigger, PopoverContent } from "@/components/ui/popover";
import { Input, Hider, Button, Switcher, QuickTip } from "@/components/ui";
import { useImageExportStore } from "@/stores/ImageExportStore";
import { useGlobalStore } from "@/stores/GlobalStore";
import { usePlotStore } from "@/stores/PlotStore";
import { useZarrStore } from "@/stores/ZarrStore";
import { useShallow } from "zustand/shallow";
import { ChevronRight } from "lucide-react";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { BsBoxArrowRight } from "react-icons/bs";
import { FaLongArrowAltRight } from "react-icons/fa";
import {
  FieldLabel,
  Section,
  CollapsibleSection,
  Group,
  Field,
  SwitchField,
} from "@/components/widgets/SettingFields";
import { useT } from "@/lib/i18n";
import { beautifyScientificText } from "@/lib/figureExport";
import { detectVolumeAxisLayout } from "@/lib/axisOrientation";

const capitalize = (str: string) => str.charAt(0).toUpperCase() + str.slice(1);

const StackedInput = ({
  id,
  label,
  ...props
}: { id: string; label: string } & React.ComponentProps<typeof Input>) => (
  <div className="flex flex-col gap-1">
    <FieldLabel htmlFor={id}>{label}</FieldLabel>
    <Input id={id} className="h-8" {...props} />
  </div>
);

const ExportImageSettings = () => {
  const { t } = useT();
  const zh = t.plot === "绘图";
  const {
    backdrop,
    includeColorbar,
    includeTitle,
    exportScale,
    includeWatermark,
    includeSubtitle,
    subtitle,
    includeGraticule,
    cbarLoc,
    cbarNum,
    useCustomRes,
    customRes,
    includeAxis,
    mainTitle,
    cbarLabels,
    cbarUnits,
    animate,
    timeRate,
    frames,
    frameRate,
    orbit,
    useTime,
    loopTime,
    orbitDeg,
    orbitDir,
    preview,
    pingpong,
    ExportImg,
    EnableExport,
    setBackdrop,
    setIncludeColorbar,
    setIncludeTitle,
    setExportScale,
    triggerExportSvg,
    triggerExportPdf,
    triggerExportMultiPanel,
    setIncludeWatermark,
    setIncludeSubtitle,
    setSubtitle,
    setIncludeGraticule,
    setCbarLoc,
    setCbarNum,
    setUseCustomRes,
    setCustomRes,
    setIncludeAxis,
    setMainTitle,
    setCbarLabels,
    setAnimate,
    setFrames,
    setFrameRate,
    setTimeRate,
    setOrbit,
    setUseTime,
    setLoopTime,
    setKeyFrameEditor,
    setCbarUnits,
    setPingpong,
    setPreview,
    setPreviewExtent,
    setOrbitDeg,
  } = useImageExportStore(useShallow((s) => s));

  const { plotType, zSlice, exportBbox, exportGridStep, setExportBbox, setExportGridStep } = usePlotStore(
    useShallow((s) => ({
      plotType: s.plotType,
      zSlice: s.zSlice,
      exportBbox: s.exportBbox,
      exportGridStep: s.exportGridStep,
      setExportBbox: s.setExportBbox,
      setExportGridStep: s.setExportGridStep,
    }))
  );
  const { variable, variable2, dimArrays, dimNames, dimUnits, bivariate, units } = useGlobalStore(
    useShallow((s) => ({
      variable: s.variable,
      variable2: s.variable2,
      dimArrays: s.dimArrays,
      dimNames: s.dimNames,
      dimUnits: s.dimUnits,
      bivariate: s.bivariate,
      units: s.units,
    }))
  );
  const [showAnimation, setShowAnimation] = useState(false);
  const axisMapping = useZarrStore((s) => s.axisMapping);
  const zAxisIdx = axisMapping?.z >= 0 ? axisMapping.z : Math.max(0, (dimArrays?.length || 3) - 3);
  const isDepthAnim = detectVolumeAxisLayout(dimNames[zAxisIdx], dimUnits[zAxisIdx]) === "depth";

  const cbarLocList = bivariate
    ? ["bottomLeft", "bottomRight", "topLeft", "topRight"]
    : ["bottom", "right", "top", "left"];

  const locLabels: Record<string, string> = {
    left: t.loc_left,
    right: t.loc_right,
    top: t.loc_top,
    bottom: t.loc_bottom,
    bottomLeft: t.loc_bottomLeft,
    bottomRight: t.loc_bottomRight,
    topLeft: t.loc_topLeft,
    topRight: t.loc_topRight,
  };

  useEffect(() => {
    const shapeLength = dimArrays?.length || 3;
    const zIdx = axisMapping?.z >= 0 ? axisMapping.z : Math.max(0, shapeLength - 3);
    const zArray = dimArrays[zIdx];
    const zLength = zArray?.length || 1;
    const sliceDist = zSlice[1] ? zSlice[1] - zSlice[0] : zLength - zSlice[0];
    setFrames(sliceDist);
  }, [zSlice, dimArrays, axisMapping]);

  const updateCbarLabels =
    (idx: number) =>
    (e: React.ChangeEvent<HTMLInputElement>): void => {
      const next = [...cbarLabels];
      next[idx] = e.target.value;
      setCbarLabels(next);
    };
  const updateCbarUnits =
    (idx: number) =>
    (e: React.ChangeEvent<HTMLInputElement>): void => {
      const next = [...cbarUnits];
      next[idx] = e.target.value;
      setCbarUnits(next);
    };

  const prettyVar = beautifyScientificText(variable);
  const prettyUnit = beautifyScientificText(units[0]);

  return (
    <Popover>
      <PopoverTrigger asChild>
        <QuickTip message={t.exportImgTooltip}>
          <div>
            <Button
              variant="ghost"
              size="icon"
              className="cursor-pointer"
              onClick={() => EnableExport()}
            >
              <IoImage className="size-8" />
            </Button>
          </div>
        </QuickTip>
      </PopoverTrigger>
      <PopoverContent
        side="right"
        className="w-[268px] max-h-[90vh] p-0 flex flex-col overflow-hidden select-none"
      >
        <div className="flex-1 overflow-y-auto [&::-webkit-scrollbar]:hidden p-4 flex flex-col gap-3">
          <CollapsibleSection title={zh ? "出图外观" : "Style"} defaultOpen>
            <div className="flex items-center justify-between gap-2">
              <FieldLabel>{zh ? "背景" : "Backdrop"}</FieldLabel>
              <div className="flex items-center gap-0.5 rounded-lg bg-muted/65 p-0.5">
                {(
                  [
                    ["paper", zh ? "浅白" : "Paper"],
                    ["dark", zh ? "深空" : "Dark"],
                    ["transparent", zh ? "透明" : "Clear"],
                  ] as const
                ).map(([k, lbl]) => (
                  <button
                    key={k}
                    type="button"
                    onClick={() => setBackdrop(k)}
                    className={`h-6 px-2 rounded-md text-[11px] font-medium cursor-pointer transition-all ${
                      backdrop === k
                        ? "bg-background text-foreground shadow-sm"
                        : "text-muted-foreground hover:text-foreground"
                    }`}
                  >
                    {lbl}
                  </button>
                ))}
              </div>
            </div>

            <SwitchField
              id="use-custom-res"
              label={t.customRes}
              checked={useCustomRes}
              onChange={setUseCustomRes}
            />
            <Hider show={useCustomRes}>
              <Group>
                <div className="grid grid-cols-2 gap-2">
                  <StackedInput
                    id="res-width"
                    label={t.width}
                    type="number"
                    value={customRes[0]}
                    onChange={(e) =>
                      setCustomRes([parseInt(e.target.value) || 1600, customRes[1]])
                    }
                  />
                  <StackedInput
                    id="res-height"
                    label={t.height}
                    type="number"
                    value={customRes[1]}
                    onChange={(e) =>
                      setCustomRes([customRes[0], parseInt(e.target.value) || 1000])
                    }
                  />
                </div>
                <Button
                  variant="outline"
                  size="sm"
                  disableRipple
                  onPointerEnter={() => setPreviewExtent(true)}
                  onPointerLeave={() => setPreviewExtent(false)}
                >
                  {t.hoverPreviewExtent}
                </Button>
              </Group>
            </Hider>
            <Hider show={!useCustomRes}>
              <div className="flex items-center justify-between gap-2">
                <FieldLabel>{zh ? "清晰度" : "Scale"}</FieldLabel>
                <div className="flex items-center gap-1">
                  {([1, 2, 3] as const).map((s) => (
                    <Button
                      key={s}
                      size="sm"
                      variant={exportScale === s ? "default" : "outline"}
                      className="h-6 px-2.5 text-[11px] cursor-pointer tabular-nums"
                      onClick={() => setExportScale(s)}
                    >
                      {s}×
                    </Button>
                  ))}
                </div>
              </div>
            </Hider>
          </CollapsibleSection>

          <CollapsibleSection title={zh ? "地图与色标" : "Axes & Colorbar"} defaultOpen>
            {plotType === "flat" && (
              <>
                <SwitchField
                  id="include-axis"
                  label={zh ? "经纬刻度与边框" : "Ticks & frame"}
                  checked={includeAxis}
                  onChange={setIncludeAxis}
                />
                <SwitchField
                  id="include-graticule"
                  label={zh ? "精细经纬网格" : "Graticule lines"}
                  checked={includeGraticule}
                  onChange={setIncludeGraticule}
                />
              </>
            )}
            <SwitchField
              id="include-cbar"
              label={t.colorbar}
              checked={includeColorbar}
              onChange={setIncludeColorbar}
            />
            <Hider show={includeColorbar}>
              <Group>
                <Field label={t.location}>
                  <Select value={cbarLoc} onValueChange={setCbarLoc}>
                    <SelectTrigger className="h-7 w-full">
                      <SelectValue placeholder={locLabels[cbarLoc] ?? cbarLoc} />
                    </SelectTrigger>
                    <SelectContent>
                      {cbarLocList.map((val) => (
                        <SelectItem key={val} value={val}>
                          {locLabels[val] ?? capitalize(val)}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </Field>
                <Field label={t.ticks} htmlFor="cbar-num">
                  <Input
                    className="h-7"
                    id="cbar-num"
                    type="number"
                    min={2}
                    max={12}
                    step={1}
                    value={cbarNum}
                    onChange={(e) => setCbarNum(Math.max(2, Math.min(12, parseInt(e.target.value) || 6)))}
                  />
                </Field>
              </Group>
            </Hider>
          </CollapsibleSection>

          <CollapsibleSection title={t.titles}>
            <SwitchField
              id="include-title"
              label={zh ? "显示主标题" : "Show title"}
              checked={includeTitle}
              onChange={setIncludeTitle}
            />
            <Hider show={includeTitle}>
              <StackedInput
                id="main-title"
                label={zh ? "主标题（留空自动）" : "Title (blank = auto)"}
                placeholder={prettyVar || "Variable"}
                value={mainTitle ?? ""}
                onChange={(e) => setMainTitle(e.target.value || undefined)}
              />
            </Hider>
            <SwitchField
              id="include-subtitle"
              label={zh ? "显示副标题" : "Show subtitle"}
              checked={includeSubtitle}
              onChange={setIncludeSubtitle}
            />
            <Hider show={includeSubtitle}>
              <StackedInput
                id="export-subtitle"
                label={zh ? "副标题（留空自动）" : "Subtitle (blank = auto)"}
                placeholder={zh ? "自动识别日期 / 深度 / 区域" : "Auto date / depth / region"}
                value={subtitle ?? ""}
                onChange={(e) => setSubtitle(e.target.value || undefined)}
              />
            </Hider>
            <Hider show={includeColorbar}>
              <Group>
                <div className="flex flex-col gap-1">
                  <FieldLabel htmlFor="cbar-title">
                    {bivariate ? t.colorbarLabels : t.colorbarLabel}
                  </FieldLabel>
                  <Input
                    id="cbar-title"
                    className="h-8"
                    placeholder={prettyVar || variable}
                    value={cbarLabels[0] ?? ""}
                    onChange={updateCbarLabels(0)}
                  />
                  {bivariate && (
                    <Input
                      id="cbar-title2"
                      className="h-8"
                      placeholder={variable2}
                      value={cbarLabels[1] ?? ""}
                      onChange={updateCbarLabels(1)}
                    />
                  )}
                </div>
                <div className="flex flex-col gap-1">
                  <FieldLabel htmlFor="cbar-units">{t.colorbarUnits}</FieldLabel>
                  <Input
                    id="cbar-units"
                    className="h-8"
                    placeholder={prettyUnit || units[0] || "—"}
                    value={cbarUnits[0] ?? ""}
                    onChange={updateCbarUnits(0)}
                  />
                  {bivariate && (
                    <Input
                      id="cbar-units2"
                      className="h-8"
                      placeholder={units[1] ?? "—"}
                      value={cbarUnits[1] ?? ""}
                      onChange={updateCbarUnits(1)}
                    />
                  )}
                </div>
              </Group>
            </Hider>
            <SwitchField
              id="include-watermark"
              label={zh ? "角标水印" : "Watermark"}
              checked={includeWatermark}
              onChange={setIncludeWatermark}
            />
          </CollapsibleSection>

          <Popover open={showAnimation} onOpenChange={setShowAnimation}>
            <PopoverTrigger asChild>
              <div className="flex items-center">
                <Button
                  variant="secondary"
                  size="sm"
                  className="flex-grow justify-between cursor-pointer"
                  onClick={() => setAnimate(true)}
                >
                  {t.animationSettings}
                </Button>
                <ChevronRight
                  className={`size-4 transition-transform duration-200 ${showAnimation ? "rotate-180" : ""}`}
                />
              </div>
            </PopoverTrigger>
            <PopoverContent side="right" className="w-[260px] p-1">
              <Section title={t.animation}>
                <Field label={t.frames} htmlFor="frames">
                  <Input
                    className="h-7"
                    id="frames"
                    type="number"
                    step={1}
                    value={frames}
                    onChange={(e) => setFrames(parseInt(e.target.value) || 1)}
                  />
                </Field>
                <Field label={t.fps} htmlFor="fps">
                  <Input
                    className="h-7"
                    id="fps"
                    type="number"
                    step={1}
                    value={frameRate}
                    onChange={(e) => setFrameRate(parseInt(e.target.value) || 12)}
                  />
                </Field>
                <SwitchField id="use-orbit" label={t.orbit} checked={orbit} onChange={setOrbit} />
                <Hider show={orbit}>
                  <Group>
                    <Field label={t.degrees} htmlFor="orbit-deg">
                      <Input
                        className="h-7"
                        id="orbit-deg"
                        type="number"
                        step={1}
                        value={orbitDeg}
                        onChange={(e) => setOrbitDeg(parseInt(e.target.value) || 360)}
                      />
                    </Field>
                    <Field label={t.direction} htmlFor="orbit-dir">
                      <Button
                        id="orbit-dir"
                        variant="outline"
                        size="sm"
                        className="h-7 w-full cursor-pointer"
                        onClick={() => useImageExportStore.getState().flipOrbitDir()}
                      >
                        <FaLongArrowAltRight
                          style={{ transform: orbitDir ? "rotate(180deg)" : "", transition: ".25s" }}
                        />
                      </Button>
                    </Field>
                    <SwitchField id="pingpong" label={t.pingPong} checked={pingpong} onChange={setPingpong} />
                  </Group>
                </Hider>
                <SwitchField
                  id="use-time"
                  label={isDepthAnim ? (zh ? "深度层动画" : "Animate depth") : t.animateTime}
                  checked={useTime}
                  onChange={setUseTime}
                />
                <Hider show={useTime}>
                  <Group>
                    <Field label={t.timeFps} htmlFor="time-rate">
                      <Input
                        className="h-7"
                        id="time-rate"
                        type="number"
                        step={1}
                        value={timeRate}
                        onChange={(e) => setTimeRate(parseInt(e.target.value) || 12)}
                      />
                    </Field>
                    <SwitchField id="loop-time" label={t.loopTime} checked={loopTime} onChange={setLoopTime} />
                  </Group>
                </Hider>
                <Button size="sm" className="cursor-pointer" onClick={() => setKeyFrameEditor(true)}>
                  {t.keyframeEditor} <BsBoxArrowRight />
                </Button>
                <div className="flex flex-col gap-2">
                  <FieldLabel help={t.exportQualityHelp}>{t.quality}</FieldLabel>
                  <Switcher
                    className="!mb-0"
                    leftText={t.preview}
                    rightText={t.final}
                    state={preview}
                    onClick={() => setPreview(!preview)}
                  />
                </div>
              </Section>
            </PopoverContent>
          </Popover>
        </div>

        <div className="shrink-0 px-4 py-3 bg-popover border-t border-border/70 flex flex-col gap-2">
          {/* Region BBox Crop & Custom Gridline Step (shared with Python script export) */}
          <div className="rounded-lg border border-border/60 bg-muted/25 p-2 space-y-1.5 text-[10.5px]">
            <div className="flex items-center justify-between gap-2">
              <span className="font-medium text-muted-foreground">{zh ? "区域裁剪与经纬网格间距" : "Region Crop & Grid Step"}</span>
              <select
                value={exportGridStep}
                onChange={(e) => setExportGridStep(Number(e.target.value) || 30)}
                className="h-6 rounded border border-input bg-background px-1 font-mono text-[10.5px]"
                title={zh ? "自定义经纬网格间隔（°）" : "Custom graticule spacing (°)"}
              >
                {[5, 10, 15, 20, 30, 45, 60].map((d) => <option key={d} value={d}>{d}°</option>)}
              </select>
            </div>
            <div className="grid grid-cols-4 gap-1 font-mono">
              {([0, 1, 2, 3] as const).map((idx) => {
                const ph = ["W lon", "E lon", "S lat", "N lat"][idx];
                const val = exportBbox ? exportBbox[idx] : "";
                return (
                  <input
                    key={idx}
                    type="number"
                    placeholder={ph}
                    value={val}
                    onChange={(e) => {
                      const num = e.target.value === "" ? NaN : Number(e.target.value);
                      const base: [number, number, number, number] = exportBbox ? [...exportBbox] : [-180, 180, -90, 90];
                      if (Number.isFinite(num)) {
                        base[idx] = num;
                        setExportBbox(base);
                      } else if (e.target.value === "") {
                        setExportBbox(null);
                      }
                    }}
                    className="h-6 rounded border border-input bg-background px-1 text-[10px]"
                  />
                );
              })}
            </div>
          </div>
          <div className="flex flex-col gap-1.5">
            <FieldLabel help={t.exportAsHelp}>{t.exportAs}</FieldLabel>
            <Switcher
              className="!mb-0"
              leftText={t.image}
              rightText={t.animation}
              state={!animate}
              onClick={() => setAnimate(!animate)}
            />
          </div>
          <div className="flex gap-1.5">
            <Button
              variant="default"
              className="cursor-pointer flex-1 h-8 text-xs font-semibold"
              onClick={() => {
                EnableExport();
                ExportImg();
              }}
            >
              {animate ? (zh ? "导出 MP4" : "Export MP4") : zh ? "导出 PNG" : "Export PNG"}
            </Button>
            {!animate && (
              <>
                <Button
                  variant="outline"
                  className="cursor-pointer h-8 px-2.5 text-xs font-mono font-semibold"
                  title={zh ? "导出矢量 SVG（文字、网格与色标无损可编辑）" : "Export vector SVG (editable text, graticule & colorbar)"}
                  onClick={() => {
                    EnableExport();
                    triggerExportSvg();
                  }}
                >
                  SVG
                </Button>
                <Button
                  variant="outline"
                  className="cursor-pointer h-8 px-2.5 text-xs font-mono font-semibold"
                  title={zh ? "导出高清出版级 PDF（自动白底）" : "Export publication-grade PDF (white page)"}
                  onClick={() => {
                    EnableExport();
                    triggerExportPdf();
                  }}
                >
                  PDF
                </Button>
              </>
            )}
          </div>
          {!animate && (
            <div className="flex gap-1.5 pt-1">
              <Button
                variant="outline"
                className="cursor-pointer flex-1 h-7 text-[11px] font-medium"
                title={zh ? "自动采样 3 个时间/深度层合成 1×3 对比图" : "Compose 1×3 multi-panel comparison sheet"}
                onClick={() => {
                  EnableExport();
                  triggerExportMultiPanel("1x3");
                }}
              >
                {zh ? "1×3 组合图" : "1×3 Sheet"}
              </Button>
              <Button
                variant="outline"
                className="cursor-pointer flex-1 h-7 text-[11px] font-medium"
                title={zh ? "自动采样 4 个时间/深度层合成 2×2 对比图" : "Compose 2×2 multi-panel comparison sheet"}
                onClick={() => {
                  EnableExport();
                  triggerExportMultiPanel("2x2");
                }}
              >
                {zh ? "2×2 组合图" : "2×2 Sheet"}
              </Button>
            </div>
          )}
        </div>
      </PopoverContent>
    </Popover>
  );
};

export default ExportImageSettings;
