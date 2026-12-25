"use client";
import React, {useState, useEffect, useRef, useCallback, useMemo} from 'react'
import { useAnalysisStore } from '@/stores/AnalysisStore';
import { useGlobalStore } from '@/stores/GlobalStore';
import { usePlotStore } from '@/stores/PlotStore';
import '../css/MainPanel.css'
import { useShallow } from 'zustand/shallow';
import { SliderThumbs } from '@/components/widgets/SliderThumbs';
import { RxReset } from "react-icons/rx";
import { Popover, PopoverTrigger, PopoverContent } from "@/components/ui/popover"
import { Input, Hider, Button, Switcher, QuickTip, QuickSelect, SelectItem } from '@/components/ui';
import { parseLoc, normalize, denormalize } from '@/lib/helpers';
import { RiCloseLargeLine } from "react-icons/ri";
import { Reprojection } from '@/components/elements/Reprojection';
import { FaLongArrowAltUp } from "react-icons/fa";
import { HiAdjustmentsHorizontal } from "react-icons/hi2";
import { resetProjection } from '@/gpu/textures/ProjectionTexture';
import {AxisCropper} from '@/components/elements/AxisCropper';
import { Masker } from '@/components/elements/Masker';
import { useColormapStore } from '@/stores/ColormapStore';
import { useValueScales, useAxisIndices, useDimAxis } from '@/hooks';
import { PanelButton, usePanelSide } from './PanelButton';
import { useT } from '@/lib/i18n';
import { QUICK_CENTRAL_LONS, normalizeLon180 } from '@/data/geo/projectionPresets';
import { detectVolumeAxisLayout } from '@/lib/axisOrientation';
import { performFullReset } from '@/lib/resetState';
import { FieldLabel, Section, Group, Field, SliderField, SwitchField, ColorField } from '@/components/widgets/SettingFields';

export const MinMaxSlider = React.memo(function MinMaxSlider({range, setRange, valueScales, min=-1, array, units} :
    {
        range : number[],
        setRange : (value: number[]) => void,
        valueScales : {minVal : number, maxVal  : number},
        min?: number,
        array?: number[],
        units?: string
    }){
    let {minVal, maxVal} = valueScales;
    minVal = Number(minVal)
    maxVal = Number(maxVal)
    let [trueMin, trueMax] = [min, 1]
    if (array){
        const size = array.length
        const minIdx = Math.round(normalize(range[0], min, 1) as number * size)
        const maxIdx = Math.round(normalize(range[1], min, 1) as number * size)
        trueMin = array[minIdx]
        trueMax = array[maxIdx-1]
    }
    else {
        trueMin = Math.round(denormalize(range[0], minVal, maxVal) as number*100)/100
        trueMax = Math.round(denormalize(range[1], minVal, maxVal) as number*100)/100
    }
    const { t } = useT();

    return(
        <div className='w-full flex justify-between flex-col'>
            <SliderThumbs
                min={min}
                max={1}
                value={range}
                step={0.01}
                onValueChange={(values: number[]) => setRange(values)}
            />
            <div className="flex justify-between text-xs mt-2 mb-2">
                <span>{t.minLabel}{parseLoc(trueMin, units)}</span>
                <span>{t.maxLabel}{parseLoc(trueMax, units)}</span>
            </div>
        </div>
    )
})

const BivariateSelector = () => {
    const { t } = useT();
    const {bivariate, variable, variable2} = useGlobalStore(useShallow(s => ({
        bivariate: s.bivariate, variable: s.variable, variable2: s.variable2
    })))
    const {bivariateSelection, setBivariateSelection} = useColormapStore(useShallow(s => ({
        bivariateSelection: s.bivariateSelection, setBivariateSelection: s.setBivariateSelection
    })))
    const variables = [variable, variable2];
    if (!bivariate) return null
    return (
        <div className='grid grid-cols-[auto_1fr] items-center gap-2'>
            <FieldLabel help={t.mapToHelp}>{t.mapTo}</FieldLabel>
            <QuickSelect
                value={variables[bivariateSelection]}
                onValueChange={(val: string) => setBivariateSelection(variables.indexOf(val))}
                className='w-full min-w-0'
            >
                {variables.map((val, idx)=> (
                    <SelectItem key={idx} value={val as string}>
                        {val}
                    </SelectItem>
                ))}
            </QuickSelect>
        </div>
    )
}

