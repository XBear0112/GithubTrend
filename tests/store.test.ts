import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { gunzipSync } from 'node:zlib';
import { afterEach, describe, expect, it } from 'vitest';
import {
  loadBlocklist,
  readSnapshot,
  readState,
  writeOutput,
  type OutputPayload,
} from '../collector/store.js';
import type { Ledger } from '../collector/types.js';
import type { Snapshot } from '../shared/types.js';

const roots: string[] = [];

async function makeRoot(): Promise<string> {
  const root = await mkdtemp(path.join(os.tmpdir(), 'gt-store-'));
  roots.push(root);
  return root;
}

afterEach(async () => {
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true });
});

function snapshotOf(asOf: string): Snapshot {
  return { asOf, generatedAt: `${asOf}T00:00:00Z`, windows: { 7: [], 14: [], 30: [], 90: [], 180: [] } };
}

function payloadOf(asOf: string, ids: number[] = [1, 2]): OutputPayload {
  return {
    meta: {
      version: 1,
      asOf,
      generatedAt: `${asOf}T00:00:00Z`,
      ledgerDays: 1,
      scanned: ids.length,
      poolSize: ids.length,
      apiCalls: { search: 0, core: 0 },
      failures: 0,
      warnings: [],
    },
    snapshot: snapshotOf(asOf),
    repos: Object.fromEntries(
      ids.map((id) => [
        String(id),
        {
          id,
          name: `o/r${id}`,
          description: null,
          topics: [],
          license: null,
          homepage: null,
          createdAt: '2020-01-01',
          pushedAt: '2026-12-01',
          avatar: '',
        },
      ]),
    ),
    series: ids.map((id) => ({ id, start: '2026-11-01', days: [1, 2, 3] })),
    ledger: { dates: [asOf], counts: { '1': [10], '2': [20] } },
    pool: { '1': { addedAt: asOf, lowStreak: 0, lastGain30: 5 } },
  };
}

async function treeOf(dir: string): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  const walk = async (current: string, prefix: string): Promise<void> => {
    let entries;
    try {
      entries = await readdir(current, { withFileTypes: true });
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') return;
      throw err;
    }
    for (const entry of entries) {
      const rel = prefix === '' ? entry.name : `${prefix}/${entry.name}`;
      if (entry.isDirectory()) await walk(path.join(current, entry.name), rel);
      else out.set(rel, (await readFile(path.join(current, entry.name))).toString('base64'));
    }
  };
  await walk(dir, '');
  return out;
}

function textOf(tree: Map<string, string>, key: string): string {
  return Buffer.from(tree.get(key) ?? '', 'base64').toString('utf8');
}

async function leftovers(parent: string): Promise<string[]> {
  const names = await readdir(parent);
  return names.filter((n) => n.includes('.staging-') || n.includes('.old-'));
}

