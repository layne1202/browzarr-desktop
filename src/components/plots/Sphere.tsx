import { evaluateColorMap } from '@/gpu/textures';
import { uniformUpdater } from '@/gpu/tsl/utils/uniformUpdater';
import { useAnalysisStore } from '@/stores/AnalysisStore';
import { useGlobalStore } from '@/stores/GlobalStore';
import { usePlotStore } from '@/stores/PlotStore';
import { useGeoDimAxis, useAxisIndices } from '@/hooks';
import { useCoordBounds } from '@/hooks/useCoordBounds';
import { GetCurrentArray, GetTimeSeries, parseUVCoords } from '@/lib/helpers';
import { useMemo, useEffect } from 'react';
import * as THREE from 'three';
import { useShallow } from 'zustand/shallow';
import { createSphereMaterial } from '@/gpu/tsl/sphere';
import { SquareMeshes } from './TransectMeshes';
import { lookupBasinId } from '@/lib/oceanBasins';
import { decodeCFTime } from '@/lib/oceanAnalytics';

function XYZtoRemap(xyz : THREE.Vector3, latBounds: number[], lonBounds : number[]){
    const lon = -Math.atan2(xyz.z,xyz.x)
    const lat = Math.asin(xyz.y);
    const u = (lon - lonBounds[0])/(lonBounds[1]-lonBounds[0])
    const v = (lat - latBounds[0])/(latBounds[1]-latBounds[0])
    return new THREE.Vector2(u,v)
}

