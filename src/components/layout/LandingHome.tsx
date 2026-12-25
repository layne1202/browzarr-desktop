'use client';
import { LandingShapes, Plot, PlotArea } from '@/components/plots';
import { Error as ErrorComponent, Loading, MainPanel } from '@/components/ui';
import { useGlobalStore } from '@/stores/GlobalStore';
import * as THREE from 'three';
import { useShallow } from 'zustand/shallow';
THREE.Cache.enabled = true;

export function LandingHome() {
  const { timeSeries, variable } = useGlobalStore(useShallow(s => ({
    timeSeries: s.timeSeries,
    variable: s.variable,
  })));

  return (
    <>
      <MainPanel />
      {!variable && <LandingShapes />}
      <ErrorComponent />
      <Loading />
      {variable && <Plot />}
      {Object.keys(timeSeries).length >= 1 && <PlotArea />}
    </>
  );
}

export default LandingHome;
