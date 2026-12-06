import type { Candidate } from '../types.js';
import { addDays, diffDays } from '../windows.js';
import type { GitHubClient } from './client.js';
import { toCandidate } from './repo.js';

export interface SearchConfig {
  newRepoMaxAgeDays: number;
  newRepoMinStars: number;
  activePushedDays: number;
  activeMinStars: number;
}

export type Bound = string | number;

export interface QueryDesc {
  kind: 'new' | 'active';
  base: string;
  sliceKey: 'created' | 'stars';
  from: Bound;
  to: Bound;
}

interface SearchResponse {
  total_count?: number;
  incomplete_results?: boolean;
  items?: unknown[];
}

interface SweepContext {
  candidates: Map<number, Candidate>;
  warnings: string[];
  max: number | undefined;
  stopped: boolean;
}

const MAX_WINDOW = 1000;
const PAGE_SIZE = 100;
const MAX_STARS = 10_000_000;

/** 两组基础查询：A=新库按创建日期切片；B=活跃老库按 star 数切片。 */
export function buildBaseQueries(asOf: string, cfg: SearchConfig): [QueryDesc, QueryDesc] {
  const createdFrom = addDays(asOf, -(cfg.newRepoMaxAgeDays - 1));
  const pushedSince = addDays(asOf, -(cfg.activePushedDays - 1));
  return [
    {
      kind: 'new',
      base: `stars:>=${cfg.newRepoMinStars} fork:false archived:false`,
      sliceKey: 'created',
      from: createdFrom,
      to: asOf,
    },
    {
      kind: 'active',
      base: `pushed:>=${pushedSince} fork:false archived:false`,
      sliceKey: 'stars',
      from: cfg.activeMinStars,
      to: MAX_STARS,
    },
  ];
}

function queryString(desc: QueryDesc, from: Bound, to: Bound): string {
  return `${desc.base} ${desc.sliceKey}:${from}..${to}`;
}

function searchUrl(q: string, perPage: number, page: number): string {
  const params = new URLSearchParams({
    q,
    per_page: String(perPage),
    page: String(page),
    sort: 'stars',
    order: 'desc',
  });
  return `/search/repositories?${params.toString()}`;
}

function isAtomic(from: Bound, to: Bound): boolean {
  return from === to;
}

function midpoint(desc: QueryDesc, from: Bound, to: Bound): Bound {
  if (desc.sliceKey === 'created') {
    const span = diffDays(to as string, from as string);
    return addDays(from as string, Math.floor(span / 2));
  }
  return Math.floor(((from as number) + (to as number)) / 2);
}

function nextBound(desc: QueryDesc, mid: Bound): Bound {
  return desc.sliceKey === 'created' ? addDays(mid as string, 1) : (mid as number) + 1;
}

async function probe(
  client: GitHubClient,
  desc: QueryDesc,
  from: Bound,
  to: Bound,
  ctx: SweepContext,
): Promise<number> {
  const q = queryString(desc, from, to);
  const { data } = await client.getJson<SearchResponse>(searchUrl(q, 1, 1), { kind: 'search' });
  if (data.incomplete_results === true) ctx.warnings.push(`incomplete_results for query: ${q}`);
  return typeof data.total_count === 'number' && Number.isFinite(data.total_count) ? data.total_count : 0;
}

async function fetchLeaf(
  client: GitHubClient,
  desc: QueryDesc,
  from: Bound,
  to: Bound,
  total: number,
  ctx: SweepContext,
): Promise<void> {
  const q = queryString(desc, from, to);
  const take = Math.min(total, MAX_WINDOW);
  if (total > MAX_WINDOW) {
    ctx.warnings.push(`range ${desc.sliceKey}:${from}..${to} is atomic with ${total} results; truncated to ${MAX_WINDOW}`);
  }
  const pages = Math.ceil(take / PAGE_SIZE);
  for (let page = 1; page <= pages; page++) {
    const { data } = await client.getJson<SearchResponse>(searchUrl(q, PAGE_SIZE, page), { kind: 'search' });
    if (data.incomplete_results === true) ctx.warnings.push(`incomplete_results for query: ${q} page ${page}`);
    const items = Array.isArray(data.items) ? data.items : [];
    for (const item of items) {
      const candidate = toCandidate(item);
      ctx.candidates.set(candidate.id, candidate);
      if (ctx.max !== undefined && ctx.candidates.size >= ctx.max) {
        ctx.stopped = true;
        return;
      }
    }
  }
}

async function walk(
  client: GitHubClient,
  desc: QueryDesc,
  from: Bound,
  to: Bound,
  ctx: SweepContext,
): Promise<void> {
  if (ctx.stopped) return;
  const total = await probe(client, desc, from, to, ctx);
  if (total > MAX_WINDOW && !isAtomic(from, to)) {
    const mid = midpoint(desc, from, to);
    await walk(client, desc, from, mid, ctx);
    if (ctx.stopped) return;
    await walk(client, desc, nextBound(desc, mid), to, ctx);
    return;
  }
  await fetchLeaf(client, desc, from, to, total, ctx);
}

/** 两组查询按 id 去重合并；到达 maxCandidates 立即停止。 */
export async function sweep(
  client: GitHubClient,
  asOf: string,
  cfg: SearchConfig,
  opts: { maxCandidates?: number } = {},
): Promise<{ candidates: Map<number, Candidate>; warnings: string[] }> {
  const ctx: SweepContext = {
    candidates: new Map<number, Candidate>(),
    warnings: [],
    max: opts.maxCandidates,
    stopped: false,
  };
  for (const desc of buildBaseQueries(asOf, cfg)) {
    await walk(client, desc, desc.from, desc.to, ctx);
    if (ctx.stopped) break;
  }
  return { candidates: ctx.candidates, warnings: ctx.warnings };
}
