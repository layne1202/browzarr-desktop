"use client";

import React, { useEffect, useRef } from "react";
import { useGlobalStore } from "@/stores/GlobalStore";
import { usePlotStore } from "@/stores/PlotStore";
import { useImageExportStore } from "@/stores/ImageExportStore";
import { useColormapStore } from "@/stores/ColormapStore";
import { useZarrStore } from "@/stores/ZarrStore";
import { useThree } from "@react-three/fiber";
import { useCSSVariable } from "@/components/ui";
import * as THREE from "three";
import { useShallow } from "zustand/shallow";
import { lerp } from "three/src/math/MathUtils.js";
import { FFmpeg } from "@ffmpeg/ffmpeg";
import { deg2rad, linspace } from "@/lib/helpers";
import { getValueScales } from "@/hooks";
import { getAxisIndices } from "@/hooks/useAxisIndices";
import { getBivariateCanvas } from "@/components/elements/BivariateCanvas";
import { Num2String } from "@/components/elements/colorbarUtils";
import { decodeCFTime } from "@/lib/oceanAnalytics";
import { BASIN_BY_ID } from "@/lib/oceanBasins";
import { useLanguageStore } from "@/lib/i18n";
import { detectPresetId } from "@/data/geo/projectionPresets";
import {
  autoCropOpaqueBounds,
  beautifyScientificText,
  buildExportFilename,
  buildFigureSvg,
  buildProjectedCartography,
  computeFigureLayout,
  drawFigureOnCanvas,
  extractColormapStops,
  getExportPalette,
  type ColorbarLocation,
  type ExportPlotKind,
  type ProjectedCartography,
  type Rect,
} from "@/lib/figureExport";
import { composeMultiPanelCanvas, downloadCanvasAsPdf, type MultiPanelFrame } from "@/lib/pdfExport";
import { showToast } from "@/lib/toast";

const MONTH_ZH = ["1 月", "2 月", "3 月", "4 月", "5 月", "6 月", "7 月", "8 月", "9 月", "10 月", "11 月", "12 月"];
const MONTH_EN = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const TEMPORAL_ZH: Record<string, string> = {
  climatology: "月气候态",
  anomaly: "去季节距平",
  annual: "多年平均",
  djf: "DJF 冬季平均",
  mam: "MAM 春季平均",
  jja: "JJA 夏季平均",
  son: "SON 秋季平均",
  trend: "线性趋势 (每 10 年)",
};
const TEMPORAL_EN: Record<string, string> = {
  climatology: "Monthly Climatology",
  anomaly: "Monthly Anomaly",
  annual: "Long-term Mean",
  djf: "DJF Mean",
  mam: "MAM Mean",
  jja: "JJA Mean",
  son: "SON Mean",
  trend: "Linear Trend (/decade)",
};

function resolveSmartHeaderText() {
  const ex = useImageExportStore.getState();
  const g = useGlobalStore.getState();
  const p = usePlotStore.getState();
  const zh = useLanguageStore.getState().language === "zh";
  const { zIdx } = getAxisIndices();

  const prettyVar = beautifyScientificText(g.variable);
  let title = ex.mainTitle?.trim() || prettyVar;
  if (!ex.mainTitle?.trim() && p.diffMeta) {
    title = `${prettyVar} (${p.diffMeta.op})`;
  }

  let subtitle = ex.subtitle?.trim() || "";
  if (!subtitle) {
    const parts: string[] = [];
    // Active temporal mode label
    if (p.temporalMode !== "raw") {
      parts.push(zh ? (TEMPORAL_ZH[p.temporalMode] ?? p.temporalMode) : (TEMPORAL_EN[p.temporalMode] ?? p.temporalMode));
    }
    // Active slice date / month / depth
    const zArr = g.dimArrays[zIdx];
    const zUnit = g.dimUnits[zIdx] ?? "";
    if (p.temporalMode === "climatology") {
      const mIdx = Math.max(0, Math.min(11, Math.round(p.animProg * 11)));
      parts.push(zh ? MONTH_ZH[mIdx] : MONTH_EN[mIdx]);
    } else if (!g.isFlat && zArr && zArr.length > 1 && !["annual", "djf", "mam", "jja", "son", "trend"].includes(p.temporalMode)) {
      const zi = Math.max(0, Math.min(zArr.length - 1, Math.round(p.animProg * (zArr.length - 1))));
      const zv = zArr[zi];
      const isTime = zUnit.toLowerCase().includes("since");
      const cf = isTime ? decodeCFTime([zv], zUnit)?.[0]?.label : undefined;
      if (cf) parts.push(cf);
      else parts.push(`${g.dimNames[zIdx] ?? "Level"} ${Number.isInteger(zv) ? zv : Number(zv).toFixed(1)}${zUnit ? ` ${beautifyScientificText(zUnit)}` : ""}`);
    }
    // Also include active collapsed multi-file time step label (e.g. EN4_PSAL 1900-06)
    const { ndSlices } = useZarrStore.getState();
    const tIdxGlobal = g.dimNames.findIndex((n, i) => (n ?? "").toLowerCase().startsWith("time") || (g.dimUnits[i] ?? "").toLowerCase().includes("since"));
    if (p.multiFileInfo && p.multiFileInfo.fileCount > 1 && tIdxGlobal >= 0 && tIdxGlobal !== zIdx) {
      const tArr = g.dimArrays[tIdxGlobal];
      const tUnit = g.dimUnits[tIdxGlobal] ?? "";
      const sl = ndSlices?.[tIdxGlobal];
      const ti = Array.isArray(sl) ? (sl[0] ?? 0) : typeof sl === "number" ? sl : 0;
      const tv = tArr?.[ti];
      const tLbl = tv !== undefined ? decodeCFTime([tv], tUnit)?.[0]?.label : undefined;
      if (tLbl) parts.push(tLbl);
    }
    // Active basin label
    if (p.selectedBasinId !== 0) {
      const basin = BASIN_BY_ID[p.selectedBasinId];
      if (basin) parts.push(zh ? basin.nameZh : basin.nameEn);
    }
    // Active diff dataset B name
    if (p.diffMeta) {
      parts.push(`${p.diffMeta.labelA} vs ${p.diffMeta.labelB}`);
    }
    subtitle = parts.join(" · ");
  }

  const rawCbName = ex.cbarLabels[0]?.trim() || g.variable || "";
  const rawCbUnit = ex.cbarUnits[0]?.trim() || g.units[0] || "";
  const prettyCbName = beautifyScientificText(rawCbName);
  const prettyCbUnit = beautifyScientificText(rawCbUnit);
  const cbarTitle = prettyCbUnit
    ? (prettyCbName ? `${prettyCbName} [${prettyCbUnit}]` : prettyCbUnit)
    : prettyCbName;

  const fileTag = subtitle
    ? subtitle.split("·")[0]?.trim()
    : p.temporalMode !== "raw"
      ? p.temporalMode
      : "";

  return { title, subtitle, cbarTitle, fileTag };
}

