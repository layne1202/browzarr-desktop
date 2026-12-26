"use client";

import React, { useEffect, useMemo, useRef } from "react";
import { useFrame, useThree } from "@react-three/fiber";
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

/** Fast tileable 2D value noise for seamless Milky Way galactic dust clouds. */
function makeNoise2D(seed: number) {
  const rand = mulberry32(seed);
  const N = 64;
  const g = new Float32Array(N * N);
  for (let i = 0; i < g.length; i++) g[i] = rand();
  const sample = (x: number, y: number) => {
    const xi = ((Math.floor(x) % N) + N) % N;
    const yi = ((Math.floor(y) % N) + N) % N;
    const xf = x - Math.floor(x);
    const yf = y - Math.floor(y);
    const ux = xf * xf * (3 - 2 * xf);
    const uy = yf * yf * (3 - 2 * yf);
    const x1 = (xi + 1) % N;
    const y1 = (yi + 1) % N;
    const a = g[yi * N + xi];
    const b = g[yi * N + x1];
    const c = g[y1 * N + xi];
    const d = g[y1 * N + x1];
    return a + (b - a) * ux + (c - a) * uy + (a - b - c + d) * ux * uy;
  };
  return (x: number, y: number) =>
    sample(x, y) * 0.50 +
    sample(x * 2.03 + 7.1, y * 2.01 + 3.4) * 0.28 +
    sample(x * 4.07 + 13.7, y * 4.05 + 11.2) * 0.14 +
    sample(x * 8.11 + 21.3, y * 8.09 + 5.9) * 0.08;
}

/**
 * True-to-A1 Obsidian Atmospheric Halo sky dome (4096x2048 equirectangular).
 * - Deep midnight-obsidian gradient (#04070e -> #0b1424 -> #04070e)
 * - Clearly perceptible tilted Milky Way band with fBM nebulosity & dark dust rift
 * - High-DPI crisp Kelvin starfield sized so stars stay razor-sharp at fov=50°
 */
