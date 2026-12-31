import { useCallback, useState } from 'react';
import { useCatalog } from '../context/CatalogContext';
import { useAuth } from '../context/AuthContext';
import { AuthExpiredError, ConflictError } from './github/api';
import { PublicRepoError } from './github/content';
import { executePlan, ValidationFailedError, type ExecuteResult } from './pipeline';
import type { OperationPlan } from './ops';
import { addOpLog } from './opLog';
import { errorMessage } from './adminState';

/** 管理后台统一的「校验 + 原子提交 + 刷新目录」执行器。 */
export function useCommitRunner() {
  const auth = useAuth();
  const { refresh } = useCatalog();
  const [busy, setBusy] = useState(false);
  const [progress, setProgress] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<ExecuteResult | null>(null);

  const run = useCallback(
    async (plan: OperationPlan, actionLabel: string): Promise<ExecuteResult | null> => {
      setBusy(true);
      setError(null);
      setResult(null);
      setProgress('正在执行提交前校验…');
      try {
        const res = await executePlan(plan, {
          onProgress: (p) => setProgress(p.message),
        });
        setResult(res);
        addOpLog(actionLabel, plan.summary, res.commit.commitSha);
        await refresh();
        return res;
      } catch (e) {
        if (e instanceof AuthExpiredError) {
          auth.handleAuthExpired();
          setError('GitHub 授权已失效，已停止所有写操作，请重新登录');
          return null;
        }
        if (e instanceof ValidationFailedError) {
          setError(
            `${e.message}：${e.errors
              .slice(0, 6)
              .map((item) => item.message)
              .join('；')}`,
          );
          return null;
        }
        if (e instanceof ConflictError) {
          setError(e.message);
          return null;
        }
        if (e instanceof PublicRepoError) {
          await auth.refreshRepoVisibility();
          setError(e.message);
          return null;
        }
        setError(errorMessage(e));
        return null;
      } finally {
        setBusy(false);
        setProgress('');
      }
    },
    [auth, refresh],
  );

  const reset = useCallback(() => {
    setError(null);
    setResult(null);
  }, []);

  return { busy, progress, error, result, run, reset, setError };
}
