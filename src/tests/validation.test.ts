import { describe, expect, it } from 'vitest';
import { validateCatalog, type LicenseFileInfo, type ValidationResult } from '../lib/validation';
import { VirtualRepo } from '../lib/repo';
import { sha256Hex } from '../lib/sha256';
import type { ParsedFont } from '../lib/fontParser';
import type { LicensesIndex, Manifest } from '../types';
import { loadRealSchema, readRepoText } from './helpers';
import { coverageFromCmap, familyCoverage, variantCoverageReport } from '../lib/coverage';
import type { CoverageSources, CoverageVerification, ReadingProfile } from '../types';

const RAW = 'https://raw.githubusercontent.com/Grubbyfans/fronts/main/';
const OFL_TEXT = readRepoText('licenses', 'OFL', 'literata-OFL.txt');
const LICENSE_PATH = 'licenses/OFL/demo-font-OFL.txt';
const FONT_PATH = 'fonts/english/demo-font/Demo-Regular.ttf';

let licenseSha = '';

async function getLicenseSha(): Promise<string> {
  if (!licenseSha) licenseSha = await sha256Hex(new TextEncoder().encode(OFL_TEXT));
  return licenseSha;
}

const EMPTY_COVERAGE = {
  profile: 'jingdu-reading-v1',
  latin: false,
  latinExtended: false,
  englishPunctuation: false,
  chineseSimplified: false,
  chineseTraditional: false,
  chinesePunctuation: false,
  cjk: false,
};

function makeManifest(): Manifest {
  return {
    schemaVersion: 1,
    catalogVersion: 1,
    updatedAt: '2026-12-30T00:00:00Z',
    repository: 'https://github.com/Grubbyfans/fronts',
    rawBaseUrl: RAW,
    fonts: [
      {
        id: 'demo-font',
        family: 'Demo Font',
        displayName: 'Demo',
        category: 'english',
        description: 'Demo font',
        author: 'Demo Author',
        sourceUrl: 'https://example.com/demo',
        originalDownloadUrl: 'https://example.com/demo/release',
        license: {
          name: 'OFL-1.1',
          url: 'https://openfontlicense.org/open-font-license-official-text/',
          file: LICENSE_PATH,
          redistributable: true,
          evidence: '官方 OFL 原文，允许再分发。',
        },
        preview: { latin: 'Hello', chinese: '你好' },
        variants: [
          {
            id: 'regular',
            weight: 400,
            style: 'normal',
            format: 'ttf',
            file: FONT_PATH,
            url: RAW + FONT_PATH,
            size: 10,
            sha256: 'a'.repeat(64),
            variable: false,
            coverage: { ...EMPTY_COVERAGE },
          },
        ],
        coverage: { ...EMPTY_COVERAGE },
      },
    ],
  };
}

async function makeLicensesIndex(): Promise<LicensesIndex> {
  return {
    schemaVersion: 1,
    updatedAt: '2026-12-30T00:00:00Z',
    licenseDefinitions: {
      'OFL-1.1': {
        name: 'SIL Open Font License 1.1',
        url: 'https://openfontlicense.org/open-font-license-official-text/',
        redistributable: true,
        osiApproved: true,
      },
    },
    fonts: {
      'demo-font': {
        font: 'Demo Font',
        license: 'OFL-1.1',
        file: LICENSE_PATH,
        copyrightNotice: 'Copyright Demo',
        sha256: await getLicenseSha(),
      },
    },
  };
}

function makeFiles(): Map<string, number> {
  const licenseSize = new TextEncoder().encode(OFL_TEXT).length;
  return new Map<string, number>([
    [FONT_PATH, 10],
    [LICENSE_PATH, licenseSize],
    ['manifest.json', 100],
    ['licenses/licenses.json', 100],
    ['CHANGELOG.md', 100],
    ['README.md', 100],
  ]);
}

function makeParsed(): ParsedFont {
  return {
    format: 'ttf',
    weight: 400,
    italic: false,
    variable: false,
    cmap: new Set([...'Hello你好'].map((c) => c.codePointAt(0)!)),
    mappedCodePoints: 7,
  };
}

interface Options {
  manifest?: Manifest;
  licensesIndex?: LicensesIndex;
  files?: Map<string, number>;
  parsedFonts?: Map<string, ParsedFont>;
  licenseFiles?: Map<string, LicenseFileInfo>;
  actualHashes?: Map<string, string>;
  readingProfile?: ReadingProfile | null;
  verification?: CoverageVerification | null;
  sources?: CoverageSources | null;
}

