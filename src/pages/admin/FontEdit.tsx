import { useCallback, useEffect, useMemo, useState, type ChangeEvent } from 'react';
import { Link, useParams } from 'react-router-dom';
import { useAuth } from '../../context/AuthContext';
import { useCommitRunner } from '../../lib/useCommitRunner';
import { errorMessage, loadFreshRepoState, makeOpContext, type FreshRepoState } from '../../lib/adminState';
import { invalidateFontFaces, invalidateVariantFace } from '../../lib/fontLoader';
import {
  OperationError,
  planAddVariant,
  planDeleteVariant,
  planEditFont,
  planReplaceVariant,
  type EditFontPatch,
} from '../../lib/ops';
import { inspectFontFile } from '../../lib/upload';
import { AuthExpiredError } from '../../lib/github/api';
import {
  CATEGORIES,
  CATEGORY_LABELS,
  LICENSE_MARKERS,
  LICENSE_URLS,
  isKnownLicense,
  type Category,
  type FontEntry,
  type LicenseName,
} from '../../types';
import {
  formatBytes,
  formatWeightRange,
  variantLabel,
  weightName,
} from '../../lib/format';
import { CommitResultBanner } from '../../components/CommitResultBanner';
import { ConfirmDialog } from '../../components/Modal';

interface VariantDraft {
  newId: string;
  weight: number;
}

interface Draft {
  family: string;
  displayName: string;
  category: Category;
  description: string;
  author: string;
  sourceUrl: string;
  originalDownloadUrl: string;
  previewLatin: string;
  previewChinese: string;
  licenseName: LicenseName;
  licenseUrl: string;
  licenseEvidence: string;
  licenseText: string;
  copyrightNotice: string;
  variants: Record<string, VariantDraft>;
}

function draftFrom(font: FontEntry): Draft {
  const variants: Record<string, VariantDraft> = {};
  for (const v of font.variants) variants[v.id] = { newId: v.id, weight: v.weight };
  return {
    family: font.family,
    displayName: font.displayName,
    category: font.category,
    description: font.description,
    author: font.author,
    sourceUrl: font.sourceUrl,
    originalDownloadUrl: font.originalDownloadUrl,
    previewLatin: font.preview.latin,
    previewChinese: font.preview.chinese ?? '',
    licenseName: font.license.name,
    licenseUrl: font.license.url,
    licenseEvidence: font.license.evidence,
    licenseText: '',
    copyrightNotice: '',
    variants,
  };
}

function buildPatch(original: FontEntry, draft: Draft): EditFontPatch {
  const patch: EditFontPatch = {};
  if (draft.family.trim() !== original.family) patch.family = draft.family;
  if (draft.displayName.trim() !== original.displayName) patch.displayName = draft.displayName;
  if (draft.category !== original.category) patch.category = draft.category;
  if (draft.description.trim() !== original.description) patch.description = draft.description;
  if (draft.author.trim() !== original.author) patch.author = draft.author;
  if (draft.sourceUrl.trim() !== original.sourceUrl) patch.sourceUrl = draft.sourceUrl;
  if (draft.originalDownloadUrl.trim() !== original.originalDownloadUrl) {
    patch.originalDownloadUrl = draft.originalDownloadUrl;
  }
  const previewPatch: NonNullable<EditFontPatch['preview']> = {};
  if (draft.previewLatin.trim() !== original.preview.latin) previewPatch.latin = draft.previewLatin;
  if (draft.previewChinese.trim() !== (original.preview.chinese ?? '')) {
    previewPatch.chinese = draft.previewChinese.trim() ? draft.previewChinese : null;
  }
  if (Object.keys(previewPatch).length) patch.preview = previewPatch;

  const licensePatch: NonNullable<EditFontPatch['license']> = {};
  if (draft.licenseName !== original.license.name) licensePatch.name = draft.licenseName;
  if (draft.licenseUrl.trim() !== original.license.url) licensePatch.url = draft.licenseUrl;
  if (draft.licenseEvidence.trim() !== original.license.evidence) licensePatch.evidence = draft.licenseEvidence;
  if (draft.licenseText.trim()) licensePatch.text = draft.licenseText;
  if (draft.copyrightNotice.trim()) licensePatch.copyrightNotice = draft.copyrightNotice;
  if (Object.keys(licensePatch).length) patch.license = licensePatch;

  const variantPatches: NonNullable<EditFontPatch['variants']> = [];
  for (const v of original.variants) {
    const d = draft.variants[v.id];
    if (!d) continue;
    const item: { id: string; newId?: string; weight?: number } = { id: v.id };
    if (d.newId.trim() && d.newId.trim() !== v.id) item.newId = d.newId.trim();
    if (v.variable && d.weight !== v.weight) item.weight = d.weight;
    if (item.newId || item.weight !== undefined) variantPatches.push(item);
  }
  if (variantPatches.length) patch.variants = variantPatches;
  return patch;
}