describe('writeOutput', () => {
  it('首次写入：目录不存在时直接创建，文件布局齐全', async () => {
    const root = await makeRoot();
    const dir = path.join(root, 'data');
    await writeOutput(dir, payloadOf('2026-12-01'));

    const tree = await treeOf(dir);
    expect([...tree.keys()].sort()).toEqual([
      'latest.json',
      'meta.json',
      'repos.json',
      'series/1.json',
      'series/2.json',
      'snapshots/2026-12-01.json',
      'snapshots/index.json',
      'state/ledger.json.gz',
      'state/pool.json',
    ]);
    expect(JSON.parse(textOf(tree, 'snapshots/index.json'))).toEqual(['2026-12-01']);
    expect(await leftovers(root)).toEqual([]);
  });

  it('再次写入：保留历史快照、index 去重升序、series 整体重建', async () => {
    const root = await makeRoot();
    const dir = path.join(root, 'data');
    await writeOutput(dir, payloadOf('2026-12-01', [1, 2]));
    await writeOutput(dir, payloadOf('2026-12-03', [3]));
    await writeOutput(dir, payloadOf('2026-12-01', [4]));

    const tree = await treeOf(dir);
    expect(JSON.parse(textOf(tree, 'snapshots/index.json'))).toEqual(['2026-12-01', '2026-12-03']);
    expect(tree.has('snapshots/2026-12-01.json')).toBe(true);
    expect(tree.has('snapshots/2026-12-03.json')).toBe(true);
    expect([...tree.keys()].filter((k) => k.startsWith('series/'))).toEqual(['series/4.json']);
    const latest = JSON.parse(textOf(tree, 'latest.json')) as Snapshot;
    expect(latest.asOf).toBe('2026-12-01');
  });

  it('includeState: false 时不写 state/', async () => {
    const root = await makeRoot();
    const dir = path.join(root, 'data');
    await writeOutput(dir, payloadOf('2026-12-01'), { includeState: false });
    const tree = await treeOf(dir);
    expect([...tree.keys()].some((k) => k.startsWith('state/'))).toBe(false);
  });

  it('.git 目录原样保留', async () => {
    const root = await makeRoot();
    const dir = path.join(root, 'data');
    await mkdir(path.join(dir, '.git', 'refs'), { recursive: true });
    await writeFile(path.join(dir, '.git', 'HEAD'), 'ref: refs/heads/main\n', 'utf8');
    await writeFile(path.join(dir, '.git', 'refs', 'main'), 'abc123\n', 'utf8');

    await writeOutput(dir, payloadOf('2026-12-01'));
    expect(await readFile(path.join(dir, '.git', 'HEAD'), 'utf8')).toBe('ref: refs/heads/main\n');
    expect(await readFile(path.join(dir, '.git', 'refs', 'main'), 'utf8')).toBe('abc123\n');
  });

  it('写入中途失败：原目录逐字节不变且无 staging 残留', async () => {
    const root = await makeRoot();
    const dir = path.join(root, 'data');
    await writeOutput(dir, payloadOf('2026-12-01'));
    const before = await treeOf(dir);

    let calls = 0;
    const exploding = {
      ...snapshotOf('2026-12-02'),
      toJSON(): Snapshot {
        calls += 1;
        // latest.json 写完后，snapshots/<asOf>.json 序列化时抛错 → staging 中已有部分文件
        if (calls === 2) throw new Error('boom during write');
        return snapshotOf('2026-12-02');
      },
    } as unknown as Snapshot;

    await expect(
      writeOutput(dir, { ...payloadOf('2026-12-02'), snapshot: exploding }),
    ).rejects.toThrow('boom during write');

    expect(await treeOf(dir)).toEqual(before);
    expect(await leftovers(root)).toEqual([]);
  });
});

describe('readState / readSnapshot / loadBlocklist', () => {
  it('ledger gzip 往返一致', async () => {
    const root = await makeRoot();
    const dir = path.join(root, 'data');
    const payload = payloadOf('2026-12-01');
    await writeOutput(dir, payload);

    const gz = await readFile(path.join(dir, 'state', 'ledger.json.gz'));
    expect(JSON.parse(gunzipSync(gz).toString('utf8')) as Ledger).toEqual(payload.ledger);

    const state = await readState(dir);
    expect(state.ledger).toEqual(payload.ledger);
    expect(state.pool).toEqual(payload.pool);
    expect(state.snapshotDates).toEqual(['2026-12-01']);
  });

  it('文件不存在时返回默认值', async () => {
    const root = await makeRoot();
    const state = await readState(path.join(root, 'nope'));
    expect(state).toEqual({ ledger: { dates: [], counts: {} }, pool: {}, snapshotDates: [] });
    expect(await readSnapshot(path.join(root, 'nope'), '2026-12-01')).toBeNull();
  });

  it('损坏 JSON 抛错，不静默重置', async () => {
    const root = await makeRoot();
    const dir = path.join(root, 'data');
    await writeOutput(dir, payloadOf('2026-12-01'));
    await writeFile(path.join(dir, 'state', 'pool.json'), '{ not json', 'utf8');
    await expect(readState(dir)).rejects.toThrow();

    await writeFile(path.join(dir, 'snapshots', '2026-12-01.json'), '<<<', 'utf8');
    await expect(readSnapshot(dir, '2026-12-01')).rejects.toThrow();
  });

  it('blocklist 结构不符抛 TypeError', async () => {
    const root = await makeRoot();
    const good = path.join(root, 'good.json');
    await writeFile(good, JSON.stringify({ repos: ['a/b'], owners: ['x'] }), 'utf8');
    expect(await loadBlocklist(good)).toEqual({ repos: ['a/b'], owners: ['x'] });

    const bad = path.join(root, 'bad.json');
    await writeFile(bad, JSON.stringify({ repos: 'a/b', owners: [] }), 'utf8');
    await expect(loadBlocklist(bad)).rejects.toBeInstanceOf(TypeError);

    const missingOwners = path.join(root, 'bad2.json');
    await writeFile(missingOwners, JSON.stringify({ repos: [] }), 'utf8');
    await expect(loadBlocklist(missingOwners)).rejects.toBeInstanceOf(TypeError);
  });
});

