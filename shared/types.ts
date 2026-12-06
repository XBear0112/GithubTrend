export type WindowKey = 7 | 14 | 30 | 90 | 180;

/** 允许的唯一一处运行时常量：窗口键列表（前端与采集器共用）。 */
export const WINDOW_KEYS: readonly WindowKey[] = [7, 14, 30, 90, 180];

export interface RepoRow {
  id: number;
  name: string;
  lang: string | null;
  stars: number;
  gain: number;
  prevGain: number | null;
  rel: number | null;
  /** YYYY-MM-DD */
  createdAt: string;
  /** 仅绝对增量 TopN 内的行有值，其余 null */
  rankDelta: number | 'NEW' | null;
}

export interface Snapshot {
  asOf: string;
  generatedAt: string;
  windows: Record<WindowKey, RepoRow[]>;
}

export interface RepoMeta {
  id: number;
  name: string;
  description: string | null;
  topics: string[];
  license: string | null;
  homepage: string | null;
  createdAt: string;
  pushedAt: string;
  avatar: string;
}

export interface Meta {
  version: 1;
  asOf: string;
  generatedAt: string;
  ledgerDays: number;
  scanned: number;
  poolSize: number;
  apiCalls: { search: number; core: number };
  failures: number;
  warnings: string[];
}

/** start=首日 YYYY-MM-DD，days 连续每日计数，末尾为 asOf */
export interface SeriesFile {
  id: number;
  start: string;
  days: number[];
}
