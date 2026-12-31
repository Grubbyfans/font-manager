import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import { SESSION_TTL_MS } from '../config';
import { verifyAdminAccess, type AdminIdentity } from '../lib/github/auth';
import { getRepoInfo, type RepoInfo } from '../lib/github/api';
import { tokenStore } from '../lib/github/tokenStore';

export type AuthStatus = 'anonymous' | 'verifying' | 'authenticated' | 'error';

interface AuthContextValue {
  status: AuthStatus;
  identity: AdminIdentity | null;
  error: string | null;
  /** 字体资源仓库最新可见性信息；private !== true 时禁止写入。 */
  repoInfo: RepoInfo | null;
  /** 检测到字体资源仓库为 Public 时显示安全警告并阻止写入。 */
  isPublicRepo: boolean;
  refreshRepoVisibility: () => Promise<void>;
  /** 使用管理员在页面运行时输入的 Fine-grained PAT 登录；令牌仅保存于内存。 */
  loginWithPat: (token: string) => Promise<boolean>;
  logout: () => void;
  handleAuthExpired: (message?: string) => void;
  tokenRemainingMs: number;
}

const AuthContext = createContext<AuthContextValue | null>(null);

const LOCAL_SESSION_EXPIRED_MESSAGE =
  '本地 8 小时管理会话已到期，已清除内存中的令牌并要求重新输入。GitHub 上的 Fine-grained PAT 并未因此失效，如仍需管理请重新输入同一 PAT。';

export function AuthProvider({ children }: { children: ReactNode }) {
  const [status, setStatus] = useState<AuthStatus>('anonymous');
  const [identity, setIdentity] = useState<AdminIdentity | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [repoInfo, setRepoInfo] = useState<RepoInfo | null>(null);
  const [tokenRemainingMs, setTokenRemainingMs] = useState(0);
  const runIdRef = useRef(0);

  // 只更新界面上的剩余时间，不暴露令牌本身
  useEffect(() => {
    if (status !== 'authenticated') {
      setTokenRemainingMs(0);
      return;
    }
    const tick = () => {
      const remaining = tokenStore.remainingMs();
      setTokenRemainingMs(remaining);
      if (remaining <= 0) {
        tokenStore.clear();
        setIdentity(null);
        setStatus('error');
        setError(LOCAL_SESSION_EXPIRED_MESSAGE);
      }
    };
    tick();
    const timer = window.setInterval(tick, 30_000);
    return () => window.clearInterval(timer);
  }, [status]);

  const loginWithPat = useCallback(async (rawToken: string): Promise<boolean> => {
    const runId = runIdRef.current + 1;
    runIdRef.current = runId;
    const token = rawToken.trim();

    tokenStore.clear();
    setIdentity(null);
    setError(null);
    setStatus('verifying');

    try {
      const verified = await verifyAdminAccess(token);
      if (runIdRef.current !== runId) return false;
      const sessionExpiresAt = Date.now() + SESSION_TTL_MS;
      tokenStore.set(token, SESSION_TTL_MS);
      setIdentity({ ...verified, sessionExpiresAt });
      setTokenRemainingMs(SESSION_TTL_MS);
      setStatus('authenticated');
      try {
        setRepoInfo(await getRepoInfo());
      } catch {
        setRepoInfo(null);
      }
      return true;
    } catch (e) {
      if (runIdRef.current !== runId) return false;
      tokenStore.clear();
      setIdentity(null);
      setError((e as Error).message);
      setStatus('error');
      return false;
    }
  }, []);

  const logout = useCallback(() => {
    runIdRef.current += 1;
    tokenStore.clear();
    setIdentity(null);
    setRepoInfo(null);
    setError(null);
    setStatus('anonymous');
  }, []);

  const refreshRepoVisibility = useCallback(async () => {
    if (!tokenStore.get()) return;
    try {
      setRepoInfo(await getRepoInfo());
    } catch {
      /* 网络异常时保留上一次可见性状态，写入路径仍会再次强制校验 */
    }
  }, []);

  const handleAuthExpired = useCallback((message?: string) => {
    tokenStore.clear();
    setIdentity(null);
    setRepoInfo(null);
    setError(
      message ??
        'GitHub 返回 401：令牌无效、已过期或已被撤销，已清除本地令牌并停止写操作，请重新输入 Fine-grained PAT',
    );
    setStatus('error');
  }, []);

  const isPublicRepo = repoInfo ? repoInfo.private !== true : identity?.repoPrivate === false;

  const value = useMemo<AuthContextValue>(
    () => ({
      status,
      identity,
      error,
      repoInfo,
      isPublicRepo,
      refreshRepoVisibility,
      loginWithPat,
      logout,
      handleAuthExpired,
      tokenRemainingMs,
    }),
    [status, identity, error, repoInfo, isPublicRepo, refreshRepoVisibility, loginWithPat, logout, handleAuthExpired, tokenRemainingMs],
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth(): AuthContextValue {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error('useAuth 必须在 AuthProvider 内使用');
  return ctx;
}
