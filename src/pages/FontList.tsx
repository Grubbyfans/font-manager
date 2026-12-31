import { useMemo } from 'react';
import { useSearchParams } from 'react-router-dom';
import { useCatalog } from '../context/CatalogContext';
import { FontCard } from '../components/FontCard';
import { CATEGORIES, CATEGORY_LABELS, COVERAGE_GROUPS, COVERAGE_LABELS, type Category, type CoverageGroupKey } from '../types';
import { filterFonts, sortFonts } from '../lib/manifest';

type SortKey = 'default' | 'name' | 'size' | 'variants';

const SORT_LABELS: Record<SortKey, string> = {
  default: '默认排序',
  name: '按名称',
  size: '按体积（大 → 小）',
  variants: '按字重数量',
};

export function FontListPage() {
  const { manifest, stats, loading, error, refresh } = useCatalog();
  const [params, setParams] = useSearchParams();

  const rawCategory = params.get('category') ?? 'all';
  const category = (CATEGORIES as string[]).includes(rawCategory) ? (rawCategory as Category) : 'all';
  const query = params.get('q') ?? '';
  const rawSort = params.get('sort') ?? 'default';
  const sort: SortKey = rawSort in SORT_LABELS ? (rawSort as SortKey) : 'default';
  const coverageKeys = (params.get('coverage') ?? '')
    .split(',')
    .filter((k): k is CoverageGroupKey => (COVERAGE_GROUPS as string[]).includes(k));

  const fonts = useMemo(() => {
    if (!manifest) return [];
    return sortFonts(filterFonts(manifest, { query, category, coverage: coverageKeys }), sort);
  }, [manifest, query, category, sort, coverageKeys.join(',')]);

  const toggleCoverage = (key: CoverageGroupKey) => {
    const next = coverageKeys.includes(key)
      ? coverageKeys.filter((k) => k !== key)
      : [...coverageKeys, key];
    update({ coverage: next.length ? next.join(',') : null });
  };

  const update = (patch: Record<string, string | null>) => {
    const next = new URLSearchParams(params);
    for (const [key, value] of Object.entries(patch)) {
      if (value === null || value === '' || (key === 'category' && value === 'all') || (key === 'sort' && value === 'default')) {
        next.delete(key);
      } else {
        next.set(key, value);
      }
    }
    setParams(next, { replace: true });
  };

  const tabCount = (cat: Category | 'all') => {
    if (!stats) return 0;
    return cat === 'all' ? stats.familyCount : stats.categoryCounts[cat];
  };

  return (
    <div className="container">
      <div className="page-head">
        <div className="breadcrumb">
          <span>首页</span>
          <span>/</span>
          <span>字体库</span>
          {category !== 'all' && (
            <>
              <span>/</span>
              <span>{CATEGORY_LABELS[category]}</span>
            </>
          )}
        </div>
        <h1>{category === 'all' ? '全部字体' : `${CATEGORY_LABELS[category]}字体`}</h1>
        <p>
          {category === 'all'
            ? '浏览仓库中的全部字体家族。卡片上的文字使用真实字体文件渲染，进入视口时才会按需加载。'
            : `当前分类共 ${tabCount(category)} 款字体。分类与字符覆盖能力分离，字体的实际语言覆盖请以字体文件与预览为准。`}
        </p>
      </div>

      <div className="toolbar">
        <div className="tabs" role="tablist" aria-label="字体分类">
          <button type="button" className={category === 'all' ? 'active' : ''} onClick={() => update({ category: null })}>
            全部<span className="tab-count">{tabCount('all')}</span>
          </button>
          {CATEGORIES.map((cat) => (
            <button
              key={cat}
              type="button"
              className={category === cat ? 'active' : ''}
              onClick={() => update({ category: cat })}
            >
              {CATEGORY_LABELS[cat]}<span className="tab-count">{tabCount(cat)}</span>
            </button>
          ))}
        </div>

        <div style={{ display: 'flex', gap: 10, flex: 1, justifyContent: 'flex-end', flexWrap: 'wrap' }}>
          <div className="search-box">
            <span aria-hidden="true">⌕</span>
            <input
              type="search"
              placeholder="搜索字体名称、作者、描述…"
              value={query}
              onChange={(e) => update({ q: e.target.value })}
              aria-label="搜索字体"
            />
          </div>
          <select className="select" value={sort} onChange={(e) => update({ sort: e.target.value })} aria-label="排序方式">
            {Object.entries(SORT_LABELS).map(([key, label]) => (
              <option key={key} value={key}>{label}</option>
            ))}
          </select>
        </div>
      </div>

      <div className="chip-row" style={{ marginBottom: 14 }} role="group" aria-label="按语言覆盖能力筛选">
        <span style={{ fontSize: 13, color: 'var(--ink-3)', alignSelf: 'center' }}>语言覆盖能力：</span>
        {COVERAGE_GROUPS.map((key) => (
          <button
            key={key}
            type="button"
            className={`chip${coverageKeys.includes(key) ? ' active' : ''}`}
            aria-pressed={coverageKeys.includes(key)}
            onClick={() => toggleCoverage(key)}
          >
            {COVERAGE_LABELS[key]}
          </button>
        ))}
        {coverageKeys.length > 0 && (
          <button type="button" className="chip" onClick={() => update({ coverage: null })}>清除覆盖筛选</button>
        )}
      </div>

      {error && (
        <div className="error-banner" style={{ marginBottom: 18 }}>
          字体目录加载失败：{error}
          <button type="button" className="btn btn-sm" style={{ marginLeft: 12 }} onClick={() => void refresh()}>重试</button>
        </div>
      )}

      {!manifest && loading && <div className="loading-block"><span className="spinner" />正在加载字体目录…</div>}

      {manifest && (
        <>
          <p style={{ color: 'var(--ink-3)', fontSize: 13, marginBottom: 14 }}>
            共找到 <b style={{ color: 'var(--ink)' }}>{fonts.length}</b> 款字体
            {query ? `（关键词：${query}）` : ''}
          </p>
          {fonts.length === 0 ? (
            <div className="empty-state">
              <strong>没有找到匹配的字体</strong>
              <div>试试更换关键词，或切换到「全部」分类。</div>
              <button
                type="button"
                className="btn btn-sm"
                style={{ marginTop: 14 }}
                onClick={() => setParams(new URLSearchParams(), { replace: true })}
              >
                清空筛选
              </button>
            </div>
          ) : (
            <div className="font-grid">
              {fonts.map((font) => (
                <FontCard key={font.id} font={font} />
              ))}
            </div>
          )}
        </>
      )}
    </div>
  );
}
