import { randomBytes } from 'node:crypto';
import { cp, mkdir, readFile, readdir, rename, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { gunzipSync, gzipSync } from 'node:zlib';
import { WINDOW_KEYS, type Meta, type RepoMeta, type SeriesFile, type Snapshot } from '../shared/types.js';
import { emptyLedger } from './ledger.js';
import type { Blocklist, Ledger, PoolState } from './types.js';
import { addDays } from './windows.js';

export interface State {
  ledger: Ledger;
  pool: PoolState;
  snapshotDates: string[];
}

export interface OutputPayload {
  meta: Meta;
  snapshot: Snapshot;
  repos: Record<string, RepoMeta>;
  series: SeriesFile[];
  ledger: Ledger;
  pool: PoolState;
}

export interface WriteOutputOptions {
  includeState?: boolean;
  /** 快照保留天数上限；必须为有限正整数，否则抛 RangeError（不写盘、不建 staging）。 */
  snapshotKeepDays?: number;
}

interface WriteTask {
  rel: string;
  data: () => string | Buffer;
}

const DATE_FILE_RE = /^\d{4}-\d{2}-\d{2}\.json$/;
const SERIES_FILE_RE = /^(\d+)\.json$/;

function errnoCode(err: unknown): string | undefined {
  return (err as NodeJS.ErrnoException | null)?.code;
}

async function readJsonFile<T>(file: string): Promise<T | null> {
  let raw: string;
  try {
    raw = await readFile(file, 'utf8');
  } catch (err) {
    if (errnoCode(err) === 'ENOENT') return null;
    throw err;
  }
  // JSON 损坏必须抛错：静默重置会让账本与池状态凭空消失。
  return JSON.parse(raw) as T;
}

export async function readState(dir: string): Promise<State> {
  let ledger: Ledger = emptyLedger();
  try {
    const gz = await readFile(path.join(dir, 'state', 'ledger.json.gz'));
    ledger = JSON.parse(gunzipSync(gz).toString('utf8')) as Ledger;
  } catch (err) {
    if (errnoCode(err) !== 'ENOENT') throw err;
  }

  const pool = (await readJsonFile<PoolState>(path.join(dir, 'state', 'pool.json'))) ?? {};
  const index = await readJsonFile<string[]>(path.join(dir, 'snapshots', 'index.json'));
  const snapshotDates = Array.isArray(index) ? [...index] : [];
  return { ledger, pool, snapshotDates };
}

export async function readSnapshot(dir: string, date: string): Promise<Snapshot | null> {
  return readJsonFile<Snapshot>(path.join(dir, 'snapshots', `${date}.json`));
}

export async function loadBlocklist(file: string): Promise<Blocklist> {
  const raw = await readJsonFile<unknown>(file);
  if (raw === null) throw new Error(`blocklist file not found: ${file}`);
  if (typeof raw !== 'object') throw new TypeError('blocklist must be a JSON object');
  const record = raw as Record<string, unknown>;
  const repos = record['repos'];
  const owners = record['owners'];
  if (!Array.isArray(repos) || !repos.every((r) => typeof r === 'string')) {
    throw new TypeError('blocklist.repos must be an array of strings');
  }
  if (!Array.isArray(owners) || !owners.every((o) => typeof o === 'string')) {
    throw new TypeError('blocklist.owners must be an array of strings');
  }
  return { repos: repos as string[], owners: owners as string[] };
}

async function copyTree(srcDir: string, dstDir: string): Promise<void> {
  let entries;
  try {
    entries = await readdir(srcDir, { withFileTypes: true });
  } catch (err) {
    if (errnoCode(err) === 'ENOENT') return;
    throw err;
  }
  await mkdir(dstDir, { recursive: true });
  for (const entry of entries) {
    const src = path.join(srcDir, entry.name);
    const dst = path.join(dstDir, entry.name);
    if (entry.isDirectory()) await copyTree(src, dst);
    else await cp(src, dst);
  }
}

async function writeTask(root: string, task: WriteTask): Promise<void> {
  const target = path.join(root, task.rel);
  await mkdir(path.dirname(target), { recursive: true });
  await writeFile(target, task.data());
}

/** 把快照五个窗口里出现过的仓库 ID 并入 target（单一事实来源：WINDOW_KEYS）。 */
function addSnapshotIds(snap: Snapshot, target: Set<number>): void {
  for (const key of WINDOW_KEYS) {
    for (const row of snap.windows?.[key] ?? []) target.add(row.id);
  }
}

/** 紧凑 JSON：无缩进、无尾随换行，产物体积比 2 空格缩进小约 40%–50%。 */
function json(value: unknown): string {
  return JSON.stringify(value);
}

/**
 * 原子写：先在同级 staging 目录构建完整新树，成功后 dir → old、staging → dir、删 old。
 * 任一步失败：删除 staging，dir 保持原样，抛出原错误。
 */
export async function writeOutput(
  dir: string,
  payload: OutputPayload,
  opts: WriteOutputOptions = {},
): Promise<void> {
  const includeState = opts.includeState !== false;
  const keepDays = opts.snapshotKeepDays;
  if (keepDays !== undefined && !(Number.isInteger(keepDays) && keepDays >= 1)) {
    throw new RangeError(`snapshotKeepDays must be a finite positive integer, got ${String(keepDays)}`);
  }

  const abs = path.resolve(dir);
  const parent = path.dirname(abs);
  const base = path.basename(abs);
  const suffix = randomBytes(6).toString('hex');
  const staging = path.join(parent, `${base}.staging-${suffix}`);
  const old = path.join(parent, `${base}.old-${suffix}`);
  const asOf = payload.snapshot.asOf;

  let movedOld = false;
  try {
    await mkdir(staging, { recursive: true });
    await copyTree(path.join(abs, 'snapshots'), path.join(staging, 'snapshots'));
    // copyTree 在源目录不存在时不会建目标目录；后续裁剪/扫描/写 index 都需要它存在。
    await mkdir(path.join(staging, 'snapshots'), { recursive: true });
    await copyTree(path.join(abs, '.git'), path.join(staging, '.git'));

    const snapDir = path.join(staging, 'snapshots');
    const snapshotNames = (await readdir(snapDir)).filter((name) => DATE_FILE_RE.test(name));

    // 1. 过期快照裁剪：保留 [cutoff, asOf] 与 asOf 当天。
    if (keepDays !== undefined) {
      const cutoff = addDays(asOf, -(keepDays - 1));
      for (const name of snapshotNames) {
        const date = name.slice(0, 10);
        if (date === asOf || date >= cutoff) continue;
        await rm(path.join(snapDir, name), { force: true });
      }
    }

    // 2. 保留期内快照中出现过的仓库 ID 并集。
    // 新日期的 snapshots/<asOf>.json 此刻尚未写盘，readdir 里不会有它，
    // 因此必须先无条件并入内存中的 payload.snapshot，再扫 staging 里的历史文件。
    const retainedIds = new Set<number>();
    addSnapshotIds(payload.snapshot, retainedIds);
    for (const name of snapshotNames) {
      const date = name.slice(0, 10);
      if (date === asOf) continue;
      // 已被裁剪的文件返回 null（ENOENT），自然跳过。
      const snap = await readJsonFile<Snapshot>(path.join(snapDir, name));
      if (snap === null) continue;
      addSnapshotIds(snap, retainedIds);
    }

    // 3. repos.json：仅保留 retainedIds 中的历史条目，再以当天数据覆盖/追加。
    const existingRepos = (await readJsonFile<Record<string, RepoMeta>>(path.join(abs, 'repos.json'))) ?? {};
    const repos: Record<string, RepoMeta> = {};
    for (const [key, repo] of Object.entries(existingRepos)) {
      if (repo !== null && typeof repo === 'object' && retainedIds.has(repo.id)) repos[key] = repo;
    }
    for (const [key, repo] of Object.entries(payload.repos)) repos[key] = repo;

    // 4. series/：仅保留仍被保留快照引用、且今天不重写的旧曲线；其余自然淘汰。
    const payloadSeriesIds = new Set(payload.series.map((f) => f.id));
    let seriesEntries: string[] = [];
    try {
      seriesEntries = await readdir(path.join(abs, 'series'));
    } catch (err) {
      if (errnoCode(err) !== 'ENOENT') throw err;
    }
    for (const name of seriesEntries) {
      const m = SERIES_FILE_RE.exec(name);
      if (m === null) continue;
      const id = Number(m[1]);
      if (!retainedIds.has(id) || payloadSeriesIds.has(id)) continue;
      await mkdir(path.join(staging, 'series'), { recursive: true });
      await cp(path.join(abs, 'series', name), path.join(staging, 'series', name));
    }

    const tasks: WriteTask[] = [
      { rel: 'meta.json', data: () => json(payload.meta) },
      { rel: 'latest.json', data: () => json(payload.snapshot) },
      { rel: `snapshots/${asOf}.json`, data: () => json(payload.snapshot) },
      { rel: 'repos.json', data: () => json(repos) },
    ];
    for (const file of payload.series) {
      tasks.push({ rel: `series/${file.id}.json`, data: () => json(file) });
    }
    if (includeState) {
      tasks.push({
        rel: 'state/ledger.json.gz',
        data: () => gzipSync(Buffer.from(JSON.stringify(payload.ledger), 'utf8')),
      });
      tasks.push({ rel: 'state/pool.json', data: () => json(payload.pool) });
    }

    for (const task of tasks) await writeTask(staging, task);

    const entries = await readdir(path.join(staging, 'snapshots'));
    const dates = new Set<string>();
    for (const name of entries) {
      if (DATE_FILE_RE.test(name)) dates.add(name.slice(0, 10));
    }
    dates.add(asOf);
    await writeTask(staging, {
      rel: 'snapshots/index.json',
      data: () => json([...dates].sort()),
    });

    try {
      await rename(abs, old);
      movedOld = true;
    } catch (err) {
      if (errnoCode(err) !== 'ENOENT') throw err;
    }
    try {
      await rename(staging, abs);
    } catch (err) {
      if (movedOld) await rename(old, abs);
      throw err;
    }
    if (movedOld) await rm(old, { recursive: true, force: true });
  } catch (err) {
    await rm(staging, { recursive: true, force: true });
    throw err;
  }
}
