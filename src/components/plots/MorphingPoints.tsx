"use client";
import { useMemo, useRef, useState, useEffect } from 'react';
import { useGlobalStore } from '@/stores/GlobalStore';
import { usePlotStore } from '@/stores/PlotStore';
import { Canvas, useFrame } from '@react-three/fiber';
import * as THREE from 'three/webgpu';
import { useShallow } from 'zustand/shallow';
import { createMorphingMaterial } from '@/gpu/tsl/morphingPoints';
import './Plots.css';
import { uniformUpdater } from '@/gpu/tsl/utils/uniformUpdater';
import { pointerPos } from '@/gpu/tsl/morphingPoints';
import { WebGPUPlacard } from '@/components/elements/WebGPUPlacard';
import WelcomeSplash from '../layout/WelcomeSplash';

const MorphingPoints = ({ onReady }: { onReady: () => void }) => {
  const count = 15625; // Total number of points
  const material = useMemo(() => createMorphingMaterial(count), [count]);
  const firedRef = useRef(false);
  useFrame(() => {
    if (!firedRef.current) {
      firedRef.current = true;
      onReady();
    }
  });
  return (
	<sprite count={count} material={material}/>
  );
};



export const LandingShapes = () =>{
	const setIsWebGPU = useGlobalStore(s => s.setIsWebGPU)
	const { setMaxTextureSize, setMax3DTextureSize } = usePlotStore(useShallow(s => ({
		setMaxTextureSize: s.setMaxTextureSize, setMax3DTextureSize:s.setMax3DTextureSize
	})))
	const [sceneReady, setSceneReady] = useState(false);

	useEffect(()=>{
		// Safety fallback so UI never stays hidden if GPU initialization stalls
		const timer = setTimeout(() => setSceneReady(true), 2500);
		async function getLimits(){
			const adapter = await navigator.gpu.requestAdapter()
			if (adapter){
				const max2DSize = adapter.limits.maxTextureDimension2D;
				const max3DSize = adapter.limits.maxTextureDimension3D;
				setIsWebGPU(true)
				setMaxTextureSize(max2DSize); setMax3DTextureSize(max3DSize)
				return 
			} else{
				setIsWebGPU(false)
				const canvas = document.createElement('canvas')
				let gl: WebGL2RenderingContext | WebGLRenderingContext | null = canvas.getContext('webgl2')
				if (!gl) gl = canvas.getContext('webgl')
				const max2DSize = gl?.getParameter(gl.MAX_TEXTURE_SIZE)
				const max3DSize = gl instanceof WebGL2RenderingContext
					? gl.getParameter(gl.MAX_3D_TEXTURE_SIZE)
					: 0
				setMaxTextureSize(max2DSize); setMax3DTextureSize(max3DSize)
				return 
			}
		}
		getLimits()
		return () => clearTimeout(timer);
	}, [])
  	uniformUpdater();

	const revealStyle: React.CSSProperties = {
		opacity: sceneReady ? 1 : 0,
		transition: 'opacity 420ms cubic-bezier(0.22, 1, 0.36, 1)',
	};

	return(
		<div className='w-[100vw] h-[100vh] relative'>
		<WebGPUPlacard />
		<WelcomeSplash ready={sceneReady} />
		<div className='w-full h-full' style={revealStyle}>
			<Canvas
				camera={{position:[0, 0, 3]}}
				flat
				linear
				gl={async (props) => {
					const renderer = new THREE.WebGPURenderer(props as any)
					await renderer.init()
					return renderer
				}}
			>
				<MorphingPoints onReady={() => setSceneReady(true)} />
				<mesh scale={[10,5,5]}
					onPointerMove={e=>pointerPos.value.set(e.point.x, e.point.y)}
				>
					<planeGeometry />
					<meshBasicMaterial opacity={0} color={'red'} transparent depthWrite={false} />
				</mesh>
			</Canvas>
		</div>
		</div>
	)
}