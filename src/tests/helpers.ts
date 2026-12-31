import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
import type {
  CoverageSources,
  CoverageVerification,
  LicensesIndex,
  Manifest,
  ReadingProfile,
  Variant,
} from '../types';
import { familyCoverage, rebuildSources, rebuildVerification, variantCoverageReport, verificationText, sourcesText, makeSourceEntry } from '../lib/coverage';
import { parseFont } from '../lib/fontParser';
import { RAW_BASE } from '../config';

export const REPO_ROOT = fileURLToPath(new URL('../../', import.meta.url));

export function repoPath(...parts: string[]): string {
  return resolve(REPO_ROOT, ...parts);
}

export function readOwnRepoText(...parts: string[]): string {
  return readFileSync(repoPath(...parts), 'utf8');
}

// ---------------------------------------------------------------------------
// 确定性合成 SFNT 字体生成器（不依赖 fronts 仓库中的任何字体二进制文件）
// ---------------------------------------------------------------------------

export interface SfntOptions {
  format?: 'ttf' | 'otf';
  weight?: number;
  italic?: boolean;
  variable?: boolean;
  axes?: Array<{ tag: string; min: number; default: number; max: number }>;
  family?: string;
  /** nameID 16（排版家族名）；缺省与 family 相同 */
  typographicFamily?: string;
  chineseFamily?: string;
  subfamily?: string;
  copyright?: string;
  licenseDescription?: string;
  licenseUrl?: string;
  designer?: string;
  manufacturer?: string;
  cjk?: boolean;
  latin?: boolean;
  extraCodePoints?: number[];
}

function utf16be(text: string): Uint8Array {
  const out = new Uint8Array(text.length * 2);
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i);
    out[i * 2] = (code >> 8) & 0xff;
    out[i * 2 + 1] = code & 0xff;
  }
  return out;
}

function buildNameTable(opts: SfntOptions): Uint8Array {
  const family = opts.family ?? 'Fixture Sans';
  const typographicFamily = opts.typographicFamily ?? family;
  const subfamily = opts.subfamily ?? (opts.italic ? 'Italic' : 'Regular');
  const records: Array<{ nameID: number; platformID: number; languageID: number; value: string }> = [
    { nameID: 1, platformID: 3, languageID: 0x0409, value: family },
    { nameID: 2, platformID: 3, languageID: 0x0409, value: subfamily },
    { nameID: 4, platformID: 3, languageID: 0x0409, value: `${family} ${subfamily}` },
    { nameID: 6, platformID: 3, languageID: 0x0409, value: `${family.replace(/\s+/g, '')}-${subfamily}` },
    { nameID: 16, platformID: 3, languageID: 0x0409, value: typographicFamily },
    { nameID: 17, platformID: 3, languageID: 0x0409, value: subfamily },
  ];
  if (opts.chineseFamily) {
    records.push({ nameID: 1, platformID: 3, languageID: 0x0804, value: opts.chineseFamily });
    records.push({ nameID: 16, platformID: 3, languageID: 0x0804, value: opts.chineseFamily });
  }
  if (opts.copyright) records.push({ nameID: 0, platformID: 3, languageID: 0x0409, value: opts.copyright });
  if (opts.licenseDescription) records.push({ nameID: 13, platformID: 3, languageID: 0x0409, value: opts.licenseDescription });
  if (opts.licenseUrl) records.push({ nameID: 14, platformID: 3, languageID: 0x0409, value: opts.licenseUrl });
  if (opts.designer) records.push({ nameID: 9, platformID: 3, languageID: 0x0409, value: opts.designer });
  if (opts.manufacturer) records.push({ nameID: 8, platformID: 3, languageID: 0x0409, value: opts.manufacturer });

  const headerSize = 6 + records.length * 12;
  const dataParts: Uint8Array[] = [];
  let offset = 0;
  const header = new Uint8Array(headerSize);
  const dv = new DataView(header.buffer);
  dv.setUint16(0, 0);
  dv.setUint16(2, records.length);
  dv.setUint16(4, headerSize);
  records.forEach((r, i) => {
    const bytes = utf16be(r.value);
    const rec = 6 + i * 12;
    dv.setUint16(rec, r.platformID);
    dv.setUint16(rec + 2, 1);
    dv.setUint16(rec + 4, r.languageID);
    dv.setUint16(rec + 6, r.nameID);
    dv.setUint16(rec + 8, bytes.length);
    dv.setUint16(rec + 10, offset);
    offset += bytes.length;
    dataParts.push(bytes);
  });
  const out = new Uint8Array(headerSize + offset);
  out.set(header, 0);
  let pos = headerSize;
  for (const part of dataParts) {
    out.set(part, pos);
    pos += part.length;
  }
  return out;
}

