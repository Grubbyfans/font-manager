import { describe, expect, it } from 'vitest';
import { parseFont, FontParseError, missingChars } from '../lib/fontParser';
import { bytesToBase64Chunked, base64ToBytes } from '../lib/base64';
import { sha256Hex } from '../lib/sha256';
import { loadRealManifest, readRepoBuffer, readRepoBytes } from './helpers';

describe('字体解析器（SFNT 元数据与可变轴规则）', () => {
  it('解析可变中文字体 Noto Sans SC：fvar、默认字重与 cmap 覆盖', () => {
    const parsed = parseFont(readRepoBuffer('fonts/chinese/noto-sans-sc/NotoSansSC-Variable.ttf'));
    expect(parsed.format).toBe('ttf');
    expect(parsed.variable).toBe(true);
    expect(parsed.defaultWeight).toBe(100);
    expect(parsed.weight).toBe(100);
    expect(parsed.italic).toBe(false);
    expect(parsed.axes).toEqual([{ tag: 'wght', min: 100, default: 100, max: 900 }]);
    expect(parsed.cmap.has('静'.codePointAt(0)!)).toBe(true);
    expect(parsed.cmap.has('A'.codePointAt(0)!)).toBe(true);
    expect(parsed.mappedCodePoints).toBeGreaterThan(20000);
    expect(parsed.detected?.chineseFamily).toBe('思源黑体');
    expect(parsed.detected?.englishFamily).toBe('Noto Sans SC');
  });

  it('解析静态斜体 Literata：字重 700、斜体标记、非可变', () => {
    const parsed = parseFont(readRepoBuffer('fonts/english/literata/Literata-BoldItalic.ttf'));
    expect(parsed.variable).toBe(false);
    expect(parsed.italic).toBe(true);
    expect(parsed.weight).toBe(700);
    expect(parsed.axes).toBeUndefined();
    expect(parsed.defaultWeight).toBeUndefined();
  });

  it('解析可变斜体 Crimson Pro Italic：fvar + italic', () => {
    const manifest = loadRealManifest();
    const font = manifest.fonts.find((f) => f.id === 'crimson-pro')!;
    const italic = font.variants.find((v) => v.style === 'italic')!;
    const parsed = parseFont(readRepoBuffer(...italic.file.split('/')));
    expect(parsed.variable).toBe(true);
    expect(parsed.italic).toBe(true);
    expect(parsed.defaultWeight).toBe(italic.defaultWeight);
    expect(parsed.axes).toEqual(italic.axes);
  });

  it('解析 OTF 字体（CFF 轮廓）', () => {
    const manifest = loadRealManifest();
    const otfVariant = manifest.fonts.flatMap((f) => f.variants).find((v) => v.format === 'otf')!;
    const parsed = parseFont(readRepoBuffer(...otfVariant.file.split('/')));
    expect(parsed.format).toBe('otf');
    expect(parsed.weight).toBe(otfVariant.weight);
    expect(parsed.italic).toBe(otfVariant.style === 'italic');
  });

  it('解析结果与目录 manifest 的元数据逐项一致（抽样 9 个字体文件）', () => {
    const manifest = loadRealManifest();
    const sample = [
      ['noto-sans-sc', 'regular'],
      ['noto-serif-sc', 'regular'],
      ['lxgw-wenkai', 'medium'],
      ['merriweather', 'italic'],
      ['literata', 'bold'],
      ['jetbrains-mono', 'semibold'],
      ['jetbrains-mono', 'bold-italic'],
      ['noto-serif', 'regular'],
      ['atkinson-hyperlegible', 'bold'],
    ];
    for (const [fontId, variantId] of sample) {
      const font = manifest.fonts.find((f) => f.id === fontId)!;
      const variant = font.variants.find((v) => v.id === variantId)!;
      const parsed = parseFont(readRepoBuffer(...variant.file.split('/')));
      expect(parsed.variable, `${fontId}/${variantId} variable`).toBe(variant.variable);
      expect(parsed.italic, `${fontId}/${variantId} italic`).toBe(variant.style === 'italic');
      if (variant.variable) {
        expect(parsed.defaultWeight, `${fontId}/${variantId} defaultWeight`).toBe(variant.defaultWeight);
        expect(parsed.axes, `${fontId}/${variantId} axes`).toEqual(variant.axes);
      } else {
        expect(parsed.weight, `${fontId}/${variantId} weight`).toBe(variant.weight);
      }
      expect(missingChars(parsed, font.preview.latin)).toEqual([]);
      if (font.preview.chinese) expect(missingChars(parsed, font.preview.chinese)).toEqual([]);
    }
  });

  it('提取内部版权、许可证与作者等自动识别字段', () => {
    const bytes = readRepoBytes('fonts/english/literata/Literata-Regular.ttf');
    const parsed = parseFont(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer);
    expect(parsed.detected?.copyright).toContain('Copyright 2026 Literata Fixture.');
    expect(parsed.detected?.designer).toBe('Fixture Designer');
    expect(parsed.detected?.englishFamily).toBe('Literata');
  });

  it('损坏或非字体文件抛出 FontParseError', () => {
    expect(() => parseFont(new ArrayBuffer(4))).toThrow(FontParseError);
    const garbage = new Uint8Array(64).fill(0x41).buffer;
    expect(() => parseFont(garbage)).toThrow(FontParseError);
    const ttc = new Uint8Array(64);
    ttc.set([0x74, 0x74, 0x63, 0x66], 0);
    expect(() => parseFont(ttc.buffer)).toThrow(/TrueType Collection/);
  });

  it('missingChars 能识别字体未覆盖的字符', () => {
    const parsed = parseFont(readRepoBuffer('fonts/english/literata/Literata-Regular.ttf'));
    expect(missingChars(parsed, 'Hello')).toEqual([]);
    expect(missingChars(parsed, '静')).toEqual(['静']);
  });
});

