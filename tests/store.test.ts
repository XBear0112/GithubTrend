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