function buildCmapTable(opts: SfntOptions): Uint8Array {
  const ranges: Array<[number, number]> = [];
  if (opts.latin !== false) ranges.push([0x0020, 0x007e], [0x2013, 0x2014], [0x2018, 0x201d], [0x2026, 0x2026]);
  if (opts.cjk) ranges.push([0x4e00, 0x9fff], [0x3000, 0x303f], [0xff00, 0xffef]);
  for (const cp of opts.extraCodePoints ?? []) ranges.push([cp, cp]);
  ranges.sort((a, b) => a[0] - b[0]);
  const merged: Array<[number, number]> = [];
  for (const [start, end] of ranges) {
    const last = merged[merged.length - 1];
    if (last && start <= last[1] + 1) last[1] = Math.max(last[1], end);
    else merged.push([start, end]);
  }
  const segCount = merged.length + 1;
  const subtableLength = 16 + segCount * 8;
  const sub = new Uint8Array(subtableLength);
  const sv = new DataView(sub.buffer);
  sv.setUint16(0, 4);
  sv.setUint16(2, subtableLength);
  sv.setUint16(4, 0);
  sv.setUint16(6, segCount * 2);
  for (let i = 0; i < merged.length; i += 1) sv.setUint16(14 + i * 2, merged[i][1]);
  sv.setUint16(14 + merged.length * 2, 0xffff);
  const startBase = 16 + segCount * 2;
  for (let i = 0; i < merged.length; i += 1) sv.setUint16(startBase + i * 2, merged[i][0]);
  sv.setUint16(startBase + merged.length * 2, 0xffff);
  const deltaBase = startBase + segCount * 2;
  for (let i = 0; i < segCount; i += 1) sv.setInt16(deltaBase + i * 2, 1);
  const total = 12 + subtableLength;
  const out = new Uint8Array(total);
  const dv = new DataView(out.buffer);
  dv.setUint16(0, 0); // version
  dv.setUint16(2, 1); // numTables
  dv.setUint16(4, 3); // platformID: Windows
  dv.setUint16(6, 1); // encodingID: Unicode BMP
  dv.setUint32(8, 12); // subtable offset relative to cmap table start
  out.set(sub, 12);
  return out;
}

function buildFvar(axes: Array<{ tag: string; min: number; default: number; max: number }>): Uint8Array {
  const out = new Uint8Array(16 + axes.length * 20);
  const dv = new DataView(out.buffer);
  dv.setUint16(0, 1);
  dv.setUint16(2, 0);
  dv.setUint16(4, 16);
  dv.setUint16(6, 0);
  dv.setUint16(8, axes.length);
  dv.setUint16(10, 20);
  dv.setUint16(12, 0);
  dv.setUint16(14, 0);
  axes.forEach((a, i) => {
    const off = 16 + i * 20;
    for (let j = 0; j < 4; j += 1) out[off + j] = a.tag.charCodeAt(j);
    dv.setInt32(off + 4, Math.round(a.min * 65536));
    dv.setInt32(off + 8, Math.round(a.default * 65536));
    dv.setInt32(off + 12, Math.round(a.max * 65536));
    dv.setUint16(off + 16, 0);
    dv.setUint16(off + 18, 256);
  });
  return out;
}

