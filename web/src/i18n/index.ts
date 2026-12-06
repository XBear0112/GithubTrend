import { createI18n } from 'vue-i18n';
import en from './en.js';
import zhCN from './zh-CN.js';

export type Locale = 'zh-CN' | 'en';

const STORAGE_KEY = 'lang';

function detectLocale(): Locale {
  try {
    const saved = localStorage.getItem(STORAGE_KEY);
    if (saved === 'zh-CN' || saved === 'en') return saved;
  } catch {
    // 隐私模式下 localStorage 可能抛错，忽略并回退到浏览器语言
  }
  const nav = typeof navigator === 'undefined' ? '' : (navigator.language ?? '');
  return nav.startsWith('zh') ? 'zh-CN' : 'en';
}

export const i18n = createI18n({
  legacy: false,
  locale: detectLocale(),
  fallbackLocale: 'en',
  messages: { 'zh-CN': zhCN, en },
});

export function currentLocale(): Locale {
  return i18n.global.locale.value === 'en' ? 'en' : 'zh-CN';
}

export function setLocale(locale: Locale): void {
  i18n.global.locale.value = locale;
  try {
    localStorage.setItem(STORAGE_KEY, locale);
  } catch {
    // 忽略写入失败：不影响本次会话内的语言切换
  }
  if (typeof document !== 'undefined') document.documentElement.lang = locale;
}

if (typeof document !== 'undefined') document.documentElement.lang = currentLocale();
