import { BRANCH, EXPECTED_PRIVATE_REPO, REPO_FULL_NAME } from '../../config';
import { base64ToBytes } from '../base64';
import {
  GitHubApiError,
  githubFetch,
  githubRequest,
  type GitCommitResponse,
  type GitRefResponse,
  type GitTreeResponse,
  type RepoInfo,
  type RequestDeps,
} from './api';

/** 字体资源仓库未私有化：禁止任何写入，也不能让用户误以为已完成私有化。 */
export class PublicRepoError extends Error {
  readonly code = 'public_repo';
  constructor(message = `字体资源仓库 ${REPO_FULL_NAME} 当前为 Public，与预期 Private 不符。为保护字体文件，已禁止上传字体和一切写入操作；请先在 GitHub 手动将仓库设为 Private 后刷新页面。`) {
    super(message);
    this.name = 'PublicRepoError';
  }
}

export interface BlobRef {
  sha: string;
  size: number;
}

export interface RepoTreeSnapshot {
  headSha: string;
  treeSha: string;
  blobs: Map<string, BlobRef>;
  truncated: boolean;
}

let cachedTree: RepoTreeSnapshot | null = null;
let inflightTree: { branch: string; promise: Promise<RepoTreeSnapshot> } | null = null;
let cacheGeneration = 0;

export function invalidateContentCache(): void {
  cachedTree = null;
  inflightTree = null;
  cacheGeneration += 1;
}

/** 检查仓库可见性是否符合 Private 预期。 */
export async function checkRepoVisibility(deps: RequestDeps = {}): Promise<RepoInfo> {
  const info = await githubRequest<RepoInfo>(`/repos/${REPO_FULL_NAME}`, {}, deps);
  if (EXPECTED_PRIVATE_REPO && info.private !== true) {
    throw new PublicRepoError();
  }
  return info;
}

/** 写入前强制校验：仓库非 Private 一律中止，不做任何 Blob/Tree/Commit 请求。 */
export async function assertPrivateRepo(deps: RequestDeps = {}): Promise<RepoInfo> {
  return checkRepoVisibility(deps);
}

/** 读取当前分支 HEAD 与完整文件树（含每个文件的 blob SHA，供大文件读取使用）。 */
export async function getTreeSnapshot(
  branch = BRANCH,
  deps: RequestDeps = {},
  forceRefresh = false,
): Promise<RepoTreeSnapshot> {
  if (!forceRefresh && cachedTree) return cachedTree;
  // 同一时刻多个文件并发读取时复用同一次 HEAD / Tree 请求，避免重复请求与相互覆盖缓存。
  if (!forceRefresh && inflightTree && inflightTree.branch === branch) return inflightTree.promise;
  const generation = cacheGeneration;
  const promise = (async (): Promise<RepoTreeSnapshot> => {
    const ref = await githubRequest<GitRefResponse>(
      `/repos/${REPO_FULL_NAME}/git/ref/heads/${encodeURIComponent(branch)}`,
      {},
      deps,
    );
    const headSha = ref.object.sha;
    const commit = await githubRequest<GitCommitResponse>(
      `/repos/${REPO_FULL_NAME}/git/commits/${headSha}`,
      {},
      deps,
    );
    const tree = await githubRequest<GitTreeResponse>(
      `/repos/${REPO_FULL_NAME}/git/trees/${commit.tree.sha}?recursive=1`,
      {},
      deps,
    );
    if (tree.truncated) {
      throw new Error('仓库文件树过大，GitHub 返回结果被截断，无法安全读取资源');
    }
    const blobs = new Map<string, BlobRef>();
    for (const entry of tree.tree) {
      if (entry.type === 'blob') blobs.set(entry.path, { sha: entry.sha, size: entry.size ?? 0 });
    }
    const snapshot: RepoTreeSnapshot = { headSha, treeSha: tree.sha, blobs, truncated: Boolean(tree.truncated) };
    if (generation === cacheGeneration) cachedTree = snapshot;
    return snapshot;
  })();
  if (!forceRefresh) inflightTree = { branch, promise };
  try {
    return await promise;
  } finally {
    if (inflightTree?.promise === promise) inflightTree = null;
  }
}

/**
 * 通过带授权的 Git Blobs API 读取仓库文件字节。
 *
 * 优先使用 GitHub 的 raw media type 直接返回原始字节，避免 34 MiB 字体文件在内存中
 * 产生多份 Base64 副本；若服务端返回 JSON（base64），仅在必要时解码一次。
 * 绝不使用未经认证的公开 Raw 地址读取私有资源。
 */
export async function readRepoFileBytes(path: string, deps: RequestDeps = {}): Promise<Uint8Array> {
  const snapshot = await getTreeSnapshot(BRANCH, deps);
  const ref = snapshot.blobs.get(path);
  if (!ref) throw new GitHubApiError(`仓库中不存在文件：${path}`, 404, 'not_found');
  const res = await githubFetch(
    `/repos/${REPO_FULL_NAME}/git/blobs/${ref.sha}`,
    { headers: { Accept: 'application/vnd.github.raw+json' } },
    deps,
  );
  const contentType = res.headers.get('content-type') ?? '';
  if (contentType.includes('application/json')) {
    const body = (await res.json()) as { content?: string; encoding?: string };
    if (body.encoding === 'base64' && typeof body.content === 'string') {
      return base64ToBytes(body.content.replace(/\s+/g, ''));
    }
    throw new GitHubApiError(`读取文件失败（意外的 JSON 响应）：${path}`, 500, 'unexpected_body');
  }
  return new Uint8Array(await res.arrayBuffer());
}

export async function readRepoFileText(path: string, deps: RequestDeps = {}): Promise<string> {
  const bytes = await readRepoFileBytes(path, deps);
  return new TextDecoder().decode(bytes);
}

export async function readRepoJson<T>(path: string, deps: RequestDeps = {}): Promise<T> {
  const text = await readRepoFileText(path, deps);
  try {
    return JSON.parse(text) as T;
  } catch {
    throw new GitHubApiError(`仓库文件不是合法 JSON：${path}`, 500, 'invalid_json');
  }
}

/** 读取文件并生成可下载的 Blob URL（浏览器内存，不会外泄 Token）。 */
export async function downloadRepoFileUrl(path: string, deps: RequestDeps = {}): Promise<{ url: string; revoke: () => void }> {
  const bytes = await readRepoFileBytes(path, deps);
  const blob = new Blob([bytes as unknown as BlobPart]);
  const url = URL.createObjectURL(blob);
  return { url, revoke: () => URL.revokeObjectURL(url) };
}
