import { useZarrStore } from "@/stores/ZarrStore";
import { useCacheStore } from "@/stores/CacheStore";
import { useGlobalStore } from "@/stores/GlobalStore";

export async function getNCDims(variable: string){
    const {ncModule} = useZarrStore.getState()
    const {cache} = useCacheStore.getState();
    const {initStore} = useGlobalStore.getState();
    const cacheName = `${initStore}_${variable}_meta`
    const dimNames = []
    const dimArrays = []
    const dimUnits = []
    if (cache.has(cacheName)){
        const meta = cache.get(cacheName)
        for (const dim of meta.dims){
            dimNames.push(dim.name)
            const cachedArr = cache.get(`${initStore}_${dim.name}`)
            const fallbackLen = Number(dim?.len ?? 1);
            const dimArray = (!cachedArr || (cachedArr.length === 1 && fallbackLen > 1))
                ? Float32Array.from({ length: Math.max(1, fallbackLen) }, (_, i) => i)
                : cachedArr;
            dimArrays.push(dimArray)
            dimUnits.push(dim?.units ?? null)
        }
        return {dimNames: dimNames??Array(meta.shape.length).fill("Default"), dimArrays, dimUnits};
    }
    const varInfo = await ncModule.getVariableInfo(variable)
    const {dims} = varInfo
    for (const dim of dims){
        dimNames.push(dim.name)
        dimUnits.push(dim.units)
        let dimArray = (dim.id !== null && dim.id !== undefined)
            ? await ncModule.getVariableArray(dim.id)
            : null;
        const dimLen = Number(dim?.len ?? 1);
        if (!dimArray || (dimArray.length === 1 && dimLen > 1)) {
            // Dimension has no coordinate variable (e.g. N_LEVELS/N_PROF in profile files like GTSPP).
            dimArray = Float32Array.from({ length: Math.max(1, dimLen) }, (_, i) => i);
        }
        dimArrays.push(dimArray)
        cache.set(`${initStore}_${dim.name}`, dimArray);
    }
    return {dimNames, dimArrays, dimUnits};
}

export async function getNCMetadata(thisVariable? : string){
    const {ncModule} = useZarrStore.getState();
    const {cache} = useCacheStore.getState();
    const {initStore, variable} = useGlobalStore.getState();
    const cacheName = `${initStore}_${thisVariable?? variable}_meta`
    const meta = await ncModule.getVariableInfo(thisVariable?? variable);
    cache.set(cacheName, meta);
    return meta
}

