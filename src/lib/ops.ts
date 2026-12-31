import { BRANCH, REPO_URL } from '../config';
import {
  CUSTOM_LICENSE_DIR,
  isKnownLicense,
  LICENSE_DIRS,
  LICENSE_FILE_SUFFIX,
  LICENSE_MARKERS,
  LICENSE_URLS,
  type Axis,
  type Category,
  type CoverageSourceDocument,
  type CoverageSourceFont,
  type CoverageSources,
  type CoverageVerification,
  type FontEntry,
  type FontLicense,
  type FontStyle,
  type LicenseName,
  type LicensesIndex,
  type Manifest,
  type Variant,
  type VariantCoverageReport,
} from '../types';
import {
  CoverageError,
  familyCoverage,
  makeSourceEntry,
  rebuildSources,
  rebuildVerification,
  sourcesText,
  validateSourceEntry,
  variantCoverageReport,
  verificationText,
  type CoverageState,
} from './coverage';
import { basename } from './format';
import { missingChars, type ParsedFont } from './fontParser';
import { binaryChange, deleteChange, textChange, type FileChange } from './repo';
import { sha256Hex } from './sha256';

/**
 * Manifest 操作的纯函数层：根据当前 manifest / licenses.json 与用户输入，
 * 计算出新的 manifest、licenses.json、CHANGELOG 以及需要提交的文件变更。
 * 不直接访问网络，便于单元测试与提交前校验。
 */

export class OperationError extends Error {
  readonly details: string[];
  constructor(message: string, details: string[] = []) {
    super(details.length ? `${message}：${details.join('；')}` : message);
    this.name = 'OperationError';
    this.details = details.length ? details : [message];
  }
}

export interface OpContext {
  manifest: Manifest;
  licensesIndex: LicensesIndex;
  /** 字符覆盖基准、官方核验来源与逐变体报告（coverage/ 目录） */
  coverage: CoverageState;
  now?: Date;
  /** 读取当前仓库文件字节（分类迁移时复制旧字体文件用） */
  readBytes?: (path: string) => Promise<Uint8Array>;
  /** 读取仓库中的文本文件（用于在现有 CHANGELOG 基础上追加记录） */
  readText?: (path: string) => string | undefined;
}

export interface OperationPlan {
  manifest: Manifest;
  licensesIndex: LicensesIndex;
  /** 本次操作后应写入的 coverage/verification.json */
  verification: CoverageVerification;
  /** 本次操作后应写入的 coverage/sources.json */
  sources: CoverageSources;
  changes: FileChange[];
  changelog: string;
  commitMessage: string;
  summary: string;
  /** 操作类型，用于界面展示 */
  kind: 'add-font' | 'edit-font' | 'replace-variant' | 'add-variant' | 'delete-variant' | 'delete-family' | 'disable-font' | 'enable-font';
}

/**
 * 在 manifest 已更新后，重建 coverage/verification.json 与 coverage/sources.json，
 * 并返回对应的文件变更（仅在内容变化时写入 sources.json）。
 */
function finalizeCoverage(
  manifest: Manifest,
  ctx: OpContext,
  now: Date,
  newReports: Map<string, VariantCoverageReport>,
  sourceAdditions: Map<string, CoverageSourceFont> = new Map(),
): { verification: CoverageVerification; sources: CoverageSources; changes: FileChange[] } {
  try {
    const verification = rebuildVerification(manifest, ctx.coverage, newReports);
    const { sources, changed } = rebuildSources(manifest, ctx.coverage, sourceAdditions, now);
    const changes: FileChange[] = [
      textChange('coverage/verification.json', verificationText(verification), '更新 coverage/verification.json'),
    ];
    if (changed) {
      changes.push(textChange('coverage/sources.json', sourcesText(sources), '更新 coverage/sources.json'));
    }
    return { verification, sources, changes };
  } catch (e) {
    if (e instanceof CoverageError) throw new OperationError(e.message);
    throw e;
  }
}

const ID_RE = /^[a-z0-9]+(-[a-z0-9]+)*$/;
const VARIANT_ID_RE = /^[a-z0-9]+(-[a-z0-9]+)*$/;
const URL_RE = /^https:\/\/\S+$/;
const WEIGHT_SLUGS: Record<number, string> = {
  100: 'thin',
  200: 'extralight',
  300: 'light',
  400: 'regular',
  500: 'medium',
  600: 'semibold',
  700: 'bold',
  800: 'extrabold',
  900: 'black',
};

export function cloneJson<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

export function nowIso(date: Date = new Date()): string {
  return date.toISOString().replace(/\.\d{3}Z$/, 'Z');
}

export function today(date: Date = new Date()): string {
  return date.toISOString().slice(0, 10);
}

export function weightSlug(weight: number): string {
  return WEIGHT_SLUGS[weight] ?? `w${weight}`;
}

export function variantIdFor(weight: number, style: FontStyle): string {
  return style === 'italic' ? `${weightSlug(weight)}-italic` : weightSlug(weight);
}

export function sanitizeFontFilename(input: string): string {
  const raw = input.split(/[/\\]/).pop() ?? '';
  const trimmed = raw.trim();
  if (!trimmed || trimmed.startsWith('.') || /[\u0000-\u001f]/.test(trimmed)) {
    throw new OperationError(`字体文件名不合法：${input}`);
  }
  const lower = trimmed.toLowerCase();
  if (!lower.endsWith('.ttf') && !lower.endsWith('.otf')) {
    throw new OperationError(`字体文件仅支持 .ttf / .otf：${input}`);
  }
  return trimmed.slice(0, -4) + lower.slice(-4);
}

function rawBaseOf(manifest: Manifest): string {
  const base = manifest.rawBaseUrl;
  return base.endsWith('/') ? base : `${base}/`;
}

function urlOf(manifest: Manifest, file: string): string {
  return rawBaseOf(manifest) + file;
}

function validateCommonStrings(font: {
  family: string;
  displayName: string;
  description: string;
  author: string;
  sourceUrl: string;
  originalDownloadUrl: string;
}): string[] {
  const errs: string[] = [];
  if (!font.family.trim()) errs.push('字体家族英文名不能为空');
  if (!font.displayName.trim()) errs.push('展示名称不能为空');
  if (!font.description.trim()) errs.push('简介不能为空');
  if (!font.author.trim()) errs.push('作者不能为空');
  if (!URL_RE.test(font.sourceUrl)) errs.push('官方项目地址必须是 https:// 开头的有效地址');
  if (!URL_RE.test(font.originalDownloadUrl)) errs.push('原始下载地址必须是 https:// 开头的有效地址');
  return errs;
}

