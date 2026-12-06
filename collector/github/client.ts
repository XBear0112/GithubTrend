import pLimit from 'p-limit';

export class RateLimitError extends Error {}
export class NotFoundError extends Error {}
export class AcceptedTimeoutError extends Error {}

export interface ClientOptions {
  token?: string;
  fetch?: typeof fetch;
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
  concurrency?: number;
  searchMinIntervalMs?: number;
  maxRateLimitWaitMs?: number;
}

export interface JsonResponse<T> {
  status: number;
  data: T;
  headers: Headers;
}

interface RateLimitResource {
  remaining: number;
  reset: number;
}

interface RateLimitPayload {
  resources?: { core?: RateLimitResource; search?: RateLimitResource };
}

const BASE_URL = 'https://api.github.com';
const API_VERSION = '2022-11-28';
const USER_AGENT = 'github-trend-collector';
/** 202 → 2s / 4s / 8s，共 3 次重试 */
const ACCEPTED_BACKOFF_MS = [2000, 4000, 8000];
/** 5xx 与网络错误 → 1s / 2s / 4s，共 3 次重试 */
const SERVER_BACKOFF_MS = [1000, 2000, 4000];
const MAX_RETRY_AFTER_RETRIES = 3;
const MAX_RATE_LIMIT_RETRIES = 3;

export class GitHubClient {
  readonly calls: { search: number; core: number } = { search: 0, core: 0 };

  private readonly token: string | undefined;
  private readonly fetchFn: typeof fetch;
  private readonly sleep: (ms: number) => Promise<void>;
  private readonly now: () => number;
  private readonly limit: ReturnType<typeof pLimit>;
  private readonly searchMinIntervalMs: number;
  private readonly maxRateLimitWaitMs: number;
  private searchChain: Promise<void> = Promise.resolve();
  private lastSearchStart = Number.NEGATIVE_INFINITY;

  constructor(opts: ClientOptions = {}) {
    this.token = opts.token;
    this.fetchFn = opts.fetch ?? globalThis.fetch;
    this.sleep = opts.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
    this.now = opts.now ?? Date.now;
    this.limit = pLimit(Math.max(1, opts.concurrency ?? 6));
    this.searchMinIntervalMs = opts.searchMinIntervalMs ?? 2100;
    this.maxRateLimitWaitMs = opts.maxRateLimitWaitMs ?? 3_900_000;
  }

  async getJson<T>(
    pathOrUrl: string,
    opts: { kind?: 'core' | 'search' } = {},
  ): Promise<JsonResponse<T>> {
    const url = this.resolve(pathOrUrl);
    if ((opts.kind ?? 'core') === 'search') return this.sendSearch<T>(url);
    return this.limit(() => this.send<T>(url, 'core', true));
  }

  /** 配额预检：GitHub 不对 /rate_limit 计配额，故不计入 calls。 */
  async rateLimit(): Promise<{
    core: { remaining: number; reset: number };
    search: { remaining: number; reset: number };
  }> {
    const { data } = await this.send<RateLimitPayload>(`${BASE_URL}/rate_limit`, 'core', false);
    const core = data.resources?.core ?? { remaining: 0, reset: 0 };
    const search = data.resources?.search ?? { remaining: 0, reset: 0 };
    return {
      core: { remaining: core.remaining, reset: core.reset },
      search: { remaining: search.remaining, reset: search.reset },
    };
  }

  private resolve(pathOrUrl: string): string {
    if (pathOrUrl.startsWith('http://') || pathOrUrl.startsWith('https://')) return pathOrUrl;
    return `${BASE_URL}${pathOrUrl.startsWith('/') ? '' : '/'}${pathOrUrl}`;
  }

  private buildHeaders(): Record<string, string> {
    const headers: Record<string, string> = {
      Accept: 'application/vnd.github+json',
      'X-GitHub-Api-Version': API_VERSION,
      'User-Agent': USER_AGENT,
    };
    if (this.token !== undefined && this.token !== '') {
      headers['Authorization'] = `Bearer ${this.token}`;
    }
    return headers;
  }

