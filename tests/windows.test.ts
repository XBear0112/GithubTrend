import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import type { DailySeries, HistoryWeek } from '../collector/types.js';
import {
  addDays,
  detectAsOf,
  diffDays,
  flattenHistory,
  isDateStr,
  mergeSeries,
  prevWindowGain,
  toDateStr,
  windowGain,
} from '../collector/windows.js';

const fixturePath = fileURLToPath(new URL('./fixtures/history-react.json', import.meta.url));
const weeks = JSON.parse(readFileSync(fixturePath, 'utf8')) as HistoryWeek[];
const { series, coverageStart } = flattenHistory(weeks);

function weekOf(sunday: string, days: number[], total = days.reduce((a, b) => a + b, 0)): HistoryWeek {
  return { week: Math.round(Date.parse(`${sunday}T00:00:00Z`) / 1000), total, days };
}

describe('isDateStr', () => {
  it('接受真实日期', () => {
    expect(isDateStr('2026-12-03')).toBe(true);
    expect(isDateStr('2028-02-29')).toBe(true);
    expect(isDateStr('1970-01-01')).toBe(true);
  });

  it('拒绝不存在的日期与非法格式', () => {
    expect(isDateStr('2026-02-30')).toBe(false);
    expect(isDateStr('2026-02-29')).toBe(false); // 2026 非闰年
    expect(isDateStr('2026-13-01')).toBe(false);
    expect(isDateStr('2026-00-10')).toBe(false);
    expect(isDateStr('2026-12-00')).toBe(false);
    expect(isDateStr('2026-1-3')).toBe(false);
    expect(isDateStr('20260303')).toBe(false);
    expect(isDateStr('2026-12-03T00:00:00Z')).toBe(false);
    expect(isDateStr(' 2026-12-03')).toBe(false);
  });

  it('拒绝非字符串', () => {
    expect(isDateStr(20261203)).toBe(false);
    expect(isDateStr(null)).toBe(false);
    expect(isDateStr(undefined)).toBe(false);
    expect(isDateStr({})).toBe(false);
    expect(isDateStr(['2026-12-03'])).toBe(false);
  });
});

describe('addDays', () => {
  it('正确跨月、跨年与闰年', () => {
    expect(addDays('2028-02-28', 1)).toBe('2028-02-29');
    expect(addDays('2028-02-29', 1)).toBe('2028-03-01');
    expect(addDays('2026-02-28', 1)).toBe('2026-03-01');
    expect(addDays('2026-12-31', 1)).toBe('2027-01-01');
    expect(addDays('2027-01-01', -1)).toBe('2026-12-31');
    expect(addDays('2026-03-31', 1)).toBe('2026-04-01');
    expect(addDays('2026-01-01', 0)).toBe('2026-01-01');
    expect(addDays('2026-12-03', -30)).toBe('2026-11-03');
    expect(addDays('2026-12-03', -13)).toBe('2026-11-20');
  });

  it('非法日期抛 RangeError', () => {
    expect(() => addDays('2026-02-30', 1)).toThrow(RangeError);
    expect(() => addDays('2026-13-01', 1)).toThrow(RangeError);
    expect(() => addDays('not-a-date', 1)).toThrow(RangeError);
  });

  it('n 非整数抛 RangeError', () => {
    expect(() => addDays('2026-12-03', 1.5)).toThrow(RangeError);
    expect(() => addDays('2026-12-03', Number.NaN)).toThrow(RangeError);
    expect(() => addDays('2026-12-03', Number.POSITIVE_INFINITY)).toThrow(RangeError);
    expect(() => addDays('2026-12-03', '1' as unknown as number)).toThrow(RangeError);
  });
});

describe('toDateStr / diffDays', () => {
  it('取 UTC 日期', () => {
    expect(toDateStr(new Date(Date.UTC(2026, 11, 3)))).toBe('2026-12-03');
    expect(toDateStr(new Date(Date.UTC(2026, 11, 3, 23, 59, 59, 999)))).toBe('2026-12-03');
    expect(toDateStr(new Date(0))).toBe('1970-01-01');
  });

  it('diffDays = a - b', () => {
    expect(diffDays('2026-12-03', '2026-11-27')).toBe(6);
    expect(diffDays('2026-11-27', '2026-12-03')).toBe(-6);
    expect(diffDays('2026-12-03', '2026-12-03')).toBe(0);
    expect(diffDays('2027-01-01', '2026-12-31')).toBe(1);
    expect(diffDays('2026-12-03', '2026-05-10')).toBe(207);
  });
});

