import type { AdminIdentity } from './auth';

/**
 * Fine-grained PAT 会话存储。
 *
 * 令牌保存在内存中，同时持久化到 localStorage：
 * - 刷新页面或关闭浏览器后重新打开，可从 localStorage 恢复会话，并重新调用 GitHub API 校验身份与写入权限；
 * - 仅在主动退出登录、GitHub 返回 401、8 小时会话到期时清除；
 * - 明确禁止写入 Cookie、IndexedDB、URL、控制台日志、构建产物，
 *   也不得发送到 GitHub 以外的任何第三方。
 */
const STORAGE_KEY = 'font-manager.admin-session';

interface PersistedSession {
  token: string;
  expiresAt: number;
  identity: AdminIdentity;
}

let token: string | null = null;
let expiresAt = 0;
let identity: AdminIdentity | null = null;
let hydrated = false;

function getStorage(): Storage | null {
  try {
    if (typeof localStorage === 'undefined') return null;
    return localStorage;
  } catch {
    return null;
  }
}

function removePersisted(): void {
  try {
    getStorage()?.removeItem(STORAGE_KEY);
  } catch {
    /* 存储不可用时退化为仅内存会话 */
  }
}

function readPersisted(): PersistedSession | null {
  const storage = getStorage();
  if (!storage) return null;
  try {
    const raw = storage.getItem(STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<PersistedSession>;
    if (
      typeof parsed.token !== 'string' ||
      !parsed.token ||
      typeof parsed.expiresAt !== 'number' ||
      !Number.isFinite(parsed.expiresAt) ||
      !parsed.identity ||
      typeof parsed.identity.login !== 'string'
    ) {
      storage.removeItem(STORAGE_KEY);
      return null;
    }
    if (Date.now() >= parsed.expiresAt) {
      storage.removeItem(STORAGE_KEY);
      return null;
    }
    return parsed as PersistedSession;
  } catch {
    removePersisted();
    return null;
  }
}

function hydrate(): void {
  if (hydrated) return;
  hydrated = true;
  const saved = readPersisted();
  if (!saved) return;
  token = saved.token;
  expiresAt = saved.expiresAt;
  identity = saved.identity;
}

function persist(): void {
  const storage = getStorage();
  if (!storage) return;
  try {
    if (token && identity) {
      const session: PersistedSession = { token, expiresAt, identity };
      storage.setItem(STORAGE_KEY, JSON.stringify(session));
    } else {
      storage.removeItem(STORAGE_KEY);
    }
  } catch {
    /* 存储不可用或配额不足时退化为仅内存会话 */
  }
}

function reset(): void {
  token = null;
  expiresAt = 0;
  identity = null;
  hydrated = true;
  removePersisted();
}

export const tokenStore = {
  set(nextToken: string, ttlMs: number, nextIdentity?: AdminIdentity): void {
    hydrate();
    token = nextToken;
    expiresAt = Date.now() + Math.max(0, ttlMs);
    identity = nextIdentity ?? null;
    persist();
  },
  /** 取出仍有效的令牌；过期则立即清理并返回 null。 */
  get(): string | null {
    hydrate();
    if (!token) return null;
    if (Date.now() >= expiresAt) {
      reset();
      return null;
    }
    return token;
  },
  clear(): void {
    reset();
  },
  expiresAt(): number {
    hydrate();
    return expiresAt;
  },
  /** 仅供界面展示剩余有效期，不暴露令牌本身。 */
  remainingMs(): number {
    hydrate();
    if (!token) return 0;
    return Math.max(0, expiresAt - Date.now());
  },
  /** 读取已校验的管理员身份；过期或不存在时返回 null。 */
  getIdentity(): AdminIdentity | null {
    hydrate();
    if (!token || !identity || Date.now() >= expiresAt) return null;
    return identity;
  },
  /** 重新校验通过后仅更新身份信息，不延长原会话到期时间。 */
  updateIdentity(nextIdentity: AdminIdentity): void {
    hydrate();
    if (!token || Date.now() >= expiresAt) return;
    identity = nextIdentity;
    persist();
  },
  /** 读取仍有效的本地会话；过期或损坏时自动清除。 */
  restore(): { token: string; identity: AdminIdentity; expiresAt: number } | null {
    hydrate();
    if (!token || !identity) return null;
    if (Date.now() >= expiresAt) {
      reset();
      return null;
    }
    return { token, identity, expiresAt };
  },
};
