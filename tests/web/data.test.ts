import { describe, expect, it, vi } from 'vitest';
import { createDataClient, type JsonFetcher, type JsonResponse } from '../../web/src/lib/data.js';

function response(status: number, body: unknown): JsonResponse {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: () => Promise.resolve(body),
  };
}

function deferred<T>(): { promise: Promise<T>; resolve: (value: T) => void } {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((res) => {
    resolve = res;
  });
  return { promise, resolve };
}

describe('createDataClient url', () => {
  it('拼接 base 与 path，容忍多余斜杠', () => {
    expect(createDataClient('/data/').url('meta.json')).toBe('/data/meta.json');
    expect(createDataClient('/data').url('meta.json')).toBe('/data/meta.json');
    expect(createDataClient('/data/').url('/series/1.json')).toBe('/data/series/1.json');
  });
});

describe('createDataClient load', () => {
  it('成功返回解析后的 JSON', async () => {
    const fetcher: JsonFetcher = vi.fn(() => Promise.resolve(response(200, { asOf: '2026-12-04' })));
    const client = createDataClient('/data/', fetcher);
    await expect(client.load<{ asOf: string }>('meta.json')).resolves.toEqual({ asOf: '2026-12-04' });
  });

  it('404 视为无数据并返回 null', async () => {
    const fetcher: JsonFetcher = vi.fn(() => Promise.resolve(response(404, null)));
    const client = createDataClient('/data/', fetcher);
    await expect(client.load('series/999.json')).resolves.toBeNull();
  });

  it('其他非 2xx 抛错并带上状态码', async () => {
    const fetcher: JsonFetcher = vi.fn(() => Promise.resolve(response(500, null)));
    const client = createDataClient('/data/', fetcher);
    await expect(client.load('meta.json')).rejects.toThrow('HTTP 500: meta.json');
  });

  it('同一 URL 只请求一次（内存缓存，含并发）', async () => {
    const gate = deferred<JsonResponse>();
    const fetcher: JsonFetcher = vi.fn(() => gate.promise);
    const client = createDataClient('/data/', fetcher);

    const first = client.load<{ n: number }>('repos.json');
    const second = client.load<{ n: number }>('repos.json');
    gate.resolve(response(200, { n: 1 }));

    await expect(first).resolves.toEqual({ n: 1 });
    await expect(second).resolves.toEqual({ n: 1 });
    await expect(client.load<{ n: number }>('repos.json')).resolves.toEqual({ n: 1 });
    expect(fetcher).toHaveBeenCalledTimes(1);
  });

  it('失败不写入缓存，重试会真正重新请求', async () => {
    let call = 0;
    const fetcher: JsonFetcher = vi.fn(() => {
      call += 1;
      return Promise.resolve(call === 1 ? response(500, null) : response(200, { ok: true }));
    });
    const client = createDataClient('/data/', fetcher);

    await expect(client.load('meta.json')).rejects.toThrow('HTTP 500');
    await expect(client.load<{ ok: boolean }>('meta.json')).resolves.toEqual({ ok: true });
    expect(fetcher).toHaveBeenCalledTimes(2);
  });

  it('网络异常同样不缓存', async () => {
    let call = 0;
    const fetcher: JsonFetcher = vi.fn(() => {
      call += 1;
      return call === 1 ? Promise.reject(new Error('network down')) : Promise.resolve(response(200, 1));
    });
    const client = createDataClient('/data/', fetcher);

    await expect(client.load('meta.json')).rejects.toThrow('network down');
    await expect(client.load('meta.json')).resolves.toBe(1);
    expect(fetcher).toHaveBeenCalledTimes(2);
  });

  it('404 结果被缓存（无数据是稳定事实）', async () => {
    const fetcher: JsonFetcher = vi.fn(() => Promise.resolve(response(404, null)));
    const client = createDataClient('/data/', fetcher);
    await expect(client.load('series/1.json')).resolves.toBeNull();
    await expect(client.load('series/1.json')).resolves.toBeNull();
    expect(fetcher).toHaveBeenCalledTimes(1);
  });
});
