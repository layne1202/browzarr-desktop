"use client";

import { useColormapStore } from "@/stores/ColormapStore";
import { DEFAULT_CENTRAL_LON } from "@/data/geo/projectionPresets";
import { useGlobalStore } from "@/stores/GlobalStore";
import { usePlotStore } from "@/stores/PlotStore";
import { useLanguageStore, type Language } from "@/lib/i18n";
import { resolveMigratedNanColor } from "@/lib/cameraTransitions";

const PREFS_KEY = "browzarr-viz-prefs-v2";
const SCHEMA_VERSION = 5;

export type PersistedPrefs = {
  schemaVersion?: number;
  centralLonVer?: number;
  seamSmoothVer?: number;
  bordersDefaultOnVer?: number;
  ui?: {
    theme?: "dark" | "light";
    language?: Language;
    skippedUpdateVersion?: string | null;
  };
  plot?: {
    plotType?: string;
    useOrtho?: boolean;
    nanColor?: string;
    nanTransparency?: number;
    showBorders?: boolean;
    showCoastlines?: boolean;
    showLakes?: boolean;
    showRivers?: boolean;
    showOceanBasemap?: boolean;
    showLandBasemap?: boolean;
    borderColor?: string;
    borderWidth?: number;
    useBorderTexture?: boolean;
    interpPixels?: boolean;
    smoothSeam180?: boolean;
    smoothSeamWidthDeg?: number;
    maskValue?: number;
    transparency?: number;
    revTransparency?: boolean;
    vOpacityMode?: "linear" | "diverging";
    volumeNanVisible?: boolean;
    depthInterpMode?: "none" | "linear" | "pchip";
    preferredFlatPreset?: string;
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

interface DesktopPrefsBridge {
  loadPrefs?: () => Promise<PersistedPrefs | null>;
  savePrefs?: (payload: PersistedPrefs) => Promise<{ ok: boolean; error?: string }>;
  clearPrefs?: () => Promise<{ ok: boolean; error?: string }>;
}

function getDesktopBridge(): DesktopPrefsBridge | undefined {
  if (typeof window === "undefined") return undefined;
  return (window as any).browzarrDesktop as DesktopPrefsBridge | undefined;
}

let initialized = false;
let suppressSave = false;
let saveTimer: ReturnType<typeof setTimeout> | null = null;
let cachedTheme: "dark" | "light" = "dark";
let loadedThemeListeners = new Set<(theme: "dark" | "light") => void>();
let lastLoadedTheme: "dark" | "light" | null = null;

function isHexColor(v: unknown): v is string {
  return typeof v === "string" && /^#[0-9a-f]{3,8}$/i.test(v.trim());
}

function clampNum(v: unknown, min: number, max: number, fallback: number): number {
  return typeof v === "number" && Number.isFinite(v)
    ? Math.max(min, Math.min(max, v))
    : fallback;
}

function readLocalStoragePrefs(): PersistedPrefs | null {
  if (typeof window === "undefined") return null;
  try {
    const raw = window.localStorage.getItem(PREFS_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

function buildPayload(): PersistedPrefs {
  const p = usePlotStore.getState();
  const c = useColormapStore.getState();
  const g = useGlobalStore.getState();
  const lang = useLanguageStore.getState().language;

  return {
    schemaVersion: SCHEMA_VERSION,
    centralLonVer: 6,
    seamSmoothVer: 2,
    bordersDefaultOnVer: 2,
    ui: {
      theme: cachedTheme,
      language: lang === "en" ? "en" : "zh",
      skippedUpdateVersion: p.skippedUpdateVersion ?? null,
    },
    plot: {
      plotType: p.plotType,
      useOrtho: p.useOrtho,
      nanColor: p.nanColor,
      nanTransparency: p.nanTransparency,
      showBorders: p.showBorders,
      showCoastlines: p.showCoastlines,
      showLakes: p.showLakes,
      showRivers: p.showRivers,
      showOceanBasemap: p.showOceanBasemap,
      showLandBasemap: p.showLandBasemap,
      borderColor: p.borderColor,
      borderWidth: p.borderWidth,
      useBorderTexture: false,
      interpPixels: p.interpPixels,
      smoothSeam180: p.smoothSeam180,
      smoothSeamWidthDeg: p.smoothSeamWidthDeg,
      maskValue: p.maskValue,
      transparency: p.transparency,
      revTransparency: p.revTransparency,
      vOpacityMode: p.vOpacityMode,
      volumeNanVisible: p.volumeNanVisible,
      depthInterpMode: p.depthInterpMode,
      preferredFlatPreset: p.preferredFlatPreset,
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
}

function writePrefsNow() {
  if (typeof window === "undefined" || suppressSave) return;
  const payload = buildPayload();
  const bridge = getDesktopBridge();
  if (bridge?.savePrefs) {
    void bridge.savePrefs(payload).catch(() => {});
  }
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
    writePrefsNow();
  }, 250);
}

/** Register a listener invoked once saved theme is loaded from userData/preferences.json. */
export function onLoadedThemePref(cb: (theme: "dark" | "light") => void): () => void {
  loadedThemeListeners.add(cb);
  if (lastLoadedTheme) cb(lastLoadedTheme);
  return () => {
    loadedThemeListeners.delete(cb);
  };
}

/** Record user theme changes so they persist across random backend ports & app upgrades. */
export function recordThemePref(theme: string | undefined) {
  const norm: "dark" | "light" = theme === "light" ? "light" : "dark";
  if (cachedTheme === norm) return;
  cachedTheme = norm;
  if (initialized) scheduleSave();
}

function applySavedPrefs(saved: PersistedPrefs) {
  suppressSave = true;
  try {
    const schemaVer = typeof saved.schemaVersion === "number" ? saved.schemaVersion : 1;

    if (saved.ui && typeof saved.ui === "object") {
      if (saved.ui.theme === "light" || saved.ui.theme === "dark") {
        cachedTheme = saved.ui.theme;
        lastLoadedTheme = saved.ui.theme;
        loadedThemeListeners.forEach((cb) => cb(saved.ui!.theme!));
      }
      if (saved.ui.language === "zh" || saved.ui.language === "en") {
        useLanguageStore.getState().setLanguage(saved.ui.language);
      }
      if (typeof saved.ui.skippedUpdateVersion === "string" && saved.ui.skippedUpdateVersion.trim()) {
        usePlotStore.setState({ skippedUpdateVersion: saved.ui.skippedUpdateVersion.trim().slice(0, 32) });
      }
    }

    if (saved.plot && typeof saved.plot === "object") {
      const sp = saved.plot;
      usePlotStore.setState({
        // Always open on the clean orthographic globe centered at 130°E
        plotType: "sphere",
        useOrtho: true,
        // Schema v6 migrates default centralLon once to 160°W (-160); preserves user edits afterwards
        centralLon:
          saved.centralLonVer !== 6
            ? DEFAULT_CENTRAL_LON
            : clampNum(sp.centralLon, -180, 180, DEFAULT_CENTRAL_LON),
        // Schema v5 updates default nanColor from #d8dce2 to #EBEAEA (preserves custom user colors)
        nanColor: resolveMigratedNanColor(sp.nanColor, schemaVer),
        ...(typeof sp.nanTransparency === "number" ? { nanTransparency: clampNum(sp.nanTransparency, 0, 1, 0) } : {}),
        showBorders: saved.bordersDefaultOnVer !== 2 ? false : Boolean(sp.showBorders),
        showCoastlines: saved.bordersDefaultOnVer !== 2 ? true : (typeof sp.showCoastlines === "boolean" ? sp.showCoastlines : true),
        showLakes: typeof sp.showLakes === "boolean" ? sp.showLakes : false,
        showRivers: typeof sp.showRivers === "boolean" ? sp.showRivers : false,
        // Schema v4 sets Ocean basemap default OFF (Land stays ON)
        showOceanBasemap: schemaVer < 4 ? false : (typeof sp.showOceanBasemap === "boolean" ? sp.showOceanBasemap : false),
        showLandBasemap: schemaVer < 3 ? true : (typeof sp.showLandBasemap === "boolean" ? sp.showLandBasemap : true),
        ...(isHexColor(sp.borderColor) ? { borderColor: sp.borderColor } : {}),
        ...(typeof sp.borderWidth === "number" ? { borderWidth: clampNum(sp.borderWidth, 0.005, 0.5, 0.05) } : {}),
        useBorderTexture: false,
        ...(typeof sp.interpPixels === "boolean" ? { interpPixels: sp.interpPixels } : {}),
        smoothSeam180: saved.seamSmoothVer !== 2 ? true : (typeof sp.smoothSeam180 === "boolean" ? sp.smoothSeam180 : true),
        smoothSeamWidthDeg: clampNum(sp.smoothSeamWidthDeg, 0.5, 6.0, 2.0),
        ...(typeof sp.maskValue === "number" ? { maskValue: sp.maskValue } : {}),
        ...(typeof sp.transparency === "number" ? { transparency: clampNum(sp.transparency, 0, 1, 0) } : {}),
        ...(typeof sp.revTransparency === "boolean" ? { revTransparency: sp.revTransparency } : {}),
        ...(sp.vOpacityMode === "linear" || sp.vOpacityMode === "diverging" ? { vOpacityMode: sp.vOpacityMode } : {}),
        ...(typeof sp.volumeNanVisible === "boolean" ? { volumeNanVisible: sp.volumeNanVisible } : {}),
        ...(sp.depthInterpMode === "none" || sp.depthInterpMode === "linear" || sp.depthInterpMode === "pchip"
          ? { depthInterpMode: sp.depthInterpMode }
          : {}),
        preferredFlatPreset: typeof sp.preferredFlatPreset === "string" && /^[a-z_]{2,16}$/i.test(sp.preferredFlatPreset)
          ? sp.preferredFlatPreset
          : "eqc",
      });
    }

    if (saved.colormap && typeof saved.colormap === "object") {
      const sc = saved.colormap;
      useColormapStore.setState({
        ...(typeof sc.colormapName === "string" && sc.colormapName !== "Default"
          ? { colormapName: sc.colormapName }
          : {}),
        ...(typeof sc.flipColormap === "boolean" ? { flipColormap: sc.flipColormap } : {}),
        ...(typeof sc.discreteLevels === "number" ? { discreteLevels: clampNum(sc.discreteLevels, 0, 64, 0) } : {}),
        ...(typeof sc.extendArrows === "boolean" ? { extendArrows: sc.extendArrows } : {}),
        ...(isHexColor(sc.bottomLeft) ? { bottomLeft: sc.bottomLeft } : {}),
        ...(isHexColor(sc.topLeft) ? { topLeft: sc.topLeft } : {}),
        ...(isHexColor(sc.bottomRight) ? { bottomRight: sc.bottomRight } : {}),
        ...(typeof sc.resolution === "number" ? { resolution: clampNum(sc.resolution, 2, 16, 4) } : {}),
        ...(typeof sc.mixMode === "number" ? { mixMode: sc.mixMode } : {}),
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

function attachSubscriptions() {
  usePlotStore.subscribe((state, prev) => {
    if (
      state.plotType !== prev.plotType ||
      state.useOrtho !== prev.useOrtho ||
      state.nanColor !== prev.nanColor ||
      state.nanTransparency !== prev.nanTransparency ||
      state.showBorders !== prev.showBorders ||
      state.showCoastlines !== prev.showCoastlines ||
      state.showLakes !== prev.showLakes ||
      state.showRivers !== prev.showRivers ||
      state.showOceanBasemap !== prev.showOceanBasemap ||
      state.showLandBasemap !== prev.showLandBasemap ||
      state.skippedUpdateVersion !== prev.skippedUpdateVersion ||
      state.borderColor !== prev.borderColor ||
      state.borderWidth !== prev.borderWidth ||
      state.interpPixels !== prev.interpPixels ||
      state.smoothSeam180 !== prev.smoothSeam180 ||
      state.smoothSeamWidthDeg !== prev.smoothSeamWidthDeg ||
      state.maskValue !== prev.maskValue ||
      state.transparency !== prev.transparency ||
      state.revTransparency !== prev.revTransparency ||
      state.vOpacityMode !== prev.vOpacityMode ||
      state.volumeNanVisible !== prev.volumeNanVisible ||
      state.depthInterpMode !== prev.depthInterpMode ||
      state.preferredFlatPreset !== prev.preferredFlatPreset ||
      state.centralLon !== prev.centralLon
    ) {
      scheduleSave();
    }
  });
  useColormapStore.subscribe((state, prev) => {
    if (
      state.colormapName !== prev.colormapName ||
      state.flipColormap !== prev.flipColormap ||
      state.discreteLevels !== prev.discreteLevels ||
      state.extendArrows !== prev.extendArrows ||
      state.bottomLeft !== prev.bottomLeft ||
      state.topLeft !== prev.topLeft ||
      state.bottomRight !== prev.bottomRight ||
      state.resolution !== prev.resolution ||
      state.mixMode !== prev.mixMode
    ) {
      scheduleSave();
    }
  });
  useGlobalStore.subscribe((state, prev) => {
    if (state.clampExtremes !== prev.clampExtremes) scheduleSave();
  });
  useLanguageStore.subscribe((state, prev) => {
    if (state.language !== prev.language) scheduleSave();
  });
}

/**
 * Restore saved user preferences (visualization settings, basemaps, theme, language)
 * from Electron `userData/preferences.json` (immune to ephemeral ports & upgrades),
 * falling back to `localStorage` on web builds, and begin auto-saving changes.
 */
export function initPersistedPrefs() {
  if (typeof window === "undefined" || initialized) return;
  initialized = true;

  const bridge = getDesktopBridge();
  if (bridge?.loadPrefs) {
    // Electron desktop: load persistent JSON from userData first, migrate legacy localStorage once if absent
    suppressSave = true;
    void bridge
      .loadPrefs()
      .then((diskPrefs) => {
        const saved = diskPrefs ?? readLocalStoragePrefs();
        if (saved) applySavedPrefs(saved);
        suppressSave = false;
        // Migrate legacy localStorage profile to userData/preferences.json immediately
        if (!diskPrefs && saved) writePrefsNow();
        attachSubscriptions();
      })
      .catch(() => {
        const saved = readLocalStoragePrefs();
        if (saved) applySavedPrefs(saved);
        suppressSave = false;
        attachSubscriptions();
      });
  } else {
    const saved = readLocalStoragePrefs();
    if (saved) applySavedPrefs(saved);
    attachSubscriptions();
  }
}

export function clearPersistedPrefs() {
  if (typeof window === "undefined") return;
  const bridge = getDesktopBridge();
  if (bridge?.clearPrefs) {
    void bridge.clearPrefs().catch(() => {});
  }
  try {
    window.localStorage.removeItem(PREFS_KEY);
  } catch {
    // ignore
  }
}
