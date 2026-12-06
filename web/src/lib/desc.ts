import type { RepoMeta } from '../../../shared/types.js';

export type DescLocale = 'zh-CN' | 'en';

/**
 * 展示用描述：中文界面优先取中文映射，缺失或空白时回落 GitHub 原文；
 * 英文界面始终用原文。meta 缺失返回 null。
 */
export function descriptionOf(
  meta: RepoMeta | null,
  locale: DescLocale,
  map: Readonly<Record<string, string>>,
): string | null {
  if (meta === null) return null;
  if (locale === 'zh-CN') {
    const zh = map[meta.name];
    if (typeof zh === 'string' && zh.trim() !== '') return zh;
  }
  return meta.description;
}
