import {
  COVERAGE_GROUPS,
  type Coverage,
  type CoverageGroupKey,
  type CoverageSourceDocument,
  type CoverageSourceFont,
  type CoverageSources,
  type CoverageVerification,
  type FamilyCoverageReport,
  type Manifest,
  type ReadingProfile,
  type VariantCoverageReport,
} from '../types';

function isoNow(date: Date): string {
  return date.toISOString().replace(/\.\d{3}Z$/, 'Z');
}

/**
 * 语言覆盖基准（coverage/reading-v1.json）的浏览器端计算与核验报告生成。
 * 规则与 scripts/font_coverage.py、scripts/generate_coverage.py 完全一致：
 * - 变体 coverage：各分组字符是否全部被字体 cmap 覆盖；
 * - 家族 coverage：全部变体 coverage 的布尔交集；
 * - verification.json：按 manifest 字体顺序记录每个变体的 coverage、cjk 字符数与缺失字符前 30 个；
 * - sources.json：字体 ID 集合必须与 manifest 一致，每项需有 documents 与 review。
 */

export class CoverageError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'CoverageError';
  }
}

export interface CoverageState {
  profile: ReadingProfile;
  sources: CoverageSources;
  verification: CoverageVerification;
}

const SHA256_RE = /^[0-9a-f]{64}$/;
const HTTPS_RE = /^https:\/\/\S+$/;

export function cloneCoverage(coverage: Coverage): Coverage {
  return {
    profile: coverage.profile,
    latin: coverage.latin,
    latinExtended: coverage.latinExtended,
    englishPunctuation: coverage.englishPunctuation,
    chineseSimplified: coverage.chineseSimplified,
    chineseTraditional: coverage.chineseTraditional,
    chinesePunctuation: coverage.chinesePunctuation,
    cjk: coverage.cjk,
  };
}

export function coverageEquals(a: Coverage | undefined | null, b: Coverage | undefined | null): boolean {
  if (!a || !b) return false;
  if (a.profile !== b.profile) return false;
  return COVERAGE_GROUPS.every((key) => Boolean(a[key]) === Boolean(b[key]));
}

/** 按固定阅读基准判断字体 cmap 是否完整覆盖各字符分组。 */
export function coverageFromCmap(cmap: Set<number>, profile: ReadingProfile): Coverage {
  const coverage = { profile: profile.profile } as Coverage;
  for (const key of COVERAGE_GROUPS) {
    const chars = profile.groups[key] ?? '';
    let complete = true;
    for (const ch of chars) {
      if (!cmap.has(ch.codePointAt(0)!)) {
        complete = false;
        break;
      }
    }
    coverage[key] = complete;
  }
  return coverage;
}

function groupCodes(profile: ReadingProfile, key: CoverageGroupKey): number[] {
  return Array.from(profile.groups[key] ?? '', (ch) => ch.codePointAt(0)!);
}

/** 计算单个变体的完整覆盖报告（与 font_coverage.py variant_report 一致）。 */
export function variantCoverageReport(
  variantId: string,
  sha256: string,
  cmap: Set<number>,
  profile: ReadingProfile,
): VariantCoverageReport {
  const coverage = coverageFromCmap(cmap, profile);
  const cjkCodes = groupCodes(profile, 'cjk');
  let cjkUnifiedCount = 0;
  for (const cp of cjkCodes) {
    if (cmap.has(cp)) cjkUnifiedCount += 1;
  }
  const missing: Partial<Record<CoverageGroupKey, string>> = {};
  for (const key of COVERAGE_GROUPS) {
    if (coverage[key]) continue;
    const missingCodes = groupCodes(profile, key)
      .filter((cp) => !cmap.has(cp))
      .sort((a, b) => a - b)
      .slice(0, 30);
    missing[key] = missingCodes.map((cp) => String.fromCodePoint(cp)).join('');
  }
  return { id: variantId, sha256, coverage, cjkUnifiedCount, missing };
}

/** 家族覆盖能力为全部变体 coverage 的布尔交集。 */
export function familyCoverage(variants: Array<{ coverage: Coverage }>, profile: ReadingProfile): Coverage {
  const coverage = { profile: profile.profile } as Coverage;
  for (const key of COVERAGE_GROUPS) {
    coverage[key] = variants.length > 0 && variants.every((v) => Boolean(v.coverage?.[key]));
  }
  return coverage;
}

/**
 * 基于当前 manifest 重建 coverage/verification.json。
 * - newReports 以 `${fontId}\u0000${variantId}` 为键，存放本次新增 / 替换字体文件时根据真实 cmap 计算的新报告；
 * - 其余未变化变体按 SHA-256 从旧报告中复用（保留 cjkUnifiedCount 与 missing），并同步新的变体 ID。
 */
