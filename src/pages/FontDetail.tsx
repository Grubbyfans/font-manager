import { Link, useParams } from 'react-router-dom';
import { useCatalog } from '../context/CatalogContext';
import { useVariantFont } from '../lib/useVariantFont';
import {
  basename,
  categoryLabel,
  defaultVariant,
  formatBytes,
  formatWeightRange,
  totalSize,
  variantLabel,
  weightSummary,
} from '../lib/format';
import { LicenseTextViewer, RepoFileDownload } from '../components/RepoFileDownload';
import { COVERAGE_GROUPS, COVERAGE_HINTS, COVERAGE_LABELS, type FontEntry } from '../types';

function coverageLabels(font: FontEntry): string[] {
  const covered = COVERAGE_GROUPS.filter((key) => Boolean(font.coverage?.[key]));
  if (!covered.length) return ['未完整覆盖任何预设字符分组（以字体文件 cmap 实测为准）'];
  return covered.map((key) => COVERAGE_LABELS[key]);
}

export function FontDetailPage() {
  const { id = '' } = useParams();
  const { manifest, loading, error, refresh } = useCatalog();
  const font = manifest?.fonts.find((f) => f.id === id) ?? null;
  const variant = font ? defaultVariant(font) : null;
  const { status, family } = useVariantFont(font, variant, Boolean(font));

  if (!manifest && loading) {
    return <div className="container loading-block"><span className="spinner" />正在加载字体目录…</div>;
  }
  if (error && !manifest) {
    return (
      <div className="container" style={{ paddingTop: 40 }}>
        <div className="error-banner">
          字体目录加载失败：{error}
          <button type="button" className="btn btn-sm" style={{ marginLeft: 12 }} onClick={() => void refresh()}>重试</button>
        </div>
      </div>
    );
  }
  if (!font || !variant) {
    return (
      <div className="container" style={{ paddingTop: 40 }}>
        <div className="empty-state">
          <strong>字体不存在</strong>
          <div>没有找到 ID 为「{id}」的字体，它可能已被移除或改名。</div>
          <Link to="/fonts" className="btn btn-sm" style={{ marginTop: 14 }}>返回字体库</Link>
        </div>
      </div>
    );
  }

  const sampleText = font.category === 'chinese' && font.preview.chinese ? font.preview.chinese : font.preview.latin;

  return (
    <div className="container">
      <div className="page-head">
        <div className="breadcrumb">
          <Link to="/">首页</Link>
          <span>/</span>
          <Link to={`/fonts?category=${font.category}`}>{categoryLabel(font.category)}</Link>
          <span>/</span>
          <span>{font.displayName}</span>
        </div>
      </div>

      <div className="detail-hero">
        <div className="detail-title-row">
          <h1>{font.displayName}</h1>
          <span className={`badge badge-${font.category}`}>{categoryLabel(font.category)}</span>
          <span className="badge">{font.license.name}</span>
        </div>
        <div className="detail-family">{font.family} · 字体 ID：{font.id}</div>

        <div style={{ marginTop: 22, minHeight: 84 }}>
          <div
            className={`sample-text${status === 'loading' ? ' is-loading' : ''}`}
            style={
              status === 'loaded'
                ? { fontFamily: `"${family}", serif`, fontWeight: variant.weight, fontStyle: variant.style }
                : undefined
            }
          >
            {sampleText}
          </div>
          {status === 'loading' && <div style={{ fontSize: 12.5, color: 'var(--ink-3)', marginTop: 6 }}>正在加载真实字体文件…</div>}
          {status === 'error' && (
            <div className="warn-banner" style={{ marginTop: 8 }}>
              字体预览加载失败，可尝试刷新页面，或使用下方按钮
              <RepoFileDownload path={variant.file} className="btn btn-sm" filename={basename(variant.file)}> 下载字体文件</RepoFileDownload>。
            </div>
          )}
        </div>

        <p className="detail-desc">{font.description}</p>

        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 10, marginTop: 20 }}>
          <Link to={`/admin/preview/${font.id}`} className="btn btn-primary">在线预览</Link>
          <RepoFileDownload path={variant.file} className="btn" filename={basename(variant.file)}>
            下载默认字重（{formatBytes(variant.size)}）
          </RepoFileDownload>
          <a href={font.sourceUrl} className="btn btn-ghost" target="_blank" rel="noreferrer noopener">官方项目地址</a>
        </div>
      </div>

      <div className="detail-grid" style={{ marginTop: 20 }}>
        <div>
          <section className="panel">
            <div className="panel-title">字体信息</div>
            <div className="meta-grid">
              <div className="meta-item">
                <div className="k">作者</div>
                <div className="v">{font.author}</div>
              </div>
              <div className="meta-item">
                <div className="k">字体分类</div>
                <div className="v">{categoryLabel(font.category)}（{font.category}）</div>
              </div>
              <div className="meta-item">
                <div className="k">字重与样式</div>
                <div className="v">{weightSummary(font)}</div>
              </div>
              <div className="meta-item">
                <div className="k">字体文件大小</div>
                <div className="v">{formatBytes(totalSize(font))}（{font.variants.length} 个文件）</div>
              </div>
              <div className="meta-item">
                <div className="k">语言覆盖能力</div>
                <div className="v">
                  {coverageLabels(font).map((label) => (
                    <span key={label} className="badge" style={{ marginRight: 6, marginBottom: 4 }}>{label}</span>
                  ))}
                  <div className="field-hint" style={{ marginTop: 4 }}>
                    按固定阅读基准实测全部变体的交集：
                    {COVERAGE_GROUPS.map((key) => `${COVERAGE_LABELS[key]}（${COVERAGE_HINTS[key]}）`).join('；')}。
                  </div>
                </div>
              </div>
              <div className="meta-item">
                <div className="k">许可证</div>
                <div className="v">{font.license.name}</div>
              </div>
            </div>
          </section>

          <section className="panel">
            <div className="panel-title">
              <span>字重与文件</span>
              <span style={{ fontSize: 12.5, fontWeight: 400, color: 'var(--ink-3)' }}>共 {font.variants.length} 个字体文件</span>
            </div>
            <div className="table-scroll">
              <table className="variant-table">
                <thead>
                  <tr>
                    <th>变体</th>
                    <th>字重</th>
                    <th>样式</th>
                    <th>格式</th>
                    <th>大小</th>
                    <th>文件</th>
                    <th></th>
                  </tr>
                </thead>
                <tbody>
                  {font.variants.map((v) => (
                    <tr key={v.id}>
                      <td><b>{variantLabel(v)}</b></td>
                      <td>{v.variable ? formatWeightRange(v) : v.weight}</td>
                      <td>{v.style === 'italic' ? '斜体' : '正体'}</td>
                      <td>{v.format.toUpperCase()}</td>
                      <td>{formatBytes(v.size)}</td>
                      <td>
                        <div className="hash">{basename(v.file)}</div>
                        <div className="hash" title={v.sha256}>SHA-256 {v.sha256.slice(0, 16)}…</div>
                      </td>
                      <td>
                        <RepoFileDownload path={v.file} className="btn btn-sm" filename={basename(v.file)}>下载</RepoFileDownload>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>

          <section className="panel">
            <div className="panel-title">字体样例</div>
            <div className="meta-grid">
              <div className="meta-item">
                <div className="k">拉丁字母样例</div>
                <div className="v" style={{ fontWeight: 400 }}>{font.preview.latin}</div>
              </div>
              {font.preview.chinese && (
                <div className="meta-item">
                  <div className="k">中文样例</div>
                  <div className="v" style={{ fontWeight: 400 }}>{font.preview.chinese}</div>
                </div>
              )}
            </div>
            <p className="field-hint" style={{ marginTop: 10 }}>
              以上样例文字会随字体文件一起校验，确保每个字符都被字体真实覆盖。你也可以
              <Link to={`/admin/preview/${font.id}`}> 在在线预览中输入任意文字 </Link>
              测试显示效果。
            </p>
          </section>
        </div>

        <aside>
          <section className="panel">
            <div className="panel-title">许可证信息</div>
            <div className="license-box">
              <div>
                <span className="badge badge-ok">{font.license.name}</span>{' '}
                <span className="badge">{font.license.redistributable ? '允许再分发' : '仅个人私有使用'}</span>
              </div>
              <div>
                许可证全文：<code>{font.license.file}</code>
              </div>
              <LicenseTextViewer path={font.license.file} />
              {font.license.url && (
                <div>
                  官方说明：<a href={font.license.url} target="_blank" rel="noreferrer noopener">查看许可证原文</a>
                </div>
              )}
              <div className="evidence">{font.license.evidence}</div>
            </div>
          </section>

          <section className="panel">
            <div className="panel-title">官方来源</div>
            <div className="kv-list">
              <div className="row">
                <span className="k">项目地址</span>
                <span className="v"><a href={font.sourceUrl} target="_blank" rel="noreferrer noopener">打开</a></span>
              </div>
              <div className="row">
                <span className="k">原始下载地址</span>
                <span className="v"><a href={font.originalDownloadUrl} target="_blank" rel="noreferrer noopener">打开</a></span>
              </div>
              <div className="row">
                <span className="k">字体 ID</span>
                <span className="v"><code>{font.id}</code></span>
              </div>
              <div className="row">
                <span className="k">目录版本</span>
                <span className="v">v{manifest?.catalogVersion}</span>
              </div>
            </div>
          </section>

          <section className="panel">
            <div className="panel-title">下载说明</div>
            <p style={{ fontSize: 13, color: 'var(--ink-2)', lineHeight: 1.8 }}>
              字体文件托管在 GitHub Raw，下载地址与静读客户端使用的地址一致。下载后可校验文件大小与
              SHA-256，校验值见上方文件列表。
            </p>
          </section>
        </aside>
      </div>
    </div>
  );
}