describe('writeOutput 紧凑 JSON', () => {
  it('产物为单行紧凑 JSON，无缩进与尾随换行', async () => {
    const root = await makeRoot();
    const dir = path.join(root, 'data');
    const payload = payloadOf('2026-12-01');
    await writeOutput(dir, payload);

    for (const rel of ['meta.json', 'latest.json', 'repos.json', 'series/1.json', 'snapshots/index.json']) {
      const raw = await readFile(path.join(dir, rel), 'utf8');
      expect(raw.includes('\n')).toBe(false);
      expect(raw.includes('  ')).toBe(false);
      expect(raw).toBe(JSON.stringify(JSON.parse(raw)));
    }
    expect(JSON.parse(await readFile(path.join(dir, 'meta.json'), 'utf8'))).toEqual(payload.meta);
    expect(await readFile(path.join(dir, 'latest.json'), 'utf8')).toBe(JSON.stringify(payload.snapshot));
  });
});

function snapshotWith(asOf: string, ids: number[]): Snapshot {
  const rows = ids.map((id) => ({
    id,
    name: `o/r${id}`,
    lang: null,
    stars: 100,
    gain: 10,
    prevGain: null,
    rel: null,
    createdAt: '2020-01-01',
    rankDelta: null,
  }));
  return {
    asOf,
    generatedAt: `${asOf}T00:00:00Z`,
    windows: { 7: rows, 14: [], 30: [], 90: [], 180: [] },
  };
}

function payloadWithIds(asOf: string, ids: number[], days: number[] = [1, 2, 3]): OutputPayload {
  const base = payloadOf(asOf, ids);
  return {
    ...base,
    snapshot: snapshotWith(asOf, ids),
    series: ids.map((id) => ({ id, start: '2026-11-01', days })),
  };
}

describe('writeOutput snapshotKeepDays', () => {
  it('非法 snapshotKeepDays 抛 RangeError，且不写盘、不建 staging', async () => {
    for (const bad of [0, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY]) {
      const root = await makeRoot();
      const dir = path.join(root, 'data');
      await expect(
        writeOutput(dir, payloadOf('2026-12-01'), { snapshotKeepDays: bad }),
      ).rejects.toBeInstanceOf(RangeError);
      await expect(readdir(root)).resolves.toEqual([]);
    }
  });

  it('裁剪过期快照并同步更新 index.json', async () => {
    const root = await makeRoot();
    const dir = path.join(root, 'data');
    await writeOutput(dir, payloadWithIds('2026-12-01', [1]));
    await writeOutput(dir, payloadWithIds('2026-12-03', [2]));
    await writeOutput(dir, payloadWithIds('2026-12-05', [3]), { snapshotKeepDays: 2 });

    const tree = await treeOf(dir);
    expect(JSON.parse(textOf(tree, 'snapshots/index.json'))).toEqual(['2026-12-05']);
    expect(tree.has('snapshots/2026-12-01.json')).toBe(false);
    expect(tree.has('snapshots/2026-12-03.json')).toBe(false);
    expect(tree.has('snapshots/2026-12-05.json')).toBe(true);
  });

  it('历史仓库在次日未上榜时保留；裁剪过期快照后自动清除；当天数据覆盖旧数据', async () => {
    const root = await makeRoot();
    const dir = path.join(root, 'data');
    await writeOutput(dir, payloadWithIds('2026-12-01', [1, 2], [1, 2, 3]));
    await writeOutput(dir, payloadWithIds('2026-12-05', [2], [9, 9, 9]));

    let tree = await treeOf(dir);
    expect(Object.keys(JSON.parse(textOf(tree, 'repos.json')) as Record<string, unknown>).sort()).toEqual(['1', '2']);
    expect(tree.has('series/1.json')).toBe(true);
    expect((JSON.parse(textOf(tree, 'series/2.json')) as { days: number[] }).days).toEqual([9, 9, 9]);

    await writeOutput(dir, payloadWithIds('2026-12-05', [2], [9, 9, 9]), { snapshotKeepDays: 2 });

    tree = await treeOf(dir);
    expect(Object.keys(JSON.parse(textOf(tree, 'repos.json')) as Record<string, unknown>)).toEqual(['2']);
    expect([...tree.keys()].filter((k) => k.startsWith('series/'))).toEqual(['series/2.json']);
  });
});