export function rebuildVerification(
  manifest: Manifest,
  state: CoverageState,
  newReports: Map<string, VariantCoverageReport> = new Map(),
): CoverageVerification {
  const profile = state.profile;
  const oldBySha = new Map<string, VariantCoverageReport>();
  for (const font of state.verification?.fonts ?? []) {
    for (const variant of font.variants ?? []) {
      if (variant.sha256) oldBySha.set(variant.sha256, variant);
    }
  }
  const fonts: FamilyCoverageReport[] = [];
  for (const font of manifest.fonts) {
    const variants: VariantCoverageReport[] = [];
    for (const variant of font.variants) {
      const fresh = newReports.get(`${font.id}\u0000${variant.id}`);
      if (fresh) {
        variants.push({
          id: variant.id,
          sha256: variant.sha256,
          coverage: cloneCoverage(fresh.coverage),
          cjkUnifiedCount: fresh.cjkUnifiedCount,
          missing: { ...fresh.missing },
        });
        continue;
      }
      const previous = oldBySha.get(variant.sha256);
      if (!previous) {
        throw new CoverageError(
          `缺少变体 ${font.id}/${variant.id} 的既有字符覆盖报告，请刷新仓库状态后重试`,
        );
      }
      variants.push({
        id: variant.id,
        sha256: variant.sha256,
        coverage: cloneCoverage(previous.coverage),
        cjkUnifiedCount: previous.cjkUnifiedCount,
        missing: { ...previous.missing },
      });
    }
    fonts.push({
      id: font.id,
      category: font.category,
      coverage: cloneCoverage(familyCoverage(variants, profile)),
      variants,
    });
  }
  return { profile: profile.profile, catalogVersion: manifest.catalogVersion, fonts };
}

export function verificationText(report: CoverageVerification): string {
  return `${JSON.stringify(report, null, 2)}\n`;
}

/** 校验一条官方核验来源记录；返回错误列表。 */
export function validateSourceEntry(entry: CoverageSourceFont): string[] {
  const errs: string[] = [];
  if (!entry.officialSource || !HTTPS_RE.test(entry.officialSource)) {
    errs.push('官方核验来源地址必须是 https:// 开头的有效地址');
  }
  if (!Array.isArray(entry.documents) || entry.documents.length === 0) {
    errs.push('至少需要一条核验文档记录（文档地址 + SHA-256）');
  } else {
    entry.documents.forEach((doc, idx) => {
      if (!doc.url || !HTTPS_RE.test(doc.url)) {
        errs.push(`第 ${idx + 1} 条核验文档地址必须是 https:// 开头的有效地址`);
      }
      if (!SHA256_RE.test(doc.sha256 ?? '')) {
        errs.push(`第 ${idx + 1} 条核验文档 SHA-256 必须是 64 位小写十六进制`);
      }
    });
  }
  if (!entry.review || entry.review.trim().length < 10) {
    errs.push('官方核验说明至少 10 个字符');
  }
  return errs;
}

export function makeSourceEntry(input: {
  id: string;
  officialSource: string;
  documents: CoverageSourceDocument[];
  review: string;
}): CoverageSourceFont {
  return {
    id: input.id,
    officialSource: input.officialSource.trim(),
    documents: input.documents.map((d) => ({ url: d.url.trim(), sha256: d.sha256.trim().toLowerCase() })),
    review: input.review.trim(),
  };
}

export function sourcesText(sources: CoverageSources): string {
  return `${JSON.stringify(sources, null, 2)}\n`;
}

/**
 * 根据 manifest 更新 coverage/sources.json：
 * - 移除已删除字体的条目；
 * - 写入新增 / 修改的条目（additions）；
 * - 保持字体顺序与 manifest 一致；内容变化时更新 checkedAt。
 */
export function rebuildSources(
  manifest: Manifest,
  state: CoverageState,
  additions: Map<string, CoverageSourceFont> = new Map(),
  now: Date = new Date(),
): { sources: CoverageSources; changed: boolean } {
  const previous = state.sources;
  const oldById = new Map<string, CoverageSourceFont>();
  for (const entry of previous?.fonts ?? []) {
    if (entry && typeof entry.id === 'string') oldById.set(entry.id, entry);
  }
  const fonts: CoverageSourceFont[] = [];
  for (const font of manifest.fonts) {
    const fresh = additions.get(font.id);
    if (fresh) {
      fonts.push({
        id: font.id,
        officialSource: fresh.officialSource,
        documents: fresh.documents.map((d) => ({ url: d.url, sha256: d.sha256 })),
        review: fresh.review,
      });
      continue;
    }
    const old = oldById.get(font.id);
    if (!old) {
      throw new CoverageError(`缺少字体 ${font.id} 的官方核验来源记录，请刷新仓库状态后重试`);
    }
    fonts.push({
      id: old.id,
      officialSource: old.officialSource,
      documents: (old.documents ?? []).map((d) => ({ url: d.url, sha256: d.sha256 })),
      review: old.review,
    });
  }
  const changed =
    !previous ||
    previous.profile !== state.profile.profile ||
    previous.fonts?.length !== fonts.length ||
    JSON.stringify(fonts) !== JSON.stringify(previous.fonts ?? []);
  const sources: CoverageSources = {
    profile: state.profile.profile,
    checkedAt: changed ? isoNow(now) : previous.checkedAt,
    fonts,
  };
  return { sources, changed };
}

/** 统计通过某一覆盖分组能力的字体家族数量（用于后台总览）。 */
export function coverageCounts(manifest: Manifest, key: CoverageGroupKey): number {
  return manifest.fonts.filter((f) => Boolean(f.coverage?.[key])).length;
}

/** 返回字体覆盖能力中为 true 的分组标签键（按固定顺序）。 */
export function coveredGroups(coverage: Coverage | undefined | null): CoverageGroupKey[] {
  if (!coverage) return [];
  return COVERAGE_GROUPS.filter((key) => Boolean(coverage[key]));
}
