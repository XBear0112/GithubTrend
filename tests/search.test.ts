import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { GitHubClient } from '../collector/github/client.js';
import { toCandidate } from '../collector/github/repo.js';
import { buildBaseQueries, sweep } from '../collector/github/search.js';
import { addDays, diffDays } from '../collector/windows.js';

const CFG = {
  newRepoMaxAgeDays: 180,
  newRepoMinStars: 200,
  activePushedDays: 30,
  activeMinStars: 1000,
};
const AS_OF = '2026-12-04';
const MAX_STARS = 10_000_000;

interface Req {
  q: string;
  perPage: number;
  page: number;
}

function range(q: string): { key: string; from: string; to: string } {
  const m = /(created|stars):([^\s]+)\.\.([^\s]+)/.exec(q);
  if (m === null) throw new Error(`no range in query: ${q}`);
  return { key: m[1]!, from: m[2]!, to: m[3]! };
}

function makeSearch(
  totalFn: (q: string) => number,
  opts: { incomplete?: (q: string) => boolean; fixture?: unknown } = {},
): { client: GitHubClient; reqs: Req[] } {
  const reqs: Req[] = [];
  const leafBase = new Map<string, number>();

  const fetchFn = (async (input: unknown): Promise<Response> => {
    const url = new URL(String(input), 'https://api.github.com');
    const q = url.searchParams.get('q') ?? '';
    const perPage = Number(url.searchParams.get('per_page'));
    const page = Number(url.searchParams.get('page'));
    reqs.push({ q, perPage, page });

    if (opts.fixture !== undefined) {
      return new Response(JSON.stringify(opts.fixture), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    }

    const total = totalFn(q);
    if (!leafBase.has(q)) leafBase.set(q, (leafBase.size + 1) * 1_000_000);
    const base = leafBase.get(q) ?? 0;
    const start = (page - 1) * perPage;
    const end = Math.min(total, start + perPage);
    const items: unknown[] = [];
    for (let i = start; i < end; i++) {
      items.push({
        id: base + i,
        full_name: `o/r${base + i}`,
        stargazers_count: 100 + i,
        created_at: '2020-01-01T00:00:00Z',
        pushed_at: '2026-12-01T00:00:00Z',
        owner: { avatar_url: 'https://avatars.example.invalid/x.png' },
      });
    }
    return new Response(
      JSON.stringify({ total_count: total, incomplete_results: opts.incomplete?.(q) ?? false, items }),
      { status: 200, headers: { 'content-type': 'application/json' } },
    );
  }) as typeof fetch;

  const client = new GitHubClient({
    fetch: fetchFn,
    sleep: async () => {},
    now: () => 0,
    searchMinIntervalMs: 0,
  });
  return { client, reqs };
}

describe('buildBaseQueries', () => {
  it('两组查询的切片维度与初始区间正确', () => {
    const [a, b] = buildBaseQueries(AS_OF, CFG);
    expect(a.base).toBe('stars:>=200 fork:false archived:false');
    expect(a.sliceKey).toBe('created');
    expect(a.from).toBe(addDays(AS_OF, -179));
    expect(a.to).toBe(AS_OF);
    expect(b.base).toBe(`pushed:>=${addDays(AS_OF, -29)} fork:false archived:false`);
    expect(b.sliceKey).toBe('stars');
    expect(b.from).toBe(1000);
    expect(b.to).toBe(MAX_STARS);
  });
});

describe('sweep 切片', () => {
  const totalFn = (q: string): number => {
    const r = range(q);
    if (r.key === 'created') return diffDays(r.to, r.from) > 20 ? 5000 : 300;
    return Number(r.to) - Number(r.from) > 100_000 ? 5000 : 300;
  };

  it('每个叶子 total <= 1000、页数正确、区间无重叠且并集等于初始区间', async () => {
    const { client, reqs } = makeSearch(totalFn);
    const { candidates } = await sweep(client, AS_OF, CFG);

    const probes = reqs.filter((r) => r.perPage === 1);
    expect(probes.length).toBeGreaterThan(0);
    expect(reqs.every((r) => r.perPage === 1 || r.perPage === 100)).toBe(true);

    const leafQs = [...new Set(reqs.filter((r) => r.perPage === 100).map((r) => r.q))];
    expect(leafQs.length).toBeGreaterThan(1);

    for (const q of leafQs) expect(totalFn(q)).toBeLessThanOrEqual(1000);
    for (const q of leafQs) {
      const pages = reqs.filter((r) => r.perPage === 100 && r.q === q).map((r) => r.page);
      const expected = Math.ceil(Math.min(totalFn(q), 1000) / 100);
      expect([...pages].sort((a, b) => a - b)).toEqual(
        Array.from({ length: expected }, (_, i) => i + 1),
      );
    }

    // created 叶子：按天覆盖 [asOf-179, asOf]，无重复
    const dayCount = new Map<string, number>();
    for (const q of leafQs.filter((x) => range(x).key === 'created')) {
      const r = range(q);
      for (let d = 0; d <= diffDays(r.to, r.from); d++) {
        const day = addDays(r.from, d);
        dayCount.set(day, (dayCount.get(day) ?? 0) + 1);
      }
    }
    expect([...dayCount.values()].every((n) => n === 1)).toBe(true);
    expect([...dayCount.keys()].sort()).toEqual(
      Array.from({ length: 180 }, (_, i) => addDays(AS_OF, -179 + i)).sort(),
    );

    // stars 叶子：区间连续且覆盖 [1000, 10000000]
    const starRanges = leafQs
      .filter((x) => range(x).key === 'stars')
      .map((x) => ({ lo: Number(range(x).from), hi: Number(range(x).to) }))
      .sort((a, b) => a.lo - b.lo);
    expect(starRanges[0]?.lo).toBe(1000);
    expect(starRanges[starRanges.length - 1]?.hi).toBe(MAX_STARS);
    for (let i = 1; i < starRanges.length; i++) {
      expect(starRanges[i]?.lo).toBe((starRanges[i - 1]?.hi ?? 0) + 1);
    }

    expect(candidates.size).toBeGreaterThan(0);
  });

  it('原子区间超过 1000 时只取前 1000 并记 warning', async () => {
    const atomicCfg = { ...CFG, activeMinStars: MAX_STARS };
    const { client, reqs } = makeSearch((q) => (q.includes(`stars:${MAX_STARS}..${MAX_STARS}`) ? 2500 : 100));
    const { candidates, warnings } = await sweep(client, AS_OF, atomicCfg);

    expect(warnings.some((w) => w.includes('atomic') && w.includes('2500'))).toBe(true);
    const atomicPages = reqs.filter(
      (r) => r.perPage === 100 && r.q.includes(`stars:${MAX_STARS}..${MAX_STARS}`),
    );
    expect(atomicPages.length).toBe(10);
    expect(candidates.size).toBe(1000 + 100);
  });

  it('incomplete_results 记 warning', async () => {
    const { client } = makeSearch(() => 100, { incomplete: (q) => q.includes('created:') });
    const { warnings } = await sweep(client, AS_OF, CFG);
    expect(warnings.some((w) => w.includes('incomplete_results'))).toBe(true);
  });

  it('maxCandidates 生效并提前停止', async () => {
    const full = makeSearch(totalFn);
    await sweep(full.client, AS_OF, CFG);

    const capped = makeSearch(totalFn);
    const { candidates } = await sweep(capped.client, AS_OF, CFG, { maxCandidates: 5 });

    expect(candidates.size).toBe(5);
    expect(capped.reqs.length).toBeLessThan(full.reqs.length);
  });
});

describe('toCandidate 映射', () => {
  const fixture = JSON.parse(
    readFileSync(fileURLToPath(new URL('./fixtures/search.json', import.meta.url)), 'utf8'),
  ) as { total_count: number; incomplete_results: boolean; items: Record<string, unknown>[] };

  it('fixture items 映射为 Candidate 字段正确', () => {
    expect(fixture.items.length).toBeGreaterThan(0);
    for (const item of fixture.items) {
      const c = toCandidate(item);
      const owner = item['owner'] as Record<string, unknown>;
      const license = item['license'] as Record<string, unknown> | null;
      expect(c.id).toBe(item['id']);
      expect(c.name).toBe(item['full_name']);
      expect(c.stars).toBe(item['stargazers_count']);
      expect(c.createdAt).toBe(String(item['created_at']).slice(0, 10));
      expect(c.pushedAt).toBe(String(item['pushed_at']).slice(0, 10));
      expect(c.avatar).toBe(owner['avatar_url']);
      expect(c.license).toBe(license === null ? null : license['spdx_id']);
      expect(c.lang).toBe(item['language']);
      expect(c.fork).toBe(item['fork'] === true);
      expect(c.archived).toBe(item['archived'] === true);
      expect(c.disabled).toBe(item['disabled'] === true);
      expect(c.topics).toEqual(Array.isArray(item['topics']) ? item['topics'] : []);
    }
  });

  it('缺关键字段抛 TypeError，缺省字段取默认值', () => {
    expect(() => toCandidate({ full_name: 'a/b', stargazers_count: 1, created_at: '2020-01-01T00:00:00Z' })).toThrow(TypeError);
    expect(() => toCandidate({ id: 1, stargazers_count: 1, created_at: '2020-01-01T00:00:00Z' })).toThrow(TypeError);
    expect(() => toCandidate({ id: 1, full_name: 'a/b', created_at: '2020-01-01T00:00:00Z' })).toThrow(TypeError);
    expect(() => toCandidate({ id: 1, full_name: 'a/b', stargazers_count: 1 })).toThrow(TypeError);

    const minimal = toCandidate({
      id: 7,
      full_name: 'a/b',
      stargazers_count: 42,
      created_at: '2020-01-01T00:00:00Z',
    });
    expect(minimal.disabled).toBe(false);
    expect(minimal.topics).toEqual([]);
    expect(minimal.license).toBeNull();
    expect(minimal.avatar).toBe('');
  });

  it('sweep 使用 fixture 响应时按 id 去重', async () => {
    const { client } = makeSearch(() => 0, { fixture });
    const { candidates, warnings } = await sweep(client, AS_OF, CFG);
    expect(candidates.size).toBe(new Set(fixture.items.map((i) => i['id'])).size);
    expect(warnings).toEqual([]);
  });
});
