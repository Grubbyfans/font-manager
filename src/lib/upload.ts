import { MAX_UPLOAD_BYTES, MAX_UPLOAD_MB } from '../config';
import { parseFont, type ParsedFont } from './fontParser';
import { sha256Hex } from './sha256';

export interface ParsedUpload {
  filename: string;
  bytes: Uint8Array;
  parsed: ParsedFont;
  size: number;
  sha256: string;
}

/** 读取并解析上传的字体文件；超过安全阈值时给出明确提示而不是静默失败。 */
export async function inspectFontFile(file: File, maxBytes: number = MAX_UPLOAD_BYTES): Promise<ParsedUpload> {
  const lower = file.name.toLowerCase();
  if (!lower.endsWith('.ttf') && !lower.endsWith('.otf')) {
    throw new Error(`${file.name}：仅支持 .ttf / .otf 字体文件`);
  }
  if (file.size === 0) throw new Error(`${file.name}：文件为空`);
  if (file.size > maxBytes) {
    throw new Error(
      `${file.name}：文件大小 ${(file.size / 1024 / 1024).toFixed(1)} MiB 超过应用安全阈值 ${Math.round(maxBytes / 1024 / 1024)} MiB（${MAX_UPLOAD_MB} MB，可通过 VITE_MAX_UPLOAD_MB 调整），已拒绝上传`,
    );
  }
  const buffer = await file.arrayBuffer();
  const bytes = new Uint8Array(buffer);
  let parsed: ParsedFont;
  try {
    parsed = parseFont(buffer);
  } catch (e) {
    throw new Error(`${file.name}：无法解析字体文件（${(e as Error).message}）`);
  }
  const sha256 = await sha256Hex(bytes);
  return { filename: file.name, bytes, parsed, size: bytes.length, sha256 };
}
