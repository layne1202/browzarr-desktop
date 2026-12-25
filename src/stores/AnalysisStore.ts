
import { create } from "zustand";
const DEFAULT_STORE = '';

type AnalysisState = {
  analysisMode: boolean;
  axis: number;
  reduceOnAxis: boolean;
  execute: boolean;
  useTwo: boolean;
  variable2: string | undefined;
  valueScalesOrig: {minVal: number, maxVal:number} | null
  analysisArray: Uint8Array | Float32Array | Float16Array;
  analysisStore: string;
  analysisDim: number | null; //The collapsed dim after a dim reduction
  analysisShape: number[]; // The shape of the analysisArray
  customShader: string | undefined;
  useEditor: boolean;
  showAnalysisPanel: boolean;
  executeCustom: boolean;
  outputShape: number[];
  analysisInfo: {operation: string | undefined, kernelOp: string | undefined, axis: number, reverse: boolean, kernelShape:{size: number, depth:number}} | undefined;
  originalScalingFactor: number | null;

  setAnalysisMode: (analysisMode: boolean) => void;
  setAxis: (axis: number) => void;
  setReduceOnAxis: (reduceOnAxis: boolean) => void;
  setExecute: (execute: boolean) => void;
  setUseTwo: (useTwo: boolean) => void;
  setVariable2: (variable2: string | undefined) => void;
  setValueScalesOrig: (valueScalesOrig: {minVal: number, maxVal:number} | null) => void;
  setAnalysisArray: (analysisArray: Uint8Array | Float32Array | Float16Array) => void;
  setAnalysisStore: (analysisStore: string) => void;
  setAnalysisDim: (analysisDim: number | null) => void;
  setAnalysisShape: (analysisShape: number[]) => void;
  setCustomShader: (customShader: string | undefined) => void;
  setOutPutShape: (outputShape: number[]) => void;
  setShowAnalysisPanel: (showAnalysisPanel: boolean) => void;
  setAnalysisInfo: (analysisInfo: {operation: string | undefined, kernelOp: string | undefined, axis: number, reverse: boolean, kernelShape:{size: number, depth:number}}) => void;
}

export const useAnalysisStore = create<AnalysisState>((set) => ({
  analysisMode: false,
  axis: 0,
  reduceOnAxis: false,
  execute: false,
  useTwo: false,
  variable2: undefined,
  valueScalesOrig: null,
  analysisArray: new Uint8Array(1),
  analysisStore: DEFAULT_STORE,
  analysisDim: null,
  analysisShape: [],
  customShader: undefined,
  useEditor: false,
  showAnalysisPanel: false,
  executeCustom:false,
  outputShape: [],
  analysisInfo:undefined,
  originalScalingFactor: null,

  setAnalysisMode: (analysisMode) => set({ analysisMode }),
  setAxis: (axis) => set({ axis }),
  setReduceOnAxis: (reduceOnAxis) => set({ reduceOnAxis }),
  setExecute: (execute) => set({ execute }),
  setUseTwo: (useTwo) => set({ useTwo}),
  setVariable2: (variable2) => set({ variable2 }), 
  setValueScalesOrig: (valueScalesOrig) => set({ valueScalesOrig }),
  setAnalysisArray: (analysisArray) => set({ analysisArray }),
  setAnalysisStore: (analysisStore) => set({ analysisStore }),
  setAnalysisDim: (analysisDim) => set({ analysisDim }),
  setAnalysisShape: (analysisShape) => set({ analysisShape }),
  setCustomShader: (customShader) => set({ customShader }),
  setOutPutShape: (outputShape) => set({ outputShape }),
  setShowAnalysisPanel: (showAnalysisPanel) => set({ showAnalysisPanel }),
  setAnalysisInfo: (analysisInfo) => set({ analysisInfo })
}));