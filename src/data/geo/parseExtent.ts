import { GetAttributes } from '@/data/zarr/ZarrLoaderLRU'
import { getDimAxis } from '@/hooks'
import { getAxisIndices } from '@/hooks/useAxisIndices'
import { useGlobalStore } from '@/stores/GlobalStore'
import { usePlotStore } from '@/stores/PlotStore'
import proj4 from 'proj4'

const COMMON_CRS_NAMES = [
	'esri_pe_string',
	'crs',
	'spatial_ref',
	'crs_wkt',
]
// We exclude EPSG since the number of valid EPSGs is limited for proj4js

const COMMON_POINTER_NAMES = [
	'grid_mapping_name',
	'grid_mapping',
]

const hasAny = (obj:Record<string, string>, keys:string[]) => keys.some(k => k in obj);

const checkForCRS = (metadata: Record<string, string>): string | undefined =>{
	//Loop through common CRS attribute names and see if they are valid in proj4js
	for (const key of COMMON_CRS_NAMES){
		if (!(key in metadata)) continue;
		try{
			const candidateCRS = metadata[key]
			proj4(candidateCRS)
			return candidateCRS
		} catch {continue}
	}
}

export const parseExtent = async () => {
	const {xArray, yArray} = getDimAxis()
	if (!xArray?.length || !yArray?.length || typeof xArray[0] === 'bigint' || typeof yArray[0] === 'bigint'){ // e.g. empty or transposed time axis. Not geographic
		usePlotStore.setState({
			nativeCRS: undefined,
			lonExtent: [-180, 180], latExtent: [-90, 90],
			lonResolution: 1, latResolution: 1,
			originalExtent: [-180, 180, -90, 90],
			is360Deg: false
		})
		useGlobalStore.setState({ borderCompatible: false })
		return
	}
	const {metadata, variables, flipY} = useGlobalStore.getState()
	const hasCRS = metadata ? hasAny(metadata, COMMON_CRS_NAMES) : false;
	const hasPointer = metadata ? hasAny(metadata, COMMON_POINTER_NAMES) : false;
	const hasCRSVar = COMMON_CRS_NAMES.some(k => variables.includes(k));
	let validCRS = undefined
	if (hasCRS && metadata){ // Metadata can't be undefined while hasCRS is true, but whatever
		validCRS = checkForCRS(metadata)
	}else if (hasPointer && metadata){
		for (const varName of COMMON_POINTER_NAMES){
			if (!variables.includes(varName)) continue;
			validCRS = checkForCRS(await GetAttributes(varName));
			if (validCRS) break;
		}
	}else if (hasCRSVar){
		for (const varName of COMMON_CRS_NAMES){
			if (!variables.includes(varName)) continue;
			validCRS = checkForCRS(await GetAttributes(varName));
			if (validCRS) break;
		}
	}
	const rawXMin = Number(xArray[0]);
	const rawXMax = Number(xArray[xArray.length - 1]);
	const rawYStart = Number(yArray[0]);
	const rawYEnd = Number(yArray[yArray.length - 1]);
	if (!Number.isFinite(rawXMin) || !Number.isFinite(rawXMax) || !Number.isFinite(rawYStart) || !Number.isFinite(rawYEnd)) {
		usePlotStore.setState({
			nativeCRS: validCRS,
			lonExtent: [-180, 180], latExtent: [-90, 90],
			lonResolution: 1, latResolution: 1,
			originalExtent: [-180, 180, -90, 90],
			is360Deg: false
		})
		useGlobalStore.setState({ borderCompatible: Boolean(validCRS) })
		return
	}
	const xMin = rawXMin;
	const xMax = rawXMax;
	const yStart = rawYStart;
	const yEnd = rawYEnd;
	// Guard degenerate length-1 axes so resolution never becomes NaN in Sphere/Flat UV shaders
	const xStepRaw = xArray.length >= 2 ? Math.abs(Number(xArray[1]) - xMin) : 1;
	const yStepRaw = yArray.length >= 2 ? Math.abs(Number(yArray[1]) - yStart) : 1;
	const xRes = (Number.isFinite(xStepRaw) && xStepRaw > 0) ? xStepRaw : 1;
	const yRes = (Number.isFinite(yStepRaw) && yStepRaw > 0) ? yStepRaw : 1;

	const { dimNames, dimUnits } = useGlobalStore.getState();
	const { xIdx, yIdx } = getAxisIndices();
	const xName = (dimNames[xIdx] ?? '').toLowerCase();
	const yName = (dimNames[yIdx] ?? '').toLowerCase();
	const xUnit = (dimUnits[xIdx] ?? '').toLowerCase();
	const yUnit = (dimUnits[yIdx] ?? '').toLowerCase();
	const looksLon = /^(lon|longitude|long|nav_lon|xlon|x)$/.test(xName) || /degrees?[_ ]*(e|east)/.test(xUnit);
	const looksLat = /^(lat|latitude|nav_lat|ylat|y)$/.test(yName) || /degrees?[_ ]*(n|north)/.test(yUnit);
	// Detect antimeridian-wrapping longitude arrays like JAMSTEC [0.5, 1.5, ..., 179.5, -179.5, ..., -0.5]
	// where naive min/max collapses a 360° global grid into a 1° strip!
	let lonWrappedGlobal = false;
	if (looksLon && xArray.length >= 20 && xMin >= 0 && xMax < 0 && xRes > 0 && xRes <= 10) {
		for (let i = 1; i < xArray.length; i++) {
			if (Number(xArray[i]) - Number(xArray[i - 1]) < -180) {
				lonWrappedGlobal = true;
				break;
			}
		}
	}
	const lonLo = lonWrappedGlobal ? 0 : Math.min(xMin, xMax);
	const lonHi = lonWrappedGlobal ? 360 : Math.max(xMin, xMax);
	const yMin = Math.min(yStart, yEnd);
	const yMax = Math.max(yStart, yEnd);
	const inGeoBounds = lonLo >= -185 && lonHi <= 365 && yMin >= -90.5 && yMax <= 90.5;

	const is360Deg = lonWrappedGlobal || ((looksLon || Boolean(validCRS)) && lonHi > 180 && lonHi <= 365);
	// Require actual geographic evidence (axis name/unit or CRS) in addition to numeric bounds
	// so abstract small matrices like (50, 50) never get painted with world coastlines.
	const borderCompatible = Boolean(validCRS) || (inGeoBounds && looksLon && looksLat);
	let yExtent, xExtent;
	if (borderCompatible){
		yExtent = flipY ? [yEnd, yStart] : [yStart, yEnd];
		xExtent = [lonLo, lonHi]
	} else {
		yExtent = [-90, 90]
		xExtent = [-180, 180]
	}
	usePlotStore.setState({
		nativeCRS:validCRS,
		lonExtent: xExtent as [number, number],
		latExtent:yExtent as [number, number],
		lonResolution:xRes,
		latResolution:yRes,
		originalExtent: [xExtent[0], xExtent[1], yExtent[0], yExtent[1]],
		is360Deg
	})
	useGlobalStore.setState({
		borderCompatible
	})


	return
}


