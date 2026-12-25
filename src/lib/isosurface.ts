import * as THREE from 'three';

/**
 * Fast, NaN-safe 3D Surface Nets isosurface extractor.
 * Automatically downsamples volumes larger than `maxDim` per axis so extracting
 * e.g. DO = 60 μmol/kg shell on GLOBAL_DO runs in ~20 ms with smooth normals.
 */
export function buildIsosurfaceGeometry(
  raw: ArrayLike<number>,
  dataShape: [number, number, number],
  boxShape: THREE.Vector3,
  threshold: number,
  flipDepthZ: boolean,
  flipY: boolean,
  maxDim = 56
): THREE.BufferGeometry | null {
  const [srcZ, srcY, srcX] = dataShape;
  if (srcZ < 2 || srcY < 2 || srcX < 2 || !Number.isFinite(threshold)) return null;

  // Subsample strides to keep extraction snappy and mesh crisp
  const sz = Math.max(1, Math.ceil(srcZ / maxDim));
  const sy = Math.max(1, Math.ceil(srcY / maxDim));
  const sx = Math.max(1, Math.ceil(srcX / maxDim));
  const nz = Math.floor((srcZ - 1) / sz) + 1;
  const ny = Math.floor((srcY - 1) / sy) + 1;
  const nx = Math.floor((srcX - 1) / sx) + 1;
  if (nz < 2 || ny < 2 || nx < 2) return null;

  const strideY = srcX;
  const strideZ = srcY * srcX;
  const grid = new Float32Array(nz * ny * nx);
  const valid = new Uint8Array(nz * ny * nx);

  for (let z = 0; z < nz; z++) {
    const iz = z * sz;
    for (let y = 0; y < ny; y++) {
      const iy = y * sy;
      const gOff = (z * ny + y) * nx;
      const sOff = iz * strideZ + iy * strideY;
      for (let x = 0; x < nx; x++) {
        const v = Number(raw[sOff + x * sx]);
        if (Number.isFinite(v)) {
          grid[gOff + x] = v - threshold;
          valid[gOff + x] = 1;
        } else {
          grid[gOff + x] = NaN;
          valid[gOff + x] = 0;
        }
      }
    }
  }

  // 12 edges of a unit cube (pairs of corner indices 0..7)
  const corners = [
    [0, 0, 0], [1, 0, 0], [0, 1, 0], [1, 1, 0],
    [0, 0, 1], [1, 0, 1], [0, 1, 1], [1, 1, 1],
  ];
  const edges = [
    [0, 1], [2, 3], [4, 5], [6, 7],
    [0, 2], [1, 3], [4, 6], [5, 7],
    [0, 4], [1, 5], [2, 6], [3, 7],
  ];

  const cnx = nx - 1;
  const cny = ny - 1;
  const cnz = nz - 1;
  const cellVert = new Int32Array(cnz * cny * cnx).fill(-1);
  const positions: number[] = [];
  const indices: number[] = [];

  const gIdx = (x: number, y: number, z: number) => (z * ny + y) * nx + x;
  const cIdx = (x: number, y: number, z: number) => (z * cny + y) * cnx + x;

  const halfX = boxShape.x * 0.5;
  const halfY = boxShape.y * 0.5;
  const halfZ = boxShape.z * 0.5;

  const cornerVals = new Float32Array(8);
  for (let z = 0; z < cnz; z++) {
    for (let y = 0; y < cny; y++) {
      for (let x = 0; x < cnx; x++) {
        let allValid = true;
        let mask = 0;
        for (let c = 0; c < 8; c++) {
          const gi = gIdx(x + corners[c][0], y + corners[c][1], z + corners[c][2]);
          if (!valid[gi]) { allValid = false; break; }
          const v = grid[gi];
          cornerVals[c] = v;
          if (v < 0) mask |= 1 << c;
        }
        if (!allValid || mask === 0 || mask === 255) continue;

        let px = 0, py = 0, pz = 0, eCount = 0;
        for (let e = 0; e < 12; e++) {
          const a = edges[e][0];
          const b = edges[e][1];
          const va = cornerVals[a];
          const vb = cornerVals[b];
          if ((va < 0) === (vb < 0)) continue;
          const t = Math.max(0, Math.min(1, va / (va - vb)));
          px += corners[a][0] + t * (corners[b][0] - corners[a][0]);
          py += corners[a][1] + t * (corners[b][1] - corners[a][1]);
          pz += corners[a][2] + t * (corners[b][2] - corners[a][2]);
          eCount++;
        }
        if (eCount === 0) continue;
        const fx = (x + px / eCount) / cnx;
        const fy = (y + py / eCount) / cny;
        const fz = (z + pz / eCount) / cnz;
        const wx = -halfX + fx * boxShape.x;
        const wy = flipY ? halfY - fy * boxShape.y : -halfY + fy * boxShape.y;
        const wz = flipDepthZ ? halfZ - fz * boxShape.z : -halfZ + fz * boxShape.z;
        cellVert[cIdx(x, y, z)] = positions.length / 3;
        positions.push(wx, wy, wz);
      }
    }
  }

  if (positions.length === 0) return null;

  const pushQuad = (a: number, b: number, c: number, d: number, flip: boolean) => {
    if (a < 0 || b < 0 || c < 0 || d < 0) return;
    if (flip) {
      indices.push(a, c, b, a, d, c);
    } else {
      indices.push(a, b, c, a, c, d);
    }
  };

  // Emit quads across interior edges with sign change
  for (let z = 1; z < cnz; z++) {
    for (let y = 1; y < cny; y++) {
      for (let x = 1; x < cnx; x++) {
        const g0 = gIdx(x, y, z);
        if (!valid[g0]) continue;
        const s0 = grid[g0] < 0;

        // Edge along +X
        if (valid[gIdx(x + 1, y, z)] && (grid[gIdx(x + 1, y, z)] < 0) !== s0) {
          pushQuad(
            cellVert[cIdx(x, y - 1, z - 1)],
            cellVert[cIdx(x, y, z - 1)],
            cellVert[cIdx(x, y, z)],
            cellVert[cIdx(x, y - 1, z)],
            s0
          );
        }
        // Edge along +Y
        if (valid[gIdx(x, y + 1, z)] && (grid[gIdx(x, y + 1, z)] < 0) !== s0) {
          pushQuad(
            cellVert[cIdx(x - 1, y, z - 1)],
            cellVert[cIdx(x - 1, y, z)],
            cellVert[cIdx(x, y, z)],
            cellVert[cIdx(x, y, z - 1)],
            s0
          );
        }
        // Edge along +Z
        if (valid[gIdx(x, y, z + 1)] && (grid[gIdx(x, y, z + 1)] < 0) !== s0) {
          pushQuad(
            cellVert[cIdx(x - 1, y - 1, z)],
            cellVert[cIdx(x, y - 1, z)],
            cellVert[cIdx(x, y, z)],
            cellVert[cIdx(x - 1, y, z)],
            s0
          );
        }
      }
    }
  }

  if (indices.length === 0) return null;
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setIndex(indices);
  geo.computeVertexNormals();
  return geo;
}
