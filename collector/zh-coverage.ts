import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { config } from '../shared/config.js';
import {
  WINDOW_KEYS,
  type RepoMeta,
  type RepoRow,
  type Snapshot,
  type WindowKey,
} from '../shared/types.js';

export interface WindowCoverage {
  window: WindowKey;
  total: number;
  covered: number;
  coveragePct: number;
  topGainTotal: number;
  topGainCovered: number;
  topGainPct: number;
}

export interface MissingRepoItem {
  id: number;
  name: string;
  lang: string | null;
  stars: number;
  gain: number;
  description: string | null;
}

export interface CoverageReport {
  asOf: string;
  dictEntries: number;
  unusedDictKeys: string[];
  caseOnlyMismatches: string[];
  windows: WindowCoverage[];
  union: { total: number; covered: number; coveragePct: number };
  targetWindow: WindowKey;
  missingTotal: number;
  missing: MissingRepoItem[];
}

export interface AnalyzeOptions {
  window?: WindowKey;
  limit?: number;
  topN?: number;
}

export interface ZhCoverageCliOptions {
  dataDir: string | null;
  dictFile: string;
  window: WindowKey;
  limit: number;
  json: boolean;
}

export const DEFAULT_DICT_FILE = 'config/descriptions.zh.json';
const DEFAULT_LIMIT = 50;

/** 覆盖率百分比，保留 1 位小数；空表为 0。 */
function pct(covered: number, total: number): number {
  if (total === 0) return 0;
  return Math.round((covered / total) * 1000) / 10;
}

/** 与 web/src/lib/desc.ts 同一口径：仅精确键命中且值非空白才算覆盖。 */
function isCovered(dict: Readonly<Record<string, string>>, name: string): boolean {
  const value = dict[name];
  return typeof value === 'string' && value.trim() !== '';
}

function sortRows(rows: readonly RepoRow[]): RepoRow[] {
  return [...rows].sort((a, b) => {
    if (b.gain !== a.gain) return b.gain - a.gain;
    if (b.stars !== a.stars) return b.stars - a.stars;
    return a.id - b.id;
  });
}

function assertWindow(value: number): WindowKey {
  if (!(WINDOW_KEYS as readonly number[]).includes(value)) {
    throw new RangeError(`非法窗口 ${String(value)}，允许值：${WINDOW_KEYS.join(' / ')}`);
  }
  return value as WindowKey;
}

function assertLimit(value: number): number {
  if (!Number.isInteger(value) || value < 0) {
    throw new RangeError(`非法 limit ${String(value)}，必须是非负整数（0 表示不截断）`);
  }
  return value;
}

function assertTopN(value: number): number {
  if (!Number.isInteger(value) || value <= 0) {
    throw new RangeError(`非法 topN ${String(value)}，必须是正整数`);
  }
  return value;
}

export function analyzeZhCoverage(
  snapshot: Snapshot,
  repos: Record<string, RepoMeta>,
  dict: Readonly<Record<string, string>>,
  opts: AnalyzeOptions = {},
): CoverageReport {
  const window = opts.window === undefined ? 7 : assertWindow(opts.window);
  const limit = opts.limit === undefined ? DEFAULT_LIMIT : assertLimit(opts.limit);
  const topN = opts.topN === undefined ? config.topN : assertTopN(opts.topN);

  const dictEntries = Object.values(dict).filter(
    (value) => typeof value === 'string' && value.trim() !== '',
  ).length;

  const unionRows = new Map<number, RepoRow>();
  for (const key of WINDOW_KEYS) {
    for (const row of snapshot.windows[key]) unionRows.set(row.id, row);
  }

  const presentNames = new Set<string>();
  for (const row of unionRows.values()) presentNames.add(row.name);

  const unusedDictKeys = Object.keys(dict)
    .filter((key) => !presentNames.has(key))
    .sort((a, b) => (a < b ? -1 : 1));

  const lowerIndex = new Map<string, string>();
  for (const key of Object.keys(dict)) {
    if (isCovered(dict, key)) {
      const lower = key.toLowerCase();
      if (!lowerIndex.has(lower)) lowerIndex.set(lower, key);
    }
  }

  const caseOnlyMismatches = [...new Set(
    [...presentNames].filter((name) => {
      if (isCovered(dict, name)) return false;
      return lowerIndex.has(name.toLowerCase());
    }),
  )].sort((a, b) => (a < b ? -1 : 1));

  const windows: WindowCoverage[] = WINDOW_KEYS.map((key) => {
    const rows = snapshot.windows[key];
    const covered = rows.filter((row) => isCovered(dict, row.name)).length;
    const top = sortRows(rows).slice(0, topN);
    const topCovered = top.filter((row) => isCovered(dict, row.name)).length;
    return {
      window: key,
      total: rows.length,
      covered,
      coveragePct: pct(covered, rows.length),
      topGainTotal: top.length,
      topGainCovered: topCovered,
      topGainPct: pct(topCovered, top.length),
    };
  });

  const unionList = [...unionRows.values()];
  const unionCovered = unionList.filter((row) => isCovered(dict, row.name)).length;

  const targetRows = snapshot.windows[window];
  const uncovered = sortRows(targetRows.filter((row) => !isCovered(dict, row.name)));
  const missing = (limit === 0 ? uncovered : uncovered.slice(0, limit)).map((row) => ({
    id: row.id,
    name: row.name,
    lang: row.lang,
    stars: row.stars,
    gain: row.gain,
    description: repos[String(row.id)]?.description ?? null,
  }));

  return {
    asOf: snapshot.asOf,
    dictEntries,
    unusedDictKeys,
    caseOnlyMismatches,
    windows,
    union: {
      total: unionList.length,
      covered: unionCovered,
      coveragePct: pct(unionCovered, unionList.length),
    },
    targetWindow: window,
    missingTotal: uncovered.length,
    missing,
  };
}