const VolumeOptions = () => {
    const { t } = useT();
    const zh = t.plot === '绘图';
    const { useRayMarch, volumeMode, quality, transparency, vTransferRange, vTransferScale, vOpacityMode, vShowVolume, volumeNanVisible, depthInterpMode, interpPixels, revTransparency,
        showSliceX, showSliceY, showSliceZ, sliceXPos, sliceYPos, sliceZPos, showCrossSection,
        showIsoSurface, isoThreshold, isoOpacity, isoColor, isoUseColormap,
        setQuality, setUseRayMarch, setVolumeMode, setTransparency, setVTransferRange, setVTransferScale,
        setVOpacityMode, setVShowVolume, setVolumeNanVisible, setDepthInterpMode, setRevTransparency,
        setShowSliceX, setShowSliceY, setShowSliceZ, setSliceXPos, setSliceYPos, setSliceZPos, setShowCrossSection, setCrossSectionAxis, selectCrossSectionAxis, closeCrossSection,
        setShowIsoSurface, setIsoThreshold, setIsoOpacity, setIsoColor, setIsoUseColormap,
        setCameraPreset, setTransectMode, resetVolumeDefaults } = usePlotStore(useShallow(s => s))
    const { dimNames, dimUnits, scalingFactors, valueScales, variable } = useGlobalStore(useShallow(s => ({ dimNames: s.dimNames, dimUnits: s.dimUnits, scalingFactors: s.scalingFactors, valueScales: s.valueScales, variable: s.variable })))
    const sf = Math.pow(10, scalingFactors[0] ?? 0);
    const isoMin = (valueScales[0]?.minVal ?? 0) * sf;
    const isoMax = (valueScales[0]?.maxVal ?? 1) * sf;
    const isoSpan = Math.max(1e-6, isoMax - isoMin);
    const clampedIsoThreshold = Math.max(isoMin, Math.min(isoMax, Number.isFinite(isoThreshold) ? isoThreshold : isoMin + 0.5 * isoSpan));
    const handleToggleIsoSurface = (checked: boolean) => {
        if (checked && (!Number.isFinite(isoThreshold) || isoThreshold < isoMin || isoThreshold > isoMax)) {
            const isOxy = /oxy|^do\b|oxygen/i.test(variable ?? '');
            const defaultVal = isOxy && 60 >= isoMin && 60 <= isoMax ? 60 : isoMin + 0.5 * isoSpan;
            setIsoThreshold(defaultVal);
        }
        setShowIsoSurface(checked);
    };
    const { xIdx, yIdx, zIdx } = useAxisIndices()
    const { xArray, yArray, zArray } = useDimAxis()
    const isDepthVol = detectVolumeAxisLayout(dimNames[zIdx], dimUnits[zIdx]) === 'depth';
    const fmtSlice = (arr: ArrayLike<number> | undefined, pos: number, unit?: string) => {
        if (!arr || !arr.length) return `${Math.round(pos * 100)}%`;
        const idx = Math.max(0, Math.min(arr.length - 1, Math.round(pos * (arr.length - 1))));
        return parseLoc(arr[idx], unit);
    };
    useEffect(()=>{
        if (!useRayMarch && interpPixels) setUseRayMarch(true)
    }, [interpPixels, useRayMarch])
    return (
        <>
            <SwitchField
                id='show-volume-body'
                label={zh ? '显示体渲染' : 'Show volume'}
                checked={vShowVolume}
                onChange={setVShowVolume}
            />
            <SwitchField
                id='show-volume-nan'
                label={zh ? '显示体渲染 NaN' : 'Show volume NaN'}
                help={zh ? '关闭时陆地/缺测值保持透明，避免灰柱遮挡内部结构' : 'When off, NaN stays transparent inside the volume so it does not block interior structure'}
                checked={volumeNanVisible}
                onChange={setVolumeNanVisible}
            />
            {isDepthVol && (
                <div className='flex flex-col gap-1'>
                    <FieldLabel help={zh ? '仅对深度维进行 GPU 实时保形插值（零过冲、无假负值、不腐蚀海底/海岸 NaN 边界）。时间维保持原始层不插值。' : 'GPU NaN-safe vertical interpolation along depth only (zero overshoot). Time axis is never interpolated.'}>
                        {zh ? '深度维插值' : 'Depth Interpolation'}
                    </FieldLabel>
                    <div className='grid grid-cols-3 gap-1'>
                        {([
                            ['none', zh ? '原始' : 'Raw'],
                            ['linear', zh ? '线性' : 'Linear'],
                            ['pchip', 'PCHIP'],
                        ] as const).map(([m, label]) => (
                            <Button
                                key={m}
                                variant={depthInterpMode === m ? 'default' : 'outline'}
                                size='sm'
                                className='h-6 text-[11px] cursor-pointer px-1'
                                onClick={() => {
                                    setDepthInterpMode(m);
                                    if (m !== 'none' && !useRayMarch) setUseRayMarch(true);
                                }}
                            >
                                {label}
                            </Button>
                        ))}
                    </div>
                </div>
            )}
            <div className='flex flex-col gap-1'>
                <FieldLabel help={t.rendererHelp}>
                    {t.renderer}
                </FieldLabel>
                <Switcher
                    className={`!mb-0 ${interpPixels ? 'opacity-40 !cursor-default' : ''}`}
                    leftText={t.dda}
                    rightText={t.raymarch}
                    state={!useRayMarch}
                    onClick={()=> setUseRayMarch(!useRayMarch)}
                />
            </div>
            <Hider show={useRayMarch}>
                <SliderField
                    label={t.quality}
                    help={t.qualityHelp}
                    min={50} max={1000} step={50}
                    value={quality}
                    onChange={setQuality}
                    ends={[t.worse, t.better]}
                />
            </Hider>
            <div className='grid grid-cols-[auto_1fr] items-center gap-2'>
                <FieldLabel>{t.mode}</FieldLabel>
                <QuickSelect
                    value={volumeMode}
                    onValueChange={(val: string) => setVolumeMode(val as typeof volumeMode)}
                    className='w-full min-w-0'
                >
                    <SelectItem value='additive'>{t.modeAdditive}</SelectItem>
                    <SelectItem value='max'>{t.modeMax}</SelectItem>
                    <SelectItem value='min'>{t.modeMin}</SelectItem>
                </QuickSelect>
            </div>
            <div className='flex flex-col gap-1'>
                <FieldLabel help={zh ? '双峰模式让中间值透明、同时突出极端正负异常（适合残差/ENSO/异常场）' : 'Diverging mode makes the midpoint transparent while highlighting extreme positive & negative anomalies'}>
                    {zh ? '透明曲线' : 'Opacity curve'}
                </FieldLabel>
                <Switcher
                    className='!mb-0'
                    leftText={zh ? '单调' : 'Linear'}
                    rightText={zh ? '双峰' : 'Diverging'}
                    state={vOpacityMode === 'linear'}
                    onClick={() => setVOpacityMode(vOpacityMode === 'linear' ? 'diverging' : 'linear')}
                />
            </div>
            <BivariateSelector />
            <SliderField
                label={t.transparency}
                min={0} max={10} step={0.2}
                value={transparency}
                onChange={setTransparency}
                action={
                    <QuickTip message={t.transparencyClipHelp}>
                        <Button
                            variant='outline'
                            size='sm'
                            className='h-6 w-[50%] px-2 gap-1 text-xs cursor-pointer'
                            onClick={()=>setRevTransparency(!revTransparency)}
                        >
                            <FaLongArrowAltUp style={{ rotate: revTransparency ? '180deg' : '', transition: '0.2s' }} />
                            {revTransparency ? t.highClip : t.lowClip}
                        </Button>
                    </QuickTip>
                }
            />
            <Field
                label={t.transparencyScale}
                help={t.transparencyScaleHelp}
            >
                <Input className='h-7' type='number' value={vTransferScale} step={0.1} min={0} onChange={e => setVTransferScale(parseFloat(e.target.value))} />
            </Field>
            <SwitchField
                id='scale-by-clip'
                label={t.scaleByClip}
                help={t.scaleByClipHelp}
                checked={vTransferRange}
                onChange={setVTransferRange}
            />
            <Group>
                <FieldLabel>{zh ? '三维正交切面 / 深度剖面' : '3D Orthoslices / Sections'}</FieldLabel>
                <SwitchField id='slice-x' label={`${zh ? '经线切面' : 'Lon slice'} (${dimNames[xIdx] ?? 'X'})`} checked={showSliceX} onChange={setShowSliceX} />
                <Hider show={showSliceX}>
                    <SliderField label={fmtSlice(xArray, sliceXPos, dimUnits[xIdx])} min={0} max={1} step={0.005} value={sliceXPos} onChange={setSliceXPos} />
                </Hider>
                <SwitchField id='slice-y' label={`${zh ? '纬线切面' : 'Lat slice'} (${dimNames[yIdx] ?? 'Y'})`} checked={showSliceY} onChange={setShowSliceY} />
                <Hider show={showSliceY}>
                    <SliderField label={fmtSlice(yArray, sliceYPos, dimUnits[yIdx])} min={0} max={1} step={0.005} value={sliceYPos} onChange={setSliceYPos} />
                </Hider>
                <SwitchField id='slice-z' label={`${zh ? '水平层切面' : 'Z slice'} (${dimNames[zIdx] ?? 'Z'})`} checked={showSliceZ} onChange={setShowSliceZ} />
                <Hider show={showSliceZ}>
                    <SliderField label={fmtSlice(zArray, sliceZPos, dimUnits[zIdx])} min={0} max={1} step={0.005} value={sliceZPos} onChange={setSliceZPos} />
                </Hider>
                <div className='flex gap-1.5 mt-1'>
                    <Button
                        variant='pink'
                        size='sm'
                        className='flex-1 cursor-pointer text-xs'
                        onClick={() => {
                            if (!showCrossSection) {
                                selectCrossSectionAxis('y');
                                setShowCrossSection(true);
                            } else {
                                closeCrossSection();
                            }
                        }}
                    >
                        {zh ? (showCrossSection ? '隐藏截面图' : '二维深度截面') : (showCrossSection ? 'Hide 2D Section' : '2D Section')}
                    </Button>
                    <Button
                        variant='outline'
                        size='sm'
                        className='cursor-pointer text-xs px-2'
                        onClick={() => {
                            selectCrossSectionAxis('transect');
                            setShowCrossSection(true);
                            setTransectMode(true);
                        }}
                        title={zh ? '在地球或平面地图上点选 A、B 两点绘制任意大圆断面' : 'Pick A & B on map for arbitrary great-circle transect'}
                    >
                        {zh ? 'A→B' : 'A→B'}
                    </Button>
                </div>
            </Group>
            <Group>
                <SwitchField
                    id='iso-surface'
                    label={zh ? '3D 等值面壳层' : '3D Isosurface'}
                    checked={showIsoSurface}
                    onChange={handleToggleIsoSurface}
                />
                <Hider show={showIsoSurface}>
                    <div className='space-y-2 pt-1'>
                        <SliderField
                            label={zh ? `阈值 (${clampedIsoThreshold.toFixed(isoSpan >= 100 ? 1 : 2)})` : `Iso value (${clampedIsoThreshold.toFixed(isoSpan >= 100 ? 1 : 2)})`}
                            min={isoMin}
                            max={isoMax}
                            step={isoSpan / 200}
                            value={clampedIsoThreshold}
                            onChange={setIsoThreshold}
                        />
                        <div className='flex items-center gap-1'>
                            {[0.1, 0.25, 0.5, 0.75, 0.9].map((q) => (
                                <button
                                    key={q}
                                    type='button'
                                    onClick={() => setIsoThreshold(isoMin + q * isoSpan)}
                                    className='flex-1 h-5 rounded border border-border/70 bg-muted/40 hover:bg-muted text-[9.5px] font-mono cursor-pointer'
                                >
                                    P{Math.round(q * 100)}
                                </button>
                            ))}
                        </div>
                        <SliderField
                            label={zh ? '壳层不透明度' : 'Shell opacity'}
                            min={0.15}
                            max={1}
                            step={0.05}
                            value={isoOpacity}
                            onChange={setIsoOpacity}
                        />
                        <div className='flex items-center justify-between gap-2 text-[11px]'>
                            <SwitchField
                                id='iso-use-cmap'
                                label={zh ? '跟随色标色' : 'Use colormap'}
                                checked={isoUseColormap}
                                onChange={setIsoUseColormap}
                            />
                            {!isoUseColormap && (
                                <input
                                    type='color'
                                    value={isoColor}
                                    onChange={(e) => setIsoColor(e.target.value)}
                                    className='h-5 w-7 rounded border border-border cursor-pointer'
                                />
                            )}
                        </div>
                    </div>
                </Hider>
            </Group>
            <Group>
                <FieldLabel>{zh ? '快捷视角' : 'Quick Views'}</FieldLabel>
                <div className='grid grid-cols-3 gap-1'>
                    {([
                        [zh ? '等轴' : 'Iso', [-1, 0.72, 1], [0, 1, 0]],
                        [zh ? '顶视' : 'Top', [0, 1, 0.001], [0, 0, -1]],
                        [zh ? '正视' : 'Front', [0, 0, 1], [0, 1, 0]],
                        [zh ? '侧视' : 'Side', [1, 0, 0], [0, 1, 0]],
                        [zh ? '底视' : 'Bot', [0, -1, 0.001], [0, 0, 1]],
                        [zh ? '背视' : 'Back', [0, 0, -1], [0, 1, 0]],
                    ] as [string, [number, number, number], [number, number, number]][]).map(([label, dir, up]) => (
                        <Button
                            key={label}
                            variant='outline'
                            size='sm'
                            className='h-6 text-[11px] cursor-pointer px-1'
                            onClick={() => setCameraPreset(dir, up)}
                        >
                            {label}
                        </Button>
                    ))}
                </div>
                <Button
                    variant='ghost'
                    size='sm'
                    className='w-full h-7 text-xs cursor-pointer gap-1 mt-1 border border-white/10'
                    onClick={performFullReset}
                >
                    <RxReset className='size-3.5' />
                    {zh ? '一键恢复默认参数' : 'Reset All Defaults'}
                </Button>
            </Group>
        </>
    )
}

