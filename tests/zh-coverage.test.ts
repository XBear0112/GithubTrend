import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import {
  analyzeZhCoverage,
  formatCoverageReport,
  isDirectRun,
  loadDictFile,
  loadReposFile,
  loadSnapshotFile,
  parseCliArgs,
  readJsonFile,
  resolveDataDir,
} from '../collector/zh-coverage.js';
import type { RepoMeta, RepoRow, Snapshot, WindowKey } from '../shared/types.js';

function row(over: Partial<RepoRow>): RepoRow {
  return {
    id: 1,
    name: 'a/one',
    lang: 'Go',
    stars: 1000,
    gain: 10,
    prevGain: null,
    rel: null,
    createdAt: '2020-01-01',
    rankDelta: null,
    ...over,
  };
}

function meta(id: number, name: string, description: string | null): RepoMeta {
  return {
    id,
    name,
    description,
    topics: [],
    license: null,
    homepage: null,
    createdAt: '2020-01-01',
    pushedAt: '2026-12-01',
    avatar: '',
  };
}

const repos: Record<string, RepoMeta> = {
  '1': meta(1, 'a/one', 'first english'),
  '2': meta(2, 'b/two', null),
  '3': meta(3, 'c/three', 'third english'),
};

const snapshot: Snapshot = {
  asOf: '2026-12-08',
  generatedAt: '2026-12-08T00:00:00Z',
  windows: {
    7: [
      row({ id: 1, name: 'a/one', gain: 30, stars: 100 }),
      row({ id: 2, name: 'b/two', gain: 20, stars: 200 }),
      row({ id: 3, name: 'c/three', gain: 10, stars: 300 }),
    ],
    14: [row({ id: 1, name: 'a/one', gain: 40, stars: 100 })],
    30: [],
    90: [],
    180: [],
  },
};

const dict: Record<string, string> = {
  'a/one': '中文一',
  'b/two': '   ',
  'B/Two': '大小写漂移',
  'zz/unused': '未使用',
};

describe('analyzeZhCoverage', () => {
  it('精确键命中才算覆盖，空白值不计', () => {
    const report = analyzeZhCoverage(snapshot, repos, dict);
    expect(report.asOf).toBe('2026-12-08');
    // 'b/two' 为空白值不计入有效条目；'B/Two' 与 'zz/unused' 有效
    expect(report.dictEntries).toBe(3);
    const w7 = report.windows.find((w) => w.window === 7);
    expect(w7).toEqual({
      window: 7,
      total: 3,
      covered: 1,
      coveragePct: 33.3,
      topGainTotal: 3,
      topGainCovered: 1,
      topGainPct: 33.3,
    });
  });

  it('覆盖全部 5 个窗口，空窗口百分比为 0，union 按 id 去重', () => {
    const report = analyzeZhCoverage(snapshot, repos, dict);
    expect(report.windows.map((w) => w.window)).toEqual([7, 14, 30, 90, 180]);
    const empty = report.windows.filter((w) => w.total === 0);
    expect(empty).toHaveLength(3);
    for (const w of empty) {
      expect(w.coveragePct).toBe(0);
      expect(w.topGainTotal).toBe(0);
      expect(w.topGainPct).toBe(0);
    }
    // id=1 同时出现在 7 与 14 窗口，union 只能计一次
    expect(report.union).toEqual({ total: 3, covered: 1, coveragePct: 33.3 });
  });

  it('topN 截断影响 topGain 统计', () => {
    const one = analyzeZhCoverage(snapshot, repos, dict, { topN: 1 }).windows.find((w) => w.window === 7);
    expect(one?.topGainTotal).toBe(1);
    expect(one?.topGainCovered).toBe(1);
    expect(one?.topGainPct).toBe(100);
    const two = analyzeZhCoverage(snapshot, repos, dict, { topN: 2 }).windows.find((w) => w.window === 7);
    expect(two?.topGainTotal).toBe(2);
    expect(two?.topGainCovered).toBe(1);
    expect(two?.topGainPct).toBe(50);
  });

  it('caseOnlyMismatches 提示大小写漂移，unusedDictKeys 字典序排序', () => {
    const report = analyzeZhCoverage(snapshot, repos, dict);
    expect(report.caseOnlyMismatches).toEqual(['b/two']);
    expect(report.unusedDictKeys).toEqual(['B/Two', 'zz/unused']);
  });

  it('缺失清单按 gain 降序、stars 降序、id 升序，limit 截断', () => {
    const report = analyzeZhCoverage(snapshot, repos, dict);
    expect(report.targetWindow).toBe(7);
    expect(report.missingTotal).toBe(2);
    expect(report.missing.map((m) => m.name)).toEqual(['b/two', 'c/three']);
    expect(report.missing[0]?.description).toBeNull();
    expect(report.missing[1]?.description).toBe('third english');

    expect(analyzeZhCoverage(snapshot, repos, dict, { limit: 1 }).missing).toHaveLength(1);
    expect(analyzeZhCoverage(snapshot, repos, dict, { limit: 0 }).missing).toHaveLength(2);
    expect(analyzeZhCoverage(snapshot, repos, dict, { window: 14 }).missing).toHaveLength(0);
  });

  it('非法参数一律抛 RangeError', () => {
    expect(() => analyzeZhCoverage(snapshot, repos, dict, { window: 8 as WindowKey })).toThrow(RangeError);
    expect(() => analyzeZhCoverage(snapshot, repos, dict, { limit: -1 })).toThrow(RangeError);
    expect(() => analyzeZhCoverage(snapshot, repos, dict, { limit: 1.5 })).toThrow(RangeError);
    expect(() => analyzeZhCoverage(snapshot, repos, dict, { limit: Number.NaN })).toThrow(RangeError);
    expect(() => analyzeZhCoverage(snapshot, repos, dict, { limit: Number.POSITIVE_INFINITY })).toThrow(
      RangeError,
    );
    expect(() => analyzeZhCoverage(snapshot, repos, dict, { topN: 0 })).toThrow(RangeError);
    expect(() => analyzeZhCoverage(snapshot, repos, dict, { topN: 1.5 })).toThrow(RangeError);
  });
});

