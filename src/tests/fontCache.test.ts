import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Variant } from '../types';

class FakeRequest {
  result: unknown = undefined;
  error: unknown = null;
  onsuccess: (() => void) | null = null;
  onerror: (() => void) | null = null;
  onupgradeneeded: (() => void) | null = null;
  onblocked: (() => void) | null = null;
}

interface FakeIndexedDB {
  indexedDB: { open: (name: string) => FakeRequest };
  stores: Map<string, Map<string, unknown>>;
}

/** 最小内存版 IndexedDB，只实现字体缓存用到的 open / get / getAll / put / delete。 */
function createFakeIndexedDB(): FakeIndexedDB {
  const stores = new Map<string, Map<string, unknown>>();
  const dbNames = new Map<string, Set<string>>();
  return {
    stores,
    indexedDB: {
      open(name: string) {
        const req = new FakeRequest();
        queueMicrotask(() => {
          let storeNames = dbNames.get(name);
          const isNew = !storeNames;
          if (!storeNames) {
            storeNames = new Set<string>();
            dbNames.set(name, storeNames);
          }
          const db = {
            onversionchange: null as (() => void) | null,
            close() {},
            objectStoreNames: { contains: (s: string) => storeNames!.has(s) },
            createObjectStore(s: string) {
              storeNames!.add(s);
              if (!stores.has(s)) stores.set(s, new Map());
              return { createIndex() {} };
            },
            transaction() {
              const tx = {
                oncomplete: null as (() => void) | null,
                onerror: null as (() => void) | null,
                onabort: null as (() => void) | null,
                error: null as unknown,
                objectStore(s: string) {
                  const data = stores.get(s)!;
                  const makeReq = (fn: () => unknown) => {
                    const r = new FakeRequest();
                    queueMicrotask(() => {
                      r.result = fn();
                      r.onsuccess?.();
                    });
                    return r;
                  };
                  return {
                    get: (key: string) => makeReq(() => data.get(key)),
                    getAll: () => makeReq(() => [...data.values()]),
                    getAllKeys: () => makeReq(() => [...data.keys()]),
                    put: (value: { key: string }) =>
                      makeReq(() => {
                        data.set(value.key, value);
                        return value.key;
                      }),
                    delete: (key: string) =>
                      makeReq(() => {
                        data.delete(key);
                      }),
                  };
                },
              };
              setTimeout(() => tx.oncomplete?.(), 0);
              return tx;
            },
          };
          req.result = db;
          if (isNew) req.onupgradeneeded?.();
          req.onsuccess?.();
        });
        return req;
      },
    },
  };
}

function makeVariant(overrides: Partial<Variant> = {}): Variant {
  return {
    id: 'regular',
    weight: 400,
    style: 'normal',
    format: 'ttf',
    file: 'fonts/demo/regular.ttf',
    url: '',
    size: 4,
    sha256: 'sha-regular',
    variable: false,
    coverage: {} as Variant['coverage'],
    ...overrides,
  };
}

const bytes = new Uint8Array([1, 2, 3, 4]);
const g = globalThis as Record<string, unknown>;
const originalIndexedDB = g.indexedDB;

async function loadCacheModule() {
  vi.resetModules();
  return import('../lib/fontCache');
}

describe('字体缓存（IndexedDB）', () => {
  beforeEach(() => {
    const fake = createFakeIndexedDB();
    g.indexedDB = fake.indexedDB;
  });

  afterEach(() => {
    g.indexedDB = originalIndexedDB;
  });

  it('写入后可读取，不做定期过期清理', async () => {
    const cache = await loadCacheModule();
    const variant = makeVariant();
    await cache.putCachedFontBytes('demo', variant, bytes);
    expect(cache.fontCacheKey('demo', 'regular')).toBe('demo::regular');

    const hit = await cache.getCachedFontBytes('demo', 'regular', variant.sha256);
    expect(Array.from(hit ?? [])).toEqual([1, 2, 3, 4]);
  });

  it('sha256 变化（字体文件被替换）时旧缓存失效', async () => {
    const cache = await loadCacheModule();
    const variant = makeVariant();
    await cache.putCachedFontBytes('demo', variant, bytes);
    const hit = await cache.getCachedFontBytes('demo', 'regular', 'sha-new');
    expect(hit).toBeNull();
    // 旧记录已被删除
    const again = await cache.getCachedFontBytes('demo', 'regular', variant.sha256);
    expect(again).toBeNull();
  });

  it('按字体 ID 删除缓存时只删除该字体的全部变体', async () => {
    const cache = await loadCacheModule();
    await cache.putCachedFontBytes('a', makeVariant({ id: 'regular' }), bytes);
    await cache.putCachedFontBytes('a', makeVariant({ id: 'bold' }), bytes);
    await cache.putCachedFontBytes('b', makeVariant({ id: 'regular' }), bytes);
    await cache.deleteCachedFontsByFontId('a');
    expect(await cache.getCachedFontBytes('a', 'regular', 'sha-regular')).toBeNull();
    expect(await cache.getCachedFontBytes('a', 'bold', 'sha-regular')).toBeNull();
    expect(await cache.getCachedFontBytes('b', 'regular', 'sha-regular')).not.toBeNull();
  });

  it('按变体删除缓存时只删除该变体', async () => {
    const cache = await loadCacheModule();
    await cache.putCachedFontBytes('a', makeVariant({ id: 'regular' }), bytes);
    await cache.putCachedFontBytes('a', makeVariant({ id: 'bold' }), bytes);
    await cache.deleteCachedFontVariant('a', 'regular');
    expect(await cache.getCachedFontBytes('a', 'regular', 'sha-regular')).toBeNull();
    expect(await cache.getCachedFontBytes('a', 'bold', 'sha-regular')).not.toBeNull();
  });

  it('列出已有缓存的字体 ID 集合', async () => {
    const cache = await loadCacheModule();
    await cache.putCachedFontBytes('a', makeVariant({ id: 'regular' }), bytes);
    await cache.putCachedFontBytes('a', makeVariant({ id: 'bold' }), bytes);
    await cache.putCachedFontBytes('b', makeVariant({ id: 'regular' }), bytes);
    expect([...(await cache.listCachedFontIds())].sort()).toEqual(['a', 'b']);
    await cache.deleteCachedFontsByFontId('a');
    expect([...(await cache.listCachedFontIds())]).toEqual(['b']);
  });

  it('IndexedDB 不可用时静默降级，不抛错', async () => {
    g.indexedDB = undefined;
    const cache = await loadCacheModule();
    const variant = makeVariant();
    await expect(cache.putCachedFontBytes('demo', variant, bytes)).resolves.toBeUndefined();
    await expect(cache.getCachedFontBytes('demo', 'regular', variant.sha256)).resolves.toBeNull();
    await expect(cache.deleteCachedFontsByFontId('demo')).resolves.toBeUndefined();
    await expect(cache.deleteCachedFontVariant('demo', 'regular')).resolves.toBeUndefined();
    await expect(cache.listCachedFontIds()).resolves.toEqual(new Set());
  });
});
