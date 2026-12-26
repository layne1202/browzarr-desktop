import { defaultAttributes, renderAttributes } from "@/components/layout/MetaComponents/Helpers";
import { Badge, Button, Hider, Input, QuickTip } from "@/components/ui";
import { Field, Group, SwitchField } from "@/components/widgets/SettingFields";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { SliderThumbs } from "@/components/widgets/SliderThumbs";
import { clearProjectionData } from '@/gpu/textures/ProjectionTexture';
import { useIsMobile } from '@/hooks';
import { useAnalysisStore } from '@/stores/AnalysisStore';
import { useCacheStore } from "@/stores/CacheStore";
import { useColormapStore } from '@/stores/ColormapStore';
import { useGlobalStore } from '@/stores/GlobalStore';
import { usePlotStore } from '@/stores/PlotStore';
import { useZarrStore } from '@/stores/ZarrStore';
import { AlertCircle, CheckCircle2, ChevronDown, ChevronRight } from 'lucide-react';
import React, { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react';
import { BsFillQuestionCircleFill } from "react-icons/bs";
import { useShallow } from 'zustand/shallow';
import { ArrayInfo, SecondVariable, SliderGroup } from '../MetaComponents';
import { useT } from '@/lib/i18n';

const formatBytes = (bytes: number): string => {
  if (bytes === 0) return "0 Bytes";
  const k = 1024;
  const sizes = ["Bytes", "KB", "MB", "GB", "TB"];
  const i = Math.floor(Math.log(bytes) / Math.log(k));
  return `${parseFloat((bytes / k ** i).toFixed(2))} ${sizes[i]}`;
};

interface Dimfo {
  dimArrays: ArrayLike<number>[];
  dimNames: string[];
  dimUnits: (string | null)[];
}

interface DimContextProps {
    dimArrays: ArrayLike<number>[];
    dimNames: string[];
    dimUnits: (string | null)[];
    initOffset: number;
    setActiveDims: React.Dispatch<React.SetStateAction<number>>,
    setDeactiveDims: React.Dispatch<React.SetStateAction<number>>,
    removeSelectionDim: (dim: string) => void
}

const DimContext = createContext<DimContextProps | undefined>(undefined)

export function useDimContext() {
  const context = useContext(DimContext);
  if (context === undefined) {
    throw new Error('useDimContext must be used within an AppProvider');
  }
  return context;
}

type Props = {
  meta: {
    name?: string;
    shape?: number[];
    chunks?: number[];
    totalSize?: number;
    dtype?: string;
    long_name?: string;
    dimInfo?: Dimfo;
    [key: string]: unknown;
  };
  metadata?: Record<string, unknown>;
  onPlotComplete?: () => void;
};

function useSizeData(
    meta: Record<string, any>,
    selectionInfo: Record<string, any>,
    cacheSize: number,
    isBivariate: boolean,
    variable2?: string,
){
    const initStore = useGlobalStore(s => s.initStore);
    const cache = useCacheStore(s => s.cache);
    const {coarsen, kernelSize, kernelDepth} = useZarrStore(useShallow(s => ({
        coarsen: s.coarsen, kernelSize: s.kernelSize, kernelDepth: s.kernelDepth
    })));
    const {maxTextureSize, max3DTextureSize} = usePlotStore(useShallow(s => ({
        maxTextureSize: s.maxTextureSize, max3DTextureSize: s.max3DTextureSize
    })));
    const dataShape = meta?.shape as number[] || [];
    const dtype = meta.totalSize ? Math.round(meta.totalSize/dataShape.reduce((a,b) => a * b, 1)) : 4;
    const sizeData = useMemo(()=>{
        let prod = 1;
        const sizes:number[] = [];
        // ---- Get total Size ----//
        Array.from(selectionInfo.values() as Iterable<{ plotDim:number, dataDim: number; start: number; stop: number }>).forEach((dimObj) => {
            const numKey = dimObj.plotDim;
            if (numKey >= 0){
                const size = Math.abs((dimObj.stop + 1)- dimObj.start)
                sizes.push(size)
                prod *= size
            }
        })
        // ---- Get Texture Counts ---- //
        const is2D = sizes.length == 2;
        const texSize = is2D ? maxTextureSize : max3DTextureSize;
        const texDepths = sizes.map(val => Math.ceil(val/texSize))
        let texProd = 1;
        for (const size of sizes){
            const texCount = Math.ceil(size/texSize);
            texProd *= texCount;
        }
        // ---- Apply Coarsen ---- //
        if (coarsen){
            prod /= Math.pow(kernelSize,2)
            if (!is2D) prod /= kernelDepth
            prod = Math.round(prod)
        }
        
        return{
            size: prod * dtype * (isBivariate ? 2 : 1), 
            texCount:texProd,
            texDepths
        }
    },[selectionInfo, coarsen, kernelSize, kernelDepth, isBivariate])

    const currentSize = sizeData.size;
    const texCount = sizeData.texCount;
    const texDepths = sizeData.texDepths;
    const tooBig = texCount > 12;
    const cachedSize = useMemo(() => {
        const cachedSize = currentSize * 2/dtype;
        return cachedSize;
    }, [currentSize]);

    const smallCache = cachedSize > cacheSize;
    let cacheBase = `${initStore}_${meta.name}`;

    const cachedChunks = useMemo(() => {
        let newCachedChunks: string | null = null;
        if (meta && meta.chunks && meta.shape) {
            const chunks = meta.chunks;
            const slices: Record<string, number>[] = Array.from({length: 3}).map(() => ({start: 0, end: 1}))
            Array.from(selectionInfo.values() as Iterable<{ plotDim:number, dataDim: number; start: number; stop: number }>).forEach((dimObj)=>{
                const numKey = dimObj.plotDim
                if (numKey < 0) return;
                const idx = dimObj.dataDim;
                const chunkSize = chunks[idx]
                slices[numKey] = {
                    start: Math.floor(dimObj.start/chunkSize), 
                    end: Math.ceil(dimObj.stop/chunkSize)
                }
            })
            const [zDim, yDim, xDim] = slices;
            let accum = 0;
            let total = 0;
            for (let z = zDim.start; z < zDim.end; z++) {
                for (let y = yDim.start; y < yDim.end; y++) {
                    for (let x = xDim.start; x < xDim.end; x++) {
                        if (isBivariate) total = total + 2;
                        else total++;
                        if (cache.get(`${cacheBase}_chunk_z${z}_y${y}_x${x}`)?.complete) accum++;
                        if (variable2 && cache.get(`${initStore}_${variable2}_chunk_z${z}_y${y}_x${x}`)?.complete) accum++
                    }
                }
            }
            if (total > 0 && accum > 0)  newCachedChunks = `${accum}/${total}`;
        }
        return newCachedChunks;
      }, [meta, cache, initStore, selectionInfo, isBivariate, variable2]);
    
    return {
        currentSize,
        cachedSize,
        texCount,
        tooBig,
        cachedChunks,
        smallCache,
        texDepths
    }
}

function MetaInfo({
    tooBig,
    meta,
    cacheSize,
    cachedSize,
    cachedChunks,
    currentSize,
    texCount,
    smallCache,
    setCacheSize
}: {
    tooBig: boolean;
    meta: Record<string, any>;
    cacheSize: number,
    cachedSize: number,
    cachedChunks: string,
    currentSize: number;
    texCount: number;
    smallCache: boolean;
    setCacheSize: React.Dispatch<React.SetStateAction<number>>;
}) {
    const { t } = useT();
    const maxSize = useCacheStore(s => s.maxSize);
    const compress = useZarrStore(s => s.compress);
    return(
        <div className="flex flex-col gap-2">
        {/* Size info badge */}
        <div className="flex flex-wrap items-center gap-2 text-xs bg-background border px-2 py-1 rounded-md shadow-sm w-fit">
            <span className="text-muted-foreground">{t.raw}:</span> <span className="font-medium">{formatBytes(currentSize)}</span>
            <span className="text-muted-foreground/50">|</span>
            <span className="text-muted-foreground">{t.stored}:</span> <span className="font-medium">{compress ? "<" : ""}{formatBytes(cachedSize)}</span>
            {currentSize > 16 * 1024 * 1024 && (
                <>
                    <span className="text-muted-foreground/50">|</span>
                    <span className="text-muted-foreground">VRAM≈</span>
                    <span className={`font-medium tabular-nums ${currentSize > 256 * 1024 * 1024 ? "text-amber-400" : "text-sky-400"}`}>
                        {formatBytes(currentSize * 1.35)}
                    </span>
                </>
            )}
        </div>
        <ArrayInfo dataShape={meta?.shape} chunkShape={meta?.chunks}/>
        {/* Messages */}
        <div className="flex flex-col gap-1 text-xs">
            {tooBig && (
            <span className="font-medium text-destructive">
                {t.tooManyTextures(texCount)}
            </span>
            )}
            {cachedChunks && (
            <span className="font-medium text-muted-foreground">
                {t.chunksCached(cachedChunks)}
            </span>
            )}
        </div>

        {/* Cache expand UI if needed */}
        {currentSize > maxSize && (
            <Alert variant={smallCache ? "destructive" : "default"} className="mt-2 w-full border-0">
            {smallCache ? <AlertCircle className="h-4 w-4" /> : <CheckCircle2 className="h-4 w-4 text-emerald-500" />}
            <AlertTitle>
                {smallCache ? t.cacheTooSmall : t.dataWillFit}
            </AlertTitle>
            <AlertDescription className="w-full min-w-0">
                <div className="flex flex-col gap-3 mt-1 w-full min-w-0">
                <span className="leading-none text-muted-foreground break-words">{t.cacheHint}</span>
                <div className="flex items-center gap-4 w-full min-w-0">
                    <SliderThumbs
                    id="newCache-size"
                    min={200}
                    max={1200}
                    value={[cacheSize / (1024 * 1024)]}
                    step={10}
                    onValueChange={(e) => setCacheSize(e[0] * (1024 * 1024))}
                    className="flex-1 min-w-0"
                    />
                    <div className="flex items-center gap-1 shrink-0">
                    <Input
                        className="w-[70px] h-[28px] text-xs no-spinner"
                        type="number"
                        min={200}
                        step={20}
                        value={cacheSize / (1024 * 1024)}
                        onChange={(e) => setCacheSize(parseInt(e.target.value) * (1024 * 1024))}
                    />
                    <span className="text-xs font-semibold">MB</span>
                    <QuickTip message={t.cacheWarn}>
                        <BsFillQuestionCircleFill className="ml-1 text-muted-foreground hover:text-foreground transition-colors cursor-help" />
                        </QuickTip>
                    </div>
                </div>
                </div>
            </AlertDescription>
            </Alert>
        )}
        </div>
    )
}

export const MetaData = ({ meta, metadata, onPlotComplete }: Props) => {
    // --- STATES --- //
    const { t } = useT();
    const isMobile = useIsMobile();
    const { dimArrays, dimNames, dimUnits } = useMemo(() => ({
        dimArrays: (meta?.dimInfo?.dimArrays ?? []).map((a) => Array.from(a)),
        dimNames: meta?.dimInfo?.dimNames ?? [],
        dimUnits: (meta?.dimInfo?.dimUnits ?? []).map((u) => u ?? ''),
    }), [meta?.dimInfo]);
    const dataShape = meta?.shape || [];
    const dataLength = dataShape.length;
    const { initStore, variable2, bivariate, setDimArrays, setDimNames, setDimUnits, setVariable, setTextureArrayDepths, } = useGlobalStore(useShallow(s => ({
        initStore: s.initStore, variable2: s.variable2, bivariate: s.bivariate, setDimArrays: s.setDimArrays, setDimNames: s.setDimNames, 
        setDimUnits: s.setDimUnits, setVariable: s.setVariable, setTextureArrayDepths: s.setTextureArrayDepths
    })));
    const { maxSize, setMaxSize } = useCacheStore(useShallow(s => ({
        maxSize: s.maxSize, setMaxSize: s.setMaxSize
    })))
    const {  compress, coarsen, kernelSize, kernelDepth, setCompress, setCoarsen, setKernelSize, setKernelDepth, ReFetch } = useZarrStore(
    useShallow(s => ({
        compress: s.compress, coarsen: s.coarsen, kernelSize: s.kernelSize, kernelDepth: s.kernelDepth,
        setCompress: s.setCompress, setCoarsen: s.setCoarsen, setKernelSize: s.setKernelSize, setKernelDepth: s.setKernelDepth,
        ReFetch: s.ReFetch
    })))
    // --- Reset States --- //
    useEffect(()=>{
        setIsBivariate(false)
        useGlobalStore.setState({variable2: undefined})
    },[initStore])
    // --- States --- //
    const [cacheSize, setCacheSize] = useState(maxSize);
    const [isBivariate, setIsBivariate] = useState(bivariate);
    // --- Coarsen Values --- //
    const [displaySpat, setDisplaySpat] = useState(String(Math.floor(kernelSize / 2)));
    const [displayDepth, setDisplayDepth] = useState(String(Math.floor(kernelDepth / 2)));
    // --- Selected Dim-Data --- //
    const [selectionInfo, setSelectionInfo] = useState<Map<string, any>>(new Map())
    const updateSelectionInfo = useCallback((dim: string, dimObj: Record<string,any> ) => {
        setSelectionInfo(prev => {
            const newSelectionInfo = new Map(prev)
            newSelectionInfo.set(dim, dimObj)
            return newSelectionInfo
        })
    },[setSelectionInfo])
    const removeSelectionDim = useCallback((dim: string) =>{
        setSelectionInfo(prev => {
            const newSelectionInfo = new Map(prev)
            newSelectionInfo.delete(dim)
            return newSelectionInfo
        })
    },[setSelectionInfo])
     // --- Size States --- //
    const sizeData = useSizeData(meta, selectionInfo, cacheSize, isBivariate, variable2);
    const smallCache = sizeData.smallCache;
    // --- Dim States --- //
    const [deactiveDims, setDeactiveDims] = useState(Math.max(0, dataLength - 3))
    const [activeDims, setActiveDims] = useState(Math.min(dataLength, 3))
    const [collapsedOpen, setCollapsedOpen] = useState(false)
    // --- Context States --- //
    const initOffset = Math.max(0, dataLength - 3);
    const contextValue = useMemo(
        () => ({ dimArrays, dimNames, dimUnits, initOffset, setActiveDims, setDeactiveDims, removeSelectionDim }),
        [dimArrays, dimNames, dimUnits, initOffset, setActiveDims, setDeactiveDims, removeSelectionDim]
    );
    // --- Ready Checkers --- //
    const [duplicateWarning, setDuplicateWarning] = useState<string | undefined>()
    useEffect(()=>{
        const dims = Array.from(selectionInfo.values()).map(obj => obj.dataDim)
        const duplicates = dims.filter((item, index) => dims.indexOf(item) !== index).map(val => dimNames[val]);
        if (duplicates.length) setDuplicateWarning(`${duplicates}`)
        else if(duplicateWarning) setDuplicateWarning(undefined)
    },[selectionInfo])
    // --- PLOT FUNCTION --- //
    function handlePlot(){
        // Adaptive path for Argo / BGC-Argo (DOXY_ADJUSTED) / EN4 / GTSPP profile_table files:
        // Open dedicated Profile / Station Map / Section viewer instead of a meaningless globe!
        if ((meta as any)?.gridType === 'profile_table' && meta.name) {
            usePlotStore.getState().setProfileViewer({ varName: meta.name, active: true });
            onPlotComplete?.();
            return;
        }
        setDimArrays(dimArrays);
        setDimNames(dimNames);
        setDimUnits(dimUnits);

        let ndSlices:[number, number][] = Array.from({length: dataLength})
        let axisIdices = Array.from({length: activeDims})
        Array.from(selectionInfo.values()).forEach((dimObj) => {
            const numKey = dimObj.plotDim
            const dimLoc = dimObj.dataDim
            if ( numKey >= 0 ) axisIdices[numKey] = dimLoc; 
            ndSlices[dimLoc] = [dimObj.start, dimObj.stop + 1]
        })
        const axisMapping = {
            x: axisIdices.at(-1) as number, 
            y: axisIdices.at(-2) as number,
            z: axisIdices.at(-3) as number
        }
        // --- (Re)set States --- //
        useZarrStore.setState({ndSlices, axisMapping})
        useGlobalStore.setState({bivariate:isBivariate})
        useColormapStore.setState({bivariateSelection: 0})
        useAnalysisStore.setState({ analysisMode: false, analysisDim: null });
        const {texDepths} = sizeData;
        setTextureArrayDepths(texDepths.length === 3 ? texDepths : [1, ...texDepths]);
        setMaxSize(cacheSize);
        setVariable(meta.name || '');
        clearProjectionData();
        ReFetch();
        onPlotComplete?.();
    }

    return (
        <div className="flex flex-col gap-2 min-w-0">
            <div className="flex flex-col gap-4 min-w-0">
                <div className="flex flex-col gap-3 w-full min-w-0">
                    <div className="flex items-center gap-2">
                        <b className="text-base">{`${meta.long_name ?? meta.name ?? ''} `}</b>
                        {isMobile ? (
                            <Dialog>
                            <DialogTrigger className="cursor-pointer" asChild>
                                <Badge variant="default" className="block">{t.attributes}</Badge>
                            </DialogTrigger>
                            <DialogContent className="metadata-dialog">
                                <DialogHeader>
                                <DialogTitle>{t.attributes}</DialogTitle>
                                <DialogDescription className="sr-only">{t.metadataInfoForVar}</DialogDescription>
                                </DialogHeader>
                                <div className="max-h-[60vh] text-[12px] overflow-y-auto break-words p-0">
                                <div className="grid grid-cols-1 md:grid-cols-[max-content_1fr] gap-x-1 gap-y-[6px]">
                                    {renderAttributes(metadata, defaultAttributes)}
                                </div>
                                </div>
                            </DialogContent>
                            </Dialog>
                        ) : (
                            <Popover>
                            <PopoverTrigger className="cursor-pointer" asChild>
                                <Badge variant="default" className="block">{t.attributes}</Badge>
                            </PopoverTrigger>
                            <PopoverContent
                                data-meta-popover
                                className="w-[300px] max-h-[50vh] overflow-y-auto"
                                align="center"
                            >
                                {renderAttributes(metadata, defaultAttributes)}
                            </PopoverContent>
                            </Popover>
                        )}
                    </div>
                    <SecondVariable dataShape={dataShape} isBivariate={isBivariate} setIsBivariate={setIsBivariate}/>
                    <SwitchField
                        id="compress-data"
                        label={t.compress}
                        help={t.compressHelp}
                        checked={compress}
                        onChange={setCompress}
                    />
                    <SwitchField id="coarsen" label={t.coarsen} checked={coarsen} onChange={setCoarsen} />
                    <Hider show={coarsen}>
                        <Group>
                            {dataShape.length >= 3 &&
                                <Field label={t.temporal2n} htmlFor="coarsen-depth">
                                    <Input
                                        id="coarsen-depth"
                                        type='number'
                                        min='0'
                                        step={1}
                                        value={displayDepth}
                                        className="h-7"
                                        onChange={(e) => {
                                            setDisplayDepth(e.target.value);
                                            setKernelDepth(Math.max(1, 2 * parseInt(e.target.value)));
                                        }}
                                    />
                                </Field>
                            }
                            <Field label={t.spatial2n} htmlFor="coarsen-size">
                                <Input
                                    id="coarsen-size"
                                    type='number'
                                    min='0'
                                    step={1}
                                    value={displaySpat}
                                    className="h-7"
                                    onChange={(e) => {
                                        setDisplaySpat(e.target.value);
                                        setKernelSize(Math.max(1, 2 * parseInt(e.target.value)));
                                    }}
                                />
                            </Field>
                        </Group>
                    </Hider>
                    <MetaInfo
                        tooBig={sizeData.tooBig} 
                        setCacheSize={setCacheSize} 
                        meta={meta} 
                        cacheSize={cacheSize}
                        cachedSize={sizeData.cachedSize} 
                        cachedChunks={sizeData.cachedChunks || ''}
                        currentSize={sizeData.currentSize}
                        texCount={sizeData.texCount}
                        smallCache={smallCache}
                    />
                    {(() => {
                        const isZh = t.plot === '绘图';
                        const isStringVar = /str|bytes|char|object|^\|S|^<U|^<S/i.test(String(meta?.dtype ?? ''));
                        const isProfileTable = (meta as any)?.gridType === 'profile_table';
                        const unplottableMsg = isStringVar
                            ? (isZh ? '文本/字符串变量不支持绘图（可点上方「属性」查看元数据）' : 'String variable cannot be plotted (click Attributes above)')
                            : dataLength === 0
                                ? (isZh ? '标量变量无空间维度，不支持绘图（可点「属性」查看）' : 'Scalar variable has no dimensions to plot')
                                : dataLength === 1
                                    ? (isZh ? '一维变量不支持地图绘图（可点「属性」查看）' : '1D variable cannot be plotted as a map')
                                    : null;
                        const gridWarnings: string[] = Array.isArray((meta as any)?.warnings) ? (meta as any).warnings : [];
                        const recCoarsen = Number((meta as any)?.recommendedCoarsen ?? 1);
                        const estBytes = Number((meta as any)?.estimatedFloat32Bytes ?? 0);
                        return (
                            <>
                                {isProfileTable && (
                                    <div className="text-[11px] text-sky-400 bg-sky-500/10 border border-sky-500/25 rounded-md px-2.5 py-1.5 leading-relaxed">
                                        {isZh
                                            ? '检测到剖面观测数据，点击绘图将打开自适应「垂直廓线 / 站位分布 / 剖面矩阵」视图。'
                                            : 'Observation profile table detected. Opens adaptive Profile / Station Map / Section viewer.'}
                                    </div>
                                )}
                                {!isProfileTable && gridWarnings.length > 0 && (
                                    <div className="text-[10.5px] text-amber-300 bg-amber-500/10 border border-amber-500/25 rounded-md px-2.5 py-1.5 space-y-1">
                                        {gridWarnings.map((w, wi) => <div key={wi}>⚠ {w}</div>)}
                                    </div>
                                )}
                                {recCoarsen >= 2 && !coarsen && (
                                    <div className="flex items-center justify-between gap-2 text-[10.5px] text-sky-300 bg-sky-500/10 border border-sky-500/25 rounded-md px-2.5 py-1.5">
                                        <span>
                                            {isZh
                                                ? `大体积 3D/4D 数组（约 ${(estBytes / (1024 * 1024)).toFixed(0)} MB），建议降采样 ${recCoarsen}× 防卡顿`
                                                : `Large array (~${(estBytes / (1024 * 1024)).toFixed(0)} MB); ${recCoarsen}× coarsen recommended`}
                                        </span>
                                        <button
                                            type="button"
                                            onClick={() => {
                                                setCoarsen(true);
                                                setKernelSize(recCoarsen);
                                                setDisplaySpat(String(Math.round(Math.log2(recCoarsen))));
                                            }}
                                            className="shrink-0 px-2 py-0.5 rounded bg-sky-500/25 hover:bg-sky-500/40 font-medium cursor-pointer"
                                        >
                                            {isZh ? '一键启用' : 'Apply'}
                                        </button>
                                    </div>
                                )}
                                {unplottableMsg && (
                                    <div className="text-[11px] text-amber-400/90 bg-amber-500/10 border border-amber-500/25 rounded-md px-2.5 py-1.5">
                                        {unplottableMsg}
                                    </div>
                                )}
                                <Button
                                    disabled={(!isProfileTable && smallCache) || (!isProfileTable && Boolean(duplicateWarning)) || Boolean(unplottableMsg)}
                                    variant={'default'}
                                    className="w-full cursor-pointer shadow-sm"
                                    onClick={handlePlot}
                                >
                                    {isProfileTable ? (isZh ? '打开剖面视图' : 'Open Profile Viewer') : t.plot}
                                </Button>
                            </>
                        );
                    })()}
                </div>
            </div>
            <span className="mt-2 text-xs font-semibold uppercase tracking-wide text-muted-foreground">{t.activeDimensions}</span>
            <div className='warn-box' style={{display: duplicateWarning ? '' : 'none'}}>
                <b>{duplicateWarning}</b> {t.dupDimWarn}
            </div>
            <DimContext.Provider value={contextValue} >
                <SliderGroup dimCount={activeDims} collapsed={false} canShrink={activeDims == 3} updateSelectionInfo={updateSelectionInfo}/>
                <div className="mt-6 mb-2" style={{display: deactiveDims ? '' : 'none'}}>
                    <button
                    onClick={() => setCollapsedOpen((o) => !o)}
                    className="flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wide text-muted-foreground hover:text-foreground transition-colors cursor-pointer"
                    >
                        {collapsedOpen ? <ChevronDown size={16} /> : <ChevronRight size={16} />}
                        {t.collapsedDimensions}
                    <span className="ml-1 text-muted-foreground/60 text-xs font-normal bg-muted px-1.5 py-0.5 rounded-full">{deactiveDims}</span>
                    </button>
                    <Hider show={collapsedOpen} className='ml-4'>
                        <SliderGroup dimCount={deactiveDims} collapsed={true} canShrink={activeDims < 3} updateSelectionInfo={updateSelectionInfo}/>
                    </Hider>
                </div>
                
            </DimContext.Provider>
        </div>
    )
}
