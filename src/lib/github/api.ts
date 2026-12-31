import { BRANCH, GITHUB_API, REPO_FULL_NAME } from '../../config';
import { tokenStore } from './tokenStore';

export class GitHubApiError extends Error {
  readonly status: number;
  readonly code: string;

  constructor(message: string, status: number, code = 'api_error') {
    super(message);
    this.name = 'GitHubApiError';
    this.status = status;
    this.code = code;
  }
}

/** 令牌失效、被撤销或过期：调用方必须立即停止所有写操作并回到未登录状态。 */
export class AuthExpiredError extends GitHubApiError {
  constructor(
    message = 'GitHub 返回 401：令牌无效、已过期或已被撤销，已清除本地令牌并停止写操作，请重新输入 Fine-grained PAT',
  ) {
    super(message, 401, 'auth_expired');
    this.name = 'AuthExpiredError';
  }
}

/** 令牌有效但缺少执行该操作所需的权限（403，且不是速率限制）。 */
export class PermissionDeniedError extends GitHubApiError {
  constructor(message: string) {
    super(message, 403, 'forbidden');
    this.name = 'PermissionDeniedError';
  }
}

export class RateLimitError extends GitHubApiError {
  readonly resetAt: number | null;
  constructor(message: string, resetAt: number | null) {
    super(message, 403, 'rate_limit');
    this.name = 'RateLimitError';
    this.resetAt = resetAt;
  }
}

export class ConflictError extends Error {
  readonly code: string;
  constructor(code: string, message: string) {
    super(message);
    this.name = 'ConflictError';
    this.code = code;
  }
}

export interface RequestDeps {
  fetchImpl?: typeof fetch;
  /** 仅测试或特殊场景显式传入；默认从内存 tokenStore 读取 */
  token?: string | null;
  signal?: AbortSignal;
}

interface ApiErrorBody {
  message?: string;
  documentation_url?: string;
  errors?: Array<{ message?: string; code?: string; field?: string }>;
}

function authHeaders(token: string): Record<string, string> {
  return {
    Authorization: `Bearer ${token}`,
    Accept: 'application/vnd.github+json',
    'X-GitHub-Api-Version': '2022-11-28',
  };
}

/** 带授权的 GitHub API 原始请求；统一处理 401/403/速率限制，并返回响应供 JSON 或二进制读取。 */
export async function githubFetch(
  path: string,
  init: { method?: string; body?: unknown; headers?: Record<string, string> } = {},
  deps: RequestDeps = {},
): Promise<Response> {
  const fetchImpl = deps.fetchImpl ?? fetch;
  const token = deps.token !== undefined ? deps.token : tokenStore.get();
  if (!token) throw new AuthExpiredError('未登录或本地会话已结束，请重新输入 Fine-grained PAT');

  const url = path.startsWith('http') ? path : `${GITHUB_API}${path}`;
  const headers: Record<string, string> = { ...authHeaders(token), ...(init.headers ?? {}) };
  let body: string | undefined;
  if (init.body !== undefined) {
    headers['Content-Type'] = 'application/json';
    body = JSON.stringify(init.body);
  }

  let res: Response;
  try {
    // GitHub API 的 GET 响应默认带 Cache-Control: max-age=60，浏览器会缓存最多 60 秒；
    // 提交后立即刷新会读到旧 HEAD / 旧 manifest，因此禁用 HTTP 缓存，始终读取最新数据。
    res = await fetchImpl(url, {
      method: init.method ?? 'GET',
      headers,
      body,
      signal: deps.signal,
      cache: 'no-store',
    });
  } catch (err) {
    if ((err as Error).name === 'AbortError') throw err;
    throw new GitHubApiError(
      `网络中断或无法连接 GitHub API，请检查网络后重试（${(err as Error).message}）`,
      0,
      'network',
    );
  }

  if (res.status === 401) {
    tokenStore.clear();
    throw new AuthExpiredError();
  }

  if (!res.ok) {
    let info: ApiErrorBody = {};
    try {
      info = (await res.json()) as ApiErrorBody;
    } catch {
      /* 忽略非 JSON 错误体 */
    }
    if (res.status === 403 && res.headers.get('x-ratelimit-remaining') === '0') {
      const reset = Number(res.headers.get('x-ratelimit-reset'));
      throw new RateLimitError('GitHub API 速率限制已用尽，请稍后再试', Number.isFinite(reset) ? reset * 1000 : null);
    }
    const detail = info.errors?.map((e) => e.message ?? e.code ?? '').filter(Boolean).join('; ');
    if (res.status === 403) {
      throw new PermissionDeniedError(
        `GitHub 返回 403：当前令牌无权执行该操作（Fine-grained PAT 需对 ${REPO_FULL_NAME} 具备 Contents: Read and write）${detail ? `：${detail}` : info.message ? `：${info.message}` : ''}`,
      );
    }
    throw new GitHubApiError(
      `GitHub API 错误（${res.status}）：${info.message ?? res.statusText}${detail ? `（${detail}）` : ''}`,
      res.status,
    );
  }
  return res;
}

