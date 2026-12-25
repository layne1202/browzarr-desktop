import { useGlobalStore } from '@/stores/GlobalStore';
import { useZarrStore } from '@/stores/ZarrStore';
import { useErrorStore, ZarrError } from '@/stores/ErrorStore';
import { GetSize } from './utils';
import * as zarr from 'zarrita';
import { calculateStrides } from '@/lib/helpers';

interface FetchOutput{
    data: Float32Array
    shape: number[]
    stride: number[]
}

// Per-dim selection: [start, end) range keeps the dim, a scalar index collapses it
export type Selection = ([number, number] | number)[];

function selectionShape(selection: Selection): number[] {
    const shape = selection.filter((s): s is [number, number] => Array.isArray(s)).map(([lo, hi]) => hi - lo);
    return shape.length ? shape : [1];
}

//---- Zarr Fetch ----//

async function fetchWithRetry<T>(
    operation: () => Promise<T>, 
    context: string, 
    setStatus: (s: string | null) => void,
    maxRetries = 10, 
    retryDelay = 500
): Promise<T> {
    for (let attempt = 0; attempt <= maxRetries; attempt++) {
        try {
            return await operation();
        } catch (error) {
            if (attempt === maxRetries) {
                useErrorStore.getState().setError('zarrFetch');
                setStatus(null);
                throw new ZarrError(`Failed to fetch ${context}`, error);
            }
            await new Promise(resolve => setTimeout(resolve, retryDelay));
        }
    }
    throw new Error("Unreachable");
}

export function zarrFetcher() {
    const {currentStore} = useZarrStore.getState()
    let outVar: zarr.Array<zarr.DataType, any>;
    return {
        async getMetadata(variable: string) {
            const group = await currentStore;
            if (!group) throw new Error("Zarr store not initialized");
            const tempOutVar = await zarr.open(group.resolve(variable), { kind: "array" });
            outVar = tempOutVar
            if (!outVar.is("number") && !outVar.is("bigint")) {
                throw new Error(`Unsupported data type: ${outVar.dtype}`);
            }
            const symbols = Object.getOwnPropertySymbols(outVar);
            const contextSymbol = symbols.find(s => s.toString().includes("zarrita.context"));
            const fillValue = contextSymbol && !Number.isNaN((outVar as any)[contextSymbol]?.fill_value)
                ? (outVar as any)[contextSymbol].fill_value
                : NaN;
            return {
                shape: outVar.shape,
                chunkShape: GetSize(outVar)[2],
                fillValue,
                dtype: outVar.dtype,
                _outVar: outVar, // carry through for fetchChunk
            } as any;
        },
        async fetchChunk(variable: string, selection: Selection): Promise<FetchOutput> {
            const chunkSlice = selection.map(s => Array.isArray(s) ? zarr.slice(s[0], s[1]) : s);
            const chunk = await fetchWithRetry(() => zarr.get(outVar, chunkSlice), `variable ${variable}`, useGlobalStore.getState().setStatus);
            if (!chunk || chunk.data instanceof BigInt64Array || chunk.data instanceof BigUint64Array) {
                throw new Error("BigInt arrays not supported.");
            }
            
            const outShape = chunk.shape?.length ? chunk.shape : selectionShape(selection);
            return { data: chunk.data as Float32Array, shape: outShape, stride: chunk.stride as number[] };
        },
    };
}

//---- NC Fetch ----//

export function NCFetcher() {
    const {ncModule} = useZarrStore.getState()
    return {
        async getMetadata(variable: string) {
            const varInfo = await ncModule.getVariableInfo(variable);
            const { shape, attributes: atts } = varInfo;
            // Native Python/HDF5 backend decompresses chunks in C at GB/s speed;
            // batch small internal HDF5 chunks into ~16M-element (~64 MB) virtual
            // fetch chunks so GetArray makes 1-4 requests instead of thousands.
            let chunkShape = varInfo.chunks || shape;
            if (ncModule?.isNative && Array.isArray(shape) && shape.length > 0) {
                const maxElems = 16 * 1024 * 1024;
                const total = shape.reduce((a: number, b: number) => a * b, 1);
                if (total <= maxElems || shape.length < 3) {
                    chunkShape = shape;
                } else {
                    const inner = shape.slice(1).reduce((a: number, b: number) => a * b, 1);
                    const batchZ = Math.max(1, Math.min(shape[0], Math.floor(maxElems / Math.max(inner, 1))));
                    chunkShape = [batchZ, ...shape.slice(1)];
                }
            }

            const firstNum = (v: unknown): number | undefined => {
                const rawVal = Array.isArray(v) ? v[0] : v;
                const n = Number(rawVal);
                return Number.isFinite(n) ? n : undefined;
            };

            let fillValue = NaN;
            if (atts && "missing_value" in atts) {
                const mv = firstNum(atts["missing_value"]);
                if (mv !== undefined) fillValue = mv;
            }
            if (atts && "_FillValue" in atts) {
                const fv = firstNum(atts["_FillValue"]);
                if (fv !== undefined) fillValue = fv;
            }

            let validRange: { min: number; max: number } | undefined;
            if (atts && "valid_min" in atts && "valid_max" in atts) {
                const vmin = firstNum(atts["valid_min"]);
                const vmax = firstNum(atts["valid_max"]);
                if (vmin !== undefined && vmax !== undefined) validRange = { min: vmin, max: vmax };
            }

            let preScaling: number | undefined;
            if (atts && "scale_factor" in atts) {
                const sf = firstNum(atts["scale_factor"]);
                if (sf !== undefined && sf !== 1) preScaling = sf;
            }

            return { shape, chunkShape, fillValue, validRange, preScaling, dtype: varInfo.dtype };
        },
        async fetchChunk(variable: string, selection: Selection): Promise<FetchOutput> {
            const starts = selection.map(s => Array.isArray(s) ? s[0] : s);
            const counts = selection.map(s => Array.isArray(s) ? s[1] - s[0] : 1);
            const data = await ncModule.getSlicedVariableArray(variable, starts, counts);
            // Scalar dims are collapsed so shape matches Zarrita behavior
            const shape = selectionShape(selection);
            return { data, shape, stride: calculateStrides(shape) };
        },
    };
}