function buildStarfieldTexture(): THREE.CanvasTexture {
  const w = 4096;
  const h = 2048;
  const canvas = document.createElement("canvas");
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext("2d")!;

  const bg = ctx.createLinearGradient(0, 0, 0, h);
  bg.addColorStop(0.0, "#04070e");
  bg.addColorStop(0.30, "#070f1c");
  bg.addColorStop(0.50, "#0b1627");
  bg.addColorStop(0.70, "#070f1c");
  bg.addColorStop(1.0, "#04070e");
  ctx.fillStyle = bg;
  ctx.fillRect(0, 0, w, h);

  // Render smooth fBM Milky Way galactic band + dark dust lane onto a compact grid and scale smoothly
  const mwW = 512;
  const mwH = 256;
  const mwCanvas = document.createElement("canvas");
  mwCanvas.width = mwW;
  mwCanvas.height = mwH;
  const mwCtx = mwCanvas.getContext("2d")!;
  const img = mwCtx.createImageData(mwW, mwH);
  const fbm = makeNoise2D(202601);
  const fbmDust = makeNoise2D(99117);

  for (let py = 0; py < mwH; py++) {
    const v = py / mwH;
    const lat = (v - 0.5) * Math.PI; // -pi/2 .. pi/2
    for (let px = 0; px < mwW; px++) {
      const u = px / mwW;
      const lon = u * Math.PI * 2;
      // Seamless galactic plane tilted ~28°
      const galLat = Math.asin(
        Math.max(-1, Math.min(1, Math.sin(lat) * Math.cos(0.49) - Math.cos(lat) * Math.sin(0.49) * Math.sin(lon - 0.7)))
      );
      const band = Math.exp(-(galLat * galLat) / (2 * 0.20 * 0.20));
      if (band < 0.01) continue;

      const nx = Math.cos(lon) * 2.8 + 4.0;
      const ny = Math.sin(lon) * 2.8 + lat * 3.2 + 4.0;
      const cloud = fbm(nx, ny);
      const dust = fbmDust(nx * 1.9 + 2.3, ny * 2.4 - 1.1);
      // Dark central dust rift inside the Milky Way core
      const rift = Math.exp(-(galLat * galLat) / (2 * 0.055 * 0.055)) * Math.max(0, dust - 0.44) * 1.65;
      const coreMod = 0.55 + 0.45 * Math.cos(lon - 1.9);
      const lum = Math.max(0, band * coreMod * (0.28 + 0.92 * cloud) - rift * 0.55);

      const idx = (py * mwW + px) * 4;
      // Cool silver-cerulean galactic glow with whisper of warm core tone
      const warm = Math.max(0, Math.min(1, cloud - 0.48)) * coreMod * 0.35;
      img.data[idx] = Math.min(255, Math.round((86 + warm * 64) * lum));
      img.data[idx + 1] = Math.min(255, Math.round((118 + warm * 24) * lum));
      img.data[idx + 2] = Math.min(255, Math.round((168 - warm * 10) * lum));
      img.data[idx + 3] = Math.min(255, Math.round(135 * lum));
    }
  }
  mwCtx.putImageData(img, 0, 0);
  ctx.save();
  ctx.globalCompositeOperation = "screen";
  ctx.filter = "blur(6px)";
  ctx.drawImage(mwCanvas, 0, 0, w, h);
  ctx.filter = "none";
  ctx.globalAlpha = 0.65;
  ctx.drawImage(mwCanvas, 0, 0, w, h);
  ctx.restore();

  const rand = mulberry32(1602026);
  const palette: [number, number, number][] = [
    [226, 238, 255], // blue-white
    [255, 249, 238], // warm solar ivory
    [194, 218, 255], // cool B/A star
    [255, 224, 188], // soft amber K star
    [244, 247, 255], // neutral starlight
  ];

  // 1) Crisp background stars (6,500 — sized 0.7..1.2px at 4K so they survive fov=50° magnification!)
  for (let i = 0; i < 6500; i++) {
    const x = rand() * w;
    // Slight realistic concentration along galactic band (~35% galactic, ~65% uniform sphere)
    let y: number;
    if (rand() < 0.38) {
      const u = x / w;
      const lon = u * Math.PI * 2;
      const baseV = 0.5 + Math.atan(Math.tan(0.49) * Math.sin(lon - 0.7)) / Math.PI;
      const scatter = (rand() + rand() + rand() - 1.5) * 0.14;
      y = Math.max(0.01, Math.min(0.99, baseV + scatter)) * h;
    } else {
      y = (Math.acos(2 * rand() - 1) / Math.PI) * h;
    }
    const [r, g, b] = palette[Math.floor(rand() * palette.length)];
    const alpha = 0.24 + Math.pow(rand(), 1.9) * 0.42;
    const rad = 0.70 + rand() * 0.55;
    ctx.fillStyle = `rgba(${r},${g},${b},${alpha.toFixed(3)})`;
    ctx.beginPath();
    ctx.arc(x, y, rad, 0, Math.PI * 2);
    ctx.fill();
  }

  // 2) Medium sharp stars (1,050)
  for (let i = 0; i < 1050; i++) {
    const x = rand() * w;
    const y = (Math.acos(2 * rand() - 1) / Math.PI) * h;
    const [r, g, b] = palette[Math.floor(rand() * palette.length)];
    const alpha = 0.52 + Math.pow(rand(), 1.4) * 0.42;
    const rad = 1.05 + rand() * 0.72;
    ctx.fillStyle = `rgba(${r},${g},${b},${alpha.toFixed(3)})`;
    ctx.beginPath();
    ctx.arc(x, y, rad, 0, Math.PI * 2);
    ctx.fill();
  }

  // 3) Bright crisp guide stars (120 with tight optical radial falloff)
  for (let i = 0; i < 120; i++) {
    const x = rand() * w;
    const y = (Math.acos(2 * rand() - 1) / Math.PI) * h;
    const [r, g, b] = palette[Math.floor(rand() * palette.length)];
    const core = 1.45 + rand() * 0.95;
    const halo = core * 3.1;
    const grad = ctx.createRadialGradient(x, y, 0, x, y, halo);
    grad.addColorStop(0.0, `rgba(${r},${g},${b},1.0)`);
    grad.addColorStop(0.24, `rgba(${r},${g},${b},0.42)`);
    grad.addColorStop(0.58, `rgba(${r},${g},${b},0.10)`);
    grad.addColorStop(1.0, `rgba(${r},${g},${b},0)`);
    ctx.fillStyle = grad;
    ctx.beginPath();
    ctx.arc(x, y, halo, 0, Math.PI * 2);
    ctx.fill();
  }

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.mapping = THREE.EquirectangularReflectionMapping;
  tex.minFilter = THREE.LinearFilter;
  tex.magFilter = THREE.LinearFilter;
  tex.generateMipmaps = false;
  tex.anisotropy = 4;
  tex.needsUpdate = true;
  return tex;
}

