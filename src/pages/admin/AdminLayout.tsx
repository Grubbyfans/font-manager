import { NavLink, Navigate, Outlet, useLocation } from 'react-router-dom';
import { useAuth } from '../../context/AuthContext';
import { ADMIN_LOGIN, APP_REPO_URL, REPO_FULL_NAME, REPO_URL } from '../../config';

const NAV_ITEMS = [
  { to: '/admin', end: true, label: '总览', icon: '◈' },
  { to: '/admin/fonts', end: false, label: '字体管理', icon: '字' },
  { to: '/admin/preview', end: false, label: '在线预览', icon: '◉' },
  { to: '/admin/upload', end: false, label: '上传字体', icon: '＋' },
  { to: '/admin/validate', end: false, label: '资源校验', icon: '✓' },
  { to: '/admin/repo', end: false, label: '仓库设置', icon: '⚙' },
];

function pageTitle(pathname: string): string {
  if (pathname === '/admin') return '总览';
  if (pathname.startsWith('/admin/preview')) return '在线预览';
  if (pathname === '/admin/upload') return '上传字体';
  if (pathname === '/admin/validate') return '资源校验';
  if (pathname === '/admin/repo') return '仓库设置';
  if (pathname.startsWith('/admin/fonts/')) return '编辑字体';
  if (pathname.startsWith('/admin/fonts')) return '字体管理';
  return '管理后台';
}

export function AdminLayout() {
  const auth = useAuth();
  const location = useLocation();

  if (auth.status === 'verifying') {
    return (
      <div className="loading-block">
        <span className="spinner" />正在恢复登录会话并校验授权…
      </div>
    );
  }

  // 仅用于界面路由控制；真正的写权限由 GitHub 服务端校验令牌决定。
  if (auth.status !== 'authenticated' || !auth.identity || auth.identity.login !== ADMIN_LOGIN) {
    return <Navigate to="/admin/login" replace />;
  }

  const identity = auth.identity;

  return (
    <div className="admin-shell">
      <aside className="admin-sidebar">
        <div className="admin-brand">
          <span className="brand-mark" aria-hidden="true">静</span>
          <span className="brand-text">
            <strong style={{ fontFamily: 'var(--serif)', fontSize: 16 }}>静读字体中心</strong>
            <span style={{ display: 'block', fontSize: 11, letterSpacing: '0.08em' }}>ADMIN CONSOLE</span>
          </span>
        </div>
        <nav aria-label="管理后台导航">
          {NAV_ITEMS.map((item) => (
            <NavLink
              key={item.to}
              to={item.to}
              end={item.end}
              className={({ isActive }) => `admin-nav-link${isActive ? ' active' : ''}`}
            >
              <span aria-hidden="true" style={{ width: 18, textAlign: 'center' }}>{item.icon}</span>
              {item.label}
            </NavLink>
          ))}
        </nav>
        <div className="admin-sidebar-footer">
          <div>所有修改通过 GitHub API 以单个 Commit 提交到 <code>{REPO_FULL_NAME}@main</code>。</div>
          <div style={{ marginTop: 8 }}>
            <a href={REPO_URL} target="_blank" rel="noreferrer noopener">字体资源仓库 ↗</a>
          </div>
          <div style={{ marginTop: 4 }}>
            <a href={APP_REPO_URL} target="_blank" rel="noreferrer noopener">网站代码仓库 ↗</a>
          </div>
        </div>
      </aside>

      <div className="admin-main">
        <div className="admin-topbar">
          <h1>{pageTitle(location.pathname)}</h1>
          <div className="admin-identity" title="当前登录账号">
            {identity.avatarUrl ? (
              <img src={identity.avatarUrl} alt={`${identity.login} 的头像`} referrerPolicy="no-referrer" />
            ) : (
              <span className="avatar-fallback">{identity.login.slice(0, 1).toUpperCase()}</span>
            )}
            <span>当前登录：<b>{identity.login}</b></span>
            <span style={{ color: 'var(--ink-3)' }}>· 会话持续有效（退出或令牌失效后需重新登录）</span>
            <button type="button" className="btn btn-sm btn-ghost" onClick={auth.logout}>退出</button>
          </div>
        </div>
        {auth.isPublicRepo && (
          <div className="error-banner" style={{ margin: '16px 24px 0' }} role="alert">
            <strong>⚠ 安全警告：{REPO_FULL_NAME} 当前为 Public，尚未私有化</strong>
            <div style={{ marginTop: 6 }}>
              字体文件可能被任何人通过公开地址访问。已禁止上传字体和一切写入操作，且不会将当前状态视为已完成私有化。
              请先在 GitHub 仓库设置中将该仓库改为 Private，然后
              <button type="button" className="btn btn-sm" style={{ marginLeft: 8 }} onClick={() => void auth.refreshRepoVisibility()}>
                重新检查可见性
              </button>
            </div>
          </div>
        )}
        <Outlet />
      </div>
    </div>
  );
}
