import { useState, useEffect, useRef } from 'react';
import * as THREE from 'three';
import { useGlobalStore } from '@/stores/GlobalStore';
import { usePlotStore } from '@/stores/PlotStore';
import { useZarrStore } from '@/stores/ZarrStore';
import { useShallow } from 'zustand/shallow';
import { GetDimInfo, GetCurrentArray } from '@/lib/helpers';
import { GetAttributes } from '@/data/zarr/ZarrLoaderLRU';
import { GetArray } from '@/data/zarr/GetArray';
import { handleIrregularGrid, reproject } from '@/gpu/textures/ProjectionTexture';
import { parseExtent } from '@/data/geo/parseExtent';
import { createDataTexture } from '@/gpu/textures/TextureMakers';
import { useAnalysisStore } from '@/stores/AnalysisStore';
import { getRasterData } from '@/data/zarr/GTGetters';
import { detectGeographicAxisMapping } from '@/lib/axisOrientation';
import { analyzeSparseCoverage, consumeSavedSparseSlice } from '@/lib/sparseComposite';
import { IDENTITY_CONVERSION } from '@/lib/unitConversion';
import { isAbortError } from '@/lib/loadAbort';

export const useDataFetcher = () => {
    const { variable, bivariate, variable2, setUnits, setIsFlat, setUseF16Textures, setValueScales,
    setShape, setDataShape, setFlipY, setMainTextures, setMetadata, setPlotOn, setStatus, setScalingFactors} = useGlobalStore(
    useShallow(s => ({
        variable: s.variable, bivariate: s.bivariate, variable2: s.variable2,
        setUnits: s.setUnits, setIsFlat: s.setIsFlat, setUseF16Textures: s.setUseF16Textures, setValueScales: s.setValueScales,
        setShape: s.setShape, setDataShape: s.setDataShape, setFlipY: s.setFlipY, setMainTextures: s.setMainTextures,
        setMetadata: s.setMetadata, setPlotOn: s.setPlotOn, setStatus: s.setStatus, setScalingFactors: s.setScalingFactors
    })))
    const {preProject, setPlotType} = usePlotStore(useShallow(s => ({
        preProject: s.preProject, setPlotType: s.setPlotType
    })))
    const {reFetch, silentReFetchNonce, useGT} = useZarrStore(useShallow(s => ({
        reFetch: s.reFetch, silentReFetchNonce: s.silentReFetchNonce, useGT: s.useGT
    })))

    //---- Local State ----//
    const [show, setShow] = useState<boolean>(false);
    const [stableMetadata, setStableMetadata] = useState<Record<string, any>>({});
    const prevVarRef = useRef<string | undefined>(undefined);
    const silentReqIdRef = useRef(0);
    const arrayGetter = useGT ? getRasterData : GetArray
    useEffect(() => {
        if (variable) {
            // Could remove this. But I think it looks better to just wipe then have an empty texture.
            // ---- RESET STATES ---- //
            setShow(false);
            setUseF16Textures(false);
            // Keep URL-provided crs through the reset when preprojecting
            const {nativeCRS: urlNativeCRS, destCRS: urlDestCRS, sparseViewMode: prevSparseMode} = usePlotStore.getState();
            const isVarSwitch = prevVarRef.current !== undefined && prevVarRef.current !== variable;
            prevVarRef.current = variable;
            if (prevSparseMode === 'composite' || isVarSwitch) {
                if (prevSparseMode === 'composite') consumeSavedSparseSlice();
                useAnalysisStore.setState({ analysisMode: false, analysisArray: new Uint8Array(1), analysisDim: null, analysisInfo: undefined });
            }
            usePlotStore.setState({
                nativeCRS: undefined,
                destCRS: undefined,
                sparseViewMode: 'slice',
                ...(isVarSwitch ? {
                    temporalMode: 'raw' as const,
                    temporalSigMask: null,
                    origFieldMeta: null,
                    diffMeta: null,
                    selectedBasinId: 0,
                    unitConversion: IDENTITY_CONVERSION,
                } : {}),
            });
            useGlobalStore.setState({remapTexture: undefined, remapBorders:undefined, });
            // ---- FETCH DATA ---- //
            try {
                //---- Texture Cleanup (deferred safely inside GlobalStore.setMainTextures) ----//
                setMainTextures(undefined);
                //----- TimeSeries Cleanup ----//
                useGlobalStore.setState({timeSeries:{}, dimCoords:{}})
                //---- Fetch DimInfo FIRST so non-standard (lon, lat) ordering sets axisMapping before GetArray ----//
                let cancelled = false;
                (async () => {
                    try {
                        const arrays = await GetDimInfo(variable);
                        if (cancelled) return;
                        const { dimArrays, dimUnits, dimNames } = arrays;
                        const existingMapping = useZarrStore.getState().axisMapping;
                        const detectedMapping = detectGeographicAxisMapping(dimNames, dimUnits);
                        const hasDetectedOverride =
                            detectedMapping.x >= 0 || detectedMapping.y >= 0 || detectedMapping.z >= 0;
                        const hasValidExisting =
                            existingMapping &&
                            existingMapping.x >= 0 &&
                            existingMapping.y >= 0 &&
                            existingMapping.x < dimNames.length &&
                            existingMapping.y < dimNames.length &&
                            (existingMapping.z < 0 || existingMapping.z < dimNames.length);
                        const mapping = hasDetectedOverride
                            ? detectedMapping
                            : hasValidExisting
                                ? existingMapping
                                : detectedMapping;
                        useZarrStore.getState().setAxisMapping(mapping);
                        useGlobalStore.setState({
                            dimArrays, dimNames, dimUnits,
                            axisDimArrays: dimArrays, axisDimNames: dimNames, axisDimUnits: dimUnits
                        });
                        const yIdx = (mapping.y >= 0 && mapping.y < dimArrays.length)
                            ? mapping.y
                            : Math.max(0, dimArrays.length - 2);
                        const targetDim = dimArrays[yIdx] || dimArrays[0];
                        const shouldFlip = (targetDim && targetDim.length >= 2) ? targetDim[1] < targetDim[0] : false;
                        setFlipY(shouldFlip);

                        //---- Main Fetch & Metadata in parallel using resolved axisMapping ----//
                        const scalingFactors: number[] = [];
                        const promises: Promise<any>[] = [];
                        const valueScales: {minVal: number, maxVal:number}[] = [];
                        if (bivariate) promises.push(arrayGetter(variable2).then(
                            result => {
                                if (cancelled) return;
                                scalingFactors[1] = result.scalingFactor ?? 0;
                                valueScales[1] = result.valueScale;
                            }
                        ));
                        promises.push(arrayGetter().then((result) => {
                            if (cancelled) return;
                            setDataShape(result.shape);
                            const shape = result.shape.filter((val) => val != 1);
                            const activeIndices = result.indices.filter((_, idx) => result.shape[idx] != 1);
                            useGlobalStore.getState().setActiveIndices(activeIndices);
                            scalingFactors[0] = result.scalingFactor ?? 0;
                            valueScales[0] = result.valueScale;
                            useAnalysisStore.setState({originalScalingFactor: result.scalingFactor});
                            const shapeLength = shape.length;
                            const curPlotType = usePlotStore.getState().plotType;
                            if (shapeLength === 2) {
                                setIsFlat(true);
                                if (!["flat", "sphere"].includes(curPlotType)) {
                                    setPlotType("flat");
                                }
                            } else {
                                setIsFlat(false);
                            }
                            const aspectRatio = shape[shapeLength - 2] / Math.max(1, shape[shapeLength - 1]);
                            const timeRatio = shapeLength >= 3 ? shape[shapeLength - 3] / Math.max(1, shape[shapeLength - 1]) : 1;
                            setShape(new THREE.Vector3(2, (Number.isFinite(aspectRatio) ? aspectRatio : 1) * 2, Math.max(Number.isFinite(timeRatio) ? timeRatio : 1, 2)));
                        }));

                        const units: string[] = [];
                        promises.push(GetAttributes(variable).then((result) => {
                            if (cancelled) return;
                            setMetadata(result);
                            setStableMetadata(result);
                            units[0] = result.units;
                        }));
                        if (bivariate) promises.push(GetAttributes(variable2).then((result) => {
                            if (cancelled) return;
                            units[1] = result.units;
                        }));

                        await Promise.all(promises);
                        if (cancelled) return;
                        try {
                            await parseExtent();
                        } catch (extentErr) {
                            console.warn("parseExtent failed:", extentErr);
                        }
                        if (cancelled) return;
                        // Detect sparse gridded observations (e.g. SOCATv2025 ship tracks 0.4–3%, 95 empty months incl. t=0;
                        // daily ESA_CCI_SM swaths ~1–2%) and configure optimal Flat Map + auto-jump to peak coverage month
                        // + robust P2–P98 color scale when coastal outliers compress ocean gradients.
                        try {
                            const curArr = GetCurrentArray();
                            const curShape = useGlobalStore.getState().dataShape;
                            const isBC = useGlobalStore.getState().borderCompatible;
                            const isSOCATLike = /socat|tracks?_gridded/i.test(`${useGlobalStore.getState().initStore} ${variable}`);
                            const info = (curArr && curArr.length > 0 && isBC && curShape.length >= 2)
                                ? analyzeSparseCoverage(curArr, curShape, isSOCATLike)
                                : null;
                            if (info && info.isSparse) {
                                const shouldJump = info.nz > 1 && info.validCounts[0] === 0 && info.validCounts[info.peakIdx] > 0;
                                const nextAnimProg = shouldJump ? info.peakIdx / Math.max(1, info.nz - 1) : 0;
                                const curIdx = shouldJump ? info.peakIdx : 0;
                                const curValid = info.validCounts[curIdx] ?? 0;
                                usePlotStore.setState({
                                    plotType: 'flat',
                                    useOrtho: true,
                                    showCoastlines: true,
                                    sparseBoost: true,
                                    sparseViewMode: 'slice',
                                    ...(shouldJump ? { animProg: nextAnimProg } : {}),
                                    sparseInfo: {
                                        validPct: Math.round((curValid / info.sliceTotal) * 10000) / 100,
                                        medianValidPct: Math.round(info.medianValidPct * 100) / 100,
                                        totalCount: info.sliceTotal,
                                        validCount: curValid,
                                        validCounts: info.validCounts,
                                        peakIdx: info.peakIdx,
                                        firstValidIdx: info.firstValidIdx,
                                        emptyCount: info.emptyCount,
                                        everValidPct: Math.round(info.everValidPct * 100) / 100,
                                        everValidCount: info.everValidCount,
                                        autoSwitched: true,
                                        autoJumped: shouldJump,
                                    },
                                });
                                if (info.hasExtremeOutliers && valueScales[0]) {
                                    valueScales[0] = { minVal: info.p2, maxVal: info.p98 };
                                }
                            } else {
                                const curIsBC = useGlobalStore.getState().borderCompatible;
                                usePlotStore.setState({
                                    sparseInfo: null,
                                    sparseViewMode: 'slice',
                                    sparseBoost: false,
                                    // Always default each fresh load to orthographic Sphere when supported (not a persistent pref)
                                    ...(curIsBC
                                        ? { plotType: 'sphere' as const, useOrtho: true }
                                        : usePlotStore.getState().plotType === 'sphere'
                                            ? { plotType: 'flat' as const }
                                            : {}),
                                });
                            }
                        } catch (sparseErr) {
                            console.warn("Sparse coverage detection failed:", sparseErr);
                            usePlotStore.setState({ sparseInfo: null, sparseViewMode: 'slice', sparseBoost: false });
                        }
                        if (cancelled) return;
                        setValueScales(valueScales);
                        createDataTexture();
                        if (preProject) {
                            usePlotStore.setState({
                                nativeCRS: urlNativeCRS ?? usePlotStore.getState().nativeCRS,
                                destCRS: urlDestCRS,
                                preProject: false
                            });
                            reproject();
                        }
                        else handleIrregularGrid();
                        setShow(true);
                        setPlotOn(true);
                        setStatus(null);
                        setUnits(units);
                        setScalingFactors(scalingFactors);
                    } catch (error) {
                        if (cancelled || isAbortError(error)) {
                            setStatus(null);
                            useGlobalStore.getState().setProgress(0);
                            return;
                        }
                        console.error("Failed to fetch/render variable data:", error);
                        setStatus(`Error: ${error instanceof Error ? error.message : String(error)}`);
                        setTimeout(() => {
                            const cur = useGlobalStore.getState().status;
                            if (cur && cur.startsWith("Error:")) setStatus(null);
                        }, 5000);
                    }
                })();
                return () => { cancelled = true; };
            } catch (error) {
                console.warn("useDataFetcher reset error:", error);
                setStatus(null);
                return;
            }
        } else {
            prevVarRef.current = undefined;
            setMetadata(null);
        }
    }, [reFetch]);

    // Seamless in-place update for multi-file merged time stepping / playback:
    // Preserves camera, depth layer (animProg), valueRange (OMZ clipping!), x/y/z crop,
    // locked colorbar scale, projection, borders, and colormap with ZERO blank screen flash.
    useEffect(() => {
        if (silentReFetchNonce === 0 || !variable) return;
        let cancelled = false;
        const reqId = ++silentReqIdRef.current;
        useZarrStore.getState().setIsSilentFetching(true);
        (async () => {
            try {
                const res = await arrayGetter();
                if (cancelled || reqId !== silentReqIdRef.current) return;
                if (res.scalingFactor !== undefined) {
                    const prevSf = useGlobalStore.getState().scalingFactors;
                    const nextSf = [...prevSf];
                    nextSf[0] = res.scalingFactor;
                    setScalingFactors(nextSf);
                }
                // Keep existing valueScales locked across timesteps so colormap & OMZ threshold stay comparable!
                const curScales = useGlobalStore.getState().valueScales;
                if (!curScales?.length || !Number.isFinite(curScales[0]?.minVal)) {
                    setValueScales([res.valueScale]);
                }
                setDataShape(res.shape);
                createDataTexture();
            } catch (err) {
                if (!cancelled && reqId === silentReqIdRef.current) {
                    console.error("Silent multi-file step fetch failed:", err);
                }
            } finally {
                if (reqId === silentReqIdRef.current) {
                    useZarrStore.getState().setIsSilentFetching(false);
                }
            }
        })();
        return () => {
            cancelled = true;
        };
    }, [silentReFetchNonce]);

    return { show, stableMetadata };
};

