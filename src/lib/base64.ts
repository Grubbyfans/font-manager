/**
 * 分块 Base64 编码。
 *
 * 字体文件体积较大（最大约 34 MiB，安全阈值 50 MiB），不能把整个文件先转成
 * 一个巨大的二进制字符串再 btoa，也不允许按 UTF-8 文本处理二进制。
 * 这里以 3 字节对齐的分块分别编码再拼接，结果与一次性编码完全一致，
 * 同时把单次转换的临时内存控制在数 MiB 以内。
 */
const DEFAULT_CHUNK = 3 * 1024 * 1024; // 3 MiB，必为 3 的倍数
const SUB_CHUNK = 0x8000;

export function bytesToBase64Chunked(bytes: Uint8Array, chunkSize: number = DEFAULT_CHUNK): string {
  if (chunkSize <= 0 || chunkSize % 3 !== 0) {
    throw new Error('chunkSize 必须是 3 的正整数倍');
  }
  if (bytes.length === 0) return '';
  const parts: string[] = [];
  for (let offset = 0; offset < bytes.length; offset += chunkSize) {
    const end = Math.min(offset + chunkSize, bytes.length);
    const slice = bytes.subarray(offset, end);
    let binary = '';
    for (let i = 0; i < slice.length; i += SUB_CHUNK) {
      const sub = slice.subarray(i, Math.min(i + SUB_CHUNK, slice.length));
      binary += String.fromCharCode.apply(null, sub as unknown as number[]);
    }
    parts.push(btoa(binary));
  }
  return parts.join('');
}

export function utf8ToBase64(text: string): string {
  return bytesToBase64Chunked(new TextEncoder().encode(text));
}

export function base64ToBytes(base64: string): Uint8Array {
  const binary = atob(base64);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) out[i] = binary.charCodeAt(i);
  return out;
}
