"use client";

import React, { useEffect, useMemo } from "react";
import * as THREE from "three/webgpu";
import { useShallow } from "zustand/shallow";
import { useGlobalStore } from "@/stores/GlobalStore";
import { usePlotStore } from "@/stores/PlotStore";
import { useAnalysisStore } from "@/stores/AnalysisStore";
import { useColormapStore } from "@/stores/ColormapStore";
import { useValueScales } from "@/hooks";
import { GetCurrentArray } from "@/lib/helpers";
import { buildIsosurfaceGeometry } from "@/lib/isosurface";
import { sampleColormap } from "@/gpu/textures/colormap";
import { safeInvalidate as invalidate } from "@/lib/safeInvalidate";

/**
 * 3D Isosurface overlay rendered inside DataCube's local coordinate frame.
 * Inherits DataCube's depth/time rotation and flipDepthZ automatically.
 */
export const IsosurfaceMesh = ({
  flipDepthZ,
  flipY,
}: {
  flipDepthZ: boolean;
  flipY: boolean;
}) => {
  const { dataShape, shape, scalingFactors, isFlat } = useGlobalStore(
    useShallow((s) => ({
      dataShape: s.dataShape,
      shape: s.shape,
      scalingFactors: s.scalingFactors,
      isFlat: s.isFlat,
    }))
  );
  const {
    showIsoSurface,
    isoThreshold,
    isoOpacity,
    isoColor,
    isoUseColormap,
    plotType,
  } = usePlotStore(
    useShallow((s) => ({
      showIsoSurface: s.showIsoSurface,
      isoThreshold: s.isoThreshold,
      isoOpacity: s.isoOpacity,
      isoColor: s.isoColor,
      isoUseColormap: s.isoUseColormap,
      plotType: s.plotType,
    }))
  );
  const { analysisMode, analysisArray } = useAnalysisStore(
    useShallow((s) => ({
      analysisMode: s.analysisMode,
      analysisArray: s.analysisArray,
    }))
  );
  const { colormap, colormapName, flipColormap } = useColormapStore(
    useShallow((s) => ({
      colormap: s.colormap,
      colormapName: s.colormapName,
      flipColormap: s.flipColormap,
    }))
  );
  const valueScales = useValueScales();

  const isValid = showIsoSurface && !isFlat && plotType === "volume" && dataShape.length >= 3;
  const sf = Math.pow(10, scalingFactors[0] ?? 0);

  const geometry = useMemo(() => {
    if (!isValid) return null;
    const raw = analysisMode && analysisArray.length > 1 ? analysisArray : GetCurrentArray();
    if (!raw || raw.length < 8) return null;
    const sliceStride = (dataShape[1] ?? 0) * (dataShape[2] ?? 0);
    const effNz = sliceStride > 0 ? Math.max(1, Math.min(dataShape[0], Math.floor(raw.length / sliceStride))) : dataShape[0];
    if (effNz < 2) return null;
    const rawThreshold = isoThreshold / sf;
    // Pass flipY=false because DataCube wraps IsosurfaceMesh inside <group scale={[1, flipY ? -1 : 1, 1]}>.
    // Passing flipY=true here would double-invert descending-latitude datasets (ERA5/CMIP6/OISST)!
    return buildIsosurfaceGeometry(
      raw,
      [effNz, dataShape[1], dataShape[2]],
      shape,
      rawThreshold,
      flipDepthZ,
      false,
      56
    );
  }, [isValid, isoThreshold, dataShape, shape.x, shape.y, shape.z, flipDepthZ, flipY, analysisMode, analysisArray, sf]);

  const resolvedColor = useMemo(() => {
    if (!isoUseColormap) return new THREE.Color(isoColor);
    const minV = valueScales.minVal * Math.pow(10, scalingFactors[0] ?? 0);
    const maxV = valueScales.maxVal * Math.pow(10, scalingFactors[0] ?? 0);
    const span = maxV - minV;
    const t = span > 0 ? Math.max(0, Math.min(1, (isoThreshold - minV) / span)) : 0.5;
    const [r, g, b] = sampleColormap(t, colormap as THREE.DataTexture);
    return new THREE.Color().setRGB(r, g, b).convertSRGBToLinear();
  }, [isoUseColormap, isoColor, isoThreshold, valueScales, scalingFactors, colormap, colormapName, flipColormap]);

  const material = useMemo(() => {
    return new THREE.MeshStandardMaterial({
      color: resolvedColor,
      transparent: isoOpacity < 0.99,
      opacity: isoOpacity,
      roughness: 0.35,
      metalness: 0.08,
      side: THREE.DoubleSide,
      depthWrite: isoOpacity >= 0.75,
    });
  }, [resolvedColor, isoOpacity]);

  useEffect(() => {
    invalidate();
    return () => {
      if (geometry) geometry.dispose();
    };
  }, [geometry]);

  useEffect(() => {
    invalidate();
    return () => {
      material.dispose();
    };
  }, [material]);

  if (!isValid || !geometry) return null;

  return (
    <group>
      <ambientLight intensity={0.75} />
      <directionalLight position={[4, 6, 5]} intensity={1.05} />
      <directionalLight position={[-4, -3, -5]} intensity={0.45} />
      <mesh geometry={geometry} material={material} renderOrder={4} />
    </group>
  );
};
