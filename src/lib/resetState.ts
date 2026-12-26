import { usePlotStore } from "@/stores/PlotStore";
import { useGlobalStore } from "@/stores/GlobalStore";
import { useAnalysisStore } from "@/stores/AnalysisStore";
import { useColormapStore } from "@/stores/ColormapStore";
import { safeInvalidate } from "@/lib/safeInvalidate";
import { createDataTexture } from "@/gpu/textures";
import { reproject, resetProjection } from "@/gpu/textures/ProjectionTexture";
import { DEFAULT_CENTRAL_LON, DEFAULT_NATIVE_CRS, PROJECTION_PRESETS } from "@/data/geo/projectionPresets";
import { IDENTITY_CONVERSION } from "@/lib/unitConversion";
import { getAxisIndices } from "@/hooks/useAxisIndices";
import { consumeSavedSparseSlice } from "@/lib/sparseComposite";

/**
 * Fully restores the current plot to its clean initial viewing state:
 * - Resets camera orientation/zoom (via `resetCamera` toggle) and `centralLon` (0° default)
 * - Closes cross-section panel and resets active axis
 * - Hides and recenters all 3D orthogonal slice planes (X/Y/Z)
 * - Clears A→B transect selection mode, endpoints, timeseries pick mode, and all picked time-series lines/curves
 * - Restores volume clip bounds, opacity/transfer defaults, and visibility
 * - Resets colorbar stretch, displacement, flat rotation, and pauses animation
 * - Closes open metadata/diff modals
 * - Exits dual-file diff overlay (restoring original data texture & scales)
 * - Resets map reprojection back to native lon/lat if a custom CRS is active
 */
export function performFullReset(): void {
  const plot = usePlotStore.getState();
  const analysis = useAnalysisStore.getState();
  const hadDestCRS = Boolean(plot.destCRS);
  const diffMeta = plot.diffMeta;
  const origFieldMeta = plot.origFieldMeta;
  const wasSparseComposite = plot.sparseViewMode === "composite";
  const savedSparseSlice = wasSparseComposite ? consumeSavedSparseSlice() : null;
  const hadAnalysisOverlay = Boolean(diffMeta) || Boolean(origFieldMeta) || analysis.analysisMode || wasSparseComposite;

  usePlotStore.setState({
    // Cross-sections & slices
    showCrossSection: false,
    crossSectionAxis: "y",
    showSliceX: false,
    showSliceY: false,
    showSliceZ: false,
    sliceXPos: 0.5,
    sliceYPos: 0.5,
    sliceZPos: 0.5,
    ...(wasSparseComposite ? { sparseViewMode: "slice" as const } : {}),
    // Transect & timeseries picking
    transectMode: false,
    transectPoints: [],
    selectTS: false,
    colorIdx: 0,
    animProg: wasSparseComposite ? (savedSparseSlice?.animProg ?? 0) : 0,
    // Volume clip ranges & transfer defaults
    xRange: [-1, 1],
    yRange: [-1, 1],
    zRange: [-1, 1],
    valueRange: [0, 1],
    vShowVolume: true,
    volumeNanVisible: false,
    vOpacityMode: "linear",
    vTransferRange: false,
    vTransferScale: 1,
    transparency: 0,
    revTransparency: false,
    // Colorbar stretch, deformation, flat rotation & animation
    cScale: 1,
    cOffset: 0,
    displacement: 0,
    displaceFaces: false,
    rotateFlat: false,
    animate: false,
    // Modals, probe, ocean panel, isosurface & diff state
    showMetaModal: false,
    showDiffModal: false,
    showOceanPanel: false,
    probePinned: false,
    probeInfo: null,
    selectedBasinId: 0,
    temporalMode: "raw",
    temporalSigMask: null,
    origFieldMeta: null,
    showIsoSurface: false,
    diffMeta: null,
    // Clear unit conversion, crosshair, gizmo drag badge, vectors & export crop
    unitConversion: IDENTITY_CONVERSION,
    hoverCoord: null,
    sliceDragLabel: null,
    showVectorOverlay: false,
    exportBbox: null,
    // Default country borders OFF, coastlines ON, Plan A Sphere basemaps ON & trigger smooth smart-focus camera reset
    showBorders: false,
    showCoastlines: true,
    showOceanBasemap: false,
    showLandBasemap: true,
    overRideCamera: false,
    resetCamera: !plot.resetCamera,
  });

  // Clear all picked 3D time-series/profile columns, surface dots, and bottom 1D curves
  useGlobalStore.setState({
    timeSeries: {},
    dimCoords: {},
  });

  if (hadAnalysisOverlay) {
    useAnalysisStore.setState({
      analysisMode: false,
      analysisArray: new Uint8Array(1),
      analysisInfo: { operation: undefined, kernelOp: undefined } as any,
    });
    if (origFieldMeta) {
      const restoredShape = (wasSparseComposite && savedSparseSlice?.shape) ? savedSparseSlice.shape : useGlobalStore.getState().dataShape;
      const isEffectivelyFlat = restoredShape.length === 2 || (restoredShape.length === 3 && restoredShape.includes(1));
      useGlobalStore.setState({
        ...(wasSparseComposite && savedSparseSlice?.shape ? { isFlat: isEffectivelyFlat, dataShape: restoredShape } : {}),
        valueScales: [{ minVal: origFieldMeta.minVal, maxVal: origFieldMeta.maxVal }],
        scalingFactors: [origFieldMeta.scaling],
      });
      const cm = useColormapStore.getState();
      cm.setFlipColormap(origFieldMeta.flipColormap);
      cm.setColormapName(origFieldMeta.colormapName);
    } else if (diffMeta) {
      const restoredShape = (wasSparseComposite && savedSparseSlice?.shape) ? savedSparseSlice.shape : useGlobalStore.getState().dataShape;
      const isEffectivelyFlat = restoredShape.length === 2 || (restoredShape.length === 3 && restoredShape.includes(1));
      useGlobalStore.setState({
        ...(wasSparseComposite && savedSparseSlice?.shape ? { isFlat: isEffectivelyFlat, dataShape: restoredShape } : {}),
        valueScales: [{ minVal: diffMeta.origMin, maxVal: diffMeta.origMax }],
        scalingFactors: [diffMeta.origScaling],
      });
      if (diffMeta.origColormapName) {
        const cm = useColormapStore.getState();
        cm.setFlipColormap(Boolean(diffMeta.origFlipColormap));
        cm.setColormapName(diffMeta.origColormapName);
      }
    } else if (wasSparseComposite && savedSparseSlice) {
      const restoredShape = savedSparseSlice.shape ?? useGlobalStore.getState().dataShape;
      const isEffectivelyFlat = restoredShape.length === 2 || (restoredShape.length === 3 && restoredShape.includes(1));
      useGlobalStore.setState({
        isFlat: isEffectivelyFlat,
        dataShape: restoredShape,
        ...(savedSparseSlice.scales ? { valueScales: savedSparseSlice.scales } : {}),
      });
    }
    try {
      createDataTexture();
    } catch {
      // Ignore if dataset is not currently loaded
    }
  }

  if (hadDestCRS) {
    try {
      const g = useGlobalStore.getState();
      const { xIdx } = getAxisIndices();
      const xArr = g.dimArrays[xIdx];
      const lonSpan = xArr?.length >= 2 ? Math.abs(Number(xArr[xArr.length - 1]) - Number(xArr[0])) : 0;
      const isGlobalGeo = g.borderCompatible && (plot.is360Deg || lonSpan >= 350);
      if (plot.plotType === "flat" && isGlobalGeo) {
        const prefId = plot.preferredFlatPreset || "eqc";
        if (prefId === "native") {
          resetProjection();
        } else {
          const preset = PROJECTION_PRESETS.find((pr) => pr.id === prefId) ?? PROJECTION_PRESETS.find((pr) => pr.id === "eqc");
          const lon0 = Number.isFinite(plot.centralLon) ? plot.centralLon : DEFAULT_CENTRAL_LON;
          const projStr = preset ? preset.buildProj(lon0) : `+proj=eqc +lon_0=${lon0} +datum=WGS84 +units=m +no_defs`;
          usePlotStore.setState({
            nativeCRS: DEFAULT_NATIVE_CRS,
            destCRS: projStr,
          });
          reproject(540);
        }
      } else {
        resetProjection();
      }
    } catch {
      // Ignore if projection reset isn't applicable
    }
  }

  safeInvalidate();
}

