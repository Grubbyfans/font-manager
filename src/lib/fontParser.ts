import type { Axis, FontFormat } from '../types';

/**
 * 轻量级 SFNT（TTF / OTF）元数据解析器。
 *
 * 管理后台需要在浏览器内完成与 scripts/validate_catalog.py 对齐的校验：
 * OS/2 字重、head/name 斜体标记、fvar 可变轴、cmap 字符覆盖。
 * 这里只读取校验所需的表，不依赖任何第三方字体库，也不修改字体字节。
 */

export class FontParseError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'FontParseError';
  }
}

export interface FontNameDetail {
  nameID: number;
  platformID: number;
  encodingID: number;
  languageID: number;
  value: string;
}

export interface DetectedFontMetadata {
  /** nameID 0：内部版权声明 */
  copyright?: string;
  /** nameID 13：内部许可证说明 */
  licenseDescription?: string;
  /** nameID 14：内部许可证 URL */
  licenseUrl?: string;
  /** nameID 8：厂商 / 版权持有人 */
  manufacturer?: string;
  /** nameID 9：设计师 / 作者 */
  designer?: string;
  /** 英文家族名（Windows 英语或 Mac 英文记录） */
  englishFamily?: string;
  /** 中文字体家族名（zh-CN / zh-TW / zh-HK 记录，若存在） */
  chineseFamily?: string;
  /** 首选家族名（nameID 16） */
  preferredFamily?: string;
  /** PostScript 名称（nameID 6） */
  postScriptName?: string;
  /** 字重名称（nameID 17 / 2） */
  weightName?: string;
  /** 样式名称（nameID 17 / 2） */
  styleName?: string;
}

export interface ParsedFont {
  format: FontFormat;
  /** OS/2.usWeightClass */
  weight: number;
  /** 与 validate_catalog.py 的 font_italic_flag 判定一致 */
  italic: boolean;
  variable: boolean;
  /** 仅可变字体存在，等于 OS/2.usWeightClass */
  defaultWeight?: number;
  axes?: Axis[];
  /** 字体 cmap 覆盖的 Unicode 码点集合 */
  cmap: Set<number>;
  mappedCodePoints: number;
  familyName?: string;
  subfamilyName?: string;
  fullName?: string;
  /** 供上传自动识别使用的扩展元数据 */
  detected?: DetectedFontMetadata;
}

interface TableRecord {
  offset: number;
  length: number;
}

interface SfntView {
  view: DataView;
  tables: Map<string, TableRecord>;
}

const REQUIRED_TABLES = ['OS/2', 'head', 'name', 'cmap'];

function readTag(view: DataView, offset: number): string {
  return String.fromCharCode(
    view.getUint8(offset),
    view.getUint8(offset + 1),
    view.getUint8(offset + 2),
    view.getUint8(offset + 3),
  );
}

function openSfnt(buffer: ArrayBuffer): SfntView {
  const view = new DataView(buffer);
  if (buffer.byteLength < 12) throw new FontParseError('文件过小，不是有效的 TTF / OTF 字体');
  const version = view.getUint32(0);
  const tag = readTag(view, 0);
  if (tag === 'ttcf') throw new FontParseError('不支持 TrueType Collection（.ttc），请提供单个 TTF / OTF 文件');
  const valid = version === 0x00010000 || tag === 'OTTO' || tag === 'true' || tag === 'typ1';
  if (!valid) throw new FontParseError('文件头不是有效的 SFNT 字体标识');
  const numTables = view.getUint16(4);
  if (numTables === 0 || numTables > 512) throw new FontParseError('字体表数量异常');
  const tables = new Map<string, TableRecord>();
  for (let i = 0; i < numTables; i += 1) {
    const rec = 12 + i * 16;
    if (rec + 16 > buffer.byteLength) throw new FontParseError('字体表目录被截断');
    const name = readTag(view, rec);
    const offset = view.getUint32(rec + 8);
    const length = view.getUint32(rec + 12);
    if (offset + length > buffer.byteLength) throw new FontParseError(`字体表 ${name} 越界，文件可能已损坏`);
    tables.set(name, { offset, length });
  }
  for (const req of REQUIRED_TABLES) {
    if (!tables.has(req)) throw new FontParseError(`缺少必要的字体表：${req}`);
  }
  return { view, tables };
}

