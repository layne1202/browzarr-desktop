import { OrbitControls } from '@react-three/drei';
import React, { useMemo, useRef, useEffect } from 'react';
import * as THREE from 'three/webgpu';
import { PointCloud, DataCube, FlatMap, Sphere, CountryBorders, AxisLines, SphereBlocks, FlatBlocks, KeyFramePreviewer } from '@/components/plots';
import { Canvas, useThree } from '@react-three/fiber';
import { ArrayToTexture, createDataTexture } from '@/gpu/textures';
import { useAnalysisStore } from '@/stores/AnalysisStore';
import { useColormapStore } from '@/stores/ColormapStore';
import { useGlobalStore } from '@/stores/GlobalStore';
import { usePlotStore } from '@/stores/PlotStore';
import { useImageExportStore } from '@/stores/ImageExportStore';
import { useShallow } from 'zustand/shallow';
import { Navbar, Colorbar, ExportExtent, ShaderEditor, KeyFrames, AxisBars } from '../ui';
import { overLayTunnel } from '@/components/elements/InfoViewer';
import { OrbitControls as OrbitControlsImpl } from 'three-stdlib';
import ExportCanvas from '@/components/elements/ExportCanvas';
import { CrossSectionPanel } from '@/components/elements/CrossSectionPanel';
import { PointProbe } from '@/components/elements/PointProbe';
import { LayerBar } from '@/components/elements/LayerBar';
import { OceanAnalysisPanel } from '@/components/elements/OceanAnalysisPanel';
import { MetadataModal } from '@/components/elements/MetadataModal';
import { DiffModal } from '@/components/elements/DiffModal';
import { SparsePointsOverlay } from '@/components/plots/SparsePointsOverlay';
import { CommandPalette } from '@/components/elements/CommandPalette';
import { ArrayGridModal } from '@/components/elements/ArrayGridModal';
import { SplitCompareModal } from '@/components/elements/SplitCompareModal';
import { PythonExportModal } from '@/components/elements/PythonExportModal';
import { VectorPanel } from '@/components/elements/VectorPanel';
import { VectorOverlay } from '@/components/plots/VectorOverlay';
import { TransectLineOverlay } from '@/components/plots/TransectLineOverlay';
import { Starfield, prewarmStarfield } from '@/components/plots/Starfield';
import AnalysisOptions from '@/components/layout/MainPanel/AnalysisOptions';
import { createDataTexture as reloadDataTex } from '@/gpu/textures';
import { useAxisIndices, useDataFetcher } from '@/hooks';
import { getAxisIndices } from '@/hooks/useAxisIndices';
import { reproject } from '@/gpu/textures/ProjectionTexture';
import { GetCurrentArray } from '@/lib/helpers';
import * as u from '@/gpu/tsl/utils/uniforms'
import { useT } from '@/lib/i18n';
import { getSeriesAxisCapability } from '@/lib/axisOrientation';
import { findAdjacentValidSlice, setSparseViewModeAsync } from '@/lib/sparseComposite';
import { markRendererReady, safeInvalidate as invalidate } from '@/lib/safeInvalidate';

import { DEFAULT_CENTRAL_LON, DEFAULT_NATIVE_CRS, PROJECTION_PRESETS, computeSphereFocus, lonLatToSphereDir } from '@/data/geo/projectionPresets';
import { computeAdaptiveResetMetrics, lerpLogScale } from '@/lib/cameraTransitions';

const SliceDragBadge = () => {
  const lbl = usePlotStore(s => s.sliceDragLabel);
  if (!lbl) return null;
  return (
    <div className="fixed top-[124px] left-1/2 -translate-x-1/2 z-[75] px-3 py-1 rounded-full bg-popover text-popover-foreground border border-primary/40 shadow-lg text-xs font-mono tabular-nums pointer-events-none">
      {lbl}
    </div>
  );
};

const SparseNoticeBadge = () => {
  const { t } = useT();
  const zh = t.plot === '绘图';
  const sparseInfo = usePlotStore(s => s.sparseInfo);
  const sparseViewMode = usePlotStore(s => s.sparseViewMode);
  const sparseBoost = usePlotStore(s => s.sparseBoost);
  const setSparseBoost = usePlotStore(s => s.setSparseBoost);
  const animProg = usePlotStore(s => s.animProg);
  const setAnimProg = usePlotStore(s => s.setAnimProg);
  const plotType = usePlotStore(s => s.plotType);
  if (!sparseInfo) return null;

  const nz = sparseInfo.validCounts.length;
  const maxIdx = Math.max(0, nz - 1);
  const curIdx = Math.max(0, Math.min(maxIdx, Math.round(animProg * maxIdx)));
  const curValid = sparseInfo.validCounts[curIdx] ?? sparseInfo.validCount;
  const curPct = sparseInfo.totalCount > 0 ? (curValid / sparseInfo.totalCount) * 100 : sparseInfo.validPct;
  const isEmpty = sparseViewMode === 'slice' && curValid === 0;
  const prevValid = nz > 1 ? findAdjacentValidSlice(sparseInfo.validCounts, curIdx, -1) : null;
  const nextValid = nz > 1 ? findAdjacentValidSlice(sparseInfo.validCounts, curIdx, 1) : null;
  const jumpTo = (idx: number | null) => {
    if (idx === null || maxIdx <= 0) return;
    usePlotStore.setState({ animate: false });
    setAnimProg(idx / maxIdx);
    invalidate();
  };

  return (
    <div className="fixed top-[88px] left-1/2 -translate-x-1/2 z-[64] flex flex-wrap items-center justify-center gap-1.5 rounded-full border border-sky-500/35 bg-popover/92 backdrop-blur-xl px-2.5 py-1 text-[11px] font-medium text-popover-foreground shadow-md max-w-[calc(100vw-160px)]">
      <span className={`size-2 rounded-full shrink-0 ${isEmpty ? 'bg-amber-400' : 'bg-sky-400'}`} />
      {sparseViewMode === 'composite' ? (
        <span className="tabular-nums whitespace-nowrap">
          {zh
            ? `全期合成 · ${sparseInfo.everValidCount.toLocaleString()} 格 (${sparseInfo.everValidPct.toFixed(1)}%)`
            : `Composite · ${sparseInfo.everValidCount.toLocaleString()} cells (${sparseInfo.everValidPct.toFixed(1)}%)`}
        </span>
      ) : (
        <span className="tabular-nums whitespace-nowrap">
          {isEmpty
            ? (zh ? '此月无观测 (0%)' : 'Empty month (0%)')
            : (zh
              ? `稀疏观测 ${curValid.toLocaleString()} 格 (${curPct.toFixed(2)}%)`
              : `Sparse ${curValid.toLocaleString()} cells (${curPct.toFixed(2)}%)`)}
        </span>
      )}

      {nz > 1 && (
        <div className="inline-flex items-center rounded-full bg-muted/70 p-0.5 ml-0.5">
          <button
            type="button"
            onClick={() => setSparseViewModeAsync('slice')}
            className={`px-2 py-0.5 rounded-full text-[10.5px] cursor-pointer transition-colors ${
              sparseViewMode === 'slice' ? 'bg-background text-foreground shadow-sm font-semibold' : 'text-muted-foreground hover:text-foreground'
            }`}
          >
            {zh ? '单月' : 'Slice'}
          </button>
          <button
            type="button"
            onClick={() => setSparseViewModeAsync('composite')}
            className={`px-2 py-0.5 rounded-full text-[10.5px] cursor-pointer transition-colors ${
              sparseViewMode === 'composite' ? 'bg-sky-500/20 text-sky-700 dark:text-sky-300 font-semibold' : 'text-muted-foreground hover:text-foreground'
            }`}
          >
            {zh ? '全期合成' : 'Composite'}
          </button>
        </div>
      )}

      {sparseViewMode === 'slice' && nz > 1 && (
        <div className="inline-flex items-center gap-0.5">
          <button
            type="button"
            disabled={prevValid === null}
            onClick={() => jumpTo(prevValid)}
            title={zh ? '跳到上一个有效观测月' : 'Previous non-empty month'}
            className="h-5 px-1.5 rounded-full bg-muted/60 hover:bg-muted disabled:opacity-30 text-[10px] cursor-pointer"
          >
            ◀
          </button>
          <button
            type="button"
            disabled={curIdx === sparseInfo.peakIdx}
            onClick={() => jumpTo(sparseInfo.peakIdx)}
            title={zh ? '跳到观测覆盖最多的月份' : 'Jump to peak coverage month'}
            className="h-5 px-2 rounded-full bg-muted/60 hover:bg-muted disabled:opacity-35 text-[10px] cursor-pointer whitespace-nowrap"
          >
            {zh ? '峰值月' : 'Peak'}
          </button>
          <button
            type="button"
            disabled={nextValid === null}
            onClick={() => jumpTo(nextValid)}
            title={zh ? '跳到下一个有效观测月' : 'Next non-empty month'}
            className="h-5 px-1.5 rounded-full bg-muted/60 hover:bg-muted disabled:opacity-30 text-[10px] cursor-pointer"
          >
            ▶
          </button>
        </div>
      )}

      {sparseViewMode === 'slice' && !isEmpty && plotType === 'flat' && (
        <button
          type="button"
          onClick={() => setSparseBoost(!sparseBoost)}
          className={`px-2 py-0.5 rounded-full text-[10.5px] font-semibold cursor-pointer transition-colors whitespace-nowrap ${
            sparseBoost
              ? 'bg-sky-500/20 text-sky-700 dark:text-sky-300 border border-sky-500/40 dark:border-sky-400/40'
              : 'bg-muted/70 text-muted-foreground hover:text-foreground border border-border/60'
          }`}
        >
          {sparseBoost ? (zh ? '点位增强' : 'Boost ON') : (zh ? '原始像元' : 'Raw Cells')}
        </button>
      )}
    </div>
  );
};