const PointOptions = () => {
    const { t } = useT();
    const {scalePoints, scaleIntensity, pointSize, timeScale,
        setPointSize, setScaleIntensity, setScalePoints, setTimeScale} = usePlotStore(useShallow(s => s))

    return (
        <>
            <SliderField
                label={t.pointSize}
                min={0.01} max={2} step={0.02}
                value={pointSize}
                onChange={setPointSize}
            />
            <BivariateSelector />
            <SwitchField
                id='scale-by-value'
                label={t.scaleByValue}
                checked={scalePoints}
                onChange={setScalePoints}
            />
            <Hider show={scalePoints}>
                <SliderField
                    label={t.scaleIntensity}
                    min={1} max={100} step={1}
                    value={scaleIntensity}
                    onChange={setScaleIntensity}
                />
            </Hider>
            <SliderField
                label={t.timeDimScale}
                min={0.05} max={5} step={0.05}
                value={timeScale}
                onChange={setTimeScale}
                action={timeScale != 1 &&
                    <QuickTip message={t.reset}>
                        <Button variant='ghost' size='icon-sm' className='size-6 cursor-pointer' onClick={() => setTimeScale(1)}>
                            <RxReset />
                        </Button>
                    </QuickTip>
                }
            />
        </>
    )
}

const FlatOptions = () => {
    const { t } = useT();
    const {displacement, displaceFaces, offsetNegatives, rotateFlat,
        setDisplacement, setDisplaceFaces, setOffsetNegatives, setResetCamera} = usePlotStore(useShallow(s => s))
    return (
        <>
            <Switcher
                className='!mb-0'
                leftText={t.flatMode}
                rightText={t.displaceMode}
                state={!displaceFaces}
                onClick={()=>{
                    if (displaceFaces) setResetCamera(!usePlotStore.getState().resetCamera)
                    setDisplaceFaces(!displaceFaces)
                    usePlotStore.setState({rotateFlat: false})
                }}
            />
            <Hider show={displaceFaces}>
                <Group>
                    <BivariateSelector />
                    <SliderField
                        label={t.displacement}
                        min={0} max={100} step={2}
                        value={displacement}
                        onChange={setDisplacement}
                    />
                    <SwitchField id='offset-switch' label={t.offsetNegatives} checked={offsetNegatives} onChange={setOffsetNegatives} />
                    <SwitchField id='rotate-switch' label={t.rotate} checked={rotateFlat} onChange={e => usePlotStore.setState({rotateFlat: e})} />
                </Group>
            </Hider>
        </>
    )
}

