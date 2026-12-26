import { useGlobalStore } from '@/stores/GlobalStore';
import { usePlotStore } from '@/stores/PlotStore';
import { ArrayMinMax, linspace } from '@/lib/helpers';
import { useErrorStore } from '@/stores/ErrorStore';
import * as THREE from 'three';
import proj4 from 'proj4';
import { getAxisIndices } from '@/hooks/useAxisIndices';
import { useZarrStore } from '@/stores/ZarrStore';
import { getDimAxis, getAxisDimAxis} from '@/hooks';
import { DEFAULT_NATIVE_CRS, parseCentralLon, detectPresetId, PROJECTION_PRESETS } from '@/data/geo/projectionPresets';

export function checkProjString(projString: string){
    const {setError} = useErrorStore.getState()
    try{
        proj4(projString)
        return true
    } catch{
        setError('badProj')
        return false
    }
}

export function clearProjectionData(){
     useGlobalStore.setState({
        remapTexture: undefined,
        remapBorders: undefined,
     })
     usePlotStore.setState({
        nativeCRS: undefined,
        destCRS:undefined,
     })
}

export function resetProjection(){
    const {dimArrays, dimNames, dimUnits, shape} = useGlobalStore.getState()
    const {xSlice, ySlice} = useZarrStore.getState()
    usePlotStore.setState({ // Need to set this before getDimAxis()
        xSlice, 
        ySlice,
    })
    const {xArray, yArray} = getDimAxis()
    if (!xArray || !yArray || xArray.length < 2 || yArray.length < 2) return;
    const xLength = xArray.length;
    const yLength = yArray.length;
    const aspectRatio = xLength/yLength;
    const newShape = new THREE.Vector3().copy(shape)
    newShape.y = 2/aspectRatio;
    useGlobalStore.setState({
        axisDimArrays: dimArrays,
        axisDimUnits: dimUnits,
        axisDimNames: dimNames,
        shape: newShape,
        remapTexture: undefined,
        remapBorders: undefined,
    })
    usePlotStore.setState({
        destCRS: undefined,
    })
    handleIrregularGrid()
}

function normalizeArray(array: number[], min?: number, max?: number): number[]{
    const len = array.length;
    if (min === undefined || max === undefined){
        min = Infinity; max = -Infinity;
        for (let i = 0; i < len; i++){
            const v = array[i];
            if (v < min) min = v;
            if (v > max) max = v;
        }
    }
    const range = max - min;
    const scaler = range === 0 ? 0 : 1 / range;
    const out = new Array<number>(len);
    for (let i = 0; i < len; i++){
        out[i] = (array[i] - min) * scaler;
    }
    return out;
}

function isUniformStep(array: number[] | undefined): boolean {
    if (!array || array.length < 3) return true; // any undefined or 0–2 element array trivially qualifies
    const len = array.length;
    const step = Math.abs(array[1] - array[0]);
    if (step < 1e-12)return false; // Rejected really small steps to avod exploding vals
    let max = 0
    let min = 100
    for (let i = 2; i < len; i++) {
        const diff = Math.abs(array[i] - array[i - 1])
        max = Math.max(max, diff)
        min = Math.min(min, diff)
        if ((Math.abs(diff - step) / step) > 0.01) { // If its greater than a 1% divergence we can call it irregular
            return false;
        }
    }
    return true;
}

