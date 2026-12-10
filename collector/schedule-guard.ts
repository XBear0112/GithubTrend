/**
 * 幂等守卫：GitHub Actions 原生 on.schedule 是 best-effort 共享队列，实测有 8–11 小时延迟，
 * 高负载时还会静默丢单。双错峰 cron（主槽 18:07 UTC + 备援槽 02:23 UTC）意味着同一天可能被触发两次，
 * 本脚本在采集前读取 .data/meta.json：若已覆盖昨日完整 UTC 日，或距上次采集不足冷却窗，
 * 则立即成功结束并跳过后续采集 / build / deploy，零 API 配额浪费。
 *
 * 硬约束：仅导入 Node 内置模块、不使用任何不可擦除 TS 语法（无 enum / namespace / 参数属性）、
 * 无相对模块导入 —— 因此 `node collector/schedule-guard.ts` 可在 npm ci 之前原生运行。
 */
import { appendFileSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const DEFAULT_COOLDOWN_HOURS = 12;

export interface ScheduleGuardDecision {
  skip: boolean;
  reason: string;
  asOf: string | null;
  ageHours: number | null;
}

export interface ScheduleGuardInput {
  eventName: string;
  meta: Record<string, unknown> | null;
  now: Date;
  cooldownHours?: number;
}

export interface GuardCliOptions {
  meta: string;
  event: string;
  cooldownHours: number;
  githubActions: boolean;
}

const MS_PER_HOUR = 3_600_000;
const MS_PER_DAY = 86_400_000;
const DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** 严格日历日校验：YYYY-MM-DD 且真实存在（拒绝 2026-02-30 这类溢出日期）。 */
function isCalendarDate(value: unknown): value is string {
  if (typeof value !== 'string') return false;
  const m = DATE_RE.exec(value);
  if (m === null) return false;
  const year = Number(m[1]);
  const month = Number(m[2]);
  const day = Number(m[3]);
  if (!Number.isInteger(year) || !Number.isInteger(month) || !Number.isInteger(day)) return false;
  if (month < 1 || month > 12 || day < 1 || day > 31) return false;
  const probe = new Date(Date.UTC(year, month - 1, day));
  return (
    probe.getUTCFullYear() === year && probe.getUTCMonth() === month - 1 && probe.getUTCDate() === day
  );
}

function oneLine(text: string): string {
  return text.replace(/[\r\n]+/g, ' ');
}

export function evaluateScheduleGuard(input: ScheduleGuardInput): ScheduleGuardDecision {
  const cooldownHours = input.cooldownHours ?? DEFAULT_COOLDOWN_HOURS;
  if (!Number.isFinite(cooldownHours) || cooldownHours <= 0) {
    throw new RangeError(
      `cooldownHours must be a finite positive number, got ${String(input.cooldownHours)}`,
    );
  }
  const now = input.now;
  if (!(now instanceof Date) || Number.isNaN(now.getTime())) {
    throw new RangeError('now must be a valid Date');
  }

  // 规则 1：非 schedule 事件永不跳过（push / workflow_dispatch 必须照常执行），也不要求 meta 内容合法。
  if (input.eventName !== 'schedule') {
    return {
      skip: false,
      reason: `non-schedule event: ${input.eventName.length > 0 ? input.eventName : '(empty)'}`,
      asOf: null,
      ageHours: null,
    };
  }

  // 规则 2：冷启动没有 .data/meta.json —— 不跳过，让首轮采集把数据建起来。
  const meta = input.meta;
  if (meta === null) {
    return { skip: false, reason: 'meta.json missing (cold start)', asOf: null, ageHours: null };
  }

  // 规则 3：meta 存在时做显式边界校验，损坏数据必须炸出来而不是被静默当成「不跳过」。
  if (!isPlainObject(meta)) {
    throw new TypeError('meta must be a plain object');
  }
  const asOfRaw = meta.asOf;
  if (!isCalendarDate(asOfRaw)) {
    throw new TypeError(`meta.asOf must be a YYYY-MM-DD calendar date, got ${String(asOfRaw)}`);
  }
  const generatedAtRaw = meta.generatedAt;
  if (typeof generatedAtRaw !== 'string' || Number.isNaN(Date.parse(generatedAtRaw))) {
    throw new TypeError(
      `meta.generatedAt must be a parsable timestamp string, got ${String(generatedAtRaw)}`,
    );
  }

  const yesterdayUtc = new Date(now.getTime() - MS_PER_DAY).toISOString().slice(0, 10);
  const ageHours = (now.getTime() - Date.parse(generatedAtRaw)) / MS_PER_HOUR;
  const ageText = `${ageHours.toFixed(1)}h`;

  // 规则 4a：已覆盖昨日完整 UTC 日。
  if (asOfRaw >= yesterdayUtc) {
    return {
      skip: true,
      reason: `idempotent skip: asOf ${asOfRaw} already covers yesterday UTC (${yesterdayUtc})`,
      asOf: asOfRaw,
      ageHours,
    };
  }
  // 规则 4b：仍在冷却窗内（含 ageHours < 0 的时钟微偏移保护）。
  if (ageHours < cooldownHours) {
    return {
      skip: true,
      reason: `idempotent skip: last collection ${ageText} ago is within the ${cooldownHours}h cooldown`,
      asOf: asOfRaw,
      ageHours,
    };
  }
  return {
    skip: false,
    reason: `due: asOf ${asOfRaw} < ${yesterdayUtc} and last collection ${ageText} ago exceeds the ${cooldownHours}h cooldown`,
    asOf: asOfRaw,
    ageHours,
  };
}

export function readMetaFile(file: string): Record<string, unknown> | null {
  let raw: string;
  try {
    raw = readFileSync(file, 'utf8');
  } catch (err) {
    const code =
      typeof err === 'object' && err !== null && 'code' in err
        ? (err as { code?: unknown }).code
        : undefined;
    // 仅 ENOENT（冷启动）可降级；其余 I/O 错误必须原样抛出。
    if (code === 'ENOENT') return null;
    throw err;
  }
  const parsed: unknown = JSON.parse(raw);
  if (!isPlainObject(parsed)) {
    throw new TypeError(`meta file must contain a JSON object: ${file}`);
  }
  return parsed;
}

export function writeGithubOutputs(outputFile: string, decision: ScheduleGuardDecision): void {
  appendFileSync(outputFile, `skip=${decision.skip ? 'true' : 'false'}\n`, 'utf8');
  appendFileSync(outputFile, `reason=${oneLine(decision.reason)}\n`, 'utf8');
}

export function appendSkipSummary(summaryFile: string, decision: ScheduleGuardDecision): void {
  if (!decision.skip) return;
  const lines = [
    '## Collection summary',
    '',
    'Scheduled collection skipped by the idempotency guard.',
    '',
    `- reason: ${oneLine(decision.reason)}`,
    `- asOf: ${decision.asOf ?? 'n/a'}`,
    `- ageHours: ${decision.ageHours === null ? 'n/a' : decision.ageHours.toFixed(1)}`,
    '',
  ];
  appendFileSync(summaryFile, `${lines.join('\n')}\n`, 'utf8');
}

export function parseGuardArgs(
  argv: readonly string[],
  env: Readonly<Record<string, string | undefined>> = process.env,
): GuardCliOptions {
  let meta = path.join('.data', 'meta.json');
  let event: string | undefined;
  let cooldownHours = DEFAULT_COOLDOWN_HOURS;
  let githubActions = false;

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    // 旗标型参数必须跟一个真实取值：undefined / 空串 / 下一个旗标都算缺值（对齐 zh-coverage.ts）。
    const takeValue = (flag: string): string => {
      const value = argv[i + 1];
      if (value === undefined || value.length === 0 || value.startsWith('--')) {
        throw new Error(flag + ' requires a non-empty value');
      }
      i += 1;
      return value;
    };
    if (arg === '--meta') {
      meta = takeValue(arg);
    } else if (arg === '--event') {
      event = takeValue(arg);
    } else if (arg === '--cooldown-hours') {
      const raw = takeValue(arg);
      const value = Number(raw);
      if (!Number.isFinite(value) || value <= 0) {
        throw new RangeError('--cooldown-hours must be a finite positive number, got ' + raw);
      }
      cooldownHours = value;
    } else if (arg === '--github-actions') {
      githubActions = true;
    } else {
      throw new Error(`unknown argument: ${String(arg)}`);
    }
  }

  return {
    meta,
    event: event ?? env.GITHUB_EVENT_NAME ?? '',
    cooldownHours,
    githubActions,
  };
}

