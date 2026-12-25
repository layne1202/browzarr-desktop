
"use client";
import { FaPlus, FaMinus } from "react-icons/fa";
import React, {useRef, useEffect, useMemo, useState} from 'react'
import { useAnalysisStore } from '@/stores/AnalysisStore';
import { useGlobalStore } from '@/stores/GlobalStore';
import { usePlotStore } from '@/stores/PlotStore';
import { useShallow } from 'zustand/shallow'
import '../layout/css/Colorbar.css'
import Metadata from "../layout/MetaData";
import { LuSettings } from "react-icons/lu";
import { Popover, PopoverTrigger, PopoverContent } from "@/components/ui/popover"
import ColorAdjuster from "./ColorAdjuster";
import {Button} from '@/components/ui'
import { PiSwap } from "react-icons/pi";
import { UnivariateColorbar } from "./UnivariateColorbar";
import { operationMap } from "./colorbarUtils";
import { BivariateColorbar } from "./BivariateColorbar";
import { useIsMobile } from "@/hooks";
import { useColormapStore } from "@/stores/ColormapStore";
import { formatConvertedUnit, IDENTITY_CONVERSION, UNIT_PRESETS } from "@/lib/unitConversion";
import { adviseColormap, isCvdSafeColormap } from "@/lib/colormapAdvisor";
import { useLanguageStore } from "@/lib/i18n";

