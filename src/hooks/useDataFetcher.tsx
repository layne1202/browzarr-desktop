import { useState, useEffect } from 'react';
import * as THREE from 'three';
import { useGlobalStore } from '@/stores/GlobalStore';
import { usePlotStore } from '@/stores/PlotStore';
import { useZarrStore } from '@/stores/ZarrStore';
import { useShallow } from 'zustand/shallow';
import { GetDimInfo } from '@/lib/helpers';
import { GetAttributes } from '@/data/zarr/ZarrLoaderLRU';
import { GetArray } from '@/data/zarr/GetArray';
import { handleIrregularGrid, reproject } from '@/gpu/textures/ProjectionTexture';
import { parseExtent } from '@/data/geo/parseExtent';
import { createDataTexture } from '@/gpu/textures/TextureMakers';
import { useAnalysisStore } from '@/stores/AnalysisStore';
import { getRasterData } from '@/data/zarr/GTGetters';
import { detectGeographicAxisMapping } from '@/lib/axisOrientation';

export const useDataFetcher = () => {
    const { variable, bivariate, variable2, mainTextures, setUnits, setIsFlat, setUseF16Textures, setValueScales,
    setShape, setDataShape, setFlipY, setMainTextures, setMetadata, setPlotOn, setStatus, setScalingFactors} = useGlobalStore(
    useShallow(s => ({
        variable: s.variable, bivariate: s.bivariate, variable2: s.variable2, mainTextures: s.mainTextures,
        setUnits: s.setUnits, setIsFlat: s.setIsFlat, setUseF16Textures: s.setUseF16Textures, setValueScales: s.setValueScales,
        setShape: s.setShape, setDataShape: s.setDataShape, setFlipY: s.setFlipY, setMainTextures: s.setMainTextures,
        setMetadata: s.setMetadata, setPlotOn: s.setPlotOn, setStatus: s.setStatus, setScalingFactors: s.setScalingFactors
    })))
    const {plotType, preProject, setPlotType} = usePlotStore(useShallow(s => ({
        plotType: s.plotType, preProject: s.preProject, setPlotType: s.setPlotType
    })))
    const {reFetch, silentReFetchNonce, useGT} = useZarrStore(useShallow(s => ({
        reFetch: s.reFetch, silentReFetchNonce: s.silentReFetchNonce, useGT: s.useGT
    })))

    //---- Local State ----//
    const [show, setShow] = useState<boolean>(false);
    const [stableMetadata, setStableMetadata] = useState<Record<string, any>>({});
    const arrayGetter = useGT ? getRasterData : GetArray
    useEffect(() => {
        if (variable) {
            // Could remove this. But I think it looks better to just wipe then have an empty texture.
            // ---- RESET STATES ---- //
            setShow(false);
            setUseF16Textures(false);
            // Keep URL-provided crs through the reset when preprojecting
            const {nativeCRS: urlNativeCRS, destCRS: urlDestCRS} = usePlotStore.getState();
            usePlotStore.setState({nativeCRS:undefined, destCRS:undefined})
            useGlobalStore.setState({remapTexture: undefined, remapBorders:undefined, });
            // ---- FETCH DATA ---- //
            try {
                //---- Texture Cleanup ----//
                if (mainTextures) {
                    const oldTextures = mainTextures;
                    setTimeout(() => {
                        oldTextures.forEach((tex) => {
                            tex.dispose();
                            if (tex.source) (tex.source as any).data = null;
                        });
                    }, 0);
                    setMainTextures(undefined);
                }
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
                                scalingFactors[1] = result.scalingFactor ?? 0;
                                valueScales[1] = result.valueScale;
                            }
                        ));
                        promises.push(arrayGetter().then((result) => {
                            setDataShape(result.shape);
                            const shape = result.shape.filter((val) => val != 1);
                            const activeIndices = result.indices.filter((_, idx) => result.shape[idx] != 1);
                            useGlobalStore.getState().setActiveIndices(activeIndices);
                            scalingFactors[0] = result.scalingFactor ?? 0;
                            valueScales[0] = result.valueScale;
                            useAnalysisStore.setState({originalScalingFactor: result.scalingFactor});
                            const shapeLength = shape.length;
                            if (shapeLength === 2) {
                                setIsFlat(true);
                                if (!["flat", "sphere"].includes(plotType)) {
                                    setPlotType("flat");
                                }
                            } else {
                                setIsFlat(false);
                            }
                            const aspectRatio = shape[shapeLength - 2] / shape[shapeLength - 1];
                            const timeRatio = shape[shapeLength - 3] / shape[shapeLength - 1];
                            setShape(new THREE.Vector3(2, aspectRatio * 2, Math.max(timeRatio, 2)));
                        }));

                        const units: string[] = [];
                        promises.push(GetAttributes(variable).then((result) => {
                            setMetadata(result);
                            setStableMetadata(result);
                            units[0] = result.units;
                        }));
                        if (bivariate) promises.push(GetAttributes(variable2).then((result) => {
                            units[1] = result.units;
                        }));

                        await Promise.all(promises);
                        if (cancelled) return;
                        try {
                            await parseExtent();
                        } catch {}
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
                        if (cancelled) return;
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
                setStatus(null);
                return;
            }
        } else {
            setMetadata(null);
        }
    }, [reFetch]);

    // Seamless in-place update for multi-file merged time stepping / playback:
    // Preserves camera, depth layer (animProg), valueRange (OMZ clipping!), x/y/z crop,
    // locked colorbar scale, projection, borders, and colormap with ZERO blank screen flash.
    useEffect(() => {
        if (silentReFetchNonce === 0 || !variable) return;
        let cancelled = false;
        useZarrStore.getState().setIsSilentFetching(true);
        (async () => {
            try {
                const res = await arrayGetter();
                if (cancelled) return;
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
                if (!cancelled) console.error("Silent multi-file step fetch failed:", err);
            } finally {
                if (!cancelled) useZarrStore.getState().setIsSilentFetching(false);
            }
        })();
        return () => {
            cancelled = true;
            useZarrStore.getState().setIsSilentFetching(false);
        };
    }, [silentReFetchNonce]);

  useEffect(() => {
    // This cleanup function will run when the `textures` state is about to change,
    // or when the component unmounts.
    return () => {
      if (mainTextures) {
        mainTextures.forEach(tex => {
          tex.dispose();
        });
      }
    };
  }, [mainTextures]);

    return { show, stableMetadata };
};

