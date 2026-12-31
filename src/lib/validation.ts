import Ajv2020 from 'ajv/dist/2020';
import type { ValidateFunction } from 'ajv';
import {
  CUSTOM_LICENSE_DIR,
  isKnownLicense,
  LICENSE_DIRS,
  LICENSE_MARKERS,
  type Category,
  type CoverageSources,
  type CoverageVerification,
  type FontEntry,
  type LicensesIndex,
  type Manifest,
  type ReadingProfile,
  type Variant,
  type VariantCoverageReport,
} from '../types';
import {
  coverageEquals,
  coverageFromCmap,
  familyCoverage,
  variantCoverageReport,
} from './coverage';
import { basename } from './format';
import { missingChars, type ParsedFont } from './fontParser';
import { sha256Hex } from './sha256';

export interface RepoFileSystem {
  listFiles(): string[];
  exists(path: string): boolean;
  size(path: string): number | null;
  text?(path: string): string | undefined;
}

export interface LicenseFileInfo {
  text: string;
  sha256?: string;
}

export interface ValidationInput {
  manifest: Manifest;
  licensesIndex: LicensesIndex | null;
  schema: Record<string, unknown> | null;
  files: RepoFileSystem;
  /** 已解析的字体（新上传 / 深度校验时提供） */
  parsedFonts?: Map<string, ParsedFont>;
  /** 已读取的许可证原文（路径 -> 文本与字节哈希） */
  licenseFiles?: Map<string, LicenseFileInfo>;
  /** 深度校验时实际计算的字体文件 SHA-256（路径 -> 哈希） */
  actualHashes?: Map<string, string>;
  /** 固定阅读基准（coverage/reading-v1.json） */
  readingProfile?: ReadingProfile | null;
  /** 逐变体覆盖报告（coverage/verification.json） */
  verification?: CoverageVerification | null;
  /** 官方核验来源（coverage/sources.json） */
  sources?: CoverageSources | null;
}

export type IssueLevel = 'error' | 'warning';

export interface ValidationIssue {
  level: IssueLevel;
  code: string;
  message: string;
  path?: string;
}

export interface ValidationStats {
  families: number;
  files: number;
  variableFiles: number;
  totalBytes: number;
  licenseFiles: number;
  categoryCounts: Record<Category, number>;
}

export interface CheckGroupResult {
  id: string;
  label: string;
  status: 'pass' | 'fail' | 'skipped';
  errorCount: number;
  detail: string;
}

export interface ValidationResult {
  ok: boolean;
  errors: ValidationIssue[];
  warnings: ValidationIssue[];
  stats: ValidationStats;
  checks: CheckGroupResult[];
}

const CHECK_GROUPS: Array<{ id: string; label: string; codes: string[]; needs?: 'fonts' | 'hashes' | 'coverage' }> = [
  { id: 'schema', label: 'JSON 格式与 Schema 校验', codes: ['schema'] },
  { id: 'ids', label: '字体 ID / 变体 ID 唯一性', codes: ['id-duplicate', 'variant-duplicate'] },
  { id: 'paths', label: '文件路径与分类 / ID 一致', codes: ['path-category', 'path-id', 'path-format', 'path-duplicate'] },
  { id: 'urls', label: '下载地址、格式与重复文件', codes: ['url-mismatch', 'url-web', 'format-mismatch', 'sha-duplicate'] },
  { id: 'files', label: '字体文件存在且大小一致', codes: ['file-missing', 'file-size'] },
  { id: 'hashes', label: '字体文件 SHA-256 与可解析性', codes: ['file-sha', 'font-parse'], needs: 'hashes' },
  { id: 'licenses', label: '许可证文件与原文关键文本', codes: ['license-dir', 'license-missing', 'license-marker', 'missing-license-file', 'license-redistributable'] },
  {
    id: 'licenseIndex',
    label: 'licenses.json 索引一致性',
    codes: [
      'license-index-missing',
      'license-index-extra',
      'license-index-file',
      'license-index-type',
      'license-index-sha',
      'license-index-copyright',
      'license-def-missing',
    ],
  },
  {
    id: 'metadata',
    label: '字体内部元数据（字重 / 斜体 / 可变轴）',
    codes: ['font-variable', 'font-style', 'font-axes', 'font-weight', 'font-default-weight'],
    needs: 'fonts',
  },
  { id: 'coverage', label: '预览文字字符覆盖', codes: ['preview-coverage'], needs: 'fonts' },
  {
    id: 'coverageMeta',
    label: '语言覆盖元数据与核验报告（coverage）',
    codes: ['coverage-profile', 'coverage-variant', 'coverage-family', 'coverage-verification', 'coverage-sources'],
    needs: 'coverage',
  },
  {
    id: 'unregistered',
    label: '未登记字体 / 许可证文件与目录检查',
    codes: ['unregistered-font', 'unregistered-dir', 'invalid-category-dir', 'unregistered-license'],
  },
];

