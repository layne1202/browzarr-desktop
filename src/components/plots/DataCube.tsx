import { useGlobalStore } from '@/stores/GlobalStore';
import { usePlotStore } from '@/stores/PlotStore';
import { useColormapStore } from '@/stores/ColormapStore';
import { UVCube } from '@/components/plots';
import { uniformUpdater } from '@/gpu/tsl/utils/uniformUpdater';
import * as u from '@/gpu/tsl/utils/uniforms';
import { useEffect, useMemo, useRef } from 'react';
import * as THREE from 'three/webgpu';
import { useShallow } from 'zustand/shallow';
import { createVolumeMaterial, createOrthoSliceMaterial } from '@/gpu/tsl';
import { buildTransferLUT } from '@/gpu/tsl/utils/volumeHelpers';
import { sampleColormap } from '@/gpu/textures/colormap';
import { ColumnMeshes } from './TransectMeshes';
import { IsosurfaceMesh } from './IsosurfaceMesh';
import { invalidate } from '@react-three/fiber';
import { useAxisIndices, useDimAxis } from '@/hooks';
import { detectVolumeAxisLayout, shouldFlipDepthZ } from '@/lib/axisOrientation';

const SliceOutline = ({ width, height, color }: { width: number; height: number; color: string }) => {
	const geo = useMemo(() => {
		const pts = [
			new THREE.Vector3(-width / 2, -height / 2, 0),
			new THREE.Vector3(width / 2, -height / 2, 0),
			new THREE.Vector3(width / 2, height / 2, 0),
			new THREE.Vector3(-width / 2, height / 2, 0),
			new THREE.Vector3(-width / 2, -height / 2, 0),
		];
		return new THREE.BufferGeometry().setFromPoints(pts);
	}, [width, height]);
	const mat = useMemo(() => new THREE.LineBasicMaterial({ color, transparent: true, opacity: 0.9, depthWrite: false }), [color]);
	const lineObj = useMemo(() => {
		const line = new THREE.Line(geo, mat);
		line.renderOrder = 3;
		return line;
	}, [geo, mat]);
	useEffect(() => () => { geo.dispose(); mat.dispose(); }, [geo, mat]);
	return <primitive object={lineObj} />;
};

const OrthoSlicePlane = ({
	axis,
	pos,
	shape,
	flipDepthZ,
}: {
	axis: 'x' | 'y' | 'z';
	pos: number;
	shape: THREE.Vector3;
	flipDepthZ: boolean;
}) => {
	const { interpPixels, colorScale } = usePlotStore(useShallow(s => ({
		interpPixels: s.interpPixels, colorScale: s.colorScale
	})));
	const { material, sliceOffset } = useMemo(
		() => createOrthoSliceMaterial(axis),
		[axis, interpPixels, colorScale]
	);

	const [w, h, position, rotation, frameColor]: [number, number, [number, number, number], [number, number, number], string] = useMemo(() => {
		const clamped = Math.max(0, Math.min(1, pos));
		if (axis === 'x') {
			return [shape.z, shape.y, [(clamped - 0.5) * shape.x, 0, 0], [0, -Math.PI / 2, 0], '#f97316'];
		}
		if (axis === 'y') {
			return [shape.x, shape.z, [0, (clamped - 0.5) * shape.y, 0], [Math.PI / 2, 0, 0], '#22c55e'];
		}
		return [shape.x, shape.y, [0, 0, (flipDepthZ ? 0.5 - clamped : clamped - 0.5) * shape.z], [0, 0, 0], '#38bdf8'];
	}, [axis, pos, shape.x, shape.y, shape.z, flipDepthZ]);

	const geo = useMemo(() => new THREE.PlaneGeometry(w, h), [w, h]);
	useEffect(() => {
		sliceOffset.value = Math.max(0, Math.min(1, pos));
		invalidate();
	}, [pos, sliceOffset]);

	useEffect(() => () => { material.dispose(); }, [material]);
	useEffect(() => () => { geo.dispose(); }, [geo]);

	return (
		<group position={position} rotation={rotation}>
			<mesh geometry={geo} material={material} renderOrder={2} />
			<SliceOutline width={w} height={h} color={frameColor} />
		</group>
	);
};

