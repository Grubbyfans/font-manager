import { Link, NavLink, Outlet, useNavigate } from 'react-router-dom';
import { useState, type FormEvent } from 'react';
import { REPO_URL } from '../config';

export function SiteLayout() {
  const navigate = useNavigate();
  const [query, setQuery] = useState('');

  const submit = (e: FormEvent) => {
    e.preventDefault();
    const q = query.trim();
    navigate(q ? `/fonts?q=${encodeURIComponent(q)}` : '/fonts');
  };

  return (
    <>
      <header className="site-header">
        <div className="container site-header-inner">
          <Link to="/fonts" className="brand" aria-label="静读字体中心字体列表">
            <span className="brand-mark" aria-hidden="true">静</span>
            <span className="brand-name">
              <strong>静读字体中心</strong>
              <span>Jingdu Font Library</span>
            </span>
          </Link>

          <nav className="site-nav" aria-label="主导航">
            <NavLink to="/fonts" end>全部字体</NavLink>
            <NavLink to="/fonts?category=chinese">中文</NavLink>
            <NavLink to="/fonts?category=english">英文</NavLink>
            <NavLink to="/fonts?category=mono">等宽</NavLink>
            <NavLink to="/admin/preview">在线预览</NavLink>
          </nav>

          <form className="header-search" onSubmit={submit} role="search">
            <span aria-hidden="true">⌕</span>
            <input
              type="search"
              placeholder="搜索字体…"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              aria-label="搜索字体"
            />
          </form>

          <div className="header-actions">
            <Link to="/admin/login" className="btn btn-sm btn-ghost">管理入口</Link>
          </div>
        </div>
      </header>

      <main>
        <Outlet />
      </main>

      <footer className="site-footer">
        <div className="container footer-inner">
          <div>
            <div>静读字体中心 · 为静读阅读器提供开源字体浏览、真实预览与下载。</div>
            <div style={{ marginTop: 6 }}>
              字体版权与授权归各作者所有，本仓库仅收录允许再分发的开源字体并保留许可证原文。
            </div>
          </div>
          <div className="footer-links">
            <a href={REPO_URL} target="_blank" rel="noreferrer noopener">GitHub 仓库</a>
            <a href={`${REPO_URL}/blob/main/manifest.json`} target="_blank" rel="noreferrer noopener">manifest.json</a>
            <a href={`${REPO_URL}/blob/main/README.md`} target="_blank" rel="noreferrer noopener">仓库说明</a>
            <Link to="/admin/login">管理员登录</Link>
          </div>
        </div>
      </footer>
    </>
  );
}
