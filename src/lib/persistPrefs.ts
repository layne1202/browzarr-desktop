"use client";

import { useColormapStore } from "@/stores/ColormapStore";
import { useGlobalStore } from "@/stores/GlobalStore";
import { usePlotStore } from "@/stores/PlotStore";

const PREFS_KEY = "browzarr-viz-prefs-v2";

type PersistedPrefs = {
  centralLonVer?: number;
  seamSmoothVer?: number;
  bordersDefaultOffVer?: number;
  plot?: {
    plotType?: string;
    useOrtho?: boolean;
    nanColor?: string;
    nanTransparency?: number;
    showBorders?: boolean;
    borderColor?: string;
    borderWidth?: number;
    useBorderTexture?: boolean;
    interpPixels?: boolean;
    smoothSeam180?: boolean;
    smoothSeamWidthDeg?: number;
    maskValue?: number;
    transparency?: number;
    revTransparency?: boolean;
    vOpacityMode?: 'linear' | 'diverging';
    volumeNanVisible?: boolean;
    depthInterpMode?: 'none' | 'linear' | 'pchip';
    centralLon?: number;
  };
  colormap?: {
    colormapName?: string;
    flipColormap?: boolean;
    discreteLevels?: number;
    extendArrows?: boolean;
    bottomLeft?: string;
    topLeft?: string;
    bottomRight?: string;
    resolution?: number;
    mixMode?: number;
  };
  global?: {
    clampExtremes?: boolean;
  };
};

let initialized = false;
let suppressSave = false;
let saveTimer: ReturnType<typeof setTimeout> | null = null;

