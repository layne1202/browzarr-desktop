import { usePlotStore } from '@/stores/PlotStore'
import React, { useEffect, useMemo, useRef, useState } from 'react'
import { useShallow } from 'zustand/shallow'
import { Hider } from '@/components/ui'
import { ChevronLeft, ChevronDown, Loader2 } from 'lucide-react'
import { Input } from '@/components/ui/input'
import { Button, QuickTip } from '@/components/ui'
import { checkProjString, reproject, resetProjection } from '@/gpu/textures/ProjectionTexture'
import { TbReplace } from "react-icons/tb";
import { RxReset } from "react-icons/rx";
import { Robinson } from '../widgets/Icons'
import { Popover, PopoverTrigger, PopoverContent } from "@/components/ui/popover"
import { useIsMobile } from '@/hooks'
import { epsgToProj } from '@/data/geo/epsgToProj'
import { useT, useLanguageStore } from '@/lib/i18n'
import {
    DEFAULT_CENTRAL_LON,
    DEFAULT_NATIVE_CRS,
    PROJECTION_PRESETS,
    QUICK_CENTRAL_LONS,
    detectPresetId,
    formatLonLabel,
    normalizeLon180,
} from '@/data/geo/projectionPresets'

const crsClass = 'text-[var(--chart-2)]'