const TransectNotice = () =>{
  const { t } = useT()
  const zh = t.plot === '绘图'
  const selectTS = usePlotStore(s => s.selectTS)
  const transectMode = usePlotStore(s => s.transectMode)
  const transectPts = usePlotStore(s => s.transectPoints)
  const { dataShape, isFlat, dimNames, dimUnits, zMeta, variable } = useGlobalStore(useShallow(s => ({
    dataShape: s.dataShape, isFlat: s.isFlat, dimNames: s.dimNames, dimUnits: s.dimUnits, zMeta: s.zMeta, variable: s.variable
  })))
  const { zIdx } = useAxisIndices()
  const cap = getSeriesAxisCapability({
    dataShape, isFlat, zDimName: dimNames[zIdx], zDimUnit: dimUnits[zIdx], zAxisIdx: zIdx, zMeta, variable,
  })
  const tsNotice = cap.seriesKind === 'profile'
    ? (zh ? '垂直廓线选点模式：点击提取随深度变化廓线（非时间序列）' : 'Depth Profile Mode: click to sample vertical profile (no time series)')
    : (zh ? '时间序列选点模式：点击提取随时间变化曲线' : 'Time Series Mode: click to sample time series')
  return (
    <>
    {selectTS && cap.canPlotAny1DSeries && <div className="transect-notice">{tsNotice}</div>}
    {transectMode && (
      <div className="transect-notice" style={{ background: 'rgba(14,165,233,0.92)' }}>
        {transectPts.length === 0
          ? (zh ? '任意断面选点：点击起点 A（Esc 取消）' : 'Transect Mode: click start point A (Esc to cancel)')
          : (zh ? '任意断面选点：点击终点 B（Esc 取消）' : 'Transect Mode: click end point B (Esc to cancel)')}
      </div>
    )}
    </>
  )
}

const DiffBadge = () => {
  const { t } = useT()
  const zh = t.plot === '绘图'
  const diffMeta = usePlotStore(s => s.diffMeta)
  if (!diffMeta) return null
  const handleExit = async () => {
    usePlotStore.setState({ diffMeta: null, cScale: 1, cOffset: 0 })
    useAnalysisStore.setState({ analysisMode: false, analysisArray: new Uint8Array(1) })
    useGlobalStore.setState({
      valueScales: [{ minVal: diffMeta.origMin, maxVal: diffMeta.origMax }],
      scalingFactors: [diffMeta.origScaling],
    })
    if (diffMeta.origColormapName) {
      const cm = useColormapStore.getState()
      cm.setFlipColormap(Boolean(diffMeta.origFlipColormap))
      cm.setColormapName(diffMeta.origColormapName)
    }
    await reloadDataTex()
  }
  return (
    <div className="fixed top-14 right-20 z-[65] flex items-center gap-2 rounded-full bg-popover/90 text-popover-foreground border border-primary/40 backdrop-blur-xl px-3.5 py-1.5 text-xs font-medium shadow-lg">
      <span className="w-2 h-2 rounded-full bg-primary shrink-0" />
      <span>{zh ? `对比模式：${diffMeta.op} (${diffMeta.labelA} vs ${diffMeta.labelB})` : `Diff: ${diffMeta.op} (${diffMeta.labelA} vs ${diffMeta.labelB})`}</span>
      <button type="button" className="ml-1 px-2 py-0.5 rounded-full bg-secondary hover:bg-accent text-secondary-foreground cursor-pointer font-semibold text-[11px] transition-colors" onClick={handleExit}>
        {zh ? '退出' : 'Exit'}
      </button>
    </div>
  )
}
const FLAT_FRUSTUM_SIZE = 50;

function computeSphereRatio(viewportH: number): number {
  const safeH = Math.max(viewportH, 300);
  // Keep generous top/bottom clearance so the globe (incl. atmospheric halo)
  // never overlaps the Colorbar or bottom LayerBar playback controls.
  return Math.max(0.48, Math.min(0.75, (safeH - 228) / safeH));
}

function computeSphereDistance(viewportH: number, fovDeg = 50): number {
  const ratio = computeSphereRatio(viewportH);
  const tanHalfFov = Math.tan(THREE.MathUtils.degToRad(fovDeg / 2));
  const tanTheta = ratio * tanHalfFov;
  return Math.sqrt(1 / (tanTheta * tanTheta) + 1);
}

function computeFlatOrthoZoom(aspect: number, mapW: number, mapH: number): number {
  const safeW = Math.max(mapW, 0.1);
  const safeH = Math.max(mapH, 0.1);
  // Leave generous clearance for colorbar, X-axis ticks/label, bottom LayerBar & sidebars
  const zoomW = (FLAT_FRUSTUM_SIZE * aspect) / (safeW / 0.58);
  const zoomH = FLAT_FRUSTUM_SIZE / (safeH / 0.50);
  return Math.max(10, Math.min(zoomW, zoomH));
}

