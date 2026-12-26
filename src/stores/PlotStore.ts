import { create } from "zustand";
import * as THREE from "three";
import { DEFAULT_CENTRAL_LON, lonToSphereDir } from "@/data/geo/projectionPresets";
import { IDENTITY_CONVERSION, type UnitConversion } from "@/lib/unitConversion";

const [initCamX, initCamY, initCamZ] = lonToSphereDir(DEFAULT_CENTRAL_LON);

type PlotState ={
  plotType: string;
  pointSize: number;
  scalePoints: boolean;
  scaleIntensity: number;
  timeScale: number;
  valueRange: number[];
  xRange: number[];
  yRange: number[];
  zRange: number[];
  quality: number;
  selectTS: boolean;
  animate: boolean;
  resetAnim: boolean;
  animProg: number;
  cOffset: number;
  cScale: number;
  useRayMarch: boolean;
  volumeMode: 'additive' | 'max' | 'min';
  resetCamera: boolean;
  transparency: number;
  revTransparency: boolean;
  nanTransparency: number;
  nanColor: string;
  showBorders:boolean;
  showCoastlines: boolean;
  showLakes: boolean;
  showRivers: boolean;
  showOceanBasemap: boolean;
  showLandBasemap: boolean;
  showFeedbackModal: boolean;
  showShortcutsModal: boolean;
  pendingMultiFiles: string[] | null;
  showUpdateModal: boolean;
  pendingUpdateInfo: Record<string, any> | null;
  skippedUpdateVersion: string | null;
  showAboutModal: boolean;
  profileViewer: { varName: string | null; active: boolean };
  sparseInfo: {
    validPct: number;
    medianValidPct: number;
    totalCount: number;
    validCount: number;
    validCounts: number[];
    peakIdx: number;
    firstValidIdx: number;
    emptyCount: number;
    everValidPct: number;
    everValidCount: number;
    autoSwitched: boolean;
    autoJumped: boolean;
  } | null;
  sparseViewMode: 'slice' | 'composite';
  sparseBoost: boolean;
  borderColor: string;
  lonExtent: [number, number];
  latExtent: [number, number];
  originalExtent: [number, number, number, number];
  lonResolution: number;
  latResolution: number;
  colorIdx: number;
  maxTextureSize: number;
  max3DTextureSize: number;
  vTransferRange: boolean;
  vTransferScale: number;
  vOpacityMode: 'linear' | 'diverging';
  vShowVolume: boolean;
  volumeNanVisible: boolean;
  depthInterpMode: 'none' | 'linear' | 'pchip';
  showSliceX: boolean;
  showSliceY: boolean;
  showSliceZ: boolean;
  sliceXPos: number;
  sliceYPos: number;
  sliceZPos: number;
  showCrossSection: boolean;
  crossSectionAxis: 'x' | 'y' | 'z' | 'transect';
  cameraPreset: { dir: [number, number, number]; up?: [number, number, number]; nonce: number } | null;
  transectMode: boolean;
  transectPoints: { lon: number; lat: number }[];
  showMetaModal: boolean;
  showDiffModal: boolean;
  diffMeta: { labelA: string; labelB: string; op: string; origMin: number; origMax: number; origScaling: number; origColormapName?: string; origFlipColormap?: boolean } | null;
  // Point Probe (Item 1)
  probeInfo: { lon: number; lat: number; value: number | null; unit?: string; dimLabel?: string; basinId: number; x: number; y: number } | null;
  probePinned: boolean;
  // Ocean Analysis Panel, Basins & Temporal Mode (Items 2, 3, 5) + T-S Diagram
  showOceanPanel: boolean;
  oceanPanelTab: 'basins' | 'temporal' | 'qc' | 'ts' | 'box';
  selectedBasinId: number;
  temporalMode: 'raw' | 'climatology' | 'anomaly' | 'detrended' | 'annual' | 'djf' | 'mam' | 'jja' | 'son' | 'trend';
  temporalSigMask: Uint8Array | null;
  origFieldMeta: { minVal: number; maxVal: number; scaling: number; colormapName: string; flipColormap: boolean } | null;
  // Display-layer unit conversion, active file paths, crosshair sync, command palette, analysis tools, vectors
  unitConversion: UnitConversion;
  activeFilePaths: string[];
  multiFileInfo: {
    fileCount: number;
    skippedFiles: string[];
    timeDim: string | null;
    dateStart: string | null;
    dateEnd: string | null;
    yearMin: number | null;
    yearMax: number | null;
    tPerFile: number;
  } | null;
  hoverCoord: { fracX?: number; fracY?: number; fracZ?: number; axis?: 'x' | 'y' | 'z'; label?: string } | null;
  sliceDragLabel: string | null;
  showCommandPalette: boolean;
  showArrayGrid: boolean;
  showSplitCompare: boolean;
  showPythonExportModal: boolean;
  showVectorOverlay: boolean;
  layerBarVisible: boolean;
  vectorMode: 'arrows' | 'streamlines';
  vectorUName: string | null;
  vectorVName: string | null;
  vectorStride: number;
  vectorScale: number;
  vectorColor: string;
  exportBbox: [number, number, number, number] | null;
  exportGridStep: number;
  // 3D Isosurface (Item 11)
  showIsoSurface: boolean;
  isoThreshold: number;
  isoOpacity: number;
  isoColor: string;
  isoUseColormap: boolean;
  sphereResolution: number;
  displacement: number;
  displaceFaces: boolean;
  offsetNegatives: boolean;
  zSlice: [number  , number | null],
  ySlice: [number  , number | null],
  xSlice: [number  , number | null],
  interpPixels: boolean;
  smoothSeam180: boolean;
  smoothSeamWidthDeg: number;
  useOrtho: boolean;
  rotateFlat: boolean;
  fillValue: number | undefined,
  coarsen: boolean, //Seperate from zarr store so dependencies don't update when changing coarsen in a menu
  kernel:{kernelSize:number, kernelDepth:number}
  is360Deg:boolean,
  maskTexture: THREE.Texture | undefined;
  borderTexture: THREE.Texture | undefined;
  useBorderTexture: boolean;
  borderWidth:number;
  maskValue: number;
  cameraPosition: THREE.Vector3;
  camera: THREE.Camera | undefined;
  nativeCRS: string | undefined;
  destCRS: string | undefined;
  preferredFlatPreset: string;
  centralLon: number;
  overRideCamera: boolean; // Prevent Camera from resetting until initial position is set. 
  preProject: boolean;
  colorScale: string | undefined;

  setQuality: (quality: number) => void;
  setTimeScale: (timeScale : number) =>void;
  setValueRange: (valueRange: number[]) => void;
  setXRange: (xRange: number[]) => void;
  setYRange: (yRange: number[]) => void;
  setZRange: (zRange: number[]) => void;
  setPointSize: (pointSize: number) => void;
  setScalePoints: (scalePoints: boolean) => void;
  setScaleIntensity: (scaleIntensity: number) => void;
  setPlotType: (plotType: string) => void;
  setSelectTS: (selectTS: boolean) => void;
  setAnimate: (animate: boolean) => void;
  setResetAnim: (resetAnim: boolean) => void;
  setAnimProg: (animProg: number) => void; 
  setCOffset: (cOffset: number) => void;
  setCScale: (cScale: number) => void;
  setUseRayMarch: (useRayMarch: boolean) => void;
  setVolumeMode: (volumeMode: 'additive' | 'max' | 'min') => void;
  setResetCamera: (resetCamera: boolean) => void;
  setTransparency: (transparency: number) => void;
  setRevTransparency: (revTransparency: boolean) => void;
  setNanTransparency: (nanTraparency: number) => void;
  setNanColor: (nanColor: string) => void;
  setShowBorders: (showBorders: boolean) => void;
  setShowCoastlines: (v: boolean) => void;
  setShowLakes: (v: boolean) => void;
  setShowRivers: (v: boolean) => void;
  setShowOceanBasemap: (v: boolean) => void;
  setShowLandBasemap: (v: boolean) => void;
  setShowFeedbackModal: (v: boolean) => void;
  setShowShortcutsModal: (v: boolean) => void;
  setPendingMultiFiles: (paths: string[] | null) => void;
  setShowUpdateModal: (v: boolean) => void;
  setPendingUpdateInfo: (info: Record<string, any> | null) => void;
  setSkippedUpdateVersion: (ver: string | null) => void;
  setShowAboutModal: (v: boolean) => void;
  setProfileViewer: (v: { varName: string | null; active: boolean }) => void;
  setSparseInfo: (v: PlotState['sparseInfo']) => void;
  setSparseViewMode: (v: 'slice' | 'composite') => void;
  setSparseBoost: (v: boolean) => void;
  setBorderColor: (borderColor: string) => void;
  setLonExtent: (lonExtent: [number, number]) => void;
  setLatExtent: (latExtent: [number, number]) => void;
  setOriginalExtent: (originalExtent: [number, number, number, number]) => void;
  setLonResolution: (lonResolution: number) => void;
  setLatResolution: (latResolution: number) => void;
  incrementColorIdx: () => void;
  getColorIdx: () => number;
  setMaxTextureSize: (maxTextureSize: number) => void;
  setMax3DTextureSize: (max3DTextureSize: number) => void;
  setVTransferRange: (vTransferRange: boolean) => void;
  setVTransferScale: (vTransferScale: number) => void;
  setVOpacityMode: (mode: 'linear' | 'diverging') => void;
  setVShowVolume: (show: boolean) => void;
  setVolumeNanVisible: (visible: boolean) => void;
  setDepthInterpMode: (mode: 'none' | 'linear' | 'pchip') => void;
  setShowSliceX: (show: boolean) => void;
  setShowSliceY: (show: boolean) => void;
  setShowSliceZ: (show: boolean) => void;
  setSliceXPos: (pos: number) => void;
  setSliceYPos: (pos: number) => void;
  setSliceZPos: (pos: number) => void;
  setShowCrossSection: (show: boolean) => void;
  setCrossSectionAxis: (axis: 'x' | 'y' | 'z' | 'transect') => void;
  selectCrossSectionAxis: (axis: 'x' | 'y' | 'z' | 'transect') => void;
  closeCrossSection: () => void;
  setCameraPreset: (dir: [number, number, number], up?: [number, number, number]) => void;
  setTransectMode: (mode: boolean) => void;
  setTransectPoints: (pts: { lon: number; lat: number }[]) => void;
  addTransectPoint: (pt: { lon: number; lat: number }) => void;
  clearTransectPoints: () => void;
  setShowMetaModal: (show: boolean) => void;
  setShowDiffModal: (show: boolean) => void;
  setDiffMeta: (meta: PlotState['diffMeta']) => void;
  setProbeInfo: (info: PlotState['probeInfo']) => void;
  setProbePinned: (pinned: boolean) => void;
  setShowOceanPanel: (show: boolean) => void;
  setOceanPanelTab: (tab: 'basins' | 'temporal' | 'qc' | 'ts' | 'box') => void;
  setSelectedBasinId: (id: number) => void;
  setTemporalMode: (mode: PlotState['temporalMode']) => void;
  setTemporalSigMask: (mask: Uint8Array | null) => void;
  setOrigFieldMeta: (meta: PlotState['origFieldMeta']) => void;
  setUnitConversion: (conv: UnitConversion) => void;
  setActiveFilePaths: (paths: string[]) => void;
  setHoverCoord: (hc: PlotState['hoverCoord']) => void;
  setSliceDragLabel: (lbl: string | null) => void;
  setShowCommandPalette: (show: boolean) => void;
  setShowArrayGrid: (show: boolean) => void;
  setShowSplitCompare: (show: boolean) => void;
  setShowPythonExportModal: (show: boolean) => void;
  setShowVectorOverlay: (show: boolean) => void;
  setVectorMode: (mode: 'arrows' | 'streamlines') => void;
  setVectorUName: (u: string | null) => void;
  setVectorVName: (v: string | null) => void;
  setVectorStride: (s: number) => void;
  setVectorScale: (s: number) => void;
  setVectorColor: (c: string) => void;
  setExportBbox: (bbox: [number, number, number, number] | null) => void;
  setExportGridStep: (step: number) => void;
  setShowIsoSurface: (show: boolean) => void;
  setIsoThreshold: (val: number) => void;
  setIsoOpacity: (val: number) => void;
  setIsoColor: (color: string) => void;
  setIsoUseColormap: (v: boolean) => void;
  resetVolumeDefaults: () => void;
  setSphereResolution: (sphereResolution: number) => void;
  setDisplacement: (displacement: number) => void;
  setDisplaceFaces: (displaceFaces: boolean) => void;
  setOffsetNegatives: (offsetNegatives: boolean) => void;
  setZSlice: (zSlice: [number , number | null]) => void;
  setYSlice: (ySlice: [number , number | null]) => void;
  setXSlice: (xSlice: [number , number | null]) => void;
  setInterpPixels: (interpPixels: boolean) => void;
  setSmoothSeam180: (smoothSeam180: boolean) => void;
  setSmoothSeamWidthDeg: (smoothSeamWidthDeg: number) => void;
  setUseOrtho: (useOrtho: boolean) => void;
  setFillValue: (fillValue: number | undefined) => void;
  setCameraPosition: (cameraPosition: THREE.Vector3) => void;
  setCentralLon: (centralLon: number) => void;
  setPreferredFlatPreset: (presetId: string) => void;
  setColorScale: (colorScale: string | undefined) => void;
}


