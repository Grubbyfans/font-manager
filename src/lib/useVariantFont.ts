import { useEffect, useState } from 'react';
import type { FontEntry, Variant } from '../types';
import { fontFamilyName, loadVariantFace } from '../lib/fontLoader';

export type FontStatus = 'idle' | 'loading' | 'loaded' | 'error';

/** 在组件中按需加载某个字体变体，返回加载状态与 CSS font-family 名。 */
export function useVariantFont(
  font: FontEntry | null | undefined,
  variant: Variant | null | undefined,
  enabled = true,
): { status: FontStatus; family: string } {
  const [status, setStatus] = useState<FontStatus>('idle');
  const family = font ? fontFamilyName(font.id) : '';

  useEffect(() => {
    if (!enabled || !font || !variant) {
      setStatus('idle');
      return;
    }
    let cancelled = false;
    setStatus('loading');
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
  }, [enabled, font, variant]);

  return { status, family };
}
