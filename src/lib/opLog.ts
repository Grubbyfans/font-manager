export interface OpLogEntry {
  time: string;
  action: string;
  detail: string;
  commitSha?: string;
}

const entries: OpLogEntry[] = [];

/** 管理后台操作日志：仅保存在当前页面内存中，刷新即清空，不上传、不持久化。 */
export function addOpLog(action: string, detail: string, commitSha?: string): void {
  entries.unshift({
    time: new Date().toLocaleString('zh-CN', { hour12: false }),
    action,
    detail,
    commitSha,
  });
  if (entries.length > 50) entries.length = 50;
}

export function getOpLog(): OpLogEntry[] {
  return [...entries];
}