function payloadWith(asOf: string, snapshotIds: number[], repoIds: number[]): OutputPayload {
  const base = payloadOf(asOf, repoIds);
  return {
    ...base,
    snapshot: snapshotWith(asOf, snapshotIds),
    series: repoIds.map((id) => ({ id, start: '2026-11-01', days: [1, 2, 3] })),
  };
}

describe('writeOutput 保留集与裁剪边界（回归）', () => {
  it('cutoff 当天的快照保留，早于 cutoff 的快照被裁剪', async () => {
    const root = await makeRoot();
    const dir = path.join(root, 'data');
    await writeOutput(dir, payloadWith('2026-12-01', [1], [1]));
    await writeOutput(dir, payloadWith('2026-12-03', [2], [2]));
    // cutoff = addDays('2026-12-05', -(3 - 1)) = '2026-12-03'
    await writeOutput(dir, payloadWith('2026-12-05', [3], [3]), { snapshotKeepDays: 3 });

    const tree = await treeOf(dir);
    expect(tree.has('snapshots/2026-12-03.json')).toBe(true);
    expect(tree.has('snapshots/2026-12-01.json')).toBe(false);
    expect(JSON.parse(textOf(tree, 'snapshots/index.json'))).toEqual(['2026-12-03', '2026-12-05']);
    // 仅被裁剪快照独占的仓库随之淘汰
    expect(Object.keys(JSON.parse(textOf(tree, 'repos.json')) as Record<string, unknown>).sort()).toEqual(['2', '3']);
    expect([...tree.keys()].filter((k) => k.startsWith('series/')).sort()).toEqual(['series/2.json', 'series/3.json']);
  });

  it('当天写入对 repos.json 做字段级覆盖，而非仅保留 key', async () => {
    const root = await makeRoot();
    const dir = path.join(root, 'data');
    await writeOutput(dir, payloadWith('2026-12-01', [2], [2]));

    const next = payloadWith('2026-12-02', [2], [2]);
    const before = next.repos['2'];
    if (before === undefined) throw new Error('fixture missing repo 2');
    next.repos['2'] = { ...before, description: 'day2 description', pushedAt: '2026-12-02' };
    await writeOutput(dir, next);

    const tree = await treeOf(dir);
    const repos = JSON.parse(textOf(tree, 'repos.json')) as Record<
      string,
      { description: string | null; pushedAt: string }
    >;
    expect(Object.keys(repos)).toEqual(['2']);
    expect(repos['2']?.description).toBe('day2 description');
    expect(repos['2']?.pushedAt).toBe('2026-12-02');
  });

  it('新日期 asOf 尚未落盘时，仍按 payload.snapshot 保留旧 repos/series', async () => {
    const root = await makeRoot();
    const dir = path.join(root, 'data');
    // 首日：快照只含 1，但 repos/series 含 1 与 9
    await writeOutput(dir, payloadWith('2026-12-01', [1], [1, 9]));
    // 次日：新快照引用 1 与 9，payload 只重写 1；keepDays=1 裁掉全部历史快照，
    // 因此 retainedIds 只能来自内存中的 payload.snapshot。
    await writeOutput(dir, payloadWith('2026-12-02', [1, 9], [1]), { snapshotKeepDays: 1 });

    const tree = await treeOf(dir);
    expect(tree.has('snapshots/2026-12-01.json')).toBe(false);
    expect(JSON.parse(textOf(tree, 'snapshots/index.json'))).toEqual(['2026-12-02']);
    expect(Object.keys(JSON.parse(textOf(tree, 'repos.json')) as Record<string, unknown>).sort()).toEqual(['1', '9']);
    expect(tree.has('series/9.json')).toBe(true);
    expect([...tree.keys()].filter((k) => k.startsWith('series/')).sort()).toEqual(['series/1.json', 'series/9.json']);
  });
});
