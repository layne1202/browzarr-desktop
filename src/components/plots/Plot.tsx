import { OrbitControls } from '@react-three/drei';
import React, { useMemo, useRef, useEffect } from 'react';
import * as THREE from 'three/webgpu';
import { PointCloud, DataCube, FlatMap, Sphere, CountryBorders, AxisLines, SphereBlocks, FlatBlocks, KeyFramePreviewer } from '@/components/plots';
import { Canvas, invalidate, useThree } from '@react-three/fiber';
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
import { CommandPalette } from '@/components/elements/CommandPalette';
import { ArrayGridModal } from '@/components/elements/ArrayGridModal';
import { SplitCompareModal } from '@/components/elements/SplitCompareModal';
import { PythonExportModal } from '@/components/elements/PythonExportModal';
import { VectorPanel } from '@/components/elements/VectorPanel';
import { VectorOverlay } from '@/components/plots/VectorOverlay';
import { TransectLineOverlay } from '@/components/plots/TransectLineOverlay';
import { createDataTexture as reloadDataTex } from '@/gpu/textures';
import { useKeyboardShortcuts } from '@/hooks/useKeyboardShortcuts';
import { useAxisIndices, useDataFetcher } from '@/hooks';
import { getAxisIndices } from '@/hooks/useAxisIndices';
import { reproject } from '@/gpu/textures/ProjectionTexture';
import { GetCurrentArray } from '@/lib/helpers';
import * as u from '@/gpu/tsl/utils/uniforms'
import { useT } from '@/lib/i18n';
import { getSeriesAxisCapability } from '@/lib/axisOrientation';

import { DEFAULT_NATIVE_CRS, lonToSphereDir } from '@/data/geo/projectionPresets';

