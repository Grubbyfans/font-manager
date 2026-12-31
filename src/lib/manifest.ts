import type {
  Category,
  CoverageGroupKey,
  CoverageSources,
  CoverageVerification,
  FontEntry,
  LicensesIndex,
  Manifest,
  ReadingProfile,
} from '../types';
import { CATEGORIES, COVERAGE_GROUPS, COVERAGE_LABELS } from '../types';
import { readRepoFileBytes, readRepoFileText, readRepoJson } from './github/content';
import type { RequestDeps } from './github/api';

export class ManifestLoadError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ManifestLoadError';
  }
}

/** 所有目录数据均通过带授权的 GitHub API 读取，不使用匿名公开 Raw 地址。 */
async function loadJson<T>(path: string, deps: RequestDeps = {}): Promise<T> {
  try {
    return await readRepoJson<T>(path, deps);
  } catch (e) {
    throw new ManifestLoadError(`${path} 加载失败：${(e as Error).message}`);
  }
}

export async function loadManifest(deps: RequestDeps = {}): Promise<Manifest> {
  const manifest = await loadJson<Manifest>('manifest.json', deps);
  if (!manifest || !Array.isArray(manifest.fonts)) {
    throw new ManifestLoadError('manifest.json 结构异常：缺少 fonts 数组');
  }
  return manifest;
}

export async function loadLicensesIndex(deps: RequestDeps = {}): Promise<LicensesIndex> {
  return loadJson<LicensesIndex>('licenses/licenses.json', deps);
}

export async function loadSchema(deps: RequestDeps = {}): Promise<Record<string, unknown>> {
  return loadJson<Record<string, unknown>>('manifest.schema.json', deps);
}

export async function loadReadingProfile(deps: RequestDeps = {}): Promise<ReadingProfile> {
  return loadJson<ReadingProfile>('coverage/reading-v1.json', deps);
}

export async function loadCoverageSources(deps: RequestDeps = {}): Promise<CoverageSources> {
  return loadJson<CoverageSources>('coverage/sources.json', deps);
}

export async function loadCoverageVerification(deps: RequestDeps = {}): Promise<CoverageVerification> {
  return loadJson<CoverageVerification>('coverage/verification.json', deps);
}

export async function fetchRawText(path: string, deps: RequestDeps = {}): Promise<string> {
  return readRepoFileText(path, deps);
}

export async function fetchRawBytes(path: string, deps: RequestDeps = {}): Promise<Uint8Array> {
  return readRepoFileBytes(path, deps);
}

export interface CatalogStats {
  familyCount: number;
  fileCount: number;
  variableCount: number;
  totalBytes: number;
  categoryCounts: Record<Category, number>;
  categoryBytes: Record<Category, number>;
  licenseCounts: Record<string, number>;
  lastUpdated: string;
  catalogVersion: number;
}

export function computeStats(manifest: Manifest): CatalogStats {
  const categoryCounts: Record<Category, number> = { chinese: 0, english: 0, mono: 0 };
  const categoryBytes: Record<Category, number> = { chinese: 0, english: 0, mono: 0 };
  const licenseCounts: Record<string, number> = {};
  let fileCount = 0;
  let variableCount = 0;
  let totalBytes = 0;
  for (const font of manifest.fonts) {
    if (font.category in categoryCounts) categoryCounts[font.category] += 1;
    licenseCounts[font.license?.name ?? '未知'] = (licenseCounts[font.license?.name ?? '未知'] ?? 0) + 1;
    for (const v of font.variants) {
      fileCount += 1;
      if (v.variable) variableCount += 1;
      totalBytes += v.size;
      if (font.category in categoryBytes) categoryBytes[font.category] += v.size;
    }
  }
  return {
    familyCount: manifest.fonts.length,
    fileCount,
    variableCount,
    totalBytes,
    categoryCounts,
    categoryBytes,
    licenseCounts,
    lastUpdated: manifest.updatedAt,
    catalogVersion: manifest.catalogVersion,
  };
}

export function findFont(manifest: Manifest, id: string): FontEntry | undefined {
  return manifest.fonts.find((f) => f.id === id);
}

export function filterFonts(
  manifest: Manifest,
  opts: { query?: string; category?: Category | 'all'; coverage?: CoverageGroupKey[] },
): FontEntry[] {
  const q = (opts.query ?? '').trim().toLowerCase();
  const category = opts.category ?? 'all';
  const required = opts.coverage ?? [];
  return manifest.fonts.filter((font) => {
    if (category !== 'all' && font.category !== category) return false;
    if (required.length && !required.every((key) => Boolean(font.coverage?.[key]))) return false;
    if (!q) return true;
    const coverageText = COVERAGE_GROUPS.filter((key) => font.coverage?.[key])
      .map((key) => `${COVERAGE_LABELS[key]} ${key}`)
      .join(' ');
    const haystack = [font.id, font.family, font.displayName, font.description, font.author, font.license?.name, coverageText]
      .join(' ')
      .toLowerCase();
    return haystack.includes(q);
  });
}

export function sortFonts(fonts: FontEntry[], sort: 'default' | 'name' | 'size' | 'variants'): FontEntry[] {
  const list = [...fonts];
  if (sort === 'name') {
    list.sort((a, b) => a.displayName.localeCompare(b.displayName, 'zh-Hans-CN'));
  } else if (sort === 'size') {
    list.sort(
      (a, b) =>
        b.variants.reduce((s, v) => s + v.size, 0) - a.variants.reduce((s, v) => s + v.size, 0),
    );
  } else if (sort === 'variants') {
    list.sort((a, b) => b.variants.length - a.variants.length);
  }
  return list;
}

export const CATEGORY_ORDER = CATEGORIES;

/** 首页推荐字体：精选覆盖中文 / 英文 / 等宽的经典阅读字体，缺省时自动回退到目录前几个。 */
export const FEATURED_IDS = [
  'noto-serif-sc',
  'lxgw-wenkai',
  'literata',
  'source-serif-4',
  'eb-garamond',
  'jetbrains-mono',
];

export function featuredFonts(manifest: Manifest): FontEntry[] {
  const picked = FEATURED_IDS.map((id) => manifest.fonts.find((f) => f.id === id)).filter(
    (f): f is FontEntry => Boolean(f),
  );
  if (picked.length >= 6) return picked.slice(0, 6);
  const rest = manifest.fonts.filter((f) => !picked.includes(f));
  return [...picked, ...rest].slice(0, 6);
}

export function recentFonts(manifest: Manifest, count = 4): FontEntry[] {
  return manifest.fonts.slice(-count).reverse();
}
