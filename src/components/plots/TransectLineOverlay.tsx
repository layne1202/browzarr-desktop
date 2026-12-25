"use client";
import React, { useEffect, useMemo } from "react";
import * as THREE from "three";
import proj4 from "proj4";
import { usePlotStore } from "@/stores/PlotStore";
import { useGlobalStore } from "@/stores/GlobalStore";
import { useShallow } from "zustand/shallow";
import { buildGreatCirclePath } from "@/lib/transect";
import { DEFAULT_NATIVE_CRS } from "@/data/geo/projectionPresets";
import { getAxisIndices } from "@/hooks/useAxisIndices";

function geoToSphere(lon: number, lat: number, r = 1.006): THREE.Vector3 {
  const radLat = (lat * Math.PI) / 180;
  const radLon = (-lon * Math.PI) / 180;
  return new THREE.Vector3(
    Math.cos(radLat) * Math.cos(radLon) * r,
    Math.sin(radLat) * r,
    Math.cos(radLat) * Math.sin(radLon) * r
  );
}

function geoToFlat(
  lon: number,
  lat: number,
  shape: THREE.Vector3,
  destCRS: string | undefined,
  nativeCRS: string | undefined,
  xBounds: [number, number],
  yBounds: [number, number]
): THREE.Vector3 | null {
  const halfW = 1;
  const halfH = shape.x > 0 ? shape.y / shape.x : 0.5;
  let px = lon;
  let py = lat;
  if (destCRS) {
    try {
      const fwd = proj4(nativeCRS || DEFAULT_NATIVE_CRS, destCRS).forward([lon, lat]);
      if (!Number.isFinite(fwd[0]) || !Number.isFinite(fwd[1])) return null;
      px = fwd[0];
      py = fwd[1];
    } catch {
      return null;
    }
  }
  const xSpan = xBounds[1] - xBounds[0];
  const ySpan = yBounds[1] - yBounds[0];
  if (Math.abs(xSpan) < 1e-12 || Math.abs(ySpan) < 1e-12) return null;
  const fx = (px - xBounds[0]) / xSpan;
  const fy = (py - yBounds[0]) / ySpan;
  if (fx < -0.02 || fx > 1.02 || fy < -0.02 || fy > 1.02) return null;
  return new THREE.Vector3(-halfW + fx * (2 * halfW), -halfH + fy * (2 * halfH), 0.015);
}

/**
 * Displays picked A→B transect endpoints and great-circle arc on BOTH Sphere and FlatMap views.
 */
export const TransectLineOverlay = () => {
  const { transectPoints, plotType, destCRS, nativeCRS } = usePlotStore(
    useShallow((s) => ({
      transectPoints: s.transectPoints,
      plotType: s.plotType,
      destCRS: s.destCRS,
      nativeCRS: s.nativeCRS,
    }))
  );
  const { borderCompatible, shape, axisDimArrays, flipY } = useGlobalStore(
    useShallow((s) => ({
      borderCompatible: s.borderCompatible,
      shape: s.shape,
      axisDimArrays: s.axisDimArrays,
      flipY: s.flipY,
    }))
  );

  const isSphere = plotType === "sphere";
  const isFlat = plotType === "flat";
  const visible = (isSphere || isFlat) && borderCompatible && transectPoints.length > 0;

  const { xBounds, yBounds } = useMemo((): { xBounds: [number, number]; yBounds: [number, number] } => {
    const { xIdx, yIdx } = getAxisIndices();
    const xa = axisDimArrays[xIdx];
    const ya = axisDimArrays[yIdx];
    if (!xa?.length || !ya?.length) return { xBounds: [-180, 180], yBounds: [-90, 90] };
    const x0 = Number(xa[0]);
    const x1 = Number(xa[xa.length - 1]);
    const y0 = Number(ya[0]);
    const y1 = Number(ya[ya.length - 1]);
    // For native un-reprojected descending-lat arrays, yArray runs top->bottom; flip display bounds cleanly.
    const lowY = Math.min(y0, y1);
    const highY = Math.max(y0, y1);
    return {
      xBounds: [x0, x1],
      yBounds: destCRS && flipY ? [lowY, highY] : [lowY, highY],
    };
  }, [axisDimArrays, destCRS, flipY]);

  const toWorld = useMemo(() => {
    if (isSphere) return (lon: number, lat: number, r = 1.012) => geoToSphere(lon, lat, r);
    return (lon: number, lat: number) => geoToFlat(lon, lat, shape, destCRS, nativeCRS, xBounds, yBounds);
  }, [isSphere, shape.x, shape.y, destCRS, nativeCRS, xBounds, yBounds]);

  const lineObj = useMemo(() => {
    if (!visible || transectPoints.length < 2) return null;
    const rawPts = buildGreatCirclePath(transectPoints[0], transectPoints[1], 80);
    const segPositions: number[] = [];
    let prev: THREE.Vector3 | null = null;
    for (const p of rawPts) {
      const w = toWorld(p.lon, p.lat, 1.008);
      if (!w) { prev = null; continue; }
      if (prev) {
        // Avoid horizontal wrap-jump line across the ±180° edge on flat maps
        if (isFlat && Math.abs(w.x - prev.x) > 0.8) {
          prev = w;
          continue;
        }
        segPositions.push(prev.x, prev.y, prev.z, w.x, w.y, w.z);
      }
      prev = w;
    }
    if (segPositions.length === 0) return null;
    const geo = new THREE.BufferGeometry();
    geo.setAttribute("position", new THREE.Float32BufferAttribute(segPositions, 3));
    const mat = new THREE.LineBasicMaterial({ color: "#38bdf8", linewidth: 2 });
    return new THREE.LineSegments(geo, mat);
  }, [visible, transectPoints, toWorld, isFlat]);

  useEffect(() => {
    return () => {
      if (lineObj) {
        lineObj.geometry.dispose();
        (lineObj.material as THREE.Material).dispose();
      }
    };
  }, [lineObj]);

  if (!visible) return null;

  return (
    <group>
      {transectPoints.map((pt, idx) => {
        const pos = toWorld(pt.lon, pt.lat, 1.012);
        if (!pos) return null;
        return (
          <mesh key={`tp-${idx}`} position={pos}>
            <sphereGeometry args={[isSphere ? 0.022 : 0.028, 16, 16]} />
            <meshBasicMaterial color={idx === 0 ? "#22c55e" : "#f97316"} />
          </mesh>
        );
      })}
      {lineObj && <primitive object={lineObj} />}
    </group>
  );
};
