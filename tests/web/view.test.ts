import { describe, expect, it } from 'vitest';
import type { RepoMeta, RepoRow, WindowKey } from '../../shared/types.js';
import {
  DEFAULT_STATE,
  NONE_LANG,
  STAR_BUCKETS,
  type StarBucket,
  type ViewState,
} from '../../web/src/lib/query.js';
import {
  languages,
  matchesStarBucket,
  selectRows,
  shiftDate,
  topTopics,
  windowStart,
} from '../../web/src/lib/view.js';

const AS_OF = '2026-12-04';

function row(over: Partial<RepoRow>): RepoRow {
  return {
    id: 1,
    name: 'owner/repo',
    lang: 'Go',
    stars: 1000,
    gain: 10,
    prevGain: 5,
    rel: 0.1,
    createdAt: '2020-01-01',
    rankDelta: null,
    ...over,
  };
}

/** 构造带 topics 的仓库元信息（多个 describe 共用）。 */
function metaOf(id: number, topics: string[]): RepoMeta {
  return {
    id,
    name: 'owner/repo-' + id,
    description: null,
    topics,
    license: null,
    homepage: null,
    createdAt: '2020-01-01',
    pushedAt: '2026-12-01',
    avatar: '',
  };
}

function state(over: Partial<ViewState> = {}): ViewState {
  return { ...DEFAULT_STATE, ...over };
}

function ctx(
  over: Partial<{
    asOf: string;
    repos: Record<string, RepoMeta> | null;
    topN: number;
    descZh: Readonly<Record<string, string>>;
  }> = {},
) {
  return { asOf: AS_OF, repos: null, topN: 100, ...over };
}

describe('日期工具', () => {
  it('shiftDate 跨月跨年正确', () => {
    expect(shiftDate('2026-12-04', -1)).toBe('2026-12-03');
    expect(shiftDate('2026-01-01', -1)).toBe('2025-12-31');
    expect(shiftDate('2024-03-01', -1)).toBe('2024-02-29');
  });

  it('windowStart = asOf - w + 1', () => {
    expect(windowStart(AS_OF, 7)).toBe('2026-11-28');
    expect(windowStart(AS_OF, 14)).toBe('2026-11-21');
    expect(windowStart(AS_OF, 180)).toBe('2026-06-08');
  });
});