/**
 * Refined Rayleigh atmospheric Fresnel limb halo matching A1 concept mockup.
 * Outer BackSide shell (R=1.085): icy cerulean scatter hugging Earth's horizon line,
 * feathering smoothly to zero before reaching outer shell edge.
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
    const rim = pow(clamp(ndv.mul(2.45), float(0.0), float(1.0)), float(2.85));
    const scatterColor = vec3(0.48, 0.76, 1.0);
    return vec4(scatterColor.mul(rim).mul(0.88), rim.mul(0.82));
  })();
  return mat;
}

// Module-level singleton cache: eliminates 4K procedural canvas regeneration & GPU re-upload on view switch
let cachedStarTexture: THREE.CanvasTexture | null = null;
let cachedAtmosMat: THREE.NodeMaterial | null = null;

function getOrBuildStarTexture(): THREE.CanvasTexture | null {
  if (typeof document === "undefined") return null;
  if (!cachedStarTexture) {
    cachedStarTexture = buildStarfieldTexture();
  }
  return cachedStarTexture;
}

function getOrBuildAtmosMat(): THREE.NodeMaterial | null {
  if (typeof document === "undefined") return null;
  if (!cachedAtmosMat) {
    cachedAtmosMat = createAtmosphereMaterial();
  }
  return cachedAtmosMat;
}

/** Pre-warm the 4K starfield texture during idle time so the first Sphere reveal never hitches. */
export function prewarmStarfield() {
  if (typeof window === "undefined" || cachedStarTexture) return;
  const run = () => { getOrBuildStarTexture(); };
  if ("requestIdleCallback" in window) {
    (window as Window & { requestIdleCallback: (cb: () => void, opts?: { timeout: number }) => number })
      .requestIdleCallback(run, { timeout: 1500 });
  } else {
    setTimeout(run, 200);
  }
}

/**
 * Renders the A1 Obsidian Atmospheric Halo backdrop ONLY in Sphere view and dark theme.
 * Non-interactive (raycast disabled) and never obscures ocean data or UI.
 */
