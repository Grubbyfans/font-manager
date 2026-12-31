import { useCallback, useEffect, useMemo, useRef, useState, type ChangeEvent, type DragEvent } from 'react';
import { Link } from 'react-router-dom';
import { MAX_UPLOAD_MB, REPO_FULL_NAME } from '../../config';
import { useAuth } from '../../context/AuthContext';
import { errorMessage, loadFreshRepoState, makeOpContext } from '../../lib/adminState';
import { planAddFont, type AddFontDraft } from '../../lib/ops';
import { buildAddFontDraft, recognizeFiles, type RecognizedFamily, type RecognizedVariant } from '../../lib/uploadRecognition';
import { useCommitRunner } from '../../lib/useCommitRunner';
import { putCachedFontBytes } from '../../lib/fontCache';
import { CATEGORIES, CATEGORY_LABELS, type Category } from '../../types';
import { formatBytes } from '../../lib/format';

interface PreviewFace {
  family: string;
  url: string;
}

function confirmDraft(draft: AddFontDraft, existingIds: Set<string>, existingPaths: Set<string>): string[] {
  const errors: string[] = [];
  if (!draft.id.trim()) errors.push('字体 ID 不能为空');
  if (existingIds.has(draft.id)) errors.push(`字体 ID 已存在：${draft.id}`);
  if (!draft.family.trim()) errors.push('字体家族名称不能为空');
  if (!draft.displayName.trim()) errors.push('字体名称不能为空');
  if (!draft.author.trim()) errors.push('作者不能为空');
  if (!draft.description.trim()) errors.push('描述不能为空');
  if (!draft.license.name.trim()) errors.push('许可证名称不能为空');
  if (!draft.license.text.trim()) errors.push('请填写或上传许可证/版权原文');
  const seenFiles = new Set<string>();
  const seenVariants = new Set<string>();
  for (const v of draft.variants) {
    const file = `fonts/${draft.category}/${draft.id}/${v.filename}`;
    if (existingPaths.has(file)) errors.push(`字体文件路径冲突：${file}`);
    if (seenFiles.has(v.filename.toLowerCase())) errors.push(`文件名重复：${v.filename}`);
    seenFiles.add(v.filename.toLowerCase());
    const vid = v.variantId ?? '';
    if (seenVariants.has(vid)) errors.push(`变体 ID 重复：${vid}`);
    seenVariants.add(vid);
  }
  return errors;
}

