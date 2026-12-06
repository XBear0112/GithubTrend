import type { Blocklist, Candidate, Ledger, PoolState } from './types.js';
import { estDaily } from './ledger.js';
import { diffDays } from './windows.js';

export interface SelectPoolInput {
  candidates: Candidate[];
  trendingIds: Set<number>;
  pool: PoolState;
  ledger: Ledger;
  today: string;
  cap: number;
  blocklist: Blocklist;
  newRepoMaxAgeDays: number;
}

export interface UpdatePoolInput {
  pool: PoolState;
  selected: number[];
  fetchedGain30: Map<number, number>;
  today: string;
  minGain30: number;
  streakDays: number;
}

function ownerOf(fullName: string): string {
  const idx = fullName.indexOf('/');
  return idx === -1 ? fullName : fullName.slice(0, idx);
}

/** 排除 fork / archived / disabled；黑名单按大小写不敏感匹配。 */
export function isEligible(c: Candidate, bl: Blocklist): boolean {
  if (c.fork || c.archived || c.disabled) return false;
  const full = c.name.toLowerCase();
  if (bl.repos.some((r) => r.toLowerCase() === full)) return false;
  const owner = ownerOf(full);
  if (bl.owners.some((o) => o.toLowerCase() === owner)) return false;
  return true;
}

function cmpNullableDesc(a: number | null, b: number | null): number {
  if (a === null && b === null) return 0;
  if (a === null) return 1;
  if (b === null) return -1;
  return b - a;
}

function cmpStarsThenId(a: Candidate, b: Candidate): number {
  if (b.stars !== a.stars) return b.stars - a.stars;
  return a.id - b.id;
}

/** 同一 id 出现多次时取 stars 更大者（仍平局取 name 字典序更小者），保证与输入顺序无关。 */
function dedupeCandidates(list: Candidate[]): Candidate[] {
  const byId = new Map<number, Candidate>();
  for (const c of list) {
    const prev = byId.get(c.id);
    if (prev === undefined) {
      byId.set(c.id, c);
      continue;
    }
    if (c.stars > prev.stars || (c.stars === prev.stars && c.name < prev.name)) byId.set(c.id, c);
  }
  return [...byId.values()];
}

export function selectPool(input: SelectPoolInput): number[] {
  const { candidates, trendingIds, pool, ledger, today, cap, blocklist, newRepoMaxAgeDays } = input;
  if (!Number.isInteger(cap) || cap <= 0) {
    throw new RangeError(`cap must be a positive integer, got ${String(cap)}`);
  }

  const eligible = dedupeCandidates(candidates.filter((c) => isEligible(c, blocklist)));

  const trending = eligible
    .filter((c) => trendingIds.has(c.id))
    .sort(cmpStarsThenId);

  const members = eligible
    .filter((c) => !trendingIds.has(c.id) && pool[String(c.id)] !== undefined)
    .sort((a, b) => {
      const ga = pool[String(a.id)]?.lastGain30 ?? null;
      const gb = pool[String(b.id)]?.lastGain30 ?? null;
      const byGain = cmpNullableDesc(ga, gb);
      return byGain !== 0 ? byGain : cmpStarsThenId(a, b);
    });

  const forced = [...trending, ...members];
  if (forced.length >= cap) return forced.slice(0, cap).map((c) => c.id);

  const forcedIds = new Set(forced.map((c) => c.id));
  const scoreOf = (c: Candidate): number | null => {
    const est = estDaily(ledger, c.id);
    if (est !== null) return est;
    const age = diffDays(today, c.createdAt);
    if (age <= newRepoMaxAgeDays) return c.stars / Math.max(age, 1);
    return null;
  };

  const fillers = eligible
    .filter((c) => !forcedIds.has(c.id))
    .map((c) => ({ c, score: scoreOf(c) }))
    .sort((a, b) => {
      const byScore = cmpNullableDesc(a.score, b.score);
      return byScore !== 0 ? byScore : cmpStarsThenId(a.c, b.c);
    });

  const room = cap - forced.length;
  return [...forced, ...fillers.slice(0, room).map((f) => f.c)].map((c) => c.id);
}

/** 不可变：返回新 PoolState，只包含 selected 中的 id。 */
export function updatePool(input: UpdatePoolInput): PoolState {
  const { pool, selected, fetchedGain30, today, minGain30, streakDays } = input;
  const next: PoolState = {};

  for (const id of selected) {
    const key = String(id);
    const old = pool[key];
    const gain = fetchedGain30.get(id);

    if (gain === undefined) {
      // 抓取失败：保留旧条目；新成员以 lowStreak 0 / lastGain30 null 入池。
      next[key] = old
        ? { addedAt: old.addedAt, lowStreak: old.lowStreak, lastGain30: old.lastGain30 }
        : { addedAt: today, lowStreak: 0, lastGain30: null };
      continue;
    }

    const lowStreak = gain < minGain30 ? (old?.lowStreak ?? 0) + 1 : 0;
    if (lowStreak >= streakDays) continue; // 连续低迷达标 → 淘汰
    next[key] = { addedAt: old?.addedAt ?? today, lowStreak, lastGain30: gain };
  }

  return next;
}
