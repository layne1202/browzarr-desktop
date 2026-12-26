"use client";
import { useAnalysisStore } from '@/stores/AnalysisStore';
import { useGlobalStore } from '@/stores/GlobalStore';
import { usePlotStore } from '@/stores/PlotStore';
import { useDimAxis, useGeoDimAxis, useAxisIndices } from '@/hooks';
import { detectVolumeAxisLayout } from '@/lib/axisOrientation';
import { useFrame } from '@react-three/fiber';
import proj4, { Converter } from 'proj4';
import { useEffect, useMemo, useState } from 'react';
import * as THREE from 'three/webgpu';
import { useShallow } from 'zustand/shallow';
import { sampleCRS } from '@/gpu/textures/ProjectionUtils';
import { createBorderMaterial } from '@/gpu/tsl/borders';
import { computeVolumeLonShift } from '@/data/geo/projectionPresets';

function appendSegmentPairs(
    out: number[],
    coords: [number, number][],
    toXYZ: (lon: number, lat: number) => THREE.Vector3,
    span = 1.0
) {
    let prev: THREE.Vector3 | null = null;
    for (let i = 0; i < coords.length; i++) {
        const pt = coords[i];
        if (!pt || pt.length < 2) continue;
        const cur = toXYZ(pt[0], pt[1]);
        if (prev !== null && Math.abs(cur.x - prev.x) <= span) {
            out.push(prev.x, prev.y, prev.z, cur.x, cur.y, cur.z);
        }
        prev = cur;
    }
}

// Module-level GeoJSON cache for instant switching & zero redundant network/parse cost
const geoCache = new Map<string, any[]>();
const geoPending = new Map<string, Promise<any[]>>();

function loadGeoJsonLayer(url: string): Promise<any[]> {
    const hit = geoCache.get(url);
    if (hit) return Promise.resolve(hit);
    let p = geoPending.get(url);
    if (!p) {
        p = fetch(url)
            .then((r) => r.json())
            .then((d) => {
                const feats = d.features ?? [];
                geoCache.set(url, feats);
                return feats;
            })
            .catch((err) => {
                geoPending.delete(url);
                throw err;
            });
        geoPending.set(url, p);
    }
    return p;
}

function Reproject(
    [x, y]: [number, number],
    xBounds: [number, number],
    yBounds: [number, number],
    proj: Converter | undefined,
    lonShift = 0
) {
    const { remapTexture, remapBorders, flipY } = useGlobalStore.getState();
    let [newX, newY] = [x, y];
    if (remapTexture && proj) {
        [newX, newY] = proj.forward([x, y]);
    }
    newX = (newX - xBounds[0]) / (xBounds[1] - xBounds[0]);
    newY = (newY - yBounds[0]) / (yBounds[1] - yBounds[0]);
    newY = flipY && !remapBorders ? 1 - newY : newY;
    if (remapBorders && !remapTexture) {
        const [newV] = sampleCRS(remapBorders, newX, newY);
        newX = newV.x;
        // ySpace inside createIrregularUV is always ascending [yMin..yMax];
        // DataCube flips vertically via group scale.y=-1 when flipY=true.
        newY = flipY ? 1 - newV.y : newV.y;
    }
    if (lonShift && !remapTexture) {
        newX = ((newX - lonShift) % 1 + 1) % 1;
    }
    newX -= 0.5;
    newX *= 2;
    newY -= 0.5;
    return [newX, newY, 0];
}

function Spherize([lon, lat]: [number, number], radius = 1.001) {
    const radLat = (lat * Math.PI) / 180;
    const radLon = (lon * Math.PI) / 180;
    const x = Math.cos(radLat) * Math.cos(radLon);
    const y = Math.sin(radLat);
    const z = Math.cos(radLat) * Math.sin(radLon);
    return [x * radius, y * radius, z * radius];
}

function wrapLon(lon: number, bounds: [number, number], bypass?: boolean) {
    if (bypass) return lon;
    const span = 360;
    return (((lon - bounds[0]) % span) + span) % span + bounds[0];
}