export function makeSfntFont(opts: SfntOptions = {}): Uint8Array {
  const weight = opts.weight ?? 400;
  const italic = Boolean(opts.italic);
  const os2 = new Uint8Array(96);
  const odv = new DataView(os2.buffer);
  odv.setUint16(0, 4);
  odv.setUint16(4, weight);
  if (italic) odv.setUint16(62, 0x01);
  const head = new Uint8Array(54);
  const hdv = new DataView(head.buffer);
  hdv.setUint32(12, 0x5f0f3cf5);
  if (italic) hdv.setUint16(44, 0x02);
  const tables: Array<[string, Uint8Array]> = [
    ['OS/2', os2],
    ['cmap', buildCmapTable(opts)],
    ['head', head],
    ['name', buildNameTable(opts)],
  ];
  if (opts.variable) {
    tables.push(['fvar', buildFvar(opts.axes ?? [{ tag: 'wght', min: 100, default: weight, max: 900 }])]);
  }
  tables.sort(([a], [b]) => a.localeCompare(b));
  const numTables = tables.length;
  const entrySelector = Math.floor(Math.log2(numTables));
  const searchRange = 16 * 2 ** entrySelector;
  const rangeShift = numTables * 16 - searchRange;
  const header = new Uint8Array(12 + numTables * 16);
  const dv = new DataView(header.buffer);
  if (opts.format === 'otf') {
    header[0] = 0x4f; header[1] = 0x54; header[2] = 0x54; header[3] = 0x4f;
  } else {
    dv.setUint32(0, 0x00010000);
  }
  dv.setUint16(4, numTables);
  dv.setUint16(6, searchRange);
  dv.setUint16(8, entrySelector);
  dv.setUint16(10, rangeShift);
  let offset = header.length;
  const body: Uint8Array[] = [];
  tables.forEach(([tag, bytes], i) => {
    const rec = 12 + i * 16;
    for (let j = 0; j < 4; j += 1) header[rec + j] = tag.charCodeAt(j);
    dv.setUint32(rec + 8, offset);
    dv.setUint32(rec + 12, bytes.length);
    const padded = new Uint8Array(Math.ceil(bytes.length / 4) * 4);
    padded.set(bytes, 0);
    body.push(padded);
    offset += padded.length;
  });
  const out = new Uint8Array(offset);
  out.set(header, 0);
  let pos = header.length;
  for (const part of body) {
    out.set(part, pos);
    pos += part.length;
  }
  return out;
}

function syncSha256(bytes: Uint8Array): string {
  return createHash('sha256').update(bytes).digest('hex');
}

// ---------------------------------------------------------------------------
// 与 fronts 仓库结构一致的内存测试夹具（不落盘、不引入任何字体二进制文件）
// ---------------------------------------------------------------------------

const OFL_TEXT = 'SIL OPEN FONT LICENSE Version 1.1 - 26 February 2007\n\nCopyright 2026 Fixture Author.\nPermission is hereby granted, free of charge, to any person obtaining a copy.\n';
const IPA_TEXT = 'IPA Font License Agreement v1.0 <Japanese/English>\n\nCopyright 2026 IPA Fixture.\n';
const CUSTOM_TEXT = 'Personal use only. Copyright 2026 Fixture Author. No redistribution is permitted.\n';
const CHANGELOG = '## [1.0.0] - 2026-12-29\n\n- 初始测试目录\n';

const PROFILE: ReadingProfile = {
  profile: 'jingdu-reading-v1',
  groups: {
    latin: 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789',
    latinExtended: 'ÀÁÂÃÄÅÇÈÉÊËÌÍÎÏÑÒÓÔÕÖÙÚÛÜÝàáâãäåçèéêëìíîïñòóôõöùúûüý',
    englishPunctuation: '.,;:!?\'"',
    chineseSimplified: '静读字体中文测试',
    chineseTraditional: '靜讀字體中文測試',
    chinesePunctuation: '，。；：！？「」',
    cjk: '一丁丂七丄丅万丈三上',
  },
  description: '测试用固定阅读基准',
};

interface FixtureRepo {
  files: Map<string, Uint8Array>;
  manifest: Manifest;
  licensesIndex: LicensesIndex;
  schema: Record<string, unknown>;
  profile: ReadingProfile;
  sources: CoverageSources;
  verification: CoverageVerification;
  changelog: string;
}

