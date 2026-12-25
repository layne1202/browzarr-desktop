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
import { uniformUpdater } from '@/gpu/tsl/utils/uniformUpdater';

function appendSegmentPairs(
    out: number[],
    coords: [number, number][],
    toXYZ: (lon: number, lat: number) => THREE.Vector3,
    span = 1.0
) {
    let prev: THREE.Vector3 | null = null;
    for (let i = 0; i < coords.length; i++) {
        const [lon, lat] = coords[i];
        const cur = toXYZ(lon, lat);
        if (prev !== null && Math.abs(cur.x - prev.x) <= span) {
            out.push(prev.x, prev.y, prev.z, cur.x, cur.y, cur.z);
        }
        prev = cur;
    }
}

// Module-level JSON cache so switching datasets or remounting never re-fetches/re-parses GeoJSON
let cachedWorldFeatures: any[] | null = null;
let cachedLoadPromise: Promise<any[]> | null = null;

function loadStandardBorders(): Promise<any[]> {
    if (cachedWorldFeatures) {
        return Promise.resolve(cachedWorldFeatures);
    }
    if (!cachedLoadPromise) {
        cachedLoadPromise = fetch('./world_countries_chn.json')
            .then((r) => r.json())
            .then((d) => {
                cachedWorldFeatures = d.features ?? [];
                return cachedWorldFeatures as any[];
            })
            .catch((err) => {
                cachedLoadPromise = null;
                throw err;
            });
    }
    return cachedLoadPromise;
}

function Reproject([x, y] : [number, number], xBounds: [number, number], yBounds: [number, number], proj : Converter | undefined, preserveShiftedX = false){
    const {remapTexture, remapBorders, flipY} = useGlobalStore.getState()
	let [newX, newY] = [x, y];
	if (remapTexture && proj){
        [newX, newY]= proj.forward([x,y])
    }
    newX = (newX-xBounds[0])/(xBounds[1]-xBounds[0]);
    newY = (newY-yBounds[0])/(yBounds[1]-yBounds[0]);
    newY = (flipY && !remapBorders) ? 1 - newY : newY;
    if (remapBorders && !remapTexture){
        const [newV, _valid] = sampleCRS(remapBorders, newX, newY)
        if (!preserveShiftedX) newX = newV.x;
        // ySpace inside createIrregularUV is always ascending [yMin..yMax];
        // DataCube flips vertically via group scale.y=-1 when flipY=true.
        newY = flipY ? 1 - newV.y : newV.y;
    }
    newX -= 0.5
    newX *= 2;
    newY -= 0.5;
    
    return [newX, newY, 0] // I don't know why y is still half x 2 (which was for the original lat/lon aspect) also works for new CRS
}

function Spherize([lon, lat] : [number, number], radius = 1.001){
    const radLat = lat*Math.PI/180;
    const radLon = lon*Math.PI/180;
    const x = Math.cos(radLat) * Math.cos(radLon);
    const y = Math.sin(radLat);
    const z = Math.cos(radLat) * Math.sin(radLon);
    return [x * radius, y * radius, z * radius]
}

function wrapLon(lon: number, bounds: [number, number], bypass?:boolean) {
    if (bypass) return lon;
    const span = 360;
    if (span <= 0) return lon;
    return ((lon - bounds[0]) % span + span) % span + bounds[0];
}

