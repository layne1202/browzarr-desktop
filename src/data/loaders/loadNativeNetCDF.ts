import { useGlobalStore } from '@/stores/GlobalStore';
import { useZarrStore } from '@/stores/ZarrStore';
import { usePlotStore } from '@/stores/PlotStore';
import { useAnalysisStore } from '@/stores/AnalysisStore';
import { IDENTITY_CONVERSION } from '@/lib/unitConversion';

interface OpenResponse {
  ok: boolean;
  sessionId: string;
  path: string;
  paths?: string[];
  fileName: string;
  variables: Record<string, any>;
  globalAttributes: Record<string, any>;
  fullMetadata: any[];
  multiFileCount?: number;
  skippedFiles?: string[];
  timeDim?: string | null;
  dateStart?: string | null;
  dateEnd?: string | null;
  yearMin?: number | null;
  yearMax?: number | null;
  tPerFile?: number;
  detectedTime?: { label: string; source: string; year: number; month: number; day: number; precision: string } | null;
  error?: string;
}

function isPlottableVarInfo(name: string, metaMap: Map<string, any>): boolean {
  const low = name.toLowerCase();
  if (low.endsWith('_bnds') || low.endsWith('_bounds') || low === 'climatology_bounds' || low === 'palette' || low === 'crs' || low === 'spatial_ref') {
    return false;
  }
  const m = metaMap.get(name);
  if (m && Array.isArray(m.shape) && m.shape.length < 2) return false;
  return true;
}

function getDesktopBridge(): { apiToken?: string; onOpenFile?: (cb: (p: string) => void) => void; setTitle?: (t: string) => void } | null {
  if (typeof window === 'undefined') return null;
  return (window as any).browzarrDesktop ?? null;
}

function getToken(explicitToken?: string): string {
  if (explicitToken) return explicitToken;
  const bridge = getDesktopBridge();
  return bridge?.apiToken ?? '';
}

export class NativeNetCDFClient {
  readonly isNative = true;
  private readonly sessionId: string;
  private readonly token: string;
  private readonly variables: Record<string, any>;
  private readonly globalAttributes: Record<string, any>;
  private readonly fullMetadata: any[];
  private readonly metaMap: Map<string, any>;
  private closed = false;

  constructor(data: OpenResponse, token: string) {
    this.sessionId = data.sessionId;
    this.token = token;
    this.variables = data.variables;
    this.globalAttributes = data.globalAttributes;
    this.fullMetadata = data.fullMetadata;
    this.metaMap = new Map(data.fullMetadata.map((m: any) => [m.name, m]));
  }

  private headers() {
    return {
      'Content-Type': 'application/json',
      'X-Browzarr-Token': this.token,
    };
  }

  async getVariables() {
    return this.variables;
  }

  async getGlobalAttributes() {
    return this.globalAttributes;
  }

  async getFullMetadata() {
    return this.fullMetadata;
  }

  async getVariableInfo(variable: string | number) {
    const key = typeof variable === 'number' ? this.fullMetadata[variable]?.name : variable;
    if (key && this.metaMap.has(key)) return this.metaMap.get(key);
    const res = await fetch('/api/nc/varinfo', {
      method: 'POST',
      headers: this.headers(),
      body: JSON.stringify({ sessionId: this.sessionId, variable: key ?? variable }),
    });
    const json = await res.json();
    if (!res.ok || !json.ok) throw new Error(json.error || `varinfo failed (${res.status})`);
    this.metaMap.set(json.info.name, json.info);
    return json.info;
  }

  async getVariableArray(variable: string | number | null) {
    if (variable === null || variable === undefined) return new Float64Array([0]);
    const key = typeof variable === 'number' ? this.fullMetadata[variable]?.name : variable;
    if (!key) return new Float64Array([0]);
    return this.fetchBinary(key, null, null);
  }

  async getSlicedVariableArray(variable: string, starts: number[], counts: number[]) {
    return this.fetchBinary(variable, starts, counts);
  }