export function UploadFontsPage() {
  const auth = useAuth();
  const commit = useCommitRunner();
  const [dragOver, setDragOver] = useState(false);
  const [families, setFamilies] = useState<RecognizedFamily[]>([]);
  const [selectedKey, setSelectedKey] = useState<string>('');
  const [recognizeErrors, setRecognizeErrors] = useState<string[]>([]);
  const [recognizing, setRecognizing] = useState(false);
  const [localError, setLocalError] = useState<string | null>(null);
  const [previewText, setPreviewText] = useState('静读字体 The quick brown fox 123');
  const [previewSize, setPreviewSize] = useState(28);
  const [previewWeight, setPreviewWeight] = useState(400);
  const [previewFace, setPreviewFace] = useState<PreviewFace | null>(null);
  const fontInputRef = useRef<HTMLInputElement>(null);
  const licenseInputRef = useRef<HTMLInputElement>(null);
  const faceRef = useRef<PreviewFace | null>(null);

  const selected = useMemo(
    () => families.find((f) => f.key === selectedKey) ?? families[0] ?? null,
    [families, selectedKey],
  );

  useEffect(() => {
    return () => {
      if (faceRef.current) URL.revokeObjectURL(faceRef.current.url);
    };
  }, []);

  // 选中第一个变体生成真实字体预览（仅浏览器内存 Object URL）
  useEffect(() => {
    if (faceRef.current) {
      URL.revokeObjectURL(faceRef.current.url);
      faceRef.current = null;
      setPreviewFace(null);
    }
    const variant = selected?.variants[0];
    if (!variant) return;
    let cancelled = false;
    const url = URL.createObjectURL(new Blob([variant.bytes as unknown as BlobPart]));
    const family = `jd-upload-${variant.sha256.slice(0, 10)}`;
    const face = new FontFace(family, `url("${url}")`);
    face.load()
      .then(() => {
        if (cancelled) return;
        document.fonts.add(face);
        const info = { family, url };
        faceRef.current = info;
        setPreviewFace(info);
        setPreviewWeight(variant.weight);
      })
      .catch(() => {
        URL.revokeObjectURL(url);
      });
    return () => {
      cancelled = true;
      if (faceRef.current?.url === url) {
        URL.revokeObjectURL(url);
        faceRef.current = null;
      }
    };
  }, [selected?.key, selected?.variants[0]?.sha256]);

  const handleFiles = useCallback(async (fontFiles: File[], licenseFiles: File[] = []) => {
    setRecognizing(true);
    setRecognizeErrors([]);
    setLocalError(null);
    try {
      const res = await recognizeFiles(fontFiles, licenseFiles);
      setRecognizeErrors(res.errors);
      if (res.families.length) {
        setFamilies((prev) => {
          const next = [...prev];
          for (const fam of res.families) {
            const idx = next.findIndex((f) => f.key === fam.key);
            if (idx >= 0) next[idx] = fam;
            else next.push(fam);
          }
          return next;
        });
        setSelectedKey(res.families[0].key);
      }
    } catch (e) {
      setLocalError(errorMessage(e));
    } finally {
      setRecognizing(false);
    }
  }, []);

  const onDrop = (e: DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    setDragOver(false);
    if (auth.isPublicRepo) {
      setLocalError(`${REPO_FULL_NAME} 当前为 Public，已禁止上传字体。请先私有化仓库。`);
      return;
    }
    const all = [...e.dataTransfer.files];
    const fontFiles = all.filter((f) => /\.(ttf|otf|ttc)$/i.test(f.name));
    const licenseFiles = all.filter((f) => /\.(txt|md|license|ofl)$/i.test(f.name));
    const ignored = all.length - fontFiles.length - licenseFiles.length;
    if (ignored > 0) setRecognizeErrors([`已忽略 ${ignored} 个非字体/许可证文件`]);
    void handleFiles(fontFiles, licenseFiles);
  };

  const onFontSelect = (e: ChangeEvent<HTMLInputElement>) => {
    const files = [...(e.target.files ?? [])];
    e.target.value = '';
    void handleFiles(files);
  };

  const onLicenseSelect = (e: ChangeEvent<HTMLInputElement>) => {
    const files = [...(e.target.files ?? [])];
    e.target.value = '';
    if (!selected || !files.length) return;
    void (async () => {
      const text = (await Promise.all(files.map((f) => f.text()))).join('\n');
      updateSelected((fam) => ({ ...fam, licenseText: text, licenseSource: 'manual' }));
    })();
  };

  const updateSelected = (updater: (fam: RecognizedFamily) => RecognizedFamily) => {
    setFamilies((prev) => prev.map((f) => (f.key === selected?.key ? updater(f) : f)));
  };

  const updateVariant = (key: string, patch: Partial<RecognizedVariant>) => {
    updateSelected((fam) => ({
      ...fam,
      variants: fam.variants.map((v) => (v.key === key ? { ...v, ...patch } : v)),
    }));
  };

  const onSave = async () => {
    if (!selected) return;
    setLocalError(null);
    commit.reset();
    if (auth.isPublicRepo) {
      setLocalError(`${REPO_FULL_NAME} 当前为 Public，已禁止上传字体和写入数据。请先在 GitHub 将仓库设为 Private。`);
      return;
    }
    try {
      const state = await loadFreshRepoState({ withTree: true });
      const draft = buildAddFontDraft(selected);
      const existingIds = new Set(state.manifest.fonts.map((f) => f.id));
      const existingPaths = new Set(state.manifest.fonts.flatMap((f) => f.variants.map((v) => v.file)));
      const conflicts = confirmDraft(draft, existingIds, existingPaths);
      if (conflicts.length) {
        setLocalError(conflicts.join('；'));
        return;
      }
      const plan = await planAddFont(makeOpContext(state), draft);
      const res = await commit.run(plan, '上传字体');
      // 失败时保留 families 与所有编辑状态，不清空上传文件
      if (res) {
        // 刚上传的字体文件已在浏览器内存中，直接写入 IndexedDB 预览缓存，后续预览无需再从远端拉取。
        const uploadedFont = plan.manifest.fonts.find((f) => f.id === draft.id);
        if (uploadedFont) {
          const bytesBySha = new Map(selected.variants.map((v) => [v.sha256, v.bytes]));
          await Promise.all(
            uploadedFont.variants.map(async (variant) => {
              const bytes = bytesBySha.get(variant.sha256);
              if (bytes) await putCachedFontBytes(uploadedFont.id, variant, bytes);
            }),
          );
        }
        const total = selected.variants.reduce((s, v) => s + v.size, 0);
        setFamilies([]);
        setSelectedKey('');
        setRecognizeErrors([]);
        setSaveSummary({
          name: selected.displayName,
          files: selected.variants.length,
          bytes: total,
          commitSha: res.commit.commitSha,
          commitMessage: plan.commitMessage,
          fontId: selected.suggestedId,
        });
      }
    } catch (e) {
      setLocalError(errorMessage(e));
    }
  };

  const [saveSummary, setSaveSummary] = useState<{
    name: string;
    files: number;
    bytes: number;
    commitSha: string;
    commitMessage: string;
    fontId: string;
  } | null>(null);

  const totalBytes = selected?.variants.reduce((s, v) => s + v.size, 0) ?? 0;

  return (
    <div className="upload-page" style={{ paddingBottom: 84 }}>
      <div className="page-head">
        <h1 style={{ margin: 0 }}>字体上传</h1>
        <p style={{ margin: '6px 0 0', color: 'var(--ink-2)', fontSize: 14 }}>
          将字体文件拖到这里，系统会自动识别字体信息。
        </p>
        <p className="field-hint" style={{ marginTop: 6 }}>
          支持 <b>TTF</b>、<b>OTF</b>；<b>TTC</b> 暂不支持（会明确提示，不会假装成功）。单个文件上限 {MAX_UPLOAD_MB} MiB。
          一次可拖入多个字体文件，同一家族的多个字重会自动归并。
        </p>
      </div>

      {auth.isPublicRepo && (
        <div className="error-banner" style={{ marginBottom: 14 }} role="alert">
          <strong>⚠ {REPO_FULL_NAME} 仍为 Public，上传与写入已禁用</strong>
          <div style={{ marginTop: 4 }}>请先在 GitHub 手动将字体资源仓库改为 Private，然后重新检查可见性，避免字体文件被公开访问。</div>
        </div>
      )}

      {saveSummary && (
        <div className="info-banner" style={{ marginBottom: 14 }} role="status">
          <strong>✓ 上传成功：{saveSummary.name}</strong>
          <div style={{ marginTop: 6 }}>
            上传文件 {saveSummary.files} 个 · 总大小 {formatBytes(saveSummary.bytes)} · Commit{' '}
            <code>{saveSummary.commitSha.slice(0, 12)}</code>（{saveSummary.commitMessage}）
          </div>
          <div style={{ marginTop: 8 }}>
            <Link to={`/fonts/${saveSummary.fontId}`} className="btn btn-sm btn-primary">查看字体详情</Link>
            <button type="button" className="btn btn-sm" style={{ marginLeft: 8 }} onClick={() => setSaveSummary(null)}>继续上传</button>
          </div>
        </div>
      )}

      {recognizeErrors.map((msg, i) => (
        <div className="warn-banner" style={{ marginBottom: 8 }} key={`rec-${i}`}>{msg}</div>
      ))}
      {localError && <div className="error-banner" style={{ marginBottom: 14 }} role="alert">{localError}</div>}
      {commit.error && <div className="error-banner" style={{ marginBottom: 14 }} role="alert">{commit.error}</div>}
      {commit.progress && <div className="info-banner" style={{ marginBottom: 14 }}><span className="spinner" />{commit.progress}</div>}

      <div
        className={`dropzone upload-dropzone${dragOver ? ' is-over' : ''}`}
        onDragOver={(e) => { e.preventDefault(); setDragOver(true); }}
        onDragLeave={() => setDragOver(false)}
        onDrop={onDrop}
        onClick={() => fontInputRef.current?.click()}
        role="button"
        tabIndex={0}
        onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') fontInputRef.current?.click(); }}
      >
        <div className="dropzone-icon" aria-hidden="true">＋</div>
        <strong>{recognizing ? '正在识别字体…' : '拖入字体文件，或点击选择'}</strong>
        <span>支持一次拖入多个 TTF / OTF，也可同时拖入 LICENSE / OFL 文本文件</span>
        <input
          ref={fontInputRef}
          type="file"
          accept=".ttf,.otf,.ttc"
          multiple
          hidden
          onChange={onFontSelect}
        />
      </div>

      {families.length > 0 && selected && (
        <>
          <div className="panel" style={{ marginTop: 16 }}>
            <div className="panel-title">
              <span>字体预览 · {selected.displayName}</span>
              <span style={{ fontSize: 12.5, fontWeight: 400, color: 'var(--ink-3)' }}>
                使用当前选中的字体文件实时预览
              </span>
            </div>
            <div className="preview-controls">
              <input className="field-input" value={previewText}
                onChange={(e) => setPreviewText(e.target.value)} placeholder="输入预览文字" />
              <label>字号 <input type="number" min={12} max={96} value={previewSize}
                onChange={(e) => setPreviewSize(Number(e.target.value) || 28)} /></label>
              <label>字重 <input type="number" min={100} max={900} step={100} value={previewWeight}
                onChange={(e) => setPreviewWeight(Number(e.target.value) || 400)} /></label>
            </div>
            <div className="upload-preview-box" style={{ fontSize: previewSize, fontWeight: previewWeight,
              fontFamily: previewFace ? `"${previewFace.family}", serif` : undefined }}>
              {previewText || ' '}
            </div>
            <div className="field-hint" style={{ marginTop: 6 }}>
              {previewFace ? '正在使用上传的真实字体文件预览' : '正在加载上传字体预览…'}
            </div>
          </div>

          {families.length > 1 && (
            <div className="panel" style={{ marginTop: 16 }}>
              <div className="panel-title">识别到 {families.length} 个字体家族（点击切换编辑）</div>
              <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                {families.map((f) => (
                  <button
                    key={f.key}
                    type="button"
                    className={`btn btn-sm${f.key === selected.key ? ' btn-primary' : ''}`}
                    onClick={() => setSelectedKey(f.key)}
                  >
                    {f.displayName}（{f.variants.length} 个文件）
                  </button>
                ))}
              </div>
            </div>
          )}

          <div className="panel" style={{ marginTop: 16 }}>
            <div className="panel-title">
              <span>编辑字体信息 · {selected.displayName}</span>
              <span style={{ fontSize: 12.5, fontWeight: 400, color: 'var(--ink-3)' }}>
                自动识别结果均可手动修改
              </span>
            </div>

            {selected.warnings.map((w, i) => (
              <div className="warn-banner" style={{ marginBottom: 10 }} key={`w-${i}`}>{w}</div>
            ))}

            <div className="form-grid">
              <div className="field">
                <label className="field-label" htmlFor="up-name">字体名称</label>
                <input id="up-name" className="field-input" value={selected.displayName}
                  onChange={(e) => updateSelected((f) => ({ ...f, displayName: e.target.value }))} />
              </div>
              <div className="field">
                <label className="field-label" htmlFor="up-id">字体 ID</label>
                <input id="up-id" className="field-input" value={selected.suggestedId}
                  onChange={(e) => updateSelected((f) => ({ ...f, suggestedId: e.target.value.toLowerCase() }))} />
              </div>
              <div className="field">
                <label className="field-label" htmlFor="up-family">字体家族（英文名）</label>
                <input id="up-family" className="field-input" value={selected.family}
                  onChange={(e) => updateSelected((f) => ({ ...f, family: e.target.value }))} />
              </div>
              <div className="field">
                <label className="field-label" htmlFor="up-category">分类</label>
                <select id="up-category" className="field-input" value={selected.category}
                  onChange={(e) => updateSelected((f) => ({ ...f, category: e.target.value as Category }))}>
                  {CATEGORIES.map((c) => <option key={c} value={c}>{CATEGORY_LABELS[c]}</option>)}
                </select>
              </div>
              <div className="field">
                <label className="field-label" htmlFor="up-author">作者 / 版权持有人</label>
                <input id="up-author" className="field-input" value={selected.author}
                  onChange={(e) => updateSelected((f) => ({ ...f, author: e.target.value }))} />
              </div>
              <div className="field">
                <label className="field-label" htmlFor="up-official">官方来源（可选，https://）</label>
                <input id="up-official" className="field-input" value={selected.officialSource}
                  placeholder="https://…"
                  onChange={(e) => updateSelected((f) => ({ ...f, officialSource: e.target.value }))} />
              </div>
              <div className="field" style={{ gridColumn: '1 / -1' }}>
                <label className="field-label" htmlFor="up-desc">描述</label>
                <textarea id="up-desc" className="field-input" rows={2} value={selected.description}
                  onChange={(e) => updateSelected((f) => ({ ...f, description: e.target.value }))} />
              </div>
            </div>

            <div className="panel-title" style={{ marginTop: 18 }}>字体文件与变体（{selected.variants.length} 个）</div>
            <div className="table-scroll">
              <table className="variant-table">
                <thead>
                  <tr>
                    <th>原文件</th>
                    <th>建议文件名</th>
                    <th>变体 ID</th>
                    <th>字重</th>
                    <th>样式</th>
                    <th>格式</th>
                    <th>大小 / SHA-256</th>
                  </tr>
                </thead>
                <tbody>
                  {selected.variants.map((v) => (
                    <tr key={v.key}>
                      <td>{v.originalFilename}</td>
                      <td>
                        <input className="field-input" value={v.suggestedFilename}
                          onChange={(e) => updateVariant(v.key, { suggestedFilename: e.target.value })} />
                      </td>
                      <td>
                        <input className="field-input" value={v.variantId}
                          onChange={(e) => updateVariant(v.key, { variantId: e.target.value.toLowerCase() })} />
                      </td>
                      <td>
                        <input type="number" min={1} max={1000} className="field-input" value={v.weight}
                          onChange={(e) => updateVariant(v.key, { weight: Number(e.target.value) || 400 })} />
                      </td>
                      <td>
                        <select className="field-input" value={v.style}
                          onChange={(e) => updateVariant(v.key, { style: e.target.value as 'normal' | 'italic' })}>
                          <option value="normal">正体</option>
                          <option value="italic">斜体</option>
                        </select>
                      </td>
                      <td>{v.format.toUpperCase()}{v.variable ? ' 可变' : ''}</td>
                      <td>
                        <div>{formatBytes(v.size)}</div>
                        <div className="hash" title={v.sha256}>{v.sha256.slice(0, 16)}…</div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            {selected.variants.some((v) => v.variable) && (
              <div className="field-hint" style={{ marginTop: 8 }}>
                检测到可变字体：{selected.variants.filter((v) => v.variable).map((v) => `${v.originalFilename}（${(v.axes ?? []).map((a) => `${a.tag}:${a.min}–${a.max}`).join('，')}）`).join('；')}
              </div>
            )}
            <div className="field-hint" style={{ marginTop: 8 }}>
              字符覆盖：{selected.variants.map((v) => `${v.originalFilename} 映射 ${v.mappedCodePoints} 个码点（CJK ${v.cjkCodePoints}）`).join('；')}
            </div>

            <div className="panel-title" style={{ marginTop: 18 }}>许可证与版权追溯</div>
            <div className="form-grid">
              <div className="field">
                <label className="field-label" htmlFor="up-lic-name">许可证名称</label>
                <input id="up-lic-name" className="field-input" value={selected.licenseName}
                  onChange={(e) => updateSelected((f) => ({ ...f, licenseName: e.target.value }))} />
                <div className="field-hint">可填 OFL-1.1、IPA-1.0 或实际许可证名称 / 「个人私有使用」</div>
              </div>
              <div className="field">
                <label className="field-label" htmlFor="up-lic-author">许可证作者 / 授权方</label>
                <input id="up-lic-author" className="field-input" placeholder="可选"
                  value={selected.licenseAuthor ?? ''}
                  onChange={(e) => updateSelected((f) => ({ ...f, licenseAuthor: e.target.value }))} />
              </div>
              <div className="field" style={{ gridColumn: '1 / -1' }}>
                <label className="field-label" htmlFor="up-copyright">内部版权信息</label>
                <input id="up-copyright" className="field-input" value={selected.copyrightNotice}
                  onChange={(e) => updateSelected((f) => ({ ...f, copyrightNotice: e.target.value }))} />
              </div>
              <div className="field" style={{ gridColumn: '1 / -1' }}>
                <label className="field-label" htmlFor="up-lic-text">许可证原文 / 版权说明</label>
                <textarea id="up-lic-text" className="field-input" rows={5} value={selected.licenseText}
                  onChange={(e) => updateSelected((f) => ({ ...f, licenseText: e.target.value, licenseSource: 'manual' }))} />
                <div style={{ display: 'flex', gap: 8, alignItems: 'center', marginTop: 8 }}>
                  <button type="button" className="btn btn-sm" onClick={() => licenseInputRef.current?.click()}>
                    上传 LICENSE / OFL 文件
                  </button>
                  <input ref={licenseInputRef} type="file" accept=".txt,.md" hidden onChange={onLicenseSelect} />
                  <span className="field-hint">也可在最初拖拽时一并拖入随附许可证文件</span>
                </div>
              </div>
              <div className="field" style={{ gridColumn: '1 / -1' }}>
                <label className="checkbox-row">
                  <input type="checkbox" checked={selected.redistributable}
                    onChange={(e) => updateSelected((f) => ({ ...f, redistributable: e.target.checked }))} />
                  我有明确依据允许公开再分发（仅在确有授权时勾选；个人私有字体请保持不勾选）
                </label>
              </div>
            </div>

          </div>

          <div className="upload-action-bar">
            <span className="field-hint">
              共 {selected.variants.length} 个文件 · {formatBytes(totalBytes)} · 所有文件将在同一个 Commit 中原子提交
            </span>
            <div style={{ display: 'flex', gap: 10 }}>
              <button type="button" className="btn btn-lg btn-ghost" disabled={commit.busy}
                onClick={() => { setFamilies([]); setSelectedKey(''); setLocalError(null); commit.reset(); }}>
                取消
              </button>
              <button type="button" className="btn btn-lg btn-primary" disabled={commit.busy || auth.isPublicRepo}
                onClick={() => void onSave()}>
                {commit.busy ? '正在校验并提交…' : '确认保存'}
              </button>
            </div>
          </div>
        </>
      )}
    </div>
  );
}
