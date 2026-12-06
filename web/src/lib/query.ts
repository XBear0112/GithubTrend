import { WINDOW_KEYS, type WindowKey } from '../../../shared/types.js';

export type SortKey = 'gain' | 'rel' | 'accel';

export const SORT_KEYS: readonly SortKey[] = ['gain', 'rel', 'accel'];

/** 语言筛选里代表「未标注语言」的哨兵值。 */
export const NONE_LANG = '__none__';

export interface ViewState {
  w: WindowKey;
  sort: SortKey;
  lang: string | null;
  q: string;
  onlyNew: boolean;
  date: string | null;
}

export const DEFAULT_STATE: ViewState = {
  w: 7,
  sort: 'gain',
  lang: null,
  q: '',
  onlyNew: false,
  date: null,
};

type QueryRecord = Record<string, unknown> | null | undefined;

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const INT_RE = /^\d+$/;
const TRUE_VALUES: readonly string[] = ['1', 'true', 'yes', 'on'];

/** vue-router 的 query 值可能是 string | string[] | null，取第一个字符串。 */
function first(value: unknown): string | null {
  if (typeof value === 'string') return value;
  if (Array.isArray(value)) {
    for (const item of value) {
      if (typeof item === 'string') return item;
    }
  }
  return null;
}

/** 严格的日历日校验：2026-13-01、2026-02-30 一律非法。 */
export function isValidDate(value: string): boolean {
  if (!DATE_RE.test(value)) return false;
  const y = Number(value.slice(0, 4));
  const m = Number(value.slice(5, 7));
  const d = Number(value.slice(8, 10));
  const dt = new Date(Date.UTC(y, m - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d;
}

/** 非法值一律回退默认，不抛错。 */
export function parseQuery(record: QueryRecord): ViewState {
  const rawW = first(record?.['w']);
  let w: WindowKey = DEFAULT_STATE.w;
  if (rawW !== null && INT_RE.test(rawW)) {
    const n = Number(rawW);
    if ((WINDOW_KEYS as readonly number[]).includes(n)) w = n as WindowKey;
  }

  const rawSort = first(record?.['sort']);
  const sort: SortKey =
    rawSort !== null && (SORT_KEYS as readonly string[]).includes(rawSort)
      ? (rawSort as SortKey)
      : DEFAULT_STATE.sort;

  const rawLang = first(record?.['lang']);
  const lang = rawLang !== null && rawLang !== '' ? rawLang : null;

  const rawQ = first(record?.['q']);
  const q = rawQ === null ? '' : rawQ.trim();

  const rawNew = first(record?.['new']);
  const onlyNew = rawNew !== null && TRUE_VALUES.includes(rawNew.toLowerCase());

  const rawDate = first(record?.['date']);
  const date = rawDate !== null && isValidDate(rawDate) ? rawDate : null;

  return { w, sort, lang, q, onlyNew, date };
}

/** 仅输出与默认值不同的键，保持 URL 干净。 */
export function toQuery(state: ViewState): Record<string, string> {
  const out: Record<string, string> = {};
  if (state.w !== DEFAULT_STATE.w) out['w'] = String(state.w);
  if (state.sort !== DEFAULT_STATE.sort) out['sort'] = state.sort;
  if (state.lang !== null) out['lang'] = state.lang;
  if (state.q !== '') out['q'] = state.q;
  if (state.onlyNew) out['new'] = '1';
  if (state.date !== null) out['date'] = state.date;
  return out;
}
