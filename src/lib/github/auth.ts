import { ADMIN_LOGIN, GITHUB_API, PAT_PREFIX, REPO_FULL_NAME } from '../../config';

/**
 * Fine-grained PAT 身份与写入权限校验。
 *
 * 前端显示 / 隐藏管理入口不构成安全边界。真正的边界是 GitHub 服务端：
 * 没有对 Grubbyfans/fronts 具备 Contents: Read and write 的令牌，任何写请求都会被 GitHub 拒绝。
 * 这里在进入管理后台前执行强制校验：
 *   1. 令牌格式必须为 Fine-grained PAT（github_pat_ 前缀，仅格式检查）；
 *   2. GET /user 返回的真实 login 必须严格等于 Grubbyfans；
 *   3. GET /repos/Grubbyfans/fronts 返回 full_name 匹配且 permissions.push === true。
 */

export type AuthFailureCode =
  | 'TOKEN_INVALID'
  | 'TOKEN_FORMAT'
  | 'WRONG_USER'
  | 'NO_REPO_ACCESS'
  | 'NO_WRITE'
  | 'FORBIDDEN'
  | 'NETWORK'
  | 'API_ERROR';

export class AuthVerificationError extends Error {
  readonly code: AuthFailureCode;
  readonly status: number;
  constructor(code: AuthFailureCode, message: string, status = 0) {
    super(message);
    this.name = 'AuthVerificationError';
    this.code = code;
    this.status = status;
  }
}

export interface AdminIdentity {
  login: string;
  avatarUrl: string;
  name: string | null;
  tokenKind: 'fine-grained-pat';
  /** fronts 仓库实际可见性；false 时前端显示安全警告并禁止写入 */
  repoPrivate: boolean;
  verifiedAt: number;
  sessionExpiresAt: number;
}

interface GitHubUser {
  login?: string;
  avatar_url?: string;
  name?: string | null;
}

interface RepoPermissions {
  full_name?: string;
  private?: boolean;
  permissions?: { push?: boolean; admin?: boolean; pull?: boolean };
}

async function apiGet<T>(
  path: string,
  token: string,
  fetchImpl: typeof fetch,
): Promise<{ status: number; data: T | null; errorMessage: string }> {
  let res: Response;
  try {
    res = await fetchImpl(`${GITHUB_API}${path}`, {
      headers: {
        Authorization: `Bearer ${token}`,
        Accept: 'application/vnd.github+json',
        'X-GitHub-Api-Version': '2022-11-28',
      },
    });
  } catch (err) {
    throw new AuthVerificationError(
      'NETWORK',
      `网络中断或无法连接 GitHub API，请检查网络后重试（${(err as Error).message}）`,
    );
  }
  let errorMessage = '';
  if (!res.ok) {
    try {
      const body = (await res.json()) as { message?: string };
      errorMessage = body.message ?? '';
    } catch {
      /* 忽略非 JSON 错误体 */
    }
  }
  if (res.status === 401) return { status: 401, data: null, errorMessage };
  if (!res.ok) return { status: res.status, data: null, errorMessage };
  return { status: res.status, data: (await res.json()) as T, errorMessage };
}

export async function verifyAdminAccess(
  token: string,
  opts: { fetchImpl?: typeof fetch; now?: () => number } = {},
): Promise<AdminIdentity> {
  const fetchImpl = opts.fetchImpl ?? fetch;
  const now = opts.now ?? Date.now;
  const trimmed = typeof token === 'string' ? token.trim() : '';
  if (!trimmed) throw new AuthVerificationError('TOKEN_INVALID', '请输入 Fine-grained PAT');
  if (!trimmed.startsWith(PAT_PREFIX)) {
    throw new AuthVerificationError(
      'TOKEN_FORMAT',
      '仅接受 Fine-grained PAT（令牌应以 github_pat_ 开头），请勿使用 Classic PAT 或其他凭据',
    );
  }

  // 1. 真实用户信息：实际身份只由 GitHub API 决定
  const userRes = await apiGet<GitHubUser>('/user', trimmed, fetchImpl);
  if (userRes.status === 401) {
    throw new AuthVerificationError(
      'TOKEN_INVALID',
      'GitHub 返回 401：令牌无效、已过期或已被撤销，请重新生成 Fine-grained PAT',
      401,
    );
  }
  if (userRes.status === 403) {
    throw new AuthVerificationError(
      'FORBIDDEN',
      `GitHub 返回 403：当前令牌无权读取用户信息，请确认令牌状态与权限${userRes.errorMessage ? `（${userRes.errorMessage}）` : ''}`,
      403,
    );
  }
  if (userRes.status !== 200 || !userRes.data?.login) {
    throw new AuthVerificationError(
      'API_ERROR',
      `校验用户身份失败（HTTP ${userRes.status}）${userRes.errorMessage ? `：${userRes.errorMessage}` : ''}`,
      userRes.status,
    );
  }
  const login = userRes.data.login;

  // 2. 严格比较登录名（大小写敏感、不做任何模糊匹配）
  if (login !== ADMIN_LOGIN) {
    throw new AuthVerificationError(
      'WRONG_USER',
      `当前 GitHub 账号为 ${login}，仅 ${ADMIN_LOGIN} 可以进入管理后台`,
      403,
    );
  }

  // 3. 令牌必须能访问 fronts 且具备真实写入权限
  const repoRes = await apiGet<RepoPermissions>(`/repos/${REPO_FULL_NAME}`, trimmed, fetchImpl);
  if (repoRes.status === 401) {
    throw new AuthVerificationError(
      'TOKEN_INVALID',
      'GitHub 返回 401：令牌无效、已过期或已被撤销，请重新生成 Fine-grained PAT',
      401,
    );
  }
  if (repoRes.status === 403 || repoRes.status === 404) {
    throw new AuthVerificationError(
      'NO_REPO_ACCESS',
      `该令牌无权访问 ${REPO_FULL_NAME}（HTTP ${repoRes.status}）。请在 Fine-grained PAT 的 Repository access 中选择 Only select repositories → ${REPO_FULL_NAME}`,
      repoRes.status,
    );
  }
  if (repoRes.status !== 200 || !repoRes.data) {
    throw new AuthVerificationError(
      'API_ERROR',
      `校验仓库权限失败（HTTP ${repoRes.status}）${repoRes.errorMessage ? `：${repoRes.errorMessage}` : ''}`,
      repoRes.status,
    );
  }
  if (repoRes.data.full_name !== REPO_FULL_NAME) {
    throw new AuthVerificationError('NO_REPO_ACCESS', `令牌返回的仓库为 ${repoRes.data.full_name ?? '未知'}，不是 ${REPO_FULL_NAME}`, 403);
  }
  if (repoRes.data.permissions?.push !== true) {
    throw new AuthVerificationError(
      'NO_WRITE',
      `该令牌对 ${REPO_FULL_NAME} 没有写入权限（permissions.push 不为 true）。请为 Fine-grained PAT 授予 Contents: Read and write`,
      403,
    );
  }

  return {
    login,
    avatarUrl: userRes.data.avatar_url ?? '',
    name: userRes.data.name ?? null,
    tokenKind: 'fine-grained-pat',
    repoPrivate: repoRes.data.private === true,
    verifiedAt: now(),
    sessionExpiresAt: 0,
  };
}
