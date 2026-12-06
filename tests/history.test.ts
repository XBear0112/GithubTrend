import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { GitHubClient } from '../collector/github/client.js';
import { fetchHistoryById, fetchSeries, healthCheck } from '../collector/github/history.js';
import type { HistoryWeek } from '../collector/types.js';
import { diffDays, flattenHistory } from '../collector/windows.js';

const fixture = JSON.parse(
  readFileSync(fileURLToPath(new URL('./fixtures/history-react.json', import.meta.url)), 'utf8'),
) as HistoryWeek[];

const WEEK = 7 * 86_400;

function older(weeks: HistoryWeek[], shift: number): HistoryWeek[] {
  return weeks.map((w) => ({ ...w, week: w.week - shift * WEEK }));
}

function makeClient(
  responder: (url: string) => unknown,
): { client: GitHubClient; urls: string[] } {
  const urls: string[] = [];
  const fetchFn = (async (input: unknown): Promise<Response> => {
    const url = String(input);
    urls.push(url);
    return new Response(JSON.stringify(responder(url)), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    });
  }) as typeof fetch;
  const client = new GitHubClient({ fetch: fetchFn, sleep: async () => {}, now: () => 0 });
  return { client, urls };
}

describe('fetchHistoryById', () => {
  it('请求路径正确并返回周数组', async () => {
    const { client, urls } = makeClient(() => fixture);
    const weeks = await fetchHistoryById(client, 123, 1);
    expect(urls).toEqual(['https://api.github.com/repositories/123/stargazers/history?page=1']);
    expect(weeks.length).toBe(fixture.length);
    expect(weeks[0]).toEqual(fixture[0]);
  });

  it('响应非数组抛 TypeError', async () => {
    const { client } = makeClient(() => ({ message: 'nope' }));
    await expect(fetchHistoryById(client, 1)).rejects.toBeInstanceOf(TypeError);
  });
});

describe('fetchSeries', () => {
  it('withPage2=false 只取第 1 页', async () => {
    const { client, urls } = makeClient(() => fixture);
    const { series, coverageStart } = await fetchSeries(client, 5, false);
    expect(urls.length).toBe(1);
    expect(series.size).toBe(fixture.length * 7);
    expect(coverageStart).toBe(flattenHistory(fixture).coverageStart);
  });

  it('withPage2=true 合并第 2 页（更早 30 周）', async () => {
    const { client, urls } = makeClient((url) =>
      url.includes('page=2') ? older(fixture, 30) : fixture,
    );
    const first = flattenHistory(fixture);
    const { series, coverageStart } = await fetchSeries(client, 5, true);
    expect(urls.length).toBe(2);
    expect(series.size).toBe(fixture.length * 14);
    expect(diffDays(coverageStart, first.coverageStart)).toBe(-210);
    for (const [date, count] of first.series) expect(series.get(date)).toBe(count);
  });

  it('第 2 页为空数组时忽略', async () => {
    const { client } = makeClient((url) => (url.includes('page=2') ? [] : fixture));
    const { series, coverageStart } = await fetchSeries(client, 5, true);
    expect(series.size).toBe(fixture.length * 7);
    expect(coverageStart).toBe(flattenHistory(fixture).coverageStart);
  });
});

describe('healthCheck', () => {
  it('哨兵周数充足时返回展平序列', async () => {
    const { client, urls } = makeClient(() => fixture);
    const series = await healthCheck(client, ['react/react', 'torvalds/linux']);
    expect(urls).toEqual([
      'https://api.github.com/repos/react/react/stargazers/history',
      'https://api.github.com/repos/torvalds/linux/stargazers/history',
    ]);
    expect(series.length).toBe(2);
    expect(series[0]?.size).toBe(fixture.length * 7);
  });

  it('周数 < 26 抛错且信息含 health check 与仓库名', async () => {
    const { client } = makeClient(() => fixture.slice(0, 10));
    await expect(healthCheck(client, ['react/react'])).rejects.toThrow(/health check.*react\/react/);
  });
});
