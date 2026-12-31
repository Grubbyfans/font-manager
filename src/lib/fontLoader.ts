import type { FontEntry, Variant } from '../types';
import { readRepoFileBytes } from './github/content';
import type { RequestDeps } from './github/api';
import {
  deleteCachedFontVariant,
  deleteCachedFontsByFontId,
  getCachedFontBytes,
  putCachedFontBytes,
} from './fontCache';

/**
 * 动态 @font-face 加载器（私有仓库版）。
 * - 每款字体使用独立的 CSS font-family 名（jd-font-<id>），不会与系统字体混淆；
 * - 通过带授权的 GitHub API 按仓库路径读取字体字节，再以浏览器内存 Object URL 注册 FontFace；
 * - 只有真正需要渲染时才加载对应变体，避免一次性下载全部字体；
 * - 加载过的字体字节缓存到 IndexedDB（长期有效），再次访问优先读本地缓存，不再请求 GitHub；
 *   仅在管理后台删除字体/变体或替换字体文件时清理对应缓存；
 * - 并发上限 2，防止中文大字体同时加载占满带宽；
 * - 可变字体用 weight 范围描述符注册，浏览器自动把 font-weight 映射到 wght 轴。
 */
const MAX_CONCURRENT = 2;
let active = 0;
const waiters: Array<() => void> = [];
let loaderDeps: RequestDeps = {};

/** 允许在测试或自定义请求环境中注入请求依赖；默认使用当前会话令牌。 */
export function setFontLoaderDeps(deps: RequestDeps): void {
  loaderDeps = deps;
}

function acquire(): Promise<void> {
  if (active < MAX_CONCURRENT) {
    active += 1;
    return Promise.resolve();
  }
  return new Promise((resolve) => {
    waiters.push(() => {
      active += 1;
      resolve();
    });
  });
}

function release(): void {
  active -= 1;
  const next = waiters.shift();
  if (next) next();
}

const cache = new Map<string, Promise<FontFace>>();
const objectUrls = new Map<string, string>();

export function fontFamilyName(fontId: string): string {
  return `jd-font-${fontId}`;
}

export function variantKey(fontId: string, variantId: string): string {
  return `${fontId}::${variantId}`;
}

function createObjectUrl(bytes: Uint8Array): string {
  return URL.createObjectURL(new Blob([bytes as unknown as BlobPart]));
}

function revokeObjectUrl(key: string): void {
  const url = objectUrls.get(key);
  if (url) {
    URL.revokeObjectURL(url);
    objectUrls.delete(key);
  }
}

export function loadVariantFace(font: FontEntry, variant: Variant): Promise<FontFace> {
  const key = variantKey(font.id, variant.id);
  const existing = cache.get(key);
  if (existing) return existing;

  const promise = (async () => {
    // 优先读取 IndexedDB 中的本地缓存，命中时不再请求 GitHub。
    let bytes = await getCachedFontBytes(font.id, variant.id, variant.sha256);
    if (!bytes) {
      await acquire();
      let fetched: Uint8Array;
      try {
        fetched = await readRepoFileBytes(variant.file, loaderDeps);
      } finally {
        release();
      }
      bytes = fetched;
      // 写入缓存失败不影响本次预览，下次仍会回退到在线加载。
      await putCachedFontBytes(font.id, variant, fetched);
    }
    try {
      const url = createObjectUrl(bytes);
      objectUrls.set(key, url);
      const wght = variant.axes?.find((a) => a.tag === 'wght');
      const descriptors: FontFaceDescriptors = {
        style: variant.style,
        weight: variant.variable && wght ? `${wght.min} ${wght.max}` : String(variant.weight),
        display: 'swap',
      };
      const face = new FontFace(fontFamilyName(font.id), `url("${url}")`, descriptors);
      const loaded = await face.load();
      document.fonts.add(loaded);
      return loaded;
    } catch (err) {
      revokeObjectUrl(key);
      throw err;
    }
  })();

  cache.set(key, promise);
  promise.catch(() => {
    if (cache.get(key) === promise) cache.delete(key);
  });
  return promise;
}

/** 管理员替换字体文件后，丢弃旧的缓存与 Object URL 以便重新加载。 */
export function invalidateFontFaces(fontId: string): void {
  const prefix = `${fontId}::`;
  for (const key of [...cache.keys()]) {
    if (key.startsWith(prefix)) {
      cache.delete(key);
      revokeObjectUrl(key);
    }
  }
  // 同时删除 IndexedDB 中的持久缓存，避免继续使用被替换前的旧字体文件。
  void deleteCachedFontsByFontId(fontId);
}

/** 管理员删除单个变体后，丢弃该变体的内存缓存并清理其 IndexedDB 缓存。 */
export function invalidateVariantFace(fontId: string, variantId: string): void {
  const key = variantKey(fontId, variantId);
  if (cache.delete(key)) revokeObjectUrl(key);
  void deleteCachedFontVariant(fontId, variantId);
}

export function isVariantCached(fontId: string, variantId: string): boolean {
  return cache.has(variantKey(fontId, variantId));
}

/** 为「下载字体文件」按钮生成带授权读取的内存下载链接，调用方使用完应调用 revoke。 */
export async function variantDownloadUrl(variant: Variant): Promise<{ url: string; revoke: () => void }> {
  const bytes = await readRepoFileBytes(variant.file, loaderDeps);
  const url = createObjectUrl(bytes);
  return { url, revoke: () => URL.revokeObjectURL(url) };
}