function parseVariantMeta(
  parsed: ParsedFont,
  targetWeight: number | undefined,
  fallbackWeight?: number,
): { weight: number; style: FontStyle; variable: boolean; defaultWeight?: number; axes?: Axis[] } {
  const style: FontStyle = parsed.italic ? 'italic' : 'normal';
  if (parsed.variable) {
    const wght = parsed.axes?.find((a) => a.tag === 'wght');
    let weight = targetWeight ?? fallbackWeight ?? parsed.weight;
    if (wght) weight = Math.min(wght.max, Math.max(wght.min, weight));
    return { weight, style, variable: true, defaultWeight: parsed.weight, axes: parsed.axes };
  }
  return { weight: parsed.weight, style, variable: false };
}

function validatePreview(parsed: ParsedFont, preview: { latin?: string; chinese?: string }, path: string): string[] {
  const errs: string[] = [];
  for (const lang of ['latin', 'chinese'] as const) {
    const text = preview[lang];
    if (!text) continue;
    const missing = missingChars(parsed, text);
    if (missing.length) {
      errs.push(`${path} 的 ${lang} 预览文字存在字体未覆盖字符：${missing.join('')}`);
    }
  }
  return errs;
}

function deriveCopyrightNotice(text: string): string {
  const lines = text.split(/\r?\n/);
  const line = lines.find((l) => /copyright/i.test(l) && l.trim().length > 3);
  const picked = (line ?? lines.find((l) => l.trim().length > 0) ?? '').trim();
  return picked.slice(0, 200);
}

function checkLicenseText(name: LicenseName, text: string): string[] {
  const errs: string[] = [];
  if (!text.trim()) errs.push('必须提供许可证原文内容');
  if (isKnownLicense(name)) {
    for (const marker of LICENSE_MARKERS[name]) {
      if (!text.includes(marker)) errs.push(`许可证原文缺少关键文本 "${marker}"，请提供官方原始许可证文件`);
    }
  }
  return errs;
}

export function prependChangelog(existing: string, title: string, bullets: string[]): string {
  const lines = existing.replace(/\r\n/g, '\n').split('\n');
  const idx = lines.findIndex((l) => l.startsWith('## ['));
  const block = [`## ${title}`, '', ...bullets.map((b) => `- ${b}`), ''];
  if (idx === -1) {
    return [...lines, '', ...block].join('\n').replace(/\n{3,}$/, '\n');
  }
  return [...lines.slice(0, idx), ...block, ...lines.slice(idx)].join('\n');
}

function touchManifest(manifest: Manifest, now: Date): void {
  manifest.catalogVersion += 1;
  manifest.updatedAt = nowIso(now);
}

// ---------------------------------------------------------------------------
// 新增字体
// ---------------------------------------------------------------------------

export interface UploadedVariantDraft {
  filename: string;
  bytes: Uint8Array;
  parsed: ParsedFont;
  /** 可变字体的目标字重（对应 manifest variants[].weight） */
  targetWeight?: number;
  variantId?: string;
}

export interface AddFontDraft {
  id: string;
  family: string;
  displayName: string;
  category: Category;
  description: string;
  author: string;
  sourceUrl: string;
  originalDownloadUrl: string;
  preview: { latin: string; chinese?: string };
  license: {
    name: LicenseName;
    url?: string;
    evidence: string;
    copyrightNotice?: string;
    text: string;
    /** 仅当确有明确公开再分发授权时才为 true；个人私有字体默认为 false */
    redistributable?: boolean;
    author?: string;
  };
  /** 官方核验来源（写入 coverage/sources.json）；个人私有仓库可省略，自动生成私有收录说明 */
  sourceVerification?: {
    officialSource: string;
    documents: CoverageSourceDocument[];
    review: string;
  };
  variants: UploadedVariantDraft[];
  /** 兼容旧字段：新上传流程不强制要求公开再分发确认 */
  redistributableConfirmed?: boolean;
}