function decodeNameRecord(view: DataView, offset: number, length: number, platformID: number): string {
  const bytes = new Uint8Array(view.buffer, view.byteOffset + offset, length);
  if (platformID === 0 || platformID === 3) {
    // UTF-16BE
    let out = '';
    for (let i = 0; i + 1 < bytes.length; i += 2) {
      const code = (bytes[i] << 8) | bytes[i + 1];
      if (code === 0) break;
      out += String.fromCharCode(code);
    }
    return out;
  }
  let out = '';
  for (let i = 0; i < bytes.length; i += 1) {
    if (bytes[i] === 0) break;
    out += String.fromCharCode(bytes[i]);
  }
  return out;
}

const DETECTED_NAME_IDS = new Set([0, 1, 2, 4, 6, 8, 9, 13, 14, 16, 17]);
const LEGACY_NAME_IDS = new Set([1, 2, 4, 17]);

function parseNameRecords(view: DataView, table: TableRecord): FontNameDetail[] {
  const base = table.offset;
  const end = table.offset + table.length;
  const count = view.getUint16(base + 2);
  const stringOffset = view.getUint16(base + 4);
  const records: FontNameDetail[] = [];
  for (let i = 0; i < count; i += 1) {
    const rec = base + 6 + i * 12;
    if (rec + 12 > end) break;
    const platformID = view.getUint16(rec);
    const encodingID = view.getUint16(rec + 2);
    const languageID = view.getUint16(rec + 4);
    const nameID = view.getUint16(rec + 6);
    const length = view.getUint16(rec + 8);
    const offset = view.getUint16(rec + 10);
    if (!LEGACY_NAME_IDS.has(nameID) && !DETECTED_NAME_IDS.has(nameID)) continue;
    const abs = base + stringOffset + offset;
    if (abs + length > end) continue;
    if (
      !(
        (platformID === 3 && (encodingID === 1 || encodingID === 10)) ||
        platformID === 0 ||
        (platformID === 1 && encodingID === 0)
      )
    ) {
      continue;
    }
    const value = decodeNameRecord(view, abs, length, platformID).trim();
    if (value) records.push({ nameID, platformID, encodingID, languageID, value });
  }
  return records;
}

function nameScore(r: FontNameDetail): number {
  if (r.platformID === 3 && (r.encodingID === 1 || r.encodingID === 10)) {
    return r.languageID === 0x0409 ? 6 : r.languageID === 0x0804 ? 5 : 4;
  }
  if (r.platformID === 0) return 3;
  if (r.platformID === 1 && r.encodingID === 0) return r.languageID === 0 ? 2 : 1;
  return 0;
}

function isChineseName(r: FontNameDetail): boolean {
  if (r.platformID === 3) return [0x0804, 0x0404, 0x0c04, 0x1404].includes(r.languageID);
  if (r.platformID === 1) return [19, 33].includes(r.languageID);
  return false;
}

function isEnglishName(r: FontNameDetail): boolean {
  if (r.platformID === 3) return r.languageID === 0x0409;
  if (r.platformID === 1) return r.languageID === 0;
  return false;
}

function bestOf(records: FontNameDetail[], nameIDs: number[], predicate?: (r: FontNameDetail) => boolean): string | undefined {
  // nameIDs 的顺序代表优先级：例如 [16, 1] 优先使用排版家族名（nameID 16），
  // 缺失时才回退到传统家族名（nameID 1），避免 "LXGW WenKai Mono Light" 被当成独立家族。
  let best: { value: string; score: number; rank: number } | null = null;
  for (const r of records) {
    const rank = nameIDs.indexOf(r.nameID);
    if (rank < 0) continue;
    if (predicate && !predicate(r)) continue;
    const score = nameScore(r);
    if (
      !best ||
      rank < best.rank ||
      (rank === best.rank && score > best.score)
    ) {
      best = { value: r.value, score, rank };
    }
  }
  return best?.value;
}

function parseNames(view: DataView, table: TableRecord): Record<number, string> {
  const records = parseNameRecords(view, table);
  const result: Record<number, string> = {};
  for (const nameID of LEGACY_NAME_IDS) {
    const value = bestOf(records, [nameID]);
    if (value) result[nameID] = value;
  }
  return result;
}