export const Sphere = () => {
    const { dimNames, dimUnits, dataShape, strides, flipY,
          setPlotDim,updateDimCoords, updateTimeSeries} = useGlobalStore(useShallow(s => ({
            dimNames: s.dimNames, dimUnits: s.dimUnits, 
            dataShape: s.dataShape, strides: s.strides, flipY: s.flipY, 
            setPlotDim: s.setPlotDim, updateDimCoords: s.updateDimCoords, updateTimeSeries: s.updateTimeSeries
          })))
    const { selectTS, transectMode, addTransectPoint, sphereResolution, interpPixels, colorScale,
      getColorIdx, incrementColorIdx, animProg, probePinned, setProbeInfo, setProbePinned, selectedBasinId} = usePlotStore(useShallow(s => ({
        selectTS: s.selectTS, transectMode: s.transectMode, addTransectPoint: s.addTransectPoint,
        sphereResolution: s.sphereResolution, interpPixels: s.interpPixels, colorScale: s.colorScale,
         getColorIdx: s.getColorIdx, incrementColorIdx: s.incrementColorIdx,
         animProg: s.animProg, probePinned: s.probePinned, setProbeInfo: s.setProbeInfo, setProbePinned: s.setProbePinned,
         selectedBasinId: s.selectedBasinId
      })))
    const {analysisMode, analysisArray} = useAnalysisStore(useShallow(s => s))   
    const {xArray, yArray, zArray} = useGeoDimAxis();
    const {xIdx, yIdx, zIdx} = useAxisIndices();
    const dimSlices = [zArray, yArray, xArray];
    const geometry = useMemo(() => new THREE.IcosahedronGeometry(1, sphereResolution), [sphereResolution]);
    const shaderMaterial = useMemo( () => createSphereMaterial() , [interpPixels, colorScale])
    // No reprojection on Sphere. Remains static and can't update
    uniformUpdater();
    const backMaterial = useMemo(()=>{
      const mat = shaderMaterial.clone()
      mat.side = THREE.BackSide;
      return mat;
    },[shaderMaterial])
    const {lonBounds, latBounds} = useCoordBounds()
    function HandleTimeSeries(event: THREE.Intersection){
        if (dataShape.length < 3 || dataShape[0] < 2) return;
        const point = event.point.normalize();
        //const uv = XYZtoUV(point, texture?.source.data.width, texture?.source.data.height);
        const uv = XYZtoRemap(point, latBounds, lonBounds);
        uv.y = flipY ? 1 - uv.y : uv.y;
        const normal = new THREE.Vector3(0,0,1)
        const tempTS = GetTimeSeries({data:analysisMode ? analysisArray : GetCurrentArray(), shape:dataShape, stride:strides},{uv,normal})
        setPlotDim(0) //I think this 2 is only if there are 3-dims. Need to rework the logic
        const coordUV = parseUVCoords({normal:normal,uv})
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
          uv,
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
	// --- CLEANUP --- //
	useEffect(()=>()=>{ shaderMaterial.dispose() },[shaderMaterial])
	useEffect(()=>()=>{ geometry.dispose() },[geometry])
	useEffect(()=>()=>{ backMaterial.dispose() },[backMaterial])
    const decodedDates = useMemo(() => {
      if (!zArray?.length) return null;
      return decodeCFTime(zArray, dimUnits[zIdx]);
    }, [zArray, dimUnits, zIdx]);

    const sampleSphereProbe = (e: THREE.Intersection, pinToggle = false) => {
    const p = e.point.clone().normalize();
    const lonDeg = (-Math.atan2(p.z, p.x) * 180) / Math.PI;
    const latDeg = (Math.asin(Math.max(-1, Math.min(1, p.y))) * 180) / Math.PI;
    if (!xArray?.length || !yArray?.length) return;
    let xi = 0, dxMin = Infinity;
    for (let i = 0; i < xArray.length; i++) {
      const d = Math.abs((((xArray[i] - lonDeg + 540) % 360) - 180));
      if (d < dxMin) { dxMin = d; xi = i; }
    }
    let yi = 0, dyMin = Infinity;
    for (let j = 0; j < yArray.length; j++) {
      const d = Math.abs(yArray[j] - latDeg);
      if (d < dyMin) { dyMin = d; yi = j; }
    }
    const {units, scalingFactors} = useGlobalStore.getState();
    const { temporalMode } = usePlotStore.getState();
    const sf = Math.pow(10, scalingFactors[0] ?? 0);
    const arr = analysisMode && analysisArray.length > 1 ? analysisArray : GetCurrentArray();
    const nx = xArray.length;
    const ny = yArray.length;
    const rawYi = flipY ? (ny - 1 - yi) : yi;
    const sliceStride = nx * ny;
    const effectiveNz = arr && sliceStride > 0 ? Math.max(1, Math.floor(arr.length / sliceStride)) : 1;
    const zi = effectiveNz > 1 ? Math.max(0, Math.min(effectiveNz - 1, Math.round(animProg * (effectiveNz - 1)))) : 0;
    const idx = zi * sliceStride + rawYi * nx + xi;
    const rawVal = arr?.[idx];
    const phys = Number.isFinite(rawVal) ? rawVal * sf : null;
    const monthNames = ['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'];
    let dimLabel: string | undefined;
    if (temporalMode === 'climatology') {
      dimLabel = monthNames[zi % 12];
    } else if (temporalMode !== 'raw' && effectiveNz === 1) {
      dimLabel = temporalMode === 'trend' ? '/10yr' : temporalMode.toUpperCase();
    } else if (effectiveNz > 1 && zArray?.length) {
      dimLabel = decodedDates?.[zi]?.label ?? `${dimNames[zIdx] ?? ''}=${zArray[Math.min(zArray.length - 1, zi)]}`;
    }
    setProbeInfo({
      lon: lonDeg,
      lat: latDeg,
      value: phys,
      unit: units?.[0],
      dimLabel,
      basinId: lookupBasinId(lonDeg, latDeg),
      x: 0,
      y: 0,
    });
    if (pinToggle) setProbePinned(!probePinned);
  };

  function handleSphereClick(e: THREE.Intersection) {
    if (transectMode) {
      const p = e.point.clone().normalize();
      const lonDeg = (-Math.atan2(p.z, p.x) * 180) / Math.PI;
      const latDeg = (Math.asin(Math.max(-1, Math.min(1, p.y))) * 180) / Math.PI;
      addTransectPoint({ lon: lonDeg, lat: latDeg });
      return;
    }
    if (selectTS) {
      HandleTimeSeries(e);
      return;
    }
    sampleSphereProbe(e, true);
  }
  return (
    <group scale={[1, 1, 1]}>
      <SquareMeshes />
      <mesh
        renderOrder={1}
        geometry={geometry}
        material={shaderMaterial}
        onClick={handleSphereClick}
        onPointerMove={(e) => { if (!probePinned) sampleSphereProbe(e); }}
        onPointerLeave={() => { if (!probePinned) setProbeInfo(null); }}
      />
      <mesh renderOrder={0} geometry={geometry} material={backMaterial} visible={selectedBasinId === 0} />
    </group>
  )
}
