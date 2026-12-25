import * as THREE from 'three/webgpu';
import basinData from '@/data/geo/oceanBasins1deg.json';
import { DEFAULT_CENTRAL_LON } from '@/data/geo/projectionPresets';

export interface OceanBasinDef {
  id: number;
  key: string;
  nameZh: string;
  nameEn: string;
  shortZh: string;
  color: string;
  /** Default view focus longitude/latitude for one-click Sphere framing */
  centerLon: number;
  centerLat: number;
}

/**
 * Fay & McKinley (2014) Global Ocean Biomes (`MeanBiomes` from Basins_provinces.nc),
 * with Pacific (2) and Atlantic (3) further split along the equator (lat = 0).
 */
export const OCEAN_BASINS: OceanBasinDef[] = [
  { id: 0, key: 'global', nameZh: '全球海洋', nameEn: 'Global Ocean', shortZh: '全球', color: '#38bdf8', centerLon: DEFAULT_CENTRAL_LON, centerLat: 10 },
  { id: 2, key: 'npac', nameZh: '北太平洋', nameEn: 'North Pacific', shortZh: '北太', color: '#2563eb', centerLon: -165, centerLat: 28 },
  { id: 6, key: 'spac', nameZh: '南太平洋', nameEn: 'South Pacific', shortZh: '南太', color: '#0ea5e9', centerLon: -135, centerLat: -22 },
  { id: 3, key: 'natl', nameZh: '北大西洋', nameEn: 'North Atlantic', shortZh: '北大', color: '#10b981', centerLon: -40, centerLat: 32 },
  { id: 7, key: 'satl', nameZh: '南大西洋', nameEn: 'South Atlantic', shortZh: '南大', color: '#14b8a6', centerLon: -18, centerLat: -24 },
  { id: 4, key: 'indian', nameZh: '印度洋', nameEn: 'Indian Ocean', shortZh: '印度洋', color: '#f59e0b', centerLon: 76, centerLat: -15 },
  { id: 5, key: 'southern', nameZh: '南大洋', nameEn: 'Southern Ocean', shortZh: '南大洋', color: '#ef4444', centerLon: 0, centerLat: -62 },
  { id: 1, key: 'arctic', nameZh: '北冰洋', nameEn: 'Arctic Ocean', shortZh: '北冰洋', color: '#8b5cf6', centerLon: 10, centerLat: 78 },
];

export const BASIN_BY_ID: Record<number, OceanBasinDef> = Object.fromEntries(
  OCEAN_BASINS.map((b) => [b.id, b])
);

let decodedMask: Uint8Array | null = null;
let gpuBasinTexture: THREE.DataTexture | null = null;

/** Encodes basin ID (0..7) as id*32 in a tiny 360x180 (64 KB) R8 DataTexture for instant GPU masking. */
export function getBasinMaskTexture(): THREE.DataTexture {
  if (gpuBasinTexture) return gpuBasinTexture;
  const mask = getBasinMask1Deg();
  const { ny, nx } = basinData as { ny: number; nx: number };
  const texData = new Uint8Array(ny * nx);
  for (let i = 0; i < texData.length; i++) {
    texData[i] = Math.min(255, mask[i] * 32);
  }
  const tex = new THREE.DataTexture(texData, nx, ny, THREE.RedFormat, THREE.UnsignedByteType);
  tex.minFilter = THREE.NearestFilter;
  tex.magFilter = THREE.NearestFilter;
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.ClampToEdgeWrapping;
  tex.generateMipmaps = false;
  tex.flipY = false;
  tex.needsUpdate = true;
  gpuBasinTexture = tex;
  return tex;
}

export function getBasinMask1Deg(): Uint8Array {
  if (decodedMask) return decodedMask;
  const { ny, nx, rle } = basinData as { ny: number; nx: number; rle: number[] };
  const out = new Uint8Array(ny * nx);
  let pos = 0;
  for (let i = 0; i < rle.length; i += 2) {
    const val = rle[i];
    const cnt = rle[i + 1];
    out.fill(val, pos, pos + cnt);
    pos += cnt;
  }
  decodedMask = out;
  return out;
}

