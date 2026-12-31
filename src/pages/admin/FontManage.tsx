import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { useCatalog } from '../../context/CatalogContext';
import { useAuth } from '../../context/AuthContext';
import { CATEGORIES, CATEGORY_LABELS, type Category, type FontEntry } from '../../types';
import { filterFonts, sortFonts } from '../../lib/manifest';
import { categoryLabel, formatBytes, totalSize, weightSummary } from '../../lib/format';
import {
  familiesImpact,
  familyImpact,
  planDeleteFamilies,
  planDeleteFamily,
  planSetFontDisabled,
  planSetFontsDisabled,
  OperationError,
} from '../../lib/ops';
import { loadFreshRepoState, makeOpContext, errorMessage } from '../../lib/adminState';
import { invalidateFontFaces } from '../../lib/fontLoader';
import { deleteCachedFontsByFontId, listCachedFontIds } from '../../lib/fontCache';
import { useCommitRunner } from '../../lib/useCommitRunner';
import { ConfirmDialog, Modal } from '../../components/Modal';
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
  const [batchDeleteOpen, setBatchDeleteOpen] = useState(false);
  const [previewFont, setPreviewFont] = useState<FontEntry | null>(null);
  const [pendingIds, setPendingIds] = useState<Set<string>>(() => new Set());
  const [selectedIds, setSelectedIds] = useState<Set<string>>(() => new Set());
  const queueRef = useRef<Promise<void>>(Promise.resolve());
  const [cachedIds, setCachedIds] = useState<Set<string>>(new Set());
  const [cacheNotice, setCacheNotice] = useState<string | null>(null);
  const [processing, setProcessing] = useState<{ title: string; message: string } | null>(null);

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

  // 筛选条件变化后，只保留当前可见字体中的勾选项，避免对隐藏字体误操作。
  useEffect(() => {
    setSelectedIds((prev) => {
      if (!prev.size) return prev;
      const visible = new Set(fonts.map((f) => f.id));
      const next = new Set([...prev].filter((id) => visible.has(id)));
      return next.size === prev.size ? prev : next;
    });
  }, [fonts]);

  const selectedFonts = useMemo(() => fonts.filter((f) => selectedIds.has(f.id)), [fonts, selectedIds]);
  const allSelected = fonts.length > 0 && selectedFonts.length === fonts.length;
  const someSelected = selectedFonts.length > 0 && !allSelected;
  const allSelectedDisabled = selectedFonts.length > 0 && selectedFonts.every((f) => Boolean(f.disabled));
  const allSelectedEnabled = selectedFonts.length > 0 && selectedFonts.every((f) => !f.disabled);
  const batchBusy = selectedFonts.some((f) => pendingIds.has(f.id));

  const toggleSelect = (fontId: string) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(fontId)) next.delete(fontId);
      else next.add(fontId);
      return next;
    });
  };

  const toggleSelectAll = () => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (allSelected) fonts.forEach((f) => next.delete(f.id));
      else fonts.forEach((f) => next.add(f.id));
      return next;
    });
  };

  const impact = useMemo(() => {
    if (!manifest || !deleteTarget) return null;
    try {
      return familyImpact(manifest, deleteTarget);
    } catch {
      return null;
    }
  }, [manifest, deleteTarget]);

  const batchImpact = useMemo(() => {
    if (!manifest || selectedFonts.length === 0) return null;
    try {
      return familiesImpact(manifest, selectedFonts.map((f) => f.id));
    } catch {
      return null;
    }
  }, [manifest, selectedFonts]);

  const canDeleteSelected = Boolean(
    manifest && selectedFonts.length > 0 && selectedFonts.length < manifest.fonts.length,
  );

  useEffect(() => {
    if (!canDeleteSelected && batchDeleteOpen) setBatchDeleteOpen(false);
  }, [canDeleteSelected, batchDeleteOpen]);

  const handleError = (e: unknown) => {
    if (e instanceof AuthExpiredError) {
      auth.handleAuthExpired();
    } else if (e instanceof OperationError) {
      runner.setError(e.message);
    } else {
      runner.setError(errorMessage(e));
    }
  };

  const updatePending = (fontIds: string[], pending: boolean) => {
    setPendingIds((prev) => {
      const next = new Set(prev);
      for (const fontId of fontIds) {
        if (pending) next.add(fontId);
        else next.delete(fontId);
      }
      return next;
    });
  };

  /** 提交类操作串行执行，避免多个字体同时提交互相冲突；仅锁定当前操作涉及的字体行按钮。 */
  const enqueueFontTask = (fontIds: string | string[], task: () => Promise<void>) => {
    const ids = Array.isArray(fontIds) ? fontIds : [fontIds];
    updatePending(ids, true);
    const run = queueRef.current.then(task, task);
    queueRef.current = run.then(
      () => undefined,
      () => undefined,
    );
    const clear = () => updatePending(ids, false);
    void run.then(clear, clear);
  };

  const confirmDelete = () => {
    if (!deleteTarget) return;
    const target = deleteTarget;
    enqueueFontTask(target, async () => {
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
      }
    });
  };

  const toggleDisabled = (font: FontEntry) => {
    const nextDisabled = !font.disabled;
    const action = nextDisabled ? '禁用' : '启用';
    runner.reset();
    setCacheNotice(null);
    setProcessing({ title: `${action}字体`, message: `正在${action}字体「${font.displayName}」…` });
    enqueueFontTask(font.id, async () => {
      try {
        const state = await loadFreshRepoState();
        const plan = await planSetFontDisabled(makeOpContext(state), font.id, nextDisabled);
        await runner.run(plan, `${action}字体 ${font.displayName}`);
      } catch (e) {
        handleError(e);
      } finally {
        setProcessing(null);
      }
    });
  };

  const confirmBatchDelete = () => {
    const ids = selectedFonts.map((f) => f.id);
    if (!ids.length) return;
    setBatchDeleteOpen(false);
    runner.reset();
    setCacheNotice(null);
    setProcessing({ title: '批量删除字体家族', message: `正在批量删除 ${ids.length} 个字体家族…` });
    enqueueFontTask(ids, async () => {
      try {
        const state = await loadFreshRepoState();
        const plan = await planDeleteFamilies(makeOpContext(state), ids);
        const res = await runner.run(plan, `批量删除 ${ids.length} 个字体家族`);
        if (res) {
          for (const id of ids) invalidateFontFaces(id);
          await Promise.all(ids.map((id) => deleteCachedFontsByFontId(id)));
          setSelectedIds((prev) => {
            const next = new Set(prev);
            ids.forEach((id) => next.delete(id));
            return next;
          });
          await refreshCacheStatus();
        }
      } catch (e) {
        handleError(e);
      } finally {
        setProcessing(null);
      }
    });
  };

  const batchSetDisabled = (disabled: boolean) => {
    const ids = selectedFonts.map((f) => f.id);
    if (!ids.length) return;
    const action = disabled ? '禁用' : '启用';
    runner.reset();
    setCacheNotice(null);
    setProcessing({ title: `批量${action}字体`, message: `正在批量${action} ${ids.length} 个字体…` });
    enqueueFontTask(ids, async () => {
      try {
        const state = await loadFreshRepoState();
        const plan = await planSetFontsDisabled(makeOpContext(state), ids, disabled);
        const res = await runner.run(plan, `批量${action} ${ids.length} 个字体`);
        if (res) {
          setSelectedIds((prev) => {
            const next = new Set(prev);
            ids.forEach((id) => next.delete(id));
            return next;
          });
        }
      } catch (e) {
        handleError(e);
      } finally {
        setProcessing(null);
      }
    });
  };

  const clearCache = async (font: FontEntry) => {
    setCacheNotice(null);
    await deleteCachedFontsByFontId(font.id);
    invalidateFontFaces(font.id);
    await refreshCacheStatus();
    setCacheNotice(`已清除「${font.displayName}」的本地字体缓存`);
  };

  const anyPending = pendingIds.size > 0;
  const deleteBusy = deleteTarget ? pendingIds.has(deleteTarget) : false;

  return (
    <>
      {runner.result && <CommitResultBanner result={runner.result} />}
      {runner.error && <div className="error-banner" style={{ marginBottom: 16 }}>{runner.error}</div>}
      {cacheNotice && <div className="info-banner" style={{ marginBottom: 16 }} role="status">{cacheNotice}</div>}
      {anyPending && (
        <div className="info-banner" style={{ marginBottom: 16 }} role="status">
          <span className="spinner" />
          {runner.busy ? runner.progress || '正在提交…' : '已加入队列，等待前一个操作完成…'}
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

      <div
        className="info-banner"
        style={{ marginBottom: 16, display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}
        role="status"
      >
        <span>
          {selectedFonts.length > 0
            ? <>已选择 <strong>{selectedFonts.length}</strong> 个字体</>
            : '未选择字体'}
        </span>
        <button
          type="button"
          className="btn btn-sm"
          disabled={batchBusy || selectedFonts.length === 0 || allSelectedDisabled}
          onClick={() => batchSetDisabled(true)}
          title={
            selectedFonts.length === 0
              ? '请先勾选要操作的字体'
              : allSelectedDisabled
                ? '所选字体均已禁用'
                : '将所选字体一次性禁用并提交一次修改'
          }
        >
          批量禁用
        </button>
        <button
          type="button"
          className="btn btn-sm"
          disabled={batchBusy || selectedFonts.length === 0 || allSelectedEnabled}
          onClick={() => batchSetDisabled(false)}
          title={
            selectedFonts.length === 0
              ? '请先勾选要操作的字体'
              : allSelectedEnabled
                ? '所选字体均已启用'
                : '将所选字体一次性启用并提交一次修改'
          }
        >
          批量启用
        </button>
        <button
          type="button"
          className="btn btn-sm btn-danger-outline"
          disabled={batchBusy || !canDeleteSelected}
          onClick={() => { runner.reset(); setCacheNotice(null); setPreviewFont(null); setDeleteTarget(null); setBatchDeleteOpen(true); }}
          title={
            selectedFonts.length === 0
              ? '请先勾选要删除的字体家族'
              : canDeleteSelected
                ? '将所选字体一次性删除并提交一次修改'
                : '至少需要保留一个字体家族'
          }
        >
          批量删除
        </button>
        <button
          type="button"
          className="btn btn-sm btn-ghost"
          disabled={selectedFonts.length === 0 || batchBusy}
          onClick={() => setSelectedIds(new Set())}
        >
          取消选择
        </button>
        {batchBusy && <span>处理中…</span>}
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
                    <th style={{ width: 36 }}>
                      <input
                        type="checkbox"
                        aria-label="全选当前筛选字体"
                        checked={allSelected}
                        ref={(el) => {
                          if (el) el.indeterminate = someSelected;
                        }}
                        onChange={toggleSelectAll}
                        disabled={fonts.length === 0}
                      />
                    </th>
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
                        <input
                          type="checkbox"
                          aria-label={`选择 ${font.displayName}`}
                          checked={selectedIds.has(font.id)}
                          onChange={() => toggleSelect(font.id)}
                          disabled={pendingIds.has(font.id)}
                        />
                      </td>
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
                            disabled={pendingIds.has(font.id)}
                            onClick={() => toggleDisabled(font)}
                            title={font.disabled ? '启用后手机端恢复展示' : '禁用后手机端不再展示该字体'}
                          >
                            {pendingIds.has(font.id) ? '处理中…' : font.disabled ? '启用' : '禁用'}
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
                            disabled={pendingIds.has(font.id)}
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
        busy={deleteBusy}
        onCancel={() => !deleteBusy && setDeleteTarget(null)}
        onConfirm={confirmDelete}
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

      <ConfirmDialog
        open={batchDeleteOpen && Boolean(batchImpact)}
        title="批量删除字体家族"
        confirmLabel={batchImpact ? `确认删除 ${batchImpact.fonts.length} 个字体家族` : '确认删除'}
        requireCheck={
          batchImpact
            ? `我确认删除所选 ${batchImpact.fonts.length} 个字体家族及其全部 ${batchImpact.files.length} 个字体文件，并理解该操作不可撤销。`
            : undefined
        }
        busy={batchBusy}
        onCancel={() => !batchBusy && setBatchDeleteOpen(false)}
        onConfirm={confirmBatchDelete}
      >
        {batchImpact && (
          <>
            <div className="error-banner" style={{ marginBottom: 12 }}>
              此操作会从 manifest.json、licenses/licenses.json 中移除所选 {batchImpact.fonts.length} 个字体家族，并删除仓库中的全部字体文件，所有变更合并为一次提交。
            </div>
            <div className="kv-list">
              <div className="row"><span className="k">字体家族</span><span className="v">{batchImpact.fonts.length} 个</span></div>
              <div className="row"><span className="k">文件数量</span><span className="v">{batchImpact.files.length} 个</span></div>
              <div className="row"><span className="k">总文件大小</span><span className="v">{formatBytes(batchImpact.totalBytes)}（{batchImpact.totalBytes} 字节）</span></div>
              <div className="row">
                <span className="k">许可证处理</span>
                <span className="v">
                  {batchImpact.licensesToDelete.length > 0
                    ? `同步删除 ${batchImpact.licensesToDelete.length} 个专属许可证`
                    : '无需删除许可证'}
                  {batchImpact.licensesToKeep.length > 0
                    ? `；保留共用许可证：${batchImpact.licensesToKeep.map((k) => `${k.file}（仍被 ${k.sharedWith.join('、')} 使用）`).join('、')}`
                    : ''}
                </span>
              </div>
            </div>
            <div style={{ marginTop: 12, fontWeight: 600, fontSize: 13 }}>将被删除的字体家族与文件：</div>
            <ul className="issue-list">
              {batchImpact.fonts.map((font) => (
                <li key={font.id}>
                  <strong>{font.displayName}</strong>（{font.id}）：{font.variants.length} 个文件，{formatBytes(totalSize(font))}
                </li>
              ))}
              {batchImpact.licensesToDelete.map((file) => (
                <li key={file}><code>{file}</code>（专属许可证）</li>
              ))}
              <li><code>manifest.json</code> / <code>licenses/licenses.json</code> 中对应记录</li>
            </ul>
          </>
        )}
      </ConfirmDialog>

      <Modal
        open={Boolean(processing)}
        title={processing?.title ?? '正在处理'}
        onClose={() => undefined}
      >
        {processing && (
          <>
            <div style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
              <span className="spinner" />
              <span>{runner.busy && runner.progress ? runner.progress : processing.message}</span>
            </div>
            <div style={{ marginTop: 10, fontSize: 12.5, color: 'var(--ink-3)' }}>
              正在提交修改到 GitHub，完成前请勿关闭或刷新页面。
            </div>
          </>
        )}
      </Modal>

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
