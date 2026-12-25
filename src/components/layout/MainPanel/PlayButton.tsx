"use client";
import { useCacheStore } from '@/stores/CacheStore';
import { useGlobalStore } from '@/stores/GlobalStore';
import { usePlotStore } from '@/stores/PlotStore';
import { useZarrStore } from '@/stores/ZarrStore';
import {useEffect, useMemo, useState, useRef} from 'react'
import { useShallow } from 'zustand/shallow'
import '../css/MainPanel.css'
import { PiPlayPauseFill } from "react-icons/pi";
import { FaPlay, FaPause, FaForwardStep , FaBackwardStep  } from "react-icons/fa6";
import { coarsenFlatArray, parseLoc } from '@/lib/helpers';
import { Button, Slider, Card, CardContent } from "@/components/ui";
import { RiCloseLargeLine } from "react-icons/ri";
import { useAxisIndices } from '@/hooks';
import { PanelButton } from './PanelButton';
import { useT } from '@/lib/i18n';
import { getSeriesAxisCapability } from '@/lib/axisOrientation';

const frameRates = [1, 2, 4, 6, 8, 12, 16, 24, 36, 48, 54, 60, 80, 120]

interface ChunkViz {
  zSlice: [number, number| null];
  timeLength: number;
  chunkWidth:number;
  showNext:boolean;
  showPrev: boolean;
  animProg: number;
}

const ChunkVisualizer = ({zSlice, timeLength, chunkWidth, showNext, showPrev, animProg} : ChunkViz) =>{

  const rightPercentage = (1 - (zSlice[1] ? zSlice[1]/timeLength : 1)) * 100
  const leftPercentage = (zSlice[0]/timeLength) * 100
  const playHeadPos = leftPercentage + animProg * ((100 - rightPercentage) - leftPercentage);

  return (
    <div
      style={{
        position: "relative",
        display: "flex",
        width: "100%",
        height: "20px",
        border: "1px var(--text-paragraph) solid",
        background: "none"
      }}
    >
      {/* Available DATA */}
      <div
        style={{
          position: "absolute",
          left: `${leftPercentage}%`,
          right: `${rightPercentage}%`,
          background: "var(--play-background)",
          top:0,
          bottom:0,
        }}
      />
      {/* EXTRA CHUNKS */}
        <div
          style={{
            position: "absolute",
            left: `${Math.min(100 - rightPercentage, 100)}%`,
            right: `${Math.max(rightPercentage - chunkWidth, 0)}%`,
            background: "var(--accent-1)",
            visibility: showNext ? "visible" : "hidden",
            top:0,
            bottom:0,
          }}
        />
        <div
          style={{
            position: "absolute",
            left: `${Math.max(leftPercentage - chunkWidth, 0)}%`,
            right: `${Math.min(100 - leftPercentage, 100)}%`,
            background: "var(--accent-1)",
            visibility: showPrev ? "visible" : "hidden",
            top:0,
            bottom:0,
          }}
        />
      {/* PlayHead */}
      <div 
        style={{
          position:'absolute',
          left:`${playHeadPos}%`,
          width: 0,
          borderLeft: "1px red solid",
          borderRight: "1px red solid",
          top: 0,
          bottom:0
        }}
      />
    </div>

  )
}