function readPrefs(): PersistedPrefs | null {
  if (typeof window === "undefined") return null;
  try {
    const raw = window.localStorage.getItem(PREFS_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === "object" ? parsed : null;
  } catch {
    return null;
  }
}

function writePrefs() {
  if (typeof window === "undefined" || suppressSave) return;
  const p = usePlotStore.getState();
  const c = useColormapStore.getState();
  const g = useGlobalStore.getState();

  const payload: PersistedPrefs = {
    centralLonVer: 3,
    seamSmoothVer: 2,
    bordersDefaultOffVer: 1,
    plot: {
      plotType: p.plotType,
      useOrtho: p.useOrtho,
      nanColor: p.nanColor,
      nanTransparency: p.nanTransparency,
      showBorders: p.showBorders,
      borderColor: p.borderColor,
      borderWidth: p.borderWidth,
      useBorderTexture: p.useBorderTexture,
      interpPixels: p.interpPixels,
      smoothSeam180: p.smoothSeam180,
      smoothSeamWidthDeg: p.smoothSeamWidthDeg,
      maskValue: p.maskValue,
      transparency: p.transparency,
      revTransparency: p.revTransparency,
      vOpacityMode: p.vOpacityMode,
      volumeNanVisible: p.volumeNanVisible,
      depthInterpMode: p.depthInterpMode,
      centralLon: p.centralLon,
    },
    colormap: {
      colormapName: c.colormapName && c.colormapName !== "Default" ? c.colormapName : "Spectral",
      flipColormap: c.flipColormap,
      discreteLevels: c.discreteLevels,
      extendArrows: c.extendArrows,
      bottomLeft: c.bottomLeft,
      topLeft: c.topLeft,
      bottomRight: c.bottomRight,
      resolution: c.resolution,
      mixMode: c.mixMode,
    },
    global: {
      clampExtremes: g.clampExtremes,
    },
  };

  try {
    window.localStorage.setItem(PREFS_KEY, JSON.stringify(payload));
  } catch {
    // ignore quota/private-mode errors
  }
}

function scheduleSave() {
  if (suppressSave) return;
  if (saveTimer) clearTimeout(saveTimer);
  saveTimer = setTimeout(() => {
    saveTimer = null;
    writePrefs();
  }, 300);
}

/**
 * Restore saved visualization preferences (colormap, NaN color/opacity, borders,
 * plot type, projection, masking, interpolation) and start auto-saving changes.
 * Safe to call multiple times; subscriptions are registered once.
 */
export function initPersistedPrefs() {
  if (typeof window === "undefined" || initialized) return;
  initialized = true;

  const saved = readPrefs();
  if (saved) {
    suppressSave = true;
    try {
      if (saved.plot && typeof saved.plot === "object") {
        usePlotStore.setState({
          // Always open in Sphere globe view with perspective camera & smooth arrival rotation
          plotType: "sphere",
          useOrtho: false,
          ...(typeof saved.plot.nanColor === "string" ? { nanColor: saved.plot.nanColor } : {}),
          ...(typeof saved.plot.nanTransparency === "number" ? { nanTransparency: saved.plot.nanTransparency } : {}),
          ...(typeof saved.plot.showBorders === "boolean"
            ? {
                // One-time migration: default borders OFF for clean scientific ocean framing
                showBorders: saved.bordersDefaultOffVer !== 1 ? false : saved.plot.showBorders,
              }
            : { showBorders: false }),
          ...(typeof saved.plot.borderColor === "string" ? { borderColor: saved.plot.borderColor } : {}),
          ...(typeof saved.plot.borderWidth === "number" ? { borderWidth: saved.plot.borderWidth } : {}),
          ...(typeof saved.plot.useBorderTexture === "boolean" ? { useBorderTexture: saved.plot.useBorderTexture } : {}),
          ...(typeof saved.plot.interpPixels === "boolean" ? { interpPixels: saved.plot.interpPixels } : {}),
          ...(typeof saved.plot.smoothSeam180 === "boolean"
            ? {
                // One-time migration: enable 180° seam smoothing by default for existing profiles
                smoothSeam180: saved.seamSmoothVer !== 2 ? true : saved.plot.smoothSeam180,
              }
            : { smoothSeam180: true }),
          ...(typeof saved.plot.smoothSeamWidthDeg === "number" && Number.isFinite(saved.plot.smoothSeamWidthDeg)
            ? { smoothSeamWidthDeg: Math.max(0.5, Math.min(6.0, saved.plot.smoothSeamWidthDeg)) }
            : {}),
          ...(typeof saved.plot.maskValue === "number" ? { maskValue: saved.plot.maskValue } : {}),
          ...(typeof saved.plot.transparency === "number" ? { transparency: saved.plot.transparency } : {}),
          ...(typeof saved.plot.revTransparency === "boolean" ? { revTransparency: saved.plot.revTransparency } : {}),
          ...(saved.plot.vOpacityMode === "linear" || saved.plot.vOpacityMode === "diverging" ? { vOpacityMode: saved.plot.vOpacityMode } : {}),
          ...(typeof saved.plot.volumeNanVisible === "boolean" ? { volumeNanVisible: saved.plot.volumeNanVisible } : {}),
          ...(saved.plot.depthInterpMode === "none" || saved.plot.depthInterpMode === "linear" || saved.plot.depthInterpMode === "pchip"
            ? { depthInterpMode: saved.plot.depthInterpMode }
            : {}),
          ...(typeof saved.plot.centralLon === "number" && Number.isFinite(saved.plot.centralLon)
            ? {
                // One-time migration to new default 160°E central meridian
                centralLon:
                  saved.centralLonVer !== 3 && (saved.plot.centralLon === 150 || saved.plot.centralLon === -150)
                    ? 160
                    : saved.plot.centralLon,
              }
            : { centralLon: 160 }),
        });
      }
      if (saved.colormap && typeof saved.colormap === "object") {
        useColormapStore.setState({
          ...(typeof saved.colormap.colormapName === "string" && saved.colormap.colormapName !== "Default"
            ? { colormapName: saved.colormap.colormapName }
            : {}),
          ...(typeof saved.colormap.flipColormap === "boolean" ? { flipColormap: saved.colormap.flipColormap } : {}),
          ...(typeof saved.colormap.discreteLevels === "number" ? { discreteLevels: saved.colormap.discreteLevels } : {}),
          ...(typeof saved.colormap.extendArrows === "boolean" ? { extendArrows: saved.colormap.extendArrows } : {}),
          ...(typeof saved.colormap.bottomLeft === "string" ? { bottomLeft: saved.colormap.bottomLeft } : {}),
          ...(typeof saved.colormap.topLeft === "string" ? { topLeft: saved.colormap.topLeft } : {}),
          ...(typeof saved.colormap.bottomRight === "string" ? { bottomRight: saved.colormap.bottomRight } : {}),
          ...(typeof saved.colormap.resolution === "number" ? { resolution: saved.colormap.resolution } : {}),
          ...(typeof saved.colormap.mixMode === "number" ? { mixMode: saved.colormap.mixMode } : {}),
        });
        useColormapStore.getState().initializeColormap();
      }
      if (saved.global && typeof saved.global === "object") {
        useGlobalStore.setState({
          ...(typeof saved.global.clampExtremes === "boolean" ? { clampExtremes: saved.global.clampExtremes } : {}),
        });
      }
    } finally {
      suppressSave = false;
    }
  }

  // Subscribe to store updates (debounced write)
  usePlotStore.subscribe(() => scheduleSave());
  useColormapStore.subscribe(() => scheduleSave());
  useGlobalStore.subscribe((state, prev) => {
    if (state.clampExtremes !== prev.clampExtremes) scheduleSave();
  });
}

export function clearPersistedPrefs() {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.removeItem(PREFS_KEY);
  } catch {
    // ignore
  }
}
