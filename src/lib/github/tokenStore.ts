/**
 * Fine-grained PAT 只保存在运行时内存（模块级变量）中。
 * 明确禁止：写入任何浏览器持久化存储（本地存储、会话存储、Cookie）、URL、控制台日志，
 * 也不得写入 IndexedDB、缓存、构建产物或发送到 GitHub 以外的任何第三方。
 * 页面刷新、关闭、8 小时会话到期或退出登录后令牌即被清除，需要重新输入。
 */
let token: string | null = null;
let expiresAt = 0;

export const tokenStore = {
  set(nextToken: string, ttlMs: number): void {
    token = nextToken;
    expiresAt = Date.now() + Math.max(0, ttlMs);
  },
  /** 取出仍有效的令牌；过期则立即清理并返回 null。 */
  get(): string | null {
    if (!token) return null;
    if (Date.now() >= expiresAt) {
      token = null;
      expiresAt = 0;
      return null;
    }
    return token;
  },
  clear(): void {
    token = null;
    expiresAt = 0;
  },
  expiresAt(): number {
    return expiresAt;
  },
  /** 仅供界面展示剩余有效期，不暴露令牌本身。 */
  remainingMs(): number {
    if (!token) return 0;
    return Math.max(0, expiresAt - Date.now());
  },
};
