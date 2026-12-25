"use client";

import React from 'react'
import '../css/MainPanel.css'
import {PlotType, Variables, Colormaps, AdjustPlot, Dataset, PlayButton} from '@/components/ui'
import { Card } from "@/components/ui/card"
import { useGlobalStore } from '@/stores/GlobalStore';
import { useShallow } from 'zustand/shallow';


const MainPanel = () => {
  const {isFlat} = useGlobalStore(useShallow(s=> ({
    isFlat: s.isFlat
  })));
  return (
    <Card className="panel-container">
      <Dataset />
      <Variables />
      <PlotType />
      <Colormaps />
      <AdjustPlot  />
      {!isFlat && <PlayButton />}
    </Card>
  )
}

export default MainPanel