let cachedSchemaKey = '';
let cachedValidator: ValidateFunction | null = null;

function compileSchema(schema: Record<string, unknown>): ValidateFunction {
  const key = JSON.stringify(schema);
  if (cachedValidator && cachedSchemaKey === key) return cachedValidator;
  const ajv = new Ajv2020({ allErrors: true, strict: false, validateFormats: false });
  const validator = ajv.compile(schema);
  cachedSchemaKey = key;
  cachedValidator = validator;
  return validator;
}

function close(a: number, b: number, tol = 0.01): boolean {
  return Math.abs(Number(a) - Number(b)) <= tol;
}

function isFontEntry(value: unknown): value is FontEntry {
  return Boolean(value) && typeof value === 'object';
}

function isVariant(value: unknown): value is Variant {
  return Boolean(value) && typeof value === 'object';
}

function sameMissing(a: Record<string, string> | undefined, b: Record<string, string> | undefined): boolean {
  const ka = Object.keys(a ?? {}).sort();
  const kb = Object.keys(b ?? {}).sort();
  if (ka.length !== kb.length) return false;
  return ka.every((key, idx) => key === kb[idx] && (a ?? {})[key] === (b ?? {})[key]);
}

function sameVariantReport(a: VariantCoverageReport | undefined, b: VariantCoverageReport | undefined): boolean {
  if (!a || !b) return false;
  return (
    a.id === b.id &&
    a.sha256 === b.sha256 &&
    coverageEquals(a.coverage, b.coverage) &&
    a.cjkUnifiedCount === b.cjkUnifiedCount &&
    sameMissing(a.missing as Record<string, string>, b.missing as Record<string, string>)
  );
}