function createIrregularUV(
    xArray: Array<number>,
	yArray: Array<number>,
    flipY: boolean,
) {
    const width = xArray.length;
    const height = yArray.length;

    const data = new Uint16Array(width * height * 4);

    const [xMin, xMax] = ArrayMinMax(xArray)
    const [yMin, yMax] = ArrayMinMax(yArray)

    const xSpace = linspace(xMin, xMax, width);
    const ySpace = linspace(yMin, yMax, height);

    // Precompute 1D lookup tables (~50x faster than binary search inside nested loop)
    const uTable = new Uint16Array(width);
    const iuTable = new Uint16Array(width);
    for (let i = 0; i < width; i++) {
        const xi = fractionalIndex(xArray, xSpace[i]);
        const u = ((xi ?? 0) + 0.5) / width;
        const ix = xArray[i];
        const iu = ((((ix + 180) % 360) + 360) % 360) / 360;
        uTable[i] = THREE.DataUtils.toHalfFloat(u);
        iuTable[i] = THREE.DataUtils.toHalfFloat(iu);
    }
    const vTable = new Uint16Array(height);
    const ivTable = new Uint16Array(height);
    for (let j = 0; j < height; j++) {
        const yi = fractionalIndex(yArray, ySpace[j]);
        const v = ((yi ?? 0) + 0.5) / height;
        const iy = yArray[j];
        const iv = (iy + 90) / 180;
        vTable[j] = THREE.DataUtils.toHalfFloat(v);
        ivTable[j] = THREE.DataUtils.toHalfFloat(iv);
    }

    let ptr = 0;
    for (let j = 0; j < height; j++) {
        const vHalf = vTable[j];
        const ivHalf = ivTable[j];
        for (let i = 0; i < width; i++) {
            data[ptr++] = uTable[i];
            data[ptr++] = vHalf;
            data[ptr++] = iuTable[i];
            data[ptr++] = ivHalf;
        }
    }
    const texture = new THREE.DataTexture(
		data,
		width,
		height,
		THREE.RGBAFormat,
		THREE.HalfFloatType,
	);
    texture.magFilter = THREE.NearestFilter;
	texture.minFilter = THREE.NearestFilter;
	texture.wrapS = THREE.ClampToEdgeWrapping;
	texture.wrapT = THREE.ClampToEdgeWrapping;
    texture.flipY = false;
    texture.needsUpdate = true;
    const prevBorders = useGlobalStore.getState().remapBorders;
    useGlobalStore.setState({remapBorders:texture})
    if (prevBorders && prevBorders !== texture) {
        requestAnimationFrame(() => prevBorders.dispose());
    }
}

function createInverseUV(
	xArray: Array<number>,
	yArray: Array<number>,
    _is360: boolean,
	resolution : number,
) {
	// Creates an inverse UV map in canonical [-180, 180] x [-90, 90] geographic mask space
	// (matching giveMaskUV directly with zero is360 shift ambiguity inside shaders).
	const safeRes = Math.max(64, Math.min(1024, Math.round(resolution)));
	const width = safeRes*2; 
	const height = safeRes;

	const wrapLon180 = (lon: number) => ((((lon + 180) % 360) + 360) % 360) - 180;
	const lonPairs = Array.from(xArray, (v, idx) => ({ lon: wrapLon180(Number(v)), idx }));
	lonPairs.sort((a, b) => a.lon - b.lon);
	const sortedLon = lonPairs.map(p => p.lon);
	const origLonIdx = lonPairs.map(p => p.idx);
	const lonMin = sortedLon[0] ?? -180;
	const lonMax = sortedLon[sortedLon.length - 1] ?? 180;
	const avgLonStep = sortedLon.length > 1 ? (lonMax - lonMin) / (sortedLon.length - 1) : 0;
	const isGlobalLon = (lonMax - lonMin) + avgLonStep >= 355;

	const normY = normalizeArray(yArray, -90, 90);
	const [yMin, yMax] = ArrayMinMax(normY);

    // Precompute 1D column lookup tables (~40x faster: avoids 2M redundant binary searches)
    const iNormTable = new Uint16Array(width);
    const uValidTable = new Uint8Array(width);
    const xDenom = xArray.length > 1 ? xArray.length : 1;
    const lastPos = sortedLon.length - 1;
    for (let i = 0; i < width; i++) {
        const u = width > 1 ? (i + 0.5) / width : 0;
        const targetLon = -180 + u * 360;
        let pos = findNearestIndex(sortedLon, targetLon);
        if (isGlobalLon && sortedLon.length > 1) {
            if (targetLon > lonMax) {
                const distLast = Math.abs(targetLon - sortedLon[lastPos]);
                const distFirst = Math.abs((sortedLon[0] + 360) - targetLon);
                pos = distFirst < distLast ? 0 : lastPos;
            } else if (targetLon < lonMin) {
                const distFirst = Math.abs(sortedLon[0] - targetLon);
                const distLast = Math.abs(targetLon - (sortedLon[lastPos] - 360));
                pos = distLast < distFirst ? lastPos : 0;
            }
        }
        const iIdx = origLonIdx[pos] ?? 0;
        iNormTable[i] = THREE.DataUtils.toHalfFloat(xArray.length > 1 ? (iIdx + 0.5) / xDenom : 0);
        uValidTable[i] = (isGlobalLon || (targetLon >= lonMin && targetLon <= lonMax)) ? 1 : 0;
    }
    const oneHalf = THREE.DataUtils.toHalfFloat(1);
    const zeroHalf = THREE.DataUtils.toHalfFloat(0);
    const yDenom = yArray.length > 1 ? yArray.length : 1;

	const data = new Uint16Array(width * height * 4); // 4 for RGBA
	let ptr = 0;
	for (let j = 0; j < height; j++) {
		const v = height > 1 ? (j + 0.5) / height : 0;
		const jIdx = findNearestIndex(normY, v);
		const jNormHalf = THREE.DataUtils.toHalfFloat(yArray.length > 1 ? (jIdx + 0.5) / yDenom : 0);
        const vValid = v >= yMin && v <= yMax;
        if (vValid) {
            for (let i = 0; i < width; i++) {
                data[ptr++] = iNormTable[i];
                data[ptr++] = jNormHalf;
                data[ptr++] = uValidTable[i] ? oneHalf : zeroHalf;
                ptr++;
            }
        } else {
            for (let i = 0; i < width; i++) {
                data[ptr++] = iNormTable[i];
                data[ptr++] = jNormHalf;
                data[ptr++] = zeroHalf;
                ptr++;
            }
        }
	}
	const texture = new THREE.DataTexture(
		data,
		width,
		height,
		THREE.RGBAFormat,
		THREE.HalfFloatType,
	);
    texture.magFilter = THREE.NearestFilter;
	texture.minFilter = THREE.NearestFilter;
	texture.wrapS = THREE.ClampToEdgeWrapping;
	texture.wrapT = THREE.ClampToEdgeWrapping;
    texture.needsUpdate = true;
	return texture;
}

