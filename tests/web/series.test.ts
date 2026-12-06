import { describe, expect, it } from 'vitest';
import type { SeriesFile } from '../../shared/types.js';
import { toChartData, windowStartIndex } from '../../web/src/lib/series.js';

const AS_OF = '2026-12-04';

describe('toChartData', () => {
  it('按首日展开日期并累加累计值', () => {
    const file: SeriesFile = { id: 1, start: '2026-12-01', days: [3, 0, 7, 2] };
    const got = toChartData(file, AS_OF, 7);
    expect(got.dates).toEqual(['2026-12-01', '2026-12-02', '2026-12-03', '2026-12-04']);
    expect(got.daily).toEqual([3, 0, 7, 2]);
    expect(got.cumulative).toEqual([3, 3, 10, 12]);
    expect(got.windowStart).toBe('2026-11-28');
  });

  it('windowStart 随窗口变化', () => {
    const file: SeriesFile = { id: 1, start: '2026-12-04', days: [1] };
    expect(toChartData(file, AS_OF, 180).windowStart).toBe('2026-06-08');
    expect(toChartData(file, AS_OF, 30).windowStart).toBe('2026-11-05');
  });

  it('截断 asOf 之后的数据（历史快照不显示未来）', () => {
    const file: SeriesFile = { id: 1, start: '2026-12-02', days: [1, 2, 3, 4] };
    const got = toChartData(file, '2026-12-03', 7);
    expect(got.dates).toEqual(['2026-12-02', '2026-12-03']);
    expect(got.cumulative).toEqual([1, 3]);
  });

  it('序列整体晚于 asOf 时返回空', () => {
    const file: SeriesFile = { id: 1, start: '2026-12-10', days: [1, 2] };
    expect(toChartData(file, AS_OF, 7)).toEqual({
      dates: [],
      daily: [],
      cumulative: [],
      windowStart: '2026-11-28',
    });
  });

  it('空序列与非法值', () => {
    expect(toChartData({ id: 1, start: AS_OF, days: [] }, AS_OF, 7).dates).toEqual([]);
    const got = toChartData({ id: 1, start: '2026-12-03', days: [-5, Number.NaN] }, AS_OF, 7);
    expect(got.daily).toEqual([0, 0]);
    expect(got.cumulative).toEqual([0, 0]);
  });

  it('跨月展开正确', () => {
    const file: SeriesFile = { id: 1, start: '2026-01-30', days: [1, 1, 1] };
    expect(toChartData(file, '2026-02-01', 7).dates).toEqual(['2026-01-30', '2026-01-31', '2026-02-01']);
  });
});

describe('windowStartIndex', () => {
  it('窗口起点恰好在序列中时返回该下标', () => {
    expect(windowStartIndex(['2026-11-28', '2026-11-29', '2026-12-04'], '2026-11-28')).toBe(0);
    expect(windowStartIndex(['2026-11-27', '2026-11-28', '2026-12-04'], '2026-11-28')).toBe(1);
  });

  it('短序列首日晚于窗口起点时返回 0（高亮不消失）', () => {
    const file: SeriesFile = { id: 1, start: '2026-12-02', days: [4, 5, 6] };
    const chart = toChartData(file, AS_OF, 7);
    expect(chart.windowStart).toBe('2026-11-28');
    expect(windowStartIndex(chart.dates, chart.windowStart)).toBe(0);
  });

  it('序列全部早于窗口起点时返回 -1', () => {
    expect(windowStartIndex(['2026-01-01', '2026-01-02'], '2026-11-28')).toBe(-1);
  });

  it('空序列返回 -1', () => {
    expect(windowStartIndex([], '2026-11-28')).toBe(-1);
  });
});
