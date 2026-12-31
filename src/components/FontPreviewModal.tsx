import { useEffect, useMemo, useState } from 'react';
import { Modal } from './Modal';
import type { FontEntry } from '../types';
import { categoryLabel, defaultVariant, formatBytes, variantLabel } from '../lib/format';
import { fontFamilyName, loadVariantFace } from '../lib/fontLoader';
import type { FontStatus } from '../lib/useVariantFont';

const DEFAULT_CN = '静读，让阅读回归简单。';
const DEFAULT_EN = 'The quick brown fox jumps over the lazy dog.';

type PreviewLang = 'chinese' | 'english';

/** 中文字体直接展示中文、英文字体直接展示英文；等宽字体返回 null，由用户选择展示中文还是英文。 */
function initialLang(category: FontEntry['category']): PreviewLang | null {
  if (category === 'chinese') return 'chinese';
  if (category === 'english') return 'english';
  return null;
}

/**
 * 字体管理页的快速预览弹窗：
 * - 使用该字体的默认字重渲染样例文字；
 * - 优先读取浏览器本地字体缓存（IndexedDB），命中直接展示；未命中显示“正在加载字体…”并在线加载后缓存；
 * - 中文字体展示中文样例、英文字体展示英文样例，等宽字体先提示选择中文或 English。
 */
export function FontPreviewModal({ font, onClose }: { font: FontEntry; onClose: () => void }) {
  const variant = useMemo(() => defaultVariant(font), [font]);
  const family = fontFamilyName(font.id);
  const [lang, setLang] = useState<PreviewLang | null>(() => initialLang(font.category));
  const [status, setStatus] = useState<FontStatus>('loading');
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    setLang(initialLang(font.category));
  }, [font.id, font.category]);

  useEffect(() => {
    let cancelled = false;
    setStatus('loading');
    // 优先读取 IndexedDB 中的字体缓存，命中时不再请求 GitHub；未命中则在线加载并写入缓存。
    loadVariantFace(font, variant)
      .then(() => {
        if (!cancelled) setStatus('loaded');
      })
      .catch(() => {
        if (!cancelled) setStatus('error');
      });
    return () => {
      cancelled = true;
    };
  }, [font, variant, attempt]);

  const cnText = font.preview.chinese?.trim() || DEFAULT_CN;
  const enText = font.preview.latin?.trim() || DEFAULT_EN;
  const sampleText = lang === 'chinese' ? cnText : enText;

  return (
    <Modal open title={`字体预览 · ${font.displayName}`} onClose={onClose}>
      <div className="preview-modal-head">
        <span className={`badge badge-${font.category}`}>{categoryLabel(font.category)}</span>
        <span className="preview-modal-meta">
          {font.family} · {variantLabel(variant)} · {formatBytes(variant.size)}
        </span>
      </div>

      {font.category === 'mono' && !lang ? (
        <div className="preview-modal-choice">
          <p>这是等宽字体，不确定中英文展示效果，请选择预览语言：</p>
          <div className="preview-lang-buttons">
            <button type="button" className="btn btn-primary" onClick={() => setLang('chinese')}>
              中文预览
            </button>
            <button type="button" className="btn" onClick={() => setLang('english')}>
              English 预览
            </button>
          </div>
        </div>
      ) : (
        <>
          <div className="preview-modal-sample">
            <div
              className={`preview-modal-text${status === 'loading' ? ' is-loading' : ''}`}
              style={status === 'loaded' ? { fontFamily: `"${family}", serif`, fontWeight: variant.weight } : undefined}
              aria-live="polite"
            >
              {sampleText}
            </div>
          </div>
          <div className="preview-modal-hint">
            {status === 'loading' && '正在加载字体…'}
            {status === 'loaded' && '已使用真实字体文件渲染（加载过的字体会缓存到浏览器，下次直接展示）'}
            {status === 'error' && (
              <>
                字体加载失败，请检查网络后重试。
                <button type="button" className="btn btn-sm" style={{ marginLeft: 8 }} onClick={() => setAttempt((n) => n + 1)}>
                  重试
                </button>
              </>
            )}
            {font.category === 'mono' && (
              <button
                type="button"
                className="btn btn-sm"
                style={{ marginLeft: 10 }}
                onClick={() => setLang(lang === 'chinese' ? 'english' : 'chinese')}
              >
                切换为{lang === 'chinese' ? ' English ' : '中文'}预览
              </button>
            )}
          </div>
        </>
      )}
    </Modal>
  );
}