const PlayInterFace = ({visible, setKeepOpen, setShowSelf}:{visible : boolean, setKeepOpen: React.Dispatch<React.SetStateAction<boolean>>, setShowSelf: React.Dispatch<React.SetStateAction<boolean>>}) => {
  const { t } = useT();
  const zh = t.plot === '绘图';
  const {animate, animProg, zSlice, coarsen, kernel, plotType, setAnimate, setAnimProg, setPlotType, setUseOrtho} = usePlotStore(useShallow(s => s))
  const {axisDimArrays, dimUnits, zMeta, variable} = useGlobalStore(useShallow(s => s))
  const {reFetch, setZSlice, ReFetch} = useZarrStore(useShallow(s => s))

  const intervalRef = useRef<NodeJS.Timeout | null>(null)
  const previousVal = useRef<number>(0)
  const [fps, setFPS] = useState<number>(5)
  const previousFPS = useRef<number>(5)
  const [showNextChunk, setShowNextChunk] = useState(false)
  const [showPrevChunk, setShowPrevChunk] = useState(false)

  const {zIdx} = useAxisIndices();

  // Z-SLICE INFO
  const zArray = axisDimArrays[zIdx]
  let zArraySlice = zArray?.slice(zSlice[0], zSlice[1] ?? undefined)
  const zLength = zArray?.length || 1
  let sliceDist = zSlice[1] ? zSlice[1] - zSlice[0] : zLength - zSlice[0]

  if (coarsen && zArraySlice) {
    zArraySlice = coarsenFlatArray(zArraySlice, kernel.kernelDepth)
    sliceDist = Math.floor(sliceDist/kernel.kernelDepth)
  }

  // CHUNK INFO
  const [chunkTimeLength, chunkDivWidth, chunkSize] = useMemo(()=>{
    const meta = (zMeta as {name : string, chunks:number[], chunkSize:number}[])?.find(e => e.name === variable)
    if(meta && meta.chunks) {
      const chunkTimeSize = meta.chunks[zIdx] ?? meta.chunks[meta.chunks.length - 3]
      const tempWidth = (chunkTimeSize / zLength) * 100
      const chunkSize = meta.chunkSize
      return [chunkTimeSize, tempWidth, chunkSize]
    }
    return [0,0, 1]
  }, [zMeta, variable, zLength, zIdx])
  
  function AdjustCacheSize(){
    const {maxSize, setMaxSize, cache} = useCacheStore.getState()
    const currentSize = cache.totalSize
    if ((currentSize+chunkSize) > maxSize ){
      setMaxSize(maxSize + chunkSize)
    }
  }
  // ANIMATION LOOP
  useEffect(() => {
    if (!zArraySlice?.length || sliceDist <= 0) return
    if (animate) {
      if (previousFPS.current !== fps && intervalRef.current) {
        clearInterval(intervalRef.current)
        intervalRef.current = null
      }
      previousFPS.current = fps
      const dt = 1000 / frameRates[fps]
      const denom = Math.max(1, sliceDist)
      previousVal.current = Math.round(animProg * denom)

      intervalRef.current = setInterval(() => {
        previousVal.current = (previousVal.current + 1) % denom
        setAnimProg(previousVal.current / denom)
      }, dt)
    } else {
      if(intervalRef.current) {
        clearInterval(intervalRef.current)
        intervalRef.current = null
      }
    }

    return () => {
      if(intervalRef.current){
        clearInterval(intervalRef.current)
      }
    }
  }, [animate, fps, sliceDist])

  // LABELS (clamped safely so first & last frames never show undefined)
  const safeMaxIdx = Math.max(0, (zArraySlice?.length ?? 1) - 1)
  const curIdx = Math.max(0, Math.min(safeMaxIdx, Math.round(animProg * safeMaxIdx)))
  const currentLabel = parseLoc(zArraySlice?.[curIdx], dimUnits[zIdx], true)
  const firstLabel = parseLoc(zArraySlice?.[0], dimUnits[zIdx], true)
  const lastLabel = parseLoc(zArraySlice?.[safeMaxIdx], dimUnits[zIdx], true)

  // RESET ON FETCH
  useEffect(()=>{
    setAnimate(false)
    setAnimProg(0)
  },[reFetch])

  if(!visible) return null

  return (
    <Card className='play-interface py-1'>
      <CardContent className='flex flex-col gap-1 w-full h-full px-1 py-1'>
        
        {/* TOP ROW */}
        <Button
          variant="ghost"
          size="icon-sm"
          className="absolute top-0 right-0 z-10 cursor-pointer saturate-[180%]"
          onClick={() => setShowSelf(false)}
          aria-label={t.closeSettings}
        >
          <RiCloseLargeLine className="size-4" />
        </Button>
        <div className='flex justify-around'>
          <Button
            variant='secondary'
            size='sm'
            className={`cursor-pointer ${zSlice[0] === 0 ? "invisible" : null}`}
            onClick={() => {
              setZSlice([Math.max(zSlice[0] - chunkTimeLength, 0), zSlice[1]])
              setKeepOpen(true)
              AdjustCacheSize()
              ReFetch()
            }}
            onPointerOver={() => setShowPrevChunk(true)}
            onPointerLeave={() => setShowPrevChunk(false)}
          >
            {t.grabPrevChunk}
          </Button>

          <div className='flex items-center gap-2'>
            <div className='text-xs sm:text-sm text-center font-medium tabular-nums'>{currentLabel}</div>
            <div className='inline-flex items-center rounded-md bg-muted/60 p-0.5 text-[10px]'>
              <button
                type='button'
                onClick={() => { setPlotType('flat'); setUseOrtho(true); }}
                className={`px-1.5 py-0.5 rounded cursor-pointer transition-all ${plotType === 'flat' ? 'bg-background text-foreground shadow-xs font-semibold' : 'text-muted-foreground hover:text-foreground'}`}
              >
                {zh ? '平面' : 'Flat'}
              </button>
              <button
                type='button'
                onClick={() => { setPlotType('sphere'); setUseOrtho(false); }}
                className={`px-1.5 py-0.5 rounded cursor-pointer transition-all ${plotType === 'sphere' ? 'bg-background text-foreground shadow-xs font-semibold' : 'text-muted-foreground hover:text-foreground'}`}
              >
                {zh ? '球面' : 'Sphere'}
              </button>
            </div>
          </div>
          <Button
            variant='secondary'
            size='sm'
            className={`cursor-pointer ${!zSlice[1] || zSlice[1] === zLength? "invisible" : null}`}
            onClick={() => {
              if (zSlice[1] === null) return
              setZSlice([zSlice[0], Math.min(zSlice[1] + chunkTimeLength, zLength)])
              setKeepOpen(true)
              AdjustCacheSize()
              ReFetch()
            }}
            onPointerOver={() => setShowNextChunk(true)}
            onPointerLeave={() => setShowNextChunk(false)}
          >
            {t.grabNextChunk}
          </Button>
        </div>

        {/* VISUALIZER */}
        {(sliceDist < Math.floor(zLength / (coarsen ? kernel.kernelDepth : 1))) && <ChunkVisualizer
          zSlice={zSlice}
          timeLength={zLength}
          chunkWidth={chunkDivWidth}
          showPrev={showPrevChunk}
          showNext={showNextChunk}
          animProg={animProg}
        />}

        {/* SLIDER */}
        <div className='flex items-center gap-1 w-full'>
          <span className='text-xs'>{firstLabel}</span>

          <Slider
            value={[curIdx]}
            min={0}
            max={safeMaxIdx}
            step={1}
            className='flex-1'
            onValueChange={(vals: number[]) => {
              const v = Array.isArray(vals) ? vals[0] : 0
              const denom = Math.max(1, safeMaxIdx)
              setAnimProg(v / denom)
              previousVal.current = v
            }}
          />

          <span className='text-xs'>{lastLabel}</span>
        </div>

        {/* CONTROLS */}
        <div className='grid grid-cols-3 items-center w-full'>
          <div className='justify-self-start'>
            <Button
              variant='secondary'
              size='sm'
              className='cursor-pointer'
              disabled={fps <= 0}
              onClick={() => setFPS(x => Math.max(0, x - 1))}
              aria-label={t.slower}
              title={t.slower}
            >
              {t.slower}
            </Button>
          </div>

          <div className='flex flex-col items-center justify-center gap-1 w-full'>
            <div className='flex justify-around'>
              {/* Previous Frame */}
              <Button
                disabled={animate}
                variant='default'
                size='sm'
                className='cursor-pointer'
                onClick={() => {
                  previousVal.current = Math.round(animProg * sliceDist) - 1
                  if(previousVal.current === -1){
                    previousVal.current = sliceDist - 1
                  }
                  setAnimProg(previousVal.current / sliceDist)
                }}
                aria-label={animate ? '' : t.backward}
                title={animate ? '' : t.backward}
              >
                <FaBackwardStep />
              </Button>

              {/* Play/Pause */}
              <Button
                variant='default'
                size='sm'
                className='cursor-pointer mx-2'
                onClick={() => setAnimate(!animate)}
                aria-label={animate ? t.pause : t.play}
                title={animate ? t.pause : t.play}
              >
                {animate ? <FaPause /> : <FaPlay />}
              </Button>

              {/* Next Frame */}
              <Button
                disabled={animate}
                variant='default'
                size='sm'
                className='cursor-pointer'
                onClick={() => {
                  previousVal.current = Math.round(animProg * sliceDist) + 1
                  const prog = previousVal.current / sliceDist
                  setAnimProg(prog-Math.floor(prog))
                }}
                aria-label={animate ? '' : t.forward}
                title={animate ? '' : t.forward}
              >
                <FaForwardStep />
              </Button>
            </div>

            <div className='text-[11px] leading-none'>
              <b>{frameRates[fps]}</b> FPS
            </div>
          </div>

          <div className='justify-self-end'>
            <Button
              variant='secondary'
              size='sm'
              className='cursor-pointer'
              disabled={fps >= frameRates.length - 1}
              onClick={() => setFPS(x => Math.min(frameRates.length - 1, x + 1))}
              aria-label={t.faster}
              title={t.faster}
            >
              {t.faster}
            </Button>
          </div>
        </div>
      </CardContent>
    </Card>
  )
}
const PlayButton = () => {
    const { t } = useT()
    const {isFlat, plotOn, dataShape, dimNames, dimUnits, zMeta, variable} = useGlobalStore(useShallow(s => ({
      isFlat: s.isFlat,
      plotOn: s.plotOn,
      dataShape: s.dataShape,
      dimNames: s.dimNames,
      dimUnits: s.dimUnits,
      zMeta: s.zMeta,
      variable: s.variable,
    })))
    const {zIdx} = useAxisIndices()
    const {reFetch} = useZarrStore(useShallow(s => s))

    const [showOptions, setShowOptions] = useState<boolean>(false)
    const enableCond = useMemo(() => {
      if (isFlat || !plotOn) return false;
      const cap = getSeriesAxisCapability({
        dataShape,
        isFlat,
        zDimName: dimNames[zIdx],
        zDimUnit: dimUnits[zIdx],
        zAxisIdx: zIdx,
        zMeta,
        variable,
      });
      return cap.canPlotAny1DSeries;
    }, [isFlat, plotOn, dataShape, dimNames, dimUnits, zIdx, zMeta, variable])
    
    const [keepOpen, setKeepOpen] = useState(false)

    useEffect(() => {
      if (reFetch) {
        // Only close UI if keepOpen wasn't set, then reset keepOpen for the next fetch
        if (!keepOpen) {
          setShowOptions(false);
        }
        setKeepOpen(false);
      }
    }, [reFetch])

    const handleToggle = () => {
      const next = !showOptions;
      if (next) {
        const p = usePlotStore.getState();
        // Scrubbing single depth/time layers requires a 2D/surface view (Flat by default, or Sphere)
        if (p.plotType === 'volume' || p.plotType === 'point-cloud') {
          p.setPlotType('flat');
          p.setUseOrtho(true);
        }
      }
      setShowOptions(next);
    };

  return (
    <>
      <PanelButton
        icon={<PiPlayPauseFill className="size-8" />}
        tooltip={t.animationControls}
        disabled={!enableCond}
        onClick={handleToggle}
      />
      <PlayInterFace visible={(showOptions && enableCond)} setKeepOpen={setKeepOpen} setShowSelf={setShowOptions}/>
    </>
  )
}

export default PlayButton