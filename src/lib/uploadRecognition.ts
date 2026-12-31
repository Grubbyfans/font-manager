import { MAX_UPLOAD_BYTES, REPO_URL } from '../config';
import { WEIGHT_NAMES, type Axis, type Category, type FontFormat, type FontStyle, type LicenseName } from '../types';
import { inspectFontFile } from './upload';
import { weightSlug, variantIdFor, type AddFontDraft, type UploadedVariantDraft } from './ops';
import { sha256Hex } from './sha256';

export interface RecognizedVariant {
  key: string;
  originalFilename: string;
  suggestedFilename: string;
  variantId: string;
  bytes: Uint8Array;
  size: number;
  sha256: string;
  weight: number;
  style: FontStyle;
  format: FontFormat;
  variable: boolean;
  axes?: Axis[];
  mappedCodePoints: number;
  cmap: Set<number>;
  cjkCodePoints: number;
  copyright?: string;
  licenseDescription?: string;
  licenseUrl?: string;
  warnings: string[];
}

export interface RecognizedFamily {
  key: string;
  /** 英文家族名（必填，用于 manifest.family） */
  family: string;
  /** 中文字体家族名（若字体内部存在） */
  chineseFamily?: string;
  displayName: string;
  suggestedId: string;
  category: Category;
  author: string;
  description: string;
  licenseName: LicenseName;
  licenseText: string;
  licenseSource: 'bundled' | 'internal' | 'manual';
  copyrightNotice: string;
  licenseAuthor?: string;
  officialSource: string;
  redistributable: boolean;
  variants: RecognizedVariant[];
  warnings: string[];
}

export interface RecognitionResult {
  families: RecognizedFamily[];
  errors: string[];
}

const OFL_MARKERS = ['SIL OPEN FONT LICENSE', 'Version 1.1'];
const IPA_MARKERS = ['IPA Font License Agreement v1.0'];
const PRIVATE_LICENSE_NAME = '个人私有使用 / 未明确公开授权';

function slug(input: string): string {
  return input
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48);
}

function safeAscii(input: string, fallback = 'Font'): string {
  const cleaned = input
    .normalize('NFKD')
    .replace(/[^A-Za-z0-9]+/g, ' ')
    .trim()
    .replace(/\s+/g, ' ');
  if (!cleaned) return fallback;
  return cleaned
    .split(' ')
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join('');
}

function familyKey(family: string, chineseFamily?: string): string {
  return (slug(family) || slug(chineseFamily || '') || 'unknown').toLowerCase();
}

function countCjk(cmap: Set<number>): number {
  let count = 0;
  for (const cp of cmap) {
    if (cp >= 0x4e00 && cp <= 0x9fff) count += 1;
  }
  return count;
}

function guessCategory(family: string, chineseFamily: string | undefined, cjk: number): Category {
  const text = `${family} ${chineseFamily ?? ''}`.toLowerCase();
  if (text.includes('mono') || text.includes('code') || text.includes('等宽')) return 'mono';
  if (cjk >= 100 || chineseFamily || /[\u3400-\u9fff]/.test(text)) return 'chinese';
  return 'english';
}

function firstCopyrightLine(text: string | undefined): string | undefined {
  if (!text) return undefined;
  const line = text.split(/\r?\n/).find((l) => /copyright|©/i.test(l) && l.trim().length > 3);
  return line?.trim().slice(0, 200);
}

function detectLicenseFromText(text: string): { name: LicenseName; redistributable: boolean } {
  if (OFL_MARKERS.every((m) => text.includes(m))) return { name: 'OFL-1.1', redistributable: true };
  if (IPA_MARKERS.some((m) => text.includes(m))) return { name: 'IPA-1.0', redistributable: true };
  return { name: PRIVATE_LICENSE_NAME, redistributable: false };
}

/** 根据所有变体的 cmap 交集生成安全的预览文字，避免校验因缺字失败。 */
export function safePreviewText(variants: Array<{ cmap: Set<number> }>, candidates: string[]): string {
  if (!variants.length) return '';
  const common = new Set(variants[0].cmap);
  for (const v of variants.slice(1)) {
    for (const cp of [...common]) {
      if (!v.cmap.has(cp)) common.delete(cp);
    }
  }
  const picked: string[] = [];
  let count = 0;
  for (const candidate of candidates) {
    for (const ch of candidate) {
      if (/\s/.test(ch)) {
        if (picked.length > 0 && picked[picked.length - 1] !== ' ') picked.push(' ');
        continue;
      }
      if (common.has(ch.codePointAt(0)!)) {
        picked.push(ch);
        count += 1;
      }
    }
    if (count >= 12) break;
  }
  return picked.join('').trim();
}

