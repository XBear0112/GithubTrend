import { mkdtemp, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { RateLimitError } from '../collector/github/client.js';
import { run, type RunOptions } from '../collector/run.js';
import { addDays } from '../collector/windows.js';
import { WINDOW_KEYS, type Snapshot } from '../shared/types.js';
import { createFakeGitHub, type FakeGitHub, type FakeRepo } from './helpers/fakeGitHub.js';

const NOW = Date.parse('2026-12-06T00:00:00Z');
const roots: string[] = [];

afterEach(async () => {
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true });
});

function fakeRepos(n = 40): FakeRepo[] {
  return Array.from({ length: n }, (_, i) => ({
    id: i + 1,
    name: `owner/repo-${i + 1}`,
    stars: 1000 + (i + 1) * 100,
    createdAt: i % 5 === 0 ? addDays('2026-12-01', -(i + 1)) : '2019-01-01',
    pushedAt: '2026-12-01',
    lang: i % 3 === 0 ? 'TypeScript' : 'Go',
    daily: 1 + (i % 5),
  }));
}

async function makeEnv(): Promise<{ root: string; out: string; blocklistPath: string }> {
  const root = await mkdtemp(path.join(os.tmpdir(), 'gt-run-'));
  roots.push(root);
  const blocklistPath = path.join(root, 'blocklist.json');
  await writeFile(blocklistPath, JSON.stringify({ repos: [], owners: [] }), 'utf8');
  return { root, out: path.join(root, 'out'), blocklistPath };
}

function optsFor(
  env: { out: string; blocklistPath: string },
  fake: FakeGitHub,
  today: string,
): RunOptions {
  return {
    out: env.out,
    token: 'x',
    today,
    blocklistPath: env.blocklistPath,
    fetch: fake.fetch,
    sleep: async () => {},
    now: () => NOW,
    log: () => {},
  };
}

async function exists(target: string): Promise<boolean> {
  try {
    await stat(target);
    return true;
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return false;
    throw err;
  }
}

async function readJson<T>(file: string): Promise<T> {
  return JSON.parse(await readFile(file, 'utf8')) as T;
}

function apiCallsOf(fake: FakeGitHub): { search: number; core: number } {
  const search = fake.requests.filter((u) => u.includes('/search/repositories')).length;
  const core = fake.requests.filter(
    (u) => u.includes('api.github.com') && !u.includes('/search/') && !u.includes('/rate_limit'),
  ).length;
  return { search, core };
}