const SliceDragBadge = () => {
  const lbl = usePlotStore(s => s.sliceDragLabel);
  if (!lbl) return null;
  return (
    <div className="fixed top-16 left-1/2 -translate-x-1/2 z-[75] px-3 py-1 rounded-full bg-popover text-popover-foreground border border-primary/40 shadow-lg text-xs font-mono tabular-nums">
      {lbl}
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
  // Matches the user's ~86.1% fullscreen screenshot while leaving >=160px for
  // colorbar + footer on shorter windows so the poles never touch labels.
  return Math.max(0.55, Math.min(0.861, (safeH - 160) / safeH));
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
  const {resetCamera, useOrtho, displaceFaces, cameraPosition, overRideCamera, plotType, centralLon, cameraPreset} = usePlotStore(useShallow(s => ({
    resetCamera: s.resetCamera, useOrtho: s.useOrtho, displaceFaces: s.displaceFaces,
    cameraPosition: s.cameraPosition, overRideCamera: s.overRideCamera, plotType: s.plotType,
    centralLon: s.centralLon, cameraPreset: s.cameraPreset
  })))
  const { shape, plotOn } = useGlobalStore(useShallow(s => ({ shape: s.shape, plotOn: s.plotOn })))
  const setCameraRef = useImageExportStore(s => s.setCameraRef)
  const orbitRef = useRef<OrbitControlsImpl | null>(null)
  const hasMounted = useRef(false);
  const cameraRef = useRef<THREE.Camera | null>(null)
  const animCancelRef = useRef<number | null>(null)
  const {set, camera, size} = useThree()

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
    if (plotType === 'sphere') return computeSphereOrthoZoom(size.height);
    const radius = Math.hypot(shape.x || 2, shape.y || 1, shape.z || 2);
    return Math.max(6, Math.min(16, (FLAT_FRUSTUM_SIZE * 0.62) / Math.max(radius, 2)));
  };
  const getTargetPerspDistance = () => {
    const aspect = size.width / Math.max(size.height, 1);
    const mapH = shape.x > 0 ? 2 * (shape.y / shape.x) : 1;
    if (plotType === 'sphere') return computeSphereDistance(size.height);
    if (plotType === 'flat' || isFlat) return computeFlatPerspDistance(aspect, 2, mapH);
    return computeVolumeDistance();
  };

  const startCameraAnim = (endDir: THREE.Vector3, endUp: THREE.Vector3, duration = 650) => {
    const controls = orbitRef.current;
    if (!controls) return;
    if (animCancelRef.current !== null) {
      cancelAnimationFrame(animCancelRef.current);
      animCancelRef.current = null;
    }
    const startPos = controls.object.position.clone();
    const startTarget = controls.target.clone();
    const endTarget = new THREE.Vector3(0, 0, 0);
    const startUp = controls.object.up.clone();
    const endPos = endDir.clone().normalize().multiplyScalar(useOrtho ? 10 : getTargetPerspDistance());
    const startZoom = controls.object.zoom;
    const targetZoom = getTargetOrthoZoom();
    const startTime = performance.now();

    const animate = (time: number) => {
      const rawT = Math.min((time - startTime) / duration, 1);
      // Ease-out cubic for silky Mac/iOS-grade deceleration
      const t = 1 - Math.pow(1 - rawT, 3);
      controls.object.position.lerpVectors(startPos, endPos, t);
      controls.target.lerpVectors(startTarget, endTarget, t);
      controls.object.up.lerpVectors(startUp, endUp, t).normalize();
      if (useOrtho) {
        controls.object.zoom = THREE.MathUtils.lerp(startZoom, targetZoom, t);
        controls.object.updateProjectionMatrix();
      }
      controls.update();
      invalidate();
      if (rawT < 1) {
        animCancelRef.current = requestAnimationFrame(animate);
      } else {
        animCancelRef.current = null;
      }
    };
    animCancelRef.current = requestAnimationFrame(animate);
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
    };
    controls.addEventListener('start', onStart);
    return () => { controls.removeEventListener('start', onStart); };
  }, []);

  const startSphereRevealAnim = (targetLon: number, duration = 2000) => {
    const controls = orbitRef.current;
    const cam = cameraRef.current ?? controls?.object;
    if (!controls || !cam) return;
    if (animCancelRef.current !== null) {
      cancelAnimationFrame(animCancelRef.current);
      animCancelRef.current = null;
    }
    const startLon = targetLon - 125;
    const endDist = useOrtho ? 10 : getTargetPerspDistance();
    const startDist = useOrtho ? 10 : endDist * 1.24;
    const endZoom = getTargetOrthoZoom();
    const startZoom = endZoom / 1.2;
    const startUp = cam.up.clone();
    const endUp = new THREE.Vector3(0, 1, 0);
    const startTime = performance.now();

    const animate = (time: number) => {
      const rawT = Math.min((time - startTime) / duration, 1);
      // easeOutCubic: silky, visibly continuous 2s Earth spin deceleration
      const t = 1 - Math.pow(1 - rawT, 3);
      const lon = THREE.MathUtils.lerp(startLon, targetLon, t);
      const [dx, , dz] = lonToSphereDir(lon);
      // Subtle high-latitude tilt settling onto the equator
      const tiltY = THREE.MathUtils.lerp(0.25, 0.0, t);
      const dir = new THREE.Vector3(dx, tiltY, dz).normalize();
      const dist = THREE.MathUtils.lerp(startDist, endDist, t);
      cam.position.copy(dir.multiplyScalar(dist));
      cam.up.lerpVectors(startUp, endUp, t).normalize();
      controls.target.set(0, 0, 0);
      if (useOrtho) {
        (cam as THREE.OrthographicCamera).zoom = THREE.MathUtils.lerp(startZoom, endZoom, t);
        (cam as THREE.OrthographicCamera).updateProjectionMatrix();
      }
      controls.update();
      invalidate();
      if (rawT < 1) {
        animCancelRef.current = requestAnimationFrame(animate);
      } else {
        animCancelRef.current = null;
      }
    };
    // Place immediately at start frame to avoid single-frame jump
    const [s0x, , s0z] = lonToSphereDir(startLon);
    const initDir = new THREE.Vector3(s0x, 0.25, s0z).normalize();
    cam.position.copy(initDir.multiplyScalar(startDist));
    controls.target.set(0, 0, 0);
    if (useOrtho) {
      (cam as THREE.OrthographicCamera).zoom = startZoom;
      (cam as THREE.OrthographicCamera).updateProjectionMatrix();
    }
    controls.update();
    invalidate();
    animCancelRef.current = requestAnimationFrame(animate);
  };

  const startFlatRevealAnim = (duration = 680) => {
    const controls = orbitRef.current;
    const cam = cameraRef.current ?? controls?.object;
    if (!controls || !cam) return;
    if (animCancelRef.current !== null) {
      cancelAnimationFrame(animCancelRef.current);
      animCancelRef.current = null;
    }
    const endDist = useOrtho ? 10 : getTargetPerspDistance();
    const startDist = useOrtho ? 10 : endDist * 1.18;
    const endZoom = getTargetOrthoZoom();
    const startZoom = endZoom / 1.16;
    const startPos = new THREE.Vector3(0, 0.14, startDist);
    const endPos = new THREE.Vector3(0, 0, endDist);
    const startTarget = controls.target.clone();
    const endTarget = new THREE.Vector3(0, 0, 0);
    cam.up.set(0, 1, 0);
    const startTime = performance.now();

    const animate = (time: number) => {
      const rawT = Math.min((time - startTime) / duration, 1);
      const t = 1 - Math.pow(1 - rawT, 3);
      cam.position.lerpVectors(startPos, endPos, t);
      controls.target.lerpVectors(startTarget, endTarget, t);
      if (useOrtho) {
        (cam as THREE.OrthographicCamera).zoom = THREE.MathUtils.lerp(startZoom, endZoom, t);
        (cam as THREE.OrthographicCamera).updateProjectionMatrix();
      }
      controls.update();
      invalidate();
      if (rawT < 1) {
        animCancelRef.current = requestAnimationFrame(animate);
      } else {
        animCancelRef.current = null;
      }
    };
    animCancelRef.current = requestAnimationFrame(animate);
  };

  const startVolumeRevealAnim = (duration = 950) => {
    const controls = orbitRef.current;
    const cam = cameraRef.current ?? controls?.object;
    if (!controls || !cam) return;
    if (animCancelRef.current !== null) {
      cancelAnimationFrame(animCancelRef.current);
      animCancelRef.current = null;
    }
    const endDist = useOrtho ? 10 : computeVolumeDistance();
    const startDist = useOrtho ? 10 : endDist * 1.24;
    const endZoom = getTargetOrthoZoom();
    const startZoom = endZoom / 1.18;
    const startDir = new THREE.Vector3(-0.32, 0.92, 1.38).normalize();
    const endDir = new THREE.Vector3(-1, 0.72, 1).normalize();
    const startPos = startDir.multiplyScalar(startDist);
    const endPos = endDir.multiplyScalar(endDist);
    const startUp = cam.up.clone();
    const endUp = new THREE.Vector3(0, 1, 0);
    const startTime = performance.now();

    const animate = (time: number) => {
      const rawT = Math.min((time - startTime) / duration, 1);
      const t = 1 - Math.pow(1 - rawT, 3);
      const dir = startPos.clone().normalize().lerp(endPos.clone().normalize(), t).normalize();
      const dist = THREE.MathUtils.lerp(startDist, endDist, t);
      cam.position.copy(dir.multiplyScalar(dist));
      cam.up.lerpVectors(startUp, endUp, t).normalize();
      controls.target.set(0, 0, 0);
      if (useOrtho) {
        (cam as THREE.OrthographicCamera).zoom = THREE.MathUtils.lerp(startZoom, endZoom, t);
        (cam as THREE.OrthographicCamera).updateProjectionMatrix();
      }
      controls.update();
      invalidate();
      if (rawT < 1) {
        animCancelRef.current = requestAnimationFrame(animate);
      } else {
        animCancelRef.current = null;
      }
    };
    animCancelRef.current = requestAnimationFrame(animate);
  };

  // Reset Camera Position and Target (silky reveal matching active view)
  useEffect(()=>{
    if (!hasMounted.current){
      hasMounted.current = true;
      return;
    }
    if (overRideCamera) return;
    if (plotType === 'flat' || isFlat) {
      startFlatRevealAnim(680);
    } else if (plotType === 'sphere') {
      startSphereRevealAnim(centralLon, 2000);
    } else {
      startVolumeRevealAnim(950);
    }
    return () => {
      if (animCancelRef.current !== null) {
        cancelAnimationFrame(animCancelRef.current);
        animCancelRef.current = null;
      }
    };
  }, [resetCamera, isFlat]);

  // Quick-view preset animation (Volume Top/Front/Side/Bottom/Back/Iso)
  useEffect(() => {
    if (!cameraPreset) return;
    startCameraAnim(
      new THREE.Vector3(...cameraPreset.dir),
      new THREE.Vector3(...(cameraPreset.up ?? [0, 1, 0])),
      520
    );
  }, [cameraPreset?.nonce]);

  // ---- Switch from Perspective to Orthographic ---- //
  useEffect(()=>{
    let newCamera;
    const aspect = size.width / size.height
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
      const direction = camera.position.clone().sub(target).normalize()
      newCamera.position.copy(target).add(direction.multiplyScalar(10)) // Fixed distance
      newCamera.lookAt(target)
      
      newCamera.updateProjectionMatrix()
    } else {
      newCamera = new THREE.PerspectiveCamera(50, aspect)
      const dir = camera.position.lengthSq() > 0
        ? camera.position.clone().normalize()
        : new THREE.Vector3(0, 0, 1)
      const dist = getTargetPerspDistance()
      newCamera.position.copy(dir.multiplyScalar(dist))
      newCamera.lookAt(0, 0, 0)
    }
  cameraRef.current = newCamera
  setCameraRef(cameraRef)
  set({ camera: newCamera})
  if (orbitRef.current) {
    orbitRef.current.object = newCamera
    orbitRef.current.update()
  }
  },[useOrtho])

  // ---- Keep orthographic frustum aspect in sync on window resize ---- //
  useEffect(()=>{
    const cam = cameraRef.current as THREE.OrthographicCamera | null;
    if (!useOrtho || !cam) return;
    const aspect = size.width / Math.max(size.height, 1);
    cam.left = -FLAT_FRUSTUM_SIZE * aspect / 2;
    cam.right = FLAT_FRUSTUM_SIZE * aspect / 2;
    cam.top = FLAT_FRUSTUM_SIZE / 2;
    cam.bottom = -FLAT_FRUSTUM_SIZE / 2;
    cam.updateProjectionMatrix();
    invalidate();
  }, [size.width, size.height, useOrtho]);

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
        startFlatRevealAnim(680);
        return;
      }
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
        startSphereRevealAnim(centralLon, 2000);
        return;
      }
      const [sx, sy, sz] = lonToSphereDir(centralLon);
      const dir = new THREE.Vector3(sx, sy, sz);
      if (useOrtho) {
        const oCam = cam as THREE.OrthographicCamera;
        oCam.zoom = getTargetOrthoZoom();
        oCam.position.copy(dir.multiplyScalar(10));
        oCam.lookAt(0, 0, 0);
        oCam.updateProjectionMatrix();
      } else {
        const pCam = cam as THREE.PerspectiveCamera;
        pCam.position.copy(dir.multiplyScalar(getTargetPerspDistance()));
        pCam.lookAt(0, 0, 0);
        pCam.updateProjectionMatrix();
      }
    } else if (plotType === 'volume') {
      if (shouldReveal) {
        startVolumeRevealAnim(950);
        return;
      }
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
  }, [plotOn, plotType, shape.x, shape.y, shape.z, useOrtho, isFlat, centralLon]);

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
      enablePan={true} 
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
  const {isFlat, DPR, dataShape, useF16Textures, setMainTextures, setIsFlat, setStatus, valueScales } = useGlobalStore(useShallow(s =>({
    isFlat: s.isFlat, DPR: s.DPR, dataShape: s.dataShape, useF16Textures: s.useF16Textures,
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
  useKeyboardShortcuts()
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
    if(!analysisMode && show){
      createDataTexture();
    }
  },[analysisMode])

  useEffect(()=>{ // Switch Texture array bit-depth
    if(show){
      (async () =>{
        const newText = await ArrayToTexture({data:analysisMode ? analysisArray : GetCurrentArray(), shape:dataShape},valueScales[0],useF16Textures);
        if (newText){
          setMainTextures(newText)
        }
      })()
    } setStatus(null)
  },[useF16Textures])

  const prevUniqueRep = useRef(false);
  const prevPlotTypeRef = useRef<string | null>(null);
  const prevShowRef = useRef<boolean>(false);
  useEffect(()=>{ // Rotates flat back when changing away; auto-centers global Flat maps at centralLon (-150° default)
    usePlotStore.setState({rotateFlat: false})
    const prevType = prevPlotTypeRef.current;
    const prevShow = prevShowRef.current;
    prevPlotTypeRef.current = plotType;
    prevShowRef.current = show;
    const thisUnique = ['sphere','point-cloud','volume'].includes(plotType)
    const enteredFlat = plotType === 'flat' && show && (prevType !== 'flat' || !prevShow);
    if (enteredFlat) {
      const pState = usePlotStore.getState();
      const gState = useGlobalStore.getState();
      const { xIdx } = getAxisIndices();
      const xArr = gState.dimArrays[xIdx];
      const lonSpan = xArr?.length >= 2 ? Math.abs(Number(xArr[xArr.length - 1]) - Number(xArr[0])) : 0;
      const isGlobalGeo = gState.borderCompatible && (pState.is360Deg || lonSpan >= 350);
      if (isGlobalGeo && !pState.destCRS && !useAnalysisStore.getState().analysisMode) {
        const lon0 = pState.centralLon ?? -150;
        usePlotStore.setState({
          nativeCRS: pState.nativeCRS || DEFAULT_NATIVE_CRS,
          destCRS: `+proj=eqc +lon_0=${lon0} +datum=WGS84 +units=m +no_defs`,
        });
        requestAnimationFrame(() => {
          reproject(540);
          invalidate();
        });
        prevUniqueRep.current = thisUnique;
        return;
      }
    }
    if ((thisUnique || prevUniqueRep.current != thisUnique)) reproject();
    prevUniqueRep.current = thisUnique;
    if (show) requestAnimationFrame(() => invalidate());
  },[plotType, show])

  useEffect(()=>{
    const loader = new THREE.TextureLoader()
    async function SetTextures(){
      const maskTexture = await loader.loadAsync('./land_mask.webp');
      const borderTexture = await loader.loadAsync('./border_distance_sdf.png');
      borderTexture.magFilter = THREE.LinearFilter;
      borderTexture.minFilter = THREE.LinearFilter;
      u.borderTexture.value = borderTexture;
      u.maskTexture.value = maskTexture;
      u.borderTexture.value.needsUpdate = true;
      u.maskTexture.value.needsUpdate = true;
    }
    SetTextures()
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
            {displaceFaces ? <SphereBlocks /> : <Sphere /> }
          </>
        }
        <MemoOrbit isFlat={plotType == "flat"} />
        {plotType == "flat" && show && <>
          {!displaceFaces && <FlatMap /> }
          {displaceFaces && <FlatBlocks />}
        </>
        }
      </Canvas>
    </div>
  )
}

export {Plot}
