import { describe, expect, it } from 'vitest';
import { isEligible, selectPool, updatePool } from '../collector/pool.js';
import type { Blocklist, Candidate, Ledger, PoolState } from '../collector/types.js';

const TODAY = '2026-12-03';
const EMPTY_BL: Blocklist = { repos: [], owners: [] };
const EMPTY_LEDGER: Ledger = { dates: [], counts: {} };

function cand(id: number, over: Partial<Candidate> = {}): Candidate {
  return {
    id,
    name: over.name ?? `owner/repo-${id}`,
    description: over.description ?? null,
    topics: over.topics ?? [],
    lang: over.lang ?? null,
    license: over.license ?? null,
    homepage: over.homepage ?? null,
    createdAt: over.createdAt ?? '2020-01-01',
    pushedAt: over.pushedAt ?? '2026-12-01',
    stars: over.stars ?? 100,
    fork: over.fork ?? false,
    archived: over.archived ?? false,
    disabled: over.disabled ?? false,
    avatar: over.avatar ?? 'https://example.invalid/avatar.png',
  };
}

function select(
  candidates: Candidate[],
  over: {
    trendingIds?: Set<number>;
    pool?: PoolState;
    ledger?: Ledger;
    cap?: number;
    blocklist?: Blocklist;
    newRepoMaxAgeDays?: number;
  } = {},
): number[] {
  return selectPool({
    candidates,
    trendingIds: over.trendingIds ?? new Set<number>(),
    pool: over.pool ?? {},
    ledger: over.ledger ?? EMPTY_LEDGER,
    today: TODAY,
    cap: over.cap ?? 10,
    blocklist: over.blocklist ?? EMPTY_BL,
    newRepoMaxAgeDays: over.newRepoMaxAgeDays ?? 180,
  });
}

describe('isEligible', () => {
  it('排除 fork / archived / disabled', () => {
    expect(isEligible(cand(1), EMPTY_BL)).toBe(true);
    expect(isEligible(cand(1, { fork: true }), EMPTY_BL)).toBe(false);
    expect(isEligible(cand(1, { archived: true }), EMPTY_BL)).toBe(false);
    expect(isEligible(cand(1, { disabled: true }), EMPTY_BL)).toBe(false);
  });

  it('黑名单大小写不敏感（repo 与 owner）', () => {
    const bl: Blocklist = { repos: ['Foo/Bar'], owners: ['BAD'] };
    expect(isEligible(cand(1, { name: 'foo/bar' }), bl)).toBe(false);
    expect(isEligible(cand(1, { name: 'FOO/BAR' }), bl)).toBe(false);
    expect(isEligible(cand(1, { name: 'bad/anything' }), bl)).toBe(false);
    expect(isEligible(cand(1, { name: 'BAD/anything' }), bl)).toBe(false);
    expect(isEligible(cand(1, { name: 'good/bar' }), bl)).toBe(true);
    expect(isEligible(cand(1, { name: 'foo/bar-baz' }), bl)).toBe(true);
  });
});

