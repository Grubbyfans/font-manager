import { useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { COVERAGE_GROUPS, COVERAGE_LABELS, type FontEntry } from '../types';
import { categoryLabel, defaultVariant, formatBytes, totalSize, weightSummary } from '../lib/format';
import { useVariantFont } from '../lib/useVariantFont';

/**
 * 字体卡片：进入视口附近才加载真实字体文件（@font-face），避免一次加载全部字体。
 */
export function FontCard({ font }: { font: FontEntry }) {
  const holderRef = useRef<HTMLDivElement>(null);
  const [visible, setVisible] = useState(false);
  const variant = defaultVariant(font);
  const { status, family } = useVariantFont(font, variant, visible);
  const sampleText =
    font.category === 'chinese' && font.preview.chinese ? font.preview.chinese : font.preview.latin;

  useEffect(() => {
    const node = holderRef.current;
    if (!node || visible) return;
    if (typeof IntersectionObserver === 'undefined') {
      setVisible(true);
      return;
    }
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((e) => e.isIntersecting)) {
          setVisible(true);
          observer.disconnect();
        }
      },
      { rootMargin: '240px 0px' },
    );
    observer.observe(node);
    return () => observer.disconnect();
  }, [visible]);

  return (
    <Link to={`/fonts/${font.id}`} className="font-card" aria-label={`查看字体 ${font.displayName} 详情`}>
      <div className="font-card-sample" ref={holderRef}>
        <div
          className={`sample-text${status === 'loading' ? ' is-loading' : ''}`}
          style={status === 'loaded' ? { fontFamily: `"${family}", serif`, fontWeight: variant.weight } : undefined}
        >
          {sampleText}
        </div>
        {status === 'loading' && <span className="sample-placeholder">正在加载字体…</span>}
        {status === 'error' && <span className="sample-placeholder">预览加载失败</span>}
      </div>
      <div className="font-card-body">
        <div className="font-card-head">
          <div className="font-card-title">{font.displayName}</div>
          <span className={`badge badge-${font.category}`}>{categoryLabel(font.category)}</span>
        </div>
        <p className="font-card-desc">{font.description}</p>
        <div className="font-card-meta">
          <span>{weightSummary(font)}</span>
          <span>{formatBytes(totalSize(font))}</span>
          <span>{font.license.name}</span>
        </div>
        <div className="font-card-meta" aria-label="语言覆盖能力">
          {COVERAGE_GROUPS.filter((key) => Boolean(font.coverage?.[key])).map((key) => (
            <span key={key} className="badge">{COVERAGE_LABELS[key]}</span>
          ))}
          {COVERAGE_GROUPS.every((key) => !font.coverage?.[key]) && <span className="badge">未完整覆盖预设分组</span>}
        </div>
        <div className="font-card-cta">
          <span>查看详情与下载</span>
          <span aria-hidden="true">→</span>
        </div>
      </div>
    </Link>
  );
}