function getDisplayedColorRange(): { dispMin: number; dispMax: number } {
  const g = useGlobalStore.getState();
  const p = usePlotStore.getState();
  const vs = getValueScales();
  const sf = Math.pow(10, g.scalingFactors[0] ?? 0);
  const origSpan = vs.maxVal - vs.minVal;
  const safeScale = Number.isFinite(p.cScale) && p.cScale > 0 ? p.cScale : 1;
  const safeOffset = Number.isFinite(p.cOffset) ? p.cOffset : 0;
  const dispSpan = origSpan / safeScale;
  const dispMin = (vs.minVal - safeOffset * dispSpan) * sf;
  const dispMax = dispMin + dispSpan * sf;
  return { dispMin, dispMax };
}

function getAnimCbarGeometry(width: number, height: number) {
  const { doubleSize, cbarLoc } = useImageExportStore.getState();
  const { bivariate } = useGlobalStore.getState();
  if (bivariate) {
    const size = doubleSize ? Math.min(1024, width * 0.4) : Math.min(512, width * 0.4);
    const margin = doubleSize ? 140 : 70;
    const isRight = cbarLoc === "bottomRight" || cbarLoc === "topRight";
    const isTop = cbarLoc === "topLeft" || cbarLoc === "topRight";
    return {
      cbarStartPos: isRight ? width - margin - size : margin,
      cbarTop: isTop ? margin : height - margin - size,
      cbarWidth: size,
      cbarHeight: size,
    };
  }
  const length = doubleSize ? Math.min(1024, width * 0.8) : Math.min(512, width * 0.8);
  const thickness = doubleSize ? 48 : 24;
  const margin = doubleSize ? 140 : 70;
  if (cbarLoc === "right" || cbarLoc === "left") {
    return {
      cbarStartPos: cbarLoc === "right" ? width - margin : margin,
      cbarTop: Math.round(height / 2 - length / 2),
      cbarWidth: thickness,
      cbarHeight: length,
    };
  }
  return {
    cbarStartPos: Math.round(width / 2 - length / 2),
    cbarTop: cbarLoc === "top" ? margin : height - margin,
    cbarWidth: length,
    cbarHeight: thickness,
  };
}

function drawAnimTextOverlay(
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number,
  textColor: string
) {
  const ex = useImageExportStore.getState();
  const scale = Math.max(1, ex.exportScale || 1);
  const { title, subtitle, cbarTitle } = resolveSmartHeaderText();
  const { dispMin, dispMax } = getDisplayedColorRange();
  const { cbarStartPos, cbarTop, cbarWidth, cbarHeight } = getAnimCbarGeometry(width, height);
  const transpose = ex.cbarLoc === "right" || ex.cbarLoc === "left";

  if (ex.includeTitle && title) {
    ctx.fillStyle = textColor;
    ctx.font = `600 ${Math.round(30 * scale)}px "Segoe UI", system-ui, sans-serif`;
    ctx.textAlign = "left";
    ctx.textBaseline = "top";
    ctx.fillText(title, Math.round(24 * scale), Math.round(20 * scale));
  }
  if (ex.includeSubtitle && subtitle) {
    ctx.fillStyle = textColor;
    ctx.globalAlpha = 0.78;
    ctx.font = `${Math.round(16 * scale)}px "Segoe UI", system-ui, sans-serif`;
    ctx.textAlign = "left";
    ctx.textBaseline = "top";
    ctx.fillText(subtitle, Math.round(24 * scale), Math.round((ex.includeTitle && title ? 56 : 22) * scale));
    ctx.globalAlpha = 1;
  }
  if (ex.includeWatermark) {
    ctx.fillStyle = "#888888";
    ctx.font = `${Math.round(14 * scale)}px "Segoe UI", sans-serif`;
    ctx.textAlign = "left";
    ctx.textBaseline = "bottom";
    ctx.fillText("Pelagic", Math.round(14 * scale), height - Math.round(10 * scale));
  }
  if (!ex.includeColorbar) return;

  const { bivariate, variable, variable2, units, scalingFactors } = useGlobalStore.getState();
  ctx.fillStyle = textColor;
  const tickFont = Math.round(15 * scale);
  const unitFont = Math.round(20 * scale);
  if (bivariate) {
    const labelNum = Math.max(2, ex.cbarNum);
    const locs = linspace(0, 100, labelNum);
    const { valueScales: allVS } = useGlobalStore.getState();
    const xVals = linspace(allVS[0].minVal, allVS[0].maxVal, labelNum);
    const yVals = linspace(allVS[1].minVal, allVS[1].maxVal, labelNum);
    ctx.font = `${tickFont}px "Segoe UI", sans-serif`;
    ctx.textAlign = "center";
    ctx.textBaseline = "top";
    for (let i = 0; i < labelNum; i++) {
      ctx.fillText(Num2String(xVals[i] * Math.pow(10, scalingFactors[0] ?? 0)), cbarStartPos + (cbarWidth * locs[i]) / 100, cbarTop + cbarHeight + 6);
    }
    ctx.textAlign = "right";
    ctx.textBaseline = "middle";
    for (let i = 0; i < labelNum; i++) {
      ctx.fillText(Num2String(yVals[i] * Math.pow(10, scalingFactors[1] ?? 0)), cbarStartPos - 6, cbarTop + cbarHeight - (cbarHeight * locs[i]) / 100);
    }
    ctx.font = `${unitFont}px "Segoe UI", sans-serif`;
    ctx.textAlign = "center";
    ctx.textBaseline = "top";
    ctx.fillText(`${ex.cbarLabels[0] ?? variable} [${ex.cbarUnits[0] ?? units[0]}]`, cbarStartPos + cbarWidth / 2, cbarTop + cbarHeight + 14 + tickFont);
    ctx.save();
    ctx.translate(cbarStartPos - 14 - tickFont - unitFont, cbarTop + cbarHeight / 2);
    ctx.rotate(Math.PI / 2);
    ctx.fillText(`${ex.cbarLabels[1] ?? variable2} [${ex.cbarUnits[1] ?? units[1]}]`, 0, 0);
    ctx.restore();
    return;
  }

  ctx.font = `${tickFont}px "Segoe UI", sans-serif`;
  const n = Math.max(2, ex.cbarNum);
  const posDelta = (transpose ? cbarHeight : cbarWidth) / (n - 1);
  for (let i = 0; i < n; i++) {
    const val = dispMin + (i / (n - 1)) * (dispMax - dispMin);
    if (transpose) {
      ctx.textBaseline = "middle";
      ctx.textAlign = ex.cbarLoc === "left" ? "left" : "right";
      ctx.fillText(
        Num2String(val),
        ex.cbarLoc === "left" ? cbarStartPos + cbarWidth + 6 : cbarStartPos - 6,
        cbarTop + cbarHeight - i * posDelta
      );
    } else {
      ctx.textBaseline = "top";
      ctx.textAlign = "center";
      ctx.fillText(Num2String(val), cbarStartPos + i * posDelta, cbarTop + cbarHeight + 6);
    }
  }
  ctx.font = `600 ${unitFont}px "Segoe UI", sans-serif`;
  ctx.textAlign = "center";
  if (transpose) {
    ctx.save();
    const xOff = ex.cbarLoc === "right" ? cbarWidth + unitFont : -cbarWidth - unitFont;
    ctx.translate(cbarStartPos + cbarWidth / 2 + xOff, cbarTop + cbarHeight / 2);
    ctx.rotate(ex.cbarLoc === "right" ? Math.PI / 2 : -Math.PI / 2);
    ctx.fillText(cbarTitle, 0, 0);
    ctx.restore();
  } else {
    ctx.textBaseline = "bottom";
    ctx.fillText(cbarTitle, cbarStartPos + cbarWidth / 2, cbarTop - 6);
  }
}