describe('selectPool', () => {
  it('cap 非正整数抛 RangeError', () => {
    expect(() => select([cand(1)], { cap: 0 })).toThrow(RangeError);
    expect(() => select([cand(1)], { cap: -1 })).toThrow(RangeError);
    expect(() => select([cand(1)], { cap: 1.5 })).toThrow(RangeError);
  });

  it('trending 强制入池，优先于高分补位', () => {
    const ids = select([cand(1, { stars: 999_999 }), cand(2, { stars: 5 })], {
      trendingIds: new Set([2]),
      cap: 1,
    });
    expect(ids).toEqual([2]);
  });

  it('排除 fork / archived / disabled / 黑名单', () => {
    const ids = select(
      [
        cand(1, { stars: 5000 }),
        cand(2, { stars: 4000, fork: true }),
        cand(3, { stars: 3000, archived: true }),
        cand(4, { stars: 2000, disabled: true }),
        cand(5, { stars: 1500, name: 'Foo/Bar' }),
        cand(6, { stars: 1200, name: 'bad/x' }),
      ],
      { blocklist: { repos: ['foo/bar'], owners: ['BAD'] }, cap: 10 },
    );
    expect(ids).toEqual([1]);
  });

  it('强制组顺序：trending 按 stars 降序，其后 pool 成员按 lastGain30 降序（null 最后）', () => {
    const candidates = [
      cand(1, { stars: 10 }), // trending
      cand(2, { stars: 100 }), // trending
      cand(3, { stars: 50 }), // trending
      cand(10, { stars: 999 }), // pool, lastGain30=5
      cand(11, { stars: 888 }), // pool, lastGain30=null
      cand(12, { stars: 777 }), // pool, lastGain30=50
      cand(20, { stars: 50_000 }), // 补位
    ];
    const pool: PoolState = {
      '10': { addedAt: '2026-11-01', lowStreak: 0, lastGain30: 5 },
      '11': { addedAt: '2026-11-01', lowStreak: 0, lastGain30: null },
      '12': { addedAt: '2026-11-01', lowStreak: 0, lastGain30: 50 },
    };
    const trendingIds = new Set([1, 2, 3]);

    // 强制组 = trending[2(stars 100), 3(50), 1(10)] + pool 成员[12(gain30 50), 10(5), 11(null)]
    expect(select(candidates, { trendingIds, pool, cap: 2 })).toEqual([2, 3]);
    expect(select(candidates, { trendingIds, pool, cap: 4 })).toEqual([2, 3, 1, 12]);
    expect(select(candidates, { trendingIds, pool, cap: 5 })).toEqual([2, 3, 1, 12, 10]);
    expect(select(candidates, { trendingIds, pool, cap: 6 })).toEqual([2, 3, 1, 12, 10, 11]);
    expect(select(candidates, { trendingIds, pool, cap: 7 })).toEqual([2, 3, 1, 12, 10, 11, 20]);
  });

  it('同一 id 同时在 trending 与 pool 中只出现一次，且按 trending 处理', () => {
    const pool: PoolState = { '1': { addedAt: '2026-11-01', lowStreak: 0, lastGain30: 999 } };
    const ids = select([cand(1, { stars: 1 }), cand(2, { stars: 2 })], {
      trendingIds: new Set([1]),
      pool,
      cap: 1,
    });
    expect(ids).toEqual([1]);
  });

  it('不在 candidates 中的 trending / pool id 被忽略', () => {
    const pool: PoolState = { '99': { addedAt: '2026-11-01', lowStreak: 0, lastGain30: 999 } };
    const ids = select([cand(1, { stars: 10 })], {
      trendingIds: new Set([98]),
      pool,
      cap: 5,
    });
    expect(ids).toEqual([1]);
  });

  it('冷启动无账本：新库按 stars/天龄，老库按 stars 排最后', () => {
    const ids = select(
      [
        cand(1, { createdAt: '2026-11-23', stars: 1000 }), // age 10 → 100
        cand(2, { createdAt: '2026-12-02', stars: 200 }), // age 1 → 200
        cand(3, { createdAt: '2020-01-01', stars: 5000 }), // 老库 → null
        cand(4, { createdAt: '2020-01-01', stars: 300 }), // 老库 → null
        cand(5, { createdAt: TODAY, stars: 300 }), // age 0 → 300/1
      ],
      { cap: 10 },
    );
    expect(ids).toEqual([5, 2, 1, 3, 4]);
  });

  it('超过 newRepoMaxAgeDays 的仓库不再按 stars/天龄 计分', () => {
    const ids = select(
      [cand(1, { createdAt: '2026-06-01', stars: 90_000 }), cand(2, { createdAt: '2020-01-01', stars: 10 })],
      { cap: 10, newRepoMaxAgeDays: 180 },
    );
    // 2026-06-01 距 2026-12-03 为 185 天 > 180 → score null；两者都按 stars 降序
    expect(ids).toEqual([1, 2]);
  });

  it('有账本时用 estDaily 作为 score', () => {
    const ledger: Ledger = {
      dates: ['2026-12-01', '2026-12-02', '2026-12-03'],
      counts: { '1': [10, 20, 40], '2': [null, 5, 25], '3': [1, 1, 1] },
    };
    const ids = select(
      [cand(1, { stars: 10 }), cand(2, { stars: 20 }), cand(3, { stars: 30 })],
      { ledger, cap: 10 },
    );
    // estDaily: 1→15, 2→20, 3→0
    expect(ids).toEqual([2, 1, 3]);
  });

  it('结果与输入顺序无关（确定性）', () => {
    const candidates = [
      cand(1, { stars: 100, createdAt: '2026-11-23' }),
      cand(2, { stars: 100, createdAt: '2026-11-23' }),
      cand(3, { stars: 100, createdAt: '2026-12-01' }),
      cand(4, { stars: 100, createdAt: '2020-01-01' }),
      cand(5, { stars: 100, createdAt: '2020-01-01' }),
      cand(6, { stars: 999 }),
    ];
    const trendingIds = new Set([6]);
    const pool: PoolState = { '4': { addedAt: '2026-11-01', lowStreak: 0, lastGain30: 3 } };
    const base = select(candidates, { trendingIds, pool, cap: 6 });

    const permutations = [
      [5, 4, 3, 2, 1, 6],
      [6, 5, 4, 3, 2, 1],
      [3, 1, 6, 5, 2, 4],
      [2, 4, 6, 1, 5, 3],
    ];
    for (const order of permutations) {
      const shuffled = order.map((id) => candidates.find((c) => c.id === id)!);
      expect(select(shuffled, { trendingIds, pool, cap: 6 })).toEqual(base);
    }
    // 平局按 stars 降序、再按 id 升序
    expect(base).toEqual([6, 4, 3, 1, 2, 5]);
  });

  it('长度不超过 cap 且去重', () => {
    const ids = select([cand(1), cand(1), cand(2), cand(3)], { cap: 3 });
    expect(ids).toEqual([1, 2, 3]);
    expect(new Set(ids).size).toBe(ids.length);
  });
});

