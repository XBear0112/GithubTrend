import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import * as cheerio from 'cheerio';
import { describe, expect, it } from 'vitest';
import { fetchTrending, parseTrending } from '../collector/trending.js';

const html = readFileSync(fileURLToPath(new URL('./fixtures/trending-weekly.html', import.meta.url)), 'utf8');

describe('parseTrending', () => {
  it('解析结果数量等于页面中 article.Box-row 数量且 > 0', () => {
    const expected = cheerio.load(html)('article.Box-row').length;
    const names = parseTrending(html);
    expect(expected).toBeGreaterThan(0);
    expect(names.length).toBe(expected);
  });

  it('每项都是 owner/repo 形式', () => {
    for (const name of parseTrending(html)) {
      expect(name).toMatch(/^[\w.-]+\/[\w.-]+$/);
    }
  });

  it('结构不匹配返回空数组', () => {
    expect(parseTrending('not html at all <<<>>> &&&')).toEqual([]);
    expect(parseTrending('<html><body><div>nothing</div></body></html>')).toEqual([]);
  });

  it('去重且保序', () => {
    const dup = `<article class="Box-row"><h2><a href="/a/b">a/b</a></h2></article>
      <article class="Box-row"><h2><a href="/c/d">c/d</a></h2></article>
      <article class="Box-row"><h2><a href="/a/b">a/b</a></h2></article>`;
    expect(parseTrending(dup)).toEqual(['a/b', 'c/d']);
  });
});

describe('fetchTrending', () => {
  const cfg = { trendingLanguages: ['', 'python'], trendingSince: ['daily'] };

  it('单页 500 记 warning 并继续', async () => {
    const urls: string[] = [];
    const fetchFn = (async (input: unknown): Promise<Response> => {
      const url = String(input);
      urls.push(url);
      if (url.includes('/python')) return new Response('boom', { status: 500 });
      return new Response(
        '<article class="Box-row"><h2><a href="/a/b">a/b</a></h2></article>',
        { status: 200 },
      );
    }) as typeof fetch;

    const slept: number[] = [];
    const { names, warnings } = await fetchTrending(fetchFn, cfg, async (ms) => {
      slept.push(ms);
    });

    expect(urls).toEqual([
      'https://github.com/trending?since=daily',
      'https://github.com/trending/python?since=daily',
    ]);
    expect(names).toEqual(['a/b']);
    expect(warnings.length).toBe(1);
    expect(warnings[0]).toContain('500');
    expect(slept).toEqual([1000]);
  });

  it('解析为空也记 warning', async () => {
    const fetchFn = (async (): Promise<Response> => new Response('<html></html>', { status: 200 })) as typeof fetch;
    const { names, warnings } = await fetchTrending(fetchFn, { trendingLanguages: [''], trendingSince: ['daily'] }, async () => {});
    expect(names).toEqual([]);
    expect(warnings.length).toBe(1);
    expect(warnings[0]).toContain('parsed 0');
  });
});