async function writeAnimOverlay(width: number, height: number, textColor: string, ffmpeg: FFmpeg) {
  const scaling = 2;
  const tc = document.createElement("canvas");
  tc.width = width * scaling;
  tc.height = height * scaling;
  const ctx = tc.getContext("2d");
  if (!ctx) return;
  ctx.scale(scaling, scaling);
  drawAnimTextOverlay(ctx, width, height, textColor);
  const blob = await new Promise<Blob | null>((r) => tc.toBlob(r, "image/png"));
  if (blob) {
    await ffmpeg.writeFile("textOverlay.png", new Uint8Array(await blob.arrayBuffer()));
  }
}

function computeTargetDimensions(
  domWidth: number,
  domHeight: number,
  dpr: number,
  plotKind: ExportPlotKind,
  shape: THREE.Vector3
): { docWidth: number; docHeight: number } {
  const ex = useImageExportStore.getState();
  if (ex.useCustomRes) {
    const w = Math.max(480, Math.min(4800, Math.round(ex.customRes[0])));
    const h = Math.max(360, Math.min(4800, Math.round(ex.customRes[1])));
    return { docWidth: w - (w % 2), docHeight: h - (h % 2) };
  }
  const scaleMult = ex.exportScale || 2;
  // Clean editorial base dimensions tailored per plot type so aspect is ALWAYS harmonious
  let baseW: number;
  let baseH: number;
  if (plotKind === "flat") {
    const mapAspect = shape.x > 0 && shape.y > 0 ? shape.x / shape.y : 2.0;
    baseW = 1100;
    baseH = Math.round(baseW / Math.max(1.0, Math.min(3.0, mapAspect)) + (ex.includeColorbar ? 210 : 120));
    baseH = Math.max(660, Math.min(1150, baseH));
  } else {
    const screenAspect = domHeight > 0 ? Math.max(1.0, Math.min(2.0, domWidth / domHeight)) : 1.35;
    baseW = 1040;
    baseH = Math.round(baseW / screenAspect);
    baseH = Math.max(760, Math.min(1080, baseH));
  }
  const factor = scaleMult === 1 ? 1 : scaleMult === 2 ? 1.85 : 2.75;
  const w = Math.min(4800, Math.round(baseW * factor));
  const h = Math.min(4800, Math.round(baseH * factor));
  void dpr;
  return { docWidth: w - (w % 2), docHeight: h - (h % 2) };
}

function buildCartoForFlat(
  mapRect: Rect,
  scale: number
): ProjectedCartography {
  const ex = useImageExportStore.getState();
  const p = usePlotStore.getState();
  const g = useGlobalStore.getState();
  const { xIdx, yIdx } = getAxisIndices();
  const xArr = g.axisDimArrays[xIdx] ?? g.axisDimArrays[g.axisDimArrays.length - 1];
  const yArr = g.axisDimArrays[yIdx] ?? g.axisDimArrays[g.axisDimArrays.length - 2];
  const xMin = xArr?.length ? Math.min(Number(xArr[0]), Number(xArr[xArr.length - 1])) : -180;
  const xMax = xArr?.length ? Math.max(Number(xArr[0]), Number(xArr[xArr.length - 1])) : 180;
  const yMin = yArr?.length ? Math.min(Number(yArr[0]), Number(yArr[yArr.length - 1])) : -90;
  const yMax = yArr?.length ? Math.max(Number(yArr[0]), Number(yArr[yArr.length - 1])) : 90;

  return buildProjectedCartography({
    destCRS: p.destCRS,
    nativeCRS: p.nativeCRS,
    xMin,
    xMax,
    yMin,
    yMax,
    mapRect,
    scale,
    includeGraticule: ex.includeGraticule,
    includeAxis: ex.includeAxis,
    xAxisName: g.axisDimNames[xIdx] ?? "longitude",
    yAxisName: g.axisDimNames[yIdx] ?? "latitude",
    xAxisUnit: g.axisDimUnits[xIdx],
    yAxisUnit: g.axisDimUnits[yIdx],
    isGeographic: true,
  });
}

