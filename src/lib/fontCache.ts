import type { Variant } from '../types';

/**
 * 在线预览字体缓存（IndexedDB）。
 * - 预览加载过的字体字节写入本地缓存，再次访问直接从本地读取，不再请求 GitHub；
 * - 不做定期过期清理：缓存长期保留，仅在管理后台删除字体/变体、替换字体文件时清理对应缓存；
 * - 缓存键为 fontId::variantId，并校验 manifest 中的 sha256，字体文件被替换后旧缓存自动失效；
 * - IndexedDB 不可用（隐私模式、被禁用、存储空间不足等）时静默降级，不影响在线预览。
 */
const DB_NAME = 'font-manager-font-cache';
const DB_VERSION = 1;
const STORE_NAME = 'fonts';

export interface CachedFontRecord {
  key: string;
  fontId: string;
  variantId: string;
  file: string;
  sha256: string;
  bytes: Uint8Array;
  cachedAt: number;
}

export function fontCacheKey(fontId: string, variantId: string): string {
  return `${fontId}::${variantId}`;
}

let dbPromise: Promise<IDBDatabase | null> | null = null;

function openDb(): Promise<IDBDatabase | null> {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise<IDBDatabase | null>((resolve) => {
    if (typeof indexedDB === 'undefined') {
      resolve(null);
      return;
    }
    let request: IDBOpenDBRequest;
    try {
      request = indexedDB.open(DB_NAME, DB_VERSION);
    } catch {
      dbPromise = null;
      resolve(null);
      return;
    }
    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains(STORE_NAME)) {
        db.createObjectStore(STORE_NAME, { keyPath: 'key' });
      }
    };
    request.onsuccess = () => {
      const db = request.result;
      db.onversionchange = () => {
        db.close();
        dbPromise = null;
      };
      resolve(db);
    };
    request.onerror = () => {
      dbPromise = null;
      resolve(null);
    };
    request.onblocked = () => {
      dbPromise = null;
      resolve(null);
    };
  });
  return dbPromise;
}

function transactionDone(tx: IDBTransaction): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error ?? new Error('IndexedDB 事务失败'));
    tx.onabort = () => reject(tx.error ?? new Error('IndexedDB 事务中止'));
  });
}

function readAll(db: IDBDatabase): Promise<CachedFontRecord[]> {
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, 'readonly');
    const request = tx.objectStore(STORE_NAME).getAll();
    request.onsuccess = () => resolve((request.result as CachedFontRecord[] | undefined) ?? []);
    request.onerror = () => reject(request.error ?? new Error('读取字体缓存失败'));
  });
}

function readOne(db: IDBDatabase, key: string): Promise<CachedFontRecord | null> {
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, 'readonly');
    const request = tx.objectStore(STORE_NAME).get(key);
    request.onsuccess = () => resolve((request.result as CachedFontRecord | undefined) ?? null);
    request.onerror = () => reject(request.error ?? new Error('读取字体缓存失败'));
  });
}

async function deleteKeys(db: IDBDatabase, keys: string[]): Promise<void> {
  if (keys.length === 0) return;
  const tx = db.transaction(STORE_NAME, 'readwrite');
  const store = tx.objectStore(STORE_NAME);
  for (const key of keys) store.delete(key);
  await transactionDone(tx);
}

/**
 * 读取缓存的字体字节。
 * 记录不存在或 sha256 与当前 manifest 不一致时返回 null，并顺手删除失效记录。
 */
export async function getCachedFontBytes(
  fontId: string,
  variantId: string,
  expectedSha256: string,
): Promise<Uint8Array | null> {
  const db = await openDb();
  if (!db) return null;
  let record: CachedFontRecord | null;
  try {
    record = await readOne(db, fontCacheKey(fontId, variantId));
  } catch {
    return null;
  }
  if (!record) return null;
  if (Boolean(expectedSha256) && record.sha256 !== expectedSha256) {
    try {
      await deleteKeys(db, [record.key]);
    } catch {
      // 删除失败不影响本次回退到在线加载
    }
    return null;
  }
  return record.bytes;
}

/** 写入缓存；写入失败（如存储空间不足）时静默忽略。 */
export async function putCachedFontBytes(fontId: string, variant: Variant, bytes: Uint8Array): Promise<void> {
  const db = await openDb();
  if (!db) return;
  const record: CachedFontRecord = {
    key: fontCacheKey(fontId, variant.id),
    fontId,
    variantId: variant.id,
    file: variant.file,
    sha256: variant.sha256,
    bytes,
    cachedAt: Date.now(),
  };
  try {
    const tx = db.transaction(STORE_NAME, 'readwrite');
    tx.objectStore(STORE_NAME).put(record);
    await transactionDone(tx);
  } catch {
    // 缓存写入失败不影响预览
  }
}

/** 删除单个变体的缓存。 */
export async function deleteCachedFontVariant(fontId: string, variantId: string): Promise<void> {
  const db = await openDb();
  if (!db) return;
  try {
    await deleteKeys(db, [fontCacheKey(fontId, variantId)]);
  } catch {
    // 忽略
  }
}

/** 删除某个字体（全部变体）的缓存，用于管理后台删除/替换字体后清理。 */
export async function deleteCachedFontsByFontId(fontId: string): Promise<void> {
  const db = await openDb();
  if (!db) return;
  try {
    const records = await readAll(db);
    await deleteKeys(
      db,
      records.filter((record) => record.fontId === fontId).map((record) => record.key),
    );
  } catch {
    // 忽略
  }
}

/** 列出已有缓存的字体 ID 集合（只读取 key，不加载字体字节），用于管理页显示缓存状态。 */
export async function listCachedFontIds(): Promise<Set<string>> {
  const db = await openDb();
  if (!db) return new Set();
  try {
    const keys = await new Promise<IDBValidKey[]>((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readonly');
      const request = tx.objectStore(STORE_NAME).getAllKeys();
      request.onsuccess = () => resolve(request.result ?? []);
      request.onerror = () => reject(request.error ?? new Error('读取字体缓存索引失败'));
    });
    const ids = new Set<string>();
    for (const key of keys) {
      if (typeof key !== 'string') continue;
      const index = key.indexOf('::');
      if (index > 0) ids.add(key.slice(0, index));
    }
    return ids;
  } catch {
    return new Set();
  }
}