export const Starfield: React.FC = () => {
  const { resolvedTheme } = useTheme();
  const isDark = resolvedTheme !== "light";
  const { camera } = useThree();
  const isOrtho = Boolean((camera as THREE.OrthographicCamera)?.isOrthographicCamera);
  const quadRef = useRef<THREE.Mesh | null>(null);
  const dirRef = useRef(new THREE.Vector3());
  const rightRef = useRef(new THREE.Vector3());
  const upRef = useRef(new THREE.Vector3());

  const texture = useMemo(() => (isDark ? getOrBuildStarTexture() : null), [isDark]);
  const orthoTex = useMemo(() => {
    if (!texture) return null;
    const t = texture.clone();
    t.mapping = THREE.UVMapping;
    t.wrapS = THREE.RepeatWrapping;
    t.wrapT = THREE.ClampToEdgeWrapping;
    t.repeat.set(0.38, 0.42);
    t.offset.set(0.31, 0.29);
    t.needsUpdate = true;
    return t;
  }, [texture]);
  useEffect(() => () => { orthoTex?.dispose(); }, [orthoTex]);
  const atmosMat = useMemo(() => (isDark ? getOrBuildAtmosMat() : null), [isDark]);

  // Keep the A1 starfield crisp, edge-to-edge under setViewOffset panning,
  // and smoothly scaled + rotated with camera zoom & lon/lat behind an Orthographic globe
  useFrame(({ camera: cam, size }) => {
    const mesh = quadRef.current;
    if (!mesh || !(cam as THREE.OrthographicCamera)?.isOrthographicCamera) return;
    const oCam = cam as THREE.OrthographicCamera;
    const viewW = (oCam.right - oCam.left) / Math.max(oCam.zoom, 0.001);
    const viewH = (oCam.top - oCam.bottom) / Math.max(oCam.zoom, 0.001);
    oCam.getWorldDirection(dirRef.current);
    const dir = dirRef.current;
    mesh.position.copy(oCam.position).addScaledVector(dir, 25);
    // Match camera.setViewOffset() frustum shift so panning the globe never exposes quad edges
    if (oCam.view?.enabled && oCam.view.fullWidth > 0 && oCam.view.fullHeight > 0) {
      rightRef.current.set(1, 0, 0).applyQuaternion(oCam.quaternion);
      upRef.current.set(0, 1, 0).applyQuaternion(oCam.quaternion);
      const shiftX = (oCam.view.offsetX / oCam.view.fullWidth) * viewW;
      const shiftY = -(oCam.view.offsetY / oCam.view.fullHeight) * viewH;
      mesh.position.addScaledVector(rightRef.current, shiftX).addScaledVector(upRef.current, shiftY);
    }
    mesh.quaternion.copy(oCam.quaternion);
    mesh.scale.set(viewW * 1.06, viewH * 1.06, 1);
    if (orthoTex) {
      // Match viewport aspect ratio 1:1 with the 2:1 equirectangular canvas so stars stay circular pinpoints
      const aspect = Math.max(0.4, size.width / Math.max(size.height, 1));
      // Subtle telephoto zoom parallax synced with Plot.tsx computeSphereOrthoZoom(size.height)
      const safeH = Math.max(size.height, 300);
      const sphereRatio = Math.max(0.55, Math.min(0.861, (safeH - 160) / safeH));
      const refZoom = Math.max(1, 25 * sphereRatio);
      const zoomNorm = Math.max(0.25, Math.min(12, oCam.zoom / refZoom));
      const zoomScale = Math.pow(zoomNorm, 0.42);
      const vSpan = Math.max(0.16, Math.min(0.88, 0.42 / zoomScale));
      const uSpan = Math.min(0.95, vSpan * aspect * 0.5);
      // Map camera view direction seamlessly onto the 360° equirectangular sky dome:
      // - Exact 1:1 longitude mapping avoids any ±180° seam jump while RepeatWrapping loops smoothly.
      // - Latitude scales linearly within [vSpan/2, 1 - vSpan/2] so poles never clamp abruptly.
      const lon = Math.atan2(dir.z, dir.x);
      const lat = Math.asin(Math.max(-1, Math.min(1, dir.y)));
      const uCenter = 0.5 + lon / (Math.PI * 2);
      const vCenter = 0.5 + (lat / Math.PI) * (1 - vSpan);
      const uOffset = ((uCenter - uSpan / 2) % 1 + 1) % 1;
      const vOffset = Math.max(0, Math.min(1 - vSpan, vCenter - vSpan / 2));
      orthoTex.repeat.set(uSpan, vSpan);
      orthoTex.offset.set(uOffset, vOffset);
    }
  });

  if (!isDark || !texture) return null;

  return (
    <group>
      {/* 4K deep-space starfield & fBM Milky Way (exact approved A1 art) */}
      {isOrtho && orthoTex ? (
        <mesh ref={quadRef} renderOrder={-100} frustumCulled={false} raycast={() => null}>
          <planeGeometry args={[1, 1]} />
          <meshBasicMaterial
            map={orthoTex}
            depthWrite={false}
            depthTest={true}
            fog={false}
            toneMapped={false}
          />
        </mesh>
      ) : (
        <mesh renderOrder={-100} frustumCulled={false} raycast={() => null}>
          <sphereGeometry args={[90, 64, 40]} />
          <meshBasicMaterial
            map={texture}
            side={THREE.BackSide}
            depthWrite={false}
            depthTest={true}
            fog={false}
            toneMapped={false}
          />
        </mesh>
      )}
      {/* Crisp Rayleigh cerulean atmospheric Fresnel limb halo */}
      {atmosMat && (
        <mesh renderOrder={-10} raycast={() => null}>
          <sphereGeometry args={[1.085, 64, 48]} />
          <primitive object={atmosMat} attach="material" />
        </mesh>
      )}
    </group>
  );
};