  async getGridSlice(variable: string, starts: number[] | null, counts: number[] | null, rowStart: number, colStart: number, rowCount = 40, colCount = 20) {
    if (this.closed) throw new Error('Dataset session is already closed');
    const res = await fetch('/api/nc/grid_slice', {
      method: 'POST',
      headers: this.headers(),
      body: JSON.stringify({ sessionId: this.sessionId, variable, starts, counts, rowStart, colStart, rowCount, colCount }),
    });
    const json = await res.json();
    if (!res.ok || !json.ok) throw new Error(json.error || `grid_slice failed (${res.status})`);
    return json as {
      values: (number | null)[][];
      rowStart: number;
      colStart: number;
      stats: { rows: number; cols: number; nanCount: number; min: number | null; max: number | null; mean: number | null };
    };
  }

  async getPointTimeSeries(params: {
    variable: string;
    latIdx: number;
    lonIdx: number;
    depthIdx?: number | null;
    yearStart?: number | null;
    yearEnd?: number | null;
    stride?: number;
  }) {
    if (this.closed) throw new Error('Dataset session is already closed');
    const res = await fetch('/api/nc/point_timeseries', {
      method: 'POST',
      headers: this.headers(),
      body: JSON.stringify({ sessionId: this.sessionId, ...params }),
    });
    const json = await res.json();
    if (!res.ok || !json.ok) throw new Error(json.error || `point_timeseries failed (${res.status})`);
    return json as {
      variable: string;
      lat: number;
      lon: number;
      latIdx: number;
      lonIdx: number;
      depth: number | null;
      depthIdx: number | null;
      depthUnit: string;
      unit: string;
      labels: string[];
      xValues: number[];
      values: (number | null)[];
      validCount: number;
      sampledCount: number;
      totalCount: number;
      trend: { slopePerYear: number; slopePerDecade: number; intercept: number; r2: number; pValue: number; n: number } | null;
      elapsedMs: number;
    };
  }

  async getPointProfile(params: {
    variable: string;
    latIdx: number;
    lonIdx: number;
    timeIdx?: number;
  }) {
    if (this.closed) throw new Error('Dataset session is already closed');
    const res = await fetch('/api/nc/point_profile', {
      method: 'POST',
      headers: this.headers(),
      body: JSON.stringify({ sessionId: this.sessionId, ...params }),
    });
    const json = await res.json();
    if (!res.ok || !json.ok) throw new Error(json.error || `point_profile failed (${res.status})`);
    return json as {
      variable: string;
      lat: number;
      lon: number;
      latIdx: number;
      lonIdx: number;
      timeIdx: number;
      timeLabel: string;
      depthUnit: string;
      unit: string;
      depths: number[];
      values: (number | null)[];
      validCount: number;
      totalCount: number;
      min: number | null;
      max: number | null;
      mean: number | null;
      surfaceVal: number | null;
      bottomVal: number | null;
      elapsedMs: number;
    };
  }

  async getTemporalField(params: {
    variable: string;
    mode: string;
    depthIdx?: number | null;
    targetMonth?: number | null;
    targetTimeIdx?: number | null;
    yearStart?: number | null;
    yearEnd?: number | null;
    stride?: number;
  }): Promise<{ data: Float32Array; sigMask: Uint8Array | null; meta: any }> {
    if (this.closed) throw new Error('Dataset session is already closed');
    const res = await fetch('/api/nc/temporal_field', {
      method: 'POST',
      headers: this.headers(),
      body: JSON.stringify({ sessionId: this.sessionId, ...params }),
    });
    if (!res.ok) {
      let msg = `temporal_field failed (HTTP ${res.status})`;
      try {
        const j = await res.json();
        if (j?.error) msg = j.error;
      } catch {}
      throw new Error(msg);
    }
    const metaRaw = res.headers.get('X-Meta') || '{}';
    const meta = JSON.parse(metaRaw);
    const buf = await res.arrayBuffer();
    const sigBytes = Number(meta.sigBytes ?? 0);
    const dataLen = buf.byteLength - sigBytes;
    const data = new Float32Array(buf, 0, Math.floor(dataLen / 4));
    const sigMask = sigBytes > 0 ? new Uint8Array(buf, dataLen, sigBytes) : null;
    return { data, sigMask, meta };
  }