describe('selectRows 过滤', () => {
  it('onlyNew 边界：createdAt >= asOf - w + 1 保留', () => {
    const rows = [
      row({ id: 1, createdAt: '2026-11-27' }),
      row({ id: 2, createdAt: '2026-11-28' }),
      row({ id: 3, createdAt: '2026-12-04' }),
    ];
    const got = selectRows(rows, state({ w: 7, onlyNew: true }), ctx());
    expect(got.map((r) => r.id).sort()).toEqual([2, 3]);
  });

  it('onlyNew 随窗口变化', () => {
    const rows = [row({ id: 1, createdAt: '2026-11-25' })];
    expect(selectRows(rows, state({ w: 7, onlyNew: true }), ctx())).toHaveLength(0);
    expect(selectRows(rows, state({ w: 14, onlyNew: true }), ctx())).toHaveLength(1);
  });

  it('语言精确匹配，__none__ 匹配 null', () => {
    const rows = [row({ id: 1, lang: 'Go' }), row({ id: 2, lang: 'go' }), row({ id: 3, lang: null })];
    expect(selectRows(rows, state({ lang: 'Go' }), ctx()).map((r) => r.id)).toEqual([1]);
    expect(selectRows(rows, state({ lang: NONE_LANG }), ctx()).map((r) => r.id)).toEqual([3]);
    expect(selectRows(rows, state({ lang: null }), ctx())).toHaveLength(3);
  });

  it('关键词：大小写不敏感，多词全部命中才保留', () => {
    const repos: Record<string, RepoMeta> = {
      '1': {
        id: 1,
        name: 'a/one',
        description: 'Fast CLI for Rust',
        topics: ['cli', 'rust'],
        license: null,
        homepage: null,
        createdAt: '2020-01-01',
        pushedAt: '2026-12-01',
        avatar: '',
      },
      '2': {
        id: 2,
        name: 'b/two',
        description: 'Fast parser',
        topics: ['parser'],
        license: null,
        homepage: null,
        createdAt: '2020-01-01',
        pushedAt: '2026-12-01',
        avatar: '',
      },
    };
    const rows = [row({ id: 1, name: 'a/one' }), row({ id: 2, name: 'b/two' })];
    const c = ctx({ repos });
    expect(selectRows(rows, state({ q: 'RUST' }), c).map((r) => r.id)).toEqual([1]);
    expect(selectRows(rows, state({ q: 'fast cli' }), c).map((r) => r.id)).toEqual([1]);
    expect(selectRows(rows, state({ q: 'fast parser' }), c).map((r) => r.id)).toEqual([2]);
    expect(selectRows(rows, state({ q: 'fast' }), c)).toHaveLength(2);
    expect(selectRows(rows, state({ q: 'cli rust' }), c).map((r) => r.id)).toEqual([1]);
    expect(selectRows(rows, state({ q: 'rust parser' }), c)).toHaveLength(0);
    // 名称同样可匹配，repos 缺失时只匹配名称
    expect(selectRows(rows, state({ q: 'b/two' }), ctx()).map((r) => r.id)).toEqual([2]);
  });

  it('关键词同时匹配中文描述映射，原文仍可匹配', () => {
    const repos: Record<string, RepoMeta> = {
      '1': {
        id: 1,
        name: 'a/one',
        description: 'Fast CLI for Rust',
        topics: ['cli'],
        license: null,
        homepage: null,
        createdAt: '2020-01-01',
        pushedAt: '2026-12-01',
        avatar: '',
      },
    };
    const rows = [row({ id: 1, name: 'a/one' })];
    const withMap = ctx({ repos, descZh: { 'a/one': 'Rust 命令行工具' } });
    expect(selectRows(rows, state({ q: '命令行' }), withMap).map((r) => r.id)).toEqual([1]);
    expect(selectRows(rows, state({ q: 'rust' }), withMap).map((r) => r.id)).toEqual([1]);
    // 未传映射时不应凭中文命中
    expect(selectRows(rows, state({ q: '命令行' }), ctx({ repos }))).toHaveLength(0);
  });

  it('关键词中的空白被忽略', () => {
    const rows = [row({ id: 1, name: 'a/one' })];
    expect(selectRows(rows, state({ q: '   ' }), ctx())).toHaveLength(1);
    expect(selectRows(rows, state({ q: 'a   one' }), ctx())).toHaveLength(1);
  });
});

describe('selectRows 排序与截断', () => {
  it('gain 降序', () => {
    const rows = [row({ id: 1, gain: 5 }), row({ id: 2, gain: 50 }), row({ id: 3, gain: 20 })];
    expect(selectRows(rows, state(), ctx()).map((r) => r.id)).toEqual([2, 3, 1]);
  });

  it('rel 降序且丢弃 rel 为 null 的行', () => {
    const rows = [
      row({ id: 1, rel: null }),
      row({ id: 2, rel: 0.5 }),
      row({ id: 3, rel: 0.9 }),
      row({ id: 4, rel: 0.1 }),
    ];
    expect(selectRows(rows, state({ sort: 'rel' }), ctx()).map((r) => r.id)).toEqual([3, 2, 4]);
  });

  it('accel 按 gain - prevGain 降序且丢弃 prevGain 为 null 的行', () => {
    const rows = [
      row({ id: 1, gain: 10, prevGain: null }),
      row({ id: 2, gain: 10, prevGain: 10 }),
      row({ id: 3, gain: 10, prevGain: 2 }),
      row({ id: 4, gain: 5, prevGain: 1 }),
    ];
    expect(selectRows(rows, state({ sort: 'accel' }), ctx()).map((r) => r.id)).toEqual([3, 4, 2]);
  });

  it('平局：stars 降序，再 id 升序', () => {
    const rows = [
      row({ id: 3, gain: 10, stars: 100 }),
      row({ id: 1, gain: 10, stars: 300 }),
      row({ id: 2, gain: 10, stars: 300 }),
      row({ id: 4, gain: 10, stars: 50 }),
    ];
    expect(selectRows(rows, state(), ctx()).map((r) => r.id)).toEqual([1, 2, 3, 4]);
  });

  it('先过滤后排序再截断 topN', () => {
    const rows = [
      row({ id: 1, gain: 100, lang: 'Go' }),
      row({ id: 2, gain: 90, lang: 'Rust' }),
      row({ id: 3, gain: 80, lang: 'Go' }),
      row({ id: 4, gain: 70, lang: 'Go' }),
    ];
    const got = selectRows(rows, state({ lang: 'Go' }), ctx({ topN: 2 }));
    expect(got.map((r) => r.id)).toEqual([1, 3]);
    expect(selectRows(rows, state(), ctx({ topN: 0 }))).toHaveLength(0);
  });

  it('不修改入参数组', () => {
    const rows = [row({ id: 1, gain: 1 }), row({ id: 2, gain: 9 })];
    const copy = [...rows];
    selectRows(rows, state(), ctx());
    expect(rows).toEqual(copy);
  });
});