export async function planAddFont(ctx: OpContext, draft: AddFontDraft): Promise<OperationPlan> {
  const now = ctx.now ?? new Date();
  const manifest = cloneJson(ctx.manifest);
  const licensesIndex = cloneJson(ctx.licensesIndex);
  const errors: string[] = [];

  if (!ID_RE.test(draft.id) || draft.id.length < 2 || draft.id.length > 64) {
    errors.push('字体 ID 必须为 2–64 位小写字母、数字与连字符（如 noto-sans-sc）');
  }
  if (manifest.fonts.some((f) => f.id === draft.id)) errors.push(`字体 ID 已存在：${draft.id}`);
  if (!['chinese', 'english', 'mono'].includes(draft.category)) errors.push('字体分类不合法');
  errors.push(...validateCommonStrings(draft));
  if (!draft.preview.latin.trim()) errors.push('拉丁预览文字不能为空');
  if (!draft.license.name.trim()) errors.push('许可证名称不能为空');
  errors.push(...checkLicenseText(draft.license.name, draft.license.text));
  if (!draft.license.evidence.trim() || draft.license.evidence.trim().length < 10) {
    errors.push('收录依据 / 版权与授权说明至少 10 个字符');
  }
  if (!draft.variants.length) errors.push('至少上传一个字体文件');

  // 许可证文件：内容完全相同则复用已有文件，否则按许可类型写入对应目录
  const licenseBytes = new TextEncoder().encode(draft.license.text);
  const licenseSha = await sha256Hex(licenseBytes);
  const known = isKnownLicense(draft.license.name);
  const reusable = Object.values(licensesIndex.fonts).find(
    (entry) => entry.license === draft.license.name && entry.sha256 === licenseSha,
  );
  const licenseFile = reusable
    ? reusable.file
    : `licenses/${known ? LICENSE_DIRS[draft.license.name] : CUSTOM_LICENSE_DIR}/${draft.id}-${known ? LICENSE_FILE_SUFFIX[draft.license.name] : 'LICENSE.txt'}`;
  const defaultDocuments: CoverageSourceDocument[] = draft.sourceVerification?.documents?.length
    ? draft.sourceVerification.documents
    : [{ url: `${REPO_URL}/blob/${BRANCH}/${licenseFile}`, sha256: licenseSha }];
  const sourceEntry = makeSourceEntry({
    id: draft.id,
    officialSource: draft.sourceVerification?.officialSource ?? draft.sourceUrl,
    documents: defaultDocuments,
    review: draft.sourceVerification?.review ?? '个人私有字体仓库收录，保留版权与许可证信息以便追溯；未进行公开分发审核。',
  });
  errors.push(...validateSourceEntry(sourceEntry).map((e) => `官方核验来源：${e}`));

  // 预先检查文件冲突
  const existingShas = new Set(manifest.fonts.flatMap((f) => f.variants.map((v) => v.sha256)));
  const existingPaths = new Set(manifest.fonts.flatMap((f) => f.variants.map((v) => v.file)));
  const seenNames = new Set<string>();
  const seenVariantIds = new Set<string>();

  const variants: Variant[] = [];
  const fontChanges: FileChange[] = [];
  const newReports = new Map<string, VariantCoverageReport>();
  for (const item of draft.variants) {
    let filename: string;
    try {
      filename = sanitizeFontFilename(item.filename);
    } catch (e) {
      errors.push((e as Error).message);
      continue;
    }
    const ext = filename.slice(filename.lastIndexOf('.') + 1).toLowerCase();
    if (ext !== item.parsed.format) {
      errors.push(`${filename} 的扩展名与字体实际格式（${item.parsed.format}）不一致`);
    }
    if (seenNames.has(filename.toLowerCase())) errors.push(`同一家族内文件名重复：${filename}`);
    seenNames.add(filename.toLowerCase());

    const file = `fonts/${draft.category}/${draft.id}/${filename}`;
    if (existingPaths.has(file)) errors.push(`字体文件路径已存在：${file}`);
    const sha256 = await sha256Hex(item.bytes);
    if (existingShas.has(sha256)) errors.push(`已存在内容完全相同的字体文件（SHA-256 相同）：${filename}`);
    const meta = parseVariantMeta(item.parsed, item.targetWeight);
    let vid = item.variantId?.trim() || variantIdFor(meta.weight, meta.style);
    if (!VARIANT_ID_RE.test(vid)) errors.push(`变体 ID 不合法：${vid}`);
    if (seenVariantIds.has(vid)) errors.push(`变体 ID 重复：${vid}（可变字体只有一个文件时请使用独立 ID，如 regular）`);
    seenVariantIds.add(vid);

    errors.push(...validatePreview(item.parsed, draft.preview, filename));

    const report = variantCoverageReport(vid, sha256, item.parsed.cmap, ctx.coverage.profile);
    newReports.set(`${draft.id}\u0000${vid}`, report);
    const variant: Variant = {
      id: vid,
      weight: meta.weight,
      style: meta.style,
      format: item.parsed.format,
      file,
      url: urlOf(manifest, file),
      size: item.bytes.length,
      sha256,
      variable: meta.variable,
      ...(meta.variable ? { defaultWeight: meta.defaultWeight, axes: meta.axes } : {}),
      coverage: report.coverage,
    };
    variants.push(variant);
    fontChanges.push(binaryChange(file, item.bytes, `新增字体文件 ${filename}`));
  }

  if (errors.length) throw new OperationError('新增字体信息校验未通过', errors);

  if (!reusable) {
    fontChanges.push(binaryChange(licenseFile, licenseBytes, `新增许可证原文 ${basename(licenseFile)}`));
  }

  const license: FontLicense = {
    name: draft.license.name,
    url: draft.license.url?.trim() || LICENSE_URLS[draft.license.name as keyof typeof LICENSE_URLS] || `${REPO_URL}/blob/${BRANCH}/${licenseFile}`,
    file: licenseFile,
    redistributable: known ? true : draft.license.redistributable === true,
    evidence: draft.license.evidence.trim(),
  };
  if (!known && !licensesIndex.licenseDefinitions[license.name]) {
    licensesIndex.licenseDefinitions[license.name] = {
      name: draft.license.author?.trim() || license.name,
      url: license.url,
      redistributable: false,
      osiApproved: false,
      note: '个人私有字体仓库自定义/未明确授权记录，仅供追溯，不代表允许公开再分发。',
    };
  }

  const entry: FontEntry = {
    id: draft.id,
    family: draft.family.trim(),
    displayName: draft.displayName.trim(),
    category: draft.category,
    description: draft.description.trim(),
    author: draft.author.trim(),
    sourceUrl: draft.sourceUrl.trim(),
    originalDownloadUrl: draft.originalDownloadUrl.trim(),
    license,
    preview: {
      latin: draft.preview.latin.trim(),
      ...(draft.preview.chinese?.trim() ? { chinese: draft.preview.chinese.trim() } : {}),
    },
    variants,
    coverage: familyCoverage(variants, ctx.coverage.profile),
  };

  const copyrightNotice = (draft.license.copyrightNotice?.trim() || deriveCopyrightNotice(draft.license.text)).slice(0, 200);
  if (!licensesIndex.fonts[draft.id]) {
    licensesIndex.fonts[draft.id] = {
      font: entry.family,
      license: license.name,
      file: licenseFile,
      copyrightNotice,
      sha256: licenseSha,
    };
  }
  licensesIndex.updatedAt = nowIso(now);
  manifest.fonts.push(entry);
  touchManifest(manifest, now);
  const cov = finalizeCoverage(manifest, ctx, now, newReports, new Map([[entry.id, sourceEntry]]));

  const variantText = variants
    .map((v) => `${v.id}（${v.weight}${v.style === 'italic' ? ' italic' : ''}${v.variable ? ' 可变' : ''}）`)
    .join('、');
  const changelog = prependChangelog(
    ctx.readText?.('CHANGELOG.md') ?? '',
    `[catalog v${manifest.catalogVersion}] - ${today(now)}`,
    [
      `新增字体「${entry.displayName}」（\`${entry.id}\`，${entry.category}），包含 ${variants.length} 个字体文件：${variantText}。`,
      `许可证：${license.name}（\`${license.file}\`）。`,
    ],
  );
  const changes: FileChange[] = [
    ...fontChanges,
    textChange('manifest.json', `${JSON.stringify(manifest, null, 2)}\n`, '更新 manifest.json'),
    textChange('licenses/licenses.json', `${JSON.stringify(licensesIndex, null, 2)}\n`, '更新 licenses/licenses.json'),
    ...cov.changes,
  ];

  return {
    manifest,
    licensesIndex,
    verification: cov.verification,
    sources: cov.sources,
    changes,
    changelog,
    commitMessage: `feat(catalog): 新增字体 ${entry.displayName}（${entry.id}）`,
    summary: `新增字体家族 ${entry.displayName}，${variants.length} 个字体文件，许可证 ${license.name}`,
    kind: 'add-font',
  };
}

