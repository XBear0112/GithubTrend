import type { DailySeries, HistoryWeek } from './types.js';

const DAY_SECONDS = 86_400;
const DAY_MS = DAY_SECONDS * 1000;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

/** 取 UTC 日期，格式 YYYY-MM-DD。 */
export function toDateStr(d: Date): string {
  const y = String(d.getUTCFullYear()).padStart(4, '0');
  const m = String(d.getUTCMonth() + 1).padStart(2, '0');
  const day = String(d.getUTCDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

/**
 * 构造 UTC 零点 Date。
 * 用 setUTCFullYear 而非 Date.UTC：后者会把 0..99 的年份映射到 1900..1999，
 * 导致 '0026-01-01' 这类合法字符串被误判。
 */
function toUtcMidnight(date: string): Date {
  const dt = new Date(0);
  dt.setUTCFullYear(Number(date.slice(0, 4)), Number(date.slice(5, 7)) - 1, Number(date.slice(8, 10)));
  return dt;
}

/** 严格校验格式且为真实日期（'2026-02-30' 为 false）。 */
export function isDateStr(s: unknown): s is string {
  if (typeof s !== 'string' || !DATE_RE.test(s)) return false;
  const dt = toUtcMidnight(s);
  return (
    dt.getUTCFullYear() === Number(s.slice(0, 4)) &&
    dt.getUTCMonth() === Number(s.slice(5, 7)) - 1 &&
    dt.getUTCDate() === Number(s.slice(8, 10))
  );
}

function requireDate(date: string, label: string): Date {
  if (!isDateStr(date)) {
    throw new RangeError(`${label} is not a valid YYYY-MM-DD date: ${String(date)}`);
  }
  return toUtcMidnight(date);
}

/** date + n 天（n 可为负）；非法日期或 n 非整数抛 RangeError。 */
export function addDays(date: string, n: number): string {
  const dt = requireDate(date, 'date');
  if (typeof n !== 'number' || !Number.isInteger(n)) {
    throw new RangeError(`n must be an integer, got ${String(n)}`);
  }
  dt.setUTCDate(dt.getUTCDate() + n);
  return toDateStr(dt);
}

/** a - b 的天数。 */
export function diffDays(a: string, b: string): number {
  const ms = requireDate(a, 'a').getTime() - requireDate(b, 'b').getTime();
  return Math.round(ms / DAY_MS);
}

function isCount(v: unknown): v is number {
  return typeof v === 'number' && Number.isInteger(v) && v >= 0;
}

/**
 * 把 history 接口的分周数据展平为逐日序列。
 * days[i] 的日期 = toDateStr(new Date((week + i*86400)*1000))；输入可乱序。
 */
export function flattenHistory(weeks: HistoryWeek[]): { series: DailySeries; coverageStart: string } {
  if (!Array.isArray(weeks)) throw new TypeError('weeks must be an array');
  if (weeks.length === 0) throw new RangeError('weeks must not be empty');

  const series: DailySeries = new Map();
  let minWeek = Number.POSITIVE_INFINITY;

  for (const w of weeks) {
    if (typeof w !== 'object' || w === null) throw new TypeError('week entry must be an object');
    if (typeof w.week !== 'number' || !Number.isFinite(w.week)) {
      throw new TypeError(`week must be a finite number, got ${String(w.week)}`);
    }
    const start = new Date(w.week * 1000);
    if (
      start.getUTCDay() !== 0 ||
      start.getUTCHours() !== 0 ||
      start.getUTCMinutes() !== 0 ||
      start.getUTCSeconds() !== 0 ||
      start.getUTCMilliseconds() !== 0
    ) {
      throw new TypeError(`week ${w.week} is not a Sunday 00:00 UTC timestamp`);
    }
    if (!Array.isArray(w.days) || w.days.length !== 7) {
      throw new TypeError(`week ${w.week} must carry exactly 7 daily counts`);
    }
    if (!isCount(w.total)) {
      throw new TypeError(`week ${w.week} has a non-integer or negative total: ${String(w.total)}`);
    }
    w.days.forEach((count, i) => {
      if (!isCount(count)) {
        throw new TypeError(
          `week ${w.week} day ${i} is not a finite non-negative integer: ${String(count)}`,
        );
      }
      series.set(toDateStr(new Date((w.week + i * DAY_SECONDS) * 1000)), count);
    });
    if (w.week < minWeek) minWeek = w.week;
  }

  return { series, coverageStart: toDateStr(new Date(minWeek * 1000)) };
}

/** 合并两页（b 为更早一页）；日期冲突时以 a 为准，coverageStart 取更早者。 */
export function mergeSeries(
  a: { series: DailySeries; coverageStart: string },
  b: { series: DailySeries; coverageStart: string },
): { series: DailySeries; coverageStart: string } {
  const series: DailySeries = new Map(b.series);
  for (const [date, count] of a.series) series.set(date, count);
  const coverageStart = diffDays(b.coverageStart, a.coverageStart) < 0 ? b.coverageStart : a.coverageStart;
  return { series, coverageStart };
}

/** Σ series.get(addDays(asOf, -k)) ?? 0，k ∈ [0, w)。 */
export function windowGain(series: DailySeries, asOf: string, w: number): number {
  let sum = 0;
  for (let k = 0; k < w; k++) sum += series.get(addDays(asOf, -k)) ?? 0;
  return sum;
}

/**
 * 前一个等长窗口 [asOf-2w+1, asOf-w] 之和；
 * 覆盖不足（coverageStart 晚于窗口起点）返回 null。
 */
export function prevWindowGain(
  series: DailySeries,
  coverageStart: string,
  asOf: string,
  w: number,
): number | null {
  const start = addDays(asOf, -2 * w + 1);
  if (diffDays(coverageStart, start) > 0) return null;
  let sum = 0;
  for (let k = w; k < 2 * w; k++) sum += series.get(addDays(asOf, -k)) ?? 0;
  return sum;
}

/**
 * 在 today-1 … today-maxLookback 中找最近的、所有哨兵当日计数都 > 0 的日期。
 * 哨兵为空抛 RangeError；全部找不到抛 Error（信息含 "sentinel"）。
 */
export function detectAsOf(sentinels: DailySeries[], today: string, maxLookback = 3): string {
  if (sentinels.length === 0) throw new RangeError('sentinels must not be empty');
  for (let k = 1; k <= maxLookback; k++) {
    const date = addDays(today, -k);
    if (sentinels.every((s) => (s.get(date) ?? 0) > 0)) return date;
  }
  throw new Error(
    `sentinel check failed: no date within ${today}-1..${today}-${maxLookback} has positive counts for all sentinels`,
  );
}