function fixtureSchema(): Record<string, unknown> {
  return {
    $schema: 'https://json-schema.org/draft/2020-12/schema',
    type: 'object',
    required: ['schemaVersion', 'catalogVersion', 'updatedAt', 'repository', 'rawBaseUrl', 'fonts'],
    additionalProperties: false,
    properties: {
      schemaVersion: { type: 'integer', const: 1 },
      catalogVersion: { type: 'integer', minimum: 1 },
      updatedAt: { type: 'string', pattern: '^\\d{4}-\\d{2}-\\d{2}T\\d{2}:\\d{2}:\\d{2}Z$' },
      repository: { type: 'string', pattern: '^https://github\\.com/[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+$' },
      rawBaseUrl: { type: 'string', pattern: '^https://raw\\.githubusercontent\\.com/[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+/[^/]+/$' },
      fonts: { type: 'array', minItems: 1, items: { $ref: '#/$defs/font' } },
    },
    $defs: {
      font: {
        type: 'object',
        required: ['id', 'family', 'displayName', 'category', 'description', 'author', 'sourceUrl', 'originalDownloadUrl', 'license', 'preview', 'variants', 'coverage'],
        additionalProperties: false,
        properties: {
          id: { type: 'string', pattern: '^[a-z0-9]+(-[a-z0-9]+)*$', minLength: 2, maxLength: 64 },
          family: { type: 'string', minLength: 1 },
          displayName: { type: 'string', minLength: 1 },
          category: { type: 'string', enum: ['chinese', 'english', 'mono'] },
          description: { type: 'string', minLength: 1 },
          author: { type: 'string', minLength: 1 },
          sourceUrl: { type: 'string', pattern: '^https://' },
          originalDownloadUrl: { type: 'string', pattern: '^https://' },
          license: { $ref: '#/$defs/license' },
          preview: { $ref: '#/$defs/preview' },
          variants: { type: 'array', minItems: 1, items: { $ref: '#/$defs/variant' } },
          coverage: { $ref: '#/$defs/coverage' },
        },
      },
      license: {
        type: 'object',
        required: ['name', 'url', 'file', 'redistributable', 'evidence'],
        additionalProperties: false,
        properties: {
          name: { type: 'string', enum: ['OFL-1.1', 'IPA-1.0'] },
          url: { type: 'string', pattern: '^https://' },
          file: { type: 'string', pattern: '^licenses/(OFL|IPA)/[a-z0-9-]+-(OFL\\.txt|IPA\\.md)$' },
          redistributable: { type: 'boolean', const: true },
          evidence: { type: 'string', minLength: 10 },
        },
      },
      preview: {
        type: 'object', required: ['latin'], additionalProperties: false,
        properties: { latin: { type: 'string', minLength: 1 }, chinese: { type: 'string', minLength: 1 } },
      },
      variant: {
        type: 'object',
        required: ['id', 'weight', 'style', 'format', 'file', 'url', 'size', 'sha256', 'variable', 'coverage'],
        additionalProperties: false,
        properties: {
          id: { type: 'string', pattern: '^[a-z0-9]+(-[a-z0-9]+)*$' },
          weight: { type: 'integer', minimum: 1, maximum: 1000 },
          style: { type: 'string', enum: ['normal', 'italic'] },
          format: { type: 'string', enum: ['ttf', 'otf'] },
          file: { type: 'string', pattern: '^fonts/(chinese|english|mono)/[a-z0-9-]+/[^/]+\\.(ttf|otf)$' },
          url: { type: 'string', pattern: '^https://raw\\.githubusercontent\\.com/[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+/[^/]+/fonts/(chinese|english|mono)/[a-z0-9-]+/[^/]+\\.(ttf|otf)$' },
          size: { type: 'integer', minimum: 1 },
          sha256: { type: 'string', pattern: '^[a-f0-9]{64}$' },
          variable: { type: 'boolean' },
          defaultWeight: { type: 'integer', minimum: 1, maximum: 1000 },
          axes: { type: 'array', minItems: 1, maxItems: 8, items: { $ref: '#/$defs/axis' } },
          coverage: { $ref: '#/$defs/coverage' },
        },
        allOf: [{
          if: { properties: { variable: { const: true } }, required: ['variable'] },
          then: { required: ['defaultWeight', 'axes'] },
          else: { not: { anyOf: [{ required: ['defaultWeight'] }, { required: ['axes'] }] } },
        }],
      },
      axis: {
        type: 'object', required: ['tag', 'min', 'default', 'max'], additionalProperties: false,
        properties: { tag: { type: 'string', pattern: '^[A-Za-z0-9]{4}$' }, min: { type: 'number' }, default: { type: 'number' }, max: { type: 'number' } },
      },
      coverage: {
        type: 'object',
        required: ['profile', 'latin', 'latinExtended', 'englishPunctuation', 'chineseSimplified', 'chineseTraditional', 'chinesePunctuation', 'cjk'],
        additionalProperties: false,
        properties: { profile: { type: 'string', const: 'jingdu-reading-v1' }, latin: { type: 'boolean' }, latinExtended: { type: 'boolean' }, englishPunctuation: { type: 'boolean' }, chineseSimplified: { type: 'boolean' }, chineseTraditional: { type: 'boolean' }, chinesePunctuation: { type: 'boolean' }, cjk: { type: 'boolean' } },
      },
    },
  };
}

