import { randomBytes } from 'node:crypto';
import { cp, mkdir, readFile, readdir, rename, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { gunzipSync, gzipSync } from 'node:zlib';
import type { Meta, RepoMeta, SeriesFile, Snapshot } from '../shared/types.js';
import { emptyLedger } from './ledger.js';
import type { Blocklist, Ledger, PoolState } from './types.js';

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

interface WriteTask {
  rel: string;
  data: () => string | Buffer;
}

const DATE_FILE_RE = /^\d{4}-\d{2}-\d{2}\.json$/;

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

function json(value: unknown): string {
  return `${JSON.stringify(value, null, 2)}\n`;
}

/**
 * 原子写：先在同级 staging 目录构建完整新树，成功后 dir → old、staging → dir、删 old。
 * 任一步失败：删除 staging，dir 保持原样，抛出原错误。
 */
export async function writeOutput(
  dir: string,
  payload: OutputPayload,
  opts: { includeState?: boolean } = {},
): Promise<void> {
  const includeState = opts.includeState !== false;
  const abs = path.resolve(dir);
  const parent = path.dirname(abs);
  const base = path.basename(abs);
  const suffix = randomBytes(6).toString('hex');
  const staging = path.join(parent, `${base}.staging-${suffix}`);
  const old = path.join(parent, `${base}.old-${suffix}`);
  const asOf = payload.snapshot.asOf;

  const tasks: WriteTask[] = [
    { rel: 'meta.json', data: () => json(payload.meta) },
    { rel: 'latest.json', data: () => json(payload.snapshot) },
    { rel: `snapshots/${asOf}.json`, data: () => json(payload.snapshot) },
    { rel: 'repos.json', data: () => json(payload.repos) },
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

  let movedOld = false;
  try {
    await mkdir(staging, { recursive: true });
    await copyTree(path.join(abs, 'snapshots'), path.join(staging, 'snapshots'));
    await copyTree(path.join(abs, '.git'), path.join(staging, '.git'));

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
