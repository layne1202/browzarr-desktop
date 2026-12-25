"use client";

import React, { useEffect, useMemo } from "react";
import * as THREE from "three/webgpu";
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
 * Generates an understated, realistic equirectangular deep-space starfield texture
 * (2048x1024). Uses a single BackSide sphere draw call so it is 100% WebGPU-safe,
 * produces anti-aliased pinpoints (zero harsh square GL points), and rotates naturally
 * with the globe during the 2.6s reveal orbit.
 */
function buildStarfieldTexture(): THREE.CanvasTexture {
  const w = 2048;
  const h = 1024;
  const canvas = document.createElement("canvas");
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext("2d")!;

  // Very restrained deep-space gradient (midnight slate, never pure black harshness)
  const bg = ctx.createLinearGradient(0, 0, 0, h);
  bg.addColorStop(0.0, "#05070d");
  bg.addColorStop(0.5, "#080c14");
  bg.addColorStop(1.0, "#05070d");
  ctx.fillStyle = bg;
  ctx.fillRect(0, 0, w, h);

  const rand = mulberry32(1602026);

  // Subtle Milky Way galactic band (whisper-soft 3-6% luminance, tilted ~28°)
  ctx.save();
  ctx.translate(w * 0.5, h * 0.5);
  ctx.rotate(-0.46);
  const mw = ctx.createRadialGradient(0, 0, 24, 0, 0, w * 0.58);
  mw.addColorStop(0.0, "rgba(130, 158, 210, 0.065)");
  mw.addColorStop(0.32, "rgba(96, 126, 182, 0.032)");
  mw.addColorStop(0.68, "rgba(56, 78, 124, 0.012)");
  mw.addColorStop(1.0, "rgba(0, 0, 0, 0)");
  ctx.scale(1.0, 0.22);
  ctx.fillStyle = mw;
  ctx.beginPath();
  ctx.arc(0, 0, w * 0.58, 0, Math.PI * 2);
  ctx.fill();
  ctx.restore();

  // Realistic spectral star palette (subtle tints — no neon rainbows)
  const palette: [number, number, number][] = [
    [232, 240, 255], // crisp blue-white
    [255, 250, 242], // warm solar white
    [206, 224, 255], // cool B/A star
    [255, 232, 206], // gentle K/amber star
    [244, 246, 255], // neutral starlight
  ];

  // 1) Faint background dust stars (~3,200 razor-sharp pinpoints)
  for (let i = 0; i < 3200; i++) {
    const x = rand() * w;
    // Concentrate slightly away from poles via acos sampling for uniform spherical density
    const y = (Math.acos(2 * rand() - 1) / Math.PI) * h;
    const [r, g, b] = palette[Math.floor(rand() * palette.length)];
    const alpha = 0.14 + Math.pow(rand(), 2.1) * 0.34;
    const rad = 0.38 + rand() * 0.35;
    ctx.fillStyle = `rgba(${r},${g},${b},${alpha.toFixed(3)})`;
    ctx.beginPath();
    ctx.arc(x, y, rad, 0, Math.PI * 2);
    ctx.fill();
  }

  // 2) Medium crisp stars (~520 stars)
  for (let i = 0; i < 520; i++) {
    const x = rand() * w;
    const y = (Math.acos(2 * rand() - 1) / Math.PI) * h;
    const [r, g, b] = palette[Math.floor(rand() * palette.length)];
    const alpha = 0.38 + Math.pow(rand(), 1.6) * 0.44;
    const rad = 0.55 + rand() * 0.45;
    ctx.fillStyle = `rgba(${r},${g},${b},${alpha.toFixed(3)})`;
    ctx.beginPath();
    ctx.arc(x, y, rad, 0, Math.PI * 2);
    ctx.fill();
  }

  // 3) Restrained bright guide stars (~48 crisp stars with tight diamond-soft halo)
  for (let i = 0; i < 48; i++) {
    const x = rand() * w;
    const y = (Math.acos(2 * rand() - 1) / Math.PI) * h;
    const [r, g, b] = palette[Math.floor(rand() * palette.length)];
    const core = 0.65 + rand() * 0.45;
    const halo = core * 2.4;
    const grad = ctx.createRadialGradient(x, y, 0, x, y, halo);
    grad.addColorStop(0.0, `rgba(${r},${g},${b},0.92)`);
    grad.addColorStop(0.3, `rgba(${r},${g},${b},0.32)`);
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
 * Renders an understated astronomical backdrop ONLY in Sphere view and dark theme.
 * Non-interactive (raycast disabled) and never obscures ocean data or UI.
 */
export const Starfield: React.FC = () => {
  const { resolvedTheme } = useTheme();
  const isDark = resolvedTheme !== "light";

  const texture = useMemo(() => {
    if (typeof document === "undefined") return null;
    return buildStarfieldTexture();
  }, []);

  useEffect(() => {
    return () => {
      texture?.dispose();
    };
  }, [texture]);

  if (!isDark || !texture) return null;

  return (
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
  );
};