function useGeoProjectionHelper() {
    const { plotType, nativeCRS, destCRS, centralLon, is360Deg } = usePlotStore(
        useShallow((s) => ({
            plotType: s.plotType,
            nativeCRS: s.nativeCRS,
            destCRS: s.destCRS,
            centralLon: s.centralLon,
            is360Deg: s.is360Deg,
        }))
    );
    const { remapTexture, remapBorders, flipY } = useGlobalStore(
        useShallow((s) => ({
            remapTexture: s.remapTexture,
            remapBorders: s.remapBorders,
            flipY: s.flipY,
        }))
    );
    const geoAxis = useGeoDimAxis();
    const dimAxis = useDimAxis();
    // When FlatMap is reprojected (remapTexture set), proj.forward() returns projected meters matching dimAxis.
    const xArray = remapTexture ? dimAxis.xArray : geoAxis.xArray;
    const yArray = remapTexture ? dimAxis.yArray : geoAxis.yArray;
    const [xBounds, yBounds] = useMemo(() => {
        if (!xArray?.length || !yArray?.length || xArray.length < 2 || yArray.length < 2) {
            return [
                [-180, 180] as [number, number],
                [-90, 90] as [number, number],
            ];
        }
        const minX = xArray[0];
        const maxX = xArray.at(-1) as number;
        const minY = yArray[0];
        const maxY = yArray.at(-1) as number;
        const dx = (maxX - minX) / (xArray.length - 1) / 2;
        const dy = (maxY - minY) / (yArray.length - 1) / 2;
        return [
            [minX - dx, maxX + dx] as [number, number],
            [minY - dy, maxY + dy] as [number, number],
        ];
    }, [xArray, yArray]);

    const spherize = plotType === 'sphere';
    const proj = useMemo(() => {
        try {
            return proj4(nativeCRS as string, destCRS as string);
        } catch {
            return undefined;
        }
    }, [nativeCRS, destCRS]);

    const lonShift = useMemo(() => {
        if (remapTexture || (plotType !== 'volume' && plotType !== 'point-cloud')) return 0;
        return computeVolumeLonShift({
            lonMinDeg: xBounds[0],
            lonMaxDeg: xBounds[1],
            is360Deg,
            centralLon,
        });
    }, [remapTexture, plotType, xBounds, is360Deg, centralLon]);

    return { spherize, xBounds, yBounds, remapTexture, remapBorders, flipY, proj, lonShift };
}

function Borders({
    features,
    radius = 1.0012,
    zOffset = 0,
    colorHex,
}: {
    features: any[];
    radius?: number;
    zOffset?: number;
    colorHex?: string;
}) {
    const { spherize, xBounds, yBounds, remapTexture, remapBorders, flipY, proj, lonShift } =
        useGeoProjectionHelper();
    const lineShaderMat = useMemo(() => createBorderMaterial(colorHex), [colorHex]);

    // Merge all border line segments into ONE single THREE.LineSegments draw call (60 FPS!)
    const mergedGeometry = useMemo(() => {
        const toXYZ = (lon: number, lat: number) => {
            if (spherize) {
                const [x, y, z] = Spherize([-lon, lat], radius);
                return new THREE.Vector3(x, y, z);
            }
            const [x, y, z] = Reproject(
                [wrapLon(lon, xBounds, Boolean(remapTexture)), lat],
                xBounds,
                yBounds,
                proj,
                lonShift
            );
            return new THREE.Vector3(x, y, z + zOffset);
        };
        const positions: number[] = [];
        for (let fi = 0; fi < features.length; fi++) {
            const geom = features[fi]?.geometry;
            if (!geom) continue;
            if (geom.type === 'LineString') {
                appendSegmentPairs(positions, geom.coordinates, toXYZ);
            } else if (geom.type === 'MultiLineString') {
                for (let li = 0; li < geom.coordinates.length; li++) {
                    appendSegmentPairs(positions, geom.coordinates[li], toXYZ);
                }
            } else if (geom.type === 'Polygon') {
                for (let ri = 0; ri < geom.coordinates.length; ri++) {
                    appendSegmentPairs(positions, geom.coordinates[ri], toXYZ);
                }
            } else if (geom.type === 'MultiPolygon') {
                for (let pi = 0; pi < geom.coordinates.length; pi++) {
                    const poly = geom.coordinates[pi];
                    for (let ri = 0; ri < poly.length; ri++) {
                        appendSegmentPairs(positions, poly[ri], toXYZ);
                    }
                }
            }
        }
        const geometry = new THREE.BufferGeometry();
        geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
        return geometry;
    }, [features, spherize, radius, zOffset, xBounds, remapTexture, remapBorders, flipY, yBounds, proj, lonShift]);

    const lineSegments = useMemo(
        () => new THREE.LineSegments(mergedGeometry, lineShaderMat),
        [mergedGeometry, lineShaderMat]
    );

    useEffect(() => () => { lineShaderMat.dispose(); }, [lineShaderMat]);
    useEffect(() => () => { mergedGeometry.dispose(); }, [mergedGeometry]);
    return <primitive object={lineSegments} />;
}

