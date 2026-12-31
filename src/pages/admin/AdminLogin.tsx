import { useState, type FormEvent } from 'react';
import { Link, Navigate } from 'react-router-dom';
import { useAuth } from '../../context/AuthContext';
import { ADMIN_LOGIN, PAT_CREATE_URL, PAT_PREFIX, REPO_FULL_NAME, REPO_URL, SESSION_TTL_MS } from '../../config';

export function AdminLoginPage() {
  const auth = useAuth();
  const [token, setToken] = useState('');
  const [showToken, setShowToken] = useState(false);

  if (auth.status === 'authenticated') return <Navigate to="/admin" replace />;

  const busy = auth.status === 'verifying';

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (busy || !token.trim()) return;
    const raw = token;
    // 立即清空输入框状态；令牌只在 loginWithPat 内短暂停留并写入内存 tokenStore
    setToken('');
    setShowToken(false);
    await auth.loginWithPat(raw);
  };

  return (
    <div className="container">
      <div className="login-wrap">
        <div className="login-card">
          <span className="hero-kicker">管理员入口</span>
          <h1>登录管理后台</h1>
          <p style={{ color: 'var(--ink-2)', marginTop: 8, fontSize: 14 }}>
            管理后台仅对 GitHub 用户 <b>{ADMIN_LOGIN}</b> 开放，唯一授权方式为
            <b> Fine-grained PAT</b>。令牌仅授权 <code>{REPO_FULL_NAME}</code> 资源仓库；
            该仓库私有化后，字体目录浏览、预览与下载也需要此授权。令牌保存在当前浏览器的
            localStorage 中（不写入 Cookie、日志、URL 或构建产物），刷新页面或重启浏览器会自动恢复会话并重新校验；
            仅在主动退出登录、授权失效或 8 小时会话到期后清除。
          </p>

          {auth.status === 'error' && auth.error && (
            <div className="error-banner" style={{ marginTop: 18 }} role="alert">
              {auth.error}
            </div>
          )}

          <form onSubmit={(e) => void submit(e)} style={{ marginTop: 18 }}>
            <div className="field" style={{ marginBottom: 12 }}>
              <label className="field-label" htmlFor="admin-pat">Fine-grained PAT</label>
              <div style={{ display: 'flex', gap: 8 }}>
                <input
                  id="admin-pat"
                  className="field-input"
                  type={showToken ? 'text' : 'password'}
                  value={token}
                  onChange={(e) => setToken(e.target.value)}
                  placeholder={`${PAT_PREFIX}…`}
                  autoComplete="off"
                  autoCapitalize="off"
                  autoCorrect="off"
                  spellCheck={false}
                  disabled={busy}
                  aria-describedby="admin-pat-hint"
                />
                <button
                  type="button"
                  className="btn"
                  onClick={() => setShowToken((v) => !v)}
                  disabled={busy || !token}
                  aria-label={showToken ? '隐藏令牌' : '显示令牌'}
                >
                  {showToken ? '隐藏' : '显示'}
                </button>
              </div>
              <div className="field-hint" id="admin-pat-hint">
                仅接受以 <code>{PAT_PREFIX}</code> 开头的 Fine-grained PAT；前缀只做格式检查，
                实际身份与写入权限由 GitHub API 实时校验。
              </div>
            </div>

            <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap' }}>
              <button type="submit" className="btn btn-primary btn-lg" disabled={busy || !token.trim()}>
                {busy ? '正在校验身份与仓库写入权限…' : '使用 Fine-grained PAT 登录'}
              </button>
              <Link to="/" className="btn btn-lg btn-ghost">返回字体中心</Link>
            </div>
          </form>

          {busy && (
            <div className="loading-block" style={{ padding: '18px 0' }}>
              <span className="spinner" />正在调用 GitHub API 校验登录名与 {REPO_FULL_NAME} 写入权限…
            </div>
          )}

          <div className="info-banner" style={{ marginTop: 18 }}>
            <b>如何创建 PAT：</b>打开{' '}
            <a href={PAT_CREATE_URL} target="_blank" rel="noreferrer noopener">
              GitHub Fine-grained PAT 创建页 ↗
            </a>
            ，确认：
            <ol className="login-steps" style={{ marginTop: 8 }}>
              <li>Token name 可保持预填的 <code>fronts-admin</code>，Expiration 建议 30 天；</li>
              <li>Repository access 选择 <b>Only select repositories → {REPO_FULL_NAME}</b>；</li>
              <li>Repository permissions 仅需 <b>Contents: Read and write</b> 与必要的 <b>Metadata: Read-only</b>；</li>
              <li>生成后复制令牌，回到本页粘贴并登录。不要把令牌写入任何文件或仓库。</li>
            </ol>
          </div>

          <ol className="login-steps">
            <li>页面校验令牌格式（<code>{PAT_PREFIX}</code> 前缀）；</li>
            <li>调用 GitHub API <code>GET /user</code>，真实登录名必须严格等于 <code>{ADMIN_LOGIN}</code>；</li>
            <li>调用 GitHub API <code>GET /repos/{REPO_FULL_NAME}</code>，必须存在且 <code>permissions.push === true</code>；</li>
            <li>两项都通过后才进入管理后台；令牌保存在 localStorage，刷新或重启浏览器自动恢复并重新校验。</li>
            <li>
              本地会话上限 {SESSION_TTL_MS / 3600000} 小时，到期只清除本地会话令牌并要求重新输入，
              <b>不代表 GitHub 上的 PAT 已失效</b>。
            </li>
          </ol>

          <p className="field-hint" style={{ marginTop: 14 }}>
            其他 GitHub 账号即使持有 PAT 也会在登录名校验时被拒绝；没有 <code>{REPO_FULL_NAME}</code>{' '}
            Contents 写权限的令牌会在仓库校验时被拒绝。前端的登录按钮与页面隐藏不是安全边界，
            真正的写入权限由 GitHub 服务端验证。遇到 401、403 或网络中断时页面会显示明确错误并停止写操作。
            {' '}
            <a href={`${REPO_URL}/blob/main/docs/architecture-report.md`} target="_blank" rel="noreferrer noopener">
              查看授权架构说明
            </a>
          </p>
        </div>
      </div>
    </div>
  );
}