function computeFlatPerspDistance(aspect: number, mapW: number, mapH: number, fovDeg = 50): number {
  const tanHalfFov = Math.tan(THREE.MathUtils.degToRad(fovDeg / 2));
  const distH = (mapH / 0.54) / (2 * tanHalfFov);
  const distW = (mapW / 0.62) / (2 * tanHalfFov * Math.max(aspect, 0.1));
  return Math.max(2.0, distH, distW);
}

function computeSphereOrthoZoom(viewportH: number): number {
  return (FLAT_FRUSTUM_SIZE * computeSphereRatio(viewportH)) / 2.0;
}

const Orbiter = ({isFlat} : {isFlat  : boolean}) =>{
  const {resetCamera, useOrtho, displaceFaces, cameraPosition, overRideCamera, plotType, centralLon, cameraPreset, lonExtent, latExtent} = usePlotStore(useShallow(s => ({
    resetCamera: s.resetCamera, useOrtho: s.useOrtho, displaceFaces: s.displaceFaces,
    cameraPosition: s.cameraPosition, overRideCamera: s.overRideCamera, plotType: s.plotType,
    centralLon: s.centralLon, cameraPreset: s.cameraPreset, lonExtent: s.lonExtent, latExtent: s.latExtent
  })))
  const { shape, plotOn, borderCompatible } = useGlobalStore(useShallow(s => ({
    shape: s.shape, plotOn: s.plotOn, borderCompatible: s.borderCompatible
  })))
  const getSphereFocus = () =>
    computeSphereFocus({
      borderCompatible,
      lonExtent,
      latExtent,
      defaultCentralLon: centralLon,
      fullGlobeDist: computeSphereDistance(size.height),
    });
  const setCameraRef = useImageExportStore(s => s.setCameraRef)
  const orbitRef = useRef<OrbitControlsImpl | null>(null)
  const hasMounted = useRef(false);
  const cameraRef = useRef<THREE.Camera | null>(null)
  const animCancelRef = useRef<number | null>(null)
  const spherePanRef = useRef<{ x: number; y: number }>({ x: 0, y: 0 })
  const {set, camera, size, gl} = useThree()

  const applySpherePan = (cam: THREE.Camera | null, px: number, py: number) => {
    if (!cam) return;
    const c = cam as THREE.PerspectiveCamera | THREE.OrthographicCamera;
    const w = Math.max(size.width, 1);
    const h = Math.max(size.height, 1);
    if (Math.abs(px) < 0.05 && Math.abs(py) < 0.05) {
      if (c.view?.enabled) c.clearViewOffset();
    } else {
      c.setViewOffset(w, h, -px, -py, w, h);
    }
    c.updateProjectionMatrix();
  };

  const computeVolumeDistance = () => {
    // Adaptive distance based on bounding box + viewport aspect so right ticks stay clear of toolbar at 1280x800
    const vz = Math.max(shape.z || 2, 2);
    const radius = Math.hypot(shape.x || 2, shape.y || 1, vz) * 0.56;
    const aspect = size.width / Math.max(size.height, 1);
    const vFov = THREE.MathUtils.degToRad(50);
    const hFov = 2 * Math.atan(Math.tan(vFov / 2) * aspect);
    const minHalf = Math.min(vFov, hFov) / 2;
    return Math.max(4.6, (radius / Math.sin(minHalf)) * 1.18);
  };

  const getTargetOrthoZoom = () => {
    const aspect = size.width / Math.max(size.height, 1);
    const mapH = shape.x > 0 ? 2 * (shape.y / shape.x) : 1;
    if (plotType === 'flat' || isFlat) return computeFlatOrthoZoom(aspect, 2, mapH);
    if (plotType === 'sphere') {
      const f = getSphereFocus();
      return computeSphereOrthoZoom(size.height) * f.orthoZoomMult;
    }
    const radius = Math.hypot(shape.x || 2, shape.y || 1, shape.z || 2);
    return Math.max(6, Math.min(16, (FLAT_FRUSTUM_SIZE * 0.62) / Math.max(radius, 2)));
  };
  const getTargetPerspDistance = () => {
    const aspect = size.width / Math.max(size.height, 1);
    const mapH = shape.x > 0 ? 2 * (shape.y / shape.x) : 1;
    if (plotType === 'sphere') return getSphereFocus().perspDist;
    if (plotType === 'flat' || isFlat) return computeFlatPerspDistance(aspect, 2, mapH);
    return computeVolumeDistance();
  };

  // Smooth luxury S-curve easing (gentle launch + long velvety feather-stop deceleration)
  const easeCinema = (t: number) => {
    // Blend gentle ease-in ramp (first 15%) with silky quartic ease-out tail
    const p = Math.max(0, Math.min(1, t));
    return p < 0.5
      ? 4 * p * p * p
      : 1 - Math.pow(-2 * p + 2, 3) / 2;
  };
  const easeSilkOut = (t: number) => {
    const p = Math.max(0, Math.min(1, t));
    // Soft quadratic onset into smooth cubic-quartic tail (never feels shoved!)
    return 1 - Math.pow(1 - p, 2.8) * (1 - p * 0.25 * (1 - p));
  };
  const slerpDir = (a: THREE.Vector3, b: THREE.Vector3, t: number): THREE.Vector3 => {
    const na = a.clone().normalize();
    const nb = b.clone().normalize();
    const dot = Math.max(-1, Math.min(1, na.dot(nb)));
    if (dot > 0.9995) return na.lerp(nb, t).normalize();
    // Antipodal guard: sweep smoothly horizontally (along equator) instead of wobbling over the pole
    if (dot < -0.999) {
      let axis = new THREE.Vector3(0, 1, 0).cross(na);
      if (axis.lengthSq() < 1e-4) axis = new THREE.Vector3(1, 0, 0).cross(na);
      axis.normalize();
      return na.clone().applyAxisAngle(axis, Math.PI * t).normalize();
    }
    const theta = Math.acos(dot);
    const sinTheta = Math.sin(theta);
    if (sinTheta < 1e-5) return na.lerp(nb, t).normalize();
    const wA = Math.sin((1 - t) * theta) / sinTheta;
    const wB = Math.sin(t * theta) / sinTheta;
    return new THREE.Vector3(
      na.x * wA + nb.x * wB,
      na.y * wA + nb.y * wB,
      na.z * wA + nb.z * wB
    ).normalize();
  };

  // Frame-hitch-proof animation driver: absorbs shader-compile stalls completely
  // and keeps frame deltas silky <= 33.3ms so Sphere reveals never stutter or skip.
  const runCameraTimeline = (duration: number, onFrame: (rawT: number) => void, skipWarmup = false) => {
    if (animCancelRef.current !== null) {
      cancelAnimationFrame(animCancelRef.current);
      animCancelRef.current = null;
    }
    let elapsed = 0;
    let lastTime = 0;
    let warmupFrames = skipWarmup ? 0 : 3;
    const controls = orbitRef.current;
    const prevDamping = controls?.enableDamping ?? true;
    if (controls) controls.enableDamping = false;
    onFrame(0);

    const restoreDamping = () => {
      if (orbitRef.current) orbitRef.current.enableDamping = prevDamping;
    };

    const step = (time: number) => {
      if (warmupFrames > 0) {
        warmupFrames--;
        lastTime = time;
        onFrame(0);
        animCancelRef.current = requestAnimationFrame(step);
        return;
      }
      const rawDt = lastTime > 0 ? Math.max(0, time - lastTime) : 16.67;
      lastTime = time;
      if (skipWarmup) {
        // In-place Reset (shaders already compiled): track real wall-clock elapsed time
        // so the glide ALWAYS completes on schedule even on heavy grids / lower FPS.
        elapsed = Math.min(duration, elapsed + Math.min(rawDt, 250));
      } else {
        // First-mount reveal: absorb one-off GPU shader-compile stalls (>120ms)
        if (rawDt > 120) {
          animCancelRef.current = requestAnimationFrame(step);
          return;
        }
        elapsed = Math.min(duration, elapsed + Math.min(rawDt, 33.34));
      }
      const rawT = duration > 0 ? elapsed / duration : 1;
      onFrame(rawT);
      if (rawT < 1) {
        animCancelRef.current = requestAnimationFrame(step);
      } else {
        animCancelRef.current = null;
        restoreDamping();
      }
    };
    animCancelRef.current = requestAnimationFrame(step);
  };

  // Smooth great-circle camera orbit animation for AxisBars / Basin / Preset buttons
  const startCameraAnim = (endDir: THREE.Vector3, endUp: THREE.Vector3, duration = 1100) => {
    const controls = orbitRef.current;
    const cam = cameraRef.current ?? controls?.object;
    if (!controls || !cam) return;
    const startPos = cam.position.clone();
    const startDist = Math.max(startPos.length(), 0.001);
    const startDir = startPos.clone().divideScalar(startDist);
    const endDirN = endDir.clone().normalize();
    const startTarget = controls.target.clone();
    const endTarget = new THREE.Vector3(0, 0, 0);
    const startUp = cam.up.clone();
    const startZoom = (cam as THREE.OrthographicCamera).zoom ?? getTargetOrthoZoom();

    runCameraTimeline(duration, (rawT) => {
      const t = easeCinema(rawT);
      const endDistNow = useOrtho ? 10 : getTargetPerspDistance();
      const targetZoomNow = getTargetOrthoZoom();
      const dir = slerpDir(startDir, endDirN, t);
      const dist = THREE.MathUtils.lerp(startDist, endDistNow, t);
      cam.position.copy(dir.multiplyScalar(dist));
      controls.target.lerpVectors(startTarget, endTarget, t);
      cam.up.lerpVectors(startUp, endUp, t);
      if (cam.up.lengthSq() < 1e-8) cam.up.set(0, 1, 0);
      else cam.up.normalize();
      if (useOrtho) {
        (cam as THREE.OrthographicCamera).zoom = THREE.MathUtils.lerp(startZoom, targetZoomNow, t);
        (cam as THREE.OrthographicCamera).updateProjectionMatrix();
      }
      controls.update();
      invalidate();
    });
  };

  // Cancel any in-progress reset animation immediately if user drags/zooms
  useEffect(() => {
    const controls = orbitRef.current;
    if (!controls) return;
    const onStart = () => {
      if (animCancelRef.current !== null) {
        cancelAnimationFrame(animCancelRef.current);
        animCancelRef.current = null;
      }
      controls.enableDamping = true;
    };
    controls.addEventListener('start', onStart);
    return () => { controls.removeEventListener('start', onStart); };
  }, []);

  // Sphere globe arrival:
  // - Global data: majestic 2.6s ~165° orbital glide settling at (centralLon, 0°)
  // - Regional / Polar / Antimeridian data: graceful 2.2s ~88° sweep zooming smoothly onto true data center
  const startSphereRevealAnim = (fallbackLon: number) => {
    const controls = orbitRef.current;
    const cam = cameraRef.current ?? controls?.object;
    if (!controls || !cam) return;
    const focus = computeSphereFocus({
      borderCompatible,
      lonExtent,
      latExtent,
      defaultCentralLon: fallbackLon,
      fullGlobeDist: computeSphereDistance(size.height),
    });
    const fullDist = computeSphereDistance(size.height);
    const startLon = focus.centerLon - focus.revealSweepDeg;
    const startLat = focus.isGlobal
      ? 21
      : Math.max(-68, Math.min(68, focus.centerLat + (focus.centerLat >= 0 ? -12 : 12)));
    const endLat = focus.centerLat;
    const startDist = useOrtho ? 10 : Math.max(fullDist * 1.18, focus.perspDist * 1.48);
    const initEndZoom = computeSphereOrthoZoom(size.height) * focus.orthoZoomMult;
    const startZoom = initEndZoom / (focus.isGlobal ? 1.38 : 1.55);
    const startUp = new THREE.Vector3(0, 1, 0);
    const endUp = new THREE.Vector3(0, 1, 0);
    const startPanX = spherePanRef.current.x;
    const startPanY = spherePanRef.current.y;

    runCameraTimeline(focus.revealDurationMs, (rawT) => {
      const t = easeCinema(rawT);
      const tZoom = easeSilkOut(rawT);
      const endDistNow = useOrtho ? 10 : focus.perspDist;
      const endZoomNow = computeSphereOrthoZoom(size.height) * focus.orthoZoomMult;
      const lon = THREE.MathUtils.lerp(startLon, focus.centerLon, t);
      const lat = THREE.MathUtils.lerp(startLat, endLat, t);
      const [dx, dy, dz] = lonLatToSphereDir(lon, lat);
      const dir = new THREE.Vector3(dx, dy, dz).normalize();
      const dist = THREE.MathUtils.lerp(startDist, endDistNow, tZoom);
      cam.position.copy(dir.multiplyScalar(dist));
      cam.up.lerpVectors(startUp, endUp, t);
      if (cam.up.lengthSq() < 1e-8) cam.up.set(0, 1, 0);
      else cam.up.normalize();
      controls.target.set(0, 0, 0);
      if (useOrtho) {
        (cam as THREE.OrthographicCamera).zoom = THREE.MathUtils.lerp(startZoom, endZoomNow, tZoom);
      }
      if (startPanX !== 0 || startPanY !== 0) {
        const px = THREE.MathUtils.lerp(startPanX, 0, tZoom);
        const py = THREE.MathUtils.lerp(startPanY, 0, tZoom);
        spherePanRef.current = { x: px, y: py };
        applySpherePan(cam, px, py);
      } else {
        spherePanRef.current = { x: 0, y: 0 };
        applySpherePan(cam, 0, 0);
      }
      if (useOrtho) {
        (cam as THREE.OrthographicCamera).updateProjectionMatrix();
      }
      controls.update();
      invalidate();
    });
  };

  // Flat map arrival: unhurried 1.4s real painted atlas-unfold zoom-in & gentle vertical lift
  const startFlatRevealAnim = (duration = 1400) => {
    const controls = orbitRef.current;
    const cam = cameraRef.current ?? controls?.object;
    if (!controls || !cam) return;
    const initEndDist = useOrtho ? 10 : getTargetPerspDistance();
    const startDist = useOrtho ? 10 : initEndDist * 1.55;
    const initEndZoom = getTargetOrthoZoom();
    const startZoom = initEndZoom / 1.52;
    const startY = -0.36;
    const startX = -0.14;
    cam.up.set(0, 1, 0);

    runCameraTimeline(duration, (rawT) => {
      const t = easeCinema(rawT);
      const endDistNow = useOrtho ? 10 : getTargetPerspDistance();
      const endZoomNow = getTargetOrthoZoom();
      const x = THREE.MathUtils.lerp(startX, 0, t);
      const y = THREE.MathUtils.lerp(startY, 0, t);
      const dist = THREE.MathUtils.lerp(startDist, endDistNow, t);
      cam.position.set(x, y, dist);
      controls.target.set(x * 0.65, y * 0.65, 0);
      if (useOrtho) {
        (cam as THREE.OrthographicCamera).zoom = THREE.MathUtils.lerp(startZoom, endZoomNow, t);
        (cam as THREE.OrthographicCamera).updateProjectionMatrix();
      }
      controls.update();
      invalidate();
    });
  };

  // Volume cube arrival: dramatic 1.9s real painted ~95° spherical-arc fly-in to isometric 3/4 view
  const startVolumeRevealAnim = (duration = 1900) => {
    const controls = orbitRef.current;
    const cam = cameraRef.current ?? controls?.object;
    if (!controls || !cam) return;
    const initEndDist = useOrtho ? 10 : computeVolumeDistance();
    const startDist = useOrtho ? 10 : initEndDist * 1.48;
    const initEndZoom = getTargetOrthoZoom();
    const startZoom = initEndZoom / 1.4;
    const startDir = new THREE.Vector3(0.92, 0.22, 1.28).normalize();
    const endDir = new THREE.Vector3(-1, 0.72, 1).normalize();
    const startUp = new THREE.Vector3(0, 1, 0);
    const endUp = new THREE.Vector3(0, 1, 0);

    runCameraTimeline(duration, (rawT) => {
      const t = easeCinema(rawT);
      const tDist = easeSilkOut(rawT);
      const endDistNow = useOrtho ? 10 : computeVolumeDistance();
      const endZoomNow = getTargetOrthoZoom();
      const dir = slerpDir(startDir, endDir, t);
      const dist = THREE.MathUtils.lerp(startDist, endDistNow, tDist);
      cam.position.copy(dir.multiplyScalar(dist));
      cam.up.lerpVectors(startUp, endUp, t);
      if (cam.up.lengthSq() < 1e-8) cam.up.set(0, 1, 0);
      else cam.up.normalize();
      controls.target.set(0, 0, 0);
      if (useOrtho) {
        (cam as THREE.OrthographicCamera).zoom = THREE.MathUtils.lerp(startZoom, endZoomNow, tDist);
        (cam as THREE.OrthographicCamera).updateProjectionMatrix();
      }
      controls.update();
      invalidate();
    });
  };

  // Adaptive, seamless Reset transition: always starts from the EXACT live camera pose
  // (angle, zoom/distance, target, up, sphere frustum pan) and glides smoothly to default
  // with zero cut, duration proportional to actual delta, and log-space zoom interpolation.
  const startAdaptiveResetAnim = () => {
    const controls = orbitRef.current;
    const cam = cameraRef.current ?? controls?.object;
    if (!controls || !cam) return;

    const isSphere = plotType === 'sphere' && !isFlat;
    const isFlatView = plotType === 'flat' || isFlat;
    const startTarget = controls.target.clone();
    const endTarget = new THREE.Vector3(0, 0, 0);
    const startOffset = cam.position.clone().sub(startTarget);
    const startDist = Math.max(startOffset.length(), 1e-4);
    const startDir = startOffset.divideScalar(startDist);
    const startUp = cam.up.lengthSq() > 1e-8 ? cam.up.clone().normalize() : new THREE.Vector3(0, 1, 0);
    const endUp = new THREE.Vector3(0, 1, 0);

    let endDir: THREE.Vector3;
    let endDistNow: number;
    let endZoomNow: number;

    if (isSphere) {
      const focus = computeSphereFocus({
        borderCompatible,
        lonExtent,
        latExtent,
        defaultCentralLon: centralLon,
        fullGlobeDist: computeSphereDistance(size.height),
      });
      const [dx, dy, dz] = lonLatToSphereDir(focus.centerLon, focus.centerLat);
      endDir = new THREE.Vector3(dx, dy, dz).normalize();
      endDistNow = useOrtho ? 10 : focus.perspDist;
      endZoomNow = computeSphereOrthoZoom(size.height) * focus.orthoZoomMult;
    } else if (isFlatView) {
      endDir = new THREE.Vector3(0, 0, 1);
      endDistNow = useOrtho ? 10 : getTargetPerspDistance();
      endZoomNow = getTargetOrthoZoom();
    } else {
      endDir = new THREE.Vector3(-1, 0.72, 1).normalize();
      endDistNow = useOrtho ? 10 : computeVolumeDistance();
      endZoomNow = getTargetOrthoZoom();
    }

    const startPanX = isSphere ? spherePanRef.current.x : 0;
    const startPanY = isSphere ? spherePanRef.current.y : 0;
    const startZoom = useOrtho
      ? Math.max(1e-4, (cam as THREE.OrthographicCamera).zoom ?? endZoomNow)
      : endZoomNow;

    const dot = Math.max(-1, Math.min(1, startDir.dot(endDir)));
    const angleRad = Math.acos(dot);
    const panNorm = isSphere
      ? Math.hypot(startPanX / Math.max(size.width, 1), startPanY / Math.max(size.height, 1)) * 2.5
      : startTarget.distanceTo(endTarget) / Math.max(isFlatView ? 1.0 : 2.0, 0.5);

    const metrics = computeAdaptiveResetMetrics({
      angleRad,
      startScale: useOrtho ? startZoom : startDist,
      endScale: useOrtho ? endZoomNow : endDistNow,
      panNorm,
      isSphere,
    });

    runCameraTimeline(metrics.durationMs, (rawT) => {
      const t = easeCinema(rawT);
      const tScale = easeSilkOut(rawT);
      const dir = slerpDir(startDir, endDir, t);
      const breath = metrics.arcBreath > 0 ? Math.sin(Math.PI * rawT) * metrics.arcBreath : 0;

      const curTarget = startTarget.clone().lerp(endTarget, t);
      if (useOrtho) {
        const zBase = lerpLogScale(startZoom, endZoomNow, tScale);
        (cam as THREE.OrthographicCamera).zoom = zBase / (1 + breath);
        cam.position.copy(curTarget).add(dir.multiplyScalar(10));
        (cam as THREE.OrthographicCamera).updateProjectionMatrix();
      } else {
        const dBase = lerpLogScale(startDist, endDistNow, tScale);
        cam.position.copy(curTarget).add(dir.multiplyScalar(dBase * (1 + breath)));
      }

      controls.target.copy(curTarget);
      cam.up.lerpVectors(startUp, endUp, t);
      if (cam.up.lengthSq() < 1e-8) cam.up.set(0, 1, 0);
      else cam.up.normalize();

      if (isSphere) {
        const px = THREE.MathUtils.lerp(startPanX, 0, tScale);
        const py = THREE.MathUtils.lerp(startPanY, 0, tScale);
        spherePanRef.current = { x: px, y: py };
        applySpherePan(cam, px, py);
      }

      controls.update();
      invalidate();
    }, true);
  };

  // Reset Camera Position and Target (adaptive seamless glide from ACTUAL current pose)
  // Note: intentionally keyed ONLY on resetCamera so dataset isFlat transitions never cancel reveal anims!
  useEffect(()=>{
    if (!hasMounted.current){
      hasMounted.current = true;
      return;
    }
    if (overRideCamera && !useGlobalStore.getState().plotOn) return;
    usePlotStore.setState({ overRideCamera: false });
    startAdaptiveResetAnim();
  }, [resetCamera]);

  // Quick-view preset animation (Volume Top/Front/Side/Bottom/Back/Iso & AxisBars)
  useEffect(() => {
    if (!cameraPreset) return;
    startCameraAnim(
      new THREE.Vector3(...cameraPreset.dir),
      new THREE.Vector3(...(cameraPreset.up ?? [0, 1, 0])),
      1100
    );
  }, [cameraPreset?.nonce]);

  // Cancel any running animation cleanly only on unmount
  useEffect(() => {
    return () => {
      if (animCancelRef.current !== null) {
        cancelAnimationFrame(animCancelRef.current);
        animCancelRef.current = null;
      }
      if (orbitRef.current) orbitRef.current.enableDamping = true;
    };
  }, []);

  // ---- Switch from Perspective to Orthographic ---- //
  useEffect(()=>{
    if (animCancelRef.current !== null) {
      cancelAnimationFrame(animCancelRef.current);
      animCancelRef.current = null;
    }
    let newCamera;
    const aspect = size.width / Math.max(size.height, 1)
    if (useOrtho){
      newCamera = new THREE.OrthographicCamera()
      
      const frustumSize = FLAT_FRUSTUM_SIZE
      newCamera.left = -frustumSize * aspect / 2
      newCamera.right = frustumSize * aspect / 2
      newCamera.top = frustumSize / 2
      newCamera.bottom = -frustumSize / 2
      newCamera.zoom = getTargetOrthoZoom();
      
      // For orthographic, use the target direction but normalize the position
      const target = orbitRef.current?.target || new THREE.Vector3(0, 0, 0)
      const direction = camera.position.clone().sub(target)
      if (direction.lengthSq() < 1e-8) direction.set(0, 0, 1)
      else direction.normalize()
      newCamera.up.copy(camera.up.lengthSq() > 1e-8 ? camera.up : new THREE.Vector3(0, 1, 0))
      newCamera.position.copy(target).add(direction.multiplyScalar(10)) // Fixed distance
      newCamera.lookAt(target)
      
      newCamera.updateProjectionMatrix()
    } else {
      newCamera = new THREE.PerspectiveCamera(50, aspect)
      const dir = camera.position.lengthSq() > 1e-8
        ? camera.position.clone().normalize()
        : new THREE.Vector3(0, 0, 1)
      newCamera.up.copy(camera.up.lengthSq() > 1e-8 ? camera.up : new THREE.Vector3(0, 1, 0))
      const dist = getTargetPerspDistance()
      newCamera.position.copy(dir.multiplyScalar(dist))
      newCamera.lookAt(0, 0, 0)
    }
  cameraRef.current = newCamera
  setCameraRef(cameraRef)
  if (plotType === 'sphere') {
    applySpherePan(newCamera, spherePanRef.current.x, spherePanRef.current.y)
  } else {
    spherePanRef.current = { x: 0, y: 0 }
  }
  set({ camera: newCamera})
  if (orbitRef.current) {
    orbitRef.current.object = newCamera
    orbitRef.current.update()
  }
  },[useOrtho])

  // ---- Screen-space view-offset panning on Sphere so controls.target ALWAYS stays at Earth's center (0,0,0) ---- //
  // Moving the globe across the viewport never shifts its rotation axis!
  useEffect(() => {
    const dom = gl?.domElement;
    if (!dom) return;
    if (plotType !== 'sphere') {
      if (spherePanRef.current.x !== 0 || spherePanRef.current.y !== 0) {
        spherePanRef.current = { x: 0, y: 0 };
        applySpherePan(cameraRef.current, 0, 0);
        invalidate();
      }
      return;
    }

    let panning = false;
    let lastX = 0;
    let lastY = 0;
    let activePointerId: number | null = null;

    const onPointerDown = (e: PointerEvent) => {
      // Right-drag, middle-drag, or Shift+left-drag pans the globe via frustum viewOffset
      const isPanGesture = e.button === 2 || e.button === 1 || (e.button === 0 && e.shiftKey);
      if (!isPanGesture) return;
      if (animCancelRef.current !== null) {
        cancelAnimationFrame(animCancelRef.current);
        animCancelRef.current = null;
      }
      panning = true;
      activePointerId = e.pointerId;
      lastX = e.clientX;
      lastY = e.clientY;
      e.stopPropagation();
      e.preventDefault();
      try { dom.setPointerCapture(e.pointerId); } catch {}
    };

    const onPointerMove = (e: PointerEvent) => {
      if (!panning || e.pointerId !== activePointerId) return;
      const dx = e.clientX - lastX;
      const dy = e.clientY - lastY;
      lastX = e.clientX;
      lastY = e.clientY;
      const maxX = Math.max(200, size.width * 0.65);
      const maxY = Math.max(200, size.height * 0.65);
      const nx = Math.max(-maxX, Math.min(maxX, spherePanRef.current.x + dx));
      const ny = Math.max(-maxY, Math.min(maxY, spherePanRef.current.y + dy));
      spherePanRef.current = { x: nx, y: ny };
      applySpherePan(cameraRef.current, nx, ny);
      e.stopPropagation();
      invalidate();
    };

    const onPointerUp = (e: PointerEvent) => {
      if (!panning || e.pointerId !== activePointerId) return;
      panning = false;
      activePointerId = null;
      try { dom.releasePointerCapture(e.pointerId); } catch {}
    };

    const onContextMenu = (e: MouseEvent) => {
      e.preventDefault();
    };

    dom.addEventListener('pointerdown', onPointerDown, true);
    dom.addEventListener('pointermove', onPointerMove, true);
    dom.addEventListener('pointerup', onPointerUp, true);
    dom.addEventListener('pointercancel', onPointerUp, true);
    dom.addEventListener('contextmenu', onContextMenu);
    return () => {
      dom.removeEventListener('pointerdown', onPointerDown, true);
      dom.removeEventListener('pointermove', onPointerMove, true);
      dom.removeEventListener('pointerup', onPointerUp, true);
      dom.removeEventListener('pointercancel', onPointerUp, true);
      dom.removeEventListener('contextmenu', onContextMenu);
    };
  }, [gl, plotType, size.width, size.height]);

  // ---- Keep orthographic frustum aspect in sync on window resize ---- //
  useEffect(()=>{
    const cam = cameraRef.current as THREE.OrthographicCamera | null;
    if (!useOrtho || !cam) return;
    const aspect = size.width / Math.max(size.height, 1);
    cam.left = -FLAT_FRUSTUM_SIZE * aspect / 2;
    cam.right = FLAT_FRUSTUM_SIZE * aspect / 2;
    cam.top = FLAT_FRUSTUM_SIZE / 2;
    cam.bottom = -FLAT_FRUSTUM_SIZE / 2;
    if (plotType === 'sphere') {
      applySpherePan(cam, spherePanRef.current.x, spherePanRef.current.y);
    } else {
      cam.updateProjectionMatrix();
    }
    invalidate();
  }, [size.width, size.height, useOrtho, plotType]);

  // ---- Auto-fit camera cleanly with silky reveal animations on open & view-mode switch ---- //
  const prevAnimKeyRef = useRef<{ plotOn: boolean; plotType: string }>({ plotOn: false, plotType: '' });
  useEffect(()=>{
    const cam = cameraRef.current;
    const controls = orbitRef.current;
    if (!cam || !plotOn) {
      prevAnimKeyRef.current = { plotOn: false, plotType };
      return;
    }
    const prev = prevAnimKeyRef.current;
    const shouldReveal = !prev.plotOn || prev.plotType !== plotType;
    prevAnimKeyRef.current = { plotOn: true, plotType };

    if (plotType === 'flat' || isFlat) {
      if (useOrtho) {
        const oCam = cam as THREE.OrthographicCamera;
        const aspect = size.width / Math.max(size.height, 1);
        oCam.left = -FLAT_FRUSTUM_SIZE * aspect / 2;
        oCam.right = FLAT_FRUSTUM_SIZE * aspect / 2;
        oCam.top = FLAT_FRUSTUM_SIZE / 2;
        oCam.bottom = -FLAT_FRUSTUM_SIZE / 2;
        oCam.updateProjectionMatrix();
      }
      if (shouldReveal) {
        startFlatRevealAnim(1400);
        return;
      }
      // Never snap or fight an in-progress reveal animation when reproject() updates shape.y
      if (animCancelRef.current !== null) return;
      if (useOrtho) {
        const oCam = cam as THREE.OrthographicCamera;
        oCam.zoom = getTargetOrthoZoom();
        oCam.position.set(0, 0, 10);
        oCam.lookAt(0, 0, 0);
        oCam.updateProjectionMatrix();
      } else {
        const pCam = cam as THREE.PerspectiveCamera;
        pCam.position.set(0, 0, getTargetPerspDistance());
        pCam.lookAt(0, 0, 0);
        pCam.updateProjectionMatrix();
      }
    } else if (plotType === 'sphere') {
      if (shouldReveal) {
        startSphereRevealAnim(centralLon);
        return;
      }
      if (animCancelRef.current !== null) return;
      const focus = getSphereFocus();
      const [sx, sy, sz] = lonLatToSphereDir(focus.centerLon, focus.centerLat);
      const dir = new THREE.Vector3(sx, sy, sz);
      if (useOrtho) {
        const oCam = cam as THREE.OrthographicCamera;
        oCam.zoom = getTargetOrthoZoom();
        oCam.position.copy(dir.multiplyScalar(10));
        oCam.lookAt(0, 0, 0);
        oCam.updateProjectionMatrix();
      } else {
        const pCam = cam as THREE.PerspectiveCamera;
        pCam.position.copy(dir.multiplyScalar(focus.perspDist));
        pCam.lookAt(0, 0, 0);
        pCam.updateProjectionMatrix();
      }
    } else if (plotType === 'volume') {
      if (shouldReveal) {
        startVolumeRevealAnim(1900);
        return;
      }
      if (animCancelRef.current !== null) return;
      // Auto-frame Volume at a clear isometric 3D angle (never flat face-on!)
      const dir = new THREE.Vector3(-1, 0.72, 1).normalize();
      cam.up.set(0, 1, 0);
      if (useOrtho) {
        const oCam = cam as THREE.OrthographicCamera;
        oCam.zoom = getTargetOrthoZoom();
        oCam.position.copy(dir.multiplyScalar(10));
        oCam.lookAt(0, 0, 0);
        oCam.updateProjectionMatrix();
      } else {
        const pCam = cam as THREE.PerspectiveCamera;
        pCam.position.copy(dir.multiplyScalar(computeVolumeDistance()));
        pCam.lookAt(0, 0, 0);
        pCam.updateProjectionMatrix();
      }
    }
    if (controls) {
      controls.target.set(0, 0, 0);
      controls.update();
    }
    invalidate();
  }, [plotOn, plotType, shape.x, shape.y, shape.z, useOrtho, isFlat, centralLon, lonExtent[0], lonExtent[1], latExtent[0], latExtent[1], borderCompatible]);

  // ---- Move camera to position ---- //
  const hasMountedCamPos = useRef(false);
  useEffect(()=>{
    if (!hasMountedCamPos.current) {
      hasMountedCamPos.current = true;
      return;
    }
    const cam = cameraRef.current
    const controls = orbitRef.current
    if (cam && controls){
      const wasDamping = controls.enableDamping;
      controls.enableDamping = false;
      controls.update() //Need this extra update to clear the internal inertia buffer. Cant seem to access it in code. 
      invalidate()
      cam.position.copy(cameraPosition)
      controls.target.copy(new THREE.Vector3(0, 0, 0))
      //@ts-ignore the check means cam will have that method
      if (useOrtho) cam.updateProjectionMatrix()
      else cam.updateMatrix()
      controls.update()
      controls.enableDamping = wasDamping
      invalidate()
    }
    usePlotStore.setState({overRideCamera: false}) // Allow camera updating
  },[cameraPosition])

  // Expose OrbitControls so 3D slice gizmo drags lock camera orbit cleanly
  useEffect(() => {
    const cam = cameraRef.current;
    if (!cam) return;
    cam.userData.controls = orbitRef.current;
    return () => {
      if (cam.userData?.controls === orbitRef.current) {
        delete cam.userData.controls;
      }
    };
  });

  return (
    <OrbitControls 
      ref={orbitRef} 
      enableRotate={plotType !== 'flat' || displaceFaces} 
      enablePan={plotType !== 'sphere'} 
      enableDamping={true}
      dampingFactor={0.08}
      minDistance={1.3}
      maxDistance={50}
      minZoom={1} 
      maxZoom={3000}
    />
  );
}

