import { describe, expect, it } from 'vitest';
import {
  AcceptedTimeoutError,
  GitHubClient,
  NotFoundError,
  RateLimitError,
} from '../collector/github/client.js';

interface Harness {
  client: GitHubClient;
  urls: string[];
  headers: Record<string, string>[];
  starts: number[];
  slept: number[];
}

function harness(
  responder: (url: string, n: number) => Response,
  over: { token?: string; searchMinIntervalMs?: number; maxRateLimitWaitMs?: number } = {},
): Harness {
  const urls: string[] = [];
  const headers: Record<string, string>[] = [];
  const starts: number[] = [];
  const slept: number[] = [];
  let nowMs = 0;

  const fetchFn = (async (input: unknown, init?: RequestInit): Promise<Response> => {
    const url = String(input);
    urls.push(url);
    headers.push((init?.headers ?? {}) as Record<string, string>);
    starts.push(nowMs);
    return responder(url, urls.length);
  }) as typeof fetch;

  const client = new GitHubClient({
    token: over.token,
    fetch: fetchFn,
    sleep: async (ms: number) => {
      slept.push(ms);
      nowMs += ms;
    },
    now: () => nowMs,
    concurrency: 4,
    searchMinIntervalMs: over.searchMinIntervalMs ?? 0,
    maxRateLimitWaitMs: over.maxRateLimitWaitMs ?? 3_900_000,
  });

  return { client, urls, headers, starts, slept };
}

function ok(body: unknown = { ok: true }): Response {
  return new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } });
}

describe('GitHubClient 请求头', () => {
  it('带 token 时发送 Authorization，其余头固定', async () => {
    const h = harness(() => ok(), { token: 'secret' });
    await h.client.getJson('/repos/a/b');
    expect(h.headers[0]?.['Authorization']).toBe('Bearer secret');
    expect(h.headers[0]?.['Accept']).toBe('application/vnd.github+json');
    expect(h.headers[0]?.['X-GitHub-Api-Version']).toBe('2022-11-28');
    expect(h.headers[0]?.['User-Agent']).toBe('github-trend-collector');
    expect(h.urls[0]).toBe('https://api.github.com/repos/a/b');
  });

  it('无 token 时不发 Authorization', async () => {
    const h = harness(() => ok());
    await h.client.getJson('/repos/a/b');
    expect(h.headers[0]?.['Authorization']).toBeUndefined();
  });
});

describe('GitHubClient 状态处理', () => {
  it('202 重试 3 次后成功，calls 含重试', async () => {
    const h = harness((_url, n) => (n <= 3 ? new Response('', { status: 202 }) : ok({ v: 1 })));
    const res = await h.client.getJson<{ v: number }>('/repos/a/b');
    expect(res.data.v).toBe(1);
    expect(h.slept).toEqual([2000, 4000, 8000]);
    expect(h.client.calls.core).toBe(4);
  });

  it('202 重试耗尽抛 AcceptedTimeoutError', async () => {
    const h = harness(() => new Response('', { status: 202 }));
    await expect(h.client.getJson('/repos/a/b')).rejects.toBeInstanceOf(AcceptedTimeoutError);
    expect(h.urls.length).toBe(4);
  });

  it('retry-after 按秒等待后重试', async () => {
    const h = harness((_url, n) =>
      n === 1
        ? new Response('', { status: 429, headers: { 'retry-after': '5' } })
        : ok(),
    );
    await h.client.getJson('/repos/a/b');
    expect(h.slept).toEqual([5000]);
    expect(h.client.calls.core).toBe(2);
  });

  it('remaining=0 时等待到 reset+1s 再重试', async () => {
    const h = harness((_url, n) =>
      n === 1
        ? new Response('', {
            status: 403,
            headers: { 'x-ratelimit-remaining': '0', 'x-ratelimit-reset': '60' },
          })
        : ok(),
    );
    await h.client.getJson('/repos/a/b');
    expect(h.slept).toEqual([61_000]);
    expect(h.client.calls.core).toBe(2);
  });

  it('等待超过上限抛 RateLimitError', async () => {
    const h = harness(
      () =>
        new Response('', {
          status: 403,
          headers: { 'x-ratelimit-remaining': '0', 'x-ratelimit-reset': '5000' },
        }),
      { maxRateLimitWaitMs: 3_900_000 },
    );
    await expect(h.client.getJson('/repos/a/b')).rejects.toBeInstanceOf(RateLimitError);
    expect(h.urls.length).toBe(1);
  });

  it('5xx 退避后成功', async () => {
    const h = harness((_url, n) => (n === 1 ? new Response('boom', { status: 500 }) : ok()));
    await h.client.getJson('/repos/a/b');
    expect(h.slept).toEqual([1000]);
    expect(h.client.calls.core).toBe(2);
  });

  it('5xx 退避耗尽后抛错', async () => {
    const h = harness(() => new Response('boom', { status: 503 }));
    await expect(h.client.getJson('/repos/a/b')).rejects.toThrow(/503/);
    expect(h.slept).toEqual([1000, 2000, 4000]);
  });

  it('404 抛 NotFoundError', async () => {
    const h = harness(() => new Response('{}', { status: 404 }));
    await expect(h.client.getJson('/repos/a/b')).rejects.toBeInstanceOf(NotFoundError);
  });

  it('其他状态抛错且含状态码与响应体', async () => {
    const h = harness(() => new Response('unprocessable', { status: 422 }));
    await expect(h.client.getJson('/repos/a/b')).rejects.toThrow(/422.*unprocessable/);
  });
});

