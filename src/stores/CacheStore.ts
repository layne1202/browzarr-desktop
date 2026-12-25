import { create } from "zustand";
import MemoryLRU from "../lib/MemoryLRU";

const MB = 1024 * 1024;

function pickDefaultCacheBytes(): number {
  if (typeof window === "undefined") return 512 * MB;
  const memGB = Number((window as any).browzarrDesktop?.totalMemGB) || Number((navigator as any).deviceMemory) || 0;
  // Adaptive RAM-safe ceiling:
  // - >=16 GB desktop/workstation: 2 GB (fits ~14 frames of GLOBAL_DO 138 MB/frame)
  // - 12..16 GB: 1 GB
  // - <12 GB / unknown web: 512 MB (prevents paging/OOM alongside backend slice cache & WebGPU)
  if (memGB >= 15.5) return 2048 * MB;
  if (memGB >= 11.5) return 1024 * MB;
  return 512 * MB;
}

type CacheState = {
  cache: MemoryLRU<string, any>;
  maxSize: number;
  clearCache: () => void;
  setMaxSize: (maxSize: number) => void;
};

const initialBytes = pickDefaultCacheBytes();
const memoryModule = new MemoryLRU({ maxSize: initialBytes });

export const useCacheStore = create<CacheState>((set, get) => ({
  cache: memoryModule as MemoryLRU<string, any>,
  maxSize: initialBytes,
  clearCache: () => {
    const { cache } = get();
    cache.clear();
  },
  setMaxSize: (maxSize) => {
    const { cache } = get();
    cache.resize(maxSize);
    set({ maxSize });
  },
}));