async function run(opts: Options = {}): Promise<ValidationResult> {
  const manifest = opts.manifest ?? makeManifest();
  const licensesIndex = opts.licensesIndex ?? (await makeLicensesIndex());
  const files = opts.files ?? makeFiles();
  const licenseFiles = opts.licenseFiles ?? new Map([[LICENSE_PATH, { text: OFL_TEXT, sha256: await getLicenseSha() }]]);
  return validateCatalog({
    manifest,
    licensesIndex,
    schema: loadRealSchema(),
    files: new VirtualRepo(files, []),
    parsedFonts: opts.parsedFonts,
    licenseFiles,
    actualHashes: opts.actualHashes,
    readingProfile: opts.readingProfile,
    verification: opts.verification,
    sources: opts.sources,
  });
}

function codes(result: ValidationResult): string[] {
  return result.errors.map((e) => e.code);
}

describe('浏览器端校验：与 validate_catalog.py 规则对齐', () => {
  it('合法的合成仓库通过全部可执行校验项', async () => {
    const res = await run();
    expect(res.errors).toEqual([]);
    expect(res.ok).toBe(true);
    expect(res.stats.families).toBe(1);
    expect(res.stats.files).toBe(1);
    expect(res.checks.find((c) => c.id === 'schema')?.status).toBe('pass');
    expect(res.checks.find((c) => c.id === 'metadata')?.status).toBe('skipped');
    expect(res.checks.find((c) => c.id === 'hashes')?.status).toBe('skipped');
  });

  it('Schema 错误被检出', async () => {
    const manifest = makeManifest();
    (manifest.fonts[0] as unknown as { category: string }).category = 'weird';
    const res = await run({ manifest });
    expect(codes(res)).toContain('schema');
    expect(res.ok).toBe(false);
  });

  it('字体 ID 重复与变体 ID 重复', async () => {
    const manifest = makeManifest();
    const copy = JSON.parse(JSON.stringify(manifest.fonts[0]));
    copy.variants[0].file = 'fonts/english/demo-font/Demo-Other.ttf';
    copy.variants[0].url = RAW + copy.variants[0].file;
    copy.variants[0].sha256 = 'b'.repeat(64);
    manifest.fonts.push(copy);
    const res = await run({ manifest });
    expect(codes(res)).toContain('id-duplicate');
  });

  it('路径与分类 / 字体 ID 不一致、路径重复', async () => {
    const manifest = makeManifest();
    manifest.fonts[0].variants[0].file = 'fonts/mono/other-id/Demo-Regular.ttf';
    manifest.fonts[0].variants[0].url = RAW + manifest.fonts[0].variants[0].file;
    const res = await run({ manifest });
    expect(codes(res)).toContain('path-category');
    expect(codes(res)).toContain('path-id');
  });

  it('下载地址与 rawBaseUrl 不一致、使用 GitHub 网页地址', async () => {
    const manifest = makeManifest();
    manifest.fonts[0].variants[0].url = 'https://github.com/Grubbyfans/fronts/blob/main/fonts/english/demo-font/Demo-Regular.ttf';
    const res = await run({ manifest });
    expect(codes(res)).toContain('url-mismatch');
    expect(codes(res)).toContain('url-web');
  });

  it('格式与扩展名不一致', async () => {
    const manifest = makeManifest();
    manifest.fonts[0].variants[0].format = 'otf';
    const res = await run({ manifest });
    expect(codes(res)).toContain('format-mismatch');
  });

  it('重复字体文件（SHA-256 相同）被检出', async () => {
    const manifest = makeManifest();
    const copy = JSON.parse(JSON.stringify(manifest.fonts[0]));
    copy.id = 'demo-font-two';
    copy.family = 'Demo Two';
    copy.variants[0].file = 'fonts/english/demo-font-two/Demo-Regular.ttf';
    copy.variants[0].url = RAW + copy.variants[0].file;
    manifest.fonts.push(copy);
    const files = makeFiles();
    files.set(copy.variants[0].file, 10);
    const licensesIndex = await makeLicensesIndex();
    licensesIndex.fonts['demo-font-two'] = { ...licensesIndex.fonts['demo-font'], font: 'Demo Two', file: 'licenses/OFL/demo-font-OFL.txt' };
    const res = await run({ manifest, files, licensesIndex });
    expect(codes(res)).toContain('sha-duplicate');
  });

  it('文件缺失与文件大小不一致', async () => {
    const files = makeFiles();
    files.delete(FONT_PATH);
    let res = await run({ files });
    expect(codes(res)).toContain('file-missing');

    const files2 = makeFiles();
    files2.set(FONT_PATH, 11);
    res = await run({ files: files2 });
    expect(codes(res)).toContain('file-size');
  });

  it('许可证原文缺少关键文本、类型与路径不匹配、文件缺失', async () => {
    const res1 = await run({ licenseFiles: new Map([[LICENSE_PATH, { text: 'not a license' }]]) });
    expect(codes(res1)).toContain('license-marker');

    const manifest = makeManifest();
    manifest.fonts[0].license.file = 'licenses/IPA/demo-font-OFL.txt';
    const res2 = await run({ manifest });
    expect(codes(res2)).toContain('license-dir');
    expect(codes(res2)).toContain('license-missing');
  });

  it('licenses.json 缺条目、多条目、哈希 / 路径 / 类型 / copyright / 定义不一致', async () => {
    const idx = await makeLicensesIndex();
    delete idx.fonts['demo-font'];
    let res = await run({ licensesIndex: idx });
    expect(codes(res)).toContain('license-index-missing');

    const idx2 = await makeLicensesIndex();
    idx2.fonts['ghost'] = { ...idx2.fonts['demo-font'] };
    res = await run({ licensesIndex: idx2 });
    expect(codes(res)).toContain('license-index-extra');

    const idx3 = await makeLicensesIndex();
    idx3.fonts['demo-font'].sha256 = '0'.repeat(64);
    idx3.fonts['demo-font'].file = 'licenses/OFL/other-OFL.txt';
    idx3.fonts['demo-font'].license = 'IPA-1.0';
    idx3.fonts['demo-font'].copyrightNotice = '   ';
    delete idx3.licenseDefinitions['OFL-1.1'];
    res = await run({ licensesIndex: idx3 });
    expect(codes(res)).toContain('license-index-sha');
    expect(codes(res)).toContain('license-index-file');
    expect(codes(res)).toContain('license-index-type');
    expect(codes(res)).toContain('license-index-copyright');
    expect(codes(res)).toContain('license-def-missing');
  });

  it('未登记字体文件、未登记目录、非法分类目录、未登记许可证文件', async () => {
    const files = makeFiles();
    files.set('fonts/english/demo-font/Extra.ttf', 5);
    files.set('fonts/english/other-font/X.ttf', 5);
    files.set('fonts/foo/bar/X.ttf', 5);
    files.set('licenses/OFL/other-OFL.txt', 5);
    const res = await run({ files });
    expect(codes(res)).toContain('unregistered-font');
    expect(codes(res)).toContain('unregistered-dir');
    expect(codes(res)).toContain('invalid-category-dir');
    expect(codes(res)).toContain('unregistered-license');
  });

  it('深度校验：SHA-256 不一致', async () => {
    const res = await run({ actualHashes: new Map([[FONT_PATH, 'f'.repeat(64)]]) });
    expect(codes(res)).toContain('file-sha');
    expect(res.checks.find((c) => c.id === 'hashes')?.status).toBe('fail');
  });

  it('字体内部元数据：字重、斜体、可变标记、可变轴、默认字重', async () => {
    let parsed = makeParsed();
    parsed = { ...parsed, weight: 700 };
    let res = await run({ parsedFonts: new Map([[FONT_PATH, parsed]]) });
    expect(codes(res)).toContain('font-weight');

    parsed = { ...makeParsed(), italic: true };
    res = await run({ parsedFonts: new Map([[FONT_PATH, parsed]]) });
    expect(codes(res)).toContain('font-style');

    parsed = { ...makeParsed(), variable: true, defaultWeight: 400, axes: [{ tag: 'wght', min: 100, default: 400, max: 900 }] };
    res = await run({ parsedFonts: new Map([[FONT_PATH, parsed]]) });
    expect(codes(res)).toContain('font-variable');

    const manifest = makeManifest();
    manifest.fonts[0].variants[0] = {
      ...manifest.fonts[0].variants[0],
      variable: true,
      weight: 400,
      defaultWeight: 500,
      axes: [{ tag: 'wght', min: 100, default: 400, max: 800 }],
    };
    res = await run({
      manifest,
      parsedFonts: new Map([[FONT_PATH, { ...makeParsed(), variable: true, defaultWeight: 400, axes: [{ tag: 'wght', min: 100, default: 400, max: 900 }] }]]),
    });
    expect(codes(res)).toContain('font-axes');
    expect(codes(res)).toContain('font-default-weight');
  });

  it('深度校验：预览文字字符覆盖', async () => {
    const manifest = makeManifest();
    manifest.fonts[0].preview.latin = 'Hello 静';
    const parsed = makeParsed();
    parsed.cmap.delete('静'.codePointAt(0)!);
    const res = await run({ manifest, parsedFonts: new Map([[FONT_PATH, parsed]]) });
    expect(codes(res)).toContain('preview-coverage');
  });
});