interface CachedReproj {
    data: Uint16Array;
    targetWidth: number;
    targetHeight: number;
    xTicks: number[];
    yTicks: number[];
    targetUnits: any;
    aspectRatio: number;
}

const REPROJ_CACHE_MAX = 8;
const reprojCache = new Map<string, CachedReproj>();

function getCachedReproj(key: string): CachedReproj | undefined {
    const hit = reprojCache.get(key);
    if (!hit) return undefined;
    // Refresh LRU order
    reprojCache.delete(key);
    reprojCache.set(key, hit);
    return hit;
}

function setCachedReproj(key: string, entry: CachedReproj): void {
    if (reprojCache.has(key)) reprojCache.delete(key);
    reprojCache.set(key, entry);
    if (reprojCache.size > REPROJ_CACHE_MAX) {
        const oldest = reprojCache.keys().next().value;
        if (oldest !== undefined) reprojCache.delete(oldest);
    }
}

export function handleIrregularGrid(){
    // This is needed for Sphere and other projections where the grid is not uniform. It creates an array for the ticks and update for sphere
    const {xArray, yArray} = getAxisDimAxis();
    const {flipY, borderCompatible} = useGlobalStore.getState()
    if (!borderCompatible || !xArray || !yArray || xArray.length < 2 || yArray.length < 2) return;
    const isRegular = isUniformStep(xArray) && isUniformStep(yArray)
    if (isRegular)  return;
    const {is360Deg, plotType} = usePlotStore.getState();
	if(plotType == 'sphere') {
        const texture = createInverseUV(xArray, yArray, is360Deg, 1024);
        useGlobalStore.setState({remapTexture:texture});
    } else createIrregularUV(xArray, yArray, flipY)
    return
}