function createFixture(): FixtureRepo {
  const files = new Map<string, Uint8Array>();
  const put = (path: string, bytes: Uint8Array) => { files.set(path, bytes); };
  const putText = (path: string, text: string) => put(path, new TextEncoder().encode(text));

  // 每项：[家族ID, 分类, 变体ID, 文件名, 字重, 样式, 格式, 可变, 覆盖CJK, 家族英文名, 中文名]
  type Row = [string, 'chinese' | 'english' | 'mono', string, string, number, 'normal' | 'italic', 'ttf' | 'otf', boolean, boolean, string, string?];
  const rows: Row[] = [
    ['literata', 'english', 'regular', 'Literata-Regular.ttf', 400, 'normal', 'ttf', false, false, 'Literata'],
    ['literata', 'english', 'medium', 'Literata-Medium.ttf', 500, 'normal', 'ttf', false, false, 'Literata'],
    ['literata', 'english', 'bold', 'Literata-Bold.ttf', 700, 'normal', 'ttf', false, false, 'Literata'],
    ['literata', 'english', 'italic', 'Literata-Italic.ttf', 400, 'italic', 'ttf', false, false, 'Literata'],
    ['literata', 'english', 'bold-italic', 'Literata-BoldItalic.ttf', 700, 'italic', 'ttf', false, false, 'Literata'],
    ['literata', 'english', 'otf-regular', 'Literata-OFL.otf', 400, 'normal', 'otf', false, false, 'Literata'],
    ['noto-sans-sc', 'chinese', 'regular', 'NotoSansSC-Variable.ttf', 100, 'normal', 'ttf', true, true, 'Noto Sans SC', '思源黑体'],
    ['noto-sans-sc', 'chinese', 'bold', 'NotoSansSC-Bold.ttf', 700, 'normal', 'ttf', false, true, 'Noto Sans SC', '思源黑体'],
    ['noto-serif-sc', 'chinese', 'regular', 'NotoSerifSC-Regular.ttf', 400, 'normal', 'ttf', false, true, 'Noto Serif SC', '思源宋体'],
    ['lxgw-wenkai', 'chinese', 'regular', 'LXGWWenKai-Regular.ttf', 400, 'normal', 'ttf', false, true, 'LXGW WenKai', '霞鹜文楷'],
    ['lxgw-wenkai', 'chinese', 'medium', 'LXGWWenKai-Medium.ttf', 500, 'normal', 'ttf', false, true, 'LXGW WenKai', '霞鹜文楷'],
    ['lxgw-wenkai-screen', 'chinese', 'regular', 'LXGWWenKaiScreen-Regular.ttf', 400, 'normal', 'ttf', false, true, 'LXGW WenKai Screen', '霞鹜文楷屏幕版'],
    ['merriweather', 'english', 'italic', 'Merriweather-Italic.ttf', 400, 'italic', 'ttf', false, false, 'Merriweather'],
    ['noto-serif', 'english', 'regular', 'NotoSerif-Regular.ttf', 400, 'normal', 'ttf', false, false, 'Noto Serif'],
    ['crimson-pro', 'english', 'italic', 'CrimsonPro-Italic.ttf', 100, 'italic', 'ttf', true, false, 'Crimson Pro'],
    ['atkinson-hyperlegible', 'english', 'bold', 'AtkinsonHyperlegible-Bold.ttf', 700, 'normal', 'ttf', false, false, 'Atkinson Hyperlegible'],
    ['jetbrains-mono', 'mono', 'semibold', 'JetBrainsMono-SemiBold.ttf', 600, 'normal', 'ttf', false, false, 'JetBrains Mono'],
    ['jetbrains-mono', 'mono', 'bold-italic', 'JetBrainsMono-BoldItalic.ttf', 700, 'italic', 'ttf', false, false, 'JetBrains Mono'],
    ['fira-mono', 'mono', 'regular', 'FiraMono-Regular.ttf', 400, 'normal', 'ttf', false, false, 'Fira Mono'],
    ['noto-sans-mono', 'mono', 'regular', 'NotoSansMono-Regular.ttf', 400, 'normal', 'ttf', false, false, 'Noto Sans Mono'],
  ];

  const byFamily = new Map<string, Variant[]>();
  for (const [familyId, category, vid, filename, weight, style, format, variable, cjk, familyName, chineseFamily] of rows) {
    const path = `fonts/${category}/${familyId}/${filename}`;
    const axes = variable ? [{ tag: 'wght', min: 100, default: 100, max: 900 }] : undefined;
    const bytes = makeSfntFont({
      format, weight, italic: style === 'italic', variable, axes,
      family: familyName, chineseFamily,
      subfamily: `${weight}${style === 'italic' ? ' Italic' : ''}`,
      copyright: `Copyright 2026 ${familyName} Fixture.`,
      designer: 'Fixture Designer',
      cjk,
    });
    put(path, bytes);
    const sha256 = syncSha256(bytes);
    const cmap = parseFont(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer).cmap;
    const report = variantCoverageReport(vid, sha256, cmap, PROFILE);
    const variant: Variant = {
      id: vid, weight, style, format, file: path,
      url: `${RAW_BASE}${path}`, size: bytes.length, sha256, variable,
      ...(variable ? { defaultWeight: 100, axes } : {}),
      coverage: report.coverage,
    };
    const list = byFamily.get(familyId) ?? [];
    list.push(variant);
    byFamily.set(familyId, list);
  }

  const licenseTexts: Record<string, string> = {
    'licenses/OFL/literata-OFL.txt': OFL_TEXT,
    'licenses/OFL/noto-sans-sc-OFL.txt': OFL_TEXT,
    'licenses/OFL/noto-serif-sc-OFL.txt': OFL_TEXT,
    'licenses/OFL/lxgw-wenkai-OFL.txt': OFL_TEXT,
    'licenses/OFL/lxgw-wenkai-screen-OFL.txt': OFL_TEXT,
    'licenses/OFL/noto-serif-OFL.txt': OFL_TEXT,
    'licenses/IPA/jetbrains-mono-IPA.md': IPA_TEXT,
    'licenses/IPA/fira-mono-IPA.md': IPA_TEXT,
  };
  for (const [path, text] of Object.entries(licenseTexts)) putText(path, text);

  const meta: Array<{ id: string; family: string; displayName: string; category: 'chinese' | 'english' | 'mono'; licenseFile: string; licenseName: 'OFL-1.1' | 'IPA-1.0' }> = [
    { id: 'literata', family: 'Literata', displayName: 'Literata', category: 'english', licenseFile: 'licenses/OFL/literata-OFL.txt', licenseName: 'OFL-1.1' },
    { id: 'noto-sans-sc', family: 'Noto Sans SC', displayName: '思源黑体', category: 'chinese', licenseFile: 'licenses/OFL/noto-sans-sc-OFL.txt', licenseName: 'OFL-1.1' },
    { id: 'noto-serif-sc', family: 'Noto Serif SC', displayName: '思源宋体', category: 'chinese', licenseFile: 'licenses/OFL/noto-serif-sc-OFL.txt', licenseName: 'OFL-1.1' },
    { id: 'lxgw-wenkai', family: 'LXGW WenKai', displayName: '霞鹜文楷', category: 'chinese', licenseFile: 'licenses/OFL/lxgw-wenkai-OFL.txt', licenseName: 'OFL-1.1' },
    { id: 'lxgw-wenkai-screen', family: 'LXGW WenKai Screen', displayName: '霞鹜文楷屏幕版', category: 'chinese', licenseFile: 'licenses/OFL/lxgw-wenkai-screen-OFL.txt', licenseName: 'OFL-1.1' },
    { id: 'merriweather', family: 'Merriweather', displayName: 'Merriweather', category: 'english', licenseFile: 'licenses/OFL/literata-OFL.txt', licenseName: 'OFL-1.1' },
    { id: 'noto-serif', family: 'Noto Serif', displayName: 'Noto Serif', category: 'english', licenseFile: 'licenses/OFL/noto-serif-OFL.txt', licenseName: 'OFL-1.1' },
    { id: 'crimson-pro', family: 'Crimson Pro', displayName: 'Crimson Pro', category: 'english', licenseFile: 'licenses/OFL/literata-OFL.txt', licenseName: 'OFL-1.1' },
    { id: 'atkinson-hyperlegible', family: 'Atkinson Hyperlegible', displayName: 'Atkinson Hyperlegible', category: 'english', licenseFile: 'licenses/OFL/literata-OFL.txt', licenseName: 'OFL-1.1' },
    { id: 'jetbrains-mono', family: 'JetBrains Mono', displayName: 'JetBrains Mono', category: 'mono', licenseFile: 'licenses/IPA/jetbrains-mono-IPA.md', licenseName: 'IPA-1.0' },
    { id: 'fira-mono', family: 'Fira Mono', displayName: 'Fira Mono', category: 'mono', licenseFile: 'licenses/IPA/fira-mono-IPA.md', licenseName: 'IPA-1.0' },
    { id: 'noto-sans-mono', family: 'Noto Sans Mono', displayName: 'Noto Sans Mono', category: 'mono', licenseFile: 'licenses/OFL/noto-serif-OFL.txt', licenseName: 'OFL-1.1' },
  ];
  const licenseUrls: Record<string, string> = {
    'OFL-1.1': 'https://openfontlicense.org/open-font-license-official-text/',
    'IPA-1.0': 'https://opensource.org/license/ipa',
  };

  const manifest: Manifest = {
    schemaVersion: 1,
    catalogVersion: 3,
    updatedAt: '2026-12-30T00:00:00Z',
    repository: 'https://github.com/Grubbyfans/fronts',
    rawBaseUrl: RAW_BASE,
    fonts: meta.map((m) => {
      const variants = byFamily.get(m.id)!;
      return {
        id: m.id, family: m.family, displayName: m.displayName, category: m.category,
        description: `${m.displayName} 测试字体`, author: 'Fixture Author',
        sourceUrl: 'https://example.com/fixture', originalDownloadUrl: 'https://example.com/fixture/download',
        license: { name: m.licenseName, url: licenseUrls[m.licenseName], file: m.licenseFile, redistributable: true, evidence: '测试目录收录，具备明确再分发授权。' },
        preview: { latin: 'Hello Fixture 123', ...(m.category === 'chinese' ? { chinese: '静读字体' } : {}) },
        variants,
        coverage: familyCoverage(variants, PROFILE),
      };
    }),
  };

  const licensesIndex: LicensesIndex = {
    schemaVersion: 1,
    updatedAt: '2026-12-30T00:00:00Z',
    licenseDefinitions: {
      'OFL-1.1': { name: 'SIL Open Font License 1.1', url: 'https://openfontlicense.org/open-font-license-official-text/', redistributable: true, osiApproved: true },
      'IPA-1.0': { name: 'IPA Font License 1.0', url: 'https://opensource.org/license/ipa', redistributable: true, osiApproved: true },
    },
    fonts: Object.fromEntries(meta.map((m) => [m.id, {
      font: m.family,
      license: m.licenseName,
      file: m.licenseFile,
      copyrightNotice: `Copyright 2026 ${m.family} Fixture.`,
      sha256: syncSha256(new TextEncoder().encode(licenseTexts[m.licenseFile])),
    }])),
  };

  const oldReports = new Map(
    manifest.fonts.flatMap((f) =>
      f.variants.map((v) => {
        const fontBytes = files.get(v.file)!;
        const cmap = parseFont(fontBytes.buffer.slice(fontBytes.byteOffset, fontBytes.byteOffset + fontBytes.byteLength) as ArrayBuffer).cmap;
        return [`${f.id}\u0000${v.id}`, variantCoverageReport(v.id, v.sha256, cmap, PROFILE)] as const;
      }),
    ),
  );
  const verification = rebuildVerification(manifest, { profile: PROFILE, sources: { profile: PROFILE.profile, checkedAt: '2026-12-30T00:00:00Z', fonts: [] }, verification: { profile: PROFILE.profile, catalogVersion: 0, fonts: [] } }, oldReports);
  const { sources } = rebuildSources(manifest, {
    profile: PROFILE,
    sources: { profile: PROFILE.profile, checkedAt: '2026-12-30T00:00:00Z', fonts: [] },
    verification,
  }, new Map(meta.map((m) => [m.id, makeSourceEntry({
    id: m.id,
    officialSource: 'https://example.com/fixture',
    documents: [{ url: 'https://example.com/fixture/LICENSE', sha256: 'a'.repeat(64) }],
    review: '测试目录核验通过，已核对版权与许可证原文。',
  })])), new Date('2026-12-30T00:00:00Z'));

  putText('manifest.json', `${JSON.stringify(manifest, null, 2)}\n`);
  putText('licenses/licenses.json', `${JSON.stringify(licensesIndex, null, 2)}\n`);
  putText('manifest.schema.json', `${JSON.stringify(fixtureSchema(), null, 2)}\n`);
  putText('coverage/reading-v1.json', `${JSON.stringify(PROFILE, null, 2)}\n`);
  putText('coverage/sources.json', sourcesText(sources));
  putText('coverage/verification.json', verificationText(verification));
  putText('CHANGELOG.md', CHANGELOG);
  putText('README.md', '# fixture\n');
  void CUSTOM_TEXT;

  return { files, manifest, licensesIndex, schema: fixtureSchema(), profile: PROFILE, sources, verification, changelog: CHANGELOG };
}