  /** search 请求串行，且相邻两次请求的起始时刻间隔 ≥ searchMinIntervalMs。 */
  private async sendSearch<T>(url: string): Promise<JsonResponse<T>> {
    const previous = this.searchChain;
    let release: () => void = () => {};
    this.searchChain = new Promise<void>((resolve) => {
      release = resolve;
    });
    await previous;
    try {
      const wait = this.lastSearchStart + this.searchMinIntervalMs - this.now();
      if (wait > 0) await this.sleep(wait);
      this.lastSearchStart = this.now();
      return await this.send<T>(url, 'search', true);
    } finally {
      release();
    }
  }

  private async send<T>(url: string, kind: 'core' | 'search', count: boolean): Promise<JsonResponse<T>> {
    let accepted = 0;
    let retryAfter = 0;
    let rateLimited = 0;
    let server = 0;

    for (;;) {
      if (count) this.calls[kind] += 1;

      let res: Response;
      try {
        res = await this.fetchFn(url, { headers: this.buildHeaders() });
      } catch (err) {
        if (server >= SERVER_BACKOFF_MS.length) throw err;
        await this.sleep(SERVER_BACKOFF_MS[server] ?? 4000);
        server += 1;
        continue;
      }

      const status = res.status;

      if (status === 200) {
        const data = (await res.json()) as T;
        return { status, data, headers: res.headers };
      }

      if (status === 202) {
        if (accepted >= ACCEPTED_BACKOFF_MS.length) {
          throw new AcceptedTimeoutError(`GET ${url} still returned 202 after ${accepted} retries`);
        }
        await this.sleep(ACCEPTED_BACKOFF_MS[accepted] ?? 8000);
        accepted += 1;
        continue;
      }

      if (status === 404) throw new NotFoundError(`GET ${url} returned 404`);

      if (status === 403 || status === 429) {
        const retryAfterHeader = res.headers.get('retry-after');
        if (retryAfterHeader !== null) {
          const seconds = Number(retryAfterHeader);
          if (retryAfter >= MAX_RETRY_AFTER_RETRIES) {
            throw new Error(`GET ${url} kept returning ${status} with retry-after after ${retryAfter} retries`);
          }
          await this.sleep((Number.isFinite(seconds) ? seconds : 1) * 1000);
          retryAfter += 1;
          continue;
        }

        if (res.headers.get('x-ratelimit-remaining') === '0') {
          const resetHeader = res.headers.get('x-ratelimit-reset');
          const resetMs = resetHeader === null ? Number.NaN : Number(resetHeader) * 1000;
          const waitMs = (Number.isFinite(resetMs) ? Math.max(0, resetMs - this.now()) : 0) + 1000;
          if (waitMs > this.maxRateLimitWaitMs) {
            throw new RateLimitError(
              `GET ${url} hit rate limit; waiting ${waitMs}ms exceeds cap ${this.maxRateLimitWaitMs}ms`,
            );
          }
          if (rateLimited >= MAX_RATE_LIMIT_RETRIES) {
            throw new RateLimitError(`GET ${url} still rate limited after ${rateLimited} retries`);
          }
          await this.sleep(waitMs);
          rateLimited += 1;
          continue;
        }

        const body = await res.text();
        throw new Error(`GET ${url} failed with ${status}: ${body.slice(0, 200)}`);
      }

      if (status >= 500) {
        const body = await res.text();
        if (server >= SERVER_BACKOFF_MS.length) {
          throw new Error(`GET ${url} failed with ${status} after ${server} retries: ${body.slice(0, 200)}`);
        }
        await this.sleep(SERVER_BACKOFF_MS[server] ?? 4000);
        server += 1;
        continue;
      }

      const body = await res.text();
      throw new Error(`GET ${url} failed with ${status}: ${body.slice(0, 200)}`);
    }
  }
}