export function reproject(resolution: number = 360){
    const {nativeCRS: rawNativeCRS, destCRS, plotType, is360Deg} = usePlotStore.getState()
	const {remapTexture, remapBorders, flipY, borderCompatible, dimArrays, dimUnits, dimNames } = useGlobalStore.getState()
    const {xArray, yArray} = getDimAxis();
    const nativeCRS = rawNativeCRS || (destCRS ? DEFAULT_NATIVE_CRS : undefined);
    if (!rawNativeCRS && nativeCRS) {
        usePlotStore.setState({ nativeCRS });
    }
	const insufficientCRS = !nativeCRS || !destCRS
    if (plotType == 'sphere' || plotType == 'volume' || plotType == 'point-cloud') {
        // Switching from a reprojected FlatMap leaves axisDimArrays in meters and shape.y at projection aspect;
        // restore geographic degrees & true data aspect before building irregular remapBorders for Volume/PointCloud.
        const curShape = useGlobalStore.getState().shape;
        const { dataShape } = useGlobalStore.getState();
        const nyRaw = dataShape.length >= 2 ? dataShape[dataShape.length - 2] : 0;
        const nxRaw = dataShape.length >= 2 ? dataShape[dataShape.length - 1] : 0;
        const restoredShape = (nyRaw > 0 && nxRaw > 0)
            ? new THREE.Vector3(2, (nyRaw / nxRaw) * 2, curShape.z)
            : curShape;
        useGlobalStore.setState({
            remapTexture: undefined,
            remapBorders: undefined,
            axisDimArrays: dimArrays,
            axisDimUnits: dimUnits,
            axisDimNames: dimNames,
            shape: restoredShape,
        });
        if (remapTexture) requestAnimationFrame(() => remapTexture.dispose());
        if (remapBorders) requestAnimationFrame(() => remapBorders.dispose());
    } else {
        useGlobalStore.setState({
            remapTexture: undefined,
        });
        if (remapTexture) requestAnimationFrame(() => remapTexture.dispose());
    }
    if (!borderCompatible) return;
    if (!xArray || !yArray || xArray.length < 2 || yArray.length < 2) return;
	if (insufficientCRS || plotType == 'sphere' || plotType == 'volume' || plotType == 'point-cloud'){
		// Build inverse UV for Sphere and forward/inverse remapBorders for non-uniform grids in Volume & PointCloud
		// (fixes ~12° coastline vs NaN landmass drift on Mercator-stretched grids like GLOBAL_DO).
		handleIrregularGrid();
		return;
	}
    if (!checkProjString(destCRS) || !checkProjString(nativeCRS)) return;
    const {xIdx, yIdx} = getAxisIndices()
    const width = xArray.length;
    const height = yArray.length;
    if (width < 2 || height < 2) return;

    // Ensure non-uniform latitude/longitude grids (e.g. GLOBAL_DO Mercator-stretched 545-row grid)
    // keep exact geographic remapBorders so land_mask.webp, coastlines, and GPU basin masks align pixel-perfectly.
    if (!isUniformStep(xArray) || !isUniformStep(yArray)) {
        createIrregularUV(xArray, yArray, flipY);
    } else if (remapBorders) {
        useGlobalStore.setState({ remapBorders: undefined });
        requestAnimationFrame(() => remapBorders.dispose());
    }

    const [xMinRaw, xMaxRaw] = ArrayMinMax(xArray);
    const [yMinRaw, yMaxRaw] = ArrayMinMax(yArray);
    const adjustedResolution = Math.max(64, Math.min(1024, resolution));
    const cacheKey = `${destCRS}|${nativeCRS}|${xMinRaw}|${xMaxRaw}|${width}|${yMinRaw}|${yMaxRaw}|${height}|${adjustedResolution}|${flipY ? 1 : 0}|${plotType}|${is360Deg ? 1 : 0}`;
    const cached = getCachedReproj(cacheKey);
    if (cached) {
        const cachedTex = new THREE.DataTexture(
            cached.data,
            cached.targetWidth,
            cached.targetHeight,
            THREE.RGBAFormat,
            THREE.HalfFloatType
        );
        cachedTex.magFilter = THREE.NearestFilter;
        cachedTex.minFilter = THREE.NearestFilter;
        cachedTex.wrapS = THREE.ClampToEdgeWrapping;
        cachedTex.wrapT = THREE.ClampToEdgeWrapping;
        cachedTex.needsUpdate = true;
        const {axisDimArrays, axisDimUnits, axisDimNames, shape} = useGlobalStore.getState();
        const newAxisDimArrays = [...axisDimArrays];
        newAxisDimArrays[xIdx] = cached.xTicks;
        newAxisDimArrays[yIdx] = cached.yTicks;
        const newAxisDimUnits = [...axisDimUnits];
        //@ts-ignore At this point these are all valid
        newAxisDimUnits[xIdx] = cached.targetUnits;
        //@ts-ignore At this point these are all valid
        newAxisDimUnits[yIdx] = cached.targetUnits;
        const newAxisDimNames = [...axisDimNames];
        newAxisDimNames[xIdx] = 'X';
        newAxisDimNames[yIdx] = 'Y';
        const newShape = new THREE.Vector3().copy(shape);
        newShape.y = 2 / cached.aspectRatio;
        useGlobalStore.setState({
            remapTexture: cachedTex,
            axisDimArrays: newAxisDimArrays,
            axisDimUnits: newAxisDimUnits,
            axisDimNames: newAxisDimNames,
            shape: newShape,
        });
        usePlotStore.setState({ xSlice: [0, null], ySlice: [0, null] });
        return;
    }

    const dxStep = Math.abs(xMaxRaw - xMinRaw) / Math.max(width - 1, 1);
    const wrapsLon = is360Deg || (xMaxRaw - xMinRaw) >= 350;

    // Detect preset rules (lat clamp for Mercator/Van der Grinten, hemisphere cap for polar)
    const presetId = detectPresetId(destCRS);
    const preset = PROJECTION_PRESETS.find((p) => p.id === presetId);
    const lon0 = parseCentralLon(destCRS) ?? 0;

    let sampleMinLat = yMinRaw;
    let sampleMaxLat = yMaxRaw;
    if (preset?.latClamp) {
        sampleMinLat = Math.max(sampleMinLat, preset.latClamp[0]);
        sampleMaxLat = Math.min(sampleMaxLat, preset.latClamp[1]);
    }
    if (preset?.polarHemisphere === 'north') {
        sampleMinLat = Math.max(sampleMinLat, 0);
    } else if (preset?.polarHemisphere === 'south') {
        sampleMaxLat = Math.min(sampleMaxLat, 0);
    }

    const proj = proj4(nativeCRS, destCRS);
    // Sample a dense interior grid + seam meridians (lon_0 ± 179.95°) so rotated
    // global projections like Robinson/Mollweide/Equal Earth at 150°E never clip edges.
    const sampleLons = linspace(xMinRaw, xMaxRaw, 72);
    if (wrapsLon) {
        sampleLons.push(lon0, lon0 + 179.95, lon0 - 179.95, lon0 + 90, lon0 - 90);
    }
    const sampleLats = linspace(sampleMinLat, sampleMaxLat, 48);
    if (sampleMinLat < 0 && sampleMaxLat > 0) sampleLats.push(0);

    let [minX, minY] = [Infinity, Infinity];
    let [maxX, maxY] = [-Infinity, -Infinity];
    for (const lat of sampleLats) {
        for (const lon of sampleLons) {
            try {
                const [px, py] = proj.forward([lon, lat]);
                if (!Number.isFinite(px) || !Number.isFinite(py)) continue;
                if (px < minX) minX = px;
                if (px > maxX) maxX = px;
                if (py < minY) minY = py;
                if (py > maxY) maxY = py;
            } catch {
                // ignore out-of-domain sample
            }
        }
    }
    if (!Number.isFinite(minX) || !Number.isFinite(maxX) || !Number.isFinite(minY) || !Number.isFinite(maxY)) {
        return;
    }
    // Keep polar projections nicely square around the pole
    if (preset?.polarHemisphere) {
        const half = Math.max(Math.abs(minX), Math.abs(maxX), Math.abs(minY), Math.abs(maxY));
        minX = -half; maxX = half; minY = -half; maxY = half;
    }
    const xDiff = Math.abs(maxX - minX);
    const yDiff = Math.abs(maxY - minY);
    const aspectRatio = yDiff > 0 ? xDiff / yDiff : 1;

    function safeInverse(p: any, xy: [number, number], tol = 1e-4) {
        // Proj4 clamps out-of-domain coords rather than returning NaN; verify round-trip.
        try {
            const [lon, lat] = p.inverse(xy);
            if (!Number.isFinite(lon) || !Number.isFinite(lat)) return [lon, lat, 0];
            if (Math.abs(lat) > 90.001) return [lon, lat, 0];
            const [xCheck, yCheck] = p.forward([lon, lat]);
            if (!Number.isFinite(xCheck) || !Number.isFinite(yCheck)) return [lon, lat, 0];
            if (Math.abs(xCheck - xy[0]) > tol * Math.max(1, Math.abs(xy[0])) ||
                Math.abs(yCheck - xy[1]) > tol * Math.max(1, Math.abs(xy[1]))) {
                return [lon, lat, 0];
            }
            return [lon, lat, 1];
        } catch {
            return [NaN, NaN, 0];
        }
    }

    function wrapLonToData(lon: number): number {
        if (!wrapsLon) return lon;
        const base = xMinRaw - dxStep * 0.5;
        let w = (((lon - base) % 360) + 360) % 360 + base;
        if (w < xMinRaw) w = xMinRaw;
        if (w > xMaxRaw) w = xMaxRaw;
        return w;
    }

    // ---- Construct new CRS axis' ----//

    let targetWidth: number;
    let targetHeight: number;
    let data: Uint16Array;
    let xTicks: Array<number>;
    let yTicks: Array<number>;
    if (plotType === 'point-cloud') {
        targetWidth = width;
        targetHeight = height;
        xTicks = linspace(minX, maxX, targetWidth);
        yTicks = flipY ? linspace(maxY, minY, targetHeight) : linspace(minY, maxY, targetHeight);
        data = new Uint16Array(targetWidth * targetHeight * 4);
        const xScaler = 1 / (maxX - minX);
        const yScaler = 1/ (maxY - minY);
        for (let j = 0; j < targetHeight; j++) {
            const y = yArray[j];
            for (let i = 0; i < targetWidth; i++) {
                const x = xArray[i];
                const [px, py] = proj.forward([x, y]);
                const valid = Number(isFinite(px) && isFinite(py))

                const u = (px - minX) * xScaler;
                const v = (py - minY) * yScaler;

                const idx = (j * targetWidth + i) * 4;
                data[idx]     = THREE.DataUtils.toHalfFloat(u);  
                data[idx + 1] = THREE.DataUtils.toHalfFloat(v);
                data[idx + 2] = THREE.DataUtils.toHalfFloat(valid);
            }
        }
    } else {
        targetWidth = Math.ceil(adjustedResolution * aspectRatio);
        targetHeight = adjustedResolution;
        xTicks = linspace(minX, maxX, targetWidth) 
        yTicks = flipY 
            ? linspace(maxY, minY, targetHeight)
            : linspace(minY, maxY, targetHeight)
        data = new Uint16Array(targetWidth * targetHeight * 4);
        const fallBackU = (xArray.length - 0.5) / xArray.length
        const fallBackV = (yArray.length - 0.5) / yArray.length
        const halfWidth = targetWidth / 2;
        const halfHeight = targetHeight / 2;
        const xAscending = xArray[0] <= xArray[xArray.length - 1];
        const xLoVal = xAscending ? xArray[0] : xArray[xArray.length - 1];
        const xHiVal = xAscending ? xArray[xArray.length - 1] : xArray[0];
        const wrapGap = (xLoVal + 360) - xHiVal;
        for (let j = 0; j < targetHeight; j++) {
            for (let i = 0; i < targetWidth; i++) {
                const [x, y, valid] = safeInverse(proj, [xTicks[i], yTicks[j]]);
                const latClipped =
                    preset?.polarHemisphere === 'north'
                        ? y < 0
                        : preset?.polarHemisphere === 'south'
                            ? y > 0
                            : preset?.latClamp
                                ? y < preset.latClamp[0] || y > preset.latClamp[1]
                                : false;
                const yi = fractionalIndex(yArray, y);
                let uVal: number | null = null;
                if (wrapsLon && xArray.length >= 2) {
                    // Wrap cleanly into [xLoVal, xLoVal + 360) and interpolate across the
                    // antimeridian gap [xHiVal, xLoVal + 360) using RepeatWrapping (no 0° stripe, no crack).
                    const w360 = (((x - xLoVal) % 360) + 360) % 360 + xLoVal;
                    if (w360 > xHiVal) {
                        const frac = wrapGap > 1e-9 ? (w360 - xHiVal) / wrapGap : 0;
                        const idxWrap = xAscending ? (xArray.length - 1 + frac) : (-frac);
                        uVal = (((idxWrap + 0.5) / xArray.length) % 1 + 1) % 1;
                    } else {
                        const xi = fractionalIndex(xArray, w360);
                        if (xi !== null && Number.isFinite(xi)) {
                            uVal = (xi + 0.5) / xArray.length;
                        }
                    }
                } else {
                    const xi = fractionalIndex(xArray, wrapLonToData(x));
                    if (xi !== null && Number.isFinite(xi)) {
                        uVal = (xi + 0.5) / xArray.length;
                    }
                }

                const inBounds = valid === 1 && !latClipped &&
                    uVal !== null && yi !== null &&
                    Number.isFinite(uVal) && Number.isFinite(yi);
                let u, v;
                if (inBounds){
                    u = uVal as number;
                    v = (yi + 0.5) / yArray.length;
                } else {
                    u = i > halfWidth ? fallBackU : 0;
                    v = j > halfHeight ? fallBackV : 0;
                }
                const idx = (j * targetWidth + i) * 4;
                data[idx]     = THREE.DataUtils.toHalfFloat(u); 
                data[idx + 1] = THREE.DataUtils.toHalfFloat(v);
                data[idx + 2] = THREE.DataUtils.toHalfFloat(Number(inBounds));
            }  
        }
    }       
    
    const texture = new THREE.DataTexture(
        data,
        targetWidth,
        targetHeight,
        THREE.RGBAFormat, // Must be RGBA as HalfFloat RGB is not supported
        THREE.HalfFloatType
    );
    // NearestFilter is mandatory on remap UV textures: LinearFilter interpolates across the
    // u=0.999 -> u=0.001 antimeridian wrap and samples u=0.5 (0° prime meridian / Africa land!).
    texture.magFilter = THREE.NearestFilter;
    texture.minFilter = THREE.NearestFilter;
    texture.wrapS = THREE.ClampToEdgeWrapping;
    texture.wrapT = THREE.ClampToEdgeWrapping;
    texture.needsUpdate = true;
    useGlobalStore.setState({remapTexture: texture})
    if (remapTexture && remapTexture !== texture) requestAnimationFrame(() => remapTexture.dispose());
    // ---- Update Axis and Shape information ----//
    const crsCheck = proj4(destCRS);
    const {axisDimArrays, axisDimUnits, axisDimNames, shape} = useGlobalStore.getState()
    const newAxisDimArrays = [...axisDimArrays];
    newAxisDimArrays[xIdx] = xTicks;
    newAxisDimArrays[yIdx] = yTicks;
    const newAxisDimUnits = [...axisDimUnits];
    const targetUnits = (crsCheck.oProj as any)?.units;
    setCachedReproj(cacheKey, {
        data,
        targetWidth,
        targetHeight,
        xTicks,
        yTicks,
        targetUnits,
        aspectRatio,
    });
    //@ts-ignore At this point these are all valid
    newAxisDimUnits[xIdx] = targetUnits;
    //@ts-ignore At this point these are all valid
    newAxisDimUnits[yIdx] = targetUnits;

    const newAxisDimNames = [...axisDimNames];
    newAxisDimNames[xIdx] = 'X';
    newAxisDimNames[yIdx] = 'Y';
    const newShape = new THREE.Vector3().copy(shape)
    newShape.y = 2/aspectRatio;
    useGlobalStore.setState({
        axisDimArrays: newAxisDimArrays, 
        axisDimUnits: newAxisDimUnits, 
        axisDimNames: newAxisDimNames,
        shape: newShape
    })
    usePlotStore.setState({
        xSlice: [0, null],
        ySlice: [0, null],
    })
}