describe('flattenHistory（fixture: react 30 周，最新 week=1795910400 = 2026-11-29）', () => {
  it('展平为逐日序列并给出 coverageStart', () => {
    expect(series.get('2026-11-29')).toBe(45);
    expect(series.get('2026-12-03')).toBe(42);
    expect(series.get('2026-12-05')).toBe(0);
    expect(coverageStart).toBe('2026-05-10');
    expect(series.size).toBe(210);
  });

  it('输入乱序不影响结果', () => {
    const reversed = flattenHistory([...weeks].reverse());
    expect(reversed.coverageStart).toBe('2026-05-10');
    expect([...reversed.series.entries()].sort()).toEqual([...series.entries()].sort());
  });

  it('空数组抛 RangeError', () => {
    expect(() => flattenHistory([])).toThrow(RangeError);
  });

  it('days 长度不为 7 抛 TypeError', () => {
    expect(() => flattenHistory([{ week: 1795910400, total: 0, days: [0, 0, 0, 0, 0, 0] }])).toThrow(TypeError);
    expect(() =>
      flattenHistory([{ week: 1795910400, total: 0, days: [0, 0, 0, 0, 0, 0, 0, 0] }]),
    ).toThrow(TypeError);
    expect(() =>
      flattenHistory([{ week: 1795910400, total: 0, days: undefined as unknown as number[] }]),
    ).toThrow(TypeError);
  });

  it('week 不是周日 00:00 UTC 抛 TypeError', () => {
    // 1795910400 是周日；+86400 为周一
    expect(() =>
      flattenHistory([{ week: 1795910400 + 86_400, total: 0, days: [0, 0, 0, 0, 0, 0, 0] }]),
    ).toThrow(TypeError);
    // 同一天但非 00:00
    expect(() =>
      flattenHistory([{ week: 1795910400 + 3600, total: 0, days: [0, 0, 0, 0, 0, 0, 0] }]),
    ).toThrow(TypeError);
    expect(() =>
      flattenHistory([{ week: Number.NaN, total: 0, days: [0, 0, 0, 0, 0, 0, 0] }]),
    ).toThrow(TypeError);
  });

  it('数值非有限非负整数抛 TypeError', () => {
    const bad = [-1, 1.5, Number.NaN, Number.POSITIVE_INFINITY];
    for (const v of bad) {
      expect(() =>
        flattenHistory([{ week: 1795910400, total: 7, days: [0, v, 0, 0, 0, 0, 0] }]),
      ).toThrow(TypeError);
      expect(() =>
        flattenHistory([{ week: 1795910400, total: v, days: [0, 0, 0, 0, 0, 0, 0] }]),
      ).toThrow(TypeError);
    }
  });

  it('非数组输入抛 TypeError', () => {
    expect(() => flattenHistory(null as unknown as HistoryWeek[])).toThrow(TypeError);
  });
});

describe('windowGain', () => {
  it('asOf=2026-12-03 的 7 日窗口 = 375', () => {
    // 2026-11-27(40) + 11-28(102) + 11-29(45) + 11-30(48) + 12-01(51) + 12-02(47) + 12-03(42)
    // = 40+102=142, +45=187, +48=235, +51=286, +47=333, +42=375
    expect(windowGain(series, '2026-12-03', 7)).toBe(375);
  });

  it('asOf=2026-12-05 的 7 日窗口等于最新一周 total（233）', () => {
    // 11-29(45) + 11-30(48) + 12-01(51) + 12-02(47) + 12-03(42) + 12-04(0) + 12-05(0) = 233
    expect(windowGain(series, '2026-12-05', 7)).toBe(233);
  });

  it('单日窗口与空序列', () => {
    expect(windowGain(series, '2026-12-03', 1)).toBe(42);
    expect(windowGain(new Map(), '2026-12-03', 7)).toBe(0);
  });
});

