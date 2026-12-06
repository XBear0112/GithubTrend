import { describe, expect, it } from 'vitest';
import { emptyLedger, estDaily, ledgerDays, updateLedger } from '../collector/ledger.js';
import type { Ledger } from '../collector/types.js';

describe('emptyLedger / ledgerDays', () => {
  it('空账本', () => {
    const l = emptyLedger();
    expect(l).toEqual({ dates: [], counts: {} });
    expect(ledgerDays(l)).toBe(0);
  });
});

describe('updateLedger', () => {
  it('追加新列', () => {
    const l1 = updateLedger(emptyLedger(), '2026-12-01', new Map([[1, 10], [2, 20]]), 31);
    expect(l1.dates).toEqual(['2026-12-01']);
    expect(l1.counts['1']).toEqual([10]);
    expect(l1.counts['2']).toEqual([20]);
    expect(ledgerDays(l1)).toBe(1);

    const l2 = updateLedger(l1, '2026-12-02', new Map([[1, 11]]), 31);
    expect(l2.dates).toEqual(['2026-12-01', '2026-12-02']);
    expect(l2.counts['1']).toEqual([10, 11]);
    expect(l2.counts['2']).toEqual([20, null]); // 今日未出现 → null
    expect(ledgerDays(l2)).toBe(2);
  });

  it('同日重复写入替换最后一列', () => {
    const l1 = updateLedger(emptyLedger(), '2026-12-01', new Map([[1, 10]]), 31);
    const l2 = updateLedger(l1, '2026-12-02', new Map([[1, 11]]), 31);
    const l3 = updateLedger(l2, '2026-12-02', new Map([[1, 99], [2, 5]]), 31);
    expect(l3.dates).toEqual(['2026-12-01', '2026-12-02']);
    expect(l3.counts['1']).toEqual([10, 99]);
    expect(l3.counts['2']).toEqual([null, 5]);
    expect(ledgerDays(l3)).toBe(2);
  });

  it('不可变：不修改入参', () => {
    const ledger: Ledger = {
      dates: ['2026-12-01', '2026-12-02'],
      counts: { '1': [10, 20], '2': [null, 5] },
    };
    const before = structuredClone(ledger);
    const counts = new Map([[1, 33]]);
    const next = updateLedger(ledger, '2026-12-03', counts, 31);

    expect(ledger).toEqual(before);
    expect(next).not.toBe(ledger);
    expect(next.counts['1']).not.toBe(ledger.counts['1']);
    expect(next.counts['2']).not.toBe(ledger.counts['2']);
    expect(counts.get(1)).toBe(33);
    expect(Object.keys(next.counts).sort()).toEqual(['1', '2']);
  });

  it('裁剪为最近 keepDays 列', () => {
    let l = emptyLedger();
    for (const [i, d] of ['2026-12-01', '2026-12-02', '2026-12-03', '2026-12-04', '2026-12-05'].entries()) {
      l = updateLedger(l, d, new Map([[1, i + 1]]), 3);
    }
    expect(l.dates).toEqual(['2026-12-03', '2026-12-04', '2026-12-05']);
    expect(l.counts['1']).toEqual([3, 4, 5]);
    expect(ledgerDays(l)).toBe(3);
  });

  it('全 null 的仓库被删除', () => {
    let l = updateLedger(emptyLedger(), '2026-12-01', new Map([[1, 10], [2, 20]]), 2);
    l = updateLedger(l, '2026-12-02', new Map([[1, 11]]), 2);
    l = updateLedger(l, '2026-12-03', new Map([[1, 12]]), 2);
    // 仓库 2 只在 2026-12-01 有值，裁剪后全为 null
    expect(l.dates).toEqual(['2026-12-02', '2026-12-03']);
    expect(Object.keys(l.counts)).toEqual(['1']);
    expect(l.counts['1']).toEqual([11, 12]);
  });

  it('日期倒退抛 RangeError', () => {
    const l = updateLedger(emptyLedger(), '2026-12-02', new Map([[1, 1]]), 31);
    expect(() => updateLedger(l, '2026-12-01', new Map([[1, 2]]), 31)).toThrow(RangeError);
  });

  it('非法日期抛 RangeError', () => {
    expect(() => updateLedger(emptyLedger(), '2026-02-30', new Map(), 31)).toThrow(RangeError);
  });
});

describe('estDaily', () => {
  const ledger: Ledger = {
    dates: ['2026-12-01', '2026-12-02', '2026-12-03'],
    counts: {
      '1': [10, 20, 40],
      '2': [null, 5, 25],
      '3': [7, null, null],
      '4': [null, null, 30],
      '5': [0, 100, 200],
    },
  };

  it('使用最早的非 null 更早列值', () => {
    expect(estDaily(ledger, 1)).toBe(15); // (40-10)/2
    expect(estDaily(ledger, 2)).toBe(20); // 跳过 index0 的 null → (25-5)/1
    expect(estDaily(ledger, 5)).toBe(100); // (200-0)/2
  });

  it('今日为 null 或无更早非 null 值时返回 null', () => {
    expect(estDaily(ledger, 3)).toBeNull();
    expect(estDaily(ledger, 4)).toBeNull();
    expect(estDaily(ledger, 999)).toBeNull();
    expect(estDaily(emptyLedger(), 1)).toBeNull();
  });

  it('只有一列时返回 null', () => {
    const single = updateLedger(emptyLedger(), '2026-12-03', new Map([[1, 10]]), 31);
    expect(estDaily(single, 1)).toBeNull();
  });
});
