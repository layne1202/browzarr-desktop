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
import { useThree } from '@react-three/fiber';
import { safeInvalidate as invalidate } from '@/lib/safeInvalidate';
import { useAxisIndices, useDimAxis } from '@/hooks';
import { detectVolumeAxisLayout, shouldFlipDepthZ } from '@/lib/axisOrientation';
import { formatLonLabel, screenFracToLon } from '@/data/geo/projectionPresets';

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

const HoverCrosshairDot = ({
	axis,
	width,
	height,
	flipDepthZ,
}: {
	axis: 'x' | 'y' | 'z';
	width: number;
	height: number;
	flipDepthZ: boolean;
}) => {
	const hoverCoord = usePlotStore(s => s.hoverCoord);
	const geo = useMemo(() => new THREE.SphereGeometry(Math.max(width, height) * 0.014, 14, 14), [width, height]);
	const mat = useMemo(() => new THREE.MeshBasicMaterial({ color: '#fef08a', depthTest: false, transparent: true, opacity: 0.95 }), []);
	useEffect(() => () => { geo.dispose(); mat.dispose(); }, [geo, mat]);
	if (!hoverCoord || hoverCoord.axis !== axis) return null;
	let lx = 0, ly = 0;
	if (axis === 'y') {
		lx = ((hoverCoord.fracX ?? 0.5) - 0.5) * width;
		const zf = hoverCoord.fracZ ?? 0.5;
		ly = ((flipDepthZ ? 1 - zf : zf) - 0.5) * height;
	} else if (axis === 'x') {
		const zf = hoverCoord.fracZ ?? 0.5;
		lx = ((flipDepthZ ? 1 - zf : zf) - 0.5) * width;
		ly = ((hoverCoord.fracY ?? 0.5) - 0.5) * height;
	} else {
		lx = ((hoverCoord.fracX ?? 0.5) - 0.5) * width;
		ly = ((hoverCoord.fracY ?? 0.5) - 0.5) * height;
	}
	return <mesh position={[lx, ly, 0]} geometry={geo} material={mat} renderOrder={10} />;
};