describe('prevWindowGain', () => {
  it('覆盖充足时返回前一个等长窗口之和 = 267', () => {
    // [2026-11-20, 2026-11-26] = 11-20(30) + 11-21(23) + 11-22(36) + 11-23(45) + 11-24(62) + 11-25(52) + 11-26(19)
    // = 30+23=53, +36=89, +45=134, +62=196, +52=248, +19=267
    expect(prevWindowGain(series, '2026-05-10', '2026-12-03', 7)).toBe(267);
  });

  it('coverageStart 恰为窗口起点时仍可计算', () => {
    expect(prevWindowGain(series, '2026-11-20', '2026-12-03', 7)).toBe(267);
  });

  it('覆盖不足返回 null', () => {
    // 起点 2026-11-20，coverageStart 2026-11-21 更晚 → null
    expect(prevWindowGain(series, '2026-11-21', '2026-12-03', 7)).toBeNull();
    // 180 天窗口需要 2026-01-09 起的数据，fixture 只覆盖到 2026-05-10
    expect(prevWindowGain(series, '2026-05-10', '2026-12-03', 180)).toBeNull();
  });
});

describe('mergeSeries', () => {
  const page1 = flattenHistory(weeks.slice(0, 15));
  const page2 = flattenHistory(weeks.slice(15));

  it('合并两页并取更早的 coverageStart', () => {
    const merged = mergeSeries(page1, page2);
    expect(merged.coverageStart).toBe('2026-05-10');
    expect(merged.series.size).toBe(210);
    expect(merged.series.get('2026-12-03')).toBe(42);
    expect(merged.series.get('2026-05-10')).toBe(30);
  });

  it('参数顺序不影响 coverageStart', () => {
    expect(mergeSeries(page2, page1).coverageStart).toBe('2026-05-10');
  });

  it('日期冲突时以第一个参数为准', () => {
    const a = { series: new Map([['2026-12-03', 1]]) as DailySeries, coverageStart: '2026-12-03' };
    const b = { series: new Map([['2026-12-03', 99]]) as DailySeries, coverageStart: '2026-11-29' };
    const merged = mergeSeries(a, b);
    expect(merged.series.get('2026-12-03')).toBe(1);
    expect(merged.coverageStart).toBe('2026-11-29');
  });
});

describe('detectAsOf', () => {
  const today = '2026-12-04';
  const mk = (entries: Record<string, number>): DailySeries => new Map(Object.entries(entries));

  it('昨天所有哨兵 > 0 时返回昨天', () => {
    const a = mk({ '2026-12-03': 5, '2026-12-02': 5 });
    const b = mk({ '2026-12-03': 1, '2026-12-02': 1 });
    expect(detectAsOf([a, b], today)).toBe('2026-12-03');
  });

  it('昨天有哨兵为 0 时回退到前天', () => {
    const a = mk({ '2026-12-03': 0, '2026-12-02': 5 });
    const b = mk({ '2026-12-03': 7, '2026-12-02': 1 });
    expect(detectAsOf([a, b], today)).toBe('2026-12-02');
  });

  it('缺失日期按 0 处理', () => {
    const a = mk({ '2026-12-02': 3 });
    const b = mk({ '2026-12-03': 4, '2026-12-02': 2 });
    expect(detectAsOf([a, b], today)).toBe('2026-12-02');
  });

  it('回退到 maxLookback 边界', () => {
    const a = mk({ '2026-12-01': 3 });
    expect(detectAsOf([a], today)).toBe('2026-12-01');
    expect(() => detectAsOf([a], today, 1)).toThrow(/sentinel/);
  });

  it('全部找不到抛含 sentinel 的 Error', () => {
    const a = mk({ '2026-11-30': 3 });
    expect(() => detectAsOf([a], today)).toThrow(/sentinel/);
    expect(() => detectAsOf([a], today)).toThrow(Error);
  });

  it('哨兵为空抛 RangeError', () => {
    expect(() => detectAsOf([], today)).toThrow(RangeError);
  });
});

describe('weekOf 辅助（确保自造周数据同样通过校验）', () => {
  it('构造的周日 00:00 UTC 周可被展平', () => {
    const flat = flattenHistory([weekOf('2026-11-29', [1, 2, 3, 4, 5, 6, 7])]);
    expect(flat.coverageStart).toBe('2026-11-29');
    expect(flat.series.get('2026-12-03')).toBe(5);
  });
});
