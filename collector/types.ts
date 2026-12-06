/** 'YYYY-MM-DD' -> 当日 star 数 */
export type DailySeries = Map<string, number>;

export interface HistoryWeek {
  week: number;
  total: number;
  days: number[];
}

export interface Candidate {
  id: number;
  name: string;
  description: string | null;
  topics: string[];
  lang: string | null;
  license: string | null;
  homepage: string | null;
  /** YYYY-MM-DD */
  createdAt: string;
  /** YYYY-MM-DD */
  pushedAt: string;
  stars: number;
  fork: boolean;
  archived: boolean;
  disabled: boolean;
  avatar: string;
}

export interface Blocklist {
  repos: string[];
  owners: string[];
}

export interface PoolEntry {
  addedAt: string;
  lowStreak: number;
  lastGain30: number | null;
}

/** key = String(repo id) */
export type PoolState = Record<string, PoolEntry>;

/** counts[id][i] 对应 dates[i] */
export interface Ledger {
  dates: string[];
  counts: Record<string, (number | null)[]>;
}

export interface RepoStat {
  id: number;
  name: string;
  lang: string | null;
  stars: number;
  createdAt: string;
  series: DailySeries;
  /** series 覆盖的最早日期 */
  coverageStart: string;
}
