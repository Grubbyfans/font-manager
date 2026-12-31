import { useCallback, useEffect, useState } from 'react';
import { useAuth } from '../../context/AuthContext';
import { errorMessage } from '../../lib/adminState';
import {
  AuthExpiredError,
  getHeadSha,
  getRepoInfo,
  listCommits,
  type CommitListItem,
  type RepoInfo,
} from '../../lib/github/api';
import {
  ADMIN_LOGIN,
  APP_REPO_FULL_NAME,
  APP_REPO_URL,
  BRANCH,
  MAX_UPLOAD_MB,
  REPO_FULL_NAME,
  REPO_URL,
  SESSION_TTL_MS,
} from '../../config';
import { formatDate } from '../../lib/format';
import { getOpLog } from '../../lib/opLog';
import { tokenStore } from '../../lib/github/tokenStore';

export function RepoPage() {
  const auth = useAuth();
  const [info, setInfo] = useState<RepoInfo | null>(null);
  const [head, setHead] = useState<string>('');
  const [commits, setCommits] = useState<CommitListItem[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [logTick, setLogTick] = useState(0);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [repo, headSha, list] = await Promise.all([getRepoInfo(), getHeadSha(BRANCH), listCommits(8)]);
      setInfo(repo);
      setHead(headSha);
      setCommits(list);
    } catch (e) {
      if (e instanceof AuthExpiredError) {
        auth.handleAuthExpired();
      } else {
        setError(errorMessage(e));
      }
    } finally {
      setLoading(false);
    }
  }, [auth]);

  useEffect(() => {
    void load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const logs = getOpLog();
  const remainingMin = Math.max(0, Math.floor(tokenStore.remainingMs() / 60000));

  return (
    <>
      {error && <div className="error-banner" style={{ marginBottom: 14 }}>{error}</div>}
      {auth.isPublicRepo && (
        <div className="error-banner" style={{ marginBottom: 14 }} role="alert">
          <strong>⚠ 安全提示：{REPO_FULL_NAME} 仍为 Public</strong>
          <div style={{ marginTop: 4 }}>请先在 GitHub 将该仓库设为 Private。未私有化前禁止上传字体与写入数据。</div>
        </div>
      )}
      {loading && <div className="info-banner" style={{ marginBottom: 14 }}><span className="spinner" />正在读取仓库状态…</div>}

      <div className="admin-grid-2" style={{ marginTop: 0 }}>
        <section className="panel">
          <div className="panel-title">
            <span>仓库状态</span>
            <button type="button" className="btn btn-sm" onClick={() => { void load(); setLogTick((n) => n + 1); }}>刷新</button>
          </div>
          <div className="kv-list">
            <div className="row"><span className="k">仓库</span><span className="v"><a href={REPO_URL} target="_blank" rel="noreferrer noopener">{REPO_FULL_NAME}</a></span></div>
            <div className="row"><span className="k">默认分支</span><span className="v">{info?.default_branch ?? BRANCH}（提交目标固定为 {BRANCH}）</span></div>
            <div className="row"><span className="k">可见性</span><span className="v">{info ? (info.private ? '私有（符合预期）' : '⚠ 公开（不符合预期，写入已禁用）') : '—'}</span></div>
            <div className="row"><span className="k">当前 HEAD</span><span className="v"><code>{head ? head.slice(0, 12) : '—'}</code></span></div>
            <div className="row"><span className="k">数据读取方式</span><span className="v">带 Fine-grained PAT 授权的 GitHub Git Blobs API（不使用匿名 Raw URL）</span></div>
            <div className="row"><span className="k">网站代码仓库</span><span className="v"><a href={APP_REPO_URL} target="_blank" rel="noreferrer noopener">{APP_REPO_FULL_NAME}</a></span></div>
            <div className="row"><span className="k">Manifest / Schema</span><span className="v"><a href={`${REPO_URL}/blob/${BRANCH}/manifest.json`} target="_blank" rel="noreferrer noopener">manifest.json</a> · <a href={`${REPO_URL}/blob/${BRANCH}/manifest.schema.json`} target="_blank" rel="noreferrer noopener">manifest.schema.json</a></span></div>
          </div>
          <div className="warn-banner" style={{ marginTop: 12 }}>
            当前 Fine-grained PAT 只应授予 Contents（读写）与必要的 Metadata（只读）权限，未授予 Actions 读取权限，
            因此后台无法读取 Actions 运行状态，也不会把尚未完成的校验显示为已通过；请在 GitHub Actions 页面查看真实结果。
          </div>
        </section>

        <section className="panel">
          <div className="panel-title">权限范围与登录状态</div>
          <div className="kv-list">
            <div className="row"><span className="k">允许的管理员</span><span className="v"><code>{ADMIN_LOGIN}</code>（严格相等）</span></div>
            <div className="row"><span className="k">当前登录</span><span className="v"><code>{auth.identity?.login}</code></span></div>
            <div className="row"><span className="k">授权方式</span><span className="v">Fine-grained PAT（保存在 localStorage，刷新或重启浏览器后自动恢复并重新校验）</span></div>
            <div className="row"><span className="k">仓库权限</span><span className="v">Contents: Read and write · Metadata: Read-only · 其他权限不授予</span></div>
            <div className="row"><span className="k">仓库范围</span><span className="v">Only select repositories → {REPO_FULL_NAME}</span></div>
            <div className="row">
              <span className="k">本地会话</span>
              <span className="v">
                上限 {SESSION_TTL_MS / 3600000} 小时，约剩 {remainingMin} 分钟；到期只清除本地会话令牌并要求重新输入，不代表 GitHub 上的 PAT 已失效
              </span>
            </div>
            <div className="row"><span className="k">单文件上传阈值</span><span className="v">{MAX_UPLOAD_MB} MB（应用级安全阈值）</span></div>
          </div>
        </section>
      </div>

      <div className="admin-grid-2">
        <section className="panel">
          <div className="panel-title">最近提交</div>
          {commits.length === 0 && <div className="empty-state">暂无提交记录</div>}
          <ul className="commit-list">
            {commits.map((c) => (
              <li key={c.sha}>
                <div className="msg">{c.commit.message.split('\n')[0]}</div>
                <div className="meta">
                  <a href={c.html_url} target="_blank" rel="noreferrer noopener"><code>{c.sha.slice(0, 7)}</code></a>
                  <span>{c.commit.author.name}</span>
                  <span>{formatDate(c.commit.author.date)}</span>
                </div>
              </li>
            ))}
          </ul>
        </section>

        <section className="panel">
          <div className="panel-title">
            <span>操作日志（当前页面会话）</span>
            <span style={{ fontSize: 12.5, fontWeight: 400, color: 'var(--ink-3)' }} data-tick={logTick}>{logs.length} 条</span>
          </div>
          <p className="field-hint" style={{ marginTop: 0, marginBottom: 10 }}>
            没有独立数据库，操作日志仅保存在当前页面内存中，刷新后清空；永久记录以 GitHub 提交历史为准。
          </p>
          {logs.length === 0 ? (
            <div className="empty-state" style={{ padding: '26px 16px' }}>本次会话还没有执行过写操作</div>
          ) : (
            <ul className="commit-list">
              {logs.map((entry, idx) => (
                <li key={`${entry.time}-${idx}`}>
                  <div className="msg">{entry.action} · {entry.detail}</div>
                  <div className="meta">
                    <span>{entry.time}</span>
                    {entry.commitSha && (
                      <a href={`${REPO_URL}/commit/${entry.commitSha}`} target="_blank" rel="noreferrer noopener"><code>{entry.commitSha.slice(0, 7)}</code></a>
                    )}
                  </div>
                </li>
              ))}
            </ul>
          )}
        </section>
      </div>
    </>
  );
}
