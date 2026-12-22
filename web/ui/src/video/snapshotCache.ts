const DEFAULT_MAX_ENTRIES = 16;

export interface CachedSnapshot {
  url: string;
  objectUrl: string;
  fetchedAt: number;
}

export interface SnapshotCacheOptions {
  maxEntries?: number | undefined;
  fetchFn?: typeof fetch | undefined;
  createObjectURL?: ((blob: Blob) => string) | undefined;
  revokeObjectURL?: ((url: string) => void) | undefined;
}

interface InflightEntry {
  promise: Promise<CachedSnapshot | null>;
}

function buildCacheBustedUrl(baseUrl: string, timestamp: number): string {
  return `${baseUrl}${baseUrl.includes('?') ? '&' : '?'}t=${timestamp}`;
}

export class SnapshotCache {
  private readonly maxEntries: number;
  private readonly fetchFn: typeof fetch;
  private readonly createObjectURL: (blob: Blob) => string;
  private readonly revokeObjectURL: (url: string) => void;
  private readonly entries = new Map<string, CachedSnapshot>();
  private readonly inflight = new Map<string, InflightEntry>();

  constructor(options: SnapshotCacheOptions = {}) {
    const rawMax = options.maxEntries;
    this.maxEntries =
      typeof rawMax === 'number' && Number.isFinite(rawMax) && rawMax >= 1
        ? Math.floor(rawMax)
        : DEFAULT_MAX_ENTRIES;
    this.fetchFn = options.fetchFn ?? ((input, init) => globalThis.fetch(input, init));
    this.createObjectURL = options.createObjectURL ?? ((blob) => URL.createObjectURL(blob));
    this.revokeObjectURL =
      options.revokeObjectURL ??
      ((url) => {
        if (typeof URL.revokeObjectURL === 'function') {
          URL.revokeObjectURL(url);
        }
      });
  }

  get(baseUrl: string): CachedSnapshot | null {
    const entry = this.entries.get(baseUrl);
    if (!entry) return null;
    this.entries.delete(baseUrl);
    this.entries.set(baseUrl, entry);
    return entry;
  }

  refresh(baseUrl: string, signal?: AbortSignal): Promise<CachedSnapshot | null> {
    const existing = this.inflight.get(baseUrl);
    if (existing) {
      return existing.promise;
    }
    const entry: InflightEntry = { promise: Promise.resolve(null) };
    this.inflight.set(baseUrl, entry);
    const promise = this.performRefresh(baseUrl, entry, signal).finally(() => {
      if (this.inflight.get(baseUrl) === entry) {
        this.inflight.delete(baseUrl);
      }
    });
    entry.promise = promise;
    return promise;
  }

  evict(baseUrl: string): void {
    this.inflight.delete(baseUrl);
    this.evictEntry(baseUrl);
  }

  clear(): void {
    this.inflight.clear();
    const urls = Array.from(this.entries.values(), (entry) => entry.objectUrl);
    this.entries.clear();
    for (const objectUrl of urls) {
      this.revokeObjectURL(objectUrl);
    }
  }

  size(): number {
    return this.entries.size;
  }

  private isCurrent(baseUrl: string, inflightEntry: InflightEntry): boolean {
    return this.inflight.get(baseUrl) === inflightEntry;
  }

  private async performRefresh(
    baseUrl: string,
    inflightEntry: InflightEntry,
    signal?: AbortSignal,
  ): Promise<CachedSnapshot | null> {
    try {
      const bustUrl = buildCacheBustedUrl(baseUrl, Date.now());
      const res = await (signal ? this.fetchFn(bustUrl, { signal }) : this.fetchFn(bustUrl));
      if (!this.isCurrent(baseUrl, inflightEntry)) {
        return null;
      }
      if (!res.ok) {
        return this.entries.get(baseUrl) ?? null;
      }
      const blob = await res.blob();
      if (!this.isCurrent(baseUrl, inflightEntry)) {
        return null;
      }
      if (blob.size <= 0) {
        return this.entries.get(baseUrl) ?? null;
      }

      const nextObjectUrl = this.createObjectURL(blob);
      if (!this.isCurrent(baseUrl, inflightEntry)) {
        this.revokeObjectURL(nextObjectUrl);
        return null;
      }

      const previous = this.entries.get(baseUrl);
      const next: CachedSnapshot = {
        url: baseUrl,
        objectUrl: nextObjectUrl,
        fetchedAt: Date.now(),
      };
      this.entries.delete(baseUrl);
      this.entries.set(baseUrl, next);
      this.enforceMaxEntries();

      if (previous && previous.objectUrl !== nextObjectUrl) {
        this.revokeObjectURL(previous.objectUrl);
      }
      return next;
    } catch {
      return this.isCurrent(baseUrl, inflightEntry) ? (this.entries.get(baseUrl) ?? null) : null;
    }
  }

  private evictEntry(baseUrl: string): void {
    const existing = this.entries.get(baseUrl);
    if (!existing) return;
    this.entries.delete(baseUrl);
    this.revokeObjectURL(existing.objectUrl);
  }

  private enforceMaxEntries(): void {
    while (this.entries.size > this.maxEntries) {
      const oldestKey = this.entries.keys().next().value;
      if (oldestKey === undefined) break;
      this.evictEntry(oldestKey);
    }
  }
}

export const defaultSnapshotCache = new SnapshotCache();

export function resetDefaultSnapshotCache(): void {
  defaultSnapshotCache.clear();
}