// ---------------------------------------------------------------------------
// 编辑字体
// ---------------------------------------------------------------------------

export interface EditFontPatch {
  family?: string;
  displayName?: string;
  category?: Category;
  description?: string;
  author?: string;
  sourceUrl?: string;
  originalDownloadUrl?: string;
  preview?: { latin?: string; chinese?: string | null };
  license?: { name?: LicenseName; url?: string; evidence?: string; text?: string; copyrightNotice?: string; redistributable?: boolean };
  variants?: Array<{ id: string; newId?: string; weight?: number }>;
  /** 官方核验来源（coverage/sources.json） */
  coverageSource?: {
    officialSource?: string;
    documents?: CoverageSourceDocument[];
    review?: string;
  };
}

export async function planEditFont(ctx: OpContext, fontId: string, patch: EditFontPatch): Promise<OperationPlan> {
  const now = ctx.now ?? new Date();
  const manifest = cloneJson(ctx.manifest);
  const licensesIndex = cloneJson(ctx.licensesIndex);
  const font = manifest.fonts.find((f) => f.id === fontId);
  if (!font) throw new OperationError(`字体不存在：${fontId}`);
  const errors: string[] = [];
  const changes: FileChange[] = [];
  const notes: string[] = [];

  const oldCategory = font.category;
  const oldLicense = cloneJson(font.license);
  const oldLicenseEntry = cloneJson(licensesIndex.fonts[fontId]);
  const oldSourceEntry = ctx.coverage.sources?.fonts?.find((entry) => entry.id === fontId);
  const sourceAdditions = new Map<string, CoverageSourceFont>();

  if (patch.family !== undefined) font.family = patch.family.trim();
  if (patch.displayName !== undefined) font.displayName = patch.displayName.trim();
  if (patch.description !== undefined) font.description = patch.description.trim();
  if (patch.author !== undefined) font.author = patch.author.trim();
  if (patch.sourceUrl !== undefined) font.sourceUrl = patch.sourceUrl.trim();
  if (patch.originalDownloadUrl !== undefined) font.originalDownloadUrl = patch.originalDownloadUrl.trim();
  if (patch.category !== undefined) {
    if (!['chinese', 'english', 'mono'].includes(patch.category)) errors.push('字体分类不合法');
    else font.category = patch.category;
  }
  errors.push(...validateCommonStrings(font));

  // 预览文字
  if (patch.preview) {
    if (patch.preview.latin !== undefined) font.preview.latin = patch.preview.latin.trim();
    if (patch.preview.chinese !== undefined) {
      if (patch.preview.chinese === null || patch.preview.chinese.trim() === '') delete font.preview.chinese;
      else font.preview.chinese = patch.preview.chinese.trim();
    }
    if (!font.preview.latin.trim()) errors.push('拉丁预览文字不能为空');
  }

  // 许可证
  if (patch.license) {
    const nextName = patch.license.name ?? font.license.name;
    if (!nextName.trim()) errors.push('许可证类型不合法');
    if (patch.license.url !== undefined) font.license.url = patch.license.url.trim();
    if (patch.license.evidence !== undefined) font.license.evidence = patch.license.evidence.trim();
    if (font.license.evidence.trim().length < 10) errors.push('收录依据至少 10 个字符');
    if (patch.license.url !== undefined && !URL_RE.test(font.license.url)) {
      errors.push('许可证地址必须是 https:// 开头的有效地址');
    }
    const nameChanged = nextName !== oldLicense.name;
    const textProvided = patch.license.text !== undefined;
    if (nameChanged || textProvided) {
      const text = patch.license.text ?? '';
      if (!textProvided) {
        errors.push('更换许可证类型时必须同时提供新的许可证原文');
      } else {
        errors.push(...checkLicenseText(nextName, text));
        const bytes = new TextEncoder().encode(text);
        const sha = await sha256Hex(bytes);
        const reusable = Object.values(licensesIndex.fonts).find(
          (e) => e.license === nextName && e.sha256 === sha && e.file !== oldLicense.file,
        );
        let file = oldLicense.file;
        if (reusable) {
          file = reusable.file;
        } else if (nameChanged || !oldLicense.file.startsWith(`licenses/${isKnownLicense(nextName) ? LICENSE_DIRS[nextName] : CUSTOM_LICENSE_DIR}/`)) {
          const dir = isKnownLicense(nextName) ? LICENSE_DIRS[nextName] : CUSTOM_LICENSE_DIR;
          const suffix = isKnownLicense(nextName) ? LICENSE_FILE_SUFFIX[nextName] : 'LICENSE.txt';
          file = `licenses/${dir}/${fontId}-${suffix}`;
          changes.push(binaryChange(file, bytes, `新增许可证原文 ${basename(file)}`));
        } else {
          changes.push(binaryChange(file, bytes, `更新许可证原文 ${basename(file)}`));
        }
        // 旧许可证文件不再被任何字体引用时删除（共享许可证保护）
        if (file !== oldLicense.file) {
          const stillUsed = manifest.fonts.some((f) => f.id !== fontId && f.license.file === oldLicense.file);
          if (!stillUsed) changes.push(deleteChange(oldLicense.file, `删除不再被引用的许可证 ${basename(oldLicense.file)}`));
        }
        font.license.name = nextName;
        font.license.file = file;
        font.license.redistributable = isKnownLicense(nextName) ? true : patch.license.redistributable === true;
        if (!isKnownLicense(nextName) && !licensesIndex.licenseDefinitions[nextName]) {
          licensesIndex.licenseDefinitions[nextName] = {
            name: nextName,
            url: font.license.url,
            redistributable: false,
            osiApproved: false,
            note: '个人私有字体仓库自定义/未明确授权记录。',
          };
        }
        licensesIndex.fonts[fontId] = {
          font: font.family,
          license: nextName,
          file,
          copyrightNotice: (patch.license.copyrightNotice?.trim() || oldLicenseEntry?.copyrightNotice || deriveCopyrightNotice(text)).slice(0, 200),
          sha256: sha,
        };
        notes.push(`许可证更新为 ${nextName}`);
      }
    }
    if (patch.license.copyrightNotice !== undefined && licensesIndex.fonts[fontId]) {
      licensesIndex.fonts[fontId].copyrightNotice = patch.license.copyrightNotice.trim().slice(0, 200);
      if (!licensesIndex.fonts[fontId].copyrightNotice) errors.push('copyrightNotice 不能为空');
    }
  }
  if (licensesIndex.fonts[fontId]) licensesIndex.fonts[fontId].font = font.family;

  // 官方核验来源（coverage/sources.json）
  if (patch.coverageSource) {
    const nextSource = makeSourceEntry({
      id: fontId,
      officialSource: patch.coverageSource.officialSource ?? oldSourceEntry?.officialSource ?? font.sourceUrl,
      documents: patch.coverageSource.documents ?? oldSourceEntry?.documents ?? [],
      review: patch.coverageSource.review ?? oldSourceEntry?.review ?? '',
    });
    const sourceErrs = validateSourceEntry(nextSource);
    if (sourceErrs.length) {
      errors.push(...sourceErrs.map((e) => `官方核验来源：${e}`));
    } else if (JSON.stringify(nextSource) !== JSON.stringify(oldSourceEntry)) {
      sourceAdditions.set(fontId, nextSource);
      notes.push('更新官方核验来源（coverage/sources.json）');
    }
  }

  // 分类迁移：字体文件与下载地址必须同步移动
  if (font.category !== oldCategory) {
    if (!ctx.readBytes) throw new OperationError('缺少读取仓库文件的能力，无法迁移分类目录');
    for (const v of font.variants) {
      const newFile = `fonts/${font.category}/${font.id}/${basename(v.file)}`;
      if (newFile === v.file) continue;
      const bytes = await ctx.readBytes(v.file);
      changes.push(binaryChange(newFile, bytes, `迁移字体文件 ${basename(v.file)}`));
      changes.push(deleteChange(v.file, `删除旧路径 ${v.file}`));
      v.file = newFile;
      v.url = urlOf(manifest, newFile);
    }
    notes.push(`分类由 ${oldCategory} 迁移为 ${font.category}，已同步移动 ${font.variants.length} 个字体文件`);
  }

  // 变体元数据编辑（仅可变字体允许修改目标字重；ID 可重命名）
  if (patch.variants?.length) {
    for (const pv of patch.variants) {
      const v = font.variants.find((item) => item.id === pv.id);
      if (!v) {
        errors.push(`变体不存在：${pv.id}`);
        continue;
      }
      if (pv.weight !== undefined && pv.weight !== v.weight) {
        if (!v.variable) {
          errors.push(`${pv.id} 为静态字体，字重由字体文件 OS/2 表决定，请替换文件而不是直接修改字重`);
        } else {
          const wght = v.axes?.find((a) => a.tag === 'wght');
          const min = wght?.min ?? 1;
          const max = wght?.max ?? 1000;
          if (pv.weight < min || pv.weight > max) errors.push(`${pv.id} 目标字重必须在 ${min}–${max} 之间`);
          else {
            v.weight = Math.round(pv.weight);
            notes.push(`变体 ${pv.id} 目标字重调整为 ${v.weight}`);
          }
        }
      }
      if (pv.newId && pv.newId !== v.id) {
        if (!VARIANT_ID_RE.test(pv.newId)) errors.push(`变体 ID 不合法：${pv.newId}`);
        else if (font.variants.some((item) => item.id === pv.newId)) errors.push(`变体 ID 已存在：${pv.newId}`);
        else {
          notes.push(`变体 ${v.id} 重命名为 ${pv.newId}`);
          v.id = pv.newId;
        }
      }
    }
  }

  if (errors.length) throw new OperationError('字体信息校验未通过', errors);

  if (licensesIndex.fonts[fontId]) {
    licensesIndex.fonts[fontId].license = font.license.name;
    licensesIndex.fonts[fontId].file = font.license.file;
  }
  licensesIndex.updatedAt = nowIso(now);
  touchManifest(manifest, now);
  const cov = finalizeCoverage(manifest, ctx, now, new Map(), sourceAdditions);

  const changelog = prependChangelog(
    ctx.readText?.('CHANGELOG.md') ?? '',
    `[catalog v${manifest.catalogVersion}] - ${today(now)}`,
    [`更新字体「${font.displayName}」（\`${font.id}\`）的元数据。`, ...notes.map((n) => `${n}。`)],
  );

  changes.push(
    textChange('manifest.json', `${JSON.stringify(manifest, null, 2)}\n`, '更新 manifest.json'),
    textChange('licenses/licenses.json', `${JSON.stringify(licensesIndex, null, 2)}\n`, '更新 licenses/licenses.json'),
    ...cov.changes,
  );

  return {
    manifest,
    licensesIndex,
    verification: cov.verification,
    sources: cov.sources,
    changes,
    changelog,
    commitMessage: `chore(catalog): 更新字体 ${font.displayName}（${font.id}）`,
    summary: notes.length ? `更新字体 ${font.displayName}：${notes.join('；')}` : `更新字体 ${font.displayName} 的元数据`,
    kind: 'edit-font',
  };
}