/** True filled vector Polygon layer for global lakes (Natural Earth 1:50m lakes). */
function LakePolygons({ features }: { features: any[] }) {
    const { spherize, xBounds, yBounds, remapTexture, remapBorders, flipY, proj, lonShift } =
        useGeoProjectionHelper();

    const { fillGeo, fillMat } = useMemo(() => {
        const toXYZ = (lon: number, lat: number): [number, number, number] => {
            if (spherize) {
                const [x, y, z] = Spherize([-lon, lat], 1.0009);
                return [x, y, z];
            }
            const [x, y, z] = Reproject(
                [wrapLon(lon, xBounds, Boolean(remapTexture)), lat],
                xBounds,
                yBounds,
                proj,
                lonShift
            );
            return [x, y, z + 0.0007];
        };

        const positions: number[] = [];
        const addPolygon = (rings: [number, number][][]) => {
            if (!rings?.length || !rings[0] || rings[0].length < 4) return;
            const outerRaw = rings[0];
            // Skip polygons that wrap around the active map seam in flat/volume mode
            if (!spherize) {
                let prevX: number | null = null;
                let crossesSeam = false;
                for (let i = 0; i < outerRaw.length; i++) {
                    const [px] = toXYZ(outerRaw[i][0], outerRaw[i][1]);
                    if (prevX !== null && Math.abs(px - prevX) > 1.0) {
                        crossesSeam = true;
                        break;
                    }
                    prevX = px;
                }
                if (crossesSeam) return;
            }

            const outer2D = outerRaw.slice(0, -1).map((p) => new THREE.Vector2(p[0], p[1]));
            const holes2D: THREE.Vector2[][] = [];
            for (let h = 1; h < rings.length; h++) {
                const hr = rings[h];
                if (hr && hr.length >= 4) {
                    holes2D.push(hr.slice(0, -1).map((p) => new THREE.Vector2(p[0], p[1])));
                }
            }
            if (outer2D.length < 3) return;
            const tris = THREE.ShapeUtils.triangulateShape(outer2D, holes2D);
            const allPts = [...outer2D, ...holes2D.flat()];
            for (let t = 0; t < tris.length; t++) {
                const [i0, i1, i2] = tris[t];
                const p0 = toXYZ(allPts[i0].x, allPts[i0].y);
                const p1 = toXYZ(allPts[i1].x, allPts[i1].y);
                const p2 = toXYZ(allPts[i2].x, allPts[i2].y);
                if (!spherize) {
                    if (
                        Math.abs(p0[0] - p1[0]) > 1.0 ||
                        Math.abs(p1[0] - p2[0]) > 1.0 ||
                        Math.abs(p0[0] - p2[0]) > 1.0
                    ) {
                        continue;
                    }
                }
                positions.push(p0[0], p0[1], p0[2], p1[0], p1[1], p1[2], p2[0], p2[1], p2[2]);
            }
        };

        for (let fi = 0; fi < features.length; fi++) {
            const geom = features[fi]?.geometry;
            if (!geom) continue;
            if (geom.type === 'Polygon') addPolygon(geom.coordinates);
            else if (geom.type === 'MultiPolygon') {
                for (let pi = 0; pi < geom.coordinates.length; pi++) addPolygon(geom.coordinates[pi]);
            }
        }
        const geo = new THREE.BufferGeometry();
        geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
        const mat = new THREE.MeshBasicMaterial({
            color: '#6bb0d6',
            transparent: true,
            opacity: 0.88,
            side: THREE.DoubleSide,
            depthWrite: false,
        });
        return { fillGeo: geo, fillMat: mat };
    }, [features, spherize, xBounds, remapTexture, remapBorders, flipY, yBounds, proj]);

    useEffect(() => () => { fillGeo.dispose(); fillMat.dispose(); }, [fillGeo, fillMat]);
    return (
        <group>
            <mesh geometry={fillGeo} material={fillMat} renderOrder={2} />
            <Borders features={features} radius={1.0011} zOffset={0.0008} colorHex="#3b78a0" />
        </group>
    );
}