const OrthoSlicePlane = ({
	axis,
	pos,
	shape,
	flipDepthZ,
	isDepthLayout,
}: {
	axis: 'x' | 'y' | 'z';
	pos: number;
	shape: THREE.Vector3;
	flipDepthZ: boolean;
	isDepthLayout: boolean;
}) => {
	const { interpPixels, colorScale, centralLon, is360Deg, setSliceXPos, setSliceYPos, setSliceZPos, setSliceDragLabel } = usePlotStore(useShallow(s => ({
		interpPixels: s.interpPixels, colorScale: s.colorScale, centralLon: s.centralLon, is360Deg: s.is360Deg,
		setSliceXPos: s.setSliceXPos, setSliceYPos: s.setSliceYPos, setSliceZPos: s.setSliceZPos, setSliceDragLabel: s.setSliceDragLabel,
	})));
	const { xArray, yArray, zArray } = useDimAxis();
	const { dimNames } = useGlobalStore(useShallow(s => ({ dimNames: s.dimNames })));
	const { xIdx, yIdx, zIdx } = useAxisIndices();
	const { gl, camera } = useThree();
	const draggingRef = useRef<{ startScreen: number; startPos: number } | null>(null);
	const { material, sliceOffset } = useMemo(
		() => createOrthoSliceMaterial(axis),
		[axis, interpPixels, colorScale]
	);

	const [w, h, position, rotation, frameColor]: [number, number, [number, number, number], [number, number, number], string] = useMemo(() => {
		const clamped = Math.max(0, Math.min(1, pos));
		if (axis === 'x') {
			return [shape.z, shape.y, [(clamped - 0.5) * shape.x, 0, 0], [0, -Math.PI / 2, 0], '#fb923c'];
		}
		if (axis === 'y') {
			return [shape.x, shape.z, [0, (clamped - 0.5) * shape.y, 0], [Math.PI / 2, 0, 0], '#34d399'];
		}
		return [shape.x, shape.y, [0, 0, (flipDepthZ ? 0.5 - clamped : clamped - 0.5) * shape.z], [0, 0, 0], '#38bdf8'];
	}, [axis, pos, shape.x, shape.y, shape.z, flipDepthZ]);

	const geo = useMemo(() => new THREE.PlaneGeometry(w, h), [w, h]);
	const handleGeo = useMemo(() => new THREE.BoxGeometry(Math.max(w * 0.14, 0.14), Math.max(h * 0.018, 0.028), 0.024), [w, h]);
	const handleMat = useMemo(() => new THREE.MeshBasicMaterial({ color: frameColor, transparent: true, opacity: 0.72, depthWrite: false }), [frameColor]);

	useEffect(() => {
		sliceOffset.value = Math.max(0, Math.min(1, pos));
		invalidate();
	}, [pos, sliceOffset]);

	useEffect(() => () => { material.dispose(); }, [material]);
	useEffect(() => () => { geo.dispose(); }, [geo]);
	useEffect(() => () => { handleGeo.dispose(); handleMat.dispose(); }, [handleGeo, handleMat]);

	// Direct 3D Slice Gizmo drag handler (projects axis direction onto screen space)
	const startGizmoDrag = (e: any) => {
		e.stopPropagation();
		const ev = e.nativeEvent as PointerEvent;
		const dom = gl.domElement;
		const controls = (camera as any)?.userData?.controls;
		if (controls) controls.enabled = false;
		document.body.style.cursor = 'grabbing';
		const isZScreen = axis === 'z' && isDepthLayout;
		const startScreen = isZScreen ? ev.clientY : ev.clientX;
		const startPos = pos;
		draggingRef.current = { startScreen, startPos };

		const formatBadge = (p: number) => {
			const arr = axis === 'x' ? xArray : axis === 'y' ? yArray : zArray;
			const nm = axis === 'x' ? dimNames[xIdx] : axis === 'y' ? dimNames[yIdx] : dimNames[zIdx];
			if (axis === 'x' && arr && arr.length >= 2) {
				const span = Math.abs(Number(arr[arr.length - 1]) - Number(arr[0]));
				if (is360Deg || span >= 350) {
					return `${nm ?? 'lon'}: ${formatLonLabel(screenFracToLon(p, centralLon))}`;
				}
			}
			const idx = arr && arr.length > 0 ? Math.max(0, Math.min(arr.length - 1, Math.round(p * (arr.length - 1)))) : 0;
			const val = arr?.[idx];
			return `${nm ?? axis.toUpperCase()}: ${Number.isFinite(val) ? Number(val).toFixed(1) : idx}`;
		};
		setSliceDragLabel(formatBadge(startPos));

		const onMove = (me: PointerEvent) => {
			if (!draggingRef.current) return;
			const cur = isZScreen ? me.clientY : me.clientX;
			const deltaPx = cur - draggingRef.current.startScreen;
			const spanPx = Math.max(240, (isZScreen ? dom.clientHeight : dom.clientWidth) * 0.42);
			const dirSign = isZScreen ? (flipDepthZ ? 1 : -1) : 1;
			const next = Math.max(0, Math.min(1, draggingRef.current.startPos + (deltaPx * dirSign) / spanPx));
			if (axis === 'x') setSliceXPos(next);
			else if (axis === 'y') setSliceYPos(next);
			else setSliceZPos(next);
			setSliceDragLabel(formatBadge(next));
			invalidate();
		};
		const onUp = () => {
			draggingRef.current = null;
			if (controls) controls.enabled = true;
			document.body.style.cursor = '';
			setSliceDragLabel(null);
			window.removeEventListener('pointermove', onMove);
			window.removeEventListener('pointerup', onUp);
		};
		window.addEventListener('pointermove', onMove);
		window.addEventListener('pointerup', onUp);
	};

	return (
		<group position={position} rotation={rotation}>
			<mesh geometry={geo} material={material} renderOrder={2} />
			<SliceOutline width={w} height={h} color={frameColor} />
			<HoverCrosshairDot axis={axis} width={w} height={h} flipDepthZ={flipDepthZ} />
			{/* Interactive 3D slice drag handle on top edge */}
			<mesh
				position={[0, h / 2, 0]}
				geometry={handleGeo}
				material={handleMat}
				renderOrder={4}
				onPointerDown={startGizmoDrag}
				onPointerOver={() => { document.body.style.cursor = 'grab'; }}
				onPointerOut={() => { if (!draggingRef.current) document.body.style.cursor = ''; }}
			/>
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
				{showSliceX && <OrthoSlicePlane axis="x" pos={sliceXPos} shape={shape} flipDepthZ={flipDepthZ} isDepthLayout={isDepthLayout} />}
				{showSliceY && <OrthoSlicePlane axis="y" pos={sliceYPos} shape={shape} flipDepthZ={flipDepthZ} isDepthLayout={isDepthLayout} />}
				{showSliceZ && <OrthoSlicePlane axis="z" pos={sliceZPos} shape={shape} flipDepthZ={flipDepthZ} isDepthLayout={isDepthLayout} />}
				<IsosurfaceMesh flipDepthZ={flipDepthZ} flipY={flipY} />
			</group>
		</group>
	);
};