// ---------------------------------------------------------------------------
// 替换字体文件
// ---------------------------------------------------------------------------

export interface ReplaceVariantInput {
  fontId: string;
  variantId: string;
  filename?: string;
  bytes: Uint8Array;
  parsed: ParsedFont;
  targetWeight?: number;
}

export async function planReplaceVariant(ctx: OpContext, input: ReplaceVariantInput): Promise<OperationPlan> {
  const now = ctx.now ?? new Date();
  const manifest = cloneJson(ctx.manifest);
  const licensesIndex = cloneJson(ctx.licensesIndex);
  const font = manifest.fonts.find((f) => f.id === input.fontId);
  if (!font) throw new OperationError(`字体不存在：${input.fontId}`);
  const variant = font.variants.find((v) => v.id === input.variantId);
  if (!variant) throw new OperationError(`变体不存在：${input.variantId}`);

  const errors: string[] = [];
  let filename: string;
  try {
    filename = sanitizeFontFilename(input.filename ?? basename(variant.file));
  } catch (e) {
    throw new OperationError((e as Error).message);
  }
  const ext = filename.slice(filename.lastIndexOf('.') + 1).toLowerCase();
  if (ext !== input.parsed.format) errors.push(`文件扩展名与字体实际格式（${input.parsed.format}）不一致`);
  const newFile = `fonts/${font.category}/${font.id}/${filename}`;
  if (font.variants.some((v) => v.id !== variant.id && v.file === newFile)) {
    errors.push(`目标路径已被同家族其他变体占用：${newFile}`);
  }
  const sha256 = await sha256Hex(input.bytes);
  if (manifest.fonts.some((f) => f.variants.some((v) => v !== variant && v.sha256 === sha256))) {
    errors.push('仓库中已存在内容完全相同的字体文件（SHA-256 相同）');
  }
  const meta = parseVariantMeta(input.parsed, input.targetWeight, variant.weight);
  errors.push(...validatePreview(input.parsed, font.preview, filename));
  if (errors.length) throw new OperationError('替换文件校验未通过', errors);

  const oldFile = variant.file;
  const changes: FileChange[] = [binaryChange(newFile, input.bytes, `替换字体文件 ${filename}`)];
  if (newFile !== oldFile) changes.push(deleteChange(oldFile, `删除旧文件 ${oldFile}`));

  const report = variantCoverageReport(variant.id, sha256, input.parsed.cmap, ctx.coverage.profile);
  variant.weight = meta.weight;
  variant.style = meta.style;
  variant.format = input.parsed.format;
  variant.file = newFile;
  variant.url = urlOf(manifest, newFile);
  variant.size = input.bytes.length;
  variant.sha256 = sha256;
  variant.variable = meta.variable;
  variant.coverage = report.coverage;
  if (meta.variable) {
    variant.defaultWeight = meta.defaultWeight;
    variant.axes = meta.axes;
  } else {
    delete variant.defaultWeight;
    delete variant.axes;
  }
  font.coverage = familyCoverage(font.variants, ctx.coverage.profile);

  touchManifest(manifest, now);
  licensesIndex.updatedAt = nowIso(now);
  const cov = finalizeCoverage(
    manifest,
    ctx,
    now,
    new Map([[`${font.id}\u0000${variant.id}`, report]]),
  );
  const changelog = prependChangelog(
    ctx.readText?.('CHANGELOG.md') ?? '',
    `[catalog v${manifest.catalogVersion}] - ${today(now)}`,
    [
      `替换字体「${font.displayName}」（\`${font.id}\`）的变体 \`${variant.id}\` 文件为 \`${newFile}\`（${variant.size} 字节，SHA-256 ${sha256.slice(0, 12)}…）。`,
    ],
  );
  changes.push(
    textChange('manifest.json', `${JSON.stringify(manifest, null, 2)}\n`, '更新 manifest.json'),
    textChange('licenses/licenses.json', `${JSON.stringify(licensesIndex, null, 2)}\n`, '更新 licenses/licenses.json'),
    ...cov.changes,
  );

  return {
    manifest,
    licensesIndex,
    verification: cov.verification,
    sources: cov.sources,
    changes,
    changelog,
    commitMessage: `fix(catalog): 替换字体文件 ${font.displayName} · ${variant.id}`,
    summary: `替换 ${font.displayName} 的 ${variant.id} 文件：${oldFile}${newFile !== oldFile ? ` → ${newFile}` : ''}`,
    kind: 'replace-variant',
  };
}

