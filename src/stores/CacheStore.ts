import { create } from "zustand";
import MemoryLRU from "../lib/MemoryLRU";

type CacheState = {
  cache: MemoryLRU<string, any>;
  maxSize: number;
  clearCache: () => void;
  setMaxSize: (maxSize: number) => void;
}

const memoryModule = new MemoryLRU({ maxSize: 512 * 1024 * 1024 }) // 512 MB for smooth multi-file 3D volume playback

export const useCacheStore = create<CacheState>((set, get) => ({
  cache: memoryModule as MemoryLRU<string, any>,  // 512 MB
  maxSize: 512 * 1024 * 1024,
  // Cache operations
  clearCache: () => {
    const { cache } = get()
    cache.clear()
  },
  setMaxSize: (maxSize) => {
    const { cache } = get()
    cache.resize(maxSize)
    set({ maxSize })
  }
}))