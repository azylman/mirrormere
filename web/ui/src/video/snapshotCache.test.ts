import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  SnapshotCache,
  defaultSnapshotCache,
  resetDefaultSnapshotCache,
  type SnapshotCacheOptions,
} from './snapshotCache';

function makeBlob(content = 'jpeg-bytes'): Blob {
  return new Blob([content], { type: 'image/jpeg' });
}

function makeOkResponse(content = 'jpeg-bytes'): Response {
  return new Response(content, { status: 200, headers: { 'Content-Type': 'image/jpeg' } });
}

function makeEmptyResponse(): Response {
  return new Response('', { status: 200, headers: { 'Content-Type': 'image/jpeg' } });
}

function makeDeferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function makeCache(overrides: SnapshotCacheOptions = {}) {
  let nextId = 0;
  const fetchFn = overrides.fetchFn ?? vi.fn<typeof fetch>();
  const createObjectURL =
    overrides.createObjectURL ?? vi.fn<(blob: Blob) => string>(() => `blob:snap-${++nextId}`);
  const revokeObjectURL = overrides.revokeObjectURL ?? vi.fn<(url: string) => void>();
  const cache = new SnapshotCache({
    ...overrides,
    fetchFn,
    createObjectURL,
    revokeObjectURL,
  });
  return { cache, fetchFn, createObjectURL, revokeObjectURL };
}