const fixture = createFixture();
export function fixtureFiles(): Map<string, Uint8Array> {
  return fixture.files;
}

export function readRepoText(...parts: string[]): string {
  const bytes = readRepoBytes(...parts);
  return new TextDecoder().decode(bytes);
}

export function readRepoBytes(...parts: string[]): Uint8Array {
  const path = parts.join('/');
  const bytes = fixture.files.get(path);
  if (!bytes) throw new Error(`夹具中不存在文件：${path}`);
  return bytes.slice();
}

export function readRepoBuffer(...parts: string[]): ArrayBuffer {
  const bytes = readRepoBytes(...parts);
  return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
}

export function loadRealManifest(): Manifest {
  return JSON.parse(readRepoText('manifest.json')) as Manifest;
}
export function loadRealLicensesIndex(): LicensesIndex {
  return JSON.parse(readRepoText('licenses', 'licenses.json')) as LicensesIndex;
}
export function loadRealSchema(): Record<string, unknown> {
  return JSON.parse(readRepoText('manifest.schema.json')) as Record<string, unknown>;
}
export function loadRealReadingProfile(): ReadingProfile {
  return JSON.parse(readRepoText('coverage', 'reading-v1.json')) as ReadingProfile;
}
export function loadRealCoverageSources(): CoverageSources {
  return JSON.parse(readRepoText('coverage', 'sources.json')) as CoverageSources;
}
export function loadRealCoverageVerification(): CoverageVerification {
  return JSON.parse(readRepoText('coverage', 'verification.json')) as CoverageVerification;
}
export function loadRealCoverageState(): {
  profile: ReadingProfile;
  sources: CoverageSources;
  verification: CoverageVerification;
} {
  return {
    profile: loadRealReadingProfile(),
    sources: loadRealCoverageSources(),
    verification: loadRealCoverageVerification(),
  };
}

/** 构造内存夹具文件列表（path -> size），用于虚拟仓库校验。 */
export function buildRealBaseFiles(_manifest: Manifest, _licensesIndex: LicensesIndex): Map<string, number> {
  const files = new Map<string, number>();
  for (const [path, bytes] of fixture.files) files.set(path, bytes.length);
  return files;
}