describe('分块 Base64 与 SHA-256', () => {
  it('不同长度与分块大小下与 Buffer 编码一致', () => {
    for (const size of [0, 1, 2, 3, 4, 5, 1000, 65537]) {
      const bytes = new Uint8Array(size);
      for (let i = 0; i < size; i += 1) bytes[i] = (i * 31 + 7) & 0xff;
      const expected = Buffer.from(bytes).toString('base64');
      expect(bytesToBase64Chunked(bytes)).toBe(expected);
      expect(bytesToBase64Chunked(bytes, 9)).toBe(expected);
      expect(bytesToBase64Chunked(bytes, 3 * 1024 * 1024)).toBe(expected);
      expect(Buffer.from(base64ToBytes(expected)).equals(Buffer.from(bytes))).toBe(true);
    }
  });

  it('超过 3 MiB 的二进制文件分块编码后仍可还原', () => {
    const size = 3 * 1024 * 1024 + 17;
    const bytes = new Uint8Array(size);
    for (let i = 0; i < size; i += 1) bytes[i] = (i * 13 + 5) & 0xff;
    const encoded = bytesToBase64Chunked(bytes);
    expect(encoded).toBe(Buffer.from(bytes).toString('base64'));
    const decoded = base64ToBytes(encoded);
    expect(decoded.length).toBe(size);
    expect(decoded[0]).toBe(bytes[0]);
    expect(decoded[size - 1]).toBe(bytes[size - 1]);
  });

  it('chunkSize 不是 3 的倍数时拒绝执行', () => {
    expect(() => bytesToBase64Chunked(new Uint8Array(3), 4)).toThrow();
  });

  it('SHA-256 与 Node crypto 一致', async () => {
    const bytes = readRepoBytes('manifest.json');
    const expected = (await import('node:crypto')).createHash('sha256').update(bytes).digest('hex');
    expect(await sha256Hex(bytes)).toBe(expected);
  });
});