export async function githubRequest<T>(
  path: string,
  init: { method?: string; body?: unknown; headers?: Record<string, string> } = {},
  deps: RequestDeps = {},
): Promise<T> {
  const res = await githubFetch(path, init, deps);
  if (res.status === 204) return undefined as T;
  const text = await res.text();
  if (!text) return undefined as T;
  return JSON.parse(text) as T;
}

export interface GitRefResponse {
  ref: string;
  object: { sha: string; type: string };
}

export interface GitCommitResponse {
  sha: string;
  tree: { sha: string };
  parents: Array<{ sha: string }>;
  message: string;
  author?: { name: string; email: string; date: string };
  committer?: { name: string; email: string; date: string };
}

export interface GitTreeEntry {
  path: string;
  mode: string;
  type: 'blob' | 'tree' | 'commit';
  sha: string;
  size?: number;
}

export interface GitTreeResponse {
  sha: string;
  tree: GitTreeEntry[];
  truncated: boolean;
}

export interface RepoInfo {
  full_name: string;
  private: boolean;
  default_branch: string;
  permissions?: { admin?: boolean; maintain?: boolean; push?: boolean; triage?: boolean; pull?: boolean };
  size?: number;
  pushed_at?: string;
  html_url?: string;
}

export async function getHeadSha(branch = BRANCH, deps: RequestDeps = {}): Promise<string> {
  const ref = await githubRequest<GitRefResponse>(
    `/repos/${REPO_FULL_NAME}/git/ref/heads/${encodeURIComponent(branch)}`,
    {},
    deps,
  );
  return ref.object.sha;
}

export async function getCommit(sha: string, deps: RequestDeps = {}): Promise<GitCommitResponse> {
  return githubRequest<GitCommitResponse>(`/repos/${REPO_FULL_NAME}/git/commits/${sha}`, {}, deps);
}

/** 读取指定提交的完整文件列表（仅 blob），返回 path -> size。 */
export async function getTreeFiles(
  treeSha: string,
  deps: RequestDeps = {},
): Promise<{ sha: string; files: Map<string, number>; truncated: boolean }> {
  const tree = await githubRequest<GitTreeResponse>(
    `/repos/${REPO_FULL_NAME}/git/trees/${treeSha}?recursive=1`,
    {},
    deps,
  );
  const files = new Map<string, number>();
  for (const entry of tree.tree) {
    if (entry.type === 'blob') files.set(entry.path, entry.size ?? 0);
  }
  return { sha: tree.sha, files, truncated: Boolean(tree.truncated) };
}

export async function getRepoInfo(deps: RequestDeps = {}): Promise<RepoInfo> {
  return githubRequest<RepoInfo>(`/repos/${REPO_FULL_NAME}`, {}, deps);
}

export interface CommitListItem {
  sha: string;
  commit: { message: string; author: { name: string; date: string } };
  html_url: string;
}

export async function listCommits(perPage = 5, deps: RequestDeps = {}): Promise<CommitListItem[]> {
  return githubRequest<CommitListItem[]>(
    `/repos/${REPO_FULL_NAME}/commits?sha=${encodeURIComponent(BRANCH)}&per_page=${perPage}`,
    {},
    deps,
  );
}
