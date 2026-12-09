import type { RepoMeta, RepoRow, WindowKey } from '../../../shared/types.js';
import { NONE_LANG, normalizeTopics, type StarBucket, type ViewState } from './query.js';

export interface SelectContext {
  asOf: string;
  repos: Record<string, RepoMeta> | null;
  topN: number;
  /** 中文描述映射：关键词同时匹配中文描述；缺省则只匹配原文。 */
  descZh?: Readonly<Record<string, string>>;
}

/**
 * Star 分档判定：四档严格互斥且无缝覆盖所有非负整数。
 * lt1k: <1k；1k-10k: [1k,10k)；10k-100k: [10k,100k)；gt100k: >=100k。
 */
export function matchesStarBucket(stars: number, bucket: StarBucket): boolean {
  if (bucket === 'lt1k') return stars < 1_000;
  if (bucket === '1k-10k') return stars >= 1_000 && stars < 10_000;
  if (bucket === '10k-100k') return stars >= 10_000 && stars < 100_000;
  return stars >= 100_000;
}

export interface TopicCount {
  topic: string;
  count: number;
}

/**
 * 从当前窗口行聚合高频 topic：同一仓库内重复 topic 只计一次；
 * count 降序，count 相同按 topic 字典序升序，截断至 limit 条。
 */
export function topTopics(
  rows: readonly RepoRow[],
  repos: Record<string, RepoMeta> | null,
  limit = 15,
): TopicCount[] {
  if (repos === null || rows.length === 0 || limit <= 0) return [];
  const counts = new Map<string, number>();
  for (const row of rows) {
    const meta = repos[String(row.id)];
    if (meta === undefined) continue;
    const seen = new Set<string>();
    for (const raw of meta.topics) {
      const topic = raw.trim().toLowerCase();
      if (topic === '' || seen.has(topic)) continue;
      seen.add(topic);
      counts.set(topic, (counts.get(topic) ?? 0) + 1);
    }
  }
  return [...counts.entries()]
    .map(([topic, count]) => ({ topic, count }))
    .sort((a, b) => {
      if (b.count !== a.count) return b.count - a.count;
      return a.topic < b.topic ? -1 : 1;
    })
    .slice(0, limit);
}

export interface LangCount {
  lang: string | null;
  count: number;
}

const DAY_MS = 86_400_000;

/** UTC 日历日加减，输出 YYYY-MM-DD。 */
export function shiftDate(date: string, deltaDays: number): string {
  const y = Number(date.slice(0, 4));
  const m = Number(date.slice(5, 7));
  const d = Number(date.slice(8, 10));
  return new Date(Date.UTC(y, m - 1, d) + deltaDays * DAY_MS).toISOString().slice(0, 10);
}

/** 窗口首日 = asOf - w + 1（含 asOf 当天共 w 天）。 */
export function windowStart(asOf: string, w: WindowKey): string {
  return shiftDate(asOf, -(w - 1));
}

export function selectRows(
  rows: readonly RepoRow[],
  state: ViewState,
  ctx: SelectContext,
): RepoRow[] {
  const start = windowStart(ctx.asOf, state.w);
  const tokens = state.q
    .toLowerCase()
    .split(/\s+/)
    .filter((t) => t.length > 0);
  const repos = ctx.repos;
  // 与 state.q 一致做防御性规范化：调用方可能直接传入未规范化的 topics。
  const selectedTopics = normalizeTopics(state.topics);

  const filtered = rows.filter((row) => {
    if (state.onlyNew && row.createdAt < start) return false;

    if (state.stars !== null && !matchesStarBucket(row.stars, state.stars)) return false;

    if (selectedTopics.length > 0) {
      const meta = repos?.[String(row.id)];
      if (meta === undefined) return false;
      const owned = new Set(meta.topics.map((topic) => topic.trim().toLowerCase()));
      for (const topic of selectedTopics) {
        if (!owned.has(topic)) return false;
      }
    }

    if (state.lang !== null) {
      if (state.lang === NONE_LANG) {
        if (row.lang !== null) return false;
      } else if (row.lang !== state.lang) {
        return false;
      }
    }

    if (tokens.length > 0) {
      const meta = repos?.[String(row.id)];
      const zh = meta === undefined ? '' : (ctx.descZh?.[meta.name] ?? '');
      const haystack = [row.name, meta?.description ?? '', zh, ...(meta?.topics ?? [])]
        .join('\u0000')
        .toLowerCase();
      for (const token of tokens) {
        if (!haystack.includes(token)) return false;
      }
    }

    // 排序键缺失的行无法参与该排序，直接过滤掉。
    if (state.sort === 'rel' && row.rel === null) return false;
    if (state.sort === 'accel' && row.prevGain === null) return false;
    return true;
  });

  const sorted = [...filtered].sort((a, b) => {
    const diff =
      state.sort === 'gain'
        ? b.gain - a.gain
        : state.sort === 'rel'
          ? (b.rel ?? 0) - (a.rel ?? 0)
          : b.gain - (b.prevGain ?? 0) - (a.gain - (a.prevGain ?? 0));
    if (diff !== 0) return diff;
    if (b.stars !== a.stars) return b.stars - a.stars;
    return a.id - b.id;
  });

  return sorted.slice(0, Math.max(0, ctx.topN));
}

/** 语言计数：count 降序；count 相同时 lang 字母序，null（未标注）排在最后。 */
export function languages(rows: readonly RepoRow[]): LangCount[] {
  const counts = new Map<string | null, number>();
  for (const row of rows) counts.set(row.lang, (counts.get(row.lang) ?? 0) + 1);
  return [...counts.entries()]
    .map(([lang, count]) => ({ lang, count }))
    .sort((a, b) => {
      if (b.count !== a.count) return b.count - a.count;
      if (a.lang === b.lang) return 0;
      if (a.lang === null) return 1;
      if (b.lang === null) return -1;
      return a.lang < b.lang ? -1 : 1;
    });
}