const MemoOrbit = React.memo(Orbiter)

const Plot = () => {
  const {isFlat, DPR, dataShape, useF16Textures, borderCompatible, setMainTextures, setIsFlat, setStatus, valueScales } = useGlobalStore(useShallow(s =>({
    isFlat: s.isFlat, DPR: s.DPR, dataShape: s.dataShape, useF16Textures: s.useF16Textures, borderCompatible: s.borderCompatible,
    setMainTextures: s.setMainTextures, setIsFlat: s.setIsFlat, setStatus: s.setStatus, valueScales: s.valueScales
    })))
  const keyFrameEditor = useImageExportStore(s => s.keyFrameEditor)
  const {plotType, displaceFaces, setPlotType} = usePlotStore(useShallow(s => ({
    plotType: s.plotType, displaceFaces: s.displaceFaces, setPlotType: s.setPlotType
  })))
  const {analysisMode, analysisArray, useEditor} = useAnalysisStore(useShallow(s => ({
    analysisMode: s.analysisMode, analysisArray: s.analysisArray, useEditor: s.useEditor
  })))
  
  //DATA LOADING
  const {show, stableMetadata} = useDataFetcher()
  useEffect(()=>{
    if (analysisMode || !show) return;
    const isEffectivelyFlat = dataShape.length === 2 || (dataShape.length === 3 && dataShape.includes(1));
    if (isEffectivelyFlat && plotType != "flat" && plotType != "sphere"){
      setPlotType("flat")
      setIsFlat(true)
    } else if (!isEffectivelyFlat && plotType != "volume" && plotType != "isosurface" && plotType != "sphere" && plotType != "flat") {
      setPlotType("volume")
      setIsFlat(false)
    }
  },[analysisMode])
  useEffect(()=>{ // Reset texture after analysis mode
    if(!analysisMode && show && usePlotStore.getState().sparseViewMode !== 'composite'){
      createDataTexture();
    }
  },[analysisMode])

  useEffect(()=>{ // Auto-switch away from Earth globe on non-geographic matrices
    if (!show || borderCompatible || plotType !== 'sphere') return;
    const isEffectivelyFlat = dataShape.length === 2 || (dataShape.length === 3 && dataShape.includes(1));
    setPlotType(isEffectivelyFlat ? 'flat' : 'volume');
    usePlotStore.getState().setUseOrtho(isEffectivelyFlat);
  },[show, borderCompatible, plotType, dataShape, setPlotType])

  useEffect(()=>{ // Switch Texture array bit-depth
    if (!show) { setStatus(null); return; }
    let cancelled = false;
    (async () =>{
      const gs = useGlobalStore.getState();
      const ans = useAnalysisStore.getState();
      const arr = ans.analysisMode ? ans.analysisArray : GetCurrentArray();
      if (!arr || !gs.valueScales?.[0]) return;
      const newText = await ArrayToTexture({data: arr, shape: gs.dataShape}, gs.valueScales[0], useF16Textures);
      if (!cancelled && newText){
        setMainTextures(newText)
      }
    })();
    setStatus(null);
    return () => { cancelled = true; };
  },[useF16Textures, show, analysisMode, analysisArray, dataShape, valueScales, setMainTextures, setStatus])

  const prevUniqueRep = useRef(false);
  const prevPlotTypeRef = useRef<string | null>(null);
  const prevShowRef = useRef<boolean>(false);
  useEffect(()=>{ // Rotates flat back when changing away; keep original upstream default native unprojected view center
    usePlotStore.setState({rotateFlat: false})
    const prevType = prevPlotTypeRef.current;
    prevPlotTypeRef.current = plotType;
    prevShowRef.current = show;
    const thisUnique = ['sphere','point-cloud','volume'].includes(plotType)
    if (plotType === 'flat' && show && borderCompatible) {
      const ps = usePlotStore.getState();
      const prefId = ps.preferredFlatPreset || 'eqc';
      if (prefId !== 'native' && !ps.destCRS) {
        const gs = useGlobalStore.getState();
        const xArr = gs.dimArrays[getAxisIndices().xIdx];
        const lonSpan = xArr?.length >= 2 ? Math.abs(Number(xArr[xArr.length - 1]) - Number(xArr[0])) : 0;
        const isGlobalGeo = ps.is360Deg || lonSpan >= 350;
        if (isGlobalGeo) {
          const preset = PROJECTION_PRESETS.find((p) => p.id === prefId) ?? PROJECTION_PRESETS.find((p) => p.id === 'eqc');
          if (preset) {
            const lon0 = Number.isFinite(ps.centralLon) ? ps.centralLon : DEFAULT_CENTRAL_LON;
            usePlotStore.setState({
              nativeCRS: DEFAULT_NATIVE_CRS,
              destCRS: preset.buildProj(lon0),
            });
            reproject(540);
            invalidate();
          }
        }
      }
    } else if (thisUnique || prevUniqueRep.current != thisUnique) {
      reproject();
    }
    prevUniqueRep.current = thisUnique;
    if (show) requestAnimationFrame(() => invalidate());
  },[plotType, show])

  useEffect(()=>{
    const loader = new THREE.TextureLoader()
    async function SetTextures(){
      const [maskTexture, borderTexture, basemapTexture] = await Promise.all([
        loader.loadAsync('./land_mask.webp'),
        loader.loadAsync('./border_distance_sdf.png'),
        loader.loadAsync('./earth_basemap_a.webp'),
      ]);
      borderTexture.magFilter = THREE.LinearFilter;
      borderTexture.minFilter = THREE.LinearFilter;
      basemapTexture.magFilter = THREE.LinearFilter;
      basemapTexture.minFilter = THREE.LinearFilter;
      basemapTexture.wrapS = THREE.RepeatWrapping;
      basemapTexture.wrapT = THREE.ClampToEdgeWrapping;
      basemapTexture.colorSpace = THREE.NoColorSpace;
      u.borderTexture.value = borderTexture;
      u.maskTexture.value = maskTexture;
      u.earthBasemapTexture.value = basemapTexture;
      u.borderTexture.value.needsUpdate = true;
      u.maskTexture.value.needsUpdate = true;
      u.earthBasemapTexture.value.needsUpdate = true;
      invalidate();
    }
    SetTextures()
    prewarmStarfield()
    return () => { markRendererReady(false); };
  },[])
  const Nav = useMemo(()=>Navbar,[])
  return (
    <div id='main-canvas-div' className='main-canvas'
      style={{width:'100vw'}}
    > 
      <overLayTunnel.Out />
      <ExportExtent /> 
      {keyFrameEditor && <KeyFrames />}
      <TransectNotice />
      <DiffBadge />
      <SparseNoticeBadge />
      {show && <Colorbar metadata={stableMetadata}/>}
      <Nav />
      <AxisBars />
      <LayerBar />
      <ShaderEditor visible={useEditor}/>
      <CrossSectionPanel />
      <PointProbe />
      <OceanAnalysisPanel />
      <MetadataModal />
      <DiffModal />
      <AnalysisOptions />
      <CommandPalette />
      <ArrayGridModal />
      <SplitCompareModal />
      <PythonExportModal />
      <VectorPanel />
      <SliceDragBadge />
      <Canvas id='main-canvas' camera={{ position: isFlat ? [0,0,5] : plotType === 'sphere' ? [0, 0, 2.68] : [-4.5, 3, 4.5], fov: 50 }}
        flat
        linear
        frameloop={useEditor ? "never" : "demand"}
        onCreated={() => { markRendererReady(true); }}
        gl={async (props) => {
          const adapter = await navigator.gpu?.requestAdapter()
          const maxDim = adapter?.limits.maxTextureDimension2D ?? 8192
          const renderer = new THREE.WebGPURenderer({...(props as any), 
            requiredLimits:{
            maxTextureDimension2D: Math.min(16384, maxDim),
            }
          })
          await renderer.init()
          const canvas = props.canvas as HTMLCanvasElement
          renderer.setPixelRatio(DPR)
          renderer.setSize(canvas.clientWidth, canvas.clientHeight, false)
          markRendererReady(true)
          return renderer
        }}
        dpr={[DPR,DPR]}
      >
        <KeyFramePreviewer/>
        {show && <CountryBorders/>}
        {show && <TransectLineOverlay />}
        {show && <VectorOverlay />}
        <ExportCanvas show={show}/>
        {show && <AxisLines />}
        {plotType == "volume" && show && 
            <DataCube />
        }
        {plotType == "point-cloud" && show &&
          <>
            <PointCloud/>
          </> 
        }
        {plotType == "sphere" && show && 
          <>
            <Starfield />
            {displaceFaces ? <SphereBlocks /> : <Sphere /> }
          </>
        }
        <MemoOrbit isFlat={plotType == "flat"} />
        {plotType == "flat" && show && <>
          {!displaceFaces && <FlatMap /> }
          {displaceFaces && <FlatBlocks />}
          <SparsePointsOverlay />
        </>
        }
      </Canvas>
    </div>
  )
}

export {Plot}