export const Reprojection = () => {
    const { t } = useT();
    const zh = useLanguageStore((s) => s.language === 'zh');
    const { destCRS, nativeCRS, centralLon, setCentralLon } = usePlotStore(useShallow(s => ({
        destCRS: s.destCRS,
        nativeCRS: s.nativeCRS,
        centralLon: s.centralLon,
        setCentralLon: s.setCentralLon,
    })))
    const [showRepro, setShowRepro] = useState(false)
    const [showAdvanced, setShowAdvanced] = useState(false)
    const [changeNativeCRS, setChangeNativeCRS] = useState(false)
    const [lonInput, setLonInput] = useState(String(centralLon ?? DEFAULT_CENTRAL_LON))
    const [isReprojecting, setIsReprojecting] = useState(false)

    useEffect(() => {
        setLonInput(String(centralLon ?? DEFAULT_CENTRAL_LON))
    }, [centralLon])

    const tempCRS = useRef('')
    const [repRes, setRepRes] = useState(360)
    const [epsg, setEPSG] = useState<number>()
    const [showFetchError, setShowFetchError] = useState(false)
    const fadeTimeout = useRef<ReturnType<typeof setTimeout>>(undefined)

    const activePresetId = useMemo(() => detectPresetId(destCRS), [destCRS])
    const globalPresets = useMemo(() => PROJECTION_PRESETS.filter((p) => p.category === 'global'), [])
    const polarPresets = useMemo(() => PROJECTION_PRESETS.filter((p) => p.category === 'polar'), [])

    function ensureNativeCRS() {
        if (!usePlotStore.getState().nativeCRS) {
            usePlotStore.setState({ nativeCRS: DEFAULT_NATIVE_CRS })
        }
    }

    function runReprojectWithFeedback(res: number) {
        setIsReprojecting(true)
        requestAnimationFrame(() => {
            try {
                reproject(res)
            } finally {
                setIsReprojecting(false)
            }
        })
    }

    function applyPreset(presetId: string, overrideLon?: number) {
        const preset = PROJECTION_PRESETS.find((p) => p.id === presetId)
        if (!preset) return
        ensureNativeCRS()
        const lon0 = normalizeLon180(overrideLon ?? centralLon ?? DEFAULT_CENTRAL_LON)
        const projStr = preset.buildProj(lon0)
        setCentralLon(lon0)
        setLonInput(String(lon0))
        usePlotStore.setState({ destCRS: projStr })
        runReprojectWithFeedback(repRes)
    }

    function applyCentralLon(lon: number) {
        const lon0 = normalizeLon180(lon)
        setCentralLon(lon0)
        setLonInput(String(lon0))
        const curDest = usePlotStore.getState().destCRS
        if (curDest) {
            const presetId = detectPresetId(curDest)
            if (presetId) {
                applyPreset(presetId, lon0)
                return
            }
            if (/\+lon_0=[+-]?\d+(?:\.\d+)?/.test(curDest)) {
                ensureNativeCRS()
                const updated = curDest.replace(/\+lon_0=[+-]?\d+(?:\.\d+)?/, `+lon_0=${lon0}`)
                usePlotStore.setState({ destCRS: updated })
                runReprojectWithFeedback(repRes)
            }
        }
    }

    function handleNativeCRS() {
        const valid = checkProjString(tempCRS.current)
        if (valid) {
            usePlotStore.setState({ nativeCRS: tempCRS.current })
            setChangeNativeCRS(false)
        }
    }

    function showFetchErrorPopup() {
        clearTimeout(fadeTimeout.current)
        setShowFetchError(true)
        fadeTimeout.current = setTimeout(() => setShowFetchError(false), 1000)
    }

    function getEPSG() {
        try {
            epsg && epsgToProj(epsg)
                .then(pString => usePlotStore.setState({ destCRS: pString }))
                .catch(showFetchErrorPopup)
        } catch {
            showFetchErrorPopup()
        }
    }

    const isMobile = useIsMobile();
    const popoverSide = isMobile ? "top" : "left";

    return (
        <div className="space-y-2">
            <Popover open={showRepro} onOpenChange={setShowRepro}>
                <PopoverTrigger asChild>
                    <div className='flex items-center justify-between mb-2'>
                        <ChevronLeft className={`h-4 w-4 transition-transform duration-200 ${showRepro ? '' : 'rotate-180'} z-5`} />
                        <Button
                            variant='secondary'
                            className="flex items-center flex-grow justify-center gap-2 p-1 h-auto border-solid border-gray border-[1px]"
                        >
                            {t.reprojection}
                            <Robinson strokeWidth={2} className="size-8" />
                        </Button>
                    </div>
                </PopoverTrigger>
                <PopoverContent side={popoverSide} className="w-[330px] max-w-[92vw] max-h-[82vh] overflow-y-auto p-3">
                    <div className="space-y-2.5 text-xs">
                        {/* Header & Reset */}
                        <div className="flex items-center justify-between gap-2">
                            <span className="font-semibold text-sm flex items-center gap-1.5">
                                {zh ? '常用投影坐标系' : 'Map Projections'}
                                {isReprojecting && (
                                    <span className="inline-flex items-center gap-1 text-[10px] font-normal text-primary">
                                        <Loader2 className="size-3 animate-spin" />
                                        {zh ? '重投影中…' : 'Updating…'}
                                    </span>
                                )}
                            </span>
                            <Button
                                variant="outline"
                                size="sm"
                                className="h-7 px-2.5 text-[11px] gap-1 cursor-pointer"
                                onClick={resetProjection}
                                title={t.resetCRS}
                            >
                                <RxReset className="size-3.5" />
                                {zh ? '恢复等经纬' : 'Native'}
                            </Button>
                        </div>

                        {/* Central Meridian (default -150° / 150°W) */}
                        <div className="rounded-xl border border-border/70 bg-muted/35 p-2.5 space-y-2">
                            <div className="flex items-center justify-between gap-2">
                                <span className="text-[11px] font-medium text-muted-foreground">
                                    {zh ? '中心经线 (lon_0)' : 'Central Meridian'}
                                </span>
                                <span className="font-mono text-[11px] font-semibold text-primary tabular-nums">
                                    {formatLonLabel(centralLon)}
                                </span>
                            </div>
                            <div className="flex flex-wrap gap-1 rounded-lg bg-muted/60 p-0.5">
                                {QUICK_CENTRAL_LONS.map((q) => {
                                    const active = Math.abs(normalizeLon180(centralLon) - q.lon) < 0.01
                                    return (
                                        <button
                                            key={q.lon}
                                            type="button"
                                            className={`flex-1 h-6 px-1.5 rounded-md text-[11px] font-medium cursor-pointer transition-all tabular-nums ${
                                                active
                                                    ? 'bg-background text-foreground shadow-sm'
                                                    : 'text-muted-foreground hover:text-foreground'
                                            }`}
                                            onClick={() => applyCentralLon(q.lon)}
                                        >
                                            {zh ? q.labelZh : q.labelEn}
                                        </button>
                                    )
                                })}
                            </div>
                            <div className="flex items-center gap-1.5">
                                <Input
                                    type="number"
                                    min={-180}
                                    max={180}
                                    step={5}
                                    value={lonInput}
                                    onChange={(e) => setLonInput(e.target.value)}
                                    onKeyDown={(e) => {
                                        if (e.key === 'Enter') applyCentralLon(parseFloat(lonInput))
                                    }}
                                    className="h-6 text-[11px] font-mono"
                                    placeholder="-180 ~ 180"
                                />
                                <Button
                                    variant="secondary"
                                    size="sm"
                                    className="h-6 px-2 text-[11px] cursor-pointer shrink-0"
                                    onClick={() => applyCentralLon(parseFloat(lonInput))}
                                >
                                    {zh ? '应用' : 'Apply'}
                                </Button>
                            </div>
                        </div>

                        {/* Global Presets */}
                        <div className="space-y-1">
                            <div className="text-[11px] text-muted-foreground font-medium">
                                {zh ? '全球科研常用投影（点击即切）' : 'Global Projections'}
                            </div>
                            <div className="grid grid-cols-2 gap-1.5">
                                {globalPresets.map((p) => {
                                    const active = activePresetId === p.id
                                    return (
                                        <QuickTip key={p.id} message={zh ? p.descZh : p.descEn} side="top">
                                            <Button
                                                variant={active ? 'default' : 'outline'}
                                                size="sm"
                                                className="h-auto py-2 px-2.5 w-full flex flex-col items-start justify-center cursor-pointer text-left"
                                                onClick={() => applyPreset(p.id)}
                                            >
                                                <span className="text-xs font-medium leading-tight">
                                                    {zh ? p.nameZh : p.nameEn}
                                                    {p.id === 'robin' && (
                                                        <span className="ml-1 text-[9px] opacity-80">★</span>
                                                    )}
                                                </span>
                                                <span className="text-[10px] opacity-70 leading-tight">
                                                    {zh ? p.nameEn : p.id.toUpperCase()}
                                                </span>
                                            </Button>
                                        </QuickTip>
                                    )
                                })}
                            </div>
                        </div>

                        {/* Polar Presets */}
                        <div className="space-y-1">
                            <div className="text-[11px] text-muted-foreground font-medium">
                                {zh ? '极地 / 大洋极冠投影' : 'Polar Projections'}
                            </div>
                            <div className="grid grid-cols-2 gap-1.5">
                                {polarPresets.map((p) => {
                                    const active = activePresetId === p.id
                                    return (
                                        <QuickTip key={p.id} message={zh ? p.descZh : p.descEn} side="top">
                                            <Button
                                                variant={active ? 'default' : 'outline'}
                                                size="sm"
                                                className="h-auto py-2 px-2.5 w-full flex flex-col items-start justify-center cursor-pointer text-left"
                                                onClick={() => applyPreset(p.id)}
                                            >
                                                <span className="text-xs font-medium leading-tight">
                                                    {zh ? p.nameZh : p.nameEn}
                                                </span>
                                                <span className="text-[10px] opacity-70 leading-tight">
                                                    {zh ? p.nameEn : p.id.toUpperCase()}
                                                </span>
                                            </Button>
                                        </QuickTip>
                                    )
                                })}
                            </div>
                        </div>

                        {/* Advanced: custom PROJ / EPSG / Resolution */}
                        <div className="border-t border-border/70 pt-2">
                            <button
                                type="button"
                                className="w-full flex items-center justify-between text-[11px] text-muted-foreground hover:text-foreground cursor-pointer"
                                onClick={() => setShowAdvanced((v) => !v)}
                            >
                                <span>{zh ? '高级选项（自定义 PROJ / EPSG / 分辨率）' : 'Advanced (PROJ / EPSG / Resolution)'}</span>
                                <ChevronDown className={`size-3.5 transition-transform ${showAdvanced ? 'rotate-180' : ''}`} />
                            </button>
                            {showAdvanced && (
                                <div className="space-y-2 mt-2">
                                    <div className="grid grid-cols-[1fr_28px] items-center gap-1">
                                        <div className="flex justify-center min-w-0 break-all max-h-16 overflow-scroll no-scrollbar rounded-md border border-[#333] bg-[var(--background-modal)] px-1.5 py-1 font-mono text-[10px] text-[#d4d4d4] whitespace-pre-wrap">
                                            {nativeCRS
                                                ? <div className='text-[var(--text-plot)]'>{t.nativeCRS}<span className={crsClass}>{nativeCRS}</span></div>
                                                : DEFAULT_NATIVE_CRS}
                                        </div>
                                        <button
                                            className="shrink-0 rounded-md p-1.5 hover:bg-muted cursor-pointer transition-colors"
                                            onClick={() => setChangeNativeCRS(x => !x)}
                                        >
                                            <QuickTip message={t.updateCRS} side='top'>
                                                <TbReplace className="h-3.5 w-3.5" />
                                            </QuickTip>
                                        </button>
                                    </div>
                                    <Hider show={changeNativeCRS}>
                                        <div className="flex flex-col gap-1.5 rounded-md border border-dashed border-muted-foreground/30 p-2">
                                            <Input
                                                type="string"
                                                defaultValue={tempCRS.current}
                                                onChange={e => (tempCRS.current = e.target.value)}
                                                placeholder={nativeCRS ? t.updateNativeCRS : t.enterNativeCRS}
                                                className="h-7 text-xs"
                                            />
                                            <Button className="cursor-pointer w-full h-7 text-xs" onClick={handleNativeCRS}>
                                                {t.setNativeCRS}
                                            </Button>
                                        </div>
                                    </Hider>
                                    <div className="grid grid-cols-[1fr_72px] gap-1.5">
                                        <div>
                                            <p className="text-[10px] text-muted-foreground mb-0.5">{t.targetProjection}</p>
                                            <Input
                                                type="string"
                                                value={destCRS ?? ''}
                                                onChange={e => usePlotStore.setState({ destCRS: e.target.value })}
                                                placeholder="+proj=robin +lon_0=150 ..."
                                                className="h-7 text-[11px] font-mono"
                                            />
                                        </div>
                                        <div>
                                            <p className="text-[10px] text-muted-foreground mb-0.5">{t.resolution}</p>
                                            <Input
                                                className="h-7 text-xs font-mono"
                                                type="number"
                                                min={64}
                                                max={1024}
                                                step={32}
                                                value={repRes}
                                                onChange={e => {
                                                    const val = parseInt(e.target.value);
                                                    setRepRes(Number.isNaN(val) ? 360 : val);
                                                }}
                                            />
                                        </div>
                                    </div>
                                    <div className="grid grid-cols-[72px_1fr] gap-1.5 items-center relative">
                                        <Input
                                            type="number"
                                            defaultValue={epsg}
                                            onChange={e => setEPSG(parseInt(e.target.value))}
                                            placeholder="EPSG"
                                            className="h-7 text-xs"
                                        />
                                        <Button
                                            variant='secondary'
                                            className="cursor-pointer h-7 text-xs"
                                            disabled={!epsg}
                                            onClick={getEPSG}
                                        >
                                            {t.fetchEPSG}
                                        </Button>
                                        {showFetchError && (
                                            <p className="text-red-500 text-center text-[10px] col-span-2">{t.failedToFetch}</p>
                                        )}
                                    </div>
                                    <Button
                                        variant='pink'
                                        className="cursor-pointer w-full h-7 text-xs"
                                        onClick={() => {
                                            ensureNativeCRS()
                                            reproject(repRes)
                                        }}
                                        disabled={!destCRS || isNaN(repRes)}
                                    >
                                        {t.reproject}
                                    </Button>
                                </div>
                            )}
                        </div>
                    </div>
                </PopoverContent>
            </Popover>
        </div>
    )
}