/** 从拖入的文件中自动识别字体家族、元数据、许可证建议与归并变体。 */
export async function recognizeFiles(
  fontFiles: File[],
  bundledFiles: File[] = [],
  maxBytes: number = MAX_UPLOAD_BYTES,
): Promise<RecognitionResult> {
  const errors: string[] = [];
  const families = new Map<string, RecognizedFamily>();
  const bundledText = new Map<string, string>();
  let combinedLicenseText = '';
  let bundledLicenseName: LicenseName | null = null;

  for (const file of bundledFiles) {
    const lower = file.name.toLowerCase();
    if (!/\.(txt|md|license|ofl)$/.test(lower)) continue;
    if (file.size > 1024 * 1024) {
      errors.push(`${file.name}：许可证文本文件超过 1 MiB，已忽略`);
      continue;
    }
    const text = await file.text();
    bundledText.set(file.name, text);
    combinedLicenseText += `${text}\n`;
    const detected = detectLicenseFromText(text);
    if (detected.redistributable && !bundledLicenseName) bundledLicenseName = detected.name;
  }

  for (const file of fontFiles) {
    const lower = file.name.toLowerCase();
    if (lower.endsWith('.ttc')) {
      errors.push(`${file.name}：不支持 TrueType Collection（.ttc）。当前 SFNT 解析器仅支持单个 TTF / OTF 文件，请拆分后重试。`);
      continue;
    }
    try {
      const inspected = await inspectFontFile(file, maxBytes);
      const parsed = inspected.parsed;
      const detected = parsed.detected;
      const warnings: string[] = [];
      const cjk = countCjk(parsed.cmap);
      const family = (detected?.englishFamily || detected?.preferredFamily || parsed.familyName || safeAscii(file.name.replace(/\.[^.]+$/, ''))).trim();
      const chineseFamily = detected?.chineseFamily?.trim() || undefined;
      const key = familyKey(family, chineseFamily);
      const weight = parsed.weight;
      const style: FontStyle = parsed.italic ? 'italic' : 'normal';
      const copyright = detected?.copyright?.trim() || firstCopyrightLine(combinedLicenseText);

      let licenseDescription = detected?.licenseDescription?.trim();
      let licenseUrl = detected?.licenseUrl?.trim();
      if (detected?.licenseDescription && OFL_MARKERS.every((m) => detected.licenseDescription!.includes(m))) {
        licenseDescription = 'SIL OPEN FONT LICENSE Version 1.1';
      }

      const variant: RecognizedVariant = {
        key: `${file.name}-${inspected.sha256.slice(0, 8)}`,
        originalFilename: file.name,
        suggestedFilename: '',
        variantId: variantIdFor(weight, style),
        bytes: inspected.bytes,
        size: inspected.size,
        sha256: inspected.sha256,
        weight,
        style,
        format: parsed.format,
        variable: parsed.variable,
        axes: parsed.axes,
        mappedCodePoints: parsed.mappedCodePoints,
        cmap: parsed.cmap,
        cjkCodePoints: cjk,
        copyright,
        licenseDescription,
        licenseUrl,
        warnings,
      };

      const existing = families.get(key);
      if (existing) {
        // 同一家族：检测重复字重/样式冲突
        const dup = existing.variants.find((v) => v.weight === weight && v.style === style && v.sha256 !== variant.sha256);
        if (dup) warnings.push(`${file.name} 与 ${dup.originalFilename} 的字重/样式相同（${weight} ${style}），建议确认变体 ID`);
        existing.variants.push(variant);
      } else {
        const category = guessCategory(family, chineseFamily, cjk);
        const displayName = chineseFamily || family;
        const author = (detected?.designer || detected?.manufacturer || firstCopyrightLine(copyright) || '未知作者').trim().slice(0, 120);
        const idSlug = slug(family) || `font-${inspected.sha256.slice(0, 8)}`;
        const licenseFromInternal = detectLicenseFromText(`${detected?.licenseDescription ?? ''} ${detected?.licenseUrl ?? ''}`);
        let licenseName: LicenseName = bundledLicenseName ?? (licenseFromInternal.redistributable ? licenseFromInternal.name : PRIVATE_LICENSE_NAME);
        let redistributable = licenseName === 'OFL-1.1' || licenseName === 'IPA-1.0';
        const licenseText = combinedLicenseText.trim() || [
          copyright ? `版权声明：${copyright}` : '',
          licenseDescription ? `许可证信息：${licenseDescription}` : '',
          licenseUrl ? `许可证地址：${licenseUrl}` : '',
        ].filter(Boolean).join('\n') || '未提供许可证原文或内部版权信息，仅供个人私有仓库追溯。';
        const licenseSource: RecognizedFamily['licenseSource'] = combinedLicenseText.trim()
          ? 'bundled'
          : copyright || licenseDescription
            ? 'internal'
            : 'manual';
        const familyWarnings: string[] = [];
        if (!redistributable) {
          familyWarnings.push('未发现明确的公开再分发授权，已按「个人私有使用」记录，不会自动判定为允许公开分发。');
        }
        if (!copyright) familyWarnings.push('字体内部未发现版权声明，建议补充版权/许可证信息以便追溯。');
        families.set(key, {
          key,
          family,
          chineseFamily,
          displayName,
          suggestedId: idSlug,
          category,
          author,
          description: '',
          licenseName,
          licenseText,
          licenseSource,
          copyrightNotice: copyright || firstCopyrightLine(combinedLicenseText) || '未提供版权声明',
          officialSource: detected?.licenseUrl || '',
          redistributable,
          variants: [variant],
          warnings: familyWarnings,
        });
      }
    } catch (e) {
      errors.push((e as Error).message);
    }
  }

  const result: RecognizedFamily[] = [];
  for (const fam of families.values()) {
    const usedNames = new Set<string>();
    for (const v of fam.variants) {
      const base = safeAscii(variableBaseName(fam.family, v), fam.family);
      const weightPart = WEIGHT_NAMES[v.weight] || `W${v.weight}`;
      let name = `${base}-${weightPart}${v.style === 'italic' ? 'Italic' : ''}.${v.format}`;
      let n = 2;
      while (usedNames.has(name.toLowerCase())) {
        name = `${base}-${weightPart}${v.style === 'italic' ? 'Italic' : ''}-${n}.${v.format}`;
        n += 1;
      }
      usedNames.add(name.toLowerCase());
      v.suggestedFilename = name;
    }
    const varCount = fam.variants.filter((v) => v.variable).length;
    fam.description = `${fam.displayName}：${fam.category === 'chinese' ? '中文' : fam.category === 'mono' ? '等宽' : '英文'}阅读字体，包含 ${fam.variants.length} 个字体文件${varCount ? `（其中 ${varCount} 个可变字体）` : ''}。版权：${fam.copyrightNotice}`;
    result.push(fam);
  }
  return { families: result, errors };
}

