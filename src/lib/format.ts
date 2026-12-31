import {
  CATEGORY_LABELS,
  COVERAGE_GROUPS,
  COVERAGE_LABELS,
  WEIGHT_NAMES,
  type Category,
  type Coverage,
  type CoverageGroupKey,
  type FontEntry,
  type Variant,
} from '../types';

export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  if (bytes < 1024) return `${bytes} B`;
  const units = ['KiB', 'MiB', 'GiB'];
  let value = bytes;
  let unit = -1;
  do {
    value /= 1024;
    unit += 1;
  } while (value >= 1024 && unit < units.length - 1);
  return `${value.toFixed(value >= 100 ? 0 : 1)} ${units[unit]}`;
}

export function formatDate(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

export function categoryLabel(category: Category): string {
  return CATEGORY_LABELS[category] ?? category;
}

export function weightName(weight: number): string {
  return WEIGHT_NAMES[weight] ?? String(weight);
}

/** 变体的人类可读名称，例如 Bold Italic / 可变 Regular。 */
export function variantLabel(variant: Variant): string {
  const base = weightName(variant.weight);
  if (variant.variable) {
    const wght = variant.axes?.find((a) => a.tag === 'wght');
    const range = wght ? `（wght ${wght.min}–${wght.max}）` : '';
    return `可变 ${base}${variant.style === 'italic' ? ' Italic' : ''}${range}`;
  }
  return variant.style === 'italic' ? `${base} Italic` : base;
}

export function variantShortLabel(variant: Variant): string {
  if (variant.variable) return '可变';
  return variant.style === 'italic' ? `${weightName(variant.weight)} Italic` : weightName(variant.weight);
}

export function totalSize(font: FontEntry): number {
  return font.variants.reduce((sum, v) => sum + v.size, 0);
}

export function weightSummary(font: FontEntry): string {
  const weights = Array.from(new Set(font.variants.map((v) => v.weight))).sort((a, b) => a - b);
  const hasVariable = font.variants.some((v) => v.variable);
  const hasItalic = font.variants.some((v) => v.style === 'italic');
  const base = weights.map(weightName).join(' / ');
  return `${hasVariable ? '可变 · ' : ''}${base}${hasItalic ? ' · 含斜体' : ''}`;
}

/** 字体列表 / 卡片使用的默认变体：优先 400 正体，其次任意正体，最后第一个。 */
export function defaultVariant(font: FontEntry): Variant {
  const normal = font.variants.filter((v) => v.style === 'normal');
  return (
    normal.find((v) => v.weight === 400) ??
    normal[0] ??
    font.variants.find((v) => v.weight === 400) ??
    font.variants[0]
  );
}

export function basename(path: string): string {
  const idx = path.lastIndexOf('/');
  return idx >= 0 ? path.slice(idx + 1) : path;
}

export function formatWeightRange(variant: Variant): string {
  const wght = variant.axes?.find((a) => a.tag === 'wght');
  if (!wght) return String(variant.weight);
  return `${wght.min}–${wght.max}`;
}

export function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

export function plural(count: number, unit: string): string {
  return `${count} ${unit}`;
}

/** 返回覆盖能力中为 true 的分组标签，按固定顺序排列。 */
export function coverageLabels(coverage: Coverage | undefined | null): string[] {
  if (!coverage) return [];
  return COVERAGE_GROUPS.filter((key) => Boolean(coverage[key])).map((key) => COVERAGE_LABELS[key]);
}

export function coverageGroups(coverage: Coverage | undefined | null): CoverageGroupKey[] {
  if (!coverage) return [];
  return COVERAGE_GROUPS.filter((key) => Boolean(coverage[key]));
}
