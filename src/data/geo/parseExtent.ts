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
	if (typeof xArray[0] === 'bigint' || typeof yArray[0] === 'bigint'){ // e.g. transposed time axis. Not geographic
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
	const hasCRSVar = COMMON_CRS_NAMES.some(k => k in variables);
	let validCRS = undefined
	if (hasCRS && metadata){ // Metadata can't be undefined while hasCRS is true, but whatever
		validCRS = checkForCRS(metadata)
	}else if (hasPointer && metadata){
		for (const varName of COMMON_POINTER_NAMES){
			if (!(varName in variables)) continue;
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
	const xMin = Number(xArray[0]);
	const xMax = Number(xArray[xArray.length - 1]);
	const yStart = Number(yArray[0]);
	const yEnd = Number(yArray[yArray.length - 1]);
	// Guard degenerate length-1 axes so resolution never becomes NaN in Sphere/Flat UV shaders
	const xRes = xArray.length >= 2 ? Math.abs(Number(xArray[1]) - xMin) || 1 : 1;
	const yRes = yArray.length >= 2 ? Math.abs(Number(yArray[1]) - yStart) || 1 : 1;

	const { dimNames, dimUnits } = useGlobalStore.getState();
	const { xIdx, yIdx } = getAxisIndices();
	const xName = (dimNames[xIdx] ?? '').toLowerCase();
	const yName = (dimNames[yIdx] ?? '').toLowerCase();
	const xUnit = (dimUnits[xIdx] ?? '').toLowerCase();
	const yUnit = (dimUnits[yIdx] ?? '').toLowerCase();
	const looksLon = /^(lon|longitude|long|nav_lon|xlon)$/.test(xName) || /degrees?[_ ]*(e|east)/.test(xUnit);
	const looksLat = /^(lat|latitude|nav_lat|ylat)$/.test(yName) || /degrees?[_ ]*(n|north)/.test(yUnit);
	const lonLo = Math.min(xMin, xMax);
	const lonHi = Math.max(xMin, xMax);
	const yMin = Math.min(yStart, yEnd);
	const yMax = Math.max(yStart, yEnd);
	const inGeoBounds = lonLo >= -185 && lonHi <= 365 && yMin >= -90.5 && yMax <= 90.5;

	const is360Deg = (looksLon || Boolean(validCRS)) && lonHi > 180 && lonHi <= 365;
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
		lonExtent:[xMin, xMax],
		latExtent:yExtent as [number, number],
		lonResolution:xRes,
		latResolution:yRes,
		originalExtent:[xMin, xMax, yExtent[0], yExtent[1]],
		is360Deg
	})
	useGlobalStore.setState({
		borderCompatible
	})


	return
}


