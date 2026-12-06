import { WINDOW_KEYS, type RepoRow, type Snapshot, type WindowKey } from '../shared/types.js';
import type { RepoStat } from './types.js';
import { addDays, diffDays, prevWindowGain, windowGain } from './windows.js';

export interface BuildSnapshotInput {
  stats: RepoStat[];
  asOf: string;
  generatedAt: string;
  prev: Snapshot | null;
  topN: number;
  minStartStarsForRel: number;
}

interface RowDraft extends RepoRow {
  /** 加速度：gain - prevGain；prevGain 为 null 时为 null */
  acc: number | null;
  /** createdAt >= addDays(asOf, -w+1) */
  isNew: boolean;
}

interface Scored<T> {
  row: T;
  score: number;
}

/** 按 score 降序取前 topN；平局依次按 stars 降序、id 升序。score 为 null 的行直接排除。 */
function topByScore<T extends { stars: number; id: number }>(
  rows: readonly T[],
  score: (row: T) => number | null,
  topN: number,
): T[] {
  const scored: Scored<T>[] = [];
  for (const row of rows) {
    const s = score(row);
    if (s !== null) scored.push({ row, score: s });
  }
  scored.sort(
    (a, b) => b.score - a.score || b.row.stars - a.row.stars || a.row.id - b.row.id,
  );
  return scored.slice(0, topN).map((s) => s.row);
}

function byGainDesc(a: RepoRow, b: RepoRow): number {
  if (b.gain !== a.gain) return b.gain - a.gain;
  if (b.stars !== a.stars) return b.stars - a.stars;
  return a.id - b.id;
}

function toRow(d: RowDraft): RepoRow {
  return {
    id: d.id,
    name: d.name,
    lang: d.lang,
    stars: d.stars,
    gain: d.gain,
    prevGain: d.prevGain,
    rel: d.rel,
    createdAt: d.createdAt,
    rankDelta: d.rankDelta,
  };
}

/** 绝对增量榜（gain > 0，gain 降序，平局 stars 降序、id 升序），供前端与测试复用。 */
export function absoluteRanking(rows: RepoRow[], topN: number): RepoRow[] {
  return topByScore(
    rows.filter((r) => r.gain > 0),
    (r) => r.gain,
    topN,
  );
}

export function buildSnapshot(input: BuildSnapshotInput): Snapshot {
  const { stats, asOf, generatedAt, prev, topN, minStartStarsForRel } = input;

  const windows: Record<WindowKey, RepoRow[]> = { 7: [], 14: [], 30: [], 90: [], 180: [] };

  for (const w of WINDOW_KEYS) {
    const drafts: RowDraft[] = [];
    for (const s of stats) {
      const gain = windowGain(s.series, asOf, w);
      if (gain <= 0) continue; // gain <= 0 的仓库不进任何榜
      const prevGain = prevWindowGain(s.series, s.coverageStart, asOf, w);
      const startStars = s.stars - gain;
      const rel = startStars >= minStartStarsForRel ? gain / startStars : null;
      const isNew = diffDays(s.createdAt, addDays(asOf, -w + 1)) >= 0;
      drafts.push({
        id: s.id,
        name: s.name,
        lang: s.lang,
        stars: s.stars,
        gain,
        prevGain,
        rel,
        createdAt: s.createdAt,
        rankDelta: null,
        acc: prevGain === null ? null : gain - prevGain,
        isNew,
      });
    }

    const absList = topByScore(drafts, (r) => r.gain, topN);
    const relList = topByScore(drafts, (r) => r.rel, topN);
    const accList = topByScore(drafts, (r) => r.acc, topN);
    const newList = topByScore(
      drafts.filter((r) => r.isNew),
      (r) => r.gain,
      topN,
    );

    const keep = new Set<number>();
    for (const r of [...absList, ...relList, ...accList, ...newList]) keep.add(r.id);

    const todayRank = new Map<number, number>();
    absList.forEach((r, i) => todayRank.set(r.id, i + 1));

    const prevRank = new Map<number, number>();
    if (prev !== null) {
      absoluteRanking(prev.windows[w], topN).forEach((r, i) => prevRank.set(r.id, i + 1));
    }

    windows[w] = drafts
      .filter((d) => keep.has(d.id))
      .sort(byGainDesc)
      .map(toRow)
      .map((row) => {
        const r = todayRank.get(row.id);
        if (r === undefined || prev === null) return row;
        const p = prevRank.get(row.id);
        return { ...row, rankDelta: p === undefined ? 'NEW' : p - r };
      });
  }

  return { asOf, generatedAt, windows };
}
