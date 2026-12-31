import { useState, type FormEvent } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { useCatalog } from '../context/CatalogContext';
import { FontCard } from '../components/FontCard';
import { REPO_URL } from '../config';
import {
  CATEGORY_DESCRIPTIONS,
  CATEGORY_LABELS,
  CATEGORIES,
} from '../types';
import { featuredFonts, recentFonts } from '../lib/manifest';
import { formatBytes, formatDate } from '../lib/format';

const CATEGORY_GLYPHS: Record<string, string> = {
  chinese: '永',
  english: 'Aa',
  mono: '01',
};

export function HomePage() {
  const { manifest, stats, loading, error, refresh } = useCatalog();
  const navigate = useNavigate();
  const [query, setQuery] = useState('');

  const submit = (e: FormEvent) => {
    e.preventDefault();
    const q = query.trim();
    navigate(q ? `/fonts?q=${encodeURIComponent(q)}` : '/fonts');
  };

  return (
    <div className="container">
      <section className="hero">
        <span className="hero-kicker">静读 · 开源字体资源</span>
        <h1>静读字体中心</h1>
        <p className="hero-sub">
          为静读阅读器精选的开源字体库。每一款字体都使用仓库中的真实字体文件在线预览，
          支持按分类浏览、搜索、查看字重与许可证信息，并直接下载使用。
        </p>
        <form className="hero-search" onSubmit={submit} role="search">
          <input
            type="search"
            placeholder="搜索字体名称、作者或描述，例如：宋体 / Literata / 等宽"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            aria-label="搜索字体"
          />
          <button type="submit" className="btn btn-primary btn-lg">搜索字体</button>
        </form>
        {stats && (
          <div className="hero-stats">
            <span><b>{stats.familyCount}</b>字体家族</span>
            <span><b>{stats.fileCount}</b>字体文件</span>
            <span><b>{formatBytes(stats.totalBytes)}</b>总体积</span>
            <span><b>{stats.variableCount}</b>可变字体文件</span>
            <span>目录版本 <b>v{stats.catalogVersion}</b></span>
            <span>更新于 <b>{formatDate(stats.lastUpdated)}</b></span>
          </div>
        )}
      </section>

      {error && (
        <div className="error-banner" style={{ marginBottom: 18 }}>
          字体目录加载失败：{error}
          <button type="button" className="btn btn-sm" style={{ marginLeft: 12 }} onClick={() => void refresh()}>
            重试
          </button>
        </div>
      )}

      {!manifest && loading && <div className="loading-block"><span className="spinner" />正在加载字体目录…</div>}

      {manifest && stats && (
        <>
          <section className="section">
            <div className="section-head">
              <div>
                <h2>按分类浏览</h2>
                <p>分类与字符覆盖能力分离：等宽字体独立成类，不强制归入中文或英文。</p>
              </div>
              <Link to="/fonts" className="section-link">查看全部字体 →</Link>
            </div>
            <div className="category-grid">
              {CATEGORIES.map((cat) => (
                <Link key={cat} to={`/fonts?category=${cat}`} className="category-card">
                  <span className="cat-glyph" aria-hidden="true">{CATEGORY_GLYPHS[cat]}</span>
                  <span className="cat-title">{CATEGORY_LABELS[cat]}字体</span>
                  <span className="cat-desc">{CATEGORY_DESCRIPTIONS[cat]}</span>
                  <span className="cat-meta">
                    <span className="cat-count">{stats.categoryCounts[cat]} 款字体</span>
                    <span>{formatBytes(stats.categoryBytes[cat])}</span>
                  </span>
                </Link>
              ))}
            </div>
          </section>

          <section className="section">
            <div className="section-head">
              <div>
                <h2>推荐字体</h2>
                <p>兼顾中文正文、西文文学与代码排版的常读之选。</p>
              </div>
              <Link to="/fonts" className="section-link">全部字体 →</Link>
            </div>
            <div className="font-grid">
              {featuredFonts(manifest).map((font) => (
                <FontCard key={font.id} font={font} />
              ))}
            </div>
          </section>

          <section className="section">
            <div className="section-head">
              <div>
                <h2>最近更新</h2>
                <p>目录版本 v{stats.catalogVersion} · 更新于 {formatDate(stats.lastUpdated)}</p>
              </div>
              <a href={`${REPO_URL}/commits/main`} target="_blank" rel="noreferrer noopener" className="section-link">
                查看提交记录 →
              </a>
            </div>
            <div className="panel">
              <div className="table-scroll">
                <table className="data-table">
                  <thead>
                    <tr>
                      <th>字体</th>
                      <th>分类</th>
                      <th>字重</th>
                      <th>文件</th>
                      <th>大小</th>
                      <th>许可证</th>
                    </tr>
                  </thead>
                  <tbody>
                    {recentFonts(manifest, 5).map((font) => (
                      <tr key={font.id}>
                        <td><Link to={`/fonts/${font.id}`}>{font.displayName}</Link></td>
                        <td><span className={`badge badge-${font.category}`}>{CATEGORY_LABELS[font.category]}</span></td>
                        <td>{font.variants.length} 个变体</td>
                        <td>{font.variants.map((v) => v.format.toUpperCase()).filter((v, i, a) => a.indexOf(v) === i).join(' / ')}</td>
                        <td>{formatBytes(font.variants.reduce((s, v) => s + v.size, 0))}</td>
                        <td>{font.license.name}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: 10, marginTop: 16 }}>
                <a className="btn btn-sm" href={REPO_URL} target="_blank" rel="noreferrer noopener">GitHub 仓库</a>
                <a className="btn btn-sm" href={`${REPO_URL}/blob/main/manifest.json`} target="_blank" rel="noreferrer noopener">manifest.json</a>
                <Link className="btn btn-sm" to="/admin/preview">在线预览</Link>
                <Link className="btn btn-sm btn-ghost" to="/admin/login">管理员登录</Link>
              </div>
            </div>
          </section>
        </>
      )}
    </div>
  );
}