export function formatCoverageReport(report: CoverageReport): string {
  const lines: string[] = [];
  lines.push(`# 中文描述覆盖率（asOf ${report.asOf}）`);
  lines.push('');
  lines.push(`- 词典有效条目：${report.dictEntries}`);
  lines.push(`- 缺失清单窗口：${report.targetWindow} 天（缺失 ${report.missingTotal} 个）`);
  lines.push('');
  lines.push('| window | total | covered | coverage | topGain | topGainCovered | topGainPct |');
  lines.push('| --- | --- | --- | --- | --- | --- | --- |');
  for (const w of report.windows) {
    lines.push(
      `| ${w.window} | ${w.total} | ${w.covered} | ${w.coveragePct}% | ${w.topGainTotal} | ${w.topGainCovered} | ${w.topGainPct}% |`,
    );
  }
  lines.push(
    `| union | ${report.union.total} | ${report.union.covered} | ${report.union.coveragePct}% | - | - | - |`,
  );
  lines.push('');
  if (report.caseOnlyMismatches.length > 0) {
    lines.push('## 大小写偏差（忽略大小写可命中）');
    lines.push('');
    for (const name of report.caseOnlyMismatches) lines.push(`- ${name}`);
    lines.push('');
  }
  if (report.unusedDictKeys.length > 0) {
    lines.push(`## 词条未出现在任何窗口（${report.unusedDictKeys.length}）`);
    lines.push('');
    for (const key of report.unusedDictKeys) lines.push(`- ${key}`);
    lines.push('');
  }
  lines.push(`## 缺失清单（${report.targetWindow} 天，显示 ${report.missing.length} / ${report.missingTotal}）`);
  lines.push('');
  if (report.missing.length === 0) {
    lines.push('none');
  } else {
    report.missing.forEach((item, index) => {
      const desc = item.description === null ? '—' : item.description.replace(/\s+/g, ' ').slice(0, 80);
      lines.push(
        `${index + 1}. ${item.name} · +${item.gain} · ★${item.stars} · ${item.lang ?? '—'} · ${desc}`,
      );
    });
  }
  return lines.join('\n');
}

/** 读取并解析 JSON：文件不存在或 JSON 损坏一律向上抛出，不做静默降级。 */
export function readJsonFile<T>(file: string): T {
  return JSON.parse(readFileSync(file, 'utf8')) as T;
}

/** 外部 JSON 边界校验：顶层必须是非 null、非数组的纯对象，否则抛明确 TypeError。 */
function readPlainObject(file: string, label: string): Record<string, unknown> {
  const raw = readJsonFile<unknown>(file);
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    throw new TypeError(`${label} 文件 ${file} 顶层必须是对象，实际为 ${raw === null ? 'null' : Array.isArray(raw) ? 'array' : typeof raw}`);
  }
  return raw as Record<string, unknown>;
}

/** 词典文件：顶层对象，且每个值必须是字符串。 */
export function loadDictFile(file: string): Record<string, string> {
  const obj = readPlainObject(file, '词典');
  for (const [key, value] of Object.entries(obj)) {
    if (typeof value !== 'string') {
      throw new TypeError(`词典文件 ${file} 的键 ${key} 必须是字符串，实际为 ${typeof value}`);
    }
  }
  return obj as Record<string, string>;
}

