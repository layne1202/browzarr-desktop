// Made by Gemini

type SizeCalculator<T> = (value: T) => number;

function defaultSizeCalculator<T>(value: T): number {
    if (value instanceof ArrayBuffer) {
        return value.byteLength;
    }
    if (ArrayBuffer.isView(value)) {
        return value.byteLength;
    }
    if (typeof value === 'object' && value !== null && 'data' in value) {
        const data = (value as any).data;
        if (ArrayBuffer.isView(data)) {
            return data.byteLength;
        }
    }
    // Fallback: use JSON.stringify
    try {
        return JSON.stringify(value).length;
    } catch {
        return 0;
    }
}

interface MemoryLRUOptions<T> {
    maxSize: number;
    sizeCalculator?: SizeCalculator<T>;
}

export class MemoryLRU<K, V> {
    private cache = new Map<K, V>();
    public totalSize = 0;
    private maxSize: number;
    private readonly sizeCalculator: SizeCalculator<V>;
    private sizes = new Map<K, number>();

    constructor(options: MemoryLRUOptions<V>) {
        this.maxSize = options.maxSize;
        this.sizeCalculator = options.sizeCalculator ?? defaultSizeCalculator;
    }

    get(key: K): V | undefined {
        const val = this.cache.get(key);
        if (val === undefined && !this.cache.has(key)) return undefined;
        // O(1) LRU bump using Map insertion order
        this.cache.delete(key);
        this.cache.set(key, val as V);
        return val;
    }

    set(key: K, value: V): void {
        const valueSize = this.sizeCalculator(value);

        if (this.cache.has(key)) {
            this.totalSize -= this.sizes.get(key) ?? 0;
            this.cache.delete(key);
        }

        this.cache.set(key, value);
        this.sizes.set(key, valueSize);
        this.totalSize += valueSize;

        // Evict least recently used until under maxSize (O(1) per eviction)
        while (this.totalSize > this.maxSize && this.cache.size > 0) {
            const oldestKey = this.cache.keys().next().value as K;
            const oldestSize = this.sizes.get(oldestKey) ?? 0;
            this.cache.delete(oldestKey);
            this.sizes.delete(oldestKey);
            this.totalSize -= oldestSize;
        }
    }

    resize(newSize: number): void {
        if (newSize < 0) {
            throw new Error("Cache size cannot be negative.");
        }
        this.maxSize = newSize;

        while (this.totalSize > this.maxSize && this.cache.size > 0) {
            const oldestKey = this.cache.keys().next().value as K;
            const oldestSize = this.sizes.get(oldestKey) ?? 0;
            this.cache.delete(oldestKey);
            this.sizes.delete(oldestKey);
            this.totalSize -= oldestSize;
        }
    }

    has(key: K): boolean {
        return this.cache.has(key);
    }

    delete(key: K): boolean {
        if (!this.cache.has(key)) return false;
        this.totalSize -= this.sizes.get(key) ?? 0;
        this.cache.delete(key);
        this.sizes.delete(key);
        return true;
    }

    clear(): void {
        this.cache.clear();
        this.sizes.clear();
        this.totalSize = 0;
    }

    get size(): number {
        return this.cache.size;
    }

    get volume(): number {
        return this.totalSize;
    }

    keys(): IterableIterator<K> {
        return this.cache.keys();
    }

    values(): IterableIterator<V> {
        return this.cache.values();
    }

    entries(): IterableIterator<[K, V]> {
        return this.cache.entries();
    }
}

export default MemoryLRU;