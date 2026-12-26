import { create } from "zustand";
import * as THREE from "three";
import type { ExportBackdrop } from "@/lib/figureExport";

type ImageExportState = {
  exportImg: boolean;
  enableExport: boolean;
  backdrop: ExportBackdrop;
  includeBackground: boolean;
  includeColorbar: boolean;
  includeAxis: boolean;
  includeTitle: boolean;
  doubleSize: boolean;
  exportScale: 1 | 2 | 3;
  exportSvgReq: number;
  exportPdfReq: number;
  exportMultiPanelReq: number;
  multiPanelLayout: "1x3" | "2x2";
  includeWatermark: boolean;
  includeSubtitle: boolean;
  subtitle: string | undefined;
  includeGraticule: boolean;
  cbarLoc: string;
  cbarNum: number;
  useCustomRes: boolean;
  customRes: [number, number];
  hideAxisControls: boolean;
  hideAxis: boolean;
  exportAxisColor: string | null;
  mainTitle: string | undefined;
  cbarLabels: string[];
  cbarUnits: string[];
  animate: boolean;
  frames: number;
  frameRate: number;
  orbit: boolean;
  orbitDeg: number;
  orbitDir: boolean;
  pingpong: boolean;
  useTime: boolean;
  timeRate: number;
  loopTime: boolean;
  keyFrameEditor: boolean;
  keyFrames: Map<number, any> | undefined;
  previewKeyFrames: boolean;
  preview: boolean;
  cameraRef: React.RefObject<THREE.Camera | null> | null;
  currentFrame: number;
  previewExtent: boolean;
  exportOnLoad: boolean;

  ExportImg: () => void;
  EnableExport: () => void;
  setBackdrop: (backdrop: ExportBackdrop) => void;
  setIncludeBackground: (includeBackground: boolean) => void;
  setIncludeColorbar: (includeColorbar: boolean) => void;
  setIncludeAxis: (includeAxis: boolean) => void;
  setIncludeTitle: (includeTitle: boolean) => void;
  getIncludeAxis: () => boolean;
  setDoubleSize: (doubleSize: boolean) => void;
  setExportScale: (scale: 1 | 2 | 3) => void;
  triggerExportSvg: () => void;
  triggerExportPdf: () => void;
  triggerExportMultiPanel: (layout: "1x3" | "2x2") => void;
  setIncludeWatermark: (v: boolean) => void;
  setIncludeSubtitle: (v: boolean) => void;
  setSubtitle: (v: string | undefined) => void;
  setIncludeGraticule: (v: boolean) => void;
  setCbarLoc: (cbarLoc: string) => void;
  getCbarLoc: () => string;
  setCbarNum: (cbarNum: number) => void;
  getCbarNum: () => number;
  setUseCustomRes: (useCustomRes: boolean) => void;
  setCustomRes: (customRes: [number, number]) => void;
  getCustomRes: () => [number, number];
  setHideAxisControls: (hideAxisControls: boolean) => void;
  getHideAxisControls: () => boolean;
  setHideAxis: (hideAxis: boolean) => void;
  setMainTitle: (mainTitle: string | undefined) => void;
  setCbarLabels: (cbarLabels: string[]) => void;
  setCbarUnits: (cbarUnits: string[]) => void;
  setAnimate: (animate: boolean) => void;
  setFrames: (frames: number) => void;
  setFrameRate: (frameRate: number) => void;
  setOrbit: (orbit: boolean) => void;
  setOrbitDeg: (orbitDeg: number) => void;
  flipOrbitDir: () => void;
  setPingpong: (pingpong: boolean) => void;
  setUseTime: (useTime: boolean) => void;
  setTimeRate: (timeRate: number) => void;
  setLoopTime: (loopTime: boolean) => void;
  setKeyFrameEditor: (keyFrameEditor: boolean) => void;
  addKeyFrame: (frame: number, keyFrame: Record<number, any>) => void;
  removeKeyFrame: (frame: number) => void;
  setPreview: (preview: boolean) => void;
  PreviewKeyFrames: () => void;
  setCameraRef: (ref: React.RefObject<THREE.Camera | null>) => void;
  setCurrentFrame: (currentFrame: number) => void;
  setPreviewExtent: (previewExtent: boolean) => void;
};