describe('run 端到端', () => {
  it('产物齐全、五个窗口非空、asOf 与 apiCalls 正确', async () => {
    const env = await makeEnv();
    const fake = createFakeGitHub({
      repos: fakeRepos(),
      trendingNames: ['owner/repo-1', 'Missing/Repo'],
    });

    const meta = await run(optsFor(env, fake, '2026-12-05'));

    expect(meta.asOf).toBe('2026-12-04');
    expect(meta.apiCalls).toEqual(apiCallsOf(fake));
    expect(meta.apiCalls.core).toBeGreaterThan(0);
    expect(meta.apiCalls.search).toBeGreaterThan(0);
    expect(meta.failures).toBe(0);
    expect(meta.warnings.some((w) => w.includes('Missing/Repo'))).toBe(true);

    for (const rel of [
      'meta.json',
      'latest.json',
      'snapshots/2026-12-04.json',
      'snapshots/index.json',
      'repos.json',
      'state/ledger.json.gz',
      'state/pool.json',
    ]) {
      expect(await exists(path.join(env.out, rel))).toBe(true);
    }

    const latest = await readJson<Snapshot>(path.join(env.out, 'latest.json'));
    for (const key of WINDOW_KEYS) expect(latest.windows[key].length).toBeGreaterThan(0);

    const snapshotIds = new Set<number>();
    for (const key of WINDOW_KEYS) for (const row of latest.windows[key]) snapshotIds.add(row.id);

    const repos = await readJson<Record<string, unknown>>(path.join(env.out, 'repos.json'));
    expect(Object.keys(repos).map(Number).sort((a, b) => a - b)).toEqual(
      [...snapshotIds].sort((a, b) => a - b),
    );

    const seriesFiles = await readdir(path.join(env.out, 'series'));
    expect(seriesFiles.length).toBe(snapshotIds.size);
    expect(new Set(seriesFiles)).toEqual(new Set([...snapshotIds].map((id) => `${id}.json`)));

    expect(await readJson<string[]>(path.join(env.out, 'snapshots', 'index.json'))).toEqual([
      '2026-12-04',
    ]);
  });

  it('第二天再跑：rankDelta 出现数值，index 与账本累积', async () => {
    const env = await makeEnv();
    const first = createFakeGitHub({ repos: fakeRepos() });
    await run(optsFor(env, first, '2026-12-05'));

    const second = createFakeGitHub({ repos: fakeRepos() });
    const meta = await run(optsFor(env, second, '2026-12-06'));

    expect(meta.asOf).toBe('2026-12-05');
    expect(meta.ledgerDays).toBe(2);

    const snap = await readJson<Snapshot>(path.join(env.out, 'latest.json'));
    const numeric = snap.windows[7].filter((r) => typeof r.rankDelta === 'number');
    expect(numeric.length).toBeGreaterThan(0);

    expect(await readJson<string[]>(path.join(env.out, 'snapshots', 'index.json'))).toEqual([
      '2026-12-04',
      '2026-12-05',
    ]);
  });

  it('健康检查失败 → 抛错且不写盘', async () => {
    const env = await makeEnv();
    const fake = createFakeGitHub({ repos: fakeRepos(), sentinelWeeks: 10 });
    await expect(run(optsFor(env, fake, '2026-12-05'))).rejects.toThrow(/health check/);
    expect(await exists(env.out)).toBe(false);
  });

  it('失败率超阈值 → 抛错且不写盘', async () => {
    const env = await makeEnv();
    const all = new Set(fakeRepos().map((r) => r.id));
    const fake = createFakeGitHub({ repos: fakeRepos(), failHistoryIds: all });
    await expect(run(optsFor(env, fake, '2026-12-05'))).rejects.toThrow(/failure ratio/);
    expect(await exists(env.out)).toBe(false);
  });

  it('dryRun 不写盘', async () => {
    const env = await makeEnv();
    const fake = createFakeGitHub({ repos: fakeRepos() });
    const meta = await run({ ...optsFor(env, fake, '2026-12-05'), dryRun: true });
    expect(meta.asOf).toBe('2026-12-04');
    expect(await exists(env.out)).toBe(false);
  });

  it('无 token 且无 limit → 抛错提示', async () => {
    const env = await makeEnv();
    await expect(run({ out: env.out, today: '2026-12-05' })).rejects.toThrow(/GH_PAT/);
  });

  it('配额不足 → RateLimitError 且不写盘', async () => {
    const env = await makeEnv();
    const fake = createFakeGitHub({ repos: fakeRepos(), coreRemaining: 100 });
    await expect(run(optsFor(env, fake, '2026-12-05'))).rejects.toBeInstanceOf(RateLimitError);
    expect(await exists(env.out)).toBe(false);
  });

  it('limit 生效：候选数被截断', async () => {
    const env = await makeEnv();
    const fake = createFakeGitHub({ repos: fakeRepos() });
    const meta = await run({ ...optsFor(env, fake, '2026-12-05'), limit: 5, dryRun: true });
    expect(meta.scanned).toBe(5);
    expect(meta.poolSize).toBeLessThanOrEqual(5);
  });

  it('缺失的 trending 仓库并发补抓，并按小写名去重', async () => {
    const env = await makeEnv();
    const fake = createFakeGitHub({
      repos: fakeRepos(),
      trendingNames: ['Missing/One', 'missing/one', 'Missing/Two'],
    });
    let inFlight = 0;
    let maxInFlight = 0;
    const base = fake.fetch;
    const isExtra = (url: string): boolean =>
      /api\.github\.com\/repos\//i.test(url) && !url.includes('/stargazers/history');
    const fetchFn = (async (input: unknown, init?: RequestInit): Promise<Response> => {
      const url = String(input);
      const tracked = isExtra(url);
      if (tracked) {
        inFlight += 1;
        maxInFlight = Math.max(maxInFlight, inFlight);
      }
      try {
        return await base(input as Parameters<typeof fetch>[0], init);
      } finally {
        if (tracked) inFlight -= 1;
      }
    }) as typeof fetch;

    const meta = await run({ ...optsFor(env, fake, '2026-12-05'), fetch: fetchFn });

    const extraCalls = fake.requests.filter((u) => isExtra(u));
    expect(new Set(extraCalls).size).toBe(2);
    expect(meta.warnings.filter((w) => w.includes('trending repo not found')).length).toBe(2);
    expect(maxInFlight).toBeGreaterThan(1);
  });

  it('extraCap 限制 trending 补抓数量', async () => {
    const env = await makeEnv();
    const fake = createFakeGitHub({
      repos: fakeRepos(),
      trendingNames: ['Missing/A', 'Missing/B', 'Missing/C'],
    });
    await run({ ...optsFor(env, fake, '2026-12-05'), limit: 2, dryRun: true });
    const extraCalls = fake.requests.filter(
      (u) => /api\.github\.com\/repos\//i.test(u) && !u.includes('/stargazers/history'),
    );
    expect(extraCalls.length).toBe(2);
  });
});