function computeStaticFigure(
  docWidth: number,
  docHeight: number,
  glCanvas: HTMLCanvasElement,
  glW: number,
  glH: number,
  camera: THREE.Camera,
  isFlatExport: boolean
) {
  const ex = useImageExportStore.getState();
  const p = usePlotStore.getState();
  const g = useGlobalStore.getState();
  const cm = useColormapStore.getState();
  const palette = getExportPalette(ex.backdrop);
  const { title, subtitle, cbarTitle, fileTag } = resolveSmartHeaderText();
  const { dispMin, dispMax } = getDisplayedColorRange();
  const plotKind: ExportPlotKind = (p.plotType as ExportPlotKind) || "flat";
  const isProjected = isFlatExport && Boolean(p.destCRS);
  const presetId = isProjected ? detectPresetId(p.destCRS) : null;
  const isPolar = Boolean(presetId && (presetId.startsWith("laea_") || presetId.startsWith("stere_")));
  const stops = extractColormapStops(cm.colormap?.source?.data?.data as Uint8Array | undefined, 33);

  let srcRect: Rect | null = null;
  let srcAspect = docWidth / Math.max(1, docHeight);

  if (isFlatExport) {
    camera.updateMatrixWorld(true);
    const sr = g.shape.x > 0 ? g.shape.y / g.shape.x : 0.5;
    const pBL = new THREE.Vector3(-1, -sr, 0).project(camera);
    const pTR = new THREE.Vector3(1, sr, 0).project(camera);
    const sx0 = Math.max(0, Math.floor(((pBL.x + 1) * 0.5) * glW));
    const sx1 = Math.min(glW, Math.ceil(((pTR.x + 1) * 0.5) * glW));
    const sy0 = Math.max(0, Math.floor(((1 - pTR.y) * 0.5) * glH));
    const sy1 = Math.min(glH, Math.ceil(((1 - pBL.y) * 0.5) * glH));
    if (sx1 - sx0 > 16 && sy1 - sy0 > 16) {
      srcRect = { x: sx0, y: sy0, w: sx1 - sx0, h: sy1 - sy0 };
      srcAspect = srcRect.w / srcRect.h;
    }
  } else {
    // Tightly trim transparent canvas padding so Sphere & Volume fill the studio frame cleanly!
    const cropped = autoCropOpaqueBounds(glCanvas, 8, 12);
    if (cropped) {
      srcRect = cropped;
      srcAspect = cropped.w / cropped.h;
    } else {
      srcAspect = glW / Math.max(1, glH);
    }
  }

  const cbarLoc = (["bottom", "top", "right", "left"].includes(ex.cbarLoc)
    ? ex.cbarLoc
    : "bottom") as ColorbarLocation;

  const layout = computeFigureLayout({
    width: docWidth,
    height: docHeight,
    plotKind,
    srcAspect,
    title,
    subtitle,
    includeTitle: ex.includeTitle && Boolean(title),
    includeSubtitle: ex.includeSubtitle && Boolean(subtitle),
    includeAxis: isFlatExport && ex.includeAxis,
    includeGraticule: isFlatExport && ex.includeGraticule,
    includeColorbar: ex.includeColorbar && !g.bivariate,
    includeWatermark: ex.includeWatermark,
    cbarLoc,
    cbarNum: ex.cbarNum || 6,
    cbarTitle,
    minVal: dispMin,
    maxVal: dispMax,
    extendArrows: cm.extendArrows,
    discreteLevels: cm.discreteLevels,
    isProjected,
    isPolar,
  });

  const carto = isFlatExport ? buildCartoForFlat(layout.mapRect, layout.scale) : null;
  const filename = (ext: "png" | "svg") =>
    buildExportFilename(g.variable, plotKind, isFlatExport ? p.destCRS : undefined, fileTag, ext);

  return { layout, palette, srcRect, carto, stops, filename };
}

