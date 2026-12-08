import { config } from '../shared/config.js';
import { WINDOW_KEYS, type Meta, type RepoMeta, type SeriesFile } from '../shared/types.js';
import { GitHubClient, NotFoundError, RateLimitError } from './github/client.js';
import { fetchSeries, healthCheck } from './github/history.js';
import { fetchRepo } from './github/repo.js';
import { sweep } from './github/search.js';
import { ledgerDays, updateLedger } from './ledger.js';
import { selectPool, updatePool } from './pool.js';
import { buildSnapshot } from './rank.js';
import { loadBlocklist, readSnapshot, readState, writeOutput } from './store.js';
import { fetchTrending } from './trending.js';
import type { Candidate, RepoStat } from './types.js';
import { addDays, detectAsOf, toDateStr, windowGain } from './windows.js';

export interface RunOptions {
  out: string;
  limit?: number;
  dryRun?: boolean;
  today?: string;
  token?: string;
  fetch?: typeof fetch;
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
  log?: (msg: string) => void;
  blocklistPath?: string;
}

function messageOf(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

export async function run(opts: RunOptions): Promise<Meta> {
  const cfg = config;
  const now = opts.now ?? Date.now;
  const sleep = opts.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  const log = opts.log ?? (() => {});
  const warnings: string[] = [];

  if (opts.token === undefined && opts.limit === undefined) {
    throw new Error('no token: set GH_PAT or GITHUB_TOKEN, or pass --limit to run with a small candidate cap');
  }

  const today = opts.today ?? toDateStr(new Date(now()));
  const client = new GitHubClient({
    token: opts.token,
    fetch: opts.fetch,
    sleep,
    now,
    concurrency: cfg.concurrency,
    searchMinIntervalMs: cfg.searchMinIntervalMs,
    maxRateLimitWaitMs: cfg.maxRateLimitWaitMs,
    requestTimeoutMs: cfg.requestTimeoutMs,
  });

  // 2. 配额预检（LESSONS：先 /rate_limit 再按配额缩池）
  const quota = await client.rateLimit();
  log(`quota: core=${quota.core.remaining} search=${quota.search.remaining}`);

  // 3. 健康检查 + asOf 判定
  const sentinelSeries = await healthCheck(client, cfg.sentinels);
  const asOf = detectAsOf(sentinelSeries, today);
  log(`asOf=${asOf}`);

  // 4. 既有状态与黑名单
  const state = await readState(opts.out);
  const blocklist = await loadBlocklist(opts.blocklistPath ?? 'config/blocklist.json');

  // 5. 候选扫描
  const swept = await sweep(client, asOf, cfg, { maxCandidates: opts.limit });
  const candidates = swept.candidates;
  warnings.push(...swept.warnings);
  log(`swept ${candidates.size} candidates`);

  // 6. trending：命中候选直接入池，未命中的补抓仓库详情
  const trending = await fetchTrending(opts.fetch ?? globalThis.fetch, cfg, sleep);
  warnings.push(...trending.warnings);
  const byLowerName = new Map<string, Candidate>();
  for (const c of candidates.values()) byLowerName.set(c.name.toLowerCase(), c);

  const trendingIds = new Set<number>();
  const extraCap = Math.min(cfg.trendingExtraFetchCap, opts.limit ?? cfg.trendingExtraFetchCap);
  // 先分类：命中候选的直接入池，未命中的按小写名去重后截取前 extraCap 个并发补抓。
  const missingNames: string[] = [];
  const seenMissing = new Set<string>();
  for (const name of trending.names) {
    const lower = name.toLowerCase();
    const hit = byLowerName.get(lower);
    if (hit !== undefined) {
      trendingIds.add(hit.id);
      continue;
    }
    if (seenMissing.has(lower)) continue;
    seenMissing.add(lower);
    if (missingNames.length >= extraCap) continue;
    missingNames.push(name);
  }
  await Promise.all(
    missingNames.map(async (name) => {
      try {
        const repo = await fetchRepo(client, name);
        candidates.set(repo.id, repo);
        trendingIds.add(repo.id);
      } catch (err) {
        if (!(err instanceof NotFoundError)) throw err;
        warnings.push(`trending repo not found: ${name}`);
      }
    }),
  );

  // 7. 账本
  const counts = new Map<number, number>();
  for (const c of candidates.values()) counts.set(c.id, c.stars);
  const ledger = updateLedger(state.ledger, asOf, counts, cfg.ledgerKeepDays);

  // 8. 按「当前」剩余配额缩池
  // 预检之后已发生的 core 请求（健康检查、trending 补抓）必须从预检剩余量中扣除，
  // 否则 cap 会高估真实可用配额；预留量随 limit 缩放，否则无 token 小规模冒烟必然 cap < 1。
  const remainingNow = quota.core.remaining - client.calls.core;
  const reserve = opts.limit === undefined ? cfg.coreReserve : Math.min(cfg.coreReserve, opts.limit);
  const page2Budget = opts.limit === undefined ? cfg.page2TopN : Math.min(cfg.page2TopN, opts.limit);
  let cap = Math.min(cfg.poolCap, remainingNow - reserve - page2Budget);
  if (opts.limit !== undefined) cap = Math.min(cap, opts.limit);
  if (cap < 1) {
    throw new RateLimitError(
      `insufficient core quota: remainingNow=${remainingNow}, reserve=${reserve}, page2Budget=${page2Budget}`,
    );
  }
  const selected = selectPool({
    candidates: [...candidates.values()],
    trendingIds,
    pool: state.pool,
    ledger,
    today: asOf,
    cap,
    blocklist,
    newRepoMaxAgeDays: cfg.newRepoMaxAgeDays,
  });
  log(`selected ${selected.length} repos (cap=${cap})`);

  // 9. 第 1 页序列
  const statsById = new Map<number, RepoStat>();
  let failures = 0;
  await Promise.all(
    selected.map(async (id) => {
      const candidate = candidates.get(id);
      if (candidate === undefined) return;
      try {
        const { series, coverageStart } = await fetchSeries(client, id, false);
        statsById.set(id, {
          id,
          name: candidate.name,
          lang: candidate.lang,
          stars: candidate.stars,
          createdAt: candidate.createdAt,
          series,
          coverageStart,
        });
      } catch (err) {
        failures += 1;
        warnings.push(`series fetch failed for ${candidate.name}: ${messageOf(err)}`);
      }
    }),
  );
  if (selected.length > 0 && failures / selected.length > cfg.maxFailureRatio) {
    throw new Error(
      `series fetch failure ratio ${failures}/${selected.length} exceeds maxFailureRatio ${cfg.maxFailureRatio}`,
    );
  }

  // 10. 180 天增量前 page2Budget 个补第 2 页（失败保留第 1 页结果）
  const page2Targets = [...statsById.values()]
    .map((s) => ({ s, gain: windowGain(s.series, asOf, 180) }))
    .sort((a, b) => b.gain - a.gain || b.s.stars - a.s.stars || a.s.id - b.s.id)
    .slice(0, page2Budget);
  await Promise.all(
    page2Targets.map(async ({ s }) => {
      try {
        const { series, coverageStart } = await fetchSeries(client, s.id, true);
        s.series = series;
        s.coverageStart = coverageStart;
      } catch (err) {
        warnings.push(`page 2 fetch failed for ${s.name}: ${messageOf(err)}`);
      }
    }),
  );

  const stats = [...statsById.values()].sort((a, b) => a.id - b.id);

  // 11. 快照
  const prevDates = state.snapshotDates.filter((d) => d < asOf).sort();
  const prevDate = prevDates[prevDates.length - 1];
  const prev = prevDate === undefined ? null : await readSnapshot(opts.out, prevDate);
  const generatedAt = new Date(now()).toISOString();
  const snapshot = buildSnapshot({
    stats,
    asOf,
    generatedAt,
    prev,
    topN: cfg.topN,
    minStartStarsForRel: cfg.minStartStarsForRel,
  });

  // 12. 池状态
  const fetchedGain30 = new Map<number, number>();
  for (const s of stats) fetchedGain30.set(s.id, windowGain(s.series, asOf, 30));
  const pool = updatePool({
    pool: state.pool,
    selected,
    fetchedGain30,
    today: asOf,
    minGain30: cfg.evict.minGain30,
    streakDays: cfg.evict.streakDays,
  });

  // 13. repos.json / series/：只包含快照中出现的仓库
  const inSnapshot = new Set<number>();
  for (const key of WINDOW_KEYS) for (const row of snapshot.windows[key]) inSnapshot.add(row.id);

  const repos: Record<string, RepoMeta> = {};
  const seriesFiles: SeriesFile[] = [];
  for (const s of stats) {
    if (!inSnapshot.has(s.id)) continue;
    const c = candidates.get(s.id);
    if (c === undefined) continue;
    repos[String(s.id)] = {
      id: c.id,
      name: c.name,
      description: c.description,
      topics: c.topics,
      license: c.license,
      homepage: c.homepage,
      createdAt: c.createdAt,
      pushedAt: c.pushedAt,
      avatar: c.avatar,
    };
    const days: number[] = [];
    for (let k = cfg.seriesDays - 1; k >= 0; k--) days.push(s.series.get(addDays(asOf, -k)) ?? 0);
    seriesFiles.push({ id: s.id, start: addDays(asOf, -(cfg.seriesDays - 1)), days });
  }

  // 14. meta
  const meta: Meta = {
    version: 1,
    asOf,
    generatedAt,
    ledgerDays: ledgerDays(ledger),
    scanned: candidates.size,
    poolSize: selected.length,
    apiCalls: { search: client.calls.search, core: client.calls.core },
    failures,
    warnings,
  };

  // 15. 写盘（dry-run 不写）
  if (opts.dryRun !== true) {
    await writeOutput(opts.out, { meta, snapshot, repos, series: seriesFiles, ledger, pool }, { includeState: true, snapshotKeepDays: cfg.snapshotKeepDays });
  }
  return meta;
}
