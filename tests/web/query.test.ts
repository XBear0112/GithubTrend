import { describe, expect, it } from 'vitest';
import { DEFAULT_STATE, isValidDate, parseQuery, toQuery, type ViewState } from '../../web/src/lib/query.js';

describe('parseQuery', () => {
  it('空记录与 null/undefined 回退默认值', () => {
    expect(parseQuery({})).toEqual(DEFAULT_STATE);
    expect(parseQuery(null)).toEqual(DEFAULT_STATE);
    expect(parseQuery(undefined)).toEqual(DEFAULT_STATE);
  });

  it('接受全部合法窗口', () => {
    for (const w of [7, 14, 30, 90, 180]) {
      expect(parseQuery({ w: String(w) }).w).toBe(w);
    }
  });

  it('非法窗口回退 7', () => {
    for (const bad of ['8', '0', '-7', 'abc', '', '7.5', '1e1']) {
      expect(parseQuery({ w: bad }).w).toBe(7);
    }
  });

  it('非法排序回退 gain', () => {
    expect(parseQuery({ sort: 'foo' }).sort).toBe('gain');
    expect(parseQuery({ sort: 'rel' }).sort).toBe('rel');
    expect(parseQuery({ sort: 'accel' }).sort).toBe('accel');
    expect(parseQuery({ sort: '' }).sort).toBe('gain');
  });

  it('非法日期回退 null', () => {
    expect(parseQuery({ date: '2026-13-01' }).date).toBeNull();
    expect(parseQuery({ date: '2026-02-30' }).date).toBeNull();
    expect(parseQuery({ date: '2026-12-4' }).date).toBeNull();
    expect(parseQuery({ date: 'yesterday' }).date).toBeNull();
    expect(parseQuery({ date: '2026-12-04' }).date).toBe('2026-12-04');
  });

  it('isValidDate 覆盖闰年边界', () => {
    expect(isValidDate('2024-02-29')).toBe(true);
    expect(isValidDate('2026-02-29')).toBe(false);
    expect(isValidDate('2026-00-10')).toBe(false);
    expect(isValidDate('2026-12-32')).toBe(false);
  });

  it('语言：空串视为未筛选，__none__ 保留', () => {
    expect(parseQuery({ lang: '' }).lang).toBeNull();
    expect(parseQuery({ lang: '__none__' }).lang).toBe('__none__');
    expect(parseQuery({ lang: 'Go' }).lang).toBe('Go');
  });

  it('关键词去首尾空白，仅新仓库解析为布尔', () => {
    expect(parseQuery({ q: '  rust cli  ' }).q).toBe('rust cli');
    expect(parseQuery({ new: '1' }).onlyNew).toBe(true);
    expect(parseQuery({ new: 'true' }).onlyNew).toBe(true);
    expect(parseQuery({ new: '0' }).onlyNew).toBe(false);
    expect(parseQuery({ new: 'false' }).onlyNew).toBe(false);
    expect(parseQuery({ new: 'maybe' }).onlyNew).toBe(false);
  });

  it('数组型 query 取第一个字符串', () => {
    expect(parseQuery({ w: ['30', '7'] }).w).toBe(30);
    expect(parseQuery({ w: [null, '14'] }).w).toBe(14);
    expect(parseQuery({ w: [] }).w).toBe(7);
  });
});

describe('toQuery', () => {
  it('默认值全部省略', () => {
    expect(toQuery(DEFAULT_STATE)).toEqual({});
  });

  it('仅输出与默认值不同的键', () => {
    const state: ViewState = { w: 30, sort: 'rel', lang: 'Go', q: 'cli', onlyNew: true, date: '2026-12-01' };
    expect(toQuery(state)).toEqual({
      w: '30',
      sort: 'rel',
      lang: 'Go',
      q: 'cli',
      new: '1',
      date: '2026-12-01',
    });
  });

  it('与 parseQuery 往返一致', () => {
    const states: ViewState[] = [
      DEFAULT_STATE,
      { w: 180, sort: 'accel', lang: '__none__', q: 'a b', onlyNew: true, date: '2026-11-28' },
      { w: 14, sort: 'gain', lang: null, q: '', onlyNew: false, date: null },
    ];
    for (const state of states) {
      expect(parseQuery(toQuery(state))).toEqual(state);
    }
  });
});