const SphereOptions = () => {
    const { t } = useT();
    const zh = t.plot === '绘图';
    const {sphereResolution, displacement, displaceFaces, offsetNegatives, centralLon,
        setSphereResolution, setDisplacement, setDisplaceFaces, setOffsetNegatives, setCentralLon} = usePlotStore(useShallow(s => s))
    const maxSurfaceDisp = 2;
    const maxFaceDisplacement = 15*maxSurfaceDisp;

    return (
        <>
            <div className='flex flex-col gap-1'>
                <FieldLabel>{zh ? '默认面向经线' : 'Default Facing Lon'}</FieldLabel>
                <div className='flex flex-wrap gap-1'>
                    {QUICK_CENTRAL_LONS.slice(0, 4).map((q) => {
                        const active = Math.abs(normalizeLon180(centralLon) - q.lon) < 0.01;
                        return (
                            <Button
                                key={q.lon}
                                variant={active ? 'default' : 'outline'}
                                size='sm'
                                className='h-6 px-2 text-[11px] cursor-pointer'
                                onClick={() => setCentralLon(q.lon)}
                            >
                                {zh ? q.labelZh : q.labelEn}
                            </Button>
                        );
                    })}
                </div>
            </div>
            <div className='flex flex-col gap-2'>
                <FieldLabel>{t.displacementMode}</FieldLabel>
                <Switcher
                    className='!mb-0'
                    leftText={t.surfaceMode}
                    rightText={t.facesMode}
                    state={!displaceFaces}
                    onClick={() => {
                        setDisplaceFaces(!displaceFaces);
                        setDisplacement(displacement * (!displaceFaces ? maxFaceDisplacement/maxSurfaceDisp : maxSurfaceDisp/maxFaceDisplacement))
                    }}
                />
            </div>
            <BivariateSelector />
            <SliderField
                label={t.displacement}
                min={0} max={!displaceFaces ? maxSurfaceDisp : maxFaceDisplacement} step={0.2}
                value={displacement}
                onChange={setDisplacement}
            />
            <Hider show={displaceFaces}>
                <SwitchField id='offset-switch' label={t.offsetNegatives} checked={offsetNegatives} onChange={setOffsetNegatives} />
            </Hider>
            <Hider show={!displaceFaces}>
                <SliderField
                    label={t.dispResolution}
                    min={4} max={100} step={4}
                    value={sphereResolution}
                    onChange={setSphereResolution}
                />
            </Hider>
        </>
    )
}

