import { describe, expect, it } from 'vitest';
import type { RepoRow, Snapshot, WindowKey } from '../../shared/types.js';
import {
  DEFAULT_STATE,
  STAR_BUCKETS,
  findRepoRow,
  isValidDate,
  parseQuery,
  toQuery,
  type ViewState,
} from '../../web/src/lib/query.js';

function row(id: number, gain: number): RepoRow {
  return {
    id,
    name: 'owner/repo-' + id,
    lang: 'Go',
    stars: 1000,
    gain,
    prevGain: null,
    rel: null,
    createdAt: '2026-01-01',
    rankDelta: null,
  };
}

const snapshot: Snapshot = {
  asOf: '2026-12-08',
  generatedAt: '2026-12-08T00:00:00Z',
  windows: {
    7: [row(1, 10), row(2, 20)],
    14: [row(2, 200)],
    30: [row(3, 300)],
    90: [],
    180: [row(4, 400)],
  },
};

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

  it('repo：仅接受正整数字符串', () => {
    expect(parseQuery({ repo: '1' }).repo).toBe(1);
    expect(parseQuery({ repo: '123456' }).repo).toBe(123456);
    expect(parseQuery({ repo: '9007199254740991' }).repo).toBe(9007199254740991);
    expect(parseQuery({ repo: ['42', '7'] }).repo).toBe(42);
  });

  it('repo：非法值一律回退 null', () => {
    for (const bad of [
      '',
      '0',
      '-1',
      '1.5',
      '1e3',
      '007',
      'abc',
      ' 12',
      '12 ',
      '+12',
      '9007199254740992',
      '99999999999999999999',
      '12abc',
    ]) {
      expect(parseQuery({ repo: bad }).repo).toBeNull();
    }
    expect(parseQuery({ repo: [] }).repo).toBeNull();
    expect(parseQuery({}).repo).toBeNull();
  });
});

describe('toQuery', () => {
  it('默认值全部省略', () => {
    expect(toQuery(DEFAULT_STATE)).toEqual({});
  });

  it('仅输出与默认值不同的键', () => {
    const state: ViewState = {
      w: 30,
      sort: 'rel',
      lang: 'Go',
      q: 'cli',
      onlyNew: true,
      date: '2026-12-01',
      repo: 42,
      stars: null,
      topics: [],
    };
    expect(toQuery(state)).toEqual({
      w: '30',
      sort: 'rel',
      lang: 'Go',
      q: 'cli',
      new: '1',
      date: '2026-12-01',
      repo: '42',
    });
  });

  it('repo 为 null 时不写键', () => {
    expect(toQuery({ ...DEFAULT_STATE, repo: null })).toEqual({});
  });

  it('与 parseQuery 往返一致', () => {
    const states: ViewState[] = [
      DEFAULT_STATE,
      { w: 180, sort: 'accel', lang: '__none__', q: 'a b', onlyNew: true, date: '2026-11-28', repo: 7, stars: 'gt100k', topics: ['ai-agents', 'mcp'] },
      { w: 14, sort: 'gain', lang: null, q: '', onlyNew: false, date: null, repo: null, stars: 'lt1k', topics: [] },
      { w: 7, sort: 'gain', lang: null, q: '', onlyNew: false, date: null, repo: 9007199254740991, stars: null, topics: ['rust'] },
    ];
    for (const state of states) {
      expect(parseQuery(toQuery(state))).toEqual(state);
    }
  });
});

describe('stars 分档', () => {
  it('4 个合法档位原样保留', () => {
    for (const bucket of STAR_BUCKETS) {
      expect(parseQuery({ stars: bucket }).stars).toBe(bucket);
    }
  });

  it('非法值、空串与数组一律回退 null', () => {
    for (const bad of ['', 'lt2k', 'LT1K', '1k', '100k', '0', 'null']) {
      expect(parseQuery({ stars: bad }).stars).toBeNull();
    }
    expect(parseQuery({ stars: [] }).stars).toBeNull();
    expect(parseQuery({}).stars).toBeNull();
  });

  it('toQuery 仅在非 null 时输出键', () => {
    expect(toQuery({ ...DEFAULT_STATE, stars: null })).toEqual({});
    expect(toQuery({ ...DEFAULT_STATE, stars: '10k-100k' })).toEqual({ stars: '10k-100k' });
  });
});

describe('topics 规范化', () => {
  it('逗号分隔字符串解析、去空白、转小写、去重', () => {
    expect(parseQuery({ topics: ' AI-Agents , mcp ,, ai-agents ' }).topics).toEqual([
      'ai-agents',
      'mcp',
    ]);
  });

  it('兼容字符串数组（含元素内逗号）', () => {
    expect(parseQuery({ topics: ['ai-agents', 'mcp'] }).topics).toEqual(['ai-agents', 'mcp']);
    expect(parseQuery({ topics: ['ai-agents,mcp'] }).topics).toEqual(['ai-agents', 'mcp']);
    expect(parseQuery({ topics: [null, 42, 'Rust'] }).topics).toEqual(['rust']);
    expect(parseQuery({ topics: [] }).topics).toEqual([]);
  });

  it('空串与纯空白被过滤', () => {
    expect(parseQuery({ topics: '' }).topics).toEqual([]);
    expect(parseQuery({ topics: ' , , ' }).topics).toEqual([]);
  });

  it('toQuery 规范化后输出逗号串，为空则省略键', () => {
    expect(toQuery({ ...DEFAULT_STATE, topics: [] })).toEqual({});
    expect(toQuery({ ...DEFAULT_STATE, topics: [' AI-Agents ', 'mcp', 'ai-agents', ''] })).toEqual({
      topics: 'ai-agents,mcp',
    });
  });

  it('往返一致（含 stars + topics 组合）', () => {
    const states: ViewState[] = [
      { ...DEFAULT_STATE, stars: '1k-10k', topics: ['ai-agents', 'mcp'] },
      { ...DEFAULT_STATE, stars: null, topics: [] },
      { ...DEFAULT_STATE, stars: 'gt100k', topics: ['rust'] },
    ];
    for (const state of states) {
      expect(parseQuery(toQuery(state))).toEqual(state);
    }
  });
});

describe('findRepoRow', () => {
  it('snapshot 或 id 为 null 时返回 null', () => {
    expect(findRepoRow(null, 7, 1)).toBeNull();
    expect(findRepoRow(snapshot, 7, null)).toBeNull();
  });

  it('当前窗口优先', () => {
    // id=2 同时存在于 7 天与 14 天窗口，命中必须取当前窗口的那一行。
    expect(findRepoRow(snapshot, 7, 2)?.gain).toBe(20);
    expect(findRepoRow(snapshot, 14, 2)?.gain).toBe(200);
  });

  it('当前窗口未命中时按 WINDOW_KEYS 顺序跨窗口兜底', () => {
    expect(findRepoRow(snapshot, 90, 4)?.gain).toBe(400);
    expect(findRepoRow(snapshot, 180, 1)?.gain).toBe(10);
    expect(findRepoRow(snapshot, 90, 3)?.gain).toBe(300);
  });

  it('全部窗口都未命中返回 null', () => {
    expect(findRepoRow(snapshot, 7, 999)).toBeNull();
  });

  it('窗口键完整覆盖：任意窗口下同一 id 都能解析', () => {
    const keys: WindowKey[] = [7, 14, 30, 90, 180];
    for (const w of keys) {
      expect(findRepoRow(snapshot, w, 4)).not.toBeNull();
    }
  });
});