// ---------------------------------------------------------------------------
// 新增字重（变体）
// ---------------------------------------------------------------------------

export interface AddVariantInput {
  fontId: string;
  filename: string;
  bytes: Uint8Array;
  parsed: ParsedFont;
  targetWeight?: number;
  variantId?: string;
}

export async function planAddVariant(ctx: OpContext, input: AddVariantInput): Promise<OperationPlan> {
  const now = ctx.now ?? new Date();
  const manifest = cloneJson(ctx.manifest);
  const licensesIndex = cloneJson(ctx.licensesIndex);
  const font = manifest.fonts.find((f) => f.id === input.fontId);
  if (!font) throw new OperationError(`字体不存在：${input.fontId}`);
  const errors: string[] = [];
  let filename: string;
  try {
    filename = sanitizeFontFilename(input.filename);
  } catch (e) {
    throw new OperationError((e as Error).message);
  }
  const ext = filename.slice(filename.lastIndexOf('.') + 1).toLowerCase();
  if (ext !== input.parsed.format) errors.push(`文件扩展名与字体实际格式（${input.parsed.format}）不一致`);
  const file = `fonts/${font.category}/${font.id}/${filename}`;
  if (manifest.fonts.some((f) => f.variants.some((v) => v.file === file))) errors.push(`字体文件路径已存在：${file}`);
  const sha256 = await sha256Hex(input.bytes);
  if (manifest.fonts.some((f) => f.variants.some((v) => v.sha256 === sha256))) {
    errors.push('仓库中已存在内容完全相同的字体文件（SHA-256 相同）');
  }
  const meta = parseVariantMeta(input.parsed, input.targetWeight);
  const vid = input.variantId?.trim() || variantIdFor(meta.weight, meta.style);
  if (!VARIANT_ID_RE.test(vid)) errors.push(`变体 ID 不合法：${vid}`);
  if (font.variants.some((v) => v.id === vid)) errors.push(`变体 ID 已存在：${vid}`);
  errors.push(...validatePreview(input.parsed, font.preview, filename));
  if (errors.length) throw new OperationError('新增字重校验未通过', errors);

  const report = variantCoverageReport(vid, sha256, input.parsed.cmap, ctx.coverage.profile);
  const variant: Variant = {
    id: vid,
    weight: meta.weight,
    style: meta.style,
    format: input.parsed.format,
    file,
    url: urlOf(manifest, file),
    size: input.bytes.length,
    sha256,
    variable: meta.variable,
    ...(meta.variable ? { defaultWeight: meta.defaultWeight, axes: meta.axes } : {}),
    coverage: report.coverage,
  };
  font.variants.push(variant);
  font.coverage = familyCoverage(font.variants, ctx.coverage.profile);
  touchManifest(manifest, now);
  licensesIndex.updatedAt = nowIso(now);
  const cov = finalizeCoverage(
    manifest,
    ctx,
    now,
    new Map([[`${font.id}\u0000${variant.id}`, report]]),
  );

  const changelog = prependChangelog(
    ctx.readText?.('CHANGELOG.md') ?? '',
    `[catalog v${manifest.catalogVersion}] - ${today(now)}`,
    [`为字体「${font.displayName}」（\`${font.id}\`）新增变体 \`${variant.id}\`（${filename}，${variant.size} 字节）。`],
  );

  const changes: FileChange[] = [
    binaryChange(file, input.bytes, `新增字重文件 ${filename}`),
    textChange('manifest.json', `${JSON.stringify(manifest, null, 2)}\n`, '更新 manifest.json'),
    textChange('licenses/licenses.json', `${JSON.stringify(licensesIndex, null, 2)}\n`, '更新 licenses/licenses.json'),
    ...cov.changes,
  ];

  return {
    manifest,
    licensesIndex,
    verification: cov.verification,
    sources: cov.sources,
    changes,
    changelog,
    commitMessage: `feat(catalog): 为 ${font.displayName} 新增字重 ${variant.id}`,
    summary: `为 ${font.displayName} 新增变体 ${variant.id}（${filename}）`,
    kind: 'add-variant',
  };
}