const CountryBorders = () => {
    const [worldFeatures, setWorldFeatures] = useState<any[] | null>(
        () => geoCache.get('./world_countries_chn.json') ?? null
    );
    const [coastFeatures, setCoastFeatures] = useState<any[] | null>(
        () => geoCache.get('./ne_50m_coastline.json') ?? null
    );
    const [lakeFeatures, setLakeFeatures] = useState<any[] | null>(
        () => geoCache.get('./ne_50m_lakes.json') ?? null
    );
    const [riverFeatures, setRiverFeatures] = useState<any[] | null>(
        () => geoCache.get('./ne_50m_rivers.json') ?? null
    );
    const [swapSides, setSwapSides] = useState<boolean>(false);

    const { dataShape, shape, borderCompatible, dimNames, dimUnits } = useGlobalStore(
        useShallow((s) => ({
            dataShape: s.dataShape,
            shape: s.shape,
            borderCompatible: s.borderCompatible,
            dimNames: s.dimNames,
            dimUnits: s.dimUnits,
        }))
    );
    const { zIdx } = useAxisIndices();
    const volLayout = detectVolumeAxisLayout(dimNames[zIdx], dimUnits[zIdx]);
    const { zRange, plotType, showBorders, showCoastlines, showLakes, showRivers, timeScale, rotateFlat } =
        usePlotStore(
            useShallow((s) => ({
                zRange: s.zRange,
                plotType: s.plotType,
                showBorders: s.showBorders,
                showCoastlines: s.showCoastlines,
                showLakes: s.showLakes,
                showRivers: s.showRivers,
                timeScale: s.timeScale,
                rotateFlat: s.rotateFlat,
            }))
        );
    const isDepthVol = plotType === 'volume' && volLayout === 'depth';
    const { analysisMode, analysisDim: axis } = useAnalysisStore(useShallow((s) => s));
    const spherize = plotType === 'sphere';

    useFrame(({ camera }) => {
        if (spherize) return;
        if (Math.abs(camera.rotation.z) > Math.PI / 2) {
            setSwapSides(true);
        } else if (swapSides) {
            setSwapSides(false);
        }
    });

    useEffect(() => {
        let alive = true;
        if (showBorders && !worldFeatures) {
            loadGeoJsonLayer('./world_countries_chn.json').then((f) => { if (alive) setWorldFeatures(f); }).catch(() => {});
        }
        return () => { alive = false; };
    }, [showBorders, worldFeatures]);

    useEffect(() => {
        let alive = true;
        if (showCoastlines && !coastFeatures) {
            loadGeoJsonLayer('./ne_50m_coastline.json').then((f) => { if (alive) setCoastFeatures(f); }).catch(() => {});
        }
        return () => { alive = false; };
    }, [showCoastlines, coastFeatures]);

    useEffect(() => {
        let alive = true;
        if (showLakes && !lakeFeatures) {
            loadGeoJsonLayer('./ne_50m_lakes.json').then((f) => { if (alive) setLakeFeatures(f); }).catch(() => {});
        }
        return () => { alive = false; };
    }, [showLakes, lakeFeatures]);

    useEffect(() => {
        let alive = true;
        if (showRivers && !riverFeatures) {
            loadGeoJsonLayer('./ne_50m_rivers.json').then((f) => { if (alive) setRiverFeatures(f); }).catch(() => {});
        }
        return () => { alive = false; };
    }, [showRivers, riverFeatures]);

    const isPC = plotType == 'point-cloud';
    const isFlatMap = plotType == 'flat';
    const timeRatio = isPC ? dataShape[0] / dataShape[2] : Math.max(dataShape[0] / dataShape[2], 2);
    const depthRatio = shape && shape.x > 0 ? (dataShape[0] / dataShape[2]) * timeScale : 1;
    const globalScale = isPC ? dataShape[2] / 500 : 1;
    const depthScale = isPC ? depthRatio : timeRatio / 2;
    const aspectRatio = shape && shape.y > 0 ? shape.x / shape.y : 1;
    if (!borderCompatible) return null;

    const layerVisible = !analysisMode || !axis;
    return (
        <group
            rotation={[isDepthVol ? -Math.PI / 2 : rotateFlat ? -Math.PI / 2 : 0, 0, 0]}
            scale={[globalScale, globalScale * (spherize ? 1 : 2 / aspectRatio), globalScale]}
        >
            <group
                visible={layerVisible}
                position={
                    spherize || isFlatMap
                        ? [0, 0, isFlatMap ? 0.001 : 0]
                        : [
                              0,
                              0,
                              plotType === 'volume' && volLayout === 'depth'
                                  ? zRange[1] * depthScale
                                  : swapSides
                                    ? zRange[0] * depthScale
                                    : zRange[1] * depthScale,
                          ]
                }
            >
                {showLakes && lakeFeatures && <LakePolygons features={lakeFeatures} />}
                {showRivers && riverFeatures && (
                    <Borders features={riverFeatures} radius={1.001} zOffset={0.0005} colorHex="#4a8db8" />
                )}
                {showCoastlines && coastFeatures && <Borders features={coastFeatures} radius={1.0012} />}
                {showBorders && worldFeatures && <Borders features={worldFeatures} radius={1.0015} zOffset={0.0004} />}
            </group>
        </group>
    );
};

export { CountryBorders };
