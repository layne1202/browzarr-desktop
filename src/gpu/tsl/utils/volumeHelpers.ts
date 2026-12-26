import {
    abs,
    any,bool,cameraPosition,cameraWorldMatrix,clamp,Discard,EPSILON,float,floor,Fn,fract,If,
    max,min,mix,mod,modelWorldMatrixInverse,normalize,positionLocal,pow,select,varying,vec2,vec3,vec4
} from 'three/tsl';
import * as h from './commonHelpers';
import * as u from './uniforms';
import * as THREE from 'three/webgpu'

export const shouldSkip = (p: any, texCoord: any, maskUV: any) => {
    const skip = bool(false).toVar();
    const outOfBounds = p.x.greaterThan(u.flatBounds.x.negate())
        .or(p.x.lessThan(u.flatBounds.y.negate()))
        .or(p.z.negate().greaterThan(u.flatBounds.z.negate()))
        .or(p.z.negate().lessThan(u.flatBounds.w.negate()))
        .or(p.y.lessThan(u.vertBounds.x))
        .or(p.y.greaterThan(u.vertBounds.y));
    If(outOfBounds, () => { skip.assign(bool(true)); });

    If(skip.not(), () => {
        texCoord.assign(p.div(u.volumeScale).add(0.5));
        // Wrap global 3D volume longitude smoothly to centralLon (default 160°E) before border/mask/data sampling
        texCoord.x.assign(fract(texCoord.x.add(u.volumeLonShift)));
        If(u.flipDepthZ, () => {
            texCoord.z.assign(float(1.0).sub(texCoord.z));
        });
        const valid = h.reprojector(texCoord, maskUV);
        If(valid.not(), () => { skip.assign(bool(true)); });
    });

    If(skip.not(), () => {
        If(any(maskUV.greaterThan(vec2(1.0))).or(any(maskUV.lessThan(vec2(0.0)))), () => {
            skip.assign(bool(true));
        });
    });

    If(skip.not().and(u.maskValue.notEqual(0)), () => {
        const mask = u.maskTexture.sample(maskUV).r;
        const masked = select(u.maskValue.equal(1), mask.lessThan(0.5), mask.greaterThanEqual(0.5));
        If(masked, () => { skip.assign(bool(true)); });
    });

    If(skip.not().and(h.isOutsideBasin(maskUV)), () => {
        skip.assign(bool(true));
    });

    If(skip.not(), () => {
        texCoord.z.assign(mod(texCoord.z.add(u.animateProg), 1.0001));
        texCoord.assign(clamp(texCoord, vec3(0.0), vec3(1.0).sub(vec3(EPSILON))));
    });

    return skip;
};

// Sample scalar value at a single clamped depth-layer index
const sampleAtZ = (x: any, y: any, zLayer: any, nz: any) => {
    const zNorm = zLayer.add(0.5).div(nz);
    const { localCoord, textureIdx } = h.getLocalCoord3D(vec3(x, y, clamp(zNorm, 0.0, float(1.0).sub(EPSILON))));
    return h.sample1(localCoord, textureIdx);
};

// Monotone harmonic-mean slope (Fritsch-Carlson / Brodlie PCHIP guarantee: zero overshoot)
const pchipSlope = (dPrev: any, dCurr: any) => {
    const sameSign = dPrev.mul(dCurr).greaterThan(0.0);
    const denom = dPrev.add(dCurr);
    const safeDenom = select(abs(denom).lessThan(1e-6), float(1.0), denom);
    return select(sameSign, float(2.0).mul(dPrev).mul(dCurr).div(safeDenom), float(0.0));
};