describe('formatCoverageReport', () => {
  it('输出摘要表、缺失清单与提示段落', () => {
    const text = formatCoverageReport(analyzeZhCoverage(snapshot, repos, dict));
    expect(text).toContain('asOf 2026-12-08');
    expect(text).toContain('| 7 | 3 | 1 | 33.3% |');
    expect(text).toContain('| union | 3 | 1 | 33.3% |');
    expect(text).toContain('大小写偏差');
    expect(text).toContain('b/two');
    expect(text).toContain('c/three');
    expect(text).toContain('zz/unused');
  });

  it('无缺失时输出 none', () => {
    const full = analyzeZhCoverage(snapshot, repos, { 'a/one': 'x', 'b/two': 'y', 'c/three': 'z' });
    expect(formatCoverageReport(full)).toContain('none');
  });
});

describe('parseCliArgs', () => {
  it('默认参数', () => {
    expect(parseCliArgs([])).toEqual({
      dataDir: null,
      dictFile: 'config/descriptions.zh.json',
      window: 7,
      limit: 50,
      json: false,
    });
  });

  it('解析全部受支持参数', () => {
    expect(
      parseCliArgs(['--data', 'tmp', '--dict', 'd.json', '--window', '30', '--limit', '0', '--json']),
    ).toEqual({ dataDir: 'tmp', dictFile: 'd.json', window: 30, limit: 0, json: true });
  });

  it('未知参数与缺值抛 Error，非法数值抛 RangeError', () => {
    expect(() => parseCliArgs(['--nope'])).toThrow(Error);
    expect(() => parseCliArgs(['--data'])).toThrow(Error);
    expect(() => parseCliArgs(['--window', '8'])).toThrow(RangeError);
    expect(() => parseCliArgs(['--limit', '-1'])).toThrow(RangeError);
    expect(() => parseCliArgs(['--limit', 'abc'])).toThrow(RangeError);
  });
});

