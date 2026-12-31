import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';
import type { Manifest } from '../types';
import { computeStats, loadManifest, type CatalogStats } from '../lib/manifest';
import { AuthExpiredError } from '../lib/github/api';
import { useAuth } from './AuthContext';

interface CatalogContextValue {
  manifest: Manifest | null;
  stats: CatalogStats | null;
  loading: boolean;
  error: string | null;
  refresh: () => Promise<void>;
}

const CatalogContext = createContext<CatalogContextValue | null>(null);

export function CatalogProvider({ children }: { children: ReactNode }) {
  const auth = useAuth();
  const [manifest, setManifest] = useState<Manifest | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const status = auth.status;
  const handleAuthExpired = auth.handleAuthExpired;

  const refresh = useCallback(async () => {
    if (status === 'verifying') {
      setLoading(true);
      setError(null);
      return;
    }
    if (status !== 'authenticated') {
      setManifest(null);
      setLoading(false);
      setError('字体资源仓库为私有仓库，需要管理员登录（Fine-grained PAT）后才能读取字体目录与预览。');
      return;
    }
    setLoading(true);
    try {
      const next = await loadManifest();
      setManifest(next);
      setError(null);
    } catch (e) {
      if (e instanceof AuthExpiredError) {
        handleAuthExpired();
      }
      setManifest(null);
      setError((e as Error).message);
    } finally {
      setLoading(false);
    }
  }, [status, handleAuthExpired]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  const stats = useMemo(() => (manifest ? computeStats(manifest) : null), [manifest]);

  const value = useMemo(
    () => ({ manifest, stats, loading, error, refresh }),
    [manifest, stats, loading, error, refresh],
  );

  return <CatalogContext.Provider value={value}>{children}</CatalogContext.Provider>;
}

export function useCatalog(): CatalogContextValue {
  const ctx = useContext(CatalogContext);
  if (!ctx) throw new Error('useCatalog 必须在 CatalogProvider 内使用');
  return ctx;
}