export const usePlotStore = create<PlotState>((set, get) => ({
  plotType: "sphere", 
  pointSize: 0.1,
  scalePoints: false,
  scaleIntensity: 1,
  quality: 200,
  timeScale: 1,
  valueRange: [0, 1],
  xRange: [-1, 1],
  yRange: [-1, 1],
  zRange: [-1, 1],
  selectTS: false,
  animate: false,
  resetAnim: false,
  animProg: 0,
  cOffset: 0,
  cScale: 1,
  useRayMarch: false,
  volumeMode: 'additive',
  resetCamera: false,
  transparency: 0,
  revTransparency: false,
  nanTransparency: 0,
  nanColor: "#d8dce2",
  showBorders: false,
  showCoastlines: true,
  showLakes: false,
  showRivers: false,
  showOceanBasemap: false,
  showLandBasemap: true,
  showFeedbackModal: false,
  showShortcutsModal: false,
  pendingMultiFiles: null,
  showUpdateModal: false,
  pendingUpdateInfo: null,
  skippedUpdateVersion: null,
  showAboutModal: false,
  profileViewer: { varName: null, active: false },
  sparseInfo: null,
  sparseViewMode: 'slice',
  sparseBoost: false,
  borderColor: "#333333",
  lonExtent: [-180, 180],
  latExtent: [-90, 90],
  originalExtent: [-180, 180, -90, 90],
  lonResolution: 1,
  latResolution: 1,
  colorIdx: 0,
  maxTextureSize: 2048,
  max3DTextureSize: 2048,
  vTransferRange: false,
  vTransferScale: 1,
  vOpacityMode: 'linear',
  vShowVolume: true,
  volumeNanVisible: false,
  depthInterpMode: 'pchip',
  showSliceX: false,
  showSliceY: false,
  showSliceZ: false,
  sliceXPos: 0.5,
  sliceYPos: 0.5,
  sliceZPos: 0.5,
  showCrossSection: false,
  crossSectionAxis: 'y',
  cameraPreset: null,
  transectMode: false,
  transectPoints: [],
  showMetaModal: false,
  showDiffModal: false,
  diffMeta: null,
  probeInfo: null,
  probePinned: false,
  showOceanPanel: false,
  oceanPanelTab: 'basins',
  selectedBasinId: 0,
  temporalMode: 'raw',
  temporalSigMask: null,
  origFieldMeta: null,
  showIsoSurface: false,
  isoThreshold: 60,
  isoOpacity: 0.72,
  isoColor: '#38bdf8',
  isoUseColormap: true,
  sphereResolution: 10,
  displacement: 0,
  displaceFaces: false,
  offsetNegatives: true,
  zSlice: [0, null], // Need these so changing the slices for zarr fetch doesn't update plot
  ySlice: [0, null],
  xSlice: [0, null],
  interpPixels: false,
  smoothSeam180: true,
  smoothSeamWidthDeg: 2.0,
  useOrtho: true,
  rotateFlat: false,
  fillValue: undefined, // This is the value for masking out. 
  coarsen: false,
  kernel:{kernelDepth:1, kernelSize:1},
  is360Deg:false,
  maskTexture:undefined,
  borderTexture: undefined,
  useBorderTexture: false,
  maskValue: 0, // This value is for which feature to mask. Not what value to mask out. 
  borderWidth: 0.05,
  cameraPosition: new THREE.Vector3(initCamX * 2.68, initCamY * 2.68, initCamZ * 2.68),
  camera: undefined,
  nativeCRS: undefined,
  destCRS: undefined,
  preferredFlatPreset: 'eqc',
  centralLon: DEFAULT_CENTRAL_LON,
  overRideCamera: false,
  preProject : false, // reproject data on dataloader before 'show' is true;
  colorScale: undefined,
  unitConversion: IDENTITY_CONVERSION,
  activeFilePaths: [],
  multiFileInfo: null,
  hoverCoord: null,
  sliceDragLabel: null,
  showCommandPalette: false,
  showArrayGrid: false,
  showSplitCompare: false,
  showPythonExportModal: false,
  showVectorOverlay: false,
  layerBarVisible: false,
  vectorMode: 'arrows',
  vectorUName: null,
  vectorVName: null,
  vectorStride: 6,
  vectorScale: 1.0,
  vectorColor: '#111827',
  exportBbox: null,
  exportGridStep: 30,

  setVTransferRange: (vTransferRange) => set({ vTransferRange }),
  setVTransferScale: (vTransferScale) => set({ vTransferScale }),
  setVOpacityMode: (vOpacityMode) => set({ vOpacityMode }),
  setVShowVolume: (vShowVolume) => set({ vShowVolume }),
  setVolumeNanVisible: (volumeNanVisible) => set({ volumeNanVisible }),
  setDepthInterpMode: (depthInterpMode) => set({ depthInterpMode }),
  setShowSliceX: (showSliceX) => set({ showSliceX }),
  setShowSliceY: (showSliceY) => set({ showSliceY }),
  setShowSliceZ: (showSliceZ) => set({ showSliceZ }),
  setSliceXPos: (sliceXPos) => set({ sliceXPos }),
  setSliceYPos: (sliceYPos) => set({ sliceYPos }),
  setSliceZPos: (sliceZPos) => set({ sliceZPos }),
  setShowCrossSection: (showCrossSection) => set({ showCrossSection }),
  setCrossSectionAxis: (crossSectionAxis) => set({ crossSectionAxis }),
  selectCrossSectionAxis: (axis) => set({
    crossSectionAxis: axis,
    showSliceX: axis === 'x',
    showSliceY: axis === 'y',
    showSliceZ: axis === 'z',
    ...(axis !== 'transect' ? { transectMode: false } : {}),
  }),
  closeCrossSection: () => set({
    showCrossSection: false,
    showSliceX: false,
    showSliceY: false,
    showSliceZ: false,
    transectMode: false,
    hoverCoord: null,
    sliceDragLabel: null,
  }),
  setCameraPreset: (dir, up) => set((s) => ({ cameraPreset: { dir, up, nonce: (s.cameraPreset?.nonce ?? 0) + 1 } })),
  setTransectMode: (transectMode) => set({ transectMode }),
  setTransectPoints: (transectPoints) => set({ transectPoints }),
  addTransectPoint: (pt) => set((s) => {
    const next = s.transectPoints.length >= 2 ? [pt] : [...s.transectPoints, pt];
    return {
      transectPoints: next,
      ...(next.length === 2
        ? {
            showCrossSection: true,
            crossSectionAxis: 'transect' as const,
            transectMode: false,
            showSliceX: false,
            showSliceY: false,
            showSliceZ: false,
          }
        : {}),
    };
  }),
  clearTransectPoints: () => set({ transectPoints: [], transectMode: false }),
  setShowMetaModal: (showMetaModal) => set({ showMetaModal }),
  setShowDiffModal: (showDiffModal) => set({ showDiffModal }),
  setDiffMeta: (diffMeta) => set({ diffMeta }),
  setProbeInfo: (probeInfo) => set({ probeInfo }),
  setProbePinned: (probePinned) => set({ probePinned }),
  setShowOceanPanel: (showOceanPanel) => set({ showOceanPanel }),
  setOceanPanelTab: (oceanPanelTab) => set({ oceanPanelTab }),
  setSelectedBasinId: (selectedBasinId) => set({ selectedBasinId }),
  setTemporalMode: (temporalMode) => set({ temporalMode }),
  setTemporalSigMask: (temporalSigMask) => set({ temporalSigMask }),
  setOrigFieldMeta: (origFieldMeta) => set({ origFieldMeta }),
  setUnitConversion: (unitConversion) => set({ unitConversion }),
  setActiveFilePaths: (activeFilePaths) => set({ activeFilePaths }),
  setHoverCoord: (hoverCoord) => set({ hoverCoord }),
  setSliceDragLabel: (sliceDragLabel) => set({ sliceDragLabel }),
  setShowCommandPalette: (showCommandPalette) => set({ showCommandPalette }),
  setShowArrayGrid: (showArrayGrid) => set({ showArrayGrid }),
  setShowSplitCompare: (showSplitCompare) => set({ showSplitCompare }),
  setShowPythonExportModal: (showPythonExportModal) => set({ showPythonExportModal }),
  setShowVectorOverlay: (showVectorOverlay) => set({ showVectorOverlay }),
  setVectorMode: (vectorMode) => set({ vectorMode }),
  setVectorUName: (vectorUName) => set({ vectorUName }),
  setVectorVName: (vectorVName) => set({ vectorVName }),
  setVectorStride: (vectorStride) => set({ vectorStride }),
  setVectorScale: (vectorScale) => set({ vectorScale }),
  setVectorColor: (vectorColor) => set({ vectorColor }),
  setExportBbox: (exportBbox) => set({ exportBbox }),
  setExportGridStep: (exportGridStep) => set({ exportGridStep }),
  setShowIsoSurface: (showIsoSurface) => set({ showIsoSurface }),
  setIsoThreshold: (isoThreshold) => set({ isoThreshold }),
  setIsoOpacity: (isoOpacity) => set({ isoOpacity }),
  setIsoColor: (isoColor) => set({ isoColor }),
  setIsoUseColormap: (isoUseColormap) => set({ isoUseColormap }),
  resetVolumeDefaults: () => set((s) => ({
    xRange: [-1, 1],
    yRange: [-1, 1],
    zRange: [-1, 1],
    valueRange: [0, 1],
    vShowVolume: true,
    volumeNanVisible: false,
    vOpacityMode: 'linear',
    vTransferRange: false,
    vTransferScale: 1,
    transparency: 0,
    revTransparency: false,
    showSliceX: false,
    showSliceY: false,
    showSliceZ: false,
    sliceXPos: 0.5,
    sliceYPos: 0.5,
    sliceZPos: 0.5,
    showCrossSection: false,
    crossSectionAxis: 'y',
    transectMode: false,
    transectPoints: [],
    selectTS: false,
    showIsoSurface: false,
    cScale: 1,
    cOffset: 0,
    resetCamera: !s.resetCamera,
  })),
  setQuality: (quality) => set({ quality }),
  setTimeScale: (timeScale) => set({ timeScale }),
  setValueRange: (valueRange) => set({ valueRange }),
  setXRange: (xRange) => set({ xRange }),
  setYRange: (yRange) => set({ yRange }),
  setZRange: (zRange) => set({ zRange }),
  setPointSize: (pointSize) => set({ pointSize }),
  setScalePoints: (scalePoints) => set({ scalePoints }),
  setScaleIntensity: (scaleIntensity) => set({ scaleIntensity }),
  setPlotType: (plotType) => set({ plotType }),
  setSelectTS: (selectTS) => set({ selectTS }),
  setAnimate: (animate) => set({ animate }),
  setResetAnim: (resetAnim) => set({ resetAnim }),
  setAnimProg: (animProg) => set({ animProg }),
  setCOffset: (cOffset) => set({ cOffset }),
  setCScale: (cScale) => set({ cScale }),
  setUseRayMarch: (useRayMarch) => set({ useRayMarch }),
  setVolumeMode: (volumeMode) => set({ volumeMode }),
  setResetCamera: (resetCamera) => set({ resetCamera }),
  setTransparency: (transparency) => set({ transparency}),
  setRevTransparency: (revTransparency) => set({ revTransparency }),
  setNanTransparency: (nanTransparency) => set({ nanTransparency }),
  setNanColor: (nanColor) => set({ nanColor }),
  setShowBorders: (showBorders) => set({ showBorders }),
  setShowCoastlines: (showCoastlines) => set({ showCoastlines }),
  setShowLakes: (showLakes) => set({ showLakes }),
  setShowRivers: (showRivers) => set({ showRivers }),
  setShowOceanBasemap: (showOceanBasemap) => set({ showOceanBasemap }),
  setShowLandBasemap: (showLandBasemap) => set({ showLandBasemap }),
  setShowFeedbackModal: (showFeedbackModal) => set({ showFeedbackModal }),
  setShowShortcutsModal: (showShortcutsModal) => set({ showShortcutsModal }),
  setPendingMultiFiles: (pendingMultiFiles) => set({ pendingMultiFiles }),
  setShowUpdateModal: (showUpdateModal) => set({ showUpdateModal }),
  setPendingUpdateInfo: (pendingUpdateInfo) => set({ pendingUpdateInfo }),
  setSkippedUpdateVersion: (skippedUpdateVersion) => set({ skippedUpdateVersion }),
  setShowAboutModal: (showAboutModal) => set({ showAboutModal }),
  setProfileViewer: (profileViewer) => set({ profileViewer }),
  setSparseInfo: (sparseInfo) => set({ sparseInfo }),
  setSparseViewMode: (sparseViewMode) => set({ sparseViewMode }),
  setSparseBoost: (sparseBoost) => set({ sparseBoost }),
  setBorderColor: (borderColor) => set({ borderColor }),
  setLonExtent: (lonExtent) => set({ lonExtent }),
  setLatExtent: (latExtent) => set({ latExtent }),
  setOriginalExtent: (originalExtent) => set({ originalExtent }),
  setLonResolution: (lonResolution) => set({ lonResolution }),
  setLatResolution: (latResolution) => set({ latResolution }),
  incrementColorIdx: () => set(state => ({ 
    colorIdx: (state.colorIdx + 1) % 10 
  })),
  getColorIdx: () => get().colorIdx,
  setMaxTextureSize: (maxTextureSize) => set({ maxTextureSize }),
  setMax3DTextureSize: (max3DTextureSize) => set({ max3DTextureSize }),
  setSphereResolution: (sphereResolution) => set({ sphereResolution }),
  setDisplacement: (displacement) => set({ displacement }),
  setDisplaceFaces: (displaceFaces) => set({ displaceFaces }),
  setOffsetNegatives: (offsetNegatives) => set({ offsetNegatives  }),
  setZSlice: (zSlice) => set({ zSlice }),
  setYSlice: (ySlice) => set({ ySlice }),
  setXSlice: (xSlice) => set({ xSlice }),
  setInterpPixels: (interpPixels) => set({ interpPixels }),
  setSmoothSeam180: (smoothSeam180) => set({ smoothSeam180 }),
  setSmoothSeamWidthDeg: (smoothSeamWidthDeg) => set({ smoothSeamWidthDeg }),
  setUseOrtho: (useOrtho) => set({ useOrtho }),
  setFillValue: (fillValue) => set({ fillValue }),
  setCameraPosition: (cameraPosition) => set({ cameraPosition }),
  setCentralLon: (centralLon) => set({ centralLon }),
  setPreferredFlatPreset: (preferredFlatPreset) => set({ preferredFlatPreset }),
  setColorScale: (colorScale) => set({ colorScale })
}))