// NaN-safe vertical interpolation strictly along Z (depth). Mode: 0=none, 1=linear, 2=PCHIP.
export const sampleDepthInterp = (texCoord: any) => {
    const outVal = float(0.0).toVar('depthInterpVal');
    const outNan = bool(false).toVar('depthInterpNan');
    const nz = max(u.dataShape.z, float(1.0)).toVar('nzDepth');

    If(u.depthInterpMode.equal(0).or(nz.lessThanEqual(1.0)), () => {
        const { localCoord, textureIdx } = h.getLocalCoord3D(texCoord);
        const raw = h.sample1(localCoord, textureIdx).toVar();
        outVal.assign(raw);
        outNan.assign(h.isNanVal(raw));
    }).Else(() => {
        const zf = clamp(texCoord.z.mul(nz).sub(0.5), float(0.0), nz.sub(1.0)).toVar();
        const z0 = floor(zf).toVar();
        const z1 = min(z0.add(1.0), nz.sub(1.0)).toVar();
        const t = fract(zf).toVar();

        const v0 = sampleAtZ(texCoord.x, texCoord.y, z0, nz).toVar('dv0');
        const v1 = sampleAtZ(texCoord.x, texCoord.y, z1, nz).toVar('dv1');
        const n0 = h.isNanVal(v0).or(abs(v0.sub(u.fillValue)).lessThan(0.005)).toVar('dn0');
        const n1 = h.isNanVal(v1).or(abs(v1.sub(u.fillValue)).lessThan(0.005)).toVar('dn1');

        If(n0.and(n1), () => {
            outNan.assign(bool(true));
        }).ElseIf(n0, () => {
            // Right at seafloor/surface boundary: never bleed NaN into valid ocean layer
            outNan.assign(t.lessThan(0.5));
            outVal.assign(v1);
        }).ElseIf(n1, () => {
            outNan.assign(t.greaterThan(0.5));
            outVal.assign(v0);
        }).Else(() => {
            If(u.depthInterpMode.equal(2).and(nz.greaterThanEqual(4.0)), () => {
                const zm1 = max(z0.sub(1.0), float(0.0));
                const zp2 = min(z1.add(1.0), nz.sub(1.0));
                const vm1Raw = sampleAtZ(texCoord.x, texCoord.y, zm1, nz).toVar();
                const vp2Raw = sampleAtZ(texCoord.x, texCoord.y, zp2, nz).toVar();
                const nm1 = h.isNanVal(vm1Raw).or(abs(vm1Raw.sub(u.fillValue)).lessThan(0.005));
                const np2 = h.isNanVal(vp2Raw).or(abs(vp2Raw.sub(u.fillValue)).lessThan(0.005));
                const vm1 = select(nm1, v0, vm1Raw);
                const vp2 = select(np2, v1, vp2Raw);

                const dPrev = v0.sub(vm1);
                const dCurr = v1.sub(v0);
                const dNext = vp2.sub(v1);
                const m0 = pchipSlope(dPrev, dCurr);
                const m1 = pchipSlope(dCurr, dNext);

                const t2 = t.mul(t);
                const t3 = t2.mul(t);
                const h00 = float(2.0).mul(t3).sub(float(3.0).mul(t2)).add(1.0);
                const h10 = t3.sub(float(2.0).mul(t2)).add(t);
                const h01 = float(-2.0).mul(t3).add(float(3.0).mul(t2));
                const h11 = t3.sub(t2);
                const cub = h00.mul(v0).add(h10.mul(m0)).add(h01.mul(v1)).add(h11.mul(m1));
                outVal.assign(clamp(cub, min(v0, v1), max(v0, v1)));
            }).Else(() => {
                outVal.assign(v0.mul(float(1.0).sub(t)).add(v1.mul(t)));
            });
        });
    });
    If(u.smoothSeam180.and(u.dataShape.x.greaterThan(float(2.0))), () => {
        const seamU = select(u.is360, float(0.5), float(0.0));
        const halfW = u.smoothSeamHalfWidth;
        const dSeam = fract(texCoord.x.sub(seamU).add(0.5)).sub(0.5);
        If(abs(dSeam).lessThan(halfW), () => {
            const uL = fract(seamU.sub(halfW).add(1.0));
            const uR = fract(seamU.add(halfW));
            const cL = vec3(uL, texCoord.y, texCoord.z);
            const cR = vec3(uR, texCoord.y, texCoord.z);
            const locL = h.getLocalCoord3D(cL);
            const locR = h.getLocalCoord3D(cR);
            const vL = h.sample1(locL.localCoord, locL.textureIdx).toVar('seamVL');
            const vR = h.sample1(locR.localCoord, locR.textureIdx).toVar('seamVR');
            // NaN-safe fill check: `lessThan` is false when fillValue is NaN, so `.not()` stays true
            const lOk = h.isNanVal(vL).not().and(abs(vL.sub(u.fillValue)).lessThan(0.005).not());
            const rOk = h.isNanVal(vR).not().and(abs(vR.sub(u.fillValue)).lessThan(0.005).not());
            const tBlend = clamp(dSeam.div(halfW.mul(2.0)).add(0.5), 0.0, 1.0);
            If(lOk.and(rOk), () => {
                // Heal both value ridges and narrow NaN cracks right at ±180° when both ocean sides are valid
                outVal.assign(mix(vL, vR, tBlend));
                outNan.assign(bool(false));
            }).ElseIf(outNan.not(), () => {
                If(lOk.and(tBlend.lessThanEqual(0.5)), () => { outVal.assign(vL); });
                If(rOk.and(tBlend.greaterThan(0.5)), () => { outVal.assign(vR); });
            });
        });
    });

    return { val: outVal, isNan: outNan };
};