describe('SnapshotCache', () => {
  afterEach(() => {
    resetDefaultSnapshotCache();
    vi.restoreAllMocks();
  });

  it('fetches, caches, and returns hits with cache-busted URLs', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-21T12:00:00Z'));

    const fetchFn = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(makeOkResponse('frame-1'))
      .mockResolvedValueOnce(makeOkResponse('frame-2'));
    const { cache, createObjectURL, revokeObjectURL } = makeCache({ fetchFn });

    expect(cache.get('/cam/front/snapshot')).toBeNull();
    expect(cache.size()).toBe(0);

    const first = await cache.refresh('/cam/front/snapshot');
    expect(first).toEqual({
      url: '/cam/front/snapshot',
      objectUrl: 'blob:snap-1',
      fetchedAt: Date.now(),
    });
    expect(fetchFn).toHaveBeenNthCalledWith(1, `/cam/front/snapshot?t=${Date.now()}`);
    expect(cache.get('/cam/front/snapshot')).toBe(first);
    expect(cache.size()).toBe(1);

    const controller = new AbortController();
    const withQuery = await cache.refresh('/cam/side/snapshot?quality=high', controller.signal);
    expect(withQuery?.objectUrl).toBe('blob:snap-2');
    expect(fetchFn).toHaveBeenNthCalledWith(
      2,
      `/cam/side/snapshot?quality=high&t=${Date.now()}`,
      { signal: controller.signal },
    );
    expect(createObjectURL).toHaveBeenCalledTimes(2);
    expect(revokeObjectURL).not.toHaveBeenCalled();
  });

  it('double-buffers updates by storing the new snapshot before revoking the old objectUrl', async () => {
    const fetchFn = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(makeOkResponse('frame-1'))
      .mockResolvedValueOnce(makeOkResponse('frame-2'));

    let cachedDuringRevoke: string | null = null;
    const revokeObjectURL = vi.fn<(url: string) => void>(() => {
      cachedDuringRevoke = cache.get('/cam/front/snapshot')?.objectUrl ?? null;
    });
    const { cache } = makeCache({ fetchFn, revokeObjectURL });

    const first = await cache.refresh('/cam/front/snapshot');
    const second = await cache.refresh('/cam/front/snapshot');

    expect(first?.objectUrl).toBe('blob:snap-1');
    expect(second?.objectUrl).toBe('blob:snap-2');
    expect(revokeObjectURL).toHaveBeenCalledTimes(1);
    expect(revokeObjectURL).toHaveBeenCalledWith('blob:snap-1');
    expect(cachedDuringRevoke).toBe('blob:snap-2');
    expect(cache.size()).toBe(1);
  });

  it('preserves last-good frame on HTTP 500, network error, abort, empty blob, and createObjectURL error', async () => {
    const fetchFn = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(makeOkResponse('good-frame'))
      .mockResolvedValueOnce(new Response('boom', { status: 500 }))
      .mockRejectedValueOnce(new TypeError('network down'))
      .mockRejectedValueOnce(new DOMException('aborted', 'AbortError'))
      .mockResolvedValueOnce(makeEmptyResponse())
      .mockResolvedValueOnce(makeOkResponse('throws-on-url'));

    let urlCalls = 0;
    const createObjectURL = vi.fn<(blob: Blob) => string>(() => {
      urlCalls += 1;
      if (urlCalls === 2) {
        throw new Error('object url failed');
      }
      return `blob:snap-${urlCalls}`;
    });

    const { cache, revokeObjectURL } = makeCache({ fetchFn, createObjectURL });

    const good = await cache.refresh('/cam/back/snapshot');
    expect(good?.objectUrl).toBe('blob:snap-1');

    expect(await cache.refresh('/cam/back/snapshot')).toBe(good);
    expect(await cache.refresh('/cam/back/snapshot')).toBe(good);
    expect(await cache.refresh('/cam/back/snapshot')).toBe(good);
    expect(await cache.refresh('/cam/back/snapshot')).toBe(good);
    expect(await cache.refresh('/cam/back/snapshot')).toBe(good);

    expect(cache.get('/cam/back/snapshot')).toBe(good);
    expect(revokeObjectURL).not.toHaveBeenCalled();
  });

  it('returns null on failed initial fetch when nothing is cached', async () => {
    const fetchFn = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(new Response('error', { status: 503 }))
      .mockResolvedValueOnce(makeEmptyResponse())
      .mockRejectedValueOnce(new Error('offline'));
    const { cache, createObjectURL, revokeObjectURL } = makeCache({ fetchFn });

    expect(await cache.refresh('/cam/cold')).toBeNull();
    expect(await cache.refresh('/cam/cold')).toBeNull();
    expect(await cache.refresh('/cam/cold')).toBeNull();
    expect(cache.size()).toBe(0);
    expect(createObjectURL).not.toHaveBeenCalled();
    expect(revokeObjectURL).not.toHaveBeenCalled();
  });

  it('deduplicates concurrent in-flight refreshes for the same baseUrl', async () => {
    const deferred = makeDeferred<Response>();
    const fetchFn = vi.fn<typeof fetch>().mockReturnValueOnce(deferred.promise);
    const { cache, createObjectURL } = makeCache({ fetchFn });

    const p1 = cache.refresh('/cam/driveway');
    const p2 = cache.refresh('/cam/driveway');
    expect(fetchFn).toHaveBeenCalledTimes(1);

    deferred.resolve(makeOkResponse('shared-frame'));
    const [r1, r2] = await Promise.all([p1, p2]);

    expect(r1).toBe(r2);
    expect(r1?.objectUrl).toBe('blob:snap-1');
    expect(createObjectURL).toHaveBeenCalledTimes(1);
    expect(cache.size()).toBe(1);
  });

  it('evicts the least-recently-used entry and revokes its objectUrl when exceeding maxEntries', async () => {
    const fetchFn = vi.fn<typeof fetch>().mockImplementation(async () => makeOkResponse());
    const { cache, revokeObjectURL } = makeCache({ maxEntries: 2, fetchFn });

    await cache.refresh('/cam/1');
    await cache.refresh('/cam/2');
    // Touch /cam/1 so /cam/2 becomes the least recently used entry.
    expect(cache.get('/cam/1')?.objectUrl).toBe('blob:snap-1');

    await cache.refresh('/cam/3');

    expect(cache.size()).toBe(2);
    expect(cache.get('/cam/2')).toBeNull();
    expect(cache.get('/cam/1')?.objectUrl).toBe('blob:snap-1');
    expect(cache.get('/cam/3')?.objectUrl).toBe('blob:snap-3');
    expect(revokeObjectURL).toHaveBeenCalledTimes(1);
    expect(revokeObjectURL).toHaveBeenCalledWith('blob:snap-2');
  });

  it('revokes objectUrls on evict() and clear(), including cancelling in-flight refreshes', async () => {
    const deferredEvict = makeDeferred<Response>();
    const deferredClear = makeDeferred<Response>();
    const fetchFn = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(makeOkResponse('a'))
      .mockResolvedValueOnce(makeOkResponse('b'))
      .mockReturnValueOnce(deferredEvict.promise)
      .mockReturnValueOnce(deferredClear.promise);

    const { cache, revokeObjectURL } = makeCache({ fetchFn });

    await cache.refresh('/cam/a');
    await cache.refresh('/cam/b');
    expect(cache.size()).toBe(2);

    cache.evict('/cam/missing');
    cache.evict('/cam/a');
    expect(cache.size()).toBe(1);
    expect(cache.get('/cam/a')).toBeNull();
    expect(revokeObjectURL).toHaveBeenCalledWith('blob:snap-1');

    const pendingEvict = cache.refresh('/cam/evict-inflight');
    cache.evict('/cam/evict-inflight');
    deferredEvict.resolve(makeOkResponse('late-evicted'));
    expect(await pendingEvict).toBeNull();
    expect(cache.get('/cam/evict-inflight')).toBeNull();

    const pendingClear = cache.refresh('/cam/clear-inflight');
    cache.clear();
    expect(cache.size()).toBe(0);
    expect(revokeObjectURL).toHaveBeenCalledWith('blob:snap-2');

    deferredClear.resolve(makeOkResponse('late-cleared'));
    expect(await pendingClear).toBeNull();
    expect(cache.size()).toBe(0);
  });

  it('revokes objectUrl if evicted after blob read while createObjectURL runs', async () => {
    const deferredBlob = makeDeferred<Blob>();
    const fakeResponse = {
      ok: true,
      blob: () => deferredBlob.promise,
    } as unknown as Response;
    const fetchFn = vi.fn<typeof fetch>().mockResolvedValueOnce(fakeResponse);

    const holder: { cache?: SnapshotCache } = {};
    const revokeObjectURL = vi.fn<(url: string) => void>();
    const createObjectURL = vi.fn<(blob: Blob) => string>(() => {
      holder.cache?.evict('/cam/race');
      return 'blob:race-1';
    });
    const cache = new SnapshotCache({ fetchFn, createObjectURL, revokeObjectURL });
    holder.cache = cache;

    const pending = cache.refresh('/cam/race');
    deferredBlob.resolve(makeBlob('race-bytes'));

    expect(await pending).toBeNull();
    expect(cache.size()).toBe(0);
    expect(revokeObjectURL).toHaveBeenCalledWith('blob:race-1');
  });

  it('falls back to default maxEntries of 16 for invalid values', async () => {
    const fetchFn = vi.fn<typeof fetch>().mockImplementation(async () => makeOkResponse());
    const { cache } = makeCache({ maxEntries: 0, fetchFn });

    for (let i = 0; i < 17; i += 1) {
      await cache.refresh(`/cam/${i}`);
    }
    expect(cache.size()).toBe(16);
    expect(cache.get('/cam/0')).toBeNull();
    expect(cache.get('/cam/16')).not.toBeNull();
  });

  it('supports defaultSnapshotCache and resetDefaultSnapshotCache()', async () => {
    const stubFetch = vi.fn<typeof fetch>().mockResolvedValueOnce(makeOkResponse('singleton'));
    const createSpy = vi.fn<(blob: Blob) => string>(() => 'blob:default-1');
    const revokeSpy = vi.fn<(url: string) => void>();
    vi.stubGlobal('fetch', stubFetch);
    const originalCreate = URL.createObjectURL;
    const originalRevoke = URL.revokeObjectURL;
    URL.createObjectURL = createSpy;
    URL.revokeObjectURL = revokeSpy;

    try {
      const snap = await defaultSnapshotCache.refresh('/cam/default');
      expect(snap?.objectUrl).toBe('blob:default-1');
      expect(defaultSnapshotCache.size()).toBe(1);

      resetDefaultSnapshotCache();
      expect(defaultSnapshotCache.size()).toBe(0);
      expect(revokeSpy).toHaveBeenCalledWith('blob:default-1');
    } finally {
      URL.createObjectURL = originalCreate;
      URL.revokeObjectURL = originalRevoke;
    }
  });
});