export function FontEditPage() {
  const { id = '' } = useParams();
  const auth = useAuth();
  const runner = useCommitRunner();
  const [state, setState] = useState<FreshRepoState | null>(null);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [deleteVariantId, setDeleteVariantId] = useState<string | null>(null);
  const [planning, setPlanning] = useState(false);

  const [addFile, setAddFile] = useState<File | null>(null);
  const [addVariantId, setAddVariantId] = useState('');
  const [addWeight, setAddWeight] = useState('');
  const [fileInputKey, setFileInputKey] = useState(0);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const fresh = await loadFreshRepoState();
      const font = fresh.manifest.fonts.find((f) => f.id === id);
      setState(fresh);
      if (!font) {
        setLoadError(`字体不存在：${id}`);
        setDraft(null);
      } else {
        setLoadError(null);
        setDraft(draftFrom(font));
      }
    } catch (e) {
      if (e instanceof AuthExpiredError) {
        auth.handleAuthExpired();
        setLoadError('授权已失效，请重新登录');
      } else {
        setLoadError(errorMessage(e));
      }
    } finally {
      setLoading(false);
    }
  }, [auth, id]);

  useEffect(() => {
    void load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id]);

  const font = state?.manifest.fonts.find((f) => f.id === id) ?? null;

  const handleError = (e: unknown) => {
    if (e instanceof AuthExpiredError) {
      auth.handleAuthExpired();
    } else if (e instanceof OperationError) {
      runner.setError(e.message);
    } else {
      runner.setError(errorMessage(e));
    }
  };

  const setField = <K extends keyof Draft>(key: K, value: Draft[K]) => {
    setDraft((prev) => (prev ? { ...prev, [key]: value } : prev));
  };

  const licenseChanged = Boolean(font && draft && draft.licenseName !== font.license.name);
  const licenseTextRequired = licenseChanged;
  const licenseMarkers = draft && isKnownLicense(draft.licenseName) ? LICENSE_MARKERS[draft.licenseName] : [];

  const saveInfo = async () => {
    if (!font || !draft) return;
    runner.reset();
    setNotice(null);
    const patch = buildPatch(font, draft);
    if (Object.keys(patch).length === 0) {
      setNotice('没有任何修改，无需提交');
      return;
    }
    if (licenseTextRequired && !draft.licenseText.trim()) {
      runner.setError('更换许可证类型时必须提供新的许可证原文');
      return;
    }
    try {
      const fresh = await loadFreshRepoState();
      const plan = await planEditFont(makeOpContext(fresh), id, patch);
      const res = await runner.run(plan, '编辑字体信息');
      if (res) {
        await load();
        setNotice('字体信息已更新并提交');
      }
    } catch (e) {
      handleError(e);
    }
  };

  const replaceFile = async (variantId: string, file: File | undefined, input: HTMLInputElement) => {
    if (!file) return;
    runner.reset();
    setNotice(null);
    try {
      const upload = await inspectFontFile(file);
      const fresh = await loadFreshRepoState();
      const plan = await planReplaceVariant(makeOpContext(fresh), {
        fontId: id,
        variantId,
        filename: upload.filename,
        bytes: upload.bytes,
        parsed: upload.parsed,
      });
      const res = await runner.run(plan, `替换字体文件 ${variantId}`);
      if (res) {
        // 字体文件已被替换，清理该字体在本浏览器中的预览缓存。
        invalidateFontFaces(id);
        await load();
        setNotice(`变体 ${variantId} 的字体文件已替换并提交`);
      }
    } catch (e) {
      handleError(e);
    } finally {
      input.value = '';
    }
  };

  const confirmDeleteVariant = async () => {
    if (!deleteVariantId) return;
    setPlanning(true);
    runner.reset();
    try {
      const fresh = await loadFreshRepoState();
      const plan = await planDeleteVariant(makeOpContext(fresh), id, deleteVariantId);
      const res = await runner.run(plan, `删除变体 ${deleteVariantId}`);
      if (res) {
        // 管理后台删除变体后，清理该变体在本浏览器中的预览缓存。
        invalidateVariantFace(id, deleteVariantId);
        setDeleteVariantId(null);
        await load();
        setNotice('变体已删除并提交');
      }
    } catch (e) {
      handleError(e);
      setDeleteVariantId(null);
    } finally {
      setPlanning(false);
    }
  };

  const addVariant = async () => {
    if (!addFile) {
      runner.setError('请先选择要新增的字体文件');
      return;
    }
    runner.reset();
    setNotice(null);
    try {
      const upload = await inspectFontFile(addFile);
      const fresh = await loadFreshRepoState();
      const plan = await planAddVariant(makeOpContext(fresh), {
        fontId: id,
        filename: upload.filename,
        bytes: upload.bytes,
        parsed: upload.parsed,
        variantId: addVariantId.trim() || undefined,
        targetWeight: addWeight.trim() ? Number(addWeight) : undefined,
      });
      const res = await runner.run(plan, `新增字重 ${addVariantId.trim() || upload.filename}`);
      if (res) {
        setAddFile(null);
        setAddVariantId('');
        setAddWeight('');
        setFileInputKey((k) => k + 1);
        await load();
        setNotice('新字重已添加并提交');
      }
    } catch (e) {
      handleError(e);
    }
  };

  const deleteTarget = useMemo(
    () => (font && deleteVariantId ? font.variants.find((v) => v.id === deleteVariantId) ?? null : null),
    [font, deleteVariantId],
  );

  const busy = runner.busy || planning;

  if (loading && !draft) {
    return <div className="loading-block"><span className="spinner" />正在读取字体信息…</div>;
  }
  if (loadError && !font) {
    return (
      <>
        <div className="error-banner">{loadError}</div>
        <Link to="/admin/fonts" className="btn" style={{ marginTop: 14 }}>返回字体管理</Link>
      </>
    );
  }
  if (!font || !draft) return null;

  return (
    <>
      <div className="breadcrumb" style={{ marginBottom: 14 }}>
        <Link to="/admin/fonts">字体管理</Link>
        <span>/</span>
        <span>{font.displayName}</span>
        <span>·</span>
        <span className="hash">{font.id}</span>
        <button type="button" className="btn btn-sm btn-ghost" onClick={() => void load()} disabled={busy}>重新读取</button>
      </div>

      {runner.result && <CommitResultBanner result={runner.result} />}
      {runner.error && <div className="error-banner" style={{ marginBottom: 14 }}>{runner.error}</div>}
      {notice && <div className="ok-banner" style={{ marginBottom: 14 }}>{notice}</div>}
      {runner.busy && <div className="info-banner" style={{ marginBottom: 14 }}><span className="spinner" />{runner.progress || '正在提交…'}</div>}

      <section className="panel">
        <div className="panel-title">基本信息</div>
        <div className="field-row">
          <div className="field">
            <label className="field-label" htmlFor="edit-display-name">展示名称</label>
            <input id="edit-display-name" className="field-input" value={draft.displayName} onChange={(e) => setField('displayName', e.target.value)} />
          </div>
          <div className="field">
            <label className="field-label" htmlFor="edit-family">字体家族英文名</label>
            <input id="edit-family" className="field-input" value={draft.family} onChange={(e) => setField('family', e.target.value)} />
          </div>
        </div>
        <div className="field-row">
          <div className="field">
            <label className="field-label" htmlFor="edit-category">字体分类</label>
            <select
              id="edit-category"
              className="field-select"
              value={draft.category}
              onChange={(e) => setField('category', e.target.value as Category)}
            >
              {CATEGORIES.map((cat) => (
                <option key={cat} value={cat}>{CATEGORY_LABELS[cat]}（{cat}）</option>
              ))}
            </select>
            <div className="field-hint">
              修改分类会把该家族的全部字体文件移动到新的分类目录，并同步更新 manifest 中的文件路径与下载地址（文件内容不变）。
            </div>
          </div>
          <div className="field">
            <label className="field-label" htmlFor="edit-author">作者 / 版权持有人</label>
            <input id="edit-author" className="field-input" value={draft.author} onChange={(e) => setField('author', e.target.value)} />
          </div>
        </div>
        <div className="field">
          <label className="field-label" htmlFor="edit-description">简介</label>
          <textarea id="edit-description" className="field-textarea" rows={3} value={draft.description} onChange={(e) => setField('description', e.target.value)} />
        </div>
        <div className="field-row">
          <div className="field">
            <label className="field-label" htmlFor="edit-source">官方项目地址</label>
            <input id="edit-source" className="field-input" value={draft.sourceUrl} onChange={(e) => setField('sourceUrl', e.target.value)} />
          </div>
          <div className="field">
            <label className="field-label" htmlFor="edit-original">原始下载地址 / 发布页</label>
            <input id="edit-original" className="field-input" value={draft.originalDownloadUrl} onChange={(e) => setField('originalDownloadUrl', e.target.value)} />
          </div>
        </div>
        <div className="field-row">
          <div className="field">
            <label className="field-label" htmlFor="edit-preview-latin">拉丁预览文字（同时用于字符覆盖校验）</label>
            <input id="edit-preview-latin" className="field-input" value={draft.previewLatin} onChange={(e) => setField('previewLatin', e.target.value)} />
          </div>
          <div className="field">
            <label className="field-label" htmlFor="edit-preview-chinese">中文预览文字（留空表示不设置）</label>
            <input id="edit-preview-chinese" className="field-input" value={draft.previewChinese} onChange={(e) => setField('previewChinese', e.target.value)} />
            <div className="field-hint">预览文字中的每个字符都必须被该家族所有字体文件覆盖，否则提交前校验会失败。</div>
          </div>
        </div>
      </section>

      <section className="panel">
        <div className="panel-title">许可证信息</div>
        <div className="field-row">
          <div className="field">
            <label className="field-label" htmlFor="edit-license-name">许可证类型</label>
            <select
              id="edit-license-name"
              className="field-select"
              value={draft.licenseName}
              onChange={(e) => {
                const name = e.target.value as LicenseName;
                setDraft((prev) => (prev ? { ...prev, licenseName: name, licenseUrl: LICENSE_URLS[name] ?? prev.licenseUrl } : prev));
              }}
            >
              {!isKnownLicense(draft.licenseName) && (
                <option value={draft.licenseName}>{draft.licenseName}（自定义 / 当前）</option>
              )}
              <option value="OFL-1.1">OFL-1.1（SIL Open Font License 1.1）</option>
              <option value="IPA-1.0">IPA-1.0（IPA Font License 1.0）</option>
            </select>
          </div>
          <div className="field">
            <label className="field-label" htmlFor="edit-license-url">许可证说明地址</label>
            <input id="edit-license-url" className="field-input" value={draft.licenseUrl} onChange={(e) => setField('licenseUrl', e.target.value)} />
          </div>
        </div>
        <div className="field">
          <label className="field-label" htmlFor="edit-license-evidence">收录依据 / 再分发授权说明</label>
          <textarea id="edit-license-evidence" className="field-textarea" rows={3} value={draft.licenseEvidence} onChange={(e) => setField('licenseEvidence', e.target.value)} />
        </div>
        <div className="field-row">
          <div className="field">
            <label className="field-label" htmlFor="edit-license-copyright">copyrightNotice（留空保持不变）</label>
            <input id="edit-license-copyright" className="field-input" value={draft.copyrightNotice} onChange={(e) => setField('copyrightNotice', e.target.value)} placeholder="licenses.json 中的版权声明首行" />
          </div>
          <div className="field">
            <label className="field-label" htmlFor="edit-license-file">当前许可证文件</label>
            <input id="edit-license-file" className="field-input" value={font.license.file} readOnly />
          </div>
        </div>
        <div className="field" style={{ marginBottom: 0 }}>
          <label className="field-label" htmlFor="edit-license-text">
            许可证原文{licenseTextRequired ? '（更换许可证类型时必填）' : '（留空表示不替换）'}
          </label>
          <textarea
            id="edit-license-text"
            className="field-textarea"
            rows={4}
            value={draft.licenseText}
            onChange={(e) => setField('licenseText', e.target.value)}
            placeholder={
              licenseMarkers.length
                ? `粘贴官方许可证原文，需包含关键文本：${licenseMarkers.join(' / ')}`
                : '粘贴许可证/版权原文（自定义许可证没有固定关键文本要求）'
            }
          />
          <div className="field-hint">
            {licenseMarkers.length
              ? `许可证原文必须包含 ${licenseMarkers.map((m) => `“${m}”`).join(' 与 ')}；若内容与已有许可证完全一致，会自动复用已有文件路径。`
              : '当前为自定义/私有许可证，不要求包含固定关键文本；若更换许可证类型，仍需提供新的许可证原文。'}
          </div>
        </div>

        <div className="wizard-footer" style={{ alignItems: 'center' }}>
          <span className="field-hint" style={{ marginTop: 0 }}>
            保存会重新执行完整校验，并把 manifest.json、licenses/licenses.json、CHANGELOG.md 放在同一个 Commit 中提交。
          </span>
          <button type="button" className="btn btn-primary" onClick={() => void saveInfo()} disabled={busy}>
            {runner.busy ? '提交中…' : '保存字体信息'}
          </button>
        </div>
      </section>

      <section className="panel">
        <div className="panel-title">
          <span>字体文件与变体（{font.variants.length}）</span>
          <span style={{ fontSize: 12.5, fontWeight: 400, color: 'var(--ink-3)' }}>
            家族 ID 与文件路径由分类 + 字体 ID + 文件名决定
          </span>
        </div>
        <div className="file-list">
          {font.variants.map((v) => {
            const d = draft.variants[v.id] ?? { newId: v.id, weight: v.weight };
            const wght = v.axes?.find((a) => a.tag === 'wght');
            return (
              <div key={v.id} className="file-item" style={{ alignItems: 'flex-start' }}>
                <div style={{ flex: '1 1 320px', minWidth: 0 }}>
                  <div className="name">{variantLabel(v)}</div>
                  <div className="hash" style={{ marginTop: 2 }}>{v.file}</div>
                  <div className="meta">
                    {v.format.toUpperCase()} · {formatBytes(v.size)} · 字重 {v.variable ? `可变 ${formatWeightRange(v)}（目标 ${v.weight}，默认 ${v.defaultWeight}）` : v.weight}
                    {' · '}SHA-256 {v.sha256.slice(0, 16)}…
                  </div>
                  <div className="field-row" style={{ marginTop: 10 }}>
                    <div>
                      <label className="field-label" htmlFor={`vid-${v.id}`}>变体 ID</label>
                      <input
                        id={`vid-${v.id}`}
                        className="field-input"
                        value={d.newId}
                        onChange={(e) =>
                          setDraft((prev) =>
                            prev
                              ? { ...prev, variants: { ...prev.variants, [v.id]: { ...d, newId: e.target.value } } }
                              : prev,
                          )
                        }
                      />
                    </div>
                    <div>
                      <label className="field-label" htmlFor={`vweight-${v.id}`}>
                        目标字重{v.variable ? '（可变字体，保存信息时生效）' : '（由 OS/2 表决定，不可直接修改）'}
                      </label>
                      <input
                        id={`vweight-${v.id}`}
                        className="field-input"
                        type="number"
                        min={wght?.min ?? 1}
                        max={wght?.max ?? 1000}
                        disabled={!v.variable}
                        value={d.weight}
                        onChange={(e) =>
                          setDraft((prev) =>
                            prev
                              ? {
                                  ...prev,
                                  variants: {
                                    ...prev.variants,
                                    [v.id]: { ...d, weight: Number(e.target.value) || v.weight },
                                  },
                                }
                              : prev,
                          )
                        }
                      />
                    </div>
                  </div>
                </div>
                <div style={{ display: 'flex', flexDirection: 'column', gap: 8, alignItems: 'stretch' }}>
                  <label className="btn btn-sm" style={{ cursor: busy ? 'not-allowed' : 'pointer' }}>
                    替换文件…
                    <input
                      type="file"
                      accept=".ttf,.otf"
                      style={{ display: 'none' }}
                      disabled={busy}
                      onChange={(e: ChangeEvent<HTMLInputElement>) => {
                        const input = e.target;
                        void replaceFile(v.id, input.files?.[0], input);
                      }}
                    />
                  </label>
                  <button
                    type="button"
                    className="btn btn-sm btn-danger-outline"
                    disabled={busy}
                    onClick={() => { runner.reset(); setDeleteVariantId(v.id); }}
                  >
                    删除变体
                  </button>
                </div>
              </div>
            );
          })}
        </div>
      </section>

      <section className="panel">
        <div className="panel-title">新增字重（变体）</div>
        <p className="field-hint" style={{ marginTop: 0, marginBottom: 12 }}>
          为当前字体家族增加一个新的 TTF / OTF 文件。字重、样式、可变轴与字符覆盖会自动从字体文件解析并校验。
          可变字体若家族内已有 <code>regular</code> 变体，请手动指定一个唯一的变体 ID（例如 <code>variable</code>）。
        </p>
        <div className="field-row-3">
          <div className="field">
            <label className="field-label" htmlFor="add-variant-file">字体文件</label>
            <input
              key={fileInputKey}
              id="add-variant-file"
              className="field-input"
              type="file"
              accept=".ttf,.otf"
              onChange={(e) => setAddFile(e.target.files?.[0] ?? null)}
            />
          </div>
          <div className="field">
            <label className="field-label" htmlFor="add-variant-id">变体 ID（可选）</label>
            <input
              id="add-variant-id"
              className="field-input"
              value={addVariantId}
              onChange={(e) => setAddVariantId(e.target.value)}
              placeholder="例如 bold / semibold-italic"
            />
          </div>
          <div className="field">
            <label className="field-label" htmlFor="add-variant-weight">目标字重（可选，可变字体）</label>
            <input
              id="add-variant-weight"
              className="field-input"
              type="number"
              min={1}
              max={1000}
              value={addWeight}
              onChange={(e) => setAddWeight(e.target.value)}
              placeholder="留空自动"
            />
          </div>
        </div>
        <button type="button" className="btn btn-primary" onClick={() => void addVariant()} disabled={busy || !addFile}>
          新增字重并提交
        </button>
      </section>

      <ConfirmDialog
        open={Boolean(deleteTarget)}
        title="删除字体变体"
        confirmLabel="确认删除该变体"
        busy={busy}
        onCancel={() => !busy && setDeleteVariantId(null)}
        onConfirm={() => void confirmDeleteVariant()}
      >
        {deleteTarget && (
          <>
            <div className="error-banner" style={{ marginBottom: 12 }}>
              删除后将从 manifest.json 移除该变体并删除对应字体文件，其他字重保持不变。
            </div>
            <div className="kv-list">
              <div className="row"><span className="k">字体家族</span><span className="v">{font.displayName}（{font.id}）</span></div>
              <div className="row"><span className="k">变体</span><span className="v">{variantLabel(deleteTarget)}（{deleteTarget.id}）</span></div>
              <div className="row"><span className="k">文件路径</span><span className="v"><code>{deleteTarget.file}</code></span></div>
              <div className="row"><span className="k">文件大小</span><span className="v">{formatBytes(deleteTarget.size)}</span></div>
              <div className="row"><span className="k">保留字重</span><span className="v">{font.variants.filter((v) => v.id !== deleteTarget.id).map((v) => weightName(v.weight) + (v.style === 'italic' ? ' Italic' : '')).join('、')}</span></div>
            </div>
          </>
        )}
      </ConfirmDialog>
    </>
  );
}