describe('matchesStarBucket', () => {
  it('四个档位在全部临界值上互斥且无缝', () => {
    const cases: [number, StarBucket][] = [
      [0, 'lt1k'],
      [999, 'lt1k'],
      [1000, '1k-10k'],
      [9999, '1k-10k'],
      [10000, '10k-100k'],
      [99999, '10k-100k'],
      [100000, 'gt100k'],
    ];
    for (const [stars, expected] of cases) {
      for (const bucket of STAR_BUCKETS) {
        expect(matchesStarBucket(stars, bucket), `${stars} vs ${bucket}`).toBe(bucket === expected);
      }
    }
  });

  it('任意非负整数恰好命中一个档位', () => {
    for (const stars of [0, 1, 999, 1000, 5000, 9999, 10000, 50000, 99999, 100000, 1234567]) {
      const hits = STAR_BUCKETS.filter((bucket) => matchesStarBucket(stars, bucket));
      expect(hits).toHaveLength(1);
    }
  });
});

describe('topTopics', () => {
  it('repos 为 null、空行或 limit<=0 返回空数组', () => {
    const rows = [row({ id: 1 })];
    const repos = { '1': metaOf(1, ['rust']) };
    expect(topTopics(rows, null)).toEqual([]);
    expect(topTopics([], repos)).toEqual([]);
    expect(topTopics(rows, repos, 0)).toEqual([]);
    expect(topTopics(rows, repos, -1)).toEqual([]);
  });

  it('同一仓库内重复 topic 只计一次，并做去空白与小写', () => {
    const repos = {
      '1': metaOf(1, ['Rust', ' rust ', 'RUST', '', '  ']),
      '2': metaOf(2, ['rust', 'mcp']),
    };
    const rows = [row({ id: 1 }), row({ id: 2 })];
    expect(topTopics(rows, repos)).toEqual([
      { topic: 'rust', count: 2 },
      { topic: 'mcp', count: 1 },
    ]);
  });

  it('count 降序，平局按 topic 字典序升序，并按 limit 截断', () => {
    const repos = {
      '1': metaOf(1, ['b', 'a']),
      '2': metaOf(2, ['a', 'c']),
      '3': metaOf(3, ['a', 'b']),
    };
    const rows = [row({ id: 1 }), row({ id: 2 }), row({ id: 3 })];
    expect(topTopics(rows, repos)).toEqual([
      { topic: 'a', count: 3 },
      { topic: 'b', count: 2 },
      { topic: 'c', count: 1 },
    ]);
    expect(topTopics(rows, repos, 2).map((t) => t.topic)).toEqual(['a', 'b']);
    // 平局：count 相同按字典序
    const tie = { '1': metaOf(1, ['zeta']), '2': metaOf(2, ['alpha']) };
    expect(topTopics([row({ id: 1 }), row({ id: 2 })], tie).map((t) => t.topic)).toEqual([
      'alpha',
      'zeta',
    ]);
  });

  it('缺失 meta 的行被跳过', () => {
    const repos = { '1': metaOf(1, ['rust']) };
    expect(topTopics([row({ id: 1 }), row({ id: 2 })], repos)).toEqual([{ topic: 'rust', count: 1 }]);
  });
});