const Colorbar = ({metadata} : { metadata: Record<string, any>}) => {
    const zh = useLanguageStore(s => s.language === 'zh');
    const {variable, variable2, bivariate, units:unitList} = useGlobalStore(useShallow(s => ({
        variable:s.variable, variable2: s.variable2, bivariate: s.bivariate, units: s.units
    })));
    const colorScale = usePlotStore(s => s.colorScale);
    const unitConversion = usePlotStore(s => s.unitConversion);
    const colormapName = useColormapStore(s => s.colormapName);
    const setColormapName = useColormapStore(s => s.setColormapName);
    const {variable2:analysisVar2, analysisMode, analysisInfo, execute} = useAnalysisStore(useShallow(s => s));
    const {operation, kernelOp} = analysisInfo?? {operation:undefined, kernelOp:undefined};
    const [bivariateSelection, setBivariateSelection] = useState(0);
    const thisVariable = [variable, variable2][bivariateSelection];
    const rawUnits = unitList[bivariateSelection];
    const units = formatConvertedUnit(rawUnits, unitConversion);
    const cvdSafe = useMemo(() => isCvdSafeColormap(colormapName === 'Default' ? 'Spectral' : colormapName), [colormapName]);
    const advice = useMemo(() => adviseColormap(thisVariable ?? undefined, rawUnits, metadata?.long_name), [thisVariable, rawUnits, metadata]);
    const [dismissAdvice, setDismissAdvice] = useState(false);
    useEffect(() => { setDismissAdvice(false); }, [thisVariable]);
    // --- Tick State --- //
    const [tickCount, setTickCount] = useState<number>(5)
    // --- Title States --- //
    const colorString = colorScale ? `(${colorScale?.slice(0,-1)})` : ''
    const analysisString = useMemo(()=>{
        if (analysisMode){
            const twoVar = Boolean(analysisVar2);
            const thisOperation = (operation === "Convolution") ? kernelOp : operation
    const theseUnits = operationMap[thisOperation as keyof typeof operationMap] ?? (thisOperation || '')
    const string = twoVar
      ? `+ ${analysisVar2}${theseUnits ? ` (${theseUnits})` : ''}`
      : `${units ? `[${units}]` : ''}${theseUnits ? ` (${theseUnits})` : ''}`
    return string
        } else{
            return units ? `[${units}]` : ''
        }
    },[analysisMode, execute, units, kernelOp, operation, analysisVar2])
    const isMobile = useIsMobile();
    const thisWidth = isMobile ? 200 : 512
    useEffect(()=>{
        // Reset color & variable-scoped overlay states when switching variable or bivariate mode
        usePlotStore.setState({
            cScale: 1,
            cOffset: 0,
            colorScale: undefined,
            unitConversion: IDENTITY_CONVERSION,
            selectedBasinId: 0,
            temporalMode: 'raw',
            temporalSigMask: null,
            origFieldMeta: null,
            diffMeta: null,
            probePinned: false,
            probeInfo: null,
        })
    },[variable, variable2, bivariate])
    return (
        <>
        <div className='colorbar place-items-center' >
            <p className="colorbar-title"
                style={{
                    position:'absolute',
                    top:'-30px',
                    left:'50%',
                    transform:'translateX(-50%)',
            }}>
                {bivariate &&
                    <Button
                        className="p-0 py-0 my-0 "
                        onClick={()=>setBivariateSelection(x => (x + 1) % 2)}
                        variant={'ghost'}
                        size={'sm'}
                    >
                        <PiSwap className="m-0 p-0"/>
                    </Button>
                }
                {<Metadata data={metadata} variable={thisVariable} isMobile={true} />}
                {`${analysisString}`}
                {`${colorString}`}
                {!bivariate && cvdSafe && (
                    <span
                        title={zh ? '感知均匀 / 色盲友好色标（CVD-safe）' : 'Colorblind-friendly (CVD-safe) colormap'}
                        className="ml-1.5 inline-flex items-center px-1.5 py-0 rounded-full text-[9.5px] font-medium bg-emerald-500/15 text-emerald-400 border border-emerald-500/30 align-middle"
                    >
                        CVD ✓
                    </span>
                )}
                {!bivariate && !dismissAdvice && advice && (
                    (colormapName !== advice.colormap) || (advice.suggestUnitConvId && unitConversion.id === 'none')
                ) && (
                    <button
                        type="button"
                        onClick={() => {
                            if (colormapName !== advice.colormap) setColormapName(advice.colormap);
                            if (advice.suggestUnitConvId) {
                                const conv = UNIT_PRESETS.find(u => u.id === advice.suggestUnitConvId);
                                if (conv) usePlotStore.getState().setUnitConversion(conv);
                            }
                            setDismissAdvice(true);
                        }}
                        title={zh ? advice.reasonZh : advice.reasonEn}
                        className="ml-1.5 inline-flex items-center px-1.5 py-0 rounded-full text-[9.5px] font-medium bg-sky-500/15 text-sky-400 border border-sky-500/35 hover:bg-sky-500/25 cursor-pointer align-middle"
                    >
                        {zh ? `推荐 ${advice.colormap}${advice.suggestUnitConvId ? ' + °C' : ''}` : `Use ${advice.colormap}${advice.suggestUnitConvId ? ' + °C' : ''}`}
                    </button>
                )}
            </p>
            {bivariate 
                ? <BivariateColorbar width={thisWidth} height={24} 
                    bivariateSelection={bivariateSelection} 
                    tickCount={tickCount}
                    />
                : <UnivariateColorbar width={thisWidth} height={24} tickCount={tickCount}/>}
        <div
            style={{
                position:'absolute',
                right:'0%',
                bottom:'100%',
                display:'flex',
                width:'10%',
                justifyContent:'space-around'
            }}
        >
            <FaMinus className='cursor-pointer' onClick={()=>setTickCount(Math.max(tickCount-1, 2))}/>
            <FaPlus className='cursor-pointer' onClick={()=>setTickCount(Math.min(tickCount+1, 10))}/>
        </div>
        {!bivariate && <Popover>
            <PopoverTrigger asChild>
                <LuSettings 
                    style={{
                        position:'absolute',
                        right: '101%',
                        bottom:'50%',
                        cursor:'pointer',
                        transform:'translatey(50%)'
                    }}
                    size={20}
                />
            </PopoverTrigger>
            <PopoverContent>
                <ColorAdjuster />
            </PopoverContent>
        </Popover>
        }
        </div>
        </>
        
    )
}

export default React.memo(Colorbar)