export async function validateCatalog(input: ValidationInput): Promise<ValidationResult> {
  const {
    manifest,
    licensesIndex,
    schema,
    files,
    parsedFonts,
    licenseFiles,
    actualHashes,
    readingProfile,
    verification,
    sources,
  } = input;
  const errors: ValidationIssue[] = [];
  const warnings: ValidationIssue[] = [];
  const err = (code: string, message: string, path?: string) => errors.push({ level: 'error', code, message, path });
  const warn = (code: string, message: string, path?: string) => warnings.push({ level: 'warning', code, message, path });

  // 1. Schema
  if (schema) {
    try {
      const validate = compileSchema(schema);
      if (!validate(manifest)) {
        for (const e of validate.errors ?? []) {
          const loc = e.instancePath ? e.instancePath.replace(/^\//, '').replace(/\//g, '.') : '(root)';
          err('schema', `${loc}: ${e.message ?? '不符合 Schema'}`);
        }
      }
    } catch (e) {
      err('schema', `Schema 编译失败：${(e as Error).message}`);
    }
  } else {
    warn('schema', '未加载 manifest.schema.json，跳过 Schema 校验');
  }

  const fontsRaw: unknown = manifest?.fonts;
  const fonts: FontEntry[] = Array.isArray(fontsRaw) ? fontsRaw.filter(isFontEntry) : [];
  const rawBase = typeof manifest?.rawBaseUrl === 'string' ? manifest.rawBaseUrl : '';

  // 2. 唯一性与路径 / 地址 / 格式
  const fontIds = new Map<string, number>();
  const filePaths = new Map<string, string>();
  const shaMap = new Map<string, string>();
  const registeredFontFiles = new Set<string>();
  const registeredLicenseFiles = new Set<string>();
  const manifestDirs = new Set<string>();

  fonts.forEach((font, idx) => {
    const fid = typeof font.id === 'string' && font.id ? font.id : `<font#${idx}>`;
    if (fontIds.has(fid)) err('id-duplicate', `字体 ID 重复：${fid}`);
    fontIds.set(fid, idx);
    if (typeof font.id === 'string' && typeof font.category === 'string') {
      manifestDirs.add(`fonts/${font.category}/${font.id}`);
    }

    const variantsRaw: unknown = font.variants;
    const variants: Variant[] = Array.isArray(variantsRaw) ? variantsRaw.filter(isVariant) : [];
    const variantIds = new Set<string>();
    for (const v of variants) {
      const vid = typeof v.id === 'string' ? v.id : '';
      if (variantIds.has(vid)) err('variant-duplicate', `[${fid}] 变体 ID 重复：${vid}`);
      variantIds.add(vid);

      const rel = typeof v.file === 'string' ? v.file : '';
      const parts = rel.split('/');
      if (parts.length === 4) {
        if (parts[1] !== font.category) {
          err('path-category', `[${fid}] 文件分类与 category 不一致：${rel} vs ${font.category}`, rel);
        }
        if (parts[2] !== fid) {
          err('path-id', `[${fid}] 文件目录与字体 ID 不一致：${rel}`, rel);
        }
      } else {
        err('path-format', `[${fid}] 字体文件路径格式异常：${rel}`, rel);
      }

      if (filePaths.has(rel)) {
        err('path-duplicate', `[${fid}] 字体文件路径重复：${rel}（同时被 ${filePaths.get(rel)} 引用）`, rel);
      }
      filePaths.set(rel, fid);

      const sha = typeof v.sha256 === 'string' ? v.sha256 : '';
      if (sha && shaMap.has(sha) && shaMap.get(sha) !== rel) {
        err('sha-duplicate', `[${fid}] 存在重复字体文件（SHA-256 相同）：${rel} 与 ${shaMap.get(sha)}`, rel);
      }
      if (sha) shaMap.set(sha, rel);

      const expectedUrl = rawBase + rel;
      if (v.url !== expectedUrl) {
        err('url-mismatch', `[${fid}] 下载地址与 rawBaseUrl/file 不一致：${v.url} != ${expectedUrl}`, rel);
      }
      if (typeof v.url === 'string' && v.url.includes('github.com') && !v.url.includes('raw.githubusercontent.com')) {
        err('url-web', `[${fid}] 下载地址不能使用 GitHub 网页地址：${v.url}`, rel);
      }
      const suffix = rel.includes('.') ? rel.slice(rel.lastIndexOf('.') + 1).toLowerCase() : '';
      if (suffix !== v.format) {
        err('format-mismatch', `[${fid}] format=${v.format} 与扩展名 .${suffix} 不一致：${rel}`, rel);
      }
      if (rel) registeredFontFiles.add(rel);
    }
  });

  // 3. licenses.json 条目覆盖
  const idxFonts: Record<string, { file?: string; license?: string; sha256?: string; copyrightNotice?: string }> =
    licensesIndex && typeof licensesIndex.fonts === 'object' && licensesIndex.fonts ? licensesIndex.fonts : {};
  const defs: Record<string, unknown> =
    licensesIndex && typeof licensesIndex.licenseDefinitions === 'object' && licensesIndex.licenseDefinitions
      ? licensesIndex.licenseDefinitions
      : {};
  if (licensesIndex) {
    for (const fid of fontIds.keys()) {
      if (!(fid in idxFonts)) err('license-index-missing', `[licenses.json] 缺少字体条目：${fid}`);
    }
    for (const fid of Object.keys(idxFonts)) {
      if (!fontIds.has(fid)) err('license-index-extra', `[licenses.json] 存在未登记字体条目：${fid}`);
    }
  } else {
    warn('license-index-missing', '未加载 licenses/licenses.json，跳过许可证索引校验');
  }

  // 4. 逐字体检查许可证、字体文件、内部元数据与字符覆盖
  let variantCount = 0;
  let variableCount = 0;
  let totalBytes = 0;
  let licenseFileCount = 0;

  for (const font of fonts) {
    const fid = typeof font.id === 'string' ? font.id : '<unknown>';
    const lic = font.license && typeof font.license === 'object' ? font.license : undefined;
    const licName = (lic?.name ?? '') as keyof typeof LICENSE_DIRS;
    const licFile = typeof lic?.file === 'string' ? lic.file : '';
    if (licFile) {
      registeredLicenseFiles.add(licFile);
      licenseFileCount += 1;
    }

    const expectedDir = isKnownLicense(licName) ? LICENSE_DIRS[licName] : CUSTOM_LICENSE_DIR;
    if (expectedDir && licFile && !licFile.startsWith(`licenses/${expectedDir}/`)) {
      err('license-dir', `[${fid}] 许可证类型 ${licName} 与路径不匹配：${licFile}`, licFile);
    }
    if (!isKnownLicense(licName) && lic?.redistributable === true) {
      err(
        'license-redistributable',
        `[${fid}] 自定义许可证 ${licName} 未确认公开再分发授权，不得标记 redistributable=true`,
      );
    }
    if (licFile) {
      if (!files.exists(licFile)) {
        err('license-missing', `[${fid}] 许可证文件不存在：${licFile}`, licFile);
      } else {
        const info = licenseFiles?.get(licFile);
        if (info) {
          for (const marker of isKnownLicense(licName) ? LICENSE_MARKERS[licName] : []) {
            if (!info.text.includes(marker)) {
              err('license-marker', `[${fid}] 许可证文件缺少关键文本 "${marker}"：${licFile}`, licFile);
            }
          }
          if (!isKnownLicense(licName) && !info.text.trim()) {
            err('license-missing', `[${fid}] 自定义许可证原文为空：${licFile}`, licFile);
          }
          const actualSha = info.sha256 ?? (await sha256Hex(new TextEncoder().encode(info.text)));
          const entry = idxFonts[fid] ?? {};
          if (entry.file !== licFile) {
            err('license-index-file', `[${fid}] licenses.json 中许可证路径不一致：${entry.file} != ${licFile}`);
          }
          if (entry.license !== licName) {
            err('license-index-type', `[${fid}] licenses.json 中许可证类型不一致：${entry.license} != ${licName}`);
          }
          if (entry.sha256 !== actualSha) {
            err('license-index-sha', `[${fid}] licenses.json 中许可证 SHA-256 与文件不一致`, licFile);
          }
          if (!String(entry.copyrightNotice ?? '').trim()) {
            err('license-index-copyright', `[${fid}] licenses.json 缺少 copyrightNotice`);
          }
          if (licName && !(licName in defs)) {
            err('license-def-missing', `[${fid}] licenses.json licenseDefinitions 缺少 ${licName}`);
          }
        } else if (licensesIndex) {
          warn('license-unverified', `[${fid}] 未读取许可证原文，跳过原文与 SHA-256 校验：${licFile}`, licFile);
        }
      }
    }

    const variantsRaw: unknown = font.variants;
    const variants: Variant[] = Array.isArray(variantsRaw) ? variantsRaw.filter(isVariant) : [];
    for (const v of variants) {
      variantCount += 1;
      const rel = typeof v.file === 'string' ? v.file : '';
      const exists = files.exists(rel);
      if (!exists) {
        err('file-missing', `[${fid}] 字体文件不存在：${rel}`, rel);
        continue;
      }
      const actualSize = files.size(rel);
      if (actualSize !== null && actualSize !== v.size) {
        err('file-size', `[${fid}] 文件大小不一致：${rel} manifest=${v.size} actual=${actualSize}`, rel);
      }
      totalBytes += actualSize ?? v.size ?? 0;

      const actualSha = actualHashes?.get(rel);
      if (actualSha !== undefined && actualSha !== v.sha256) {
        err('file-sha', `[${fid}] SHA-256 不一致：${rel} manifest=${v.sha256} actual=${actualSha}`, rel);
      }

      const parsed = parsedFonts?.get(rel);
      if (parsed) {
        const hasFvar = parsed.variable;
        if (Boolean(v.variable) !== hasFvar) {
          err('font-variable', `[${fid}] variable 标记与字体 fvar 表不一致：${rel} manifest=${v.variable} fvar=${hasFvar}`, rel);
        }
        const expectedItalic = v.style === 'italic';
        if (parsed.italic !== expectedItalic) {
          err('font-style', `[${fid}] style 与字体斜体标记不一致：${rel} manifest=${v.style} font_italic=${parsed.italic}`, rel);
        }
        if (hasFvar) {
          variableCount += 1;
          const fontAxes = new Map((parsed.axes ?? []).map((a) => [a.tag, a]));
          const manifestAxes = new Map((v.axes ?? []).map((a) => [a.tag, a]));
          if (fontAxes.size !== manifestAxes.size || [...fontAxes.keys()].some((t) => !manifestAxes.has(t))) {
            err(
              'font-axes',
              `[${fid}] 可变轴不一致：${rel} manifest=${[...manifestAxes.keys()].sort().join(',')} font=${[...fontAxes.keys()].sort().join(',')}`,
              rel,
            );
          } else {
            for (const [tag, a] of fontAxes) {
              const m = manifestAxes.get(tag)!;
              if (!(close(a.min, m.min) && close(a.default, m.default) && close(a.max, m.max))) {
                err(
                  'font-axes',
                  `[${fid}] 可变轴范围不一致：${rel} ${tag} manifest=${m.min}/${m.default}/${m.max} font=${a.min}/${a.default}/${a.max}`,
                  rel,
                );
              }
            }
          }
          if (v.defaultWeight !== parsed.weight) {
            err(
              'font-default-weight',
              `[${fid}] defaultWeight 与字体 OS/2 字重不一致：${rel} manifest=${v.defaultWeight} font=${parsed.weight}`,
              rel,
            );
          }
        } else {
          if (v.weight !== parsed.weight) {
            err('font-weight', `[${fid}] weight 与字体 OS/2 字重不一致：${rel} manifest=${v.weight} font=${parsed.weight}`, rel);
          }
        }
        if (readingProfile) {
          if (v.coverage?.profile !== readingProfile.profile) {
            err(
              'coverage-variant',
              `[${fid}] 变体 coverage.profile 应为 ${readingProfile.profile}：${rel}`,
              rel,
            );
          }
          const expectedCoverage = coverageFromCmap(parsed.cmap, readingProfile);
          if (!coverageEquals(v.coverage, expectedCoverage)) {
            err('coverage-variant', `[${fid}] 变体 coverage 与实际 cmap 不一致：${rel}`, rel);
          }
        }
        const preview = font.preview && typeof font.preview === 'object' ? font.preview : undefined;
        for (const lang of ['latin', 'chinese'] as const) {
          const text = preview?.[lang];
          if (!text) continue;
          const missing = missingChars(parsed, text);
          if (missing.length) {
            err(
              'preview-coverage',
              `[${fid}] 预览文字 ${lang} 存在未覆盖字符 "${missing.join('')}"：${rel}`,
              rel,
            );
          }
        }
      }
    }

    if (readingProfile) {
      if (!font.coverage || font.coverage.profile !== readingProfile.profile) {
        err('coverage-family', `[${fid}] 家族 coverage.profile 应为 ${readingProfile.profile}`);
      }
      const expectedFamily = familyCoverage(variants, readingProfile);
      if (!coverageEquals(font.coverage, expectedFamily)) {
        err('coverage-family', `[${fid}] 家族 coverage 不是全部变体 coverage 的交集`);
      }
    }
  }

  // 4.1 字符覆盖核验报告与官方来源核验
  if (readingProfile) {
    if (!verification) {
      err('coverage-verification', '缺少 coverage/verification.json，无法校验逐变体字符覆盖报告');
    } else {
      if (verification.profile !== readingProfile.profile) {
        err('coverage-verification', `coverage/verification.json 的 profile 应为 ${readingProfile.profile}`);
      }
      if (verification.catalogVersion !== manifest.catalogVersion) {
        err(
          'coverage-verification',
          `coverage/verification.json 的 catalogVersion=${verification.catalogVersion} 与 manifest=${manifest.catalogVersion} 不一致`,
        );
      }
      const reportFonts = Array.isArray(verification.fonts) ? verification.fonts : [];
      if (reportFonts.length !== fonts.length) {
        err(
          'coverage-verification',
          `coverage/verification.json 记录的字体数（${reportFonts.length}）与 manifest（${fonts.length}）不一致`,
        );
      }
      fonts.forEach((font, idx) => {
        const fid = typeof font.id === 'string' ? font.id : `<font#${idx}>`;
        const report = reportFonts[idx];
        if (!report) {
          err('coverage-verification', `coverage/verification.json 缺少字体报告：${fid}`);
          return;
        }
        if (report.id !== font.id || report.category !== font.category) {
          err('coverage-verification', `coverage/verification.json 第 ${idx + 1} 个字体报告与 manifest 不一致：${fid}`);
          return;
        }
        if (!coverageEquals(report.coverage, font.coverage)) {
          err('coverage-verification', `[${fid}] verification.json 中的家族 coverage 与 manifest 不一致`);
        }
        const variants: Variant[] = Array.isArray(font.variants) ? font.variants.filter(isVariant) : [];
        const reportVariants = Array.isArray(report.variants) ? report.variants : [];
        if (reportVariants.length !== variants.length) {
          err('coverage-verification', `[${fid}] verification.json 变体数量与 manifest 不一致`);
          return;
        }
        variants.forEach((v, vIdx) => {
          const stored = reportVariants[vIdx];
          const rel = typeof v.file === 'string' ? v.file : '';
          if (stored.id !== v.id || stored.sha256 !== v.sha256) {
            err('coverage-verification', `[${fid}] verification.json 中变体 ${v.id} 的 ID / SHA-256 与 manifest 不一致`);
            return;
          }
          if (!coverageEquals(stored.coverage, v.coverage)) {
            err('coverage-verification', `[${fid}] verification.json 中变体 ${v.id} 的 coverage 与 manifest 不一致`);
          }
          const parsed = parsedFonts?.get(rel);
          if (parsed) {
            const computed = variantCoverageReport(v.id, v.sha256, parsed.cmap, readingProfile);
            if (!sameVariantReport(stored, computed)) {
              err('coverage-verification', `[${fid}] verification.json 中变体 ${v.id} 的报告与实际 cmap 不一致：${rel}`, rel);
            }
          }
        });
      });
    }

    if (!sources) {
      err('coverage-sources', '缺少 coverage/sources.json，无法校验官方核验来源');
    } else {
      if (sources.profile && sources.profile !== readingProfile.profile) {
        err('coverage-sources', `coverage/sources.json 的 profile 应为 ${readingProfile.profile}`);
      }
      const list = Array.isArray(sources.fonts) ? sources.fonts : [];
      const sourceIds = new Set<string>();
      for (const entry of list) {
        if (!entry || typeof entry.id !== 'string') continue;
        const hasDocs = Array.isArray(entry.documents) && entry.documents.length > 0;
        const hasReview = typeof entry.review === 'string' && entry.review.trim().length > 0;
        if (hasDocs && hasReview) sourceIds.add(entry.id);
      }
      const missing = [...fontIds.keys()].filter((id) => !sourceIds.has(id));
      const extra = [...sourceIds].filter((id) => !fontIds.has(id));
      if (missing.length || extra.length) {
        const detail = [
          missing.length ? `缺少：${missing.join('、')}` : '',
          extra.length ? `多余：${extra.join('、')}` : '',
        ]
          .filter(Boolean)
          .join('；');
        err('coverage-sources', `[coverage] 官方核验来源与字体清单不一致（${detail}）`);
      }
    }
  }

  // 5. 未登记文件 / 目录
  const allFiles = files.listFiles();
  const diskFontFiles = new Set(allFiles.filter((p) => /^fonts\/.*\.(ttf|otf)$/i.test(p)));
  for (const extra of [...diskFontFiles].filter((p) => !registeredFontFiles.has(p)).sort()) {
    err('unregistered-font', `存在未在 manifest 登记的字体文件：${extra}`, extra);
  }
  for (const missing of [...registeredFontFiles].filter((p) => !diskFontFiles.has(p)).sort()) {
    err('file-missing', `manifest 引用的字体文件在仓库中不存在：${missing}`, missing);
  }
  for (const path of allFiles) {
    if (!path.startsWith('fonts/')) continue;
    const parts = path.split('/');
    if (parts.length >= 4) {
      if (!['chinese', 'english', 'mono'].includes(parts[1])) {
        err('invalid-category-dir', `fonts/ 下存在非法分类目录：${parts[1]}`, path);
        continue;
      }
      const dir = `fonts/${parts[1]}/${parts[2]}`;
      if (!manifestDirs.has(dir)) {
        err('unregistered-dir', `存在未登记的字体目录：${dir}`, dir);
      }
    }
    if (basename(path).startsWith('.')) {
      warn('hidden-file', `fonts/ 下存在隐藏文件：${path}`, path);
    }
  }

  const diskLicenseFiles = new Set(
    allFiles.filter((p) => {
      if (!p.startsWith('licenses/')) return false;
      const b = basename(p);
      return b !== 'licenses.json' && !b.startsWith('.');
    }),
  );
  for (const extra of [...diskLicenseFiles].filter((p) => !registeredLicenseFiles.has(p)).sort()) {
    err('unregistered-license', `存在未被 manifest 引用的许可证文件：${extra}`, extra);
  }
  for (const missing of [...registeredLicenseFiles].filter((p) => !diskLicenseFiles.has(p)).sort()) {
    err('missing-license-file', `manifest 引用的许可证文件不存在：${missing}`, missing);
  }

  const categoryCounts: Record<Category, number> = { chinese: 0, english: 0, mono: 0 };
  for (const f of fonts) {
    if (f.category in categoryCounts) categoryCounts[f.category] += 1;
  }

  const checks: CheckGroupResult[] = CHECK_GROUPS.map((group) => {
    const groupErrors = errors.filter((e) => group.codes.includes(e.code));
    if (group.needs === 'fonts' && !parsedFonts) {
      return { id: group.id, label: group.label, status: 'skipped', errorCount: 0, detail: '未提供字体文件内容，跳过' };
    }
    if (group.needs === 'hashes' && !actualHashes) {
      return { id: group.id, label: group.label, status: 'skipped', errorCount: 0, detail: '未下载字体文件，跳过 SHA-256 校验' };
    }
    if (group.needs === 'coverage' && !readingProfile) {
      return { id: group.id, label: group.label, status: 'skipped', errorCount: 0, detail: '未加载字符覆盖基准，跳过' };
    }
    return {
      id: group.id,
      label: group.label,
      status: groupErrors.length ? 'fail' : 'pass',
      errorCount: groupErrors.length,
      detail: groupErrors.length ? `${groupErrors.length} 个问题` : '通过',
    };
  });

  return {
    ok: errors.length === 0,
    errors,
    warnings,
    stats: {
      families: fonts.length,
      files: variantCount,
      variableFiles: variableCount,
      totalBytes,
      licenseFiles: licenseFileCount,
      categoryCounts,
    },
    checks,
  };
}