describe('GitHubClient 配额与节流', () => {
  it('rateLimit() 不计入 calls', async () => {
    const h = harness(() =>
      ok({ resources: { core: { remaining: 4321, reset: 99 }, search: { remaining: 27, reset: 98 } } }),
    );
    const rl = await h.client.rateLimit();
    expect(rl.core.remaining).toBe(4321);
    expect(rl.search.remaining).toBe(27);
    expect(h.client.calls).toEqual({ search: 0, core: 0 });
  });

  it('search 请求起始间隔 >= searchMinIntervalMs 且计数归 search', async () => {
    const h = harness(() => ok(), { searchMinIntervalMs: 2100 });
    await h.client.getJson('/search/repositories?q=a', { kind: 'search' });
    await h.client.getJson('/search/repositories?q=b', { kind: 'search' });
    expect(h.starts.length).toBe(2);
    expect((h.starts[1] ?? 0) - (h.starts[0] ?? 0)).toBeGreaterThanOrEqual(2100);
    expect(h.client.calls).toEqual({ search: 2, core: 0 });
  });
});

describe('GitHubClient 请求超时', () => {
  it('非法 requestTimeoutMs 构造抛 RangeError', () => {
    for (const bad of [0, -1, Number.NaN, Number.POSITIVE_INFINITY]) {
      expect(() => new GitHubClient({ requestTimeoutMs: bad })).toThrow(RangeError);
    }
    expect(() => new GitHubClient({ requestTimeoutMs: 1000 })).not.toThrow();
  });

  it('正常请求携带 AbortSignal', async () => {
    const signals: (AbortSignal | undefined)[] = [];
    const fetchFn = (async (_input: unknown, init?: RequestInit): Promise<Response> => {
      signals.push(init?.signal ?? undefined);
      return ok();
    }) as typeof fetch;
    const client = new GitHubClient({
      fetch: fetchFn,
      sleep: async () => {},
      now: () => 0,
      searchMinIntervalMs: 0,
      requestTimeoutMs: 5000,
    });
    await client.getJson('/repos/a/b');
    expect(signals.length).toBe(1);
    expect(signals[0]).toBeInstanceOf(AbortSignal);
    expect(signals[0]?.aborted).toBe(false);
  });

  it('超时异常走网络重试退避，耗尽后抛出', async () => {
    let attempts = 0;
    const fetchFn = (async (): Promise<Response> => {
      attempts += 1;
      const err = new Error('The operation was aborted due to timeout');
      err.name = 'TimeoutError';
      throw err;
    }) as typeof fetch;
    const slept: number[] = [];
    const client = new GitHubClient({
      fetch: fetchFn,
      sleep: async (ms: number) => {
        slept.push(ms);
      },
      now: () => 0,
      searchMinIntervalMs: 0,
      requestTimeoutMs: 10,
    });
    await expect(client.getJson('/repos/a/b')).rejects.toThrow(/aborted/);
    expect(attempts).toBe(4);
    expect(slept).toEqual([1000, 2000, 4000]);
  });

  it('status 200 但 res.json() 抛 TimeoutError 时走 SERVER_BACKOFF_MS 退避后成功', async () => {
    let attempts = 0;
    const fetchFn = (async (): Promise<Response> => {
      attempts += 1;
      if (attempts <= 2) {
        return {
          status: 200,
          headers: new Headers(),
          json: async () => {
            const err = new Error('body read timed out');
            err.name = 'TimeoutError';
            throw err;
          },
        } as unknown as Response;
      }
      return ok({ v: 7 });
    }) as typeof fetch;
    const slept: number[] = [];
    const client = new GitHubClient({
      fetch: fetchFn,
      sleep: async (ms: number) => {
        slept.push(ms);
      },
      now: () => 0,
      searchMinIntervalMs: 0,
    });

    const res = await client.getJson<{ v: number }>('/repos/a/b');
    expect(res.data.v).toBe(7);
    expect(attempts).toBe(3);
    expect(slept).toEqual([1000, 2000]);
  });

  it('res.json() 退避耗尽后抛出原异常', async () => {
    let attempts = 0;
    const fetchFn = (async (): Promise<Response> => {
      attempts += 1;
      return {
        status: 200,
        headers: new Headers(),
        json: async () => {
          const err = new Error('body read timed out');
          err.name = 'TimeoutError';
          throw err;
        },
      } as unknown as Response;
    }) as typeof fetch;
    const slept: number[] = [];
    const client = new GitHubClient({
      fetch: fetchFn,
      sleep: async (ms: number) => {
        slept.push(ms);
      },
      now: () => 0,
      searchMinIntervalMs: 0,
    });

    await expect(client.getJson('/repos/a/b')).rejects.toThrow(/body read timed out/);
    expect(attempts).toBe(4);
    expect(slept).toEqual([1000, 2000, 4000]);
  });

  it('res.json() 抛 SyntaxError 不重试，直接抛出', async () => {
    let attempts = 0;
    const fetchFn = (async (): Promise<Response> => {
      attempts += 1;
      return {
        status: 200,
        headers: new Headers(),
        json: async () => {
          throw new SyntaxError('Unexpected token < in JSON');
        },
      } as unknown as Response;
    }) as typeof fetch;
    const slept: number[] = [];
    const client = new GitHubClient({
      fetch: fetchFn,
      sleep: async (ms: number) => {
        slept.push(ms);
      },
      now: () => 0,
      searchMinIntervalMs: 0,
    });

    await expect(client.getJson('/repos/a/b')).rejects.toBeInstanceOf(SyntaxError);
    expect(attempts).toBe(1);
    expect(slept).toEqual([]);
  });
});