function normLon180(lon: number): number {
  let w = ((lon + 180) % 360 + 360) % 360 - 180;
  if (w === -180 && lon > 0) w = 180;
  return w;
}

/** Instant O(1) basin lookup for any geographic (lon, lat) in degrees. */
export function lookupBasinId(lon: number, lat: number): number {
  if (!Number.isFinite(lon) || !Number.isFinite(lat)) return 0;
  const mask = getBasinMask1Deg();
  const { ny, nx, latMin, latMax, lonMin, lonMax } = basinData as {
    ny: number; nx: number; latMin: number; latMax: number; lonMin: number; lonMax: number;
  };
  const lo = normLon180(lon);
  const fy = ((lat - latMin) / (latMax - latMin)) * (ny - 1);
  const fx = ((lo - lonMin) / (lonMax - lonMin)) * (nx - 1);
  const iy = Math.max(0, Math.min(ny - 1, Math.round(fy)));
  const ix = Math.max(0, Math.min(nx - 1, Math.round(fx)));
  return mask[iy * nx + ix];
}

export function getBasinLabel(id: number, zh: boolean): string {
  const def = BASIN_BY_ID[id];
  if (!def) return zh ? '近岸 / 陆地' : 'Coastal / Land';
  return zh ? def.nameZh : def.nameEn;
}

/**
 * Builds a boolean mask matching the dataset's (ny, nx) grid for the chosen basin ID.
 * basinId === 0 means Global (all cells allowed).
 */
export function buildGridBasinMask(
  basinId: number,
  yArray: ArrayLike<number>,
  xArray: ArrayLike<number>
): Uint8Array {
  const ny = yArray.length;
  const nx = xArray.length;
  const out = new Uint8Array(ny * nx);
  if (basinId === 0) {
    out.fill(1);
    return out;
  }
  const src = getBasinMask1Deg();
  const { ny: sNy, nx: sNx, latMin, latMax, lonMin, lonMax } = basinData as {
    ny: number; nx: number; latMin: number; latMax: number; lonMin: number; lonMax: number;
  };
  const ixMap = new Uint16Array(nx);
  for (let x = 0; x < nx; x++) {
    const lo = normLon180(Number(xArray[x]));
    const fx = ((lo - lonMin) / (lonMax - lonMin)) * (sNx - 1);
    ixMap[x] = Math.max(0, Math.min(sNx - 1, Math.round(fx)));
  }
  for (let y = 0; y < ny; y++) {
    const la = Number(yArray[y]);
    const fy = ((la - latMin) / (latMax - latMin)) * (sNy - 1);
    const iy = Math.max(0, Math.min(sNy - 1, Math.round(fy)));
    const sRow = iy * sNx;
    const dRow = y * nx;
    for (let x = 0; x < nx; x++) {
      out[dRow + x] = src[sRow + ixMap[x]] === basinId ? 1 : 0;
    }
  }
  return out;
}

/** Masks an array (2D [ny*nx], 3D [nz*ny*nx], or ND [...lead*ny*nx]) to keep only the selected basin. */
export function applyBasinMaskToArray(
  src: ArrayLike<number>,
  shape: number[],
  basinId: number,
  yArray: ArrayLike<number>,
  xArray: ArrayLike<number>
): Float32Array {
  const out = new Float32Array(src.length);
  if (basinId === 0 || shape.length < 2) {
    for (let i = 0; i < src.length; i++) out[i] = src[i];
    return out;
  }
  const ny = shape[shape.length - 2];
  const nx = shape[shape.length - 1];
  const nz = shape.length >= 3 ? shape.slice(0, -2).reduce((a, b) => a * b, 1) : 1;
  if (yArray.length < ny || xArray.length < nx) {
    for (let i = 0; i < src.length; i++) out[i] = src[i];
    return out;
  }
  const mask2d = buildGridBasinMask(basinId, yArray, xArray);
  const stride = ny * nx;
  for (let z = 0; z < nz; z++) {
    const off = z * stride;
    if (off + stride > src.length) break;
    for (let i = 0; i < stride; i++) {
      out[off + i] = mask2d[i] ? src[off + i] : NaN;
    }
  }
  return out;
}