  private async fetchBinary(variable: string, starts: number[] | null, counts: number[] | null): Promise<Float32Array | Float64Array> {
    if (this.closed) throw new Error('Dataset session is already closed');
    const res = await fetch('/api/nc/slice', {
      method: 'POST',
      headers: this.headers(),
      body: JSON.stringify({ sessionId: this.sessionId, variable, starts, counts }),
    });
    if (!res.ok) {
      let msg = `Slice read failed (HTTP ${res.status})`;
      try {
        const j = await res.json();
        if (j?.error) msg = j.error;
      } catch {
        // ignore
      }
      throw new Error(msg);
    }
    const dtype = res.headers.get('X-Dtype') || 'float32';
    const buf = await res.arrayBuffer();
    return dtype === 'float64' ? new Float64Array(buf) : new Float32Array(buf);
  }

  close() {
    if (this.closed) return;
    this.closed = true;
    fetch('/api/nc/close', {
      method: 'POST',
      headers: this.headers(),
      body: JSON.stringify({ sessionId: this.sessionId }),
    }).catch(() => {});
  }
}

export function isNativeBackendAvailable(): boolean {
  return Boolean(getDesktopBridge()?.apiToken);
}

export async function loadNativeNetCDF(filePath: string, explicitToken?: string): Promise<boolean> {
  const { setStatus } = useGlobalStore.getState();
  const token = getToken(explicitToken);
  if (!token) throw new Error('Pelagic native backend token is missing');

  const fileName = filePath.split(/[\\/]/).pop() || 'dataset.nc';
  setStatus('Loading...');
  try {
    const res = await fetch('/api/nc/open', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Browzarr-Token': token,
      },
      body: JSON.stringify({ path: filePath }),
    });
    const data: OpenResponse = await res.json();
    if (!res.ok || !data.ok) {
      throw new Error(data.error || `Failed to open ${fileName} (HTTP ${res.status})`);
    }

    const client = new NativeNetCDFClient(data, token);
    useZarrStore.getState().ncModule?.close();
    // Clear any stale file-scoped overlays (basin mask, temporal mode, slices, diff, probe, isosurface)
    useAnalysisStore.setState({
      analysisMode: false,
      analysisArray: new Uint8Array(1),
      analysisInfo: undefined,
    });
    usePlotStore.setState({
      selectedBasinId: 0,
      temporalMode: 'raw',
      temporalSigMask: null,
      origFieldMeta: null,
      diffMeta: null,
      probePinned: false,
      probeInfo: null,
      showCrossSection: false,
      showSliceX: false,
      showSliceY: false,
      showSliceZ: false,
      transectMode: false,
      transectPoints: [],
      showIsoSurface: false,
      cScale: 1,
      cOffset: 0,
      unitConversion: IDENTITY_CONVERSION,
      hoverCoord: null,
      sliceDragLabel: null,
      showVectorOverlay: false,
      showArrayGrid: false,
      showSplitCompare: false,
      showPythonExportModal: false,
      exportBbox: null,
      activeFilePaths: data.paths && data.paths.length > 0 ? data.paths : [filePath],
      multiFileInfo: null,
    });
    const metaMap = new Map(data.fullMetadata.map((m: any) => [m.name, m]));
    useGlobalStore.setState({
      variables: Object.keys(data.variables).filter((k) => isPlottableVarInfo(k, metaMap)),
      zMeta: data.fullMetadata,
      detectedTime: data.detectedTime ?? null,
      initStore: `local:${data.fileName}`,
      titleDescription: {
        title: (typeof data.globalAttributes?.title === 'string' && data.globalAttributes.title) || data.fileName,
        description: (typeof data.globalAttributes?.history === 'string' && data.globalAttributes.history) || '',
      },
      openVariables: true,
    });
    useZarrStore.setState({ useNC: true, useGT: false, ncModule: client });
    getDesktopBridge()?.setTitle?.(`${data.fileName} — Pelagic`);
    return true;
  } catch (error) {
    console.error(`Failed to open native NetCDF file "${fileName}":`, error);
    setStatus(`Failed: ${error instanceof Error ? error.message : String(error)}`);
    return false;
  } finally {
    const currentStatus = useGlobalStore.getState().status;
    if (currentStatus === 'Loading...') setStatus(null);
  }
}

