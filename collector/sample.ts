import { config } from '../shared/config.js';
import { WINDOW_KEYS, type Meta, type RepoMeta, type SeriesFile, type Snapshot } from '../shared/types.js';
import { emptyLedger } from './ledger.js';
import { buildSnapshot } from './rank.js';
import { writeOutput } from './store.js';
import type { DailySeries, RepoStat } from './types.js';
import { addDays, diffDays } from './windows.js';

const OUT_DIR = 'web/public/data';
const DEFAULT_TODAY = '2026-12-04';
const REPO_COUNT = 800;
const SERIES_DAYS = 400;
const SNAPSHOT_DAYS = 7;
const SEED = 20261204;
const LANGS = ['TypeScript', 'Python', 'Go', 'Rust', 'JavaScript', 'Java', 'C++', 'C#', 'Swift', 'Kotlin', 'PHP', 'Ruby', 'Zig', 'Dart', 'Shell'];
const LICENSES = ['MIT', 'Apache-2.0', 'GPL-3.0', 'BSD-3-Clause', 'MPL-2.0', null];

/** mulberry32：固定种子 → 逐字节可复现。 */
function mulberry32(seed: number): () => number {
  let a = seed | 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

interface FakeRepo {
  stat: RepoStat;
  meta: RepoMeta;
}

function buildRepos(today: string): FakeRepo[] {
  const rnd = mulberry32(SEED);
  const repos: FakeRepo[] = [];

  for (let i = 0; i < REPO_COUNT; i++) {
    const id = 100_000 + i;
    const isNew = rnd() < 0.15;
    const ageDays = isNew ? 1 + Math.floor(rnd() * 170) : 400 + Math.floor(rnd() * 1500);
    const createdAt = addDays(today, -ageDays);
    const base = isNew ? 5 + rnd() * 60 : 2 + rnd() * 25;
    const burst = rnd() < 0.05;
    const burstStart = Math.floor(rnd() * 120);
    const burstLen = 20 + Math.floor(rnd() * 40);
    const burstMul = 4 + rnd() * 6;

    const series: DailySeries = new Map();
    let total = 0;
    for (let k = 0; k < SERIES_DAYS; k++) {
      const date = addDays(today, -(SERIES_DAYS - 1 - k));
      if (diffDays(date, createdAt) < 0) {
        series.set(date, 0);
        continue;
      }
      const daysAgo = SERIES_DAYS - 1 - k;
      const inBurst = burst && daysAgo <= burstStart && daysAgo > burstStart - burstLen;
      const value = Math.max(0, Math.round(base * (0.6 + rnd() * 0.8) * (inBurst ? burstMul : 1)));
      series.set(date, value);
      total += value;
    }

    const stars = total + Math.floor(rnd() * (isNew ? 200 : 20_000));
    const lang = rnd() < 0.08 ? null : (LANGS[Math.floor(rnd() * LANGS.length)] ?? null);
    const owner = `owner-${i % 97}`;
    const name = `${owner}/repo-${i}`;

    repos.push({
      stat: { id, name, lang, stars, createdAt, series, coverageStart: addDays(today, -(SERIES_DAYS - 1)) },
      meta: {
        id,
        name,
        description: `Sample project #${i} for offline demo data`,
        topics: ['sample', 'demo', lang === null ? 'misc' : lang.toLowerCase()],
        license: LICENSES[Math.floor(rnd() * LICENSES.length)] ?? null,
        homepage: `https://example.invalid/${name}`,
        createdAt,
        pushedAt: addDays(today, -Math.floor(rnd() * 30)),
        avatar: `https://avatars.githubusercontent.com/u/${id}?v=4`,
      },
    });
  }

  return repos;
}

function snapshotFor(repos: readonly FakeRepo[], asOf: string, prev: Snapshot | null): Snapshot {
  return buildSnapshot({
    stats: repos.map((r) => r.stat),
    asOf,
    generatedAt: `${asOf}T00:00:00Z`,
    prev,
    topN: config.topN,
    minStartStarsForRel: config.minStartStarsForRel,
  });
}

async function main(): Promise<void> {
  const argv = process.argv.slice(2);
  const todayIdx = argv.indexOf('--today');
  const today = todayIdx === -1 ? DEFAULT_TODAY : (argv[todayIdx + 1] ?? DEFAULT_TODAY);

  const repos = buildRepos(today);
  let prev: Snapshot | null = null;

  for (let i = SNAPSHOT_DAYS - 1; i >= 0; i--) {
    const asOf = addDays(today, -i);
    const snapshot = snapshotFor(repos, asOf, prev);
    prev = snapshot;

    const inSnapshot = new Set<number>();
    for (const key of WINDOW_KEYS) for (const row of snapshot.windows[key]) inSnapshot.add(row.id);

    const reposOut: Record<string, RepoMeta> = {};
    const seriesOut: SeriesFile[] = [];
    for (const repo of repos) {
      if (!inSnapshot.has(repo.stat.id)) continue;
      reposOut[String(repo.stat.id)] = repo.meta;
      const days: number[] = [];
      for (let k = config.seriesDays - 1; k >= 0; k--) days.push(repo.stat.series.get(addDays(asOf, -k)) ?? 0);
      seriesOut.push({ id: repo.stat.id, start: addDays(asOf, -(config.seriesDays - 1)), days });
    }

    const meta: Meta = {
      version: 1,
      asOf,
      generatedAt: `${asOf}T00:00:00Z`,
      ledgerDays: 12,
      scanned: repos.length,
      poolSize: repos.length,
      apiCalls: { search: 0, core: 0 },
      failures: 0,
      warnings: [],
    };

    await writeOutput(
      OUT_DIR,
      { meta, snapshot, repos: reposOut, series: seriesOut, ledger: emptyLedger(), pool: {} },
      { includeState: false },
    );
  }

  process.stdout.write(`sample data written to ${OUT_DIR} (asOf=${today}, ${REPO_COUNT} repos)\n`);
}

main().catch((err: unknown) => {
  const message = err instanceof Error ? err.message : String(err);
  process.stderr.write(`sample failed: ${message}\n`);
  process.exitCode = 1;
});
