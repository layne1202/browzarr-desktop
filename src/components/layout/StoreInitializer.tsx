"use client";
import { useEffect, Suspense } from "react";
import { useSearchParams } from "next/navigation";
import { useGlobalStore } from "@/stores/GlobalStore";
import { useZarrStore } from '@/stores/ZarrStore';
import { usePlotStore } from "@/stores/PlotStore";
import { useAnalysisStore } from "@/stores/AnalysisStore";
import { loadNetCDF, NETCDF_EXT_REGEX } from "@/data/loaders/loadNetCDF";
import { loadNativeNetCDF, loadMultiNativeNetCDF, isNativeBackendAvailable } from "@/data/loaders/loadNativeNetCDF";
import { downloadWorkspaceProject, parseWorkspaceProject, serializeWorkspaceProject } from "@/lib/workspaceProject";
import { initPersistedPrefs } from "@/lib/persistPrefs";
import { prepareCleanToolMode } from "@/lib/resetState";
import { isRemoteStore, toHttps } from "@/data/geo/isRemoteStore";
import { GetStore } from "@/data/zarr/ZarrLoaderLRU";
import { useImageExportStore } from "@/stores/ImageExportStore";
import { useColormapStore } from "@/stores/ColormapStore";
import { useGraphStore } from "@/stores/GraphStore";
import { GetZarrMetadata, GetTitleDescription } from '@/data/zarr/ZarrLoaderLRU';
import { GetVariableNames } from '@/data/zarr/utils';
import { loadGeoTiff, GEOTIFF_EXT_REGEX } from "@/data/loaders/loadGeoTiff";
import { DEFAULT_NATIVE_CRS, lonLatToSphereDir } from "@/data/geo/projectionPresets";
import { reproject } from "@/gpu/textures/ProjectionTexture";

// Bumped on every setupZarr call so a slower, older store can't overwrite a newer one
let loadToken = 0;

export async function setupZarr(activeStore: Promise<any> ): Promise<boolean> {
	const token = ++loadToken;
	const isCurrent = () => token === loadToken;
	const {setTitleDescription, setVariables, setZMeta, setStoreFromURL, setOpenVariables} = useGlobalStore.getState()
	GetTitleDescription(activeStore).then((result) => { if (isCurrent()) setTitleDescription(result) }).catch(() => {});
	const fullmetadata = GetZarrMetadata(activeStore);
	const variables = GetVariableNames(fullmetadata);
	fullmetadata.then((e) => { if (isCurrent()) setZMeta(e) }).catch(() => {});
	try {
		const vars = await variables;
		if (!isCurrent()) return false;
		setVariables(vars);
		const { storeFromURL } = useGlobalStore.getState();
		if (storeFromURL) {
			setOpenVariables(true);
			setStoreFromURL(false);
		}
		return true;
	} catch {
		return false;
	}
}

function urlPath(url: string): string {
	try { return new URL(url).pathname; } catch { return url; }
}

// Resolves true once the store's variables are available, false if loading failed
export async function initializeStore(): Promise<boolean> {
	const {initStore} = useGlobalStore.getState()
	const {useNC, ReFetch, setCurrentStore} = useZarrStore.getState()
	// ---- Handle Code Inputs ---- //
	if (initStore.startsWith("local:")) {
		const path = initStore.replace('local:', '');  
		if (useNC){
			// ---- Local NC ----//
			const filename = path.split('/').pop() || 'file.nc';
			return fetch(`file?path=${encodeURIComponent(path)}`)
			.then(res => {
				if (!res.ok) throw new Error(`HTTP ${res.status}`);
				return res.blob();
			})
			.then(blob => loadNetCDF(new File([blob], filename)))
			.then(ok => { if (ok) ReFetch(); return ok; })
			.catch(e => {
				useGlobalStore.getState().setStatus(`Failed to load: ${e instanceof Error ? e.message : String(e)}`);
				return false;
			});
		} else {
			// ---- Local Zarr ---- //
			const encodedPath = encodeURIComponent(path);
			const zarrPath = `${window.location.origin}/zarr/${encodedPath}`;
			const newStore = GetStore(zarrPath);
			setCurrentStore(newStore);
			return setupZarr(newStore).then(ok => { if (ok) ReFetch(); return ok; });
		}
	} else {
		if (!isRemoteStore(initStore)) return false; // Localzarr and LocalNetCDF create & set custom stores that bypasses this step
		const url = toHttps(initStore);
		if (url !== initStore) useGlobalStore.getState().setInitStore(url);
		// ---- Take credentials out of shared state before anything else ---- //
		const { icechunkOptions, fetchOptions } = useZarrStore.getState();
		useZarrStore.setState({icechunkOptions: null, fetchOptions: null});
		const path = urlPath(url);

		if (NETCDF_EXT_REGEX.test(path)){
			return loadNetCDF(url, fetchOptions);
		} else if (GEOTIFF_EXT_REGEX.test(path)){
			return loadGeoTiff(url, fetchOptions);
		} else {
			// ---- Remote Zarr ---- //
			const newStore = GetStore(
				url,
				fetchOptions   ?? undefined,
				icechunkOptions ?? undefined
			);
			setCurrentStore(newStore);
			const {remapTexture} = useGlobalStore.getState();
			if (remapTexture) remapTexture.dispose();
			return setupZarr(newStore);
		}
	}
}

