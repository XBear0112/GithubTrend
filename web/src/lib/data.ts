export interface JsonResponse {
  ok: boolean;
  status: number;
  json(): Promise<unknown>;
}

export type JsonFetcher = (url: string) => Promise<JsonResponse>;

export interface DataClient {
  /** base + path，用于展示与测试断言。 */
  url(path: string): string;
  /** 404 返回 null（视为「无数据」），其余失败抛错；同一 URL 内存缓存。 */
  load<T>(path: string): Promise<T | null>;
}

function joinUrl(base: string, path: string): string {
  return `${base.replace(/\/*$/, '')}/${path.replace(/^\/+/, '')}`;
}

export function createDataClient(base: string, fetcher?: JsonFetcher): DataClient {
  const doFetch: JsonFetcher = fetcher ?? ((url: string) => fetch(url));
  const cache = new Map<string, Promise<unknown>>();

  function load<T>(path: string): Promise<T | null> {
    const url = joinUrl(base, path);
    const hit = cache.get(url);
    if (hit) return hit as Promise<T | null>;

    const pending = (async (): Promise<T | null> => {
      const res = await doFetch(url);
      if (res.status === 404) return null;
      if (!res.ok) throw new Error(`HTTP ${res.status}: ${path}`);
      return (await res.json()) as T;
    })().catch((err: unknown) => {
      // 失败不缓存，保证「重试」能真正重新请求。
      cache.delete(url);
      throw err;
    });

    cache.set(url, pending);
    return pending as Promise<T | null>;
  }

  return { url: (path: string) => joinUrl(base, path), load };
}
