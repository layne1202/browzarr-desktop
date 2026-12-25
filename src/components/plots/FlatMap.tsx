"use client";

import { useAnalysisStore } from '@/stores/AnalysisStore';
import { useGlobalStore } from '@/stores/GlobalStore';
import { usePlotStore } from '@/stores/PlotStore';
import { evaluateColorMap } from '@/gpu/textures';
import { useAxisIndices, useGeoDimAxis } from '@/hooks';
import { uniformUpdater } from '@/gpu/tsl/utils/uniformUpdater';
import { GetCurrentArray, GetTimeSeries, parseUVCoords } from '@/lib/helpers';
import { ThreeEvent } from '@react-three/fiber';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import * as THREE from 'three/webgpu';
import { useShallow } from 'zustand/shallow';
import { sampleCRS } from '@/gpu/textures/ProjectionUtils';
import { createFlatMapMaterial } from '@/gpu/tsl/flatMap';
import { InfoViewer } from '@/components/elements/InfoViewer';
import { SquareMeshes } from './TransectMeshes';
import { lookupBasinId } from '@/lib/oceanBasins';
import { decodeCFTime } from '@/lib/oceanAnalytics';
const FlatMap = () => {
    // ---- Imports ---- //
    const {flipY, dimNames, dimUnits, isFlat, variable2,
      dataShape, strides, remapTexture, shape, 
      bivariate, setPlotDim,updateDimCoords, updateTimeSeries, transferFunc} = useGlobalStore(useShallow(s => ({
        flipY:s.flipY, dimNames:s.dimNames, dimUnits:s.dimUnits, 
        isFlat:s.isFlat, dataShape:s.dataShape, strides:s.strides, bivariate: s.bivariate,
        remapTexture:s.remapTexture, shape:s.shape, variable2: s.variable2,
        setPlotDim:s.setPlotDim, updateDimCoords:s.updateDimCoords, 
        updateTimeSeries:s.updateTimeSeries, transferFunc: s.transferFunc
      })))
    const {animProg, selectTS, transectMode, addTransectPoint, colorScale, interpPixels, getColorIdx, incrementColorIdx} = usePlotStore(useShallow(s => ({
        animProg:s.animProg, selectTS:s.selectTS, transectMode:s.transectMode, addTransectPoint:s.addTransectPoint,
        colorScale: s.colorScale, interpPixels: s.interpPixels,
        getColorIdx:s.getColorIdx, incrementColorIdx:s.incrementColorIdx
      })))
    const {analysisDim:axis, analysisMode, analysisArray} = useAnalysisStore(useShallow(s => s))
    // --- DIMENSIONS --- //
    const {xIdx, yIdx, zIdx} = useAxisIndices()
    const arrays = useGeoDimAxis();
    const {xArray, yArray, zArray} = useMemo(()=>{
      if (analysisMode && axis){
        return{
          xArray: axis == 1 ? arrays.xArray : arrays.yArray,
          yArray: arrays.zArray,
          zArray: arrays.zArray
        }
      }
      return arrays
    },[arrays, analysisMode, axis])
    const dimSlices = [zArray, yArray, xArray]
    const shapeRatio = useMemo(()=> {
      if (dataShape.length == 2){
        return shape.y/shape.x
      } else if (analysisMode && axis){
        const thisShape = dataShape.filter((_val, idx) => idx != axis)
        return thisShape[0]/thisShape[1]
      } else {
        return shape.y/shape.x
      }
    }, [axis, shape, dataShape, analysisMode] )
    // --- Geometry --- //
    const geometry = useMemo(()=>new THREE.PlaneGeometry(2,2*shapeRatio),[shapeRatio])
    const rotateMap = analysisMode && axis == 2;
    // ----- Info Viewer----- //
    const [loc, setLoc] = useState<[number, number]>([0,0]);
    const [showInfo, setShowInfo] = useState(false);
    const vals = useRef<number[]>([0]);
    const coords = useRef<number[]>([0,0]);
    const dimInfo = useMemo(()=>{
      if (analysisMode && axis){
        return{
          names: axis == 1 
            ? [dimNames[xIdx], dimNames[zIdx]]
            : [dimNames[zIdx] , dimNames[yIdx]],
          units: axis == 1 
            ? [dimUnits[xIdx], dimUnits[zIdx]]
            : [dimUnits[zIdx] , dimUnits[yIdx]],
        }
      }
      return {
        names: [dimNames[xIdx], dimNames[yIdx]],
        units: [dimUnits[xIdx], dimUnits[yIdx]]
      }
    },[analysisMode, axis, dimNames, dimUnits, xIdx, yIdx, zIdx])

    const sampleArrays = useMemo(()=> analysisMode 
        ? [analysisArray] 
        : 
        bivariate
            ? [GetCurrentArray(), GetCurrentArray(undefined, variable2)]
            : [GetCurrentArray()],
    [analysisMode, analysisArray, bivariate, variable2])
    const handleMove = useCallback((e: ThreeEvent<PointerEvent>) => {
      if (e.uv) {
        let {uv} = e;
        if (!uv) return;
        setLoc([e.clientX, e.clientY]);
        if (remapTexture){
          const [thisUV, isValid] = sampleCRS(remapTexture, uv.x, uv.y)
          uv = thisUV;
          if (!isValid){
            vals.current = [NaN];
            coords.current = [thisUV.y,thisUV.x]
            return;
          }
        }
        const { x, y } = uv;
        const xSize = xArray.length;
        const ySize = yArray.length;
        const xId = Math.max(0, Math.min(xSize - 1, Math.floor(x * xSize)));
        const yId = Math.max(0, Math.min(ySize - 1, Math.floor(y * ySize)));
        const sliceStride = xSize * ySize;
        const primaryArr = sampleArrays[0];
        const effectiveNz = primaryArr && sliceStride > 0 ? Math.max(1, Math.floor(primaryArr.length / sliceStride)) : 1;
        const zOffset = isFlat || effectiveNz <= 1 ? 0 : Math.min(effectiveNz - 1, Math.floor(effectiveNz * animProg));
        const dataIdx = zOffset * sliceStride + xSize * yId + xId;
        const dataVal = sampleArrays.map(val => val ? val[dataIdx] : 0);
        // When flipY is true on a geographic map, mesh scale.y=-1 means uv.y=0 hits raw row 0 (north),
        // while useDimAxis().yArray was reversed to south-up; index mirrored yArray for true lat.
        // Skip mirroring in analysisMode cross-sections (where yArray is depth/time).
        const latCoordIdx = (!analysisMode && flipY) ? (ySize - 1 - yId) : yId;
        vals.current = dataVal.map(num => transferFunc(num));
        coords.current = (analysisMode && axis == 2) ? [yArray[latCoordIdx], xArray[xId]] : [xArray[xId], yArray[latCoordIdx]]
        const pState = usePlotStore.getState();
        if (!pState.probePinned && xSize > 0 && ySize > 0) {
          const { units, scalingFactors } = useGlobalStore.getState();
          const sf = Math.pow(10, scalingFactors[0] ?? 0);
          const rawV = dataVal[0];
          const phys = Number.isFinite(rawV) ? rawV * sf : null;
          const monthNames = ['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'];
          let dimLabel: string | undefined;
          if (pState.temporalMode === 'climatology') {
            dimLabel = monthNames[zOffset % 12];
          } else if (pState.temporalMode !== 'raw' && effectiveNz === 1) {
            dimLabel = pState.temporalMode === 'trend' ? '/10yr' : pState.temporalMode.toUpperCase();
          } else if (!isFlat && zArray?.length) {
            const zIdxClamped = Math.min(Math.max(0, zArray.length - 1), zOffset);
            const cfLabel = decodeCFTime([zArray[zIdxClamped]], dimUnits[zIdx])?.[0]?.label;
            dimLabel = cfLabel ?? `${dimNames[zIdx] ?? ''}=${zArray[zIdxClamped]}`;
          }
          const trueLon = Number(xArray[xId]);
          const trueLat = Number(yArray[latCoordIdx]);
          pState.setProbeInfo({
            lon: trueLon,
            lat: trueLat,
            value: phys,
            unit: units?.[0],
            dimLabel,
            basinId: lookupBasinId(trueLon, trueLat),
            x: e.clientX,
            y: e.clientY,
          });
        }
      }
    }, [sampleArrays, remapTexture, xArray, yArray, zArray, flipY, analysisMode, setLoc, transferFunc, isFlat, animProg, axis, dimNames, dimUnits])
    // ----- TIMESERIES ----- //
    function HandleTimeSeries(event: THREE.Intersection){
      if (dataShape.length < 3 || dataShape[0] < 2) return;
      const uv = event.uv;
      if (!uv) return;
      const tsUV = flipY ? new THREE.Vector2(uv.x, 1-uv.y) : uv
      let newUV: THREE.Vector2 | undefined;
      const normal = new THREE.Vector3(0,0,1)
      if (remapTexture){
          const [thisUV, isValid] = sampleCRS(remapTexture, uv.x, flipY ? 1-uv.y: uv.y) // Weird double flippiing of UVs with flipY. Has something to do with how projected data is done. 
          if (flipY) thisUV.y = 1-thisUV.y
          if (isValid) newUV = thisUV;
          else{
            return;
          }
      }

      const tempTS = GetTimeSeries({data:analysisMode ? analysisArray : GetCurrentArray(), shape:dataShape, stride:strides},{uv:newUV ?? uv,normal})
      setPlotDim(0) //I think this 2 is only if there are 3-dims. Need to rework the logic
      
      const coordUV = parseUVCoords({normal:normal,uv:tsUV})
      const activeDimNames = [dimNames[zIdx], dimNames[yIdx], dimNames[xIdx]];
      const activeDimUnits = [dimUnits[zIdx], dimUnits[yIdx], dimUnits[xIdx]];
      const dimCoordsRaw = coordUV.map((val, idx) => {
        if (val === null || val === undefined || !dimSlices[idx]?.length) return null;
        const clamped = Math.max(0, Math.min(dimSlices[idx].length - 1, Math.round(val * (dimSlices[idx].length - 1))));
        return dimSlices[idx][clamped];
      });
      const thisDimNames = activeDimNames.filter((_, idx) => dimCoordsRaw[idx] !== null);
      const thisDimUnits = activeDimUnits.filter((_, idx) => dimCoordsRaw[idx] !== null);
      const dimCoords = dimCoordsRaw.filter((val): val is number => val !== null);
      const tsID = `${dimCoords[0]}_${dimCoords[1]}`
      const tsObj = {
        color: evaluateColorMap(getColorIdx() / 10, 'Paired'),
        data: tempTS,
        normal,
        uv: tsUV,
      }
      incrementColorIdx();
      updateTimeSeries({ [tsID] : tsObj})
      const dimObj = {
        first:{
          name:thisDimNames[0],
          loc:dimCoords[0] ?? 0,
          units:thisDimUnits[0]
        },
        second:{
          name:thisDimNames[1],
          loc:dimCoords[1] ?? 0,
          units:thisDimUnits[1]
        },
        plot:{
          units:dimUnits[zIdx] ?? ''
        }
      }
      updateDimCoords({[tsID] : dimObj})
    }
    // ----- SHADER MATERIAL ----- //
    uniformUpdater();
    const shaderMaterial = useMemo(() => createFlatMapMaterial(), [colorScale, interpPixels]) ;
    useEffect(()=>{
      // This is duplicated. Probably shoud just move it to Plot.tsx
      useGlobalStore.setState({timeSeries:{}, dimCoords:{}})
    },[remapTexture])
    // --- CLEANUP --- //
    useEffect(()=>()=>{ shaderMaterial.dispose() },[shaderMaterial])
    useEffect(()=>()=>{ geometry.dispose() },[geometry])
    function handleMapClick(e: ThreeEvent<MouseEvent>) {
      if (transectMode && e.uv) {
        let uv = e.uv;
        if (remapTexture) {
          const [thisUV, valid] = sampleCRS(remapTexture, uv.x, uv.y);
          if (!valid) return;
          uv = thisUV;
        }
        const xi = Math.max(0, Math.min(xArray.length - 1, Math.floor(uv.x * xArray.length)));
        const yi = Math.max(0, Math.min(yArray.length - 1, Math.floor(uv.y * yArray.length)));
        addTransectPoint({ lon: xArray[xi], lat: yArray[yi] });
        return;
      }
      if (selectTS) {
        HandleTimeSeries(e);
        return;
      }
      const pState = usePlotStore.getState();
      if (pState.probeInfo) pState.setProbePinned(!pState.probePinned);
    }
    return (
    <>
    <SquareMeshes />
    <InfoViewer loc={loc} vals={vals.current} show={showInfo} 
      dimfo={{
        locs:coords.current,
        ...dimInfo
      }}
    />
    <mesh 
      material={shaderMaterial} 
      geometry={geometry} 
      scale={[((analysisMode && axis == 2) && flipY) ? -1:  1, flipY ? -1 : ((analysisMode && axis == 2) ? -1 : 1) , 1]}
      rotation={[0,0,rotateMap ? Math.PI/2 : 0]}
      onPointerEnter={()=>{setShowInfo(true) }}
      onPointerLeave={()=>{setShowInfo(false); const ps = usePlotStore.getState(); if (!ps.probePinned) ps.setProbeInfo(null); }}
      onPointerMove={handleMove}
      onClick={handleMapClick}
    />
    </>
  )
}

export { FlatMap };

