import { useEffect, useMemo, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { useCatalog } from '../context/CatalogContext';
import { useVariantFont } from '../lib/useVariantFont';
import { RepoFileDownload } from '../components/RepoFileDownload';
import { CATEGORIES, CATEGORY_LABELS, COVERAGE_GROUPS, COVERAGE_LABELS, type FontEntry } from '../types';
import {
  basename,
  clamp,
  defaultVariant,
  formatBytes,
  formatWeightRange,
  variantLabel,
  variantShortLabel,
} from '../lib/format';

type LangPreset = 'default' | 'chinese' | 'latin' | 'both';

const DEFAULT_CN = '静读，让阅读回归简单。';
const DEFAULT_EN = 'The quick brown fox jumps over the lazy dog.';

function presetText(font: FontEntry, lang: LangPreset): string {
  const cn = font.preview.chinese ?? DEFAULT_CN;
  const en = font.preview.latin ?? DEFAULT_EN;
  switch (lang) {
    case 'chinese':
      return cn;
    case 'latin':
      return en;
    case 'both':
      return `${cn}\n${en}`;
    default:
      return font.category === 'chinese' ? cn : en;
  }
}

export function PreviewPage() {
  const { id } = useParams();
  const navigate = useNavigate();
  const { manifest, loading, error } = useCatalog();

  const font = useMemo(() => {
    if (!manifest) return null;
    return manifest.fonts.find((f) => f.id === id) ?? manifest.fonts[0] ?? null;
  }, [manifest, id]);

  const [variantId, setVariantId] = useState('');
  const [weight, setWeight] = useState(400);
  const [size, setSize] = useState(44);
  const [text, setText] = useState('');
  const [lang, setLang] = useState<LangPreset>('default');

  const fontKey = font?.id ?? '';
  useEffect(() => {
    if (!font) return;
    const dv = defaultVariant(font);
    const wght = dv.axes?.find((a) => a.tag === 'wght');
    setVariantId(dv.id);
    setWeight(wght ? clamp(dv.weight, wght.min, wght.max) : dv.weight);
    setText(presetText(font, 'default'));
    setLang('default');
    // 仅在字体切换时重置
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [fontKey]);

  const selectedVariant = font?.variants.find((v) => v.id === variantId) ?? (font ? defaultVariant(font) : null);
  const { status, family } = useVariantFont(font, selectedVariant, Boolean(font));
  const wghtAxis = selectedVariant?.variable ? selectedVariant.axes?.find((a) => a.tag === 'wght') : undefined;

  const chooseVariant = (nextId: string) => {
    if (!font) return;
    const v = font.variants.find((item) => item.id === nextId);
    if (!v) return;
    setVariantId(v.id);
    const axis = v.variable ? v.axes?.find((a) => a.tag === 'wght') : undefined;
    if (axis) setWeight(clamp(v.weight, axis.min, axis.max));
    else setWeight(v.weight);
  };

  const chooseLang = (next: LangPreset) => {
    if (!font) return;
    setLang(next);
    setText(presetText(font, next));
  };

  const reset = () => {
    if (!font) return;
    setLang('default');
    setText(presetText(font, 'default'));
    setSize(44);
    const dv = defaultVariant(font);
    chooseVariant(dv.id);
  };

  if (!manifest && loading) {
    return <div className="container loading-block"><span className="spinner" />正在加载字体目录…</div>;
  }
  if (error && !manifest) {
    return <div className="container" style={{ paddingTop: 40 }}><div className="error-banner">字体目录加载失败：{error}</div></div>;
  }
  if (!manifest || !font || !selectedVariant) {
    return <div className="container" style={{ paddingTop: 40 }}><div className="empty-state"><strong>暂无可预览的字体</strong></div></div>;
  }

  const effectiveWeight = wghtAxis ? weight : selectedVariant.weight;
  const textStyle = {
    fontFamily: `"${family}", "Songti SC", serif`,
    fontSize: `${size}px`,
    fontWeight: effectiveWeight,
    fontStyle: selectedVariant.style,
    ...(wghtAxis ? { fontVariationSettings: `"wght" ${weight}` } : {}),
  };

  return (
    <div className="container">
      <div className="page-head">
        <div className="breadcrumb">
          <Link to="/admin">管理总览</Link>
          <span>/</span>
          <Link to={`/fonts/${font.id}`}>{font.displayName}</Link>
          <span>/</span>
          <span>在线预览</span>
        </div>
        <h1>在线预览</h1>
        <p>
          输入任意文字，实时使用仓库中的真实字体文件渲染。只加载当前选中的字重文件，不会为了预览下载整个字体家族。
        </p>
      </div>

      <div className="preview-layout" style={{ marginTop: 18 }}>
        <aside className="panel preview-controls">
          <div className="field">
            <label className="field-label" htmlFor="preview-font">选择字体</label>
            <select
              id="preview-font"
              className="field-select"
              value={font.id}
              onChange={(e) => navigate(`/admin/preview/${e.target.value}`)}
            >
              {CATEGORIES.map((cat) => (
                <optgroup key={cat} label={CATEGORY_LABELS[cat]}>
                  {manifest.fonts
                    .filter((f) => f.category === cat)
                    .map((f) => (
                      <option key={f.id} value={f.id}>{f.displayName}</option>
                    ))}
                </optgroup>
              ))}
            </select>
          </div>

          <div className="field">
            <label className="field-label" htmlFor="preview-text">预览文字</label>
            <textarea
              id="preview-text"
              className="field-textarea"
              value={text}
              onChange={(e) => setText(e.target.value)}
              placeholder="输入要预览的文字…"
              rows={4}
            />
            <div className="chip-row" style={{ marginTop: 8 }}>
              <button type="button" className={`chip${lang === 'default' ? ' active' : ''}`} onClick={() => chooseLang('default')}>默认</button>
              <button type="button" className={`chip${lang === 'chinese' ? ' active' : ''}`} onClick={() => chooseLang('chinese')}>中文</button>
              <button type="button" className={`chip${lang === 'latin' ? ' active' : ''}`} onClick={() => chooseLang('latin')}>English</button>
              <button type="button" className={`chip${lang === 'both' ? ' active' : ''}`} onClick={() => chooseLang('both')}>中英混排</button>
            </div>
          </div>

          <div className="field">
            <div className="field-label">语言覆盖能力</div>
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
              {COVERAGE_GROUPS.filter((key) => Boolean(font.coverage?.[key])).map((key) => (
                <span key={key} className="badge">{COVERAGE_LABELS[key]}</span>
              ))}
              {COVERAGE_GROUPS.every((key) => !font.coverage?.[key]) && <span className="field-hint">未完整覆盖预设字符分组</span>}
            </div>
          </div>

          <div className="field">
            <label className="field-label" htmlFor="preview-size">预览字号</label>
            <div className="range-row">
              <input
                id="preview-size"
                type="range"
                min={14}
                max={96}
                step={1}
                value={size}
                onChange={(e) => setSize(Number(e.target.value))}
              />
              <span className="range-value">{size}px</span>
            </div>
          </div>

          <div className="field">
            <span className="field-label">字重与样式</span>
            <div className="chip-row">
              {font.variants.map((v) => (
                <button
                  key={v.id}
                  type="button"
                  className={`chip${v.id === selectedVariant.id ? ' active' : ''}`}
                  onClick={() => chooseVariant(v.id)}
                  title={variantLabel(v)}
                >
                  {variantShortLabel(v)}{v.variable ? ' · 可变' : ''}
                </button>
              ))}
            </div>
          </div>

          {wghtAxis && (
            <div className="field">
              <label className="field-label" htmlFor="preview-weight">
                可变字重 wght（{wghtAxis.min}–{wghtAxis.max}）
              </label>
              <div className="range-row">
                <input
                  id="preview-weight"
                  type="range"
                  min={wghtAxis.min}
                  max={wghtAxis.max}
                  step={1}
                  value={clamp(weight, wghtAxis.min, wghtAxis.max)}
                  onChange={(e) => setWeight(Number(e.target.value))}
                />
                <span className="range-value">{weight}</span>
              </div>
            </div>
          )}

          <button type="button" className="btn btn-block" onClick={reset}>恢复默认预览</button>
        </aside>

        <section>
          <div className="preview-stage">
            {status === 'error' && (
              <div className="error-banner" style={{ marginBottom: 16 }}>
                字体文件加载失败，请检查网络后重试，或
                <RepoFileDownload path={selectedVariant.file} className="btn btn-sm" filename={basename(selectedVariant.file)}> 直接下载字体文件</RepoFileDownload>。
              </div>
            )}
            <div
              className={`preview-text${status === 'loading' ? ' is-loading' : ''}`}
              style={textStyle}
              aria-live="polite"
            >
              {text || ' '}
            </div>
            <div className="preview-meta">
              <span>
                {status === 'loading'
                  ? `正在加载字体文件（${formatBytes(selectedVariant.size)}）…`
                  : status === 'loaded'
                    ? '已加载真实字体文件'
                    : '等待加载字体文件'}
              </span>
              <span>当前变体：{variantLabel(selectedVariant)}</span>
              <span>实际字重：{effectiveWeight}</span>
              <span>文件：{basename(selectedVariant.file)}（{formatBytes(selectedVariant.size)}）</span>
              {selectedVariant.variable && <span>可变轴：{selectedVariant.axes?.map((a) => `${a.tag} ${a.min}–${a.max}`).join('，')}</span>}
              {!selectedVariant.variable && <span>格式：{selectedVariant.format.toUpperCase()}</span>}
              <span>字号：{size}px</span>
              {selectedVariant.variable && wghtAxis && <span>wght：{formatWeightRange(selectedVariant)}</span>}
            </div>
          </div>

          <div className="panel" style={{ marginTop: 18 }}>
            <div className="panel-title">使用提示</div>
            <ul style={{ margin: 0, paddingLeft: 20, color: 'var(--ink-2)', fontSize: 13.5, lineHeight: 1.9 }}>
              <li>中文大字体文件体积约 7–34 MiB，首次加载需要几秒，之后会由浏览器缓存。</li>
              <li>可变字体只需加载一个文件，拖动 wght 滑块即可查看任意字重；静态字体请切换变体。</li>
              <li>列表与预览都只加载当前需要的文件，不会一次性下载整个字体家族。</li>
              <li>想要正式下载？前往 <Link to={`/fonts/${font.id}`}>{font.displayName} 详情页</Link> 获取全部字重与校验值。</li>
            </ul>
          </div>
        </section>
      </div>
    </div>
  );
}
