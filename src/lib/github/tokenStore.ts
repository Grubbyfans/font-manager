import type { AdminIdentity } from './auth';

/**
 * Fine-grained PAT 会话存储。
 *
 * 令牌保存在内存中，同时持久化到 localStorage：
 * - 刷新页面或关闭浏览器后重新打开，可从 localStorage 恢复会话，并重新调用 GitHub API 校验身份与写入权限；
 * - 会话不设本地自动过期：仅在主动退出登录或 GitHub 返回 401（令牌过期/被撤销）时清除；
 * - 明确禁止写入 Cookie、IndexedDB、URL、控制台日志、构建产物，
 *   也不得发送到 GitHub 以外的任何第三方。
 */
const STORAGE_KEY = 'font-manager.admin-session';

interface PersistedSession {
  token: string;
  identity: AdminIdentity;
}

let token: string | null = null;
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
      !parsed.identity ||
      typeof parsed.identity.login !== 'string'
    ) {
      storage.removeItem(STORAGE_KEY);
      return null;
    }
    // 兼容旧版本持久化的 expiresAt 字段：直接忽略，会话不再本地自动过期。
    return { token: parsed.token, identity: parsed.identity };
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
  identity = saved.identity;
}

function persist(): void {
  const storage = getStorage();
  if (!storage) return;
  try {
    if (token && identity) {
      const session: PersistedSession = { token, identity };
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
  identity = null;
  hydrated = true;
  removePersisted();
}

export const tokenStore = {
  set(nextToken: string, nextIdentity?: AdminIdentity): void {
    hydrate();
    token = nextToken;
    identity = nextIdentity ?? null;
    persist();
  },
  /** 取出令牌；仅在主动退出或 GitHub 返回 401 后才会为 null。 */
  get(): string | null {
    hydrate();
    return token;
  },
  clear(): void {
    reset();
  },
  /** 读取已校验的管理员身份。 */
  getIdentity(): AdminIdentity | null {
    hydrate();
    if (!token) return null;
    return identity;
  },
  /** 重新校验通过后仅更新身份信息。 */
  updateIdentity(nextIdentity: AdminIdentity): void {
    hydrate();
    if (!token) return;
    identity = nextIdentity;
    persist();
  },
  /** 读取本地会话；损坏或不存在时自动清除。 */
  restore(): { token: string; identity: AdminIdentity } | null {
    hydrate();
    if (!token || !identity) return null;
    return { token, identity };
  },
};
