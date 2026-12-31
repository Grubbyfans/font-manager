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
import { AuthVerificationError, verifyAdminAccess, type AdminIdentity } from '../lib/github/auth';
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
  /** 使用管理员在页面运行时输入的 Fine-grained PAT 登录；会话保存在 localStorage，刷新或重启浏览器后自动恢复并重新校验。 */
  loginWithPat: (token: string) => Promise<boolean>;
  logout: () => void;
  handleAuthExpired: (message?: string) => void;
}

const AuthContext = createContext<AuthContextValue | null>(null);

export function AuthProvider({ children }: { children: ReactNode }) {
  const [status, setStatus] = useState<AuthStatus>(() => (tokenStore.restore() ? 'verifying' : 'anonymous'));
  const [identity, setIdentity] = useState<AdminIdentity | null>(() => tokenStore.restore()?.identity ?? null);
  const [error, setError] = useState<string | null>(null);
  const [repoInfo, setRepoInfo] = useState<RepoInfo | null>(null);
  const runIdRef = useRef(0);

  // 页面刷新或重新打开浏览器后：从 localStorage 恢复会话，并重新向 GitHub 校验身份与写入权限。
  useEffect(() => {
    const saved = tokenStore.restore();
    if (!saved) {
      setIdentity(null);
      setStatus('anonymous');
      return;
    }
    const runId = runIdRef.current + 1;
    runIdRef.current = runId;
    setIdentity(saved.identity);
    setStatus('verifying');

    void (async () => {
      try {
        const verified = await verifyAdminAccess(saved.token);
        if (runIdRef.current !== runId) return;
        const nextIdentity: AdminIdentity = {
          ...verified,
          verifiedAt: saved.identity.verifiedAt,
        };
        tokenStore.updateIdentity(nextIdentity);
        setIdentity(nextIdentity);
        setStatus('authenticated');
        try {
          setRepoInfo(await getRepoInfo());
        } catch {
          setRepoInfo(null);
        }
      } catch (e) {
        if (runIdRef.current !== runId) return;
        if (e instanceof AuthVerificationError && e.code === 'NETWORK') {
          // 网络暂时不可用，无法证明令牌已失效：保留本地会话，恢复网络后操作会再次校验
          setIdentity(saved.identity);
          setStatus('authenticated');
          return;
        }
        tokenStore.clear();
        setIdentity(null);
        setError((e as Error).message);
        setStatus('error');
      }
    })();

    return () => {
      runIdRef.current += 1;
    };
    // 仅在首次挂载时恢复会话
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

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
      const nextIdentity: AdminIdentity = { ...verified };
      tokenStore.set(token, nextIdentity);
      setIdentity(nextIdentity);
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
    }),
    [status, identity, error, repoInfo, isPublicRepo, refreshRepoVisibility, loginWithPat, logout, handleAuthExpired],
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth(): AuthContextValue {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error('useAuth 必须在 AuthProvider 内使用');
  return ctx;
}