describe('run 配额缩池（回归）', () => {
  function noTokenOpts(
    env: { out: string; blocklistPath: string },
    fake: FakeGitHub,
    today: string,
    limit: number,
  ): RunOptions {
    return {
      out: env.out,
      today,
      limit,
      blocklistPath: env.blocklistPath,
      fetch: fake.fetch,
      sleep: async () => {},
      now: () => NOW,
      log: () => {},
    };
  }

  it('无 token + limit=5 + 预检 remaining=60 → 运行成功且 poolSize <= 5', async () => {
    const env = await makeEnv();
    const fake = createFakeGitHub({ repos: fakeRepos(), coreRemaining: 60 });

    const meta = await run(noTokenOpts(env, fake, '2026-12-05', 5));

    expect(meta.poolSize).toBeGreaterThan(0);
    expect(meta.poolSize).toBeLessThanOrEqual(5);
    expect(meta.scanned).toBe(5);
    expect(await exists(path.join(env.out, 'latest.json'))).toBe(true);
  });

  it('预检后已用 core 请求被扣除：remainingNow - reserve - page2Budget 为 0 时抛 RateLimitError', async () => {
    const env = await makeEnv();
    // 预检后健康检查消耗 3 次 core：803 - 3 = 800 = reserve(600) + page2(200) → cap = 0
    // 若不扣除已用请求，803 - 600 - 200 = 3 ≥ 1，不会抛错。
    const tight = createFakeGitHub({ repos: fakeRepos(), coreRemaining: 803 });
    await expect(run(optsFor(env, tight, '2026-12-05'))).rejects.toThrow(
      /remainingNow=800, reserve=600, page2Budget=200/,
    );
    await expect(run(optsFor(env, tight, '2026-12-05'))).rejects.toBeInstanceOf(RateLimitError);
    expect(await exists(env.out)).toBe(false);

    // 多 1 次配额即可运行（cap = 1）
    const generous = createFakeGitHub({ repos: fakeRepos(), coreRemaining: 804 });
    const meta = await run({ ...optsFor(env, generous, '2026-12-05'), dryRun: true });
    expect(meta.poolSize).toBe(1);
  });

  it('第 2 页请求次数 <= page2Budget', async () => {
    const env = await makeEnv();
    const fake = createFakeGitHub({ repos: fakeRepos(), coreRemaining: 5000 });
    await run(noTokenOpts(env, fake, '2026-12-05', 5));

    const page2Limited = fake.requests.filter((u) => u.includes('page=2')).length;
    expect(page2Limited).toBeGreaterThan(0);
    expect(page2Limited).toBeLessThanOrEqual(5);

    const env2 = await makeEnv();
    const fake2 = createFakeGitHub({ repos: fakeRepos() });
    const meta2 = await run({ ...optsFor(env2, fake2, '2026-12-05'), dryRun: true });
    const page2Full = fake2.requests.filter((u) => u.includes('page=2')).length;
    expect(page2Full).toBe(Math.min(meta2.poolSize, 200));
  });
});