describe('文件读取与数据目录解析', () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'zh-coverage-'));

  afterAll(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  it('读取合法 JSON 并完成端到端统计', () => {
    const snapFile = path.join(dir, 'latest.json');
    const reposFile = path.join(dir, 'repos.json');
    const dictFile = path.join(dir, 'descriptions.zh.json');
    writeFileSync(snapFile, JSON.stringify(snapshot), 'utf8');
    writeFileSync(reposFile, JSON.stringify(repos), 'utf8');
    writeFileSync(dictFile, JSON.stringify(dict), 'utf8');

    const loaded = readJsonFile<Snapshot>(snapFile);
    const loadedRepos = readJsonFile<Record<string, RepoMeta>>(reposFile);
    const loadedDict = readJsonFile<Record<string, string>>(dictFile);
    const report = analyzeZhCoverage(loaded, loadedRepos, loadedDict);
    expect(report.union.total).toBe(3);
    expect(report.missingTotal).toBe(2);
  });

  it('JSON 损坏必须抛错，不得静默降级', () => {
    const bad = path.join(dir, 'broken.json');
    writeFileSync(bad, '{ "asOf": ', 'utf8');
    expect(() => readJsonFile(bad)).toThrow(SyntaxError);
  });

  it('文件不存在必须抛错', () => {
    expect(() => readJsonFile(path.join(dir, 'nope.json'))).toThrow(Error);
  });

  it('显式 --data 原样透传', () => {
    expect(resolveDataDir('custom-dir')).toBe('custom-dir');
  });

  it('resolveDataDir 默认分支：探测 .data/latest.json，存在用 .data，否则回退 web/public/data', () => {
    const probed: string[] = [];
    expect(
      resolveDataDir(null, (file) => {
        probed.push(file);
        return true;
      }),
    ).toBe('.data');
    expect(probed).toEqual([path.join('.data', 'latest.json')]);
    expect(resolveDataDir(null, () => false)).toBe('web/public/data');
  });

  it('边界校验：顶层非对象（null / 数组 / 标量）一律抛 TypeError', () => {
    const files: [string, unknown][] = [
      ['null.json', null],
      ['array.json', []],
      ['scalar.json', 42],
    ];
    for (const [name, value] of files) {
      const file = path.join(dir, name);
      writeFileSync(file, JSON.stringify(value), 'utf8');
      expect(() => loadDictFile(file), name).toThrow(TypeError);
      expect(() => loadReposFile(file), name).toThrow(TypeError);
      expect(() => loadSnapshotFile(file), name).toThrow(TypeError);
    }
  });

  it('边界校验：词典值必须是字符串', () => {
    const file = path.join(dir, 'bad-dict.json');
    writeFileSync(file, JSON.stringify({ 'a/one': 123 }), 'utf8');
    expect(() => loadDictFile(file)).toThrow(TypeError);
  });

  it('边界校验：快照缺 asOf / windows 或窗口值非数组一律抛 TypeError', () => {
    const noAsOf = path.join(dir, 'no-asof.json');
    writeFileSync(noAsOf, JSON.stringify({ windows: {} }), 'utf8');
    expect(() => loadSnapshotFile(noAsOf)).toThrow(TypeError);

    const badAsOf = path.join(dir, 'bad-asof.json');
    writeFileSync(badAsOf, JSON.stringify({ asOf: 1, windows: {} }), 'utf8');
    expect(() => loadSnapshotFile(badAsOf)).toThrow(TypeError);

    const noWindows = path.join(dir, 'no-windows.json');
    writeFileSync(noWindows, JSON.stringify({ asOf: '2026-12-08' }), 'utf8');
    expect(() => loadSnapshotFile(noWindows)).toThrow(TypeError);

    const badWindow = path.join(dir, 'bad-window.json');
    writeFileSync(badWindow, JSON.stringify({ asOf: '2026-12-08', windows: { '7': {} } }), 'utf8');
    expect(() => loadSnapshotFile(badWindow)).toThrow(TypeError);
  });

  it('合法快照通过校验并保留窗口数据', () => {
    const file = path.join(dir, 'ok-snapshot.json');
    writeFileSync(file, JSON.stringify(snapshot), 'utf8');
    const loaded = loadSnapshotFile(file);
    expect(loaded.asOf).toBe('2026-12-08');
    expect(loaded.windows[7]).toHaveLength(3);
    expect(loaded.windows[30]).toEqual([]);
  });

  it('isDirectRun：Windows 盘符大小写不敏感，非 Windows 原样比对', () => {
    const base = path.resolve('collector', 'zh-coverage.ts');
    expect(isDirectRun(base, base)).toBe(true);
    expect(isDirectRun(base, base.toUpperCase(), 'win32')).toBe(true);
    expect(isDirectRun(base, base.toUpperCase(), 'linux')).toBe(false);
    expect(isDirectRun(undefined, base)).toBe(false);
  });
});