const NumberField = ({label, value, onChange} : {label: string, value: number, onChange: (val: number) => void}) => (
    <div className='flex flex-col gap-1'>
        <span className='text-xs text-muted-foreground'>{label}</span>
        <Input className='h-8' type='number' value={value} onChange={e => onChange(parseFloat(e.target.value))} />
    </div>
)

const SpatialExtent = () => {
    const { t } = useT();
    const {lonExtent, latExtent, lonResolution, latResolution, originalExtent,
        setLonExtent, setLatExtent, setLonResolution, setLatResolution} = usePlotStore(useShallow(s => s))
    const isOriginal = originalExtent.slice(0,2).every((val, idx) => val == lonExtent[idx]) &&
        originalExtent.slice(2).every((val, idx) => val == latExtent[idx])
    return (
        <Section title={t.spatialExtent} className='p-1'>
            <div className='grid grid-cols-2 gap-2'>
                <NumberField label={t.minLon} value={lonExtent[0]} onChange={v => setLonExtent([v, lonExtent[1]])} />
                <NumberField label={t.maxLon} value={lonExtent[1]} onChange={v => setLonExtent([lonExtent[0], v])} />
                <NumberField label={t.minLat} value={latExtent[0]} onChange={v => setLatExtent([v, latExtent[1]])} />
                <NumberField label={t.maxLat} value={latExtent[1]} onChange={v => setLatExtent([latExtent[0], v])} />
                <NumberField label={t.lonRes} value={lonResolution} onChange={setLonResolution} />
                <NumberField label={t.latRes} value={latResolution} onChange={setLatResolution} />
            </div>
            <Button
                variant='pink'
                size='sm'
                className='cursor-pointer'
                disabled={isOriginal}
                onClick={()=>{
                    setLonExtent([originalExtent[0], originalExtent[1]])
                    setLatExtent([originalExtent[2], originalExtent[3]])
                }}
            >
                {t.resetExtent}
            </Button>
        </Section>
    )
}

