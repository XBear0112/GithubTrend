import type { Ledger } from './types.js';
import { diffDays, isDateStr } from './windows.js';

export function emptyLedger(): Ledger {
  return { dates: [], counts: {} };
}

/**
 * 写入一列（不可变：不修改入参 ledger / counts / 任何行数组）。
 * date == 最后一列 → 替换；date > 最后一列 → 追加；date < 最后一列 → RangeError。
 * 今日未出现的仓库在新列填 null；随后裁剪为最近 keepDays 列，并删除全 null 的仓库。
 */
export function updateLedger(
  ledger: Ledger,
  date: string,
  counts: Map<number, number>,
  keepDays: number,
): Ledger {
  if (!isDateStr(date)) throw new RangeError(`date is not a valid YYYY-MM-DD date: ${String(date)}`);

  const dates = [...ledger.dates];
  let replace = false;
  const last = dates[dates.length - 1];
  if (last === undefined) {
    dates.push(date);
  } else {
    const cmp = diffDays(date, last);
    if (cmp === 0) replace = true;
    else if (cmp > 0) dates.push(date);
    else throw new RangeError(`ledger dates must not go backwards: ${date} < ${last}`);
  }

  const nextCounts: Record<string, (number | null)[]> = {};
  for (const [key, row] of Object.entries(ledger.counts)) {
    const value = counts.get(Number(key)) ?? null;
    const next = [...row];
    if (replace) next[next.length - 1] = value;
    else next.push(value);
    nextCounts[key] = next;
  }
  for (const [id, value] of counts) {
    const key = String(id);
    if (key in nextCounts) continue;
    const row: (number | null)[] = new Array<number | null>(dates.length).fill(null);
    row[row.length - 1] = value;
    nextCounts[key] = row;
  }

  const start = Math.max(0, dates.length - keepDays);
  const trimmedDates = dates.slice(start);
  const trimmedCounts: Record<string, (number | null)[]> = {};
  for (const [key, row] of Object.entries(nextCounts)) {
    const trimmed = row.slice(start);
    if (trimmed.some((v) => v !== null)) trimmedCounts[key] = trimmed;
  }

  return { dates: trimmedDates, counts: trimmedCounts };
}

/**
 * 用「今日值」与「最早的非 null 更早列值」估算日均增量。
 * 今日为 null 或没有更早的非 null 值 → null。
 */
export function estDaily(ledger: Ledger, id: number): number | null {
  const row = ledger.counts[String(id)];
  const lastIdx = ledger.dates.length - 1;
  if (row === undefined || lastIdx < 0) return null;
  const today = row[lastIdx];
  if (today === null || today === undefined) return null;
  const todayDate = ledger.dates[lastIdx];
  if (todayDate === undefined) return null;

  for (let i = 0; i < lastIdx; i++) {
    const old = row[i];
    const oldDate = ledger.dates[i];
    if (old === null || old === undefined || oldDate === undefined) continue;
    const span = diffDays(todayDate, oldDate);
    if (span <= 0) return null;
    return (today - old) / span;
  }
  return null;
}

/** 列数。 */
export function ledgerDays(ledger: Ledger): number {
  return ledger.dates.length;
}
