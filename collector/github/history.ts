import type { DailySeries, HistoryWeek } from '../types.js';
import { flattenHistory, mergeSeries } from '../windows.js';
import type { GitHubClient } from './client.js';

const MIN_SENTINEL_WEEKS = 26;

export async function fetchHistoryById(
  client: GitHubClient,
  id: number,
  page = 1,
): Promise<HistoryWeek[]> {
  const { data } = await client.getJson<unknown>(`/repositories/${id}/stargazers/history?page=${page}`);
  if (!Array.isArray(data)) throw new TypeError(`history for repo ${id} page ${page} is not an array`);
  return data as HistoryWeek[];
}

export async function fetchHistoryByName(client: GitHubClient, fullName: string): Promise<HistoryWeek[]> {
  const { data } = await client.getJson<unknown>(`/repos/${fullName}/stargazers/history`);
  if (!Array.isArray(data)) throw new TypeError(`history for ${fullName} is not an array`);
  return data as HistoryWeek[];
}

/** 第 1 页（约 210 天）；withPage2 时用 mergeSeries 合并更早的第 2 页。 */
export async function fetchSeries(
  client: GitHubClient,
  id: number,
  withPage2: boolean,
): Promise<{ series: DailySeries; coverageStart: string }> {
  const first = flattenHistory(await fetchHistoryById(client, id, 1));
  if (!withPage2) return first;
  const page2 = await fetchHistoryById(client, id, 2);
  if (page2.length === 0) return first;
  return mergeSeries(first, flattenHistory(page2));
}

/** 哨兵健康检查：周数不足说明 history 接口语义已变，直接失败。 */
export async function healthCheck(
  client: GitHubClient,
  sentinels: readonly string[],
): Promise<DailySeries[]> {
  const out: DailySeries[] = [];
  for (const name of sentinels) {
    const weeks = await fetchHistoryByName(client, name);
    if (weeks.length < MIN_SENTINEL_WEEKS) {
      throw new Error(
        `health check failed for ${name}: expected >= ${MIN_SENTINEL_WEEKS} weeks, got ${weeks.length}`,
      );
    }
    out.push(flattenHistory(weeks).series);
  }
  return out;
}
