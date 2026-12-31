import { useCallback, useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { useCatalog } from '../../context/CatalogContext';
import { useAuth } from '../../context/AuthContext';
import { CATEGORIES, CATEGORY_LABELS, type Category, type FontEntry } from '../../types';
import { filterFonts, sortFonts } from '../../lib/manifest';
import { categoryLabel, formatBytes, totalSize, weightSummary } from '../../lib/format';
import { familyImpact, planDeleteFamily, planSetFontDisabled, OperationError } from '../../lib/ops';
import { loadFreshRepoState, makeOpContext, errorMessage } from '../../lib/adminState';
import { invalidateFontFaces } from '../../lib/fontLoader';
import { deleteCachedFontsByFontId, listCachedFontIds } from '../../lib/fontCache';
import { useCommitRunner } from '../../lib/useCommitRunner';
import { ConfirmDialog } from '../../components/Modal';
import { FontPreviewModal } from '../../components/FontPreviewModal';
import { CommitResultBanner } from '../../components/CommitResultBanner';
import { AuthExpiredError } from '../../lib/github/api';

type DisabledFilter = 'all' | 'enabled' | 'disabled';

/** 记住上次选择的筛选条件：切到其他页面再回到字体管理时保持选择。 */
let rememberedCategory: Category | 'all' = 'all';
let rememberedDisabledFilter: DisabledFilter = 'all';

export function FontManagePage() {
  const { manifest, refresh } = useCatalog();
  const auth = useAuth();
  const runner = useCommitRunner();
  const [query, setQuery] = useState('');
  const [category, setCategoryState] = useState<Category | 'all'>(() => rememberedCategory);
  const [disabledFilter, setDisabledFilterState] = useState<DisabledFilter>(() => rememberedDisabledFilter);
  const [deleteTarget, setDeleteTarget] = useState<string | null>(null);
  const [previewFont, setPreviewFont] = useState<FontEntry | null>(null);
  const [planning, setPlanning] = useState(false);
  const [cachedIds, setCachedIds] = useState<Set<string>>(new Set());
  const [cacheNotice, setCacheNotice] = useState<string | null>(null);

  const setCategory = (next: Category | 'all') => {
    rememberedCategory = next;
    setCategoryState(next);
  };

  const setDisabledFilter = (next: DisabledFilter) => {
    rememberedDisabledFilter = next;
    setDisabledFilterState(next);
  };

  const refreshCacheStatus = useCallback(async () => {
    setCachedIds(await listCachedFontIds());
  }, []);

  useEffect(() => {
    void refresh();
    void refreshCacheStatus();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const fonts = useMemo(() => {
    if (!manifest) return [];
    let list = filterFonts(manifest, { query, category });
    if (disabledFilter === 'disabled') list = list.filter((f) => Boolean(f.disabled));
    else if (disabledFilter === 'enabled') list = list.filter((f) => !f.disabled);
    return sortFonts(list, 'default');
  }, [manifest, query, category, disabledFilter]);

  const impact = useMemo(() => {
    if (!manifest || !deleteTarget) return null;
    try {
      return familyImpact(manifest, deleteTarget);
    } catch {
      return null;
    }
  }, [manifest, deleteTarget]);

  const handleError = (e: unknown) => {
    if (e instanceof AuthExpiredError) {
      auth.handleAuthExpired();
    } else if (e instanceof OperationError) {
      runner.setError(e.message);
    } else {
      runner.setError(errorMessage(e));
    }
  };

  const confirmDelete = async () => {
    if (!deleteTarget) return;
    const target = deleteTarget;
    setPlanning(true);
    try {
      const state = await loadFreshRepoState();
      const plan = await planDeleteFamily(makeOpContext(state), target);
      const res = await runner.run(plan, '删除字体家族');
      if (res) {
        // 管理后台删除字体后，清理该字体在本浏览器中的预览缓存（内存与 IndexedDB）。
        invalidateFontFaces(target);
        setDeleteTarget(null);
        void refreshCacheStatus();
      }
    } catch (e) {
      handleError(e);
    } finally {
      setPlanning(false);
    }
  };

  const toggleDisabled = async (font: FontEntry) => {
    const nextDisabled = !font.disabled;
    runner.reset();
    setCacheNotice(null);
    setPlanning(true);
    try {
      const state = await loadFreshRepoState();
      const plan = await planSetFontDisabled(makeOpContext(state), font.id, nextDisabled);
      await runner.run(plan, nextDisabled ? `禁用字体 ${font.displayName}` : `启用字体 ${font.displayName}`);
    } catch (e) {
      handleError(e);
    } finally {
      setPlanning(false);
    }
  };

  const clearCache = async (font: FontEntry) => {
    setCacheNotice(null);
    await deleteCachedFontsByFontId(font.id);
    invalidateFontFaces(font.id);
    await refreshCacheStatus();
    setCacheNotice(`已清除「${font.displayName}」的本地字体缓存`);
  };

  const busy = runner.busy || planning;

  return (
    <>
      {runner.result && <CommitResultBanner result={runner.result} />}
      {runner.error && <div className="error-banner" style={{ marginBottom: 16 }}>{runner.error}</div>}
      {cacheNotice && <div className="info-banner" style={{ marginBottom: 16 }} role="status">{cacheNotice}</div>}
      {runner.busy && (
        <div className="info-banner" style={{ marginBottom: 16 }}>
          <span className="spinner" />{runner.progress || '正在提交…'}
        </div>
      )}

      <div className="toolbar" style={{ marginTop: 0 }}>
        <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap', alignItems: 'center' }}>
          <label className="field-label" htmlFor="font-category-filter" style={{ margin: 0 }}>分类</label>
          <select
            id="font-category-filter"
            className="field-select"
            style={{ width: 'auto' }}
            value={category}
            onChange={(e) => setCategory(e.target.value as Category | 'all')}
          >
            <option value="all">全部</option>
            {CATEGORIES.map((cat) => (
              <option key={cat} value={cat}>{CATEGORY_LABELS[cat]}</option>
            ))}
          </select>
          <label className="field-label" htmlFor="font-disabled-filter" style={{ margin: 0 }}>状态</label>
          <select
            id="font-disabled-filter"
            className="field-select"
            style={{ width: 'auto' }}
            value={disabledFilter}
            onChange={(e) => setDisabledFilter(e.target.value as DisabledFilter)}
          >
            <option value="all">全部</option>
            <option value="enabled">正常（未禁用）</option>
            <option value="disabled">已禁用</option>
          </select>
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
              被禁用的字体不会在手机端展示；「清除缓存」只清除当前浏览器本地的字体预览缓存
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
                    <th>状态</th>
                    <th>缓存</th>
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
                      <td>
                        {font.disabled
                          ? <span className="badge badge-danger">已禁用</span>
                          : <span className="badge badge-ok">正常</span>}
                      </td>
                      <td>
                        {cachedIds.has(font.id)
                          ? <span className="badge badge-ok">已缓存</span>
                          : <span className="badge">未缓存</span>}
                      </td>
                      <td style={{ maxWidth: 220 }}>{weightSummary(font)}</td>
                      <td>{font.variants.length}</td>
                      <td>{formatBytes(totalSize(font))}</td>
                      <td>{font.license.name}</td>
                      <td style={{ textAlign: 'right' }}>
                        <div style={{ display: 'flex', gap: 6, justifyContent: 'flex-end', flexWrap: 'wrap' }}>
                          <button
                            type="button"
                            className="btn btn-sm"
                            onClick={() => { runner.reset(); setCacheNotice(null); setDeleteTarget(null); setPreviewFont(font); }}
                          >
                            预览
                          </button>
                          <button
                            type="button"
                            className="btn btn-sm"
                            disabled={busy}
                            onClick={() => void toggleDisabled(font)}
                            title={font.disabled ? '启用后手机端恢复展示' : '禁用后手机端不再展示该字体'}
                          >
                            {font.disabled ? '启用' : '禁用'}
                          </button>
                          <button
                            type="button"
                            className="btn btn-sm"
                            disabled={!cachedIds.has(font.id)}
                            onClick={() => void clearCache(font)}
                            title={cachedIds.has(font.id) ? '清除该字体在当前浏览器中的预览缓存' : '该字体当前没有本地缓存'}
                          >
                            清除缓存
                          </button>
                          <Link to={`/admin/fonts/${font.id}/edit`} className="btn btn-sm">编辑</Link>
                          <button
                            type="button"
                            className="btn btn-sm btn-danger-outline"
                            disabled={busy}
                            onClick={() => { runner.reset(); setCacheNotice(null); setPreviewFont(null); setDeleteTarget(font.id); }}
                          >
                            删除家族
                          </button>
                        </div>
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

      {previewFont && (
        <FontPreviewModal
          key={previewFont.id}
          font={previewFont}
          onClose={() => {
            setPreviewFont(null);
            void refreshCacheStatus();
          }}
        />
      )}
    </>
  );
}
