import { useGlobalStore } from '@/stores/GlobalStore';
import { useZarrStore } from '@/stores/ZarrStore';
import { usePlotStore } from '@/stores/PlotStore';
import { useAnalysisStore } from '@/stores/AnalysisStore';

interface OpenResponse {
  ok: boolean;
  sessionId: string;
  path: string;
  fileName: string;
  variables: Record<string, any>;
  globalAttributes: Record<string, any>;
  fullMetadata: any[];
  error?: string;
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
  if (!token) throw new Error('Browzarr Desktop native backend token is missing');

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
    });
    useGlobalStore.setState({
      variables: Object.keys(data.variables),
      zMeta: data.fullMetadata,
      initStore: `local:${data.fileName}`,
      titleDescription: {
        title: (typeof data.globalAttributes?.title === 'string' && data.globalAttributes.title) || data.fileName,
        description: (typeof data.globalAttributes?.history === 'string' && data.globalAttributes.history) || '',
      },
      openVariables: true,
    });
    useZarrStore.setState({ useNC: true, useGT: false, ncModule: client });
    getDesktopBridge()?.setTitle?.(`${data.fileName} — Browzarr`);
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
