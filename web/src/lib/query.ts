import { WINDOW_KEYS, type RepoRow, type Snapshot, type WindowKey } from '../../../shared/types.js';

export type SortKey = 'gain' | 'rel' | 'accel';

export const SORT_KEYS: readonly SortKey[] = ['gain', 'rel', 'accel'];

/** Star 总数分档：四个档位严格互斥且无缝覆盖所有非负整数。 */
export type StarBucket = 'lt1k' | '1k-10k' | '10k-100k' | 'gt100k';

export const STAR_BUCKETS: readonly StarBucket[] = ['lt1k', '1k-10k', '10k-100k', 'gt100k'];

/** 语言筛选里代表「未标注语言」的哨兵值。 */
export const NONE_LANG = '__none__';

export interface ViewState {
  w: WindowKey;
  sort: SortKey;
  lang: string | null;
  q: string;
  onlyNew: boolean;
  date: string | null;
  /** 抽屉选中的仓库 id（URL 深链接 ?repo=<id>），未选中为 null。 */
  repo: number | null;
  /** Star 区间分档，null 表示不限。 */
  stars: StarBucket | null;
  /** 已选中的 topic（规范化：去空白、小写、去重），空数组表示不限。 */
  topics: string[];
}

export const DEFAULT_STATE: ViewState = {
  w: 7,
  sort: 'gain',
  lang: null,
  q: '',
  onlyNew: false,
  date: null,
  repo: null,
  stars: null,
  topics: [],
};

type QueryRecord = Record<string, unknown> | null | undefined;

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const INT_RE = /^\d+$/;
/** 正整数 id：拒绝 0、负数、小数、指数写法与前导零。 */
const REPO_ID_RE = /^[1-9]\d*$/;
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

/** 仓库 id：仅接受正整数字符串且在安全整数范围内，其余一律 null。 */
function parseRepoId(raw: string | null): number | null {
  if (raw === null || !REPO_ID_RE.test(raw)) return null;
  const n = Number(raw);
  return Number.isSafeInteger(n) ? n : null;
}

/**
 * topics 规范化：兼容逗号分隔字符串与字符串数组；每个 token 去首尾空白、转小写、
 * 丢弃空串并去重（保留首次出现顺序）。
 */
export function normalizeTopics(raw: unknown): string[] {
  const tokens: string[] = [];
  const push = (value: string): void => {
    for (const part of value.split(',')) {
      const token = part.trim().toLowerCase();
      if (token !== '' && !tokens.includes(token)) tokens.push(token);
    }
  };
  if (typeof raw === 'string') push(raw);
  else if (Array.isArray(raw)) {
    for (const item of raw) {
      if (typeof item === 'string') push(item);
    }
  }
  return tokens;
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

  const repo = parseRepoId(first(record?.['repo']));

  const rawStars = first(record?.['stars']);
  const stars: StarBucket | null =
    rawStars !== null && (STAR_BUCKETS as readonly string[]).includes(rawStars)
      ? (rawStars as StarBucket)
      : null;

  const topics = normalizeTopics(record?.['topics']);

  return { w, sort, lang, q, onlyNew, date, repo, stars, topics };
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
  if (state.repo !== null) out['repo'] = String(state.repo);
  if (state.stars !== null) out['stars'] = state.stars;
  const topics = normalizeTopics(state.topics);
  if (topics.length > 0) out['topics'] = topics.join(',');
  return out;
}

/**
 * 按 id 解析抽屉行：当前窗口优先，未命中再按 WINDOW_KEYS 顺序跨窗口兜底，
 * 保证分享链接（?repo=<id>）或切换窗口后仍能打开详情。
 */
export function findRepoRow(
  snapshot: Snapshot | null,
  w: WindowKey,
  repoId: number | null,
): RepoRow | null {
  if (snapshot === null || repoId === null) return null;
  const hit = (key: WindowKey): RepoRow | null =>
    snapshot.windows[key].find((row) => row.id === repoId) ?? null;
  const current = hit(w);
  if (current !== null) return current;
  for (const key of WINDOW_KEYS) {
    if (key === w) continue;
    const row = hit(key);
    if (row !== null) return row;
  }
  return null;
}