const GlobalOptions = () => {
    const { t } = useT();
    const zh = t.plot === '绘图';
    const {valueRange, showBorders, borderWidth, borderColor, nanColor, nanTransparency, plotType, interpPixels, smoothSeam180, smoothSeamWidthDeg, useBorderTexture, cScale, cOffset,
        setValueRange, setShowBorders, setBorderColor, setNanColor, setNanTransparency, setInterpPixels, setSmoothSeam180, setSmoothSeamWidthDeg} = usePlotStore(useShallow(s => s))
    const { dimNames, dimUnits } = useGlobalStore(useShallow(s => ({ dimNames: s.dimNames, dimUnits: s.dimUnits })))
    const { zIdx } = useAxisIndices()
    const isTimeVolume = plotType === 'volume' && detectVolumeAxisLayout(dimNames[zIdx], dimUnits[zIdx]) === 'time'
    const {analysisMode, analysisDim:axis} = useAnalysisStore(useShallow(s => s))
    const borderCompatible = useGlobalStore(s => s.borderCompatible)
    const isPC = plotType == 'point-cloud'
    const valueScales = useValueScales()
    // Slider labels match the colorbar's newMin/newMax, recovered from cScale/cOffset
    const theseScales = useMemo(() => {
        const {minVal: origMin, maxVal: origMax} = valueScales
        const newRange = (origMax - origMin) / cScale
        const minVal = origMin - cOffset * newRange
        return {minVal, maxVal: minVal + newRange}
    }, [cScale, cOffset, valueScales])
    const throttleTimeout = useRef<ReturnType<typeof setTimeout> | null>(null);
    const latestValue = useRef(borderColor);
    const handleColorChange = useCallback((setter: (color:string) => void)=>(e: React.ChangeEvent<HTMLInputElement>) => {
        latestValue.current = e.target.value;
        if (throttleTimeout.current) return; // already scheduled
        throttleTimeout.current = setTimeout(() => {
            setter(latestValue.current);
            throttleTimeout.current = null;
        }, 100);
    }, []);
    return (
        <Section title={t.globalSettings} className='mt-2 bg-[var(--global-settings)]'>
            <div className='flex flex-col gap-2'>
                <FieldLabel>{t.valueCropping}</FieldLabel>
                <BivariateSelector />
                <MinMaxSlider
                    range={valueRange}
                    setRange={setValueRange}
                    valueScales={theseScales}
                    min={0}
                />
            </div>
            {!isPC &&
                <>
                    <SliderField
                        label={t.nanTransparency}
                        min={0} max={1} step={0.05}
                        value={nanTransparency}
                        onChange={setNanTransparency}
                    />
                    <ColorField label={t.nanColor} defaultValue={nanColor} onChange={handleColorChange(setNanColor)} />
                    {!isTimeVolume && (
                        <SwitchField id='interpolate-pixels' label={t.interpolatePixels} checked={interpPixels} onChange={setInterpPixels} />
                    )}
                    {borderCompatible && (plotType === 'sphere' || plotType === 'flat') && (
                        <>
                            <SwitchField
                                id='smooth-seam-180'
                                label={zh ? '180° 接缝平滑' : '180° Seam Smooth'}
                                help={zh
                                    ? '仅做 GPU 实时视觉平滑，不修改原始文件，不影响点探针/剖面/统计数值；陆地与岛屿 NaN 保持原样。'
                                    : 'GPU-only temporary visual smoothing. Raw file & probe/section/analytics values remain untouched; land NaNs stay intact.'}
                                checked={smoothSeam180}
                                onChange={setSmoothSeam180}
                            />
                            <Hider show={smoothSeam180}>
                                <SliderField
                                    label={zh ? `平滑半宽 (±${smoothSeamWidthDeg.toFixed(1)}°)` : `Half-width (±${smoothSeamWidthDeg.toFixed(1)}°)`}
                                    min={0.5} max={5.0} step={0.5}
                                    value={smoothSeamWidthDeg}
                                    onChange={setSmoothSeamWidthDeg}
                                />
                            </Hider>
                        </>
                    )}
                </>
            }
            <Masker/>
            <Reprojection />
            <SwitchField
                id='show-borders'
                label={t.showBorders}
                help={borderCompatible ? undefined : t.bordersDisabledHelp}
                checked={showBorders}
                onChange={setShowBorders}
                disabled={!borderCompatible || (analysisMode && Boolean(axis))}
            />
            <Hider show={showBorders && !(analysisMode && !axis)}>
                <Group>
                    <Switcher
                        className='!mb-0'
                        leftText={t.texture}
                        rightText={t.lines}
                        state={useBorderTexture}
                        onClick={()=>usePlotStore.setState({useBorderTexture:!useBorderTexture})}
                    />
                    <Hider show={useBorderTexture}>
                        <SliderField
                            label={t.borderWidth}
                            min={0.01} max={0.4} step={0.01}
                            value={borderWidth}
                            onChange={v => usePlotStore.setState({borderWidth: v})}
                        />
                    </Hider>
                    <ColorField label={t.borderColor} defaultValue={borderColor} onChange={handleColorChange(setBorderColor)} />
                </Group>
            </Hider>
            <Popover>
                <PopoverTrigger asChild>
                    <Button variant="secondary" size="sm" className='w-full cursor-pointer'>
                        {t.adjustExtent}
                    </Button>
                </PopoverTrigger>
                <PopoverContent className="overflow-y-auto p-2 w-[280px] max-h-[70vh]">
                    <SpatialExtent/>
                </PopoverContent>
            </Popover>
        </Section>
    )
}

