import type { RepoFileSystem } from './validation';

export interface FileChange {
  path: string;
  kind: 'upsert' | 'delete';
  /** upsert 时的原始字节（文本文件同样以 UTF-8 字节保存） */
  bytes?: Uint8Array;
  /** 仅用于界面展示的说明 */
  note?: string;
}

export class PathSafetyError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'PathSafetyError';
  }
}

const FONT_FILE_RE = /^fonts\/(chinese|english|mono)\/[a-z0-9-]+\/[^/\\]+\.(ttf|otf)$/;
const LICENSE_FILE_RE = /^licenses\/(OFL|IPA|CUSTOM)\/[a-z0-9-]+-(OFL\.txt|IPA\.md|LICENSE\.txt)$/;
const WRITABLE_EXACT = new Set([
  'manifest.json',
  'licenses/licenses.json',
  'CHANGELOG.md',
  'coverage/verification.json',
  'coverage/sources.json',
]);

/** 规范化并校验仓库相对路径，拒绝绝对路径、反斜杠、.. 与控制字符。 */
export function normalizeRepoPath(input: string): string {
  if (typeof input !== 'string' || input.length === 0) throw new PathSafetyError('路径不能为空');
  if (input.startsWith('/') || input.includes('\\')) throw new PathSafetyError(`非法路径：${input}`);
  if (/[\u0000-\u001f]/.test(input)) throw new PathSafetyError(`路径包含控制字符：${JSON.stringify(input)}`);
  const parts = input.split('/');
  if (parts.some((p) => p === '' || p === '.' || p === '..')) throw new PathSafetyError(`路径包含非法片段：${input}`);
  return input;
}

export function isRootProtected(path: string): boolean {
  return !path.startsWith('fonts/') && !path.startsWith('licenses/');
}

/**
 * 写入 / 删除路径白名单校验。
 * 任何根目录文件（README、Schema、脚本、工作流、网站源码）都不允许被管理后台修改或删除。
 */
export function assertSafeChange(change: FileChange): void {
  const path = normalizeRepoPath(change.path);
  if (change.kind === 'upsert') {
    const allowed =
      WRITABLE_EXACT.has(path) ||
      FONT_FILE_RE.test(path) ||
      LICENSE_FILE_RE.test(path);
    if (!allowed) throw new PathSafetyError(`不允许写入该路径：${path}`);
    if (!change.bytes || change.bytes.length === 0) throw new PathSafetyError(`写入内容为空：${path}`);
    return;
  }
  // delete
  if (WRITABLE_EXACT.has(path)) throw new PathSafetyError(`不允许删除受保护文件：${path}`);
  const deletable = FONT_FILE_RE.test(path) || LICENSE_FILE_RE.test(path);
  if (!deletable) throw new PathSafetyError(`不允许删除该路径：${path}`);
}

export function assertSafeChanges(changes: FileChange[]): void {
  const seen = new Set<string>();
  for (const change of changes) {
    assertSafeChange(change);
    const path = normalizeRepoPath(change.path);
    if (seen.has(path)) throw new PathSafetyError(`同一路径在本次提交中重复出现：${path}`);
    seen.add(path);
  }
}

export function textChange(path: string, text: string, note?: string): FileChange {
  return { path, kind: 'upsert', bytes: new TextEncoder().encode(text), note };
}

export function binaryChange(path: string, bytes: Uint8Array, note?: string): FileChange {
  return { path, kind: 'upsert', bytes, note };
}

export function deleteChange(path: string, note?: string): FileChange {
  return { path, kind: 'delete', note };
}

/**
 * 虚拟仓库视图：把「当前 Git Tree 的文件列表」与「本次待提交的变更」合并成一个
 * 与真实仓库一致的只读文件系统，供提交前校验使用。
 */
export class VirtualRepo implements RepoFileSystem {
  private readonly sizes = new Map<string, number>();
  private readonly contents = new Map<string, Uint8Array>();

  constructor(baseFiles: Iterable<[string, number]>, changes: FileChange[]) {
    for (const [path, size] of baseFiles) this.sizes.set(path, size);
    for (const change of changes) {
      const path = normalizeRepoPath(change.path);
      if (change.kind === 'delete') {
        this.sizes.delete(path);
        this.contents.delete(path);
      } else {
        const bytes = change.bytes ?? new Uint8Array();
        this.sizes.set(path, bytes.length);
        this.contents.set(path, bytes);
      }
    }
  }

  listFiles(): string[] {
    return [...this.sizes.keys()];
  }

  exists(path: string): boolean {
    return this.sizes.has(path);
  }

  size(path: string): number | null {
    return this.sizes.get(path) ?? null;
  }

  bytes(path: string): Uint8Array | undefined {
    return this.contents.get(path);
  }

  text(path: string): string | undefined {
    const bytes = this.contents.get(path);
    return bytes ? new TextDecoder().decode(bytes) : undefined;
  }
}