function detectMetadata(records: FontNameDetail[]): DetectedFontMetadata {
  const copyright = bestOf(records, [0]);
  const licenseDescription = bestOf(records, [13]);
  const licenseUrl = bestOf(records, [14]);
  const manufacturer = bestOf(records, [8]);
  const designer = bestOf(records, [9]);
  const englishFamily =
    bestOf(records, [16, 1], isEnglishName) ?? bestOf(records, [16, 1], (r) => r.platformID === 0) ?? bestOf(records, [16, 1]);
  const chineseFamily = bestOf(records, [16, 1], isChineseName);
  const preferredFamily = bestOf(records, [16]);
  const postScriptName = bestOf(records, [6]);
  const styleName = bestOf(records, [17, 2]);
  const weightName = bestOf(records, [17, 2]);
  return {
    ...(copyright ? { copyright } : {}),
    ...(licenseDescription ? { licenseDescription } : {}),
    ...(licenseUrl ? { licenseUrl } : {}),
    ...(manufacturer ? { manufacturer } : {}),
    ...(designer ? { designer } : {}),
    ...(englishFamily ? { englishFamily } : {}),
    ...(chineseFamily ? { chineseFamily } : {}),
    ...(preferredFamily ? { preferredFamily } : {}),
    ...(postScriptName ? { postScriptName } : {}),
    ...(weightName ? { weightName } : {}),
    ...(styleName ? { styleName } : {}),
  };
}

function parseFvar(view: DataView, table: TableRecord): Axis[] {
  const base = table.offset;
  const axesArrayOffset = view.getUint16(base + 4);
  const axisCount = view.getUint16(base + 8);
  const axisSize = view.getUint16(base + 10);
  if (axisCount === 0 || axisCount > 32) throw new FontParseError('fvar 轴数量异常');
  if (axisSize < 20) throw new FontParseError('fvar 轴记录长度异常');
  const axes: Axis[] = [];
  for (let i = 0; i < axisCount; i += 1) {
    const off = base + axesArrayOffset + i * axisSize;
    if (off + 20 > base + table.length) throw new FontParseError('fvar 轴数据越界');
    const tag = readTag(view, off);
    const min = view.getInt32(off + 4) / 65536;
    const def = view.getInt32(off + 8) / 65536;
    const max = view.getInt32(off + 12) / 65536;
    axes.push({ tag, min, default: def, max });
  }
  return axes;
}

function parseCmapFormat4(view: DataView, offset: number, tableEnd: number, cmap: Set<number>): void {
  const segCountX2 = view.getUint16(offset + 6);
  const segCount = segCountX2 / 2;
  const endOffset = offset + 14;
  const startOffset = endOffset + segCountX2 + 2;
  const deltaOffset = startOffset + segCountX2;
  const rangeOffsetOffset = deltaOffset + segCountX2;
  if (rangeOffsetOffset + segCountX2 > tableEnd) throw new FontParseError('cmap format 4 数据越界');
  for (let i = 0; i < segCount; i += 1) {
    const endCode = view.getUint16(endOffset + i * 2);
    const startCode = view.getUint16(startOffset + i * 2);
    const idDelta = view.getInt16(deltaOffset + i * 2);
    const rangeOffsetPos = rangeOffsetOffset + i * 2;
    const idRangeOffset = view.getUint16(rangeOffsetPos);
    if (startCode > endCode) continue;
    for (let cp = startCode; cp <= endCode; cp += 1) {
      if (cp === 0xffff) continue;
      let glyph: number;
      if (idRangeOffset === 0) {
        glyph = (cp + idDelta) & 0xffff;
      } else {
        const glyphPos = rangeOffsetPos + idRangeOffset + (cp - startCode) * 2;
        if (glyphPos + 2 > tableEnd) continue;
        glyph = view.getUint16(glyphPos);
        if (glyph !== 0) glyph = (glyph + idDelta) & 0xffff;
      }
      if (glyph !== 0) cmap.add(cp);
    }
  }
}

function parseCmapFormat12(view: DataView, offset: number, tableEnd: number, cmap: Set<number>): void {
  if (offset + 16 > tableEnd) throw new FontParseError('cmap format 12 数据越界');
  const numGroups = view.getUint32(offset + 12);
  if (numGroups > 200000) throw new FontParseError('cmap format 12 分组数量异常');
  for (let i = 0; i < numGroups; i += 1) {
    const g = offset + 16 + i * 12;
    if (g + 12 > tableEnd) break;
    const start = view.getUint32(g);
    const end = view.getUint32(g + 4);
    const startGlyph = view.getUint32(g + 8);
    if (end < start) continue;
    const limit = Math.min(end, 0x10ffff);
    for (let cp = start; cp <= limit; cp += 1) {
      if (startGlyph + (cp - start) !== 0) cmap.add(cp);
      if (cmap.size > 400000) return;
    }
  }
}

