"use client";

import React, { useEffect, useMemo } from "react";
import * as THREE from "three/webgpu";
import { Fn, abs, clamp, dot, float, normalize, normalView, positionViewDirection, pow, vec3, vec4 } from "three/tsl";
import { useTheme } from "next-themes";

function mulberry32(seed: number) {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * A1 · Obsidian Atmospheric Halo deep-space backdrop (2048x1024 equirectangular).
 * Single BackSide sphere draw call (100% WebGPU-safe, zero square GL points):
 * - Deep midnight-obsidian gradient (#04060c -> #0a1220 -> #05070e, never harsh pure black)
 * - Whisper-soft multi-puff tilted galactic dust veil (2–5% luminance, slate-blue & subtle warm core)
 * - Multi-depth Kelvin star hierarchy (4,200 dust + 620 medium + 64 soft-halo guide stars)
 */
function buildStarfieldTexture(): THREE.CanvasTexture {
  const w = 2048;
  const h = 1024;
  const canvas = document.createElement("canvas");
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext("2d")!;

  const bg = ctx.createLinearGradient(0, 0, 0, h);
  bg.addColorStop(0.0, "#04060c");
  bg.addColorStop(0.32, "#070d18");
  bg.addColorStop(0.5, "#0a1220");
  bg.addColorStop(0.68, "#070d18");
  bg.addColorStop(1.0, "#05070e");
  ctx.fillStyle = bg;
  ctx.fillRect(0, 0, w, h);

  const rand = mulberry32(1602026);

  // Subtle multi-layered galactic dust veil (tilted ~26°, ultra-restrained 2–5% opacity)
  ctx.save();
  ctx.translate(w * 0.5, h * 0.5);
  ctx.rotate(-0.45);
  for (let i = 0; i < 18; i++) {
    const ox = (rand() - 0.5) * w * 1.05;
    const oy = (rand() - 0.5) * h * 0.14;
    const rx = 180 + rand() * 340;
    const isWarmCore = Math.abs(ox) < w * 0.18 && rand() > 0.45;
    const grad = ctx.createRadialGradient(ox, oy, 8, ox, oy, rx);
    if (isWarmCore) {
      grad.addColorStop(0.0, "rgba(168, 152, 140, 0.032)");
      grad.addColorStop(0.45, "rgba(104, 128, 168, 0.018)");
      grad.addColorStop(1.0, "rgba(0, 0, 0, 0)");
    } else {
      grad.addColorStop(0.0, "rgba(116, 148, 198, 0.036)");
      grad.addColorStop(0.42, "rgba(74, 102, 152, 0.018)");
      grad.addColorStop(1.0, "rgba(0, 0, 0, 0)");
    }
    ctx.save();
    ctx.scale(1.0, 0.34);
    ctx.fillStyle = grad;
    ctx.beginPath();
    ctx.arc(ox, oy / 0.34, rx, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
  }
  ctx.restore();

  // Natural Kelvin starlight palette (no neon rainbows)
  const palette: [number, number, number][] = [
    [224, 236, 255], // crisp blue-white
    [255, 248, 236], // warm solar ivory
    [198, 219, 252], // cool B/A star
    [255, 228, 198], // gentle amber K star
    [240, 244, 252], // neutral starlight
  ];

  // 1) Faint deep background dust stars (4,200 pinpoints)
  for (let i = 0; i < 4200; i++) {
    const x = rand() * w;
    const y = (Math.acos(2 * rand() - 1) / Math.PI) * h;
    const [r, g, b] = palette[Math.floor(rand() * palette.length)];
    const alpha = 0.11 + Math.pow(rand(), 2.3) * 0.30;
    const rad = 0.32 + rand() * 0.34;
    ctx.fillStyle = `rgba(${r},${g},${b},${alpha.toFixed(3)})`;
    ctx.beginPath();
    ctx.arc(x, y, rad, 0, Math.PI * 2);
    ctx.fill();
  }

  // 2) Medium crisp stars (620 stars)
  for (let i = 0; i < 620; i++) {
    const x = rand() * w;
    const y = (Math.acos(2 * rand() - 1) / Math.PI) * h;
    const [r, g, b] = palette[Math.floor(rand() * palette.length)];
    const alpha = 0.34 + Math.pow(rand(), 1.7) * 0.44;
    const rad = 0.52 + rand() * 0.42;
    ctx.fillStyle = `rgba(${r},${g},${b},${alpha.toFixed(3)})`;
    ctx.beginPath();
    ctx.arc(x, y, rad, 0, Math.PI * 2);
    ctx.fill();
  }

  // 3) Restrained bright guide stars (64 crisp pinpoints with tight optical falloff)
  for (let i = 0; i < 64; i++) {
    const x = rand() * w;
    const y = (Math.acos(2 * rand() - 1) / Math.PI) * h;
    const [r, g, b] = palette[Math.floor(rand() * palette.length)];
    const core = 0.65 + rand() * 0.42;
    const halo = core * 2.9;
    const grad = ctx.createRadialGradient(x, y, 0, x, y, halo);
    grad.addColorStop(0.0, `rgba(${r},${g},${b},0.92)`);
    grad.addColorStop(0.28, `rgba(${r},${g},${b},0.28)`);
    grad.addColorStop(0.65, `rgba(${r},${g},${b},0.06)`);
    grad.addColorStop(1.0, `rgba(${r},${g},${b},0)`);
    ctx.fillStyle = grad;
    ctx.beginPath();
    ctx.arc(x, y, halo, 0, Math.PI * 2);
    ctx.fill();
  }

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.mapping = THREE.EquirectangularReflectionMapping;
  tex.anisotropy = 4;
  tex.needsUpdate = true;
  return tex;
}

/**
 * Whisper-soft Rayleigh atmospheric Fresnel halo hugging Earth's horizon limb.
 * Outer BackSide shell (R=1.10): intensity peaks just outside the globe limb (R=1.00)
 * and feathers cleanly to 0 at R=1.10 — zero harsh neon ring.
 */
function createAtmosphereMaterial(): THREE.NodeMaterial {
  const mat = new THREE.NodeMaterial();
  mat.side = THREE.BackSide;
  mat.transparent = true;
  mat.depthWrite = false;
  mat.depthTest = true;
  mat.blending = THREE.AdditiveBlending;
  mat.colorNode = Fn(() => {
    const ndv = abs(dot(normalize(normalView), normalize(positionViewDirection)));
    const rim = pow(clamp(ndv.mul(2.35), float(0.0), float(1.0)), float(3.2));
    const scatterColor = vec3(0.42, 0.66, 0.90);
    return vec4(scatterColor.mul(rim).mul(0.55), rim.mul(0.52));
  })();
  return mat;
}

/**
 * Renders the A1 Obsidian Atmospheric Halo backdrop ONLY in Sphere view and dark theme.
 * Non-interactive (raycast disabled) and never obscures ocean data or UI.
 */
export const Starfield: React.FC = () => {
  const { resolvedTheme } = useTheme();
  const isDark = resolvedTheme !== "light";

  const texture = useMemo(() => {
    if (typeof document === "undefined") return null;
    return buildStarfieldTexture();
  }, []);

  const atmosMat = useMemo(() => {
    if (typeof document === "undefined") return null;
    return createAtmosphereMaterial();
  }, []);

  useEffect(() => {
    return () => {
      texture?.dispose();
    };
  }, [texture]);

  useEffect(() => {
    return () => {
      atmosMat?.dispose();
    };
  }, [atmosMat]);

  if (!isDark || !texture) return null;

  return (
    <group>
      {/* Deep-space starfield dome */}
      <mesh renderOrder={-100} frustumCulled={false} raycast={() => null}>
        <sphereGeometry args={[42, 48, 32]} />
        <meshBasicMaterial
          map={texture}
          side={THREE.BackSide}
          depthWrite={false}
          depthTest={true}
          fog={false}
          toneMapped={false}
        />
      </mesh>
      {/* Restrained Rayleigh atmospheric Fresnel rim halo */}
      {atmosMat && (
        <mesh renderOrder={-10} raycast={() => null}>
          <sphereGeometry args={[1.10, 64, 48]} />
          <primitive object={atmosMat} attach="material" />
        </mesh>
      )}
    </group>
  );
};