function variableBaseName(family: string, v: RecognizedVariant): string {
  return family || v.originalFilename.replace(/\.[^.]+$/, '');
}

/** 将用户编辑后的识别结果转换为既有 ops 层可执行的 AddFontDraft。 */
export function buildAddFontDraft(fam: RecognizedFamily): AddFontDraft {
  const licenseName = fam.licenseName.trim() || PRIVATE_LICENSE_NAME;
  const known = licenseName === 'OFL-1.1' || licenseName === 'IPA-1.0';
  const httpsSource = /^https:\/\//i.test(fam.officialSource.trim()) ? fam.officialSource.trim() : REPO_URL;
  const variants: UploadedVariantDraft[] = fam.variants.map((v) => ({
    filename: v.suggestedFilename,
    bytes: v.bytes,
    parsed: {
      format: v.format,
      weight: v.weight,
      italic: v.style === 'italic',
      variable: v.variable,
      ...(v.variable ? { defaultWeight: v.weight, axes: v.axes } : {}),
      cmap: v.cmap,
      mappedCodePoints: v.mappedCodePoints,
    },
    targetWeight: v.weight,
    variantId: v.variantId || `${weightSlug(v.weight)}${v.style === 'italic' ? '-italic' : ''}` || variantIdFor(v.weight, v.style),
  }));
  const latin = safePreviewText(fam.variants, ['Hello Font 123', 'The quick brown fox', 'ABC abc 0123', 'A']);
  const chinese = safePreviewText(fam.variants, ['静读字体', '中文预览', '字体', '中']);
  return {
    id: fam.suggestedId,
    family: fam.family,
    displayName: fam.displayName,
    category: fam.category,
    description: fam.description,
    author: fam.author,
    sourceUrl: httpsSource,
    originalDownloadUrl: httpsSource,
    preview: { latin: latin || 'A', ...(chinese ? { chinese } : {}) },
    license: {
      name: licenseName,
      url: /^https:\/\//i.test(fam.officialSource) ? fam.officialSource : undefined,
      evidence: `${fam.licenseSource === 'bundled' ? '随附许可证文本' : fam.licenseSource === 'internal' ? '字体内部版权/许可证信息' : '手动填写'}；版权声明：${fam.copyrightNotice}；${known && fam.redistributable ? '具备明确再分发授权' : '个人私有仓库收录，未确认公开再分发授权，仅供追溯'}。`,
      copyrightNotice: fam.copyrightNotice,
      author: fam.licenseAuthor,
      text: fam.licenseText || '未提供许可证原文。',
      redistributable: known && fam.redistributable,
    },
    variants,
    redistributableConfirmed: known && fam.redistributable,
  };
}

/** 计算编辑后许可证文本的 SHA-256（便于界面展示）。 */
export async function licenseTextSha256(text: string): Promise<string> {
  return sha256Hex(new TextEncoder().encode(text));
}