export const sampleVoxel = (texCoord: any, d: any, biVal: any, isNan: any) => {
    // This gets the sample value. If d is clipped by value-range return false
    const {localCoord, textureIdx} = h.getLocalCoord3D(texCoord);
    If(u.bivariate, () => {
        const bivar = h.sample2ToOrder(localCoord, textureIdx, u.bivariateSelection).toVar();
        d.assign(bivar.r);
        biVal.assign(bivar.g);
        isNan.assign(h.isNanVal(d).or(h.isNanVal(biVal)));
    }).Else(() => {
        const res = sampleDepthInterp(texCoord);
        isNan.assign(res.isNan);
        d.assign(select(res.isNan, float(0.0), h.rescaler(res.val)));
        d.assign(max(min(d.mul(u.cScale).add(u.cOffset), 0.995), 0.0));
    });

    return d.greaterThanEqual(u.threshold.x).and(d.lessThanEqual(u.threshold.y)).toVar();
};

// NaN or the dataset's fill value
export const isMissing = (d: any, isNan: any) => isNan.or(abs(d.sub(u.fillValue)).lessThan(0.005));

export const colorTexel = (d: any, biVal: any, isNan: any, accumColor: any, alphaAcc: any ) => {
    isNan.assign(isMissing(d, isNan));
    If(isNan, () => {
        // Refined 3D Volume NaN aesthetics: calm matte architectural slate tint
        // with softer ray-accumulated translucency so continents read crisply
        // without creating glaring chalk-white walls that block ocean depth.
        If(u.volumeNanAlpha.greaterThan(0.0), () => {
            const nanA = pow(u.volumeNanAlpha, 4.2).mul(0.45);
            const nanTint = u.nanColor.mul(0.84);
            accumColor.addAssign(float(1.0).sub(alphaAcc).mul(nanA).mul(nanTint));
            alphaAcc.addAssign(nanA);
        });
    }).Else(() => {
        const s = u.tfLUT.sample(vec2(d, 0.5)).toVar();
        const opacity = float(1).sub(alphaAcc).toVar();
        If( u.bivariate, () => {
            const flipOrder = u.bivariateSelection.notEqual( 0 );
            const biCol = select( flipOrder, h.colorMixer( biVal, d ), h.colorMixer( d, biVal ) ).toVar();
            accumColor.addAssign(opacity.mul(s.a).mul(biCol.rgb));
        }).Else( () => {
            accumColor.addAssign(opacity.mul(s.rgb));
        })
        alphaAcc.addAssign(opacity.mul(s.a));
    });
}