const ExportCanvas = ({ show }: { show: boolean }) => {
  const {
    exportImg,
    enableExport,
    animate,
    frames,
    frameRate,
    useTime,
    timeRate,
    orbit,
    orbitDeg,
    orbitDir,
    loopTime,
    preview,
    useCustomRes,
    doubleSize,
    exportOnLoad,
    setHideAxis,
    setHideAxisControls,
  } = useImageExportStore(useShallow((s) => s));
  const { setAnimProg, setQuality } = usePlotStore.getState();
  const { setStatus, setProgress } = useGlobalStore.getState();
  const { dataShape } = useGlobalStore(useShallow((s) => s));
  const timeFrames = dataShape[dataShape.length - 3];
  const { gl, scene, camera, invalidate } = useThree();
  const textColor = useCSSVariable("--text-plot");
  const bgColor = useCSSVariable("--background");
  const compositeCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const ffmpegRef = useRef(new FFmpeg());
  const isExportingRef = useRef(false);

  useEffect(() => {
    if (show && exportOnLoad) {
      useImageExportStore.setState({
        enableExport: true,
        exportImg: !exportImg,
        exportOnLoad: false,
      });
    }
  }, [show]);

  useEffect(() => {
    if (!show || !enableExport) return;
    if (isExportingRef.current) return;
    isExportingRef.current = true;

    const { animProg, plotType } = usePlotStore.getState();
    const origQuality = usePlotStore.getState().quality;
    const dpr = useGlobalStore.getState().DPR;
    const gState = useGlobalStore.getState();
    const isFlatExport = plotType === "flat";
    const plotKind: ExportPlotKind = (plotType as ExportPlotKind) || "flat";

    setQuality(preview ? 50 : 1000);
    if (!preview || !animate) useGlobalStore.setState({ DPR: window.devicePixelRatio || 1 });
    setProgress(0);

    const domWidth = gl.domElement.width;
    const domHeight = gl.domElement.height;
    const { docWidth, docHeight } = animate
      ? {
          docWidth: (domWidth - (domWidth % 2)),
          docHeight: (domHeight - (domHeight % 2)),
        }
      : computeTargetDimensions(domWidth, domHeight, dpr, plotKind, gState.shape);

    if (!compositeCanvasRef.current) {
      compositeCanvasRef.current = document.createElement("canvas");
    }
    compositeCanvasRef.current.width = docWidth;
    compositeCanvasRef.current.height = docHeight;

    const originalSize = gl.getSize(new THREE.Vector2());
    const originalPosition = camera.position.clone();
    const originalRotation = camera.rotation.clone();
    const originalUp = camera.up.clone();
    const originalZoom = (camera as any).zoom;
    let originalCameraSettings: any = {};

    const origClearColor = new THREE.Color();
    gl.getClearColor(origClearColor);
    const origClearAlpha = gl.getClearAlpha();

    function SetCamera(set = false) {
      const sr = gState.shape.x > 0 ? gState.shape.y / gState.shape.x : 0.5;
      if (camera instanceof THREE.PerspectiveCamera) {
        if (set) originalCameraSettings = { aspect: camera.aspect };
        camera.aspect = docWidth / docHeight;
        if (isFlatExport && !animate) {
          // Straight-on Perspective framing for Flat maps (prevents blank off-axis export when coming from Sphere/Volume!)
          const mapHalfW = 1.004;
          const mapHalfH = sr * 1.004;
          const tanHalfFov = Math.tan(THREE.MathUtils.degToRad(camera.fov * 0.5));
          const distH = mapHalfH / Math.max(1e-4, tanHalfFov);
          const distW = mapHalfW / Math.max(1e-4, tanHalfFov * Math.max(0.1, camera.aspect));
          camera.position.set(0, 0, Math.max(distH, distW));
          camera.up.set(0, 1, 0);
          camera.lookAt(0, 0, 0);
        }
      } else if (camera instanceof THREE.OrthographicCamera) {
        if (set) {
          originalCameraSettings = {
            left: camera.left,
            right: camera.right,
            top: camera.top,
            bottom: camera.bottom,
          };
        }
        if (isFlatExport && !animate) {
          const mapHalfW = 1.004;
          const mapHalfH = sr * 1.004;
          const viewAspect = docWidth / docHeight;
          const mapAspect = mapHalfW / mapHalfH;
          if (viewAspect >= mapAspect) {
            camera.top = mapHalfH;
            camera.bottom = -mapHalfH;
            camera.left = -mapHalfH * viewAspect;
            camera.right = mapHalfH * viewAspect;
          } else {
            camera.left = -mapHalfW;
            camera.right = mapHalfW;
            camera.top = mapHalfW / viewAspect;
            camera.bottom = -mapHalfW / viewAspect;
          }
          camera.zoom = 1;
          camera.position.set(0, 0, Math.max(5, Math.abs(originalPosition.z)));
          camera.up.set(0, 1, 0);
          camera.lookAt(0, 0, 0);
        } else {
          const newAspect = docWidth / docHeight;
          const currentAspect = (camera.right - camera.left) / (camera.top - camera.bottom);
          if (newAspect > currentAspect) {
            const w = (camera.top - camera.bottom) * newAspect;
            const c = (camera.left + camera.right) / 2;
            camera.left = c - w / 2;
            camera.right = c + w / 2;
          } else {
            const h = (camera.right - camera.left) / newAspect;
            const c = (camera.top + camera.bottom) / 2;
            camera.top = c + h / 2;
            camera.bottom = c - h / 2;
          }
        }
      }
      gl.setSize(docWidth, docHeight, false);
      camera.updateProjectionMatrix();
      camera.updateMatrixWorld(true);
      invalidate();
    }

    function Restore() {
      setHideAxis(false);
      setHideAxisControls(false);
      if (camera instanceof THREE.PerspectiveCamera) {
        camera.aspect = originalCameraSettings.aspect;
      } else if (camera instanceof THREE.OrthographicCamera) {
        camera.left = originalCameraSettings.left;
        camera.right = originalCameraSettings.right;
        camera.top = originalCameraSettings.top;
        camera.bottom = originalCameraSettings.bottom;
        camera.zoom = originalZoom ?? 1;
      }
      camera.position.copy(originalPosition);
      camera.rotation.copy(originalRotation);
      camera.up.copy(originalUp);
      gl.setClearColor(origClearColor, origClearAlpha);
      gl.setSize(originalSize.x, originalSize.y, false);
      camera.updateProjectionMatrix();
      camera.updateMatrixWorld(true);
      invalidate();
      setQuality(origQuality);
      useGlobalStore.setState({ DPR: dpr });
      isExportingRef.current = false;
    }

    SetCamera(true);

    if (animate) {
      usePlotStore.setState({ animate: false });
      const { keyFrames } = useImageExportStore.getState();
      const keyFrameList = keyFrames ? Array.from(keyFrames.keys()).sort((a, b) => a - b) : null;
      const origVizState: Record<string, any> = {};
      if (keyFrameList?.length) {
        const plotState = usePlotStore.getState() as Record<string, any>;
        Object.keys(keyFrames?.get(keyFrameList[0])?.visual ?? {}).forEach((key) => {
          origVizState[key] = plotState[key];
        });
      }
      const ffmpeg = ffmpegRef.current;
      const onProgress = ({ progress }: { progress: number }) => {
        setProgress(Math.min(Math.round(progress * 100), 100));
      };

      async function Animate() {
        setStatus("Loading Module");
        if (!ffmpeg.loaded) await ffmpeg.load();
        ffmpeg.on("progress", onProgress);
        setStatus("Rendering Frames");

        const timeRatio = timeRate / frameRate;
        const dt = 1 / timeFrames;
        const radius = Math.hypot(camera.position.x, camera.position.z);
        const originalAngle = Math.atan2(camera.position.x, camera.position.z);
        let keyFrameIdx = 0;
        const currentSize = new THREE.Vector2();
        const animCtx = compositeCanvasRef.current!.getContext("2d")!;

        for (let frame = 0; frame < frames; frame++) {
          if (orbit) {
            const angle = (frame / frames) * deg2rad(orbitDeg);
            const newAngle = originalAngle + (orbitDir ? -angle : angle);
            camera.position.x = radius * Math.sin(newAngle);
            camera.position.z = radius * Math.cos(newAngle);
            camera.lookAt(0, 0, 0);
            !(useCustomRes || doubleSize) && invalidate();
          }
          if (useTime) {
            let newProg = dt * Math.floor(frame * timeRatio) + animProg;
            newProg = loopTime ? newProg - Math.floor(newProg) : Math.min(newProg, 1);
            setAnimProg(newProg);
          }
          if (keyFrameList && keyFrameIdx + 1 < keyFrameList.length) {
            const startFrame = keyFrameList[keyFrameIdx];
            const endFrame = keyFrameList[keyFrameIdx + 1];
            const alpha = Math.max(frame - startFrame, 0) / (endFrame - startFrame);
            if (frame === endFrame) keyFrameIdx++;
            const startState = keyFrames?.get(startFrame);
            const endState = keyFrames?.get(endFrame);
            const lerpedViz: Record<string, any> = {};
            Object.keys(startState.visual).forEach((key) => {
              const s = startState.visual[key];
              const e = endState.visual[key];
              if (typeof s === "number" && typeof e === "number") lerpedViz[key] = lerp(s, e, alpha);
              else if (Array.isArray(s) && Array.isArray(e)) lerpedViz[key] = s.map((v, i) => lerp(v, e[i], alpha));
              else if (s?.lerp && typeof s.lerp === "function") lerpedViz[key] = s.clone().lerp(e, alpha);
              else lerpedViz[key] = alpha < 1 ? s : e;
            });
            usePlotStore.setState(lerpedViz);
            camera.position.copy(startState.camera.position.clone().lerp(endState.camera.position, alpha));
            const sq = new THREE.Quaternion().setFromEuler(startState.camera.rotation);
            const eq = new THREE.Quaternion().setFromEuler(endState.camera.rotation);
            camera.rotation.setFromQuaternion(sq.slerp(eq, alpha));
          }
          gl.getSize(currentSize);
          if (currentSize.x !== docWidth || currentSize.y !== docHeight) SetCamera();
          gl.render(scene, camera);

          animCtx.fillStyle = bgColor;
          animCtx.fillRect(0, 0, docWidth, docHeight);
          animCtx.drawImage(gl.domElement, 0, 0, docWidth, docHeight);
          if (useImageExportStore.getState().includeColorbar) {
            const { cbarStartPos, cbarTop, cbarWidth, cbarHeight } = getAnimCbarGeometry(docWidth, docHeight);
            if (useGlobalStore.getState().bivariate) {
              animCtx.drawImage(getBivariateCanvas(cbarWidth), cbarStartPos, cbarTop, cbarWidth, cbarHeight);
            } else {
              const cb = document.getElementById("colorbar-canvas");
              if (cb instanceof HTMLCanvasElement) {
                animCtx.drawImage(cb, cbarStartPos, cbarTop, cbarWidth, cbarHeight);
              }
            }
          }
          const blob = await new Promise<Blob | null>((r) => compositeCanvasRef.current?.toBlob(r, "image/png"));
          if (blob) {
            await ffmpeg.writeFile(`frame${frame.toString().padStart(4, "0")}.png`, new Uint8Array(await blob.arrayBuffer()));
          }
        }
        setStatus("Building Animation");
        await writeAnimOverlay(docWidth, docHeight, textColor, ffmpeg);
        const execResult = await ffmpeg.exec([
          "-framerate", `${frameRate}`,
          "-i", "frame%04d.png",
          "-i", "textOverlay.png",
          "-filter_complex", `[1:v]scale=${docWidth}:${docHeight}[overlay];[0:v][overlay]overlay=0:0`,
          "-c:v", "libx264",
          "-pix_fmt", "yuv420p",
          "-preset", preview ? "ultrafast" : "fast",
          "-crf", `${preview ? 28 : 16}`,
          "-profile:v", "high",
          "output.mp4",
        ]);
        if (execResult !== 0) throw new Error(`ffmpeg exited with code ${execResult}`);
        setStatus("Fetching Animation");
        const videoData = await ffmpeg.readFile("output.mp4");
        const videoUrl = URL.createObjectURL(new Blob([videoData as any], { type: "video/mp4" }));
        const link = document.createElement("a");
        link.download = "pelagic-animation.mp4";
        link.href = videoUrl;
        link.click();
        setTimeout(() => URL.revokeObjectURL(videoUrl), 1000);
      }

      Animate()
        .catch((err) => console.error("Animation export failed:", err))
        .finally(async () => {
          ffmpeg.off("progress", onProgress);
          if (ffmpeg.loaded) {
            for (const f of ["textOverlay.png", "output.mp4", ...Array.from({ length: frames }, (_, i) => `frame${String(i).padStart(4, "0")}.png`)]) {
              try { await ffmpeg.deleteFile(f); } catch {}
            }
          }
          setStatus(null);
          setProgress(0);
          if (useTime) setAnimProg(animProg);
          if (Object.keys(origVizState).length) usePlotStore.setState(origVizState);
          Restore();
        });
      return;
    }

    // ---- UNIFIED STUDIO PUBLICATION PNG EXPORT ---- //
    (async () => {
      const prevHideAxis = useImageExportStore.getState().hideAxis;
      const keep3DAxis = !isFlatExport && plotKind !== "sphere" && useImageExportStore.getState().includeAxis;
      const exportInk = getExportPalette(useImageExportStore.getState().backdrop).axisColor;
      try {
        // Hide WebGL axes only for Flat (vector Canvas2D draws them) or Sphere;
        // KEEP crisp 3D AxisLines visible on Volume & Point-Cloud exports!
        useImageExportStore.setState({
          hideAxis: keep3DAxis ? false : true,
          hideAxisControls: true,
          exportAxisColor: keep3DAxis ? exportInk : null,
        });
        gl.setClearAlpha(0);
        // Re-assert camera matrices & let WebGPU flush a clean frame before capturing!
        SetCamera(false);
        await new Promise<void>((r) => requestAnimationFrame(() => requestAnimationFrame(() => r())));
        gl.render(scene, camera);
        // Guarantee GPU swapchain texture has opaque pixels on Flat/Sphere exports (WebGPU async flush guard)
        if (!autoCropOpaqueBounds(gl.domElement, 1, 0)) {
          await new Promise<void>((r) => requestAnimationFrame(() => r()));
          gl.render(scene, camera);
        }

        const glW = gl.domElement.width;
        const glH = gl.domElement.height;
        const ctx = compositeCanvasRef.current!.getContext("2d")!;
        const { layout, palette, srcRect, carto, stops, filename } = computeStaticFigure(
          docWidth,
          docHeight,
          gl.domElement,
          glW,
          glH,
          camera,
          isFlatExport
        );

        drawFigureOnCanvas(ctx, layout, palette, gl.domElement, srcRect, carto, stops);

        await new Promise<void>((resolve) => {
          compositeCanvasRef.current!.toBlob((blob) => {
            if (blob) {
              const url = URL.createObjectURL(blob);
              const link = document.createElement("a");
              link.download = filename("png");
              link.href = url;
              link.click();
              setTimeout(() => URL.revokeObjectURL(url), 1000);
              showToast(useLanguageStore.getState().language === "zh" ? "已导出高清 PNG" : "Exported PNG", "success");
            }
            resolve();
          }, "image/png");
        });
      } catch (err) {
        console.error("PNG export failed:", err);
      } finally {
        useImageExportStore.setState({ hideAxis: prevHideAxis, hideAxisControls: false, exportAxisColor: null });
        Restore();
      }
    })();
  }, [exportImg]);

  // ---- UNIFIED STUDIO PUBLICATION VECTOR SVG EXPORT ---- //
  const exportSvgReq = useImageExportStore((s) => s.exportSvgReq);
  const prevSvgReqRef = useRef(exportSvgReq);
  useEffect(() => {
    if (exportSvgReq === prevSvgReqRef.current) return;
    prevSvgReqRef.current = exportSvgReq;

    (async () => {
      const prevHideAxis = useImageExportStore.getState().hideAxis;
      const pState = usePlotStore.getState();
      const gState = useGlobalStore.getState();
      const isFlatExport = pState.plotType === "flat";
      const plotKind: ExportPlotKind = (pState.plotType as ExportPlotKind) || "flat";
      const dpr = gState.DPR;

      const origSize = gl.getSize(new THREE.Vector2());
      const origPos = camera.position.clone();
      const origRot = camera.rotation.clone();
      const origUp = camera.up.clone();
      const origZoom = (camera as any).zoom;
      const origClearColor = new THREE.Color();
      gl.getClearColor(origClearColor);
      const origClearAlpha = gl.getClearAlpha();
      const origOrtho =
        camera instanceof THREE.OrthographicCamera
          ? { left: camera.left, right: camera.right, top: camera.top, bottom: camera.bottom }
          : null;
      const origAspect = camera instanceof THREE.PerspectiveCamera ? camera.aspect : 1;

      const keep3DAxisSvg = !isFlatExport && plotKind !== "sphere" && useImageExportStore.getState().includeAxis;
      const exportInkSvg = getExportPalette(useImageExportStore.getState().backdrop).axisColor;
      try {
        useImageExportStore.setState({
          hideAxis: keep3DAxisSvg ? false : true,
          hideAxisControls: true,
          exportAxisColor: keep3DAxisSvg ? exportInkSvg : null,
        });
        const { docWidth, docHeight } = computeTargetDimensions(
          gl.domElement.width,
          gl.domElement.height,
          dpr,
          plotKind,
          gState.shape
        );
        gl.setClearAlpha(0);

        if (isFlatExport && camera instanceof THREE.OrthographicCamera) {
          const sr = gState.shape.x > 0 ? gState.shape.y / gState.shape.x : 0.5;
          const mapHalfW = 1.004;
          const mapHalfH = sr * 1.004;
          const viewAspect = docWidth / docHeight;
          const mapAspect = mapHalfW / mapHalfH;
          if (viewAspect >= mapAspect) {
            camera.top = mapHalfH;
            camera.bottom = -mapHalfH;
            camera.left = -mapHalfH * viewAspect;
            camera.right = mapHalfH * viewAspect;
          } else {
            camera.left = -mapHalfW;
            camera.right = mapHalfW;
            camera.top = mapHalfW / viewAspect;
            camera.bottom = -mapHalfW / viewAspect;
          }
          camera.zoom = 1;
          camera.position.set(0, 0, Math.max(5, Math.abs(origPos.z)));
          camera.up.set(0, 1, 0);
          camera.lookAt(0, 0, 0);
        } else if (camera instanceof THREE.PerspectiveCamera) {
          camera.aspect = docWidth / docHeight;
          if (isFlatExport) {
            const sr = gState.shape.x > 0 ? gState.shape.y / gState.shape.x : 0.5;
            const mapHalfW = 1.004;
            const mapHalfH = sr * 1.004;
            const tanHalfFov = Math.tan(THREE.MathUtils.degToRad(camera.fov * 0.5));
            const distH = mapHalfH / Math.max(1e-4, tanHalfFov);
            const distW = mapHalfW / Math.max(1e-4, tanHalfFov * Math.max(0.1, camera.aspect));
            camera.position.set(0, 0, Math.max(distH, distW));
            camera.up.set(0, 1, 0);
            camera.lookAt(0, 0, 0);
          }
        }
        gl.setSize(docWidth, docHeight, false);
        camera.updateProjectionMatrix();
        camera.updateMatrixWorld(true);
        invalidate();

        await new Promise<void>((r) => requestAnimationFrame(() => requestAnimationFrame(() => r())));
        gl.render(scene, camera);
        if (!autoCropOpaqueBounds(gl.domElement, 1, 0)) {
          await new Promise<void>((r) => requestAnimationFrame(() => r()));
          gl.render(scene, camera);
        }

        const glW = gl.domElement.width;
        const glH = gl.domElement.height;
        const { layout, palette, srcRect, carto, stops, filename } = computeStaticFigure(
          docWidth,
          docHeight,
          gl.domElement,
          glW,
          glH,
          camera,
          isFlatExport
        );

        let imgUrl: string;
        if (srcRect) {
          const tmp = document.createElement("canvas");
          tmp.width = srcRect.w;
          tmp.height = srcRect.h;
          const tctx = tmp.getContext("2d");
          if (tctx) {
            tctx.drawImage(gl.domElement, srcRect.x, srcRect.y, srcRect.w, srcRect.h, 0, 0, srcRect.w, srcRect.h);
            imgUrl = tmp.toDataURL("image/png");
          } else {
            imgUrl = gl.domElement.toDataURL("image/png");
          }
        } else {
          imgUrl = gl.domElement.toDataURL("image/png");
        }

        const svg = buildFigureSvg(layout, palette, imgUrl, carto, stops);
        const url = URL.createObjectURL(new Blob([svg], { type: "image/svg+xml;charset=utf-8" }));
        const a = document.createElement("a");
        a.download = filename("svg");
        a.href = url;
        a.click();
        setTimeout(() => URL.revokeObjectURL(url), 1000);
        showToast(useLanguageStore.getState().language === "zh" ? "已导出矢量 SVG" : "Exported SVG", "success");
      } catch (err) {
        console.error("SVG export failed:", err);
      } finally {
        if (camera instanceof THREE.OrthographicCamera && origOrtho) {
          camera.left = origOrtho.left;
          camera.right = origOrtho.right;
          camera.top = origOrtho.top;
          camera.bottom = origOrtho.bottom;
          camera.zoom = origZoom ?? 1;
        } else if (camera instanceof THREE.PerspectiveCamera) {
          camera.aspect = origAspect;
        }
        camera.position.copy(origPos);
        camera.rotation.copy(origRot);
        camera.up.copy(origUp);
        gl.setClearColor(origClearColor, origClearAlpha);
        gl.setSize(origSize.x, origSize.y, false);
        camera.updateProjectionMatrix();
        camera.updateMatrixWorld(true);
        invalidate();
        useImageExportStore.setState({ hideAxis: prevHideAxis, hideAxisControls: false, exportAxisColor: null });
      }
    })();
  }, [exportSvgReq]);

  // ---- HIGH-DPI PDF EXPORT (Item 8) ---- //
  const exportPdfReq = useImageExportStore((s) => s.exportPdfReq);
  const prevPdfReqRef = useRef(exportPdfReq);
  useEffect(() => {
    if (exportPdfReq === prevPdfReqRef.current) return;
    prevPdfReqRef.current = exportPdfReq;
    (async () => {
      const prevHideAxis = useImageExportStore.getState().hideAxis;
      const pState = usePlotStore.getState();
      const gState = useGlobalStore.getState();
      const isFlatExport = pState.plotType === "flat";
      const plotKind: ExportPlotKind = (pState.plotType as ExportPlotKind) || "flat";
      const dpr = gState.DPR;
      const origSize = gl.getSize(new THREE.Vector2());
      const origClearColor = new THREE.Color();
      gl.getClearColor(origClearColor);
      const origClearAlpha = gl.getClearAlpha();
      const keep3DAxisPdf = !isFlatExport && plotKind !== "sphere" && useImageExportStore.getState().includeAxis;
      try {
        useImageExportStore.setState({
          hideAxis: keep3DAxisPdf ? false : true,
          hideAxisControls: true,
          exportAxisColor: keep3DAxisPdf ? "#1e293b" : null,
        });
        const { docWidth, docHeight } = computeTargetDimensions(
          gl.domElement.width,
          gl.domElement.height,
          dpr,
          plotKind,
          gState.shape
        );
        gl.setClearColor(new THREE.Color("#ffffff"), 1);
        gl.setSize(docWidth, docHeight, false);
        camera.updateProjectionMatrix();
        camera.updateMatrixWorld(true);
        await new Promise<void>((r) => requestAnimationFrame(() => requestAnimationFrame(() => r())));
        gl.render(scene, camera);
        const { layout, palette, srcRect, carto, stops, filename } = computeStaticFigure(
          docWidth,
          docHeight,
          gl.domElement,
          gl.domElement.width,
          gl.domElement.height,
          camera,
          isFlatExport
        );
        const outCanvas = document.createElement("canvas");
        outCanvas.width = docWidth;
        outCanvas.height = docHeight;
        const ctx = outCanvas.getContext("2d");
        if (ctx) {
          drawFigureOnCanvas(ctx, layout, { ...palette, backdrop: "paper", bgColor: "#ffffff" }, gl.domElement, srcRect, carto, stops);
          downloadCanvasAsPdf(outCanvas, filename("png").replace(/\.png$/i, ".pdf"), layout.title?.text || gState.variable || "Pelagic");
          showToast(useLanguageStore.getState().language === "zh" ? "已导出高清 PDF" : "Exported PDF", "success");
        }
      } catch (err) {
        console.error("PDF export failed:", err);
      } finally {
        gl.setClearColor(origClearColor, origClearAlpha);
        gl.setSize(origSize.x, origSize.y, false);
        camera.updateProjectionMatrix();
        camera.updateMatrixWorld(true);
        invalidate();
        useImageExportStore.setState({ hideAxis: prevHideAxis, hideAxisControls: false, exportAxisColor: null });
      }
    })();
  }, [exportPdfReq]);

  // ---- MULTI-PANEL SHEET EXPORT (1×3 / 2×2, Item 8) ---- //
  const exportMultiPanelReq = useImageExportStore((s) => s.exportMultiPanelReq);
  const prevMultiPanelReqRef = useRef(exportMultiPanelReq);
  useEffect(() => {
    if (exportMultiPanelReq === prevMultiPanelReqRef.current) return;
    prevMultiPanelReqRef.current = exportMultiPanelReq;
    const panelLayout = useImageExportStore.getState().multiPanelLayout;
    const count = panelLayout === "1x3" ? 3 : 4;
    (async () => {
      const pState = usePlotStore.getState();
      const gState = useGlobalStore.getState();
      const prevProg = pState.animProg;
      const prevHideAxis = useImageExportStore.getState().hideAxis;
      const { zIdx } = getAxisIndices();
      const zArr = gState.dimArrays[zIdx];
      const zUnit = gState.dimUnits[zIdx] ?? "";
      const isTime = zUnit.toLowerCase().includes("since");
      const letters = ["(a)", "(b)", "(c)", "(d)"];
      const frames: MultiPanelFrame[] = [];
      const origClearColor = new THREE.Color();
      gl.getClearColor(origClearColor);
      const origClearAlpha = gl.getClearAlpha();
      try {
        useImageExportStore.setState({ hideAxis: true, hideAxisControls: true });
        gl.setClearColor(new THREE.Color("#ffffff"), 1);
        for (let i = 0; i < count; i++) {
          const frac = i / Math.max(1, count - 1);
          usePlotStore.setState({ animProg: frac });
          await new Promise<void>((r) => requestAnimationFrame(() => requestAnimationFrame(() => r())));
          gl.render(scene, camera);
          const snap = document.createElement("canvas");
          snap.width = Math.min(960, Math.max(480, gl.domElement.width));
          snap.height = Math.round((snap.width * gl.domElement.height) / Math.max(1, gl.domElement.width));
          const sctx = snap.getContext("2d");
          if (sctx) {
            sctx.fillStyle = "#ffffff";
            sctx.fillRect(0, 0, snap.width, snap.height);
            sctx.drawImage(gl.domElement, 0, 0, snap.width, snap.height);
          }
          let stepLabel = `Slice ${i + 1}`;
          if (zArr && zArr.length > 1) {
            const zi = Math.round(frac * (zArr.length - 1));
            const zv = zArr[zi];
            stepLabel = isTime
              ? (decodeCFTime([zv], zUnit)?.[0]?.label ?? String(zv))
              : `${gState.dimNames[zIdx] ?? "Z"} ${Number(zv).toFixed(1)}`;
          }
          frames.push({ label: `${letters[i]} ${stepLabel}`, canvas: snap });
        }
        // Build shared horizontal colorbar canvas
        const cmState = useColormapStore.getState();
        const rawStops = extractColormapStops(cmState.colormap?.source?.data?.data as Uint8Array | undefined, 33);
        const cmStops = cmState.flipColormap ? [...rawStops].reverse() : rawStops;
        const cb = document.createElement("canvas");
        cb.width = 720;
        cb.height = 48;
        const cbCtx = cb.getContext("2d");
        if (cbCtx) {
          const grad = cbCtx.createLinearGradient(20, 0, 700, 0);
          cmStops.forEach((c, idx) => grad.addColorStop(idx / Math.max(1, cmStops.length - 1), c));
          cbCtx.fillStyle = grad;
          cbCtx.fillRect(20, 4, 680, 16);
          cbCtx.strokeStyle = "#334155";
          cbCtx.strokeRect(20, 4, 680, 16);
          const { dispMin, dispMax } = getDisplayedColorRange();
          cbCtx.fillStyle = "#1e293b";
          cbCtx.font = '500 13px "Inter", "Segoe UI", sans-serif';
          cbCtx.textAlign = "left";
          cbCtx.fillText(Num2String(dispMin), 20, 38);
          cbCtx.textAlign = "center";
          cbCtx.fillText(Num2String(0.5 * (dispMin + dispMax)), 360, 38);
          cbCtx.textAlign = "right";
          cbCtx.fillText(Num2String(dispMax), 700, 38);
        }
        const sheet = composeMultiPanelCanvas(
          frames,
          panelLayout,
          `${beautifyScientificText(gState.variable || "Pelagic")} — ${panelLayout} Comparison`,
          cb
        );
        const a = document.createElement("a");
        a.download = buildExportFilename(gState.variable, (pState.plotType as ExportPlotKind) || "flat", pState.destCRS, `panel_${panelLayout}`, "png");
        a.href = sheet.toDataURL("image/png");
        a.click();
      } catch (err) {
        console.error("Multi-panel export failed:", err);
      } finally {
        usePlotStore.setState({ animProg: prevProg });
        gl.setClearColor(origClearColor, origClearAlpha);
        useImageExportStore.setState({ hideAxis: prevHideAxis, hideAxisControls: false });
        invalidate();
      }
    })();
  }, [exportMultiPanelReq]);

  return null;
};

export default ExportCanvas;