export const useImageExportStore = create<ImageExportState>((set, get) => ({
  exportImg: false,
  enableExport: false,
  backdrop: "paper",
  includeBackground: true,
  includeColorbar: true,
  includeTitle: true,
  doubleSize: true,
  exportScale: 2,
  exportSvgReq: 0,
  exportPdfReq: 0,
  exportMultiPanelReq: 0,
  multiPanelLayout: "2x2",
  includeWatermark: false,
  includeSubtitle: true,
  subtitle: undefined,
  includeGraticule: true,
  cbarLoc: "bottom",
  cbarNum: 6,
  useCustomRes: false,
  customRes: [2400, 1500],
  includeAxis: true,
  hideAxisControls: false,
  hideAxis: false,
  exportAxisColor: null,
  mainTitle: undefined,
  cbarLabels: [],
  cbarUnits: [],
  animate: false,
  frames: 60,
  frameRate: 12,
  orbit: false,
  orbitDeg: 360,
  orbitDir: false,
  pingpong: false,
  useTime: false,
  timeRate: 12,
  loopTime: false,
  keyFrameEditor: false,
  keyFrames: undefined,
  previewKeyFrames: false,
  preview: true,
  currentFrame: 1,
  cameraRef: null,
  previewExtent: false,
  exportOnLoad: false,

  setCameraRef: (ref) => set({ cameraRef: ref }),
  ExportImg: () => set({ exportImg: !get().exportImg }),
  EnableExport: () => set({ enableExport: true }),
  setBackdrop: (backdrop) => set({ backdrop, includeBackground: backdrop !== "transparent" }),
  setIncludeBackground: (includeBackground) =>
    set((s) => ({
      includeBackground,
      backdrop: includeBackground ? (s.backdrop === "transparent" ? "paper" : s.backdrop) : "transparent",
    })),
  setIncludeColorbar: (includeColorbar) => set({ includeColorbar }),
  setDoubleSize: (doubleSize) => set({ doubleSize, exportScale: doubleSize ? 2 : 1 }),
  setExportScale: (exportScale) => set({ exportScale, doubleSize: exportScale >= 2 }),
  triggerExportSvg: () => set((s) => ({ exportSvgReq: s.exportSvgReq + 1 })),
  triggerExportPdf: () => set((s) => ({ exportPdfReq: s.exportPdfReq + 1 })),
  triggerExportMultiPanel: (layout) =>
    set((s) => ({ multiPanelLayout: layout, exportMultiPanelReq: s.exportMultiPanelReq + 1 })),
  setIncludeWatermark: (includeWatermark) => set({ includeWatermark }),
  setIncludeSubtitle: (includeSubtitle) => set({ includeSubtitle }),
  setSubtitle: (subtitle) => set({ subtitle }),
  setIncludeGraticule: (includeGraticule) => set({ includeGraticule }),
  setIncludeTitle: (includeTitle) => set({ includeTitle }),
  setCbarLoc: (cbarLoc) => set({ cbarLoc }),
  getCbarLoc: () => get().cbarLoc,
  setCbarNum: (cbarNum) => set({ cbarNum }),
  getCbarNum: () => get().cbarNum,
  setUseCustomRes: (useCustomRes) => set({ useCustomRes }),
  setCustomRes: (customRes) => set({ customRes }),
  getCustomRes: () => get().customRes,
  setIncludeAxis: (includeAxis) => set({ includeAxis }),
  getIncludeAxis: () => get().includeAxis,
  setHideAxisControls: (hideAxisControls) => set({ hideAxisControls }),
  getHideAxisControls: () => get().hideAxisControls,
  setHideAxis: (hideAxis) => set({ hideAxis }),
  setMainTitle: (mainTitle) => set({ mainTitle }),
  setCbarLabels: (cbarLabels) => set({ cbarLabels }),
  setCbarUnits: (cbarUnits) => set({ cbarUnits }),
  setAnimate: (animate) => set({ animate }),
  setFrames: (frames) => set({ frames }),
  setFrameRate: (frameRate) => set({ frameRate }),
  setOrbit: (orbit) => set({ orbit }),
  setOrbitDeg: (orbitDeg) => set({ orbitDeg }),
  flipOrbitDir: () => set({ orbitDir: !get().orbitDir }),
  setPingpong: (pingpong) => set({ pingpong }),
  setUseTime: (useTime) => set({ useTime }),
  setTimeRate: (timeRate) => set({ timeRate }),
  setLoopTime: (loopTime) => set({ loopTime }),
  setKeyFrameEditor: (keyFrameEditor) => set({ keyFrameEditor }),
  addKeyFrame: (frame: number, value: Record<string, any>) => {
    const currentKeyFrames = get().keyFrames || new Map();
    const newKeyFrames = new Map(currentKeyFrames);
    newKeyFrames.set(frame, value);
    set({ keyFrames: newKeyFrames });
  },
  removeKeyFrame: (frame: number) => {
    const currentKeyFrames = get().keyFrames || new Map();
    const newKeyFrames = new Map(currentKeyFrames);
    newKeyFrames.delete(frame);
    set({ keyFrames: newKeyFrames });
  },
  setPreview: (preview) => set({ preview }),
  PreviewKeyFrames: () => set({ previewKeyFrames: !get().previewKeyFrames }),
  setCurrentFrame: (currentFrame) => set({ currentFrame }),
  setPreviewExtent: (previewExtent) => set({ previewExtent }),
}));
