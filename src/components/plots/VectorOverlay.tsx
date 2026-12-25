"use client";

import React, { useEffect, useMemo, useState } from "react";
import * as THREE from "three/webgpu";
import { usePlotStore } from "@/stores/PlotStore";
import { useGlobalStore } from "@/stores/GlobalStore";
import { useZarrStore } from "@/stores/ZarrStore";
import { useGeoDimAxis } from "@/hooks";

function geoToSphere(lon: number, lat: number, r = 1.015): THREE.Vector3 {
  const radLat = (lat * Math.PI) / 180;
  const radLon = (-lon * Math.PI) / 180;
  return new THREE.Vector3(
    Math.cos(radLat) * Math.cos(radLon) * r,
    Math.sin(radLat) * r,
    Math.cos(radLat) * Math.sin(radLon) * r
  );
}

const U_RE = /^(u|uo|uwnd|u10|u_vel|tau_x|taux|eastward)/i;
const V_RE = /^(v|vo|vwnd|v10|v_vel|tau_y|tauy|northward)/i;

/**
 * 3D/2D Vector Field Overlay (Arrows / Streamlines) rendered in WebGPU scene space.
 * Supports Sphere and equirectangular FlatMap.
 */
export const VectorOverlay = () => {
  const show = usePlotStore((s) => s.showVectorOverlay);
  const mode = usePlotStore((s) => s.vectorMode);
  const uName = usePlotStore((s) => s.vectorUName);
  const vName = usePlotStore((s) => s.vectorVName);
  const stride = usePlotStore((s) => s.vectorStride);
  const scale = usePlotStore((s) => s.vectorScale);
  const color = usePlotStore((s) => s.vectorColor);
  const plotType = usePlotStore((s) => s.plotType);
  const sliceZPos = usePlotStore((s) => s.sliceZPos);
  const { variables, shape, dataShape, flipY } = useGlobalStore();
  const ncModule = useZarrStore((s) => s.ncModule);
  const { xArray, yArray } = useGeoDimAxis();

  const [uvData, setUvData] = useState<{ u: ArrayLike<number>; v: ArrayLike<number>; ny: number; nx: number } | null>(null);

  useEffect(() => {
    if (!show || !ncModule) { setUvData(null); return; }
    const uVar = uName || variables.find((v) => U_RE.test(v));
    const vVar = vName || variables.find((v) => V_RE.test(v));
    if (!uVar || !vVar) { setUvData(null); return; }
    let cancelled = false;
    (async () => {
      try {
        const uInfo = await ncModule.getVariableInfo?.(uVar);
        const s: number[] = uInfo?.shape ?? dataShape;
        const is3 = s.length >= 3;
        const nz = is3 ? s[0] : 1;
        const ny = is3 ? s[1] : s[0];
        const nx = is3 ? s[2] : s[1];
        const z = Math.max(0, Math.min(nz - 1, Math.round(sliceZPos * Math.max(nz - 1, 1))));
        const starts = is3 ? [z, 0, 0] : [0, 0];
        const counts = is3 ? [1, ny, nx] : [ny, nx];
        const [uArr, vArr] = await Promise.all([
          ncModule.getSlicedVariableArray(uVar, starts, counts),
          ncModule.getSlicedVariableArray(vVar, starts, counts),
        ]);
        if (!cancelled) setUvData({ u: uArr, v: vArr, ny, nx });
      } catch {
        if (!cancelled) setUvData(null);
      }
    })();
    return () => { cancelled = true; };
  }, [show, ncModule, uName, vName, variables, dataShape, sliceZPos]);

  const geometry = useMemo(() => {
    if (!show || !uvData || !xArray || !yArray) return null;
    if (plotType !== "sphere" && plotType !== "flat") return null;
    const { u, v, ny, nx } = uvData;
    const st = Math.max(2, Math.round(stride));
    const pts: number[] = [];

    const toPos = (lon: number, lat: number): THREE.Vector3 => {
      if (plotType === "sphere") {
        return geoToSphere(lon, lat, 1.015);
      }
      const x = (((lon + 180) % 360 + 360) % 360 - 180) / 180 * (shape.x * 0.5);
      const y = (lat / 90) * (shape.y * 0.5);
      return new THREE.Vector3(x, y, 0.03);
    };

    // Estimate RMS speed for auto-normalized arrow lengths
    let sumSq = 0, cnt = 0;
    for (let i = 0; i < u.length; i += st) {
      const ui = Number(u[i]), vi = Number(v[i]);
      if (Number.isFinite(ui) && Number.isFinite(vi)) { sumSq += ui * ui + vi * vi; cnt++; }
    }
    const rms = cnt > 0 ? Math.sqrt(sumSq / cnt) : 1;
    const degScale = (plotType === "sphere" ? 6.0 : 5.0) * scale / Math.max(rms, 1e-6);

    if (mode === "arrows") {
      for (let r = 0; r < ny; r += st) {
        const rawR = flipY ? ny - 1 - r : r;
        const lat = Number(yArray[r]);
        if (!Number.isFinite(lat)) continue;
        for (let c = 0; c < nx; c += st) {
          const lon = Number(xArray[c]);
          if (!Number.isFinite(lon)) continue;
          const idx = rawR * nx + c;
          const uu = Number(u[idx]), vv = Number(v[idx]);
          if (!Number.isFinite(uu) || !Number.isFinite(vv)) continue;
          const mag = Math.hypot(uu, vv);
          if (mag < rms * 0.05) continue;
          const dLon = Math.max(-18, Math.min(18, uu * degScale));
          const dLat = Math.max(-12, Math.min(12, vv * degScale));
          const p0 = toPos(lon, lat);
          const p1 = toPos(lon + dLon, Math.max(-88, Math.min(88, lat + dLat)));
          pts.push(p0.x, p0.y, p0.z, p1.x, p1.y, p1.z);
          // Simple arrow head wings
          const dir = p1.clone().sub(p0).multiplyScalar(0.32);
          const perp = plotType === "sphere"
            ? dir.clone().cross(p1.clone().normalize()).multiplyScalar(0.55)
            : new THREE.Vector3(-dir.y, dir.x, 0).multiplyScalar(0.55);
          const w1 = p1.clone().sub(dir).add(perp);
          const w2 = p1.clone().sub(dir).sub(perp);
          pts.push(p1.x, p1.y, p1.z, w1.x, w1.y, w1.z);
          pts.push(p1.x, p1.y, p1.z, w2.x, w2.y, w2.z);
        }
      }
    } else {
      // Short streamlines integrated via 4 Euler steps
      const sampleUV = (lon: number, lat: number): [number, number] | null => {
        const y0 = Number(yArray[0]), y1 = Number(yArray[ny - 1]);
        const x0 = Number(xArray[0]), x1 = Number(xArray[nx - 1]);
        const r = Math.round(((lat - y0) / (y1 - y0 || 1)) * (ny - 1));
        const c = Math.round(((lon - x0) / (x1 - x0 || 1)) * (nx - 1));
        if (r < 0 || r >= ny || c < 0 || c >= nx) return null;
        const rawR = flipY ? ny - 1 - r : r;
        const uu = Number(u[rawR * nx + c]), vv = Number(v[rawR * nx + c]);
        return Number.isFinite(uu) && Number.isFinite(vv) ? [uu, vv] : null;
      };
      for (let r = 0; r < ny; r += Math.round(st * 1.3)) {
        const startLat = Number(yArray[r]);
        if (!Number.isFinite(startLat)) continue;
        for (let c = 0; c < nx; c += Math.round(st * 1.3)) {
          let lon = Number(xArray[c]);
          let lat = startLat;
          if (!Number.isFinite(lon)) continue;
          for (let step = 0; step < 5; step++) {
            const uv = sampleUV(lon, lat);
            if (!uv) break;
            const dLon = Math.max(-8, Math.min(8, uv[0] * degScale * 0.45));
            const dLat = Math.max(-6, Math.min(6, uv[1] * degScale * 0.45));
            const nLon = lon + dLon;
            const nLat = Math.max(-88, Math.min(88, lat + dLat));
            if (Math.abs(nLon - lon) > 120) break;
            const p0 = toPos(lon, lat);
            const p1 = toPos(nLon, nLat);
            pts.push(p0.x, p0.y, p0.z, p1.x, p1.y, p1.z);
            lon = nLon; lat = nLat;
          }
        }
      }
    }

    if (pts.length === 0) return null;
    const geo = new THREE.BufferGeometry();
    geo.setAttribute("position", new THREE.Float32BufferAttribute(pts, 3));
    return geo;
  }, [show, uvData, xArray, yArray, plotType, stride, scale, mode, shape.x, shape.y, flipY]);

  const material = useMemo(
    () => new THREE.LineBasicMaterial({ color, transparent: true, opacity: 0.85, depthWrite: false }),
    [color]
  );

  const lineSegs = useMemo(() => {
    if (!geometry) return null;
    const obj = new THREE.LineSegments(geometry, material);
    obj.renderOrder = 5;
    return obj;
  }, [geometry, material]);

  useEffect(() => () => { geometry?.dispose(); }, [geometry]);
  useEffect(() => () => { material.dispose(); }, [material]);

  if (!show || !lineSegs) return null;
  return <primitive object={lineSegs} />;
};