function Borders({ features, radius = 1.001, zOffset = 0, colorHex }: { features: any[]; radius?: number; zOffset?: number; colorHex?: string }){
    const { plotType, nativeCRS, destCRS, centralLon, is360Deg } = usePlotStore(useShallow(s => ({
        plotType:s.plotType, nativeCRS:s.nativeCRS, destCRS:s.destCRS, centralLon:s.centralLon, is360Deg:s.is360Deg
    })))
    const {remapTexture, remapBorders, flipY} = useGlobalStore(useShallow(s => ({
        remapTexture:s.remapTexture, remapBorders:s.remapBorders, flipY:s.flipY
    })))
    const geoAxis = useGeoDimAxis();
    const dimAxis = useDimAxis();
    // When FlatMap is reprojected (remapTexture set), proj.forward() returns projected meters matching dimAxis.
    // On Sphere/Volume/PointCloud/unprojected FlatMap, bounds are geographic degrees from geoAxis.
    const xArray = remapTexture ? dimAxis.xArray : geoAxis.xArray;
    const yArray = remapTexture ? dimAxis.yArray : geoAxis.yArray;
    const isGlobalVolShifted = useMemo(() => {
        if (plotType !== 'volume' || remapTexture || !xArray || xArray.length < 2) return false;
        const span = Math.abs(Number(xArray[xArray.length - 1]) - Number(xArray[0]));
        return is360Deg || span >= 350;
    }, [plotType, remapTexture, xArray, is360Deg]);
    const [xBounds, yBounds] = useMemo(()=>{ 
        if (!xArray?.length || !yArray?.length || xArray.length < 2 || yArray.length < 2) {
            return [[-180, 180] as [number, number], [-90, 90] as [number, number]]
        }
        const minX = xArray[0]
        const maxX = xArray.at(-1) as number
		const minY = yArray[0]
        const maxY = yArray.at(-1) as number
        const dx = (maxX - minX) / (xArray.length - 1) / 2  // Pad by half a cell to match shader bounds (useCoordBounds)
        const dy = (maxY - minY) / (yArray.length - 1) / 2
        if (isGlobalVolShifted) {
            const cLon = centralLon ?? 160;
            return [[cLon - 180, cLon + 180] as [number, number], [minY - dy, maxY + dy] as [number, number]];
        }
        return [[minX - dx, maxX + dx] as [number, number], [minY - dy, maxY + dy] as [number, number]]
    },[xArray, yArray, isGlobalVolShifted, centralLon])
    const spherize = plotType ==='sphere'
    const proj = useMemo(()=>{
		try{
			return proj4(nativeCRS as string, destCRS as string)
		} catch {
			return undefined
		}
	},[nativeCRS, destCRS])

    const lineShaderMat = useMemo(() => createBorderMaterial(colorHex), [colorHex])

    // Merge all borders into ONE single THREE.LineSegments buffer (cuts ~500 draw calls down to 1 -> silky 60fps!)
    const mergedGeometry = useMemo(() => {
        const toXYZ = (lon: number, lat: number) => {
            if (spherize) {
                const [x, y, z] = Spherize([-lon, lat], radius);
                return new THREE.Vector3(x, y, z);
            }
            const [x, y, z] = Reproject([wrapLon(lon, xBounds, Boolean(remapTexture)), lat], xBounds, yBounds, proj, isGlobalVolShifted);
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
    }, [features, spherize, radius, zOffset, xBounds, remapTexture, remapBorders, flipY, yBounds, proj, isGlobalVolShifted]);

    const lineSegments = useMemo(() => new THREE.LineSegments(mergedGeometry, lineShaderMat), [mergedGeometry, lineShaderMat]);

    // --- CLEANUP --- //
    useEffect(() => () => { lineShaderMat.dispose() }, [lineShaderMat])
	useEffect(() => () => { mergedGeometry.dispose() }, [mergedGeometry])
    return <primitive object={lineSegments} />
}
const CountryBorders = () => {
    const [worldFeatures, setWorldFeatures] = useState<any[] | null>(cachedWorldFeatures)
    const [swapSides, setSwapSides] = useState<boolean>(false)

    const {dataShape, shape, borderCompatible, dimNames, dimUnits} = useGlobalStore(useShallow(s => ({
        dataShape: s.dataShape, shape: s.shape, borderCompatible: s.borderCompatible,
        dimNames: s.dimNames, dimUnits: s.dimUnits
    })))
    const { zIdx } = useAxisIndices();
    const volLayout = detectVolumeAxisLayout(dimNames[zIdx], dimUnits[zIdx]);
    const {zRange, plotType, showBorders, timeScale, rotateFlat, pointSize, useBorderTexture, is360Deg} = usePlotStore(useShallow(s => ({
        zRange: s.zRange, plotType: s.plotType, showBorders: s.showBorders, timeScale: s.timeScale, 
        rotateFlat: s.rotateFlat, pointSize: s.pointSize, useBorderTexture: s.useBorderTexture, is360Deg: s.is360Deg
    })))
    const isDepthVol = plotType === 'volume' && volLayout === 'depth';
    const {analysisMode, analysisDim:axis} = useAnalysisStore(useShallow(s => s))
    const spherize = plotType === 'sphere';
    useFrame(({camera})=>{
        if (spherize){return;}
        if (Math.abs(camera.rotation.z) > Math.PI/2 ){
            setSwapSides(true)
        }
        else{
            if (swapSides){setSwapSides(false)}
        }
    })
    useEffect(()=>{
        let alive = true;
        loadStandardBorders().then((world) => {
            if (!alive) return;
            setWorldFeatures(world);
        }).catch(() => {});
        return () => { alive = false; };
    },[])

    const isPC = plotType == 'point-cloud'
    const isFlatMap = plotType == "flat"
    const timeRatio = isPC ? dataShape[0]/dataShape[2] :  Math.max(dataShape[0]/dataShape[2],2)
    const depthRatio = (shape && shape.x > 0) ? dataShape[0]/dataShape[2] * timeScale : 1;
    const globalScale = isPC ? dataShape[2]/500 : 1
    const depthScale = isPC ? depthRatio : timeRatio/2
    const aspectRatio = (shape && shape.y > 0) ? (shape.x / shape.y) : 1;
    // Uniforms are owned and updated once by the active plot mesh (Sphere/FlatMap/DataCube/PointCloud)
    if (!borderCompatible) return null; // e.g. bigint coords on x/y
    return(
        <group
            rotation={[isDepthVol ? -Math.PI / 2 : (rotateFlat ? -Math.PI/2 : 0), 0, 0]}
            scale={[globalScale, globalScale * (spherize ? 1 : (2 / aspectRatio)), globalScale]}
        >
            <group 
                visible={showBorders && !useBorderTexture && (!analysisMode || !axis)}
                position={(spherize || isFlatMap) ? [0,0,(isFlatMap ? 0.001 : 0)] : [0, 0, (plotType === 'volume' && volLayout === 'depth') ? zRange[1]*depthScale : (swapSides ? zRange[0]*depthScale : zRange[1]*depthScale)]}
                rotation={[0, 0, 0]} 
            >
                {worldFeatures && <Borders features={worldFeatures} radius={1.0012} />}
            </group>
        </group>
    )
}

export { CountryBorders };