// ---------------------------------------------------------------------------
// 删除变体
// ---------------------------------------------------------------------------

export async function planDeleteVariant(ctx: OpContext, fontId: string, variantId: string): Promise<OperationPlan> {
  const now = ctx.now ?? new Date();
  const manifest = cloneJson(ctx.manifest);
  const licensesIndex = cloneJson(ctx.licensesIndex);
  const font = manifest.fonts.find((f) => f.id === fontId);
  if (!font) throw new OperationError(`字体不存在：${fontId}`);
  const variant = font.variants.find((v) => v.id === variantId);
  if (!variant) throw new OperationError(`变体不存在：${variantId}`);
  if (font.variants.length <= 1) {
    throw new OperationError('这是该字体家族唯一的变体，请使用「删除整个字体家族」');
  }
  font.variants = font.variants.filter((v) => v.id !== variantId);
  font.coverage = familyCoverage(font.variants, ctx.coverage.profile);
  touchManifest(manifest, now);
  licensesIndex.updatedAt = nowIso(now);
  const cov = finalizeCoverage(manifest, ctx, now, new Map());

  const changelog = prependChangelog(
    ctx.readText?.('CHANGELOG.md') ?? '',
    `[catalog v${manifest.catalogVersion}] - ${today(now)}`,
    [`删除字体「${font.displayName}」（\`${font.id}\`）的变体 \`${variant.id}\`（\`${variant.file}\`）。`],
  );

  const changes: FileChange[] = [
    deleteChange(variant.file, `删除字体文件 ${variant.file}`),
    textChange('manifest.json', `${JSON.stringify(manifest, null, 2)}\n`, '更新 manifest.json'),
    textChange('licenses/licenses.json', `${JSON.stringify(licensesIndex, null, 2)}\n`, '更新 licenses/licenses.json'),
    ...cov.changes,
  ];

  return {
    manifest,
    licensesIndex,
    verification: cov.verification,
    sources: cov.sources,
    changes,
    changelog,
    commitMessage: `chore(catalog): 删除 ${font.displayName} 的变体 ${variant.id}`,
    summary: `删除 ${font.displayName} 的变体 ${variant.id}（${variant.file}），保留其余 ${font.variants.length} 个字重`,
    kind: 'delete-variant',
  };
}

// ---------------------------------------------------------------------------
// 删除字体家族
// ---------------------------------------------------------------------------

export interface FamilyImpact {
  font: FontEntry;
  files: Array<{ path: string; size: number }>;
  totalBytes: number;
  licenseFile: string;
  licenseSharedWith: string[];
  licenseWillDelete: boolean;
}

export function familyImpact(manifest: Manifest, fontId: string): FamilyImpact {
  const font = manifest.fonts.find((f) => f.id === fontId);
  if (!font) throw new OperationError(`字体不存在：${fontId}`);
  const licenseSharedWith = manifest.fonts
    .filter((f) => f.id !== fontId && f.license.file === font.license.file)
    .map((f) => f.id);
  return {
    font,
    files: font.variants.map((v) => ({ path: v.file, size: v.size })),
    totalBytes: font.variants.reduce((s, v) => s + v.size, 0),
    licenseFile: font.license.file,
    licenseSharedWith,
    licenseWillDelete: licenseSharedWith.length === 0,
  };
}

export interface BatchDeleteImpact {
  fonts: FontEntry[];
  files: Array<{ path: string; size: number }>;
  totalBytes: number;
  licensesToDelete: string[];
  licensesToKeep: Array<{ file: string; sharedWith: string[] }>;
}

/** 计算删除一个或多个字体家族的影响：文件、总大小以及许可证的删除/保留情况。 */
export function familiesImpact(manifest: Manifest, fontIds: string[]): BatchDeleteImpact {
  const ids = [...new Set(fontIds)];
  if (!ids.length) throw new OperationError('请选择要删除的字体家族');
  const fonts = ids.map((id) => {
    const font = manifest.fonts.find((f) => f.id === id);
    if (!font) throw new OperationError(`字体不存在：${id}`);
    return font;
  });
  const remaining = manifest.fonts.filter((f) => !ids.includes(f.id));
  const files = fonts.flatMap((font) => font.variants.map((v) => ({ path: v.file, size: v.size })));
  const licensesToDelete: string[] = [];
  const licensesToKeep: Array<{ file: string; sharedWith: string[] }> = [];
  for (const file of new Set(fonts.map((f) => f.license.file))) {
    const sharedWith = remaining.filter((f) => f.license.file === file).map((f) => f.id);
    if (sharedWith.length) licensesToKeep.push({ file, sharedWith });
    else licensesToDelete.push(file);
  }
  return {
    fonts,
    files,
    totalBytes: files.reduce((sum, file) => sum + file.size, 0),
    licensesToDelete,
    licensesToKeep,
  };
}

