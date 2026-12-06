import type { HistoryWeek } from '../../collector/types.js';

export interface FakeRepo {
  id: number;
  name: string;
  stars: number;
  createdAt: string;
  pushedAt: string;
  lang: string | null;
  /** 每日 star 基线（> 0，保证各窗口都有增量） */
  daily: number;
}

export interface FakeGitHubOptions {
  repos: FakeRepo[];
  /** 序列覆盖的最后一天（含），默认 2026-12-06（周日） */
  lastDate?: string;
  coreRemaining?: number;
  searchRemaining?: number;
  /** 哨兵返回的周数，默认 30 */
  sentinelWeeks?: number;
  /** 每页周数，默认 30 */
  historyWeeks?: number;
  /** 这些 id 的 history 接口返回 500 */
  failHistoryIds?: Set<number>;
  trendingNames?: string[];
  trendingStatus?: number;
}

export interface FakeGitHub {
  fetch: typeof fetch;
  requests: string[];
}

const DAY = 86_400;

function sundayOf(date: string): number {
  const ms = Date.parse(`${date}T00:00:00Z`);
  const dow = new Date(ms).getUTCDay();
  return Math.round(ms / 1000) - dow * DAY;
}

function buildWeeks(lastWeek: number, count: number, offsetWeeks: number, daily: number): HistoryWeek[] {
  const weeks: HistoryWeek[] = [];
  for (let i = 0; i < count; i++) {
    const idx = offsetWeeks + i;
    const days = [0, 1, 2, 3, 4, 5, 6].map((d) => daily + ((idx + d) % 3));
    weeks.push({
      week: lastWeek - idx * 7 * DAY,
      total: days.reduce((a, b) => a + b, 0),
      days,
    });
  }
  return weeks;
}

function apiRepo(r: FakeRepo): Record<string, unknown> {
  return {
    id: r.id,
    full_name: r.name,
    description: `desc of ${r.name}`,
    topics: ['fake', 'test'],
    language: r.lang,
    license: { spdx_id: 'MIT' },
    homepage: null,
    created_at: `${r.createdAt}T00:00:00Z`,
    pushed_at: `${r.pushedAt}T00:00:00Z`,
    stargazers_count: r.stars,
    fork: false,
    archived: false,
    disabled: false,
    owner: { avatar_url: `https://avatars.example.invalid/${r.id}.png` },
  };
}

function matches(q: string, r: FakeRepo): boolean {
  const created = /created:(\d{4}-\d{2}-\d{2})\.\.(\d{4}-\d{2}-\d{2})/.exec(q);
  if (created !== null && (r.createdAt < created[1]! || r.createdAt > created[2]!)) return false;
  const starsRange = /stars:(\d+)\.\.(\d+)/.exec(q);
  if (starsRange !== null) {
    const lo = Number(starsRange[1]);
    const hi = Number(starsRange[2]);
    if (r.stars < lo || r.stars > hi) return false;
  }
  const starsMin = /stars:>=(\d+)/.exec(q);
  if (starsMin !== null && r.stars < Number(starsMin[1])) return false;
  const pushed = /pushed:>=(\d{4}-\d{2}-\d{2})/.exec(q);
  if (pushed !== null && r.pushedAt < pushed[1]!) return false;
  return true;
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

function trendingHtml(names: readonly string[]): string {
  const rows = names
    .map((n) => `<article class="Box-row"><h2><a href="/${n}">${n}</a></h2></article>`)
    .join('');
  return `<html><body>${rows}</body></html>`;
}

export function createFakeGitHub(opts: FakeGitHubOptions): FakeGitHub {
  const requests: string[] = [];
  const lastWeek = sundayOf(opts.lastDate ?? '2026-12-06');
  const weeksPerPage = opts.historyWeeks ?? 30;
  const sentinelWeeks = opts.sentinelWeeks ?? 30;
  const byId = new Map(opts.repos.map((r) => [r.id, r]));
  const byName = new Map(opts.repos.map((r) => [r.name.toLowerCase(), r]));
  const failIds = opts.failHistoryIds ?? new Set<number>();
  const trendingNames = opts.trendingNames ?? [];

  const fetchFn = (async (input: unknown): Promise<Response> => {
    const url =
      typeof input === 'string'
        ? input
        : input instanceof URL
          ? input.toString()
          : String((input as { url?: string }).url ?? input);
    requests.push(url);

    if (url.includes('/rate_limit')) {
      return jsonResponse({
        resources: {
          core: { limit: 5000, remaining: opts.coreRemaining ?? 5000, reset: 0 },
          search: { limit: 30, remaining: opts.searchRemaining ?? 30, reset: 0 },
        },
      });
    }

    if (url.includes('/search/repositories')) {
      const parsed = new URL(url);
      const q = parsed.searchParams.get('q') ?? '';
      const perPage = Number(parsed.searchParams.get('per_page'));
      const page = Number(parsed.searchParams.get('page'));
      const hits = opts.repos.filter((r) => matches(q, r)).sort((a, b) => b.stars - a.stars);
      const start = (page - 1) * perPage;
      const items = hits.slice(start, start + perPage).map(apiRepo);
      return jsonResponse({ total_count: hits.length, incomplete_results: false, items });
    }

    const byIdHistory = /\/repositories\/(\d+)\/stargazers\/history/.exec(url);
    if (byIdHistory !== null) {
      const id = Number(byIdHistory[1]);
      if (failIds.has(id)) return jsonResponse({ message: 'boom' }, 500);
      const repo = byId.get(id);
      const daily = repo?.daily ?? 1;
      const page = Number(new URL(url).searchParams.get('page') ?? '1');
      return jsonResponse(buildWeeks(lastWeek, weeksPerPage, (page - 1) * weeksPerPage, daily));
    }

    const byNameHistory = /\/repos\/([^/]+\/[^/]+)\/stargazers\/history/.exec(url);
    if (byNameHistory !== null) {
      return jsonResponse(buildWeeks(lastWeek, sentinelWeeks, 0, 50));
    }

    const repoPath = /\/repos\/([^/]+\/[^/?]+)$/.exec(url);
    if (repoPath !== null) {
      const repo = byName.get(repoPath[1]!.toLowerCase());
      if (repo === undefined) return jsonResponse({ message: 'Not Found' }, 404);
      return jsonResponse(apiRepo(repo));
    }

    if (url.includes('github.com/trending')) {
      return new Response(trendingHtml(trendingNames), { status: opts.trendingStatus ?? 200 });
    }

    return jsonResponse({ message: `unrouted: ${url}` }, 404);
  }) as typeof fetch;

  return { fetch: fetchFn, requests };
}