function parseCmap(view: DataView, table: TableRecord): Set<number> {
  const base = table.offset;
  const tableEnd = base + table.length;
  const numTables = view.getUint16(base + 2);
  let best: { offset: number; score: number } | null = null;
  for (let i = 0; i < numTables; i += 1) {
    const rec = base + 4 + i * 8;
    if (rec + 8 > tableEnd) break;
    const platformID = view.getUint16(rec);
    const encodingID = view.getUint16(rec + 2);
    const subOffset = view.getUint32(rec + 4);
    let score = 0;
    if (platformID === 3 && encodingID === 10) score = 6;
    else if (platformID === 0 && (encodingID === 4 || encodingID === 6)) score = 5;
    else if (platformID === 3 && encodingID === 1) score = 4;
    else if (platformID === 0) score = 3;
    else if (platformID === 1 && encodingID === 0) score = 1;
    if (score > (best?.score ?? 0)) best = { offset: base + subOffset, score };
  }
  if (!best) throw new FontParseError('cmap 表没有可用的 Unicode 子表');
  const off = best.offset;
  if (off + 4 > tableEnd) throw new FontParseError('cmap 子表越界');
  const format = view.getUint16(off);
  const cmap = new Set<number>();
  if (format === 4) {
    parseCmapFormat4(view, off, tableEnd, cmap);
  } else if (format === 12) {
    parseCmapFormat12(view, off, tableEnd, cmap);
  } else if (format === 6) {
    const firstCode = view.getUint16(off + 6);
    const entryCount = view.getUint16(off + 8);
    for (let i = 0; i < entryCount; i += 1) {
      const glyph = view.getUint16(off + 10 + i * 2);
      if (glyph !== 0) cmap.add(firstCode + i);
    }
  } else if (format === 0) {
    for (let cp = 0; cp < 256; cp += 1) {
      if (view.getUint8(off + 6 + cp) !== 0) cmap.add(cp);
    }
  } else {
    throw new FontParseError(`暂不支持的 cmap 子表格式：${format}`);
  }
  return cmap;
}

export function parseFont(buffer: ArrayBuffer): ParsedFont {
  const { view, tables } = openSfnt(buffer);

  const os2 = tables.get('OS/2')!;
  if (os2.length < 6) throw new FontParseError('OS/2 表长度异常');
  const weight = view.getUint16(os2.offset + 4);
  if (weight < 1 || weight > 1000) throw new FontParseError(`OS/2 字重异常：${weight}`);

  const head = tables.get('head')!;
  if (head.length < 46) throw new FontParseError('head 表长度异常');
  const macStyle = view.getUint16(head.offset + 44);
  let fsSelectionItalic = false;
  if (os2.length >= 64) {
    const fsSelection = view.getUint16(os2.offset + 62);
    fsSelectionItalic = (fsSelection & 0x01) !== 0;
  }

  const nameRecords = parseNameRecords(view, tables.get('name')!);
  const names = parseNames(view, tables.get('name')!);
  const subfamily = (names[2] ?? '').toLowerCase();
  const typoSubfamily = (names[17] ?? '').toLowerCase();
  const italic =
    fsSelectionItalic || (macStyle & 0x02) !== 0 || subfamily.includes('italic') || typoSubfamily.includes('italic');

  const fvar = tables.get('fvar');
  const variable = Boolean(fvar);
  const axes = fvar ? parseFvar(view, fvar) : undefined;

  const cmap = parseCmap(view, tables.get('cmap')!);
  const sfntTag = readTag(view, 0);
  const format: FontFormat = sfntTag === 'OTTO' ? 'otf' : 'ttf';

  return {
    format,
    weight,
    italic,
    variable,
    ...(variable ? { defaultWeight: weight, axes } : {}),
    cmap,
    mappedCodePoints: cmap.size,
    familyName: names[1],
    subfamilyName: names[17] || names[2],
    fullName: names[4],
    detected: detectMetadata(nameRecords),
  };
}

/** 检查一段文字是否全部被字体 cmap 覆盖，返回缺失字符列表。 */
export function missingChars(parsed: ParsedFont, text: string): string[] {
  const missing: string[] = [];
  const seen = new Set<string>();
  for (const ch of text) {
    if (/\s/.test(ch)) continue;
    if (!parsed.cmap.has(ch.codePointAt(0)!)) {
      if (!seen.has(ch)) {
        seen.add(ch);
        missing.push(ch);
      }
    }
  }
  return missing;
}