export function isDirectRun(
  entry: string | undefined,
  self: string,
  platform: string = process.platform,
): boolean {
  // 两个参数都是文件路径字符串（调用点传 fileURLToPath(import.meta.url)），
  // 不在此处做任何 URL 解析 —— 否则在 Linux 主机上跑 win32 用例必然失配。
  if (entry === undefined || entry.length === 0) return false;
  if (self.length === 0) return false;
  const a = entry.replace(/\\/g, '/');
  const b = self.replace(/\\/g, '/');
  // Windows 盘符与路径大小写不敏感；其余平台原样比对。
  return platform === 'win32' ? a.toLowerCase() === b.toLowerCase() : a === b;
}

/**
 * 组装一次守卫判定：仅 schedule 事件才读取 .data/meta.json；
 * 非 schedule 事件一律传 meta: null 且完全不碰磁盘，
 * 避免损坏的 meta.json 阻断 workflow_dispatch 手动恢复。
 */
export function decideForRun(
  options: GuardCliOptions,
  now: Date = new Date(),
  readMeta: (file: string) => Record<string, unknown> | null = readMetaFile,
): ScheduleGuardDecision {
  const meta = options.event === 'schedule' ? readMeta(options.meta) : null;
  return evaluateScheduleGuard({
    eventName: options.event,
    meta,
    now,
    cooldownHours: options.cooldownHours,
  });
}

function main(): void {
  const options = parseGuardArgs(process.argv.slice(2));
  const decision = decideForRun(options);

  if (options.githubActions) {
    const outputFile = process.env.GITHUB_OUTPUT;
    const summaryFile = process.env.GITHUB_STEP_SUMMARY;
    if (outputFile !== undefined && outputFile.length > 0) writeGithubOutputs(outputFile, decision);
    if (summaryFile !== undefined && summaryFile.length > 0) appendSkipSummary(summaryFile, decision);
  }

  process.stdout.write(`${decision.skip ? 'skip' : 'run'}: ${oneLine(decision.reason)}\n`);
}

if (isDirectRun(process.argv[1], fileURLToPath(import.meta.url))) {
  try {
    main();
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    process.stderr.write(`schedule-guard failed: ${message}\n`);
    process.exitCode = 1;
  }
}