const safeJsonParse = (val: string | null): unknown => {
  if (val === null) return undefined;
  try {
    return JSON.parse(val);
  } catch {
    return val; // Fallback to raw string if JSON.parse fails
  }
};

function StoreInitializerInner() {
	const searchParams = useSearchParams();
	const setInitStore = useGlobalStore(s => s.setInitStore);
	useEffect(() => {
		const bridge = typeof window !== "undefined" ? (window as any).browzarrDesktop : undefined;
		const cleanups: (() => void)[] = [];

		const handleSaveProject = async () => {
			const ps = usePlotStore.getState();
			const gs = useGlobalStore.getState();
			const cm = useColormapStore.getState();
			const payload = {
				filePaths: ps.activeFilePaths,
				variable: gs.variable ?? null,
				plotType: ps.plotType,
				destCRS: ps.destCRS,
				centralLon: ps.centralLon,
				colormapName: cm.colormapName,
				flipColormap: cm.flipColormap,
				valueRange: ps.valueRange,
				cScale: ps.cScale,
				cOffset: ps.cOffset,
				nanColor: ps.nanColor,
				nanTransparency: ps.nanTransparency,
				selectedBasinId: ps.selectedBasinId,
				temporalMode: ps.temporalMode,
				depthInterpMode: ps.depthInterpMode,
				showCrossSection: ps.showCrossSection,
				crossSectionAxis: ps.crossSectionAxis,
				sliceXPos: ps.sliceXPos,
				sliceYPos: ps.sliceYPos,
				sliceZPos: ps.sliceZPos,
				transectPoints: ps.transectPoints,
				showIsoSurface: ps.showIsoSurface,
				isoThreshold: ps.isoThreshold,
				unitConversionId: ps.unitConversion.id,
				bbox: ps.exportBbox,
				gridStepDeg: ps.exportGridStep,
				smoothSeam180: ps.smoothSeam180,
				smoothSeamWidthDeg: ps.smoothSeamWidthDeg,
			};
			if (bridge?.saveFileDialog) {
				await bridge.saveFileDialog({
					title: "保存 Pelagic 工程 (.bzproj)",
					defaultPath: `${gs.variable || "workspace"}.bzproj`,
					filters: [{ name: "Pelagic Project", extensions: ["bzproj"] }],
					content: serializeWorkspaceProject(payload),
				});
			} else {
				downloadWorkspaceProject(payload);
			}
		};

		const applyProject = async (raw: string) => {
			try {
				const proj = parseWorkspaceProject(raw);
				if (proj.filePaths.length > 1 && isNativeBackendAvailable()) {
					await loadMultiNativeNetCDF(proj.filePaths);
				} else if (proj.filePaths.length === 1 && isNativeBackendAvailable()) {
					await loadNativeNetCDF(proj.filePaths[0]);
				}
				useColormapStore.getState().setFlipColormap(Boolean(proj.flipColormap));
				if (proj.colormapName) useColormapStore.getState().setColormapName(proj.colormapName);
				usePlotStore.setState({
					plotType: proj.plotType || "sphere",
					destCRS: proj.destCRS,
					centralLon: proj.centralLon ?? -150,
					valueRange: proj.valueRange ?? [0, 1],
					cScale: proj.cScale ?? 1,
					cOffset: proj.cOffset ?? 0,
					nanColor: proj.nanColor ?? "#d8dce2",
					nanTransparency: proj.nanTransparency ?? 0,
					selectedBasinId: proj.selectedBasinId ?? 0,
					showCrossSection: Boolean(proj.showCrossSection),
					sliceXPos: proj.sliceXPos ?? 0.5,
					sliceYPos: proj.sliceYPos ?? 0.5,
					sliceZPos: proj.sliceZPos ?? 0.5,
					transectPoints: proj.transectPoints ?? [],
					showIsoSurface: Boolean(proj.showIsoSurface),
					isoThreshold: proj.isoThreshold ?? 0.5,
					exportBbox: proj.bbox ?? null,
					exportGridStep: proj.gridStepDeg ?? 30,
					smoothSeam180: proj.smoothSeam180 ?? true,
					smoothSeamWidthDeg: proj.smoothSeamWidthDeg ?? 2,
				});
				if (proj.variable) useGlobalStore.setState({ variable: proj.variable });
				useZarrStore.getState().ReFetch();
			} catch (err) {
				console.error("Failed to open .bzproj:", err);
			}
		};

		window.addEventListener("browzarr:save-project", handleSaveProject);
		cleanups.push(() => window.removeEventListener("browzarr:save-project", handleSaveProject));

		if (bridge?.onOpenFile) {
			const off = bridge.onOpenFile((filePath: string) => {
				if (filePath && NETCDF_EXT_REGEX.test(filePath)) {
					loadNativeNetCDF(filePath).then(ok => {
						if (ok) {
							useGlobalStore.setState({ variable: undefined, openVariables: true });
							useZarrStore.getState().ReFetch();
						}
					});
				}
			});
			if (typeof off === "function") cleanups.push(off);
		}
		if (bridge?.onOpenMultiFiles) {
			const offM = bridge.onOpenMultiFiles((paths: string[]) => {
				if (Array.isArray(paths) && paths.length > 0) {
					loadMultiNativeNetCDF(paths).then(ok => {
						if (ok) {
							useGlobalStore.setState({ variable: undefined, openVariables: true });
							useZarrStore.getState().ReFetch();
						}
					});
				}
			});
			if (typeof offM === "function") cleanups.push(offM);
		}
		if (bridge?.onOpenProject) {
			const offP = bridge.onOpenProject((content: string) => { applyProject(content); });
			if (typeof offP === "function") cleanups.push(offP);
		}
		if (bridge?.onTriggerSaveProject) {
			const offS = bridge.onTriggerSaveProject(() => { handleSaveProject(); });
			if (typeof offS === "function") cleanups.push(offS);
		}
		if (bridge?.onMenuAction) {
			const offA = bridge.onMenuAction((action: string) => {
				const ps = usePlotStore.getState();
				switch (action) {
					case "view-sphere": ps.setPlotType("sphere"); ps.setUseOrtho(true); break;
					case "view-flat": ps.setPlotType("flat"); ps.setUseOrtho(true); break;
					case "view-volume": ps.setPlotType("volume"); ps.setUseOrtho(false); break;
					// Flat camera angles
					case "cam-flat-160e":
					case "cam-flat-160w":
					case "cam-flat-0":
					case "cam-flat-npole":
					case "cam-flat-spole": {
						ps.setPlotType("flat");
						ps.setUseOrtho(true);
						const crsMap: Record<string, { lon: number; proj: string }> = {
							"cam-flat-160e": { lon: 160, proj: "+proj=eqc +lon_0=160 +datum=WGS84 +units=m +no_defs" },
							"cam-flat-160w": { lon: -160, proj: "+proj=eqc +lon_0=-160 +datum=WGS84 +units=m +no_defs" },
							"cam-flat-0": { lon: 0, proj: "+proj=eqc +lon_0=0 +datum=WGS84 +units=m +no_defs" },
							"cam-flat-npole": { lon: 160, proj: "+proj=stere +lat_0=90 +lat_ts=70 +lon_0=160 +datum=WGS84 +units=m +no_defs" },
							"cam-flat-spole": { lon: 160, proj: "+proj=stere +lat_0=-90 +lat_ts=-70 +lon_0=160 +datum=WGS84 +units=m +no_defs" },
						};
						const cfg = crsMap[action];
						usePlotStore.setState({ nativeCRS: ps.nativeCRS || DEFAULT_NATIVE_CRS, destCRS: cfg.proj, centralLon: cfg.lon });
						requestAnimationFrame(() => reproject(540));
						break;
					}
					// Sphere camera angles
					case "cam-sphere-160e":
					case "cam-sphere-china":
					case "cam-sphere-pac":
					case "cam-sphere-atl":
					case "cam-sphere-ind":
					case "cam-sphere-north":
					case "cam-sphere-south": {
						ps.setPlotType("sphere");
						ps.setUseOrtho(true);
						const viewMap: Record<string, [number, number, [number, number, number]?]> = {
							"cam-sphere-160e": [160, 0],
							"cam-sphere-china": [110, 30],
							"cam-sphere-pac": [-160, 0],
							"cam-sphere-atl": [-30, 15],
							"cam-sphere-ind": [80, -15],
							"cam-sphere-north": [160, 88, [0, 0, -1]],
							"cam-sphere-south": [160, -88, [0, 0, 1]],
						};
						const [lon, lat, up] = viewMap[action];
						const [dx, dy, dz] = lonLatToSphereDir(lon, lat);
						ps.setCameraPreset([dx, dy, dz], up);
						break;
					}
					// Volume camera angles
					case "cam-vol-iso": ps.setPlotType("volume"); ps.setUseOrtho(false); ps.setCameraPreset([-1, 0.72, 1], [0, 1, 0]); break;
					case "cam-vol-top": ps.setPlotType("volume"); ps.setUseOrtho(false); ps.setCameraPreset([0, 1, 0.001], [0, 0, -1]); break;
					case "cam-vol-front": ps.setPlotType("volume"); ps.setUseOrtho(false); ps.setCameraPreset([0, 0, 1], [0, 1, 0]); break;
					case "cam-vol-side": ps.setPlotType("volume"); ps.setUseOrtho(false); ps.setCameraPreset([1, 0, 0], [0, 1, 0]); break;
					case "cam-vol-bottom": ps.setPlotType("volume"); ps.setUseOrtho(false); ps.setCameraPreset([0, -1, 0.001], [0, 0, 1]); break;
					case "cam-vol-back": ps.setPlotType("volume"); ps.setUseOrtho(false); ps.setCameraPreset([0, 0, -1], [0, 1, 0]); break;
					case "tool-stats": {
						if (!useGlobalStore.getState().plotOn) break;
						prepareCleanToolMode("modal");
						useAnalysisStore.getState().setShowAnalysisPanel(true);
						break;
					}
					case "tool-grid": prepareCleanToolMode("modal"); ps.setShowArrayGrid(true); break;
					case "tool-split": prepareCleanToolMode("modal"); ps.setShowSplitCompare(true); break;
					case "tool-diff": prepareCleanToolMode("modal"); ps.setShowDiffModal(true); break;
					case "tool-vector": { const next = !ps.showVectorOverlay; if (next) prepareCleanToolMode("vector"); ps.setShowVectorOverlay(next); break; }
					case "tool-python": prepareCleanToolMode("modal"); ps.setShowPythonExportModal(true); break;
					case "tool-meta": prepareCleanToolMode("modal"); ps.setShowMetaModal(true); break;
					case "tool-cmd": ps.setShowCommandPalette(true); break;
					case "tool-ts": prepareCleanToolMode("ocean"); ps.setShowOceanPanel(true); ps.setOceanPanelTab("ts"); break;
					case "tool-section": {
						const next = !ps.showCrossSection;
						if (next) {
							prepareCleanToolMode("section");
							if (!useGlobalStore.getState().isFlat && ps.plotType !== "volume") {
								ps.setPlotType("volume");
								ps.setUseOrtho(false);
							}
							ps.selectCrossSectionAxis(ps.crossSectionAxis === "transect" ? "y" : ps.crossSectionAxis);
							ps.setShowCrossSection(true);
						} else {
							ps.closeCrossSection();
						}
						break;
					}
				}
			});
			if (typeof offA === "function") cleanups.push(offA);
		}
		return () => { cleanups.forEach(fn => fn()); };
	}, []);

	useEffect(() => {
		// Restore user's saved visualization settings (colormap, NaN color/opacity,
		// borders, plot type, projection, masking, interpolation) BEFORE URL overrides.
		initPersistedPrefs();
		if (searchParams.size === 0) {initializeStore(); return;}
		
		const urlStates = Array.from(searchParams.keys());
		const [globalKeys, plotKeys, zarrKeys, colormapKeys, exportkeys, graphKeys] = // Get keys for each store
			[useGlobalStore, usePlotStore, useZarrStore, useColormapStore, useImageExportStore, useGraphStore].map(store => (
				urlStates.filter(val => Object.keys(store.getState()).includes(val))))
		const [globalStates, plotStates, zarrStates, colormapStates, exportStates, graphStates] = // Get states for each store
			[globalKeys, plotKeys, zarrKeys, colormapKeys, exportkeys, graphKeys].map(keys => (
				Object.fromEntries(keys.map(key => [key, safeJsonParse(searchParams.get(key))]))))		

		const setAllStates = () => {
			useZarrStore.setState(zarrStates);
			useGlobalStore.setState(globalStates);
			usePlotStore.setState(plotStates);
			useColormapStore.setState(colormapStates);
			useImageExportStore.setState(exportStates);
			useGraphStore.setState(graphStates);
		}
		const keyFramesPath = searchParams.get("keyFramesPath");
		const exportPlot = searchParams.get("export")
		const reproject = searchParams.get("reproject")
		// ---- Handle States ---- //
		setAllStates();
		// ---- Handle KeyFrames ---- //
		if (keyFramesPath){
			// Fetch JSON 
			const encodedPath = encodeURIComponent(keyFramesPath);
			const jsonPath = `file?path=${encodedPath}`;
			fetch(jsonPath)
			.then(response => {
				if (!response.ok) {
				throw new Error(`HTTP error! status: ${response.status}`);
				}
				return response.json();
			})
			.then(data => {
				const keyFrames = new Map<number, any>(
				Object.entries(data).map(([key, value]) => [Number(key), value])
				);
				useImageExportStore.setState({keyFrames});
			})
			.catch(error => {
				console.error('Error fetching keyFrames JSON:', error);
			});
		}
		// ---- Native Desktop NetCDF fast path ---- //
		const nativeFile = searchParams.get("nativeFile");
		if (nativeFile && isNativeBackendAvailable()) {
			useColormapStore.getState().initializeColormap();
			usePlotStore.setState({ overRideCamera: true });
			loadNativeNetCDF(nativeFile).then(ok => {
				if (ok) {
					useGlobalStore.setState({ openVariables: true });
					useZarrStore.getState().ReFetch();
				}
			});
			return;
		}
		// ---- Establish local marker ---- //
		const store = searchParams.get("initStore") || searchParams.get("dataset"); // dataset is julia convention. 
		if (store){
			const isRemoteZarr = isRemoteStore(store);
			setInitStore(isRemoteZarr ? toHttps(store) : "local:" + store)
		}
		// --- CONDITIONALS ---- //
		// ---- Handle Export ---- //
		if (exportPlot === 'true') useImageExportStore.setState({exportOnLoad:true})
		// ---- Reproject data ---- //
		if (reproject === 'true') usePlotStore.setState({preProject:true})
		// ---- Julia fallback ---- //
			/* Remove this if Julia package does not stay maintained */
			if (searchParams.get("format") === "nc") useZarrStore.setState({useNC:true});
		useColormapStore.getState().initializeColormap()
		usePlotStore.setState({overRideCamera:true})
		initializeStore();
	}, [searchParams]);

  	return null;
}

export function StoreInitializer() {
  return (
    <Suspense fallback={null}>
      <StoreInitializerInner />
    </Suspense>
  );
}