function resetViz(){
    usePlotStore.setState({
        timeScale: 1,
        valueRange: [0, 1],
        xRange: [-1, 1],
        yRange: [-1, 1],
        zRange: [-1, 1],
        transparency: 0,
        vTransferRange: false,
        vTransferScale: 1,
        sphereResolution: 10,
        displacement: 0,
        displaceFaces: true,
        fillValue: undefined,
        maskValue: 0,
    })
    resetProjection();
}

const AdjustPlot = () => {
    const { t } = useT();
    const popoverSide = usePanelSide();
    const [open, setOpen] = useState(false);
    const plotOn = useGlobalStore(s => s.plotOn)
    const plotType = usePlotStore(s => s.plotType)

    return (
        <Popover open={open} onOpenChange={setOpen}>
            <PopoverTrigger asChild>
                <PanelButton
                    icon={<HiAdjustmentsHorizontal className="size-8" />}
                    tooltip={t.plotSettings}
                    disabled={!plotOn}
                />
            </PopoverTrigger>
            <PopoverContent
                side={popoverSide}
                onInteractOutside={(e) => e.preventDefault()}
                onOpenAutoFocus={(e) => e.preventDefault()} // Prevents tooltip from opening automatically
                className={`relative grid w-[260px] mt-2 mr-1 ${popoverSide === 'top' ? 'mb-1' : ''}`}
            >
                <div className='flex justify-between w-full items-center h-6'>
                    <QuickTip message={t.resetViz}>
                        <Button variant='ghost' size='icon' className='cursor-pointer' onClick={resetViz} aria-label={t.resetViz}>
                            <RxReset className='size-5'/>
                        </Button>
                    </QuickTip>
                    <QuickTip message={t.closeSettings}>
                        <Button variant="ghost" size="icon" className='cursor-pointer' onClick={() => setOpen(false)} aria-label={t.closeSettings}>
                            <RiCloseLargeLine className="size-5" />
                        </Button>
                    </QuickTip>
                </div>

                <div className={`overflow-y-auto no-scrollbar -mx-4 px-1 pt-2 ${popoverSide === 'top' ? 'max-h-[80vh]' : 'max-h-[70vh]'}`}>
                    <Section title={t.plotSettings} className='bg-[var(--plot-settings)]'>
                        {plotType === 'volume' && <VolumeOptions />}
                        {plotType === 'point-cloud' && <PointOptions />}
                        {plotType === 'sphere' && <SphereOptions/>}
                        {(plotType === 'volume' || plotType === 'point-cloud') && <AxisCropper/>}
                        {plotType === 'flat' && <FlatOptions />}
                    </Section>
                    <GlobalOptions />
                </div>
            </PopoverContent>
        </Popover>
    )
}

export default AdjustPlot
