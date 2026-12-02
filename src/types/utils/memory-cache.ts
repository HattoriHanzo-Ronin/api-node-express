export type MemoryCacheMap<Value> = Map<string, Value | null>;

export type MemoryCacheValues<Value> = Map<string, MemoryCacheMap<Value>>;

export type MemoryCacheEntry<Value> = {
    size: number;
    values: MemoryCacheValues<Value>;
};

export type MemoryCacheEntries<Value> = Map<string, MemoryCacheEntry<Value>>;

export type MemoryCacheTimeouts = Map<string, NodeJS.Timeout>;