describe('语言覆盖元数据校验（coverage）', () => {
  const PROFILE: ReadingProfile = {
    profile: 'jingdu-reading-v1',
    groups: {
      latin: 'Hello',
      latinExtended: 'é',
      englishPunctuation: '!',
      chineseSimplified: '你好',
      chineseTraditional: '妳',
      chinesePunctuation: '，',
      cjk: '你好',
    },
  };

  function buildCoverageFixture() {
    const manifest = makeManifest();
    const parsed = makeParsed();
    const cov = coverageFromCmap(parsed.cmap, PROFILE);
    const report = variantCoverageReport('regular', manifest.fonts[0].variants[0].sha256, parsed.cmap, PROFILE);
    manifest.fonts[0].variants[0].coverage = cov;
    manifest.fonts[0].coverage = familyCoverage(manifest.fonts[0].variants, PROFILE);
    const verification: CoverageVerification = {
      profile: PROFILE.profile,
      catalogVersion: manifest.catalogVersion,
      fonts: [
        {
          id: 'demo-font',
          category: 'english',
          coverage: manifest.fonts[0].coverage,
          variants: [report],
        },
      ],
    };
    const sources: CoverageSources = {
      profile: PROFILE.profile,
      checkedAt: '2026-12-30T00:00:00Z',
      fonts: [
        {
          id: 'demo-font',
          officialSource: 'https://example.com/demo',
          documents: [{ url: 'https://example.com/demo/OFL.txt', sha256: 'b'.repeat(64) }],
          review: '已核对官方许可证原文。',
        },
      ],
    };
    return { manifest, parsed, verification, sources };
  }

  it('与 cmap 实测、家族交集、verification.json、sources.json 一致时通过', async () => {
    const f = buildCoverageFixture();
    expect(f.manifest.fonts[0].coverage.latin).toBe(true);
    expect(f.manifest.fonts[0].coverage.cjk).toBe(true);
    const res = await run({
      manifest: f.manifest,
      parsedFonts: new Map([[FONT_PATH, f.parsed]]),
      readingProfile: PROFILE,
      verification: f.verification,
      sources: f.sources,
    });
    expect(res.errors).toEqual([]);
    expect(res.checks.find((c) => c.id === 'coverageMeta')?.status).toBe('pass');
  });

  it('变体 coverage 与 cmap 不一致、家族 coverage 不是交集时被检出', async () => {
    const f = buildCoverageFixture();
    f.manifest.fonts[0].variants[0].coverage.latin = false;
    f.manifest.fonts[0].coverage.chineseSimplified = false;
    const res = await run({
      manifest: f.manifest,
      parsedFonts: new Map([[FONT_PATH, f.parsed]]),
      readingProfile: PROFILE,
      verification: f.verification,
      sources: f.sources,
    });
    expect(codes(res)).toContain('coverage-variant');
    expect(codes(res)).toContain('coverage-family');
    expect(res.checks.find((c) => c.id === 'coverageMeta')?.status).toBe('fail');
  });

  it('verification.json 缺失 / 变体报告不一致、sources.json 缺少字体条目时被检出', async () => {
    const f = buildCoverageFixture();
    let res = await run({
      manifest: f.manifest,
      parsedFonts: new Map([[FONT_PATH, f.parsed]]),
      readingProfile: PROFILE,
      verification: null,
      sources: f.sources,
    });
    expect(codes(res)).toContain('coverage-verification');

    const badVerification: CoverageVerification = JSON.parse(JSON.stringify(f.verification));
    badVerification.fonts[0].variants[0].missing.latin = 'X';
    res = await run({
      manifest: f.manifest,
      parsedFonts: new Map([[FONT_PATH, f.parsed]]),
      readingProfile: PROFILE,
      verification: badVerification,
      sources: f.sources,
    });
    expect(codes(res)).toContain('coverage-verification');

    res = await run({
      manifest: f.manifest,
      parsedFonts: new Map([[FONT_PATH, f.parsed]]),
      readingProfile: PROFILE,
      verification: f.verification,
      sources: { ...f.sources, fonts: [] },
    });
    expect(codes(res)).toContain('coverage-sources');
  });
});