export type ToolModeTarget = "series" | "section" | "ocean" | "vector" | "modal";

/**
 * Cleanly dismisses competing panels, slice planes, picking modes, and modals
 * before activating a tool so the canvas stays uncluttered and single-focus.
 */
export function prepareCleanToolMode(target: ToolModeTarget): void {
  const plot = usePlotStore.getState();

  const baseCleanup: Record<string, any> = {
    showCommandPalette: false,
    showArrayGrid: false,
    showSplitCompare: false,
    showPythonExportModal: false,
    showMetaModal: false,
    showDiffModal: false,
    hoverCoord: null,
    sliceDragLabel: null,
    probePinned: false,
    animate: false,
    rotateFlat: false,
  };

  if (target !== "ocean") {
    baseCleanup.showOceanPanel = false;
  }
  if (target !== "section") {
    baseCleanup.showCrossSection = false;
    baseCleanup.showSliceX = false;
    baseCleanup.showSliceY = false;
    baseCleanup.showSliceZ = false;
    baseCleanup.transectMode = false;
  }
  if (target !== "series") {
    baseCleanup.selectTS = false;
  }
  if (target !== "vector") {
    baseCleanup.showVectorOverlay = false;
  }

  if (target === "series") {
    // Reset clutter & smoothly re-center view before entering 1D series / profile picking
    baseCleanup.showBorders = false;
    baseCleanup.showCoastlines = true;
    baseCleanup.centralLon = plot.centralLon;
    baseCleanup.resetCamera = !plot.resetCamera;
    baseCleanup.transectPoints = [];
  } else if (target === "section") {
    // Clear old picked vertical tubes so the 3D volume cross-section stays crisp
    useGlobalStore.setState({ timeSeries: {}, dimCoords: {} });
  }

  if (target !== "modal") {
    useAnalysisStore.getState().setShowAnalysisPanel(false);
  }
  usePlotStore.setState(baseCleanup);
  safeInvalidate();
}