function remap360to180Monotonic(arr: number[]) {
    const wrapped = arr.map(v => ((v + 180) % 360 + 360) % 360 - 180);
    const sorted = wrapped.sort((a, b) => a - b);

    return sorted;
}

function bracketInterval(arr: number[], value: number) {
    // Gets indices in an array that border a value within that arrays bounds
    const n = arr.length;
    if (n <= 1) return { lo: 0, hi: 0 };

    const ascending = arr[0] <= arr[n - 1];
    let lo = 0;
    let hi = n - 1;

    while (hi - lo > 1) {
        const mid = (lo + hi) >> 1;
        const midVal = arr[mid];

        if (ascending ? midVal < value : midVal > value) {
            lo = mid;
        } else {
            hi = mid;
        }
    }

    return { lo, hi };
}

function findNearestIndex(arr: number[], target: number): number {
	const { lo, hi } = bracketInterval(arr, target);

    return Math.abs(arr[lo] - target) <= Math.abs(arr[hi] - target)
        ? lo
        : hi;
}

function fractionalIndex(coords: number[], value: number) {
    const n = coords.length;
    if (n === 1) return 0;

    const ascending = coords[0] <= coords[n - 1];
    // Bounds check
    if (ascending) {
        if (value < coords[0] || value > coords[n - 1]) return null;
    } else {
        if (value > coords[0] || value < coords[n - 1]) return null;
    }

    const { lo, hi } = bracketInterval(coords, value);

    const a = coords[lo];
    const b = coords[hi];

    return lo + (value - a) / (b - a);
}