export const hitBox = Fn(([orig, dir]: any[]) => {
        const boxMax = u.volumeScale.mul(0.5);
        const boxMin = boxMax.negate();
        const invDir = vec3(1.0).div(dir);
        const tA = boxMin.sub(orig).mul(invDir);
        const tB = boxMax.sub(orig).mul(invDir);
        const tmin = min(tA, tB);
        const tmax = max(tA, tB);
        const t0 = max(tmin.x, max(tmin.y, tmin.z));
        const t1 = min(tmax.x, min(tmax.y, tmax.z));
    return vec2(t0, t1);
});

// --- RAY MARCHING SKELETON --- //
// Ray origin/direction varyings in local space. Perspective rays render from the back faces.
export const rayVaryings = (material: THREE.NodeMaterial, isOrtho: boolean) => {
    if (isOrtho){
        const viewDirWorld = cameraWorldMatrix.mul(vec4(0.0, 0.0, -1.0, 0.0));
        const viewDirLocal = modelWorldMatrixInverse.mul(viewDirWorld).xyz;
        return { vOrigin: varying(positionLocal, 'vOrigin'), vDirection: varying(normalize(viewDirLocal), 'vDirection') };
    }
    material.side = THREE.BackSide;
    const vOrigin = varying(modelWorldMatrixInverse.mul(vec4(cameraPosition, 1)).xyz);
    return { vOrigin, vDirection: varying(positionLocal.sub(vOrigin)) };
}

// Entry/exit distances, discarding rays that miss the box
export const rayBounds = (vOrigin: any, rayDir: any) => {
    const bounds = hitBox( vOrigin, rayDir ).toVar("bounds");
    If(bounds.x.greaterThan(bounds.y), () => { Discard(); });
    bounds.x.assign(max(bounds.x, 0.0));
    return bounds;
}

export const rayAccumulators = () => ({
    accumColor: vec3( 0.0 ).toVar('accumColor'),
    alphaAcc: float( 0.0 ).toVar('alphaAcc'),
    borderHit: bool(false).toVar('borderHit'),
})

export const finishRay = (acc: ReturnType<typeof rayAccumulators>) => {
    If( acc.alphaAcc.lessThanEqual( 0.0 ), () => Discard());
    return select(acc.borderHit, vec4(u.borderColor, 1.0), vec4(acc.accumColor, acc.alphaAcc));
}

export function buildTransferLUT(p: {
  cmap: (d: number) => [number, number, number];
  threshold: [number, number];
  useClipScale: boolean;
  revTransparency: boolean;
  transparency: number;
  opacityMag: number;
  opacityMode?: 'linear' | 'diverging';
}, size = 256) {
  const data = new Uint16Array(size * 4); // half float
  const exp = Math.max(0.0, p.transparency * p.opacityMag);
  const [t0, t1] = p.threshold;
  const span = Math.max(t1 - t0, 1e-6);
  const isDiverging = p.opacityMode === 'diverging';
  for (let i = 0; i < size; i++) {
    const d = i / (size - 1);
    const rawAf = isDiverging
      ? Math.min(1, Math.abs(d - 0.5) * 2)
      : (p.revTransparency ? 1 - d : d);
    const n = p.useClipScale
      ? (isDiverging
          ? (() => {
              const mid = (t0 + t1) * 0.5;
              const half = Math.max((t1 - t0) * 0.5, 1e-6);
              return Math.min(Math.max(Math.abs(d - mid) / half, 0), 1);
            })()
          : Math.min(Math.max((d - t0) / span, 0), 1))
      : rawAf;
    const oriented = (!isDiverging && p.useClipScale && p.revTransparency) ? (1 - n) : n;
    const a = exp === 0 ? (isDiverging ? oriented : 1.0) : Math.pow(Math.max(oriented, 0.001), exp);
    const [r, g, b] = p.cmap(d);
    const newCol = new THREE.Color(r,g,b).convertLinearToSRGB()
    data.set([newCol.r * a, newCol.g * a, newCol.b * a, a].map(THREE.DataUtils.toHalfFloat), i * 4); // premultiplied
  }
  const tex = new THREE.DataTexture(data, size, 1, THREE.RGBAFormat, THREE.HalfFloatType);
  tex.minFilter = tex.magFilter = THREE.LinearFilter;
  tex.needsUpdate = true;
  return tex;
}
