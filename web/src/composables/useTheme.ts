import { computed, ref, watch } from 'vue';

export type ThemeMode = 'light' | 'dark' | 'system';
export type ResolvedTheme = 'light' | 'dark';

const STORAGE_KEY = 'theme';
const ORDER: readonly ThemeMode[] = ['system', 'light', 'dark'];

function readMode(): ThemeMode {
  try {
    const saved = localStorage.getItem(STORAGE_KEY);
    if (saved === 'light' || saved === 'dark' || saved === 'system') return saved;
  } catch {
    // 忽略：回退到跟随系统
  }
  return 'system';
}

const mode = ref<ThemeMode>(readMode());

const media =
  typeof window !== 'undefined' && typeof window.matchMedia === 'function'
    ? window.matchMedia('(prefers-color-scheme: dark)')
    : null;

const systemDark = ref(media ? media.matches : false);

if (media) {
  media.addEventListener('change', (event: MediaQueryListEvent) => {
    systemDark.value = event.matches;
  });
}

const resolved = computed<ResolvedTheme>(() => {
  if (mode.value === 'system') return systemDark.value ? 'dark' : 'light';
  return mode.value;
});

watch(
  resolved,
  (value) => {
    if (typeof document !== 'undefined') document.documentElement.dataset['theme'] = value;
  },
  // flush: 'sync' 保证 data-theme 先于任何子组件 watcher 落到 <html>，
  // 否则 StarChart 重建时 getComputedStyle 可能读到旧主题的 CSS 变量。
  { immediate: true, flush: 'sync' },
);

export function useTheme() {
  function setMode(next: ThemeMode): void {
    mode.value = next;
    try {
      localStorage.setItem(STORAGE_KEY, next);
    } catch {
      // 忽略写入失败
    }
  }

  function cycleMode(): void {
    const idx = ORDER.indexOf(mode.value);
    setMode(ORDER[(idx + 1) % ORDER.length] ?? 'system');
  }

  return { mode, resolved, setMode, cycleMode };
}