export async function loadMultiNativeNetCDF(filePaths: string[], explicitToken?: string): Promise<boolean> {
  if (!filePaths.length) return false;
  if (filePaths.length === 1) return loadNativeNetCDF(filePaths[0], explicitToken);
  const { setStatus } = useGlobalStore.getState();
  const token = getToken(explicitToken);
  if (!token) throw new Error('Pelagic native backend token is missing');

  setStatus(`Opening ${filePaths.length} NetCDF files...`);
  try {
    const res = await fetch('/api/nc/open_multi', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Browzarr-Token': token,
      },
      body: JSON.stringify({ paths: filePaths }),
    });
    const data: OpenResponse = await res.json();
    if (!res.ok || !data.ok) {
      throw new Error(data.error || `Failed to open multi-file dataset (HTTP ${res.status})`);
    }
    const client = new NativeNetCDFClient(data, token);
    useZarrStore.getState().ncModule?.close();
    useAnalysisStore.setState({
      analysisMode: false,
      analysisArray: new Uint8Array(1),
      analysisInfo: undefined,
    });
    usePlotStore.setState({
      selectedBasinId: 0,
      temporalMode: 'raw',
      temporalSigMask: null,
      origFieldMeta: null,
      diffMeta: null,
      probePinned: false,
      probeInfo: null,
      showCrossSection: false,
      showSliceX: false,
      showSliceY: false,
      showSliceZ: false,
      transectMode: false,
      transectPoints: [],
      showIsoSurface: false,
      cScale: 1,
      cOffset: 0,
      unitConversion: IDENTITY_CONVERSION,
      hoverCoord: null,
      sliceDragLabel: null,
      showVectorOverlay: false,
      showArrayGrid: false,
      showSplitCompare: false,
      showPythonExportModal: false,
      exportBbox: null,
      activeFilePaths: data.paths ?? filePaths,
      multiFileInfo: {
        fileCount: data.multiFileCount ?? (data.paths?.length ?? filePaths.length),
        skippedFiles: data.skippedFiles ?? [],
        timeDim: data.timeDim ?? null,
        dateStart: data.dateStart ?? null,
        dateEnd: data.dateEnd ?? null,
        yearMin: data.yearMin ?? null,
        yearMax: data.yearMax ?? null,
        tPerFile: data.tPerFile ?? 1,
      },
    });
    const metaMap = new Map(data.fullMetadata.map((m: any) => [m.name, m]));
    useGlobalStore.setState({
      variables: Object.keys(data.variables).filter((k) => isPlottableVarInfo(k, metaMap)),
      zMeta: data.fullMetadata,
      detectedTime: null,
      initStore: `local:${data.fileName}`,
      titleDescription: {
        title: `${data.fileName}`,
        description: `Virtually merged ${data.multiFileCount ?? filePaths.length} files along ${data.timeDim ?? 'time'}`,
      },
      openVariables: true,
    });
    useZarrStore.setState({ useNC: true, useGT: false, ncModule: client });
    getDesktopBridge()?.setTitle?.(`${data.fileName} — Pelagic`);
    return true;
  } catch (error) {
    console.error('Failed to open multi NetCDF files:', error);
    setStatus(`Failed: ${error instanceof Error ? error.message : String(error)}`);
    return false;
  } finally {
    const currentStatus = useGlobalStore.getState().status;
    if (currentStatus === 'Loading...') setStatus(null);
  }
}