export async function planDeleteFamilies(ctx: OpContext, fontIds: string[]): Promise<OperationPlan> {
  const ids = [...new Set(fontIds)];
  if (!ids.length) throw new OperationError('请选择要删除的字体家族');
  const now = ctx.now ?? new Date();
  const manifest = cloneJson(ctx.manifest);
  const licensesIndex = cloneJson(ctx.licensesIndex);
  const impact = familiesImpact(ctx.manifest, ids);
  if (manifest.fonts.length - ids.length <= 0) {
    throw new OperationError('manifest 至少需要保留一个字体家族，无法删除全部字体');
  }

  manifest.fonts = manifest.fonts.filter((f) => !ids.includes(f.id));
  for (const id of ids) delete licensesIndex.fonts[id];
  licensesIndex.updatedAt = nowIso(now);
  touchManifest(manifest, now);
  const cov = finalizeCoverage(manifest, ctx, now, new Map());

  const changes: FileChange[] = impact.files.map((f) => deleteChange(f.path, `删除字体文件 ${f.path}`));
  const single = impact.fonts.length === 1 ? impact.fonts[0] : null;
  const names = impact.fonts.map((f) => `${f.displayName}（${f.id}）`).join('、');
  const notes: string[] = [];
  if (single) {
    notes.push(`删除字体家族「${single.displayName}」（\`${single.id}\`）及其 ${single.variants.length} 个字体文件。`);
    for (const file of impact.licensesToDelete) {
      changes.push(deleteChange(file, `删除专属许可证 ${file}`));
      notes.push(`许可证 \`${file}\` 不再被其他字体引用，同步删除。`);
    }
    for (const kept of impact.licensesToKeep) {
      notes.push(`许可证 \`${kept.file}\` 仍被 ${kept.sharedWith.join('、')} 使用，予以保留。`);
    }
  } else {
    notes.push(`批量删除 ${impact.fonts.length} 个字体家族：${names}，共 ${impact.files.length} 个字体文件。`);
    for (const file of impact.licensesToDelete) {
      changes.push(deleteChange(file, `删除专属许可证 ${file}`));
    }
    if (impact.licensesToDelete.length) {
      notes.push(`许可证 ${impact.licensesToDelete.map((f) => `\`${f}\``).join('、')} 不再被其他字体引用，同步删除。`);
    }
    for (const kept of impact.licensesToKeep) {
      notes.push(`许可证 \`${kept.file}\` 仍被 ${kept.sharedWith.join('、')} 使用，予以保留。`);
    }
  }

  const changelog = prependChangelog(
    ctx.readText?.('CHANGELOG.md') ?? '',
    `[catalog v${manifest.catalogVersion}] - ${today(now)}`,
    notes,
  );

  changes.push(
    textChange('manifest.json', `${JSON.stringify(manifest, null, 2)}\n`, '更新 manifest.json'),
    textChange('licenses/licenses.json', `${JSON.stringify(licensesIndex, null, 2)}\n`, '更新 licenses/licenses.json'),
    ...cov.changes,
  );

  const licenseNote = impact.licensesToDelete.length ? '，并删除专属许可证' : '，保留共用许可证';
  return {
    manifest,
    licensesIndex,
    verification: cov.verification,
    sources: cov.sources,
    changes,
    changelog,
    commitMessage: single
      ? `chore(catalog): 删除字体家族 ${single.displayName}（${single.id}）`
      : `chore(catalog): 批量删除 ${impact.fonts.length} 个字体家族`,
    summary: single
      ? `删除字体家族 ${single.displayName}：${single.variants.length} 个文件，${impact.totalBytes} 字节${licenseNote}`
      : `批量删除 ${impact.fonts.length} 个字体家族（${ids.join('、')}）：${impact.files.length} 个文件，${impact.totalBytes} 字节${licenseNote}`,
    kind: 'delete-family',
  };
}

export async function planDeleteFamily(ctx: OpContext, fontId: string): Promise<OperationPlan> {
  return planDeleteFamilies(ctx, [fontId]);
}

/** 把生成的 CHANGELOG 新内容写入提交变更（plan.changelog 基于传入的旧 CHANGELOG 生成，已保留历史）。 */
export function withChangelog(plan: OperationPlan): OperationPlan {
  const changes = plan.changes.filter((c) => c.path !== 'CHANGELOG.md');
  changes.push(textChange('CHANGELOG.md', plan.changelog, '更新 CHANGELOG.md'));
  return { ...plan, changes };
}

// ---------------------------------------------------------------------------
// 禁用 / 启用字体（仅影响手机端展示）
// ---------------------------------------------------------------------------

export async function planSetFontsDisabled(
  ctx: OpContext,
  fontIds: string[],
  disabled: boolean,
): Promise<OperationPlan> {
  const uniqueIds = [...new Set(fontIds)];
  if (!uniqueIds.length) throw new OperationError('请选择要操作的字体');
  const now = ctx.now ?? new Date();
  const manifest = cloneJson(ctx.manifest);
  const targets: FontEntry[] = [];
  for (const fontId of uniqueIds) {
    const font = manifest.fonts.find((f) => f.id === fontId);
    if (!font) throw new OperationError(`字体不存在：${fontId}`);
    if (Boolean(font.disabled) === disabled) continue;
    if (disabled) font.disabled = true;
    else delete font.disabled;
    targets.push(font);
  }
  if (!targets.length) {
    if (uniqueIds.length === 1) {
      const font = manifest.fonts.find((f) => f.id === uniqueIds[0])!;
      throw new OperationError(
        disabled ? `字体「${font.displayName}」已经处于禁用状态` : `字体「${font.displayName}」已经处于启用状态`,
      );
    }
    throw new OperationError(disabled ? '所选字体均已处于禁用状态' : '所选字体均已处于启用状态');
  }

  touchManifest(manifest, now);
  const cov = finalizeCoverage(manifest, ctx, now, new Map());

  const action = disabled ? '禁用' : '启用';
  const single = targets.length === 1 ? targets[0] : null;
  const names = targets.map((f) => `${f.displayName}（${f.id}）`).join('、');
  const changelog = prependChangelog(
    ctx.readText?.('CHANGELOG.md') ?? '',
    `[catalog v${manifest.catalogVersion}] - ${today(now)}`,
    [
      single
        ? `${action}字体「${single.displayName}」（\`${single.id}\`），手机端${disabled ? '不再' : '恢复'}展示该字体。`
        : `批量${action} ${targets.length} 个字体：${names}，手机端${disabled ? '不再展示这些字体' : '恢复展示这些字体'}。`,
    ],
  );

  const changes: FileChange[] = [
    textChange('manifest.json', `${JSON.stringify(manifest, null, 2)}\n`, '更新 manifest.json'),
    ...cov.changes,
  ];

  return {
    manifest,
    licensesIndex: cloneJson(ctx.licensesIndex),
    verification: cov.verification,
    sources: cov.sources,
    changes,
    changelog,
    commitMessage: single
      ? `chore(catalog): ${action}字体 ${single.displayName}（${single.id}）`
      : `chore(catalog): 批量${action} ${targets.length} 个字体`,
    summary: single
      ? `${action}字体 ${single.displayName}（${single.id}）${disabled ? '，手机端不再展示' : '，手机端恢复展示'}`
      : `批量${action} ${targets.length} 个字体（${targets.map((f) => f.id).join('、')}）${disabled ? '，手机端不再展示' : '，手机端恢复展示'}`,
    kind: disabled ? 'disable-font' : 'enable-font',
  };
}

export async function planSetFontDisabled(ctx: OpContext, fontId: string, disabled: boolean): Promise<OperationPlan> {
  return planSetFontsDisabled(ctx, [fontId], disabled);
}

export function rawFileUrl(manifest: Manifest, path: string): string {
  return urlOf(manifest, path);
}
