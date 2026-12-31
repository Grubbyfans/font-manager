import { useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { useCatalog } from '../../context/CatalogContext';
import { useAuth } from '../../context/AuthContext';
import { CATEGORIES, CATEGORY_LABELS, type Category } from '../../types';
import { filterFonts, sortFonts } from '../../lib/manifest';
import { categoryLabel, formatBytes, totalSize, weightSummary } from '../../lib/format';
import { familyImpact, planDeleteFamily, OperationError } from '../../lib/ops';
import { loadFreshRepoState, makeOpContext, errorMessage } from '../../lib/adminState';
import { useCommitRunner } from '../../lib/useCommitRunner';
import { ConfirmDialog } from '../../components/Modal';
import { CommitResultBanner } from '../../components/CommitResultBanner';
import { AuthExpiredError } from '../../lib/github/api';

export function FontManagePage() {
  const { manifest, refresh } = useCatalog();
  const auth = useAuth();
  const runner = useCommitRunner();
  const [query, setQuery] = useState('');
  const [category, setCategory] = useState<Category | 'all'>('all');
  const [deleteTarget, setDeleteTarget] = useState<string | null>(null);
  const [planning, setPlanning] = useState(false);

  useEffect(() => {
    void refresh();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const fonts = useMemo(() => {
    if (!manifest) return [];
    return sortFonts(filterFonts(manifest, { query, category }), 'default');
  }, [manifest, query, category]);

  const impact = useMemo(() => {
    if (!manifest || !deleteTarget) return null;
    try {
      return familyImpact(manifest, deleteTarget);
    } catch {
      return null;
    }
  }, [manifest, deleteTarget]);

  const confirmDelete = async () => {
    if (!deleteTarget) return;
    setPlanning(true);
    try {
      const state = await loadFreshRepoState();
      const plan = await planDeleteFamily(makeOpContext(state), deleteTarget);
      const res = await runner.run(plan, '删除字体家族');
      if (res) setDeleteTarget(null);
    } catch (e) {
      if (e instanceof AuthExpiredError) {
        auth.handleAuthExpired();
      } else if (e instanceof OperationError) {
        runner.setError(e.message);
      } else {
        runner.setError(errorMessage(e));
      }
    } finally {
      setPlanning(false);
    }
  };

  const busy = runner.busy || planning;

  return (
    <>
      {runner.result && <CommitResultBanner result={runner.result} />}
      {runner.error && <div className="error-banner" style={{ marginBottom: 16 }}>{runner.error}</div>}
      {runner.busy && (
        <div className="info-banner" style={{ marginBottom: 16 }}>
          <span className="spinner" />{runner.progress || '正在提交…'}
        </div>
      )}

      <div className="toolbar" style={{ marginTop: 0 }}>
        <div className="tabs">
          <button type="button" className={category === 'all' ? 'active' : ''} onClick={() => setCategory('all')}>全部</button>
          {CATEGORIES.map((cat) => (
            <button key={cat} type="button" className={category === cat ? 'active' : ''} onClick={() => setCategory(cat)}>
              {CATEGORY_LABELS[cat]}
            </button>
          ))}
        </div>
        <div style={{ display: 'flex', gap: 10, flex: 1, justifyContent: 'flex-end', flexWrap: 'wrap' }}>
          <div className="search-box">
            <span aria-hidden="true">⌕</span>
            <input
              type="search"
              placeholder="搜索字体名称 / ID / 作者…"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              aria-label="搜索字体"
            />
          </div>
          <Link to="/admin/upload" className="btn btn-primary">新增字体 ＋</Link>
        </div>
      </div>

      {!manifest ? (
        <div className="loading-block"><span className="spinner" />正在加载字体目录…</div>
      ) : (
        <div className="panel">
          <div className="panel-title">
            <span>字体家族（{fonts.length}）</span>
            <span style={{ fontSize: 12.5, fontWeight: 400, color: 'var(--ink-3)' }}>
              字体家族与字体文件分开管理：一个家族可以包含多个字重文件
            </span>
          </div>
          {fonts.length === 0 ? (
            <div className="empty-state"><strong>没有匹配的字体家族</strong></div>
          ) : (
            <div className="table-scroll">
              <table className="data-table">
                <thead>
                  <tr>
                    <th>字体家族</th>
                    <th>分类</th>
                    <th>字重 / 变体</th>
                    <th>文件数</th>
                    <th>大小</th>
                    <th>许可证</th>
                    <th style={{ textAlign: 'right' }}>操作</th>
                  </tr>
                </thead>
                <tbody>
                  {fonts.map((font) => (
                    <tr key={font.id}>
                      <td>
                        <div style={{ fontWeight: 600 }}>{font.displayName}</div>
                        <div className="hash">{font.id} · {font.family}</div>
                      </td>
                      <td><span className={`badge badge-${font.category}`}>{categoryLabel(font.category)}</span></td>
                      <td style={{ maxWidth: 220 }}>{weightSummary(font)}</td>
                      <td>{font.variants.length}</td>
                      <td>{formatBytes(totalSize(font))}</td>
                      <td>{font.license.name}</td>
                      <td style={{ textAlign: 'right', whiteSpace: 'nowrap' }}>
                        <Link to={`/admin/fonts/${font.id}/edit`} className="btn btn-sm" style={{ marginRight: 6 }}>编辑</Link>
                        <button
                          type="button"
                          className="btn btn-sm btn-danger-outline"
                          onClick={() => { runner.reset(); setDeleteTarget(font.id); }}
                        >
                          删除家族
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}

      <ConfirmDialog
        open={Boolean(deleteTarget && impact)}
        title="删除整个字体家族"
        confirmLabel="确认删除字体家族"
        requireCheck={
          impact
            ? `我确认删除「${impact.font.displayName}」及其全部 ${impact.files.length} 个字体文件，并理解该操作不可撤销。`
            : undefined
        }
        busy={busy}
        onCancel={() => !busy && setDeleteTarget(null)}
        onConfirm={() => void confirmDelete()}
      >
        {impact && (
          <>
            <div className="error-banner" style={{ marginBottom: 12 }}>
              此操作会从 manifest.json、licenses/licenses.json 中移除该字体家族，并删除仓库中的全部字体文件。
            </div>
            <div className="kv-list">
              <div className="row"><span className="k">字体名称</span><span className="v">{impact.font.displayName}（{impact.font.id}）</span></div>
              <div className="row"><span className="k">文件数量</span><span className="v">{impact.files.length} 个</span></div>
              <div className="row"><span className="k">总文件大小</span><span className="v">{formatBytes(impact.totalBytes)}（{impact.totalBytes} 字节）</span></div>
              <div className="row"><span className="k">许可证关联</span><span className="v">{impact.font.license.name} · <code>{impact.licenseFile}</code></span></div>
              <div className="row">
                <span className="k">许可证处理</span>
                <span className="v">
                  {impact.licenseWillDelete
                    ? '不再被其他字体引用，将同步删除该许可证文件'
                    : `仍被 ${impact.licenseSharedWith.join('、')} 共用，将保留许可证文件`}
                </span>
              </div>
            </div>
            <div style={{ marginTop: 12, fontWeight: 600, fontSize: 13 }}>将被删除的完整路径：</div>
            <ul className="issue-list">
              {impact.files.map((f) => (
                <li key={f.path}><code>{f.path}</code>（{formatBytes(f.size)}）</li>
              ))}
              {impact.licenseWillDelete && <li><code>{impact.licenseFile}</code>（专属许可证）</li>}
              <li><code>manifest.json</code> / <code>licenses/licenses.json</code> 中对应记录</li>
            </ul>
          </>
        )}
      </ConfirmDialog>
    </>
  );
}