describe('selectRows：stars 与 topics', () => {
  it('stars 分档过滤', () => {
    const rows = [
      row({ id: 1, stars: 999 }),
      row({ id: 2, stars: 1000 }),
      row({ id: 3, stars: 10000 }),
      row({ id: 4, stars: 100000 }),
    ];
    const c = ctx();
    expect(selectRows(rows, state({ stars: 'lt1k' }), c).map((r) => r.id)).toEqual([1]);
    expect(selectRows(rows, state({ stars: '1k-10k' }), c).map((r) => r.id)).toEqual([2]);
    expect(selectRows(rows, state({ stars: '10k-100k' }), c).map((r) => r.id)).toEqual([3]);
    expect(selectRows(rows, state({ stars: 'gt100k' }), c).map((r) => r.id)).toEqual([4]);
    expect(selectRows(rows, state({ stars: null }), c)).toHaveLength(4);
  });

  it('topics 为 AND 交集语义，且与 stars 叠加', () => {
    const repos = {
      '1': metaOf(1, ['ai-agents', 'mcp']),
      '2': metaOf(2, ['AI-Agents']),
      '3': metaOf(3, ['mcp']),
    };
    const rows = [row({ id: 1, stars: 500 }), row({ id: 2, stars: 5000 }), row({ id: 3, stars: 500 })];
    const c = ctx({ repos });
    expect(selectRows(rows, state({ topics: ['ai-agents'] }), c).map((r) => r.id).sort()).toEqual([1, 2]);
    expect(selectRows(rows, state({ topics: ['ai-agents', 'mcp'] }), c).map((r) => r.id)).toEqual([1]);
    expect(
      selectRows(rows, state({ topics: ['ai-agents'], stars: 'lt1k' }), c).map((r) => r.id),
    ).toEqual([1]);
    expect(selectRows(rows, state({ topics: [] }), c)).toHaveLength(3);
  });

  it('repos 为 null 或行 meta 缺失时，选中 topics 的行被过滤掉', () => {
    const rows = [row({ id: 1 }), row({ id: 2 })];
    expect(selectRows(rows, state({ topics: ['rust'] }), ctx())).toHaveLength(0);
    const repos = { '1': metaOf(1, ['rust']) };
    expect(selectRows(rows, state({ topics: ['rust'] }), ctx({ repos })).map((r) => r.id)).toEqual([1]);
  });

  it('未规范化的 state.topics（大小写/空白/重复）也能正确匹配', () => {
    const repos = {
      '1': metaOf(1, ['ai-agents', 'mcp']),
      '2': metaOf(2, ['ai-agents']),
    };
    const rows = [row({ id: 1 }), row({ id: 2 })];
    const c = ctx({ repos });
    expect(selectRows(rows, state({ topics: ['AI-Agents'] }), c).map((r) => r.id).sort()).toEqual([1, 2]);
    expect(selectRows(rows, state({ topics: [' AI-Agents ', 'MCP'] }), c).map((r) => r.id)).toEqual([1]);
    expect(selectRows(rows, state({ topics: ['ai-agents', 'AI-AGENTS'] }), c).map((r) => r.id).sort()).toEqual([1, 2]);
    expect(selectRows(rows, state({ topics: ['   '] }), c)).toHaveLength(2);
  });
});

describe('languages', () => {
  it('count 降序、lang 字母序、null 最后', () => {
    const rows = [
      row({ id: 1, lang: 'Rust' }),
      row({ id: 2, lang: 'Go' }),
      row({ id: 3, lang: 'Go' }),
      row({ id: 4, lang: null }),
      row({ id: 5, lang: 'C' }),
      row({ id: 6, lang: 'C' }),
    ];
    expect(languages(rows)).toEqual([
      { lang: 'C', count: 2 },
      { lang: 'Go', count: 2 },
      { lang: 'Rust', count: 1 },
      { lang: null, count: 1 },
    ]);
  });

  it('空输入返回空数组', () => {
    expect(languages([])).toEqual([]);
  });

  it('窗口键类型不参与运行时行为（仅编译期）', () => {
    const w: WindowKey = 7;
    expect(windowStart(AS_OF, w)).toBe('2026-11-28');
  });
});
