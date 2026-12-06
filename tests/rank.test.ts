import { describe, expect, it } from 'vitest';
import { absoluteRanking, buildSnapshot } from '../collector/rank.js';
import type { DailySeries, RepoStat } from '../collector/types.js';
import type { RepoRow, Snapshot } from '../shared/types.js';

const AS_OF = '2026-12-03';
const GENERATED_AT = '2026-12-03T01:02:03Z';

interface StatOpts {
  stars?: number;
  prevGain7?: number;
  createdAt?: string;
  coverageStart?: string;
}

/** 全部增量集中在 asOf 当天；prevGain7 落在前一个 7 日窗口内的 2026-11-25。 */
function stat(id: number, gain7: number, opts: StatOpts = {}): RepoStat {
  const series: DailySeries = new Map();
  series.set(AS_OF, gain7);
  if (opts.prevGain7 !== undefined) series.set('2026-11-25', opts.prevGain7);
  return {
    id,
    name: `owner/repo-${id}`,
    lang: null,
    stars: opts.stars ?? 1000,
    createdAt: opts.createdAt ?? '2020-01-01',
    series,
    coverageStart: opts.coverageStart ?? '2026-01-01',
  };
}

function build(
  stats: RepoStat[],
  over: { prev?: Snapshot | null; topN?: number; minStartStarsForRel?: number } = {},
): Snapshot {
  return buildSnapshot({
    stats,
    asOf: AS_OF,
    generatedAt: GENERATED_AT,
    prev: over.prev ?? null,
    topN: over.topN ?? 10,
    minStartStarsForRel: over.minStartStarsForRel ?? 100,
  });
}

function prevRow(id: number, gain: number, stars = 1000): RepoRow {
  return {
    id,
    name: `owner/repo-${id}`,
    lang: null,
    stars,
    gain,
    prevGain: null,
    rel: null,
    createdAt: '2020-01-01',
    rankDelta: null,
  };
}

function prevSnapshot(rows7: RepoRow[]): Snapshot {
  return {
    asOf: '2026-12-02',
    generatedAt: '2026-12-02T01:02:03Z',
    windows: { 7: rows7, 14: [], 30: [], 90: [], 180: [] },
  };
}

describe('buildSnapshot 基础', () => {
  it('输出 asOf / generatedAt 与五个窗口', () => {
    const snap = build([stat(1, 10)]);
    expect(snap.asOf).toBe(AS_OF);
    expect(snap.generatedAt).toBe(GENERATED_AT);
    expect(Object.keys(snap.windows).map(Number).sort((a, b) => a - b)).toEqual([7, 14, 30, 90, 180]);
  });

  it('gain <= 0 的仓库不进任何榜', () => {
    const zero: RepoStat = {
      id: 9,
      name: 'owner/zero',
      lang: null,
      stars: 500,
      createdAt: '2026-12-01',
      series: new Map([[AS_OF, 0]]),
      coverageStart: '2026-01-01',
    };
    const snap = build([zero, stat(1, 10)]);
    for (const w of [7, 14, 30, 90, 180] as const) {
      expect(snap.windows[w].map((r) => r.id)).toEqual([1]);
    }
  });
});

describe('rel 阈值', () => {
  it('startStars >= minStartStarsForRel 才有 rel', () => {
    const snap = build([stat(1, 100, { stars: 1000 }), stat(2, 100, { stars: 150 })]);
    const r1 = snap.windows[7].find((r) => r.id === 1);
    const r2 = snap.windows[7].find((r) => r.id === 2);
    expect(r1?.rel).toBeCloseTo(100 / 900, 12);
    expect(r2?.rel).toBeNull();
  });

  it('恰好等于阈值时计入', () => {
    const snap = build([stat(1, 100, { stars: 200 })]);
    expect(snap.windows[7][0]?.rel).toBe(1);
  });
});