/** 仓库元信息文件：顶层对象即可。 */
export function loadReposFile(file: string): Record<string, RepoMeta> {
  return readPlainObject(file, '仓库元信息') as Record<string, RepoMeta>;
}

/** 快照文件：需要字符串 asOf 与对象 windows，且每个窗口键对应数组。 */
export function loadSnapshotFile(file: string): Snapshot {
  const obj = readPlainObject(file, '快照');
  const asOf = obj['asOf'];
  if (typeof asOf !== 'string' || asOf === '') {
    throw new TypeError(`快照文件 ${file} 缺少字符串字段 asOf`);
  }
  const windows = obj['windows'];
  if (typeof windows !== 'object' || windows === null || Array.isArray(windows)) {
    throw new TypeError(`快照文件 ${file} 缺少对象字段 windows`);
  }
  const rows: Record<string, unknown> = {};
  for (const key of WINDOW_KEYS) {
    const value = (windows as Record<string, unknown>)[String(key)];
    if (!Array.isArray(value)) {
      throw new TypeError(`快照文件 ${file} 的 windows[${key}] 必须是数组`);
    }
    rows[String(key)] = value;
  }
  const generatedAt = obj['generatedAt'];
  return {
    asOf,
    generatedAt: typeof generatedAt === 'string' ? generatedAt : '',
    windows: rows as Snapshot['windows'],
  };
}

/**
 * 是否直接执行本文件：Windows 下盘符大小写不敏感，需转小写比对，
 * 否则大小写不同的盘符会静默跳过 main()。
 */
export function isDirectRun(
  entry: string | undefined,
  self: string,
  platform: string = process.platform,
): boolean {
  if (entry === undefined) return false;
  const a = path.resolve(entry);
  const b = path.resolve(self);
  return platform === 'win32' ? a.toLowerCase() === b.toLowerCase() : a === b;
}

/** 未显式指定 --data 时：优先 .data，缺失 latest.json 则回退 web/public/data。 */
export function resolveDataDir(
  dataDir: string | null,
  exists: (file: string) => boolean = existsSync,
): string {
  if (dataDir !== null) return dataDir;
  return exists(path.join('.data', 'latest.json')) ? '.data' : 'web/public/data';
}

export function parseCliArgs(argv: readonly string[]): ZhCoverageCliOptions {
  const opts: ZhCoverageCliOptions = {
    dataDir: null,
    dictFile: DEFAULT_DICT_FILE,
    window: 7,
    limit: DEFAULT_LIMIT,
    json: false,
  };
  let i = 0;
  const takeValue = (flag: string): string => {
    const value = argv[i + 1];
    if (value === undefined || value.startsWith('--')) {
      throw new Error(`参数 ${flag} 缺少取值`);
    }
    i += 1;
    return value;
  };
  while (i < argv.length) {
    const arg = argv[i] ?? '';
    if (arg === '--data') {
      opts.dataDir = takeValue(arg);
    } else if (arg === '--dict') {
      opts.dictFile = takeValue(arg);
    } else if (arg === '--window') {
      const raw = takeValue(arg);
      if (!/^\d+$/.test(raw)) throw new RangeError(`非法 --window ${raw}`);
      opts.window = assertWindow(Number(raw));
    } else if (arg === '--limit') {
      const raw = takeValue(arg);
      if (!/^\d+$/.test(raw)) throw new RangeError(`非法 --limit ${raw}`);
      opts.limit = assertLimit(Number(raw));
    } else if (arg === '--json') {
      opts.json = true;
    } else {
      throw new Error(`未知参数 ${arg}`);
    }
    i += 1;
  }
  return opts;
}

function main(): void {
  const opts = parseCliArgs(process.argv.slice(2));
  const dict = loadDictFile(opts.dictFile);
  const dataDir = resolveDataDir(opts.dataDir);
  const snapshot = loadSnapshotFile(path.join(dataDir, 'latest.json'));
  const repos = loadReposFile(path.join(dataDir, 'repos.json'));
  const report = analyzeZhCoverage(snapshot, repos, dict, {
    window: opts.window,
    limit: opts.limit,
  });
  process.stdout.write(opts.json ? JSON.stringify(report, null, 2) + '\n' : formatCoverageReport(report) + '\n');
}

if (isDirectRun(process.argv[1], fileURLToPath(import.meta.url))) {
  // CLI 边界：格式化错误到 stderr 并置非零退出码；导出函数仍直接抛错供单测断言。
  try {
    main();
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    process.stderr.write(`zh-coverage failed: ${message}\n`);
    process.exitCode = 1;
  }
}