describe('updatePool', () => {
  const base: PoolState = {
    '1': { addedAt: '2026-10-01', lowStreak: 0, lastGain30: 40 },
    '2': { addedAt: '2026-10-02', lowStreak: 0, lastGain30: 40 },
  };

  it('不可变且只保留 selected', () => {
    const before = structuredClone(base);
    const next = updatePool({
      pool: base,
      selected: [1],
      fetchedGain30: new Map([[1, 40]]),
      today: TODAY,
      minGain30: 30,
      streakDays: 14,
    });
    expect(base).toEqual(before);
    expect(Object.keys(next)).toEqual(['1']);
  });

  it('达标时 lowStreak 清零，低于阈值时递增', () => {
    const day1 = updatePool({
      pool: { '1': { addedAt: '2026-10-01', lowStreak: 2, lastGain30: 5 } },
      selected: [1],
      fetchedGain30: new Map([[1, 40]]),
      today: '2026-12-01',
      minGain30: 30,
      streakDays: 3,
    });
    expect(day1['1']).toEqual({ addedAt: '2026-10-01', lowStreak: 0, lastGain30: 40 });

    const day2 = updatePool({
      pool: day1,
      selected: [1],
      fetchedGain30: new Map([[1, 5]]),
      today: '2026-12-02',
      minGain30: 30,
      streakDays: 3,
    });
    expect(day2['1']).toEqual({ addedAt: '2026-10-01', lowStreak: 1, lastGain30: 5 });
  });

  it('连续低迷达到 streakDays 时移除', () => {
    const kept = updatePool({
      pool: { '1': { addedAt: '2026-10-01', lowStreak: 1, lastGain30: 5 } },
      selected: [1],
      fetchedGain30: new Map([[1, 5]]),
      today: TODAY,
      minGain30: 30,
      streakDays: 3,
    });
    expect(kept['1']?.lowStreak).toBe(2);

    const evicted = updatePool({
      pool: kept,
      selected: [1],
      fetchedGain30: new Map([[1, 5]]),
      today: '2026-12-04',
      minGain30: 30,
      streakDays: 3,
    });
    expect(evicted).toEqual({});
  });

  it('中间一天达标会清零，不触发淘汰', () => {
    let pool: PoolState = { '1': { addedAt: '2026-10-01', lowStreak: 2, lastGain30: 5 } };
    const days: [string, number][] = [
      ['2026-12-01', 40],
      ['2026-12-02', 5],
      ['2026-12-03', 5],
    ];
    for (const [today, gain] of days) {
      pool = updatePool({
        pool,
        selected: [1],
        fetchedGain30: new Map([[1, gain]]),
        today,
        minGain30: 30,
        streakDays: 3,
      });
    }
    expect(pool['1']).toEqual({ addedAt: '2026-10-01', lowStreak: 2, lastGain30: 5 });
  });

  it('未被选中的成员被移除', () => {
    const next = updatePool({
      pool: base,
      selected: [2],
      fetchedGain30: new Map([[2, 40]]),
      today: TODAY,
      minGain30: 30,
      streakDays: 14,
    });
    expect(Object.keys(next)).toEqual(['2']);
  });

  it('抓取失败保留旧条目', () => {
    const next = updatePool({
      pool: { '1': { addedAt: '2026-10-01', lowStreak: 1, lastGain30: 7 } },
      selected: [1],
      fetchedGain30: new Map(),
      today: TODAY,
      minGain30: 30,
      streakDays: 14,
    });
    expect(next['1']).toEqual({ addedAt: '2026-10-01', lowStreak: 1, lastGain30: 7 });
  });

  it('新成员抓取失败时以 lowStreak 0 / lastGain30 null 入池', () => {
    const next = updatePool({
      pool: {},
      selected: [3],
      fetchedGain30: new Map(),
      today: TODAY,
      minGain30: 30,
      streakDays: 14,
    });
    expect(next['3']).toEqual({ addedAt: TODAY, lowStreak: 0, lastGain30: null });
  });

  it('新成员抓取成功时 addedAt = today', () => {
    const next = updatePool({
      pool: {},
      selected: [3],
      fetchedGain30: new Map([[3, 12]]),
      today: TODAY,
      minGain30: 30,
      streakDays: 14,
    });
    expect(next['3']).toEqual({ addedAt: TODAY, lowStreak: 1, lastGain30: 12 });
  });
});
