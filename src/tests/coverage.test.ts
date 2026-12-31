import { describe, expect, it } from 'vitest';
import {
  CoverageError,
  coverageCounts,
  coverageFromCmap,
  coveredGroups,
  familyCoverage,
  makeSourceEntry,
  rebuildSources,
  rebuildVerification,
  validateSourceEntry,
  variantCoverageReport,
  type CoverageState,
} from '../lib/coverage';
import type { Coverage, Manifest, ReadingProfile } from '../types';

const PROFILE: ReadingProfile = {
  profile: 'jingdu-reading-v1',
  groups: {
    latin: 'AB',
    latinExtended: 'Ä',
    englishPunctuation: '!',
    chineseSimplified: '你好',
    chineseTraditional: '妳',
    chinesePunctuation: '，',
    cjk: '你好妳',
  },
};

function cmapOf(text: string): Set<number> {
  return new Set([...text].map((c) => c.codePointAt(0)!));
}

const ALL_FALSE: Coverage = {
  profile: 'jingdu-reading-v1',
  latin: false,
  latinExtended: false,
  englishPunctuation: false,
  chineseSimplified: false,
  chineseTraditional: false,
  chinesePunctuation: false,
  cjk: false,
};

describe('coverage 计算与核验报告', () => {
  it('coverageFromCmap 仅在分组字符全部被 cmap 覆盖时为 true', () => {
    const cov = coverageFromCmap(cmapOf('ABÄ你好!'), PROFILE);
    expect(cov.latin).toBe(true);
    expect(cov.latinExtended).toBe(true);
    expect(cov.englishPunctuation).toBe(true);
    expect(cov.chineseSimplified).toBe(true);
    expect(cov.chineseTraditional).toBe(false);
    expect(cov.chinesePunctuation).toBe(false);
    expect(cov.cjk).toBe(false);
  });

  it('variantCoverageReport 统计 cjk 字符数并按码点排序记录缺失字符（最多 30 个）', () => {
    const report = variantCoverageReport('regular', 'a'.repeat(64), cmapOf('AB你'), PROFILE);
    expect(report.cjkUnifiedCount).toBe(1);
    expect(report.missing.latin).toBeUndefined();
    expect(report.missing.chineseSimplified).toBe('好');
    expect(report.missing.cjk).toBe('好妳');
    expect(report.missing.chineseTraditional).toBe('妳');
  });

  it('familyCoverage 取全部变体 coverage 的交集', () => {
    const a = coverageFromCmap(cmapOf('ABÄ'), PROFILE);
    const b = coverageFromCmap(cmapOf('AB'), PROFILE);
    const fam = familyCoverage([{ coverage: a }, { coverage: b }], PROFILE);
    expect(fam.latin).toBe(true);
    expect(fam.latinExtended).toBe(false);
    expect(fam.cjk).toBe(false);
  });

  it('rebuildVerification 复用未变化变体的旧报告，并为新变体写入新报告', () => {
    const manifest: Manifest = {
      schemaVersion: 1,
      catalogVersion: 4,
      updatedAt: '2026-12-30T00:00:00Z',
      repository: 'https://github.com/Grubbyfans/fronts',
      rawBaseUrl: 'https://raw.githubusercontent.com/Grubbyfans/fronts/main/',
      fonts: [
        {
          id: 'f1',
          family: 'F1',
          displayName: 'F1',
          category: 'chinese',
          description: 'd',
          author: 'a',
          sourceUrl: 'https://example.com',
          originalDownloadUrl: 'https://example.com/r',
          license: { name: 'OFL-1.1', url: 'https://example.com', file: 'licenses/OFL/f1-OFL.txt', redistributable: true, evidence: 'evidence text' },
          preview: { latin: 'AB' },
          coverage: ALL_FALSE,
          variants: [
            { id: 'regular', weight: 400, style: 'normal', format: 'ttf', file: 'fonts/chinese/f1/F1-Regular.ttf', url: 'https://raw.githubusercontent.com/Grubbyfans/fronts/main/fonts/chinese/f1/F1-Regular.ttf', size: 10, sha256: '1'.repeat(64), variable: false, coverage: ALL_FALSE },
            { id: 'bold', weight: 700, style: 'normal', format: 'ttf', file: 'fonts/chinese/f1/F1-Bold.ttf', url: 'https://raw.githubusercontent.com/Grubbyfans/fronts/main/fonts/chinese/f1/F1-Bold.ttf', size: 10, sha256: '2'.repeat(64), variable: false, coverage: ALL_FALSE },
          ],
        },
      ],
    };
    const oldReport = variantCoverageReport('regular', '1'.repeat(64), cmapOf('AB'), PROFILE);
    const state: CoverageState = {
      profile: PROFILE,
      sources: { profile: PROFILE.profile, checkedAt: '2026-12-30T00:00:00Z', fonts: [] },
      verification: {
        profile: PROFILE.profile,
        catalogVersion: 3,
        fonts: [
          {
            id: 'f1',
            category: 'chinese',
            coverage: ALL_FALSE,
            variants: [oldReport, { ...oldReport, id: 'old-bold', sha256: '2'.repeat(64) }],
          },
        ],
      },
    };
    const newReport = variantCoverageReport('bold', '2'.repeat(64), cmapOf('AB你'), PROFILE);
    const rebuilt = rebuildVerification(manifest, state, new Map([['f1\u0000bold', newReport]]));
    expect(rebuilt.catalogVersion).toBe(4);
    expect(rebuilt.fonts[0].variants[0]).toEqual(oldReport);
    expect(rebuilt.fonts[0].variants[1]).toEqual(newReport);
    expect(rebuilt.fonts[0].coverage.latin).toBe(true);
    expect(rebuilt.fonts[0].coverage.chineseSimplified).toBe(false);

    manifest.fonts[0].variants.push({ ...manifest.fonts[0].variants[0], id: 'black', sha256: '9'.repeat(64) });
    expect(() => rebuildVerification(manifest, state)).toThrow(CoverageError);
  });

  it('rebuildSources 保持字体顺序、移除已删字体、写入新增条目并在变化时更新 checkedAt', () => {
    const manifest: Manifest = {
      schemaVersion: 1,
      catalogVersion: 4,
      updatedAt: '2026-12-30T00:00:00Z',
      repository: 'https://github.com/Grubbyfans/fronts',
      rawBaseUrl: 'https://raw.githubusercontent.com/Grubbyfans/fronts/main/',
      fonts: [
        {
          id: 'f2',
          family: 'F2',
          displayName: 'F2',
          category: 'english',
          description: 'd',
          author: 'a',
          sourceUrl: 'https://example.com',
          originalDownloadUrl: 'https://example.com/r',
          license: { name: 'OFL-1.1', url: 'https://example.com', file: 'licenses/OFL/f2-OFL.txt', redistributable: true, evidence: 'evidence text' },
          preview: { latin: 'AB' },
          coverage: ALL_FALSE,
          variants: [],
        },
      ],
    };
    const state: CoverageState = {
      profile: PROFILE,
      verification: { profile: PROFILE.profile, catalogVersion: 3, fonts: [] },
      sources: {
        profile: PROFILE.profile,
        checkedAt: '2026-12-30T00:00:00Z',
        fonts: [
          { id: 'f1', officialSource: 'https://example.com/1', documents: [{ url: 'https://example.com/1/OFL.txt', sha256: 'a'.repeat(64) }], review: 'review text one' },
          { id: 'f2', officialSource: 'https://example.com/2', documents: [{ url: 'https://example.com/2/OFL.txt', sha256: 'b'.repeat(64) }], review: 'review text two' },
        ],
      },
    };
    const entry = makeSourceEntry({
      id: 'f2',
      officialSource: 'https://example.com/2-new',
      documents: [{ url: 'https://example.com/2/OFL.txt', sha256: 'B'.repeat(64) }],
      review: 'updated review text',
    });
    const { sources, changed } = rebuildSources(manifest, state, new Map([['f2', entry]]), new Date('2026-12-31T00:00:00Z'));
    expect(changed).toBe(true);
    expect(sources.checkedAt).toBe('2026-12-31T00:00:00Z');
    expect(sources.fonts.map((f) => f.id)).toEqual(['f2']);
    expect(sources.fonts[0].officialSource).toBe('https://example.com/2-new');

    const unchanged = rebuildSources(manifest, { ...state, sources }, new Map(), new Date('2027-01-01T00:00:00Z'));
    expect(unchanged.changed).toBe(false);
    expect(unchanged.sources.checkedAt).toBe('2026-12-31T00:00:00Z');

    const missingState: CoverageState = { ...state, sources: { ...state.sources, fonts: [] } };
    expect(() => rebuildSources(manifest, missingState)).toThrow(CoverageError);
  });

  it('validateSourceEntry 校验官方来源、文档与核验说明', () => {
    expect(validateSourceEntry(makeSourceEntry({
      id: 'x',
      officialSource: 'https://example.com',
      documents: [{ url: 'https://example.com/OFL.txt', sha256: 'a'.repeat(64) }],
      review: '已核对官方许可证原文。',
    }))).toEqual([]);
    expect(validateSourceEntry(makeSourceEntry({
      id: 'x',
      officialSource: 'http://example.com',
      documents: [],
      review: '短',
    })).length).toBeGreaterThanOrEqual(3);
  });

  it('coverageCounts 与 coveredGroups 统计覆盖能力', () => {
    const manifest = {
      fonts: [
        { coverage: { ...ALL_FALSE, latin: true, cjk: true } },
        { coverage: { ...ALL_FALSE, latin: true } },
      ],
    } as unknown as Manifest;
    expect(coverageCounts(manifest, 'latin')).toBe(2);
    expect(coverageCounts(manifest, 'cjk')).toBe(1);
    expect(coveredGroups({ ...ALL_FALSE, chineseSimplified: true })).toEqual(['chineseSimplified']);
  });
});
