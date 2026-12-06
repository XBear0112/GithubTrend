import type { SeriesFile, WindowKey } from '../../../shared/types.js';
import { shiftDate, windowStart } from './view.js';

export interface ChartData {
  dates: string[];
  daily: number[];
  cumulative: number[];
  windowStart: string;
}

/**
 * 序列文件按「首日 + 连续每日计数」存储，末尾通常等于最新 asOf。
 * 查看历史快照时同一个 series 文件会包含 asOf 之后的数据，必须截断，
 * 否则历史视图会画出该快照日之后才发生的增长。
 */
/**
 * 窗口高亮起点下标。序列首日可能晚于 windowStart（新建仓库的历史不足 w 天），
 * 此时 indexOf 会返回 -1 导致 markArea 消失，因此取第一个 >= windowStart 的日期。
 * 序列全部早于 windowStart 时返回 -1。
 */
export function windowStartIndex(dates: readonly string[], start: string): number {
  return dates.findIndex((date) => date >= start);
}

export function toChartData(file: SeriesFile, asOf: string, w: WindowKey): ChartData {
  const dates: string[] = [];
  const daily: number[] = [];
  const cumulative: number[] = [];
  let total = 0;
  for (let i = 0; i < file.days.length; i++) {
    const date = shiftDate(file.start, i);
    if (date > asOf) break;
    const raw = file.days[i] ?? 0;
    const value = Number.isFinite(raw) && raw > 0 ? raw : 0;
    total += value;
    dates.push(date);
    daily.push(value);
    cumulative.push(total);
  }
  return { dates, daily, cumulative, windowStart: windowStart(asOf, w) };
}