describe('四榜并集', () => {
  it('prevGain 为 null 的仓库不进加速度榜（topN=1 场景）', () => {
    // 1: 覆盖不足 → prevGain null；2: rel 最高；3: gain 最高
    const snap = build(
      [
        stat(1, 500, { stars: 100_000, coverageStart: '2026-11-25' }),
        stat(2, 100, { stars: 200, prevGain7: 90 }),
        stat(3, 600, { stars: 100_000 }),
      ],
      { topN: 1 },
    );
    expect(snap.windows[7].map((r) => r.id)).toEqual([3, 2]);
    expect(snap.windows[7].find((r) => r.id === 1)).toBeUndefined();
  });

  it('prevGain 非 null 才进加速度榜', () => {
    const snap = build([stat(1, 100, { prevGain7: 40 }), stat(2, 100, { coverageStart: '2026-11-25' })]);
    const r1 = snap.windows[7].find((r) => r.id === 1);
    const r2 = snap.windows[7].find((r) => r.id === 2);
    expect(r1?.prevGain).toBe(40);
    expect(r2?.prevGain).toBeNull();
  });

  it('同时在四榜中的仓库只存储一行', () => {
    const snap = build([
      stat(1, 100, { stars: 200, prevGain7: 50, createdAt: '2026-12-01' }),
      stat(2, 20, { stars: 5000, createdAt: '2026-12-01' }),
    ]);
    const ids = snap.windows[7].map((r) => r.id);
    expect(ids).toEqual([1, 2]);
    expect(ids.filter((id) => id === 1)).toHaveLength(1);
    expect(snap.windows[7][0]?.gain).toBe(100);
  });

  it('仅出现在非绝对榜的仓库也会被存储', () => {
    // topN=1：绝对榜只有 1；2 靠相对榜入选
    const snap = build([stat(1, 100, { stars: 100_000 }), stat(2, 10, { stars: 200 })], { topN: 1 });
    expect(snap.windows[7].map((r) => r.id)).toEqual([1, 2]);
    expect(snap.windows[7].find((r) => r.id === 2)?.rankDelta).toBeNull();
  });

  it('新库榜按 createdAt >= asOf-w+1 判定', () => {
    const snap = build([
      stat(1, 50, { createdAt: '2026-11-27' }), // w=7: 起点 2026-11-27 → 计入
      stat(2, 50, { createdAt: '2026-11-26' }), // 更早 → 不计入
    ]);
    const r1 = snap.windows[7].find((r) => r.id === 1);
    const r2 = snap.windows[7].find((r) => r.id === 2);
    expect(r1).toBeDefined();
    expect(r2).toBeDefined();
    // topN=1 时只有新库 1 能靠新库榜进入并集
    const tight = build(
      [stat(1, 5, { createdAt: '2026-11-27' }), stat(2, 500, { createdAt: '2026-11-26' })],
      { topN: 1 },
    );
    expect(tight.windows[7].map((r) => r.id)).toEqual([2, 1]);
  });
});

describe('rankDelta', () => {
  it('prev 为 null 时全部为 null', () => {
    const snap = build([stat(1, 200), stat(2, 100), stat(3, 90)], { prev: null });
    for (const row of snap.windows[7]) expect(row.rankDelta).toBeNull();
  });

  it('按 prev 绝对榜重算名次：正负值与 NEW', () => {
    const prev = prevSnapshot([prevRow(3, 90), prevRow(1, 100), prevRow(4, 95), prevRow(2, 150)]);
    // prev 绝对榜（topN=3）重算：2(150)=1, 1(100)=2, 4(95)=3
    const snap = build([stat(1, 200), stat(2, 100), stat(3, 90)], { prev, topN: 3 });
    const byId = new Map(snap.windows[7].map((r) => [r.id, r]));
    expect(byId.get(1)?.rankDelta).toBe(1); // 2 - 1
    expect(byId.get(2)?.rankDelta).toBe(-1); // 1 - 2
    expect(byId.get(3)?.rankDelta).toBe('NEW'); // 昨日不在绝对榜
    expect(byId.get(4)).toBeUndefined();
  });

  it('仅绝对榜内的行有 rankDelta', () => {
    // prev 绝对榜 topN=1 只有 2(gain 500)；今日 1 夺冠且昨日不在榜 → NEW
    const prev = prevSnapshot([prevRow(1, 10), prevRow(2, 500)]);
    const snap = build([stat(1, 100, { stars: 100_000 }), stat(2, 5, { stars: 200 })], {
      prev,
      topN: 1,
    });
    const byId = new Map(snap.windows[7].map((r) => [r.id, r]));
    expect(byId.get(1)?.rankDelta).toBe('NEW');
    expect(byId.get(2)?.rankDelta).toBeNull();
  });
});

describe('topN 截断与平局', () => {
  it('各榜均取前 topN', () => {
    const snap = build(
      [
        stat(1, 500, { stars: 100_000 }),
        stat(2, 400, { stars: 100_000 }),
        stat(3, 300, { stars: 100_000 }),
        stat(4, 200, { stars: 100_000 }),
        stat(5, 1, { stars: 100_000 }),
      ],
      { topN: 2 },
    );
    expect(snap.windows[7].map((r) => r.id)).toEqual([1, 2]);
  });

  it('平局按 stars 降序、再按 id 升序，且与输入顺序无关', () => {
    const stats = [
      stat(3, 100, { stars: 1000 }),
      stat(1, 100, { stars: 2000 }),
      stat(2, 100, { stars: 1000 }),
      stat(4, 100, { stars: 1000 }),
    ];
    const a = build(stats);
    const b = build([...stats].reverse());
    expect(a.windows[7].map((r) => r.id)).toEqual([1, 2, 3, 4]);
    expect(b.windows[7].map((r) => r.id)).toEqual([1, 2, 3, 4]);
  });
});

describe('absoluteRanking', () => {
  it('gain 降序、过滤 gain <= 0、平局按 stars 与 id', () => {
    const rows = [prevRow(5, 0), prevRow(6, -3), prevRow(2, 100, 1000), prevRow(1, 100, 1000), prevRow(3, 100, 5000)];
    const before = structuredClone(rows);
    const top = absoluteRanking(rows, 3);
    expect(top.map((r) => r.id)).toEqual([3, 1, 2]);
    expect(rows).toEqual(before);
  });

  it('topN 截断', () => {
    const rows = [prevRow(1, 10), prevRow(2, 20), prevRow(3, 30)];
    expect(absoluteRanking(rows, 2).map((r) => r.id)).toEqual([3, 2]);
    expect(absoluteRanking(rows, 0)).toEqual([]);
  });
});