export const DataCube = () => {
	const { shape, flipY, remapTexture, dimNames, dimUnits } = useGlobalStore(useShallow(s => ({
		shape: s.shape, flipY: s.flipY, remapTexture: s.remapTexture, dimNames: s.dimNames, dimUnits: s.dimUnits
	})));
	const { zIdx } = useAxisIndices();
	const { zArray } = useDimAxis();
	const volLayout = useMemo(() => detectVolumeAxisLayout(dimNames[zIdx], dimUnits[zIdx]), [dimNames, dimUnits, zIdx]);
	const isDepthLayout = volLayout === 'depth';
	const flipDepthZ = useMemo(() => shouldFlipDepthZ(volLayout, zArray), [volLayout, zArray]);
	const {
		useOrtho, valueRange, useRayMarch, volumeMode, transparency,
		vTransferScale, vTransferRange, vOpacityMode, vShowVolume,
		revTransparency, interpPixels, colorScale,
		showSliceX, showSliceY, showSliceZ, sliceXPos, sliceYPos, sliceZPos,
	} = usePlotStore(useShallow(s => ({
		useOrtho: s.useOrtho, valueRange: s.valueRange, useRayMarch: s.useRayMarch, volumeMode: s.volumeMode,
		transparency: s.transparency, vTransferScale: s.vTransferScale, vTransferRange: s.vTransferRange,
		vOpacityMode: s.vOpacityMode, vShowVolume: s.vShowVolume,
		revTransparency: s.revTransparency, interpPixels: s.interpPixels, colorScale: s.colorScale,
		showSliceX: s.showSliceX, showSliceY: s.showSliceY, showSliceZ: s.showSliceZ,
		sliceXPos: s.sliceXPos, sliceYPos: s.sliceYPos, sliceZPos: s.sliceZPos,
	})));
	// Subscribe directly to colormap store so switching/flipping colormaps always rebuilds tfLUT immediately
	const { colormap, colormapName, flipColormap } = useColormapStore(useShallow(s => ({
		colormap: s.colormap, colormapName: s.colormapName, flipColormap: s.flipColormap
	})));

	const shaderMaterial = useMemo(
		() => createVolumeMaterial(useRayMarch ? 'raymarch' : 'dda', volumeMode, useOrtho),
		[useRayMarch, volumeMode, remapTexture, useOrtho, interpPixels, colorScale]
	);
	const geometry = useMemo(() => new THREE.BoxGeometry(shape.x, shape.y, shape.z), [shape]);
	const prevLutRef = useRef<THREE.DataTexture | null>(null);

	// --- GENERATE TRANSFER LUT (with real useClipScale + diverging + live colormap sync + dispose) --- //
	useEffect(() => {
		const cmapFunc = (val: number) => sampleColormap(val, colormap as THREE.DataTexture);
		const newLUT = buildTransferLUT({
			cmap: cmapFunc,
			threshold: valueRange as [number, number],
			revTransparency,
			transparency,
			opacityMag: vTransferScale,
			useClipScale: vTransferRange,
			opacityMode: vOpacityMode,
		});
		u.tfLUT.value = newLUT;
		if (prevLutRef.current && prevLutRef.current !== newLUT) {
			prevLutRef.current.dispose();
		}
		prevLutRef.current = newLUT;
		invalidate();
	}, [valueRange, revTransparency, transparency, vTransferScale, vTransferRange, vOpacityMode, colormap, colormapName, flipColormap]);

	useEffect(() => () => {
		if (prevLutRef.current) {
			prevLutRef.current.dispose();
			prevLutRef.current = null;
		}
	}, []);

	uniformUpdater();
	// --- CLEANUP --- //
	useEffect(() => () => { shaderMaterial.dispose(); }, [shaderMaterial]);
	useEffect(() => () => { geometry.dispose(); }, [geometry]);

	return (
		// Depth cube (Rx(-90°)): X = lon (left→right), Y = lat (front→back), Z = depth (vertical, shallow top → deep bottom)
		// Time cube (unrotated): X = lon (left→right), Y = time (front→back), Z = lat (vertical, south bottom → north top)
		<group rotation={[isDepthLayout ? -Math.PI / 2 : 0, 0, 0]}>
			<ColumnMeshes />
			<UVCube />
			<group scale={[1, flipY ? -1 : 1, 1]}>
				{vShowVolume && <mesh geometry={geometry} material={shaderMaterial} />}
				{showSliceX && <OrthoSlicePlane axis="x" pos={sliceXPos} shape={shape} flipDepthZ={flipDepthZ} />}
				{showSliceY && <OrthoSlicePlane axis="y" pos={sliceYPos} shape={shape} flipDepthZ={flipDepthZ} />}
				{showSliceZ && <OrthoSlicePlane axis="z" pos={sliceZPos} shape={shape} flipDepthZ={flipDepthZ} />}
				<IsosurfaceMesh flipDepthZ={flipDepthZ} flipY={flipY} />
			</group>
		</group>
	);
};
