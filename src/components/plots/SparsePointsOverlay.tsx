"use client";

import React, { useEffect, useMemo, useRef } from "react";
import * as THREE from "three/webgpu";
import { useShallow } from "zustand/shallow";
import { useGlobalStore } from "@/stores/GlobalStore";
import { usePlotStore } from "@/stores/PlotStore";
import { useColormapStore } from "@/stores/ColormapStore";
import { useAxisIndices, useGeoDimAxis } from "@/hooks";
import { GetCurrentArray } from "@/lib/helpers";
import { evaluateColorMap } from "@/gpu/textures";

/**
 * Non-destructive crisp dot overlay for sparse gridded observation fields
 * (e.g. SOCAT ship-track fCO2 ~0.4–2%, daily satellite soil-moisture swaths ~1–2%)
 * rendered strictly on the Flat Map using WebGPU-compatible InstancedMesh circles.
 */
export const SparsePointsOverlay: React.FC = () => {
  const { plotType, sparseBoost, sparseInfo, sparseViewMode, animProg, cScale, cOffset, destCRS } = usePlotStore(
    useShallow((s) => ({
      plotType: s.plotType,
      sparseBoost: s.sparseBoost,
      sparseInfo: s.sparseInfo,
      sparseViewMode: s.sparseViewMode,
      animProg: s.animProg,
      cScale: s.cScale,
      cOffset: s.cOffset,
      destCRS: s.destCRS,
    }))
  );
  const { dataShape, isFlat, shape, flipY, valueScales, borderCompatible, mainTextures, variable } = useGlobalStore(
    useShallow((s) => ({
      dataShape: s.dataShape,
      isFlat: s.isFlat,
      shape: s.shape,
      flipY: s.flipY,
      valueScales: s.valueScales,
      borderCompatible: s.borderCompatible,
      mainTextures: s.mainTextures,
      variable: s.variable,
    }))
  );
  const { colormapName, flipColormap } = useColormapStore(
    useShallow((s) => ({ colormapName: s.colormapName, flipColormap: s.flipColormap }))
  );

  const { xArray, yArray } = useGeoDimAxis();
  useAxisIndices();

  const haloRef = useRef<THREE.InstancedMesh | null>(null);
  const dotRef = useRef<THREE.InstancedMesh | null>(null);

  // Only render on unprojected flat maps when sparse boost is enabled in single-slice mode
  const active =
    plotType === "flat" &&
    borderCompatible &&
    sparseBoost &&
    sparseViewMode === "slice" &&
    Boolean(sparseInfo) &&
    !destCRS &&
    xArray.length >= 2 &&
    yArray.length >= 2;

  const shapeRatio = shape.y / Math.max(0.001, shape.x);
  const radius = useMemo(() => {
    const base = 2 / Math.max(60, Math.min(360, xArray.length || 180));
    return Math.max(0.011, Math.min(0.024, base * 1.95));
  }, [xArray.length]);

  const points = useMemo(() => {
    if (!active) return [] as { x: number; y: number; t: number }[];
    const arr = GetCurrentArray();
    if (!arr || arr.length === 0) return [];
    const nx = xArray.length;
    const ny = yArray.length;
    const sliceStride = nx * ny;
    const effectiveNz = sliceStride > 0 ? Math.max(1, Math.floor(arr.length / sliceStride)) : 1;
    const zOff = isFlat || effectiveNz <= 1 ? 0 : Math.min(effectiveNz - 1, Math.floor(effectiveNz * animProg));
    const baseIdx = zOff * sliceStride;
    const vs = valueScales?.[0] ?? { minVal: 0, maxVal: 1 };
    const span = Math.max(1e-9, vs.maxVal - vs.minVal);
    const maxPts = 12000;
    const out: { x: number; y: number; t: number }[] = [];
    for (let yi = 0; yi < ny; yi++) {
      for (let xi = 0; xi < nx; xi++) {
        const idx = baseIdx + yi * nx + xi;
        if (idx >= arr.length) continue;
        const v = arr[idx];
        if (!Number.isFinite(v)) continue;
        if (out.length >= maxPts) break;
        const u = (xi + 0.5) / nx;
        const vTex = (yi + 0.5) / ny;
        // Match FlatMap scale.y = flipY ? -1 : 1
        const px = -1 + u * 2;
        const py = flipY ? shapeRatio * (1 - vTex * 2) : shapeRatio * (-1 + vTex * 2);
        const norm = (v - vs.minVal) / span;
        const scaled = Math.max(0, Math.min(1, norm * (cScale || 1) + (cOffset || 0)));
        out.push({ x: px, y: py, t: scaled });
      }
      if (out.length >= maxPts) break;
    }
    return out;
  }, [active, xArray.length, yArray.length, isFlat, animProg, shapeRatio, flipY, valueScales, cScale, cOffset, dataShape, mainTextures, variable, sparseViewMode]);

  const geo = useMemo(() => new THREE.CircleGeometry(1, 12), []);
  const haloMat = useMemo(() => new THREE.MeshBasicMaterial({ color: "#0f172a", depthTest: false, depthWrite: false }), []);
  const dotMat = useMemo(() => new THREE.MeshBasicMaterial({ color: "#ffffff", depthTest: false, depthWrite: false }), []);

  useEffect(() => () => { geo.dispose(); haloMat.dispose(); dotMat.dispose(); }, [geo, haloMat, dotMat]);

  useEffect(() => {
    const hMesh = haloRef.current;
    const dMesh = dotRef.current;
    if (!hMesh || !dMesh || points.length === 0) return;
    const dummy = new THREE.Object3D();
    const col = new THREE.Color();
    for (let i = 0; i < points.length; i++) {
      const p = points[i];
      dummy.position.set(p.x, p.y, 0.014);
      dummy.scale.set(radius * 1.42, radius * 1.42, 1);
      dummy.updateMatrix();
      hMesh.setMatrixAt(i, dummy.matrix);

      dummy.position.set(p.x, p.y, 0.024);
      dummy.scale.set(radius, radius, 1);
      dummy.updateMatrix();
      dMesh.setMatrixAt(i, dummy.matrix);

      const rgb = evaluateColorMap(p.t, colormapName || "Spectral", Boolean(flipColormap));
      col.setRGB(rgb[0] / 255, rgb[1] / 255, rgb[2] / 255);
      dMesh.setColorAt(i, col);
    }
    hMesh.instanceMatrix.needsUpdate = true;
    dMesh.instanceMatrix.needsUpdate = true;
    if (dMesh.instanceColor) dMesh.instanceColor.needsUpdate = true;
    hMesh.count = points.length;
    dMesh.count = points.length;
  }, [points, radius, colormapName, flipColormap]);

  if (!active || points.length === 0) return null;

  return (
    <group>
      <instancedMesh ref={haloRef} args={[geo, haloMat, points.length]} frustumCulled={false} renderOrder={4} />
      <instancedMesh ref={dotRef} args={[geo, dotMat, points.length]} frustumCulled={false} renderOrder={5} />
    </group>
  );
};
