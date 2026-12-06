import * as cheerio from 'cheerio';

export interface TrendingConfig {
  trendingLanguages: readonly string[];
  trendingSince: readonly string[];
}

const TRENDING_BASE = 'https://github.com/trending';
const PAGE_GAP_MS = 1000;

/** 解析 article.Box-row h2 a 的 href → owner/repo；去重保序；结构不匹配返回 []。 */
export function parseTrending(html: string): string[] {
  const $ = cheerio.load(html);
  const out: string[] = [];
  const seen = new Set<string>();
  $('article.Box-row h2 a').each((_, el) => {
    const href = $(el).attr('href');
    if (typeof href !== 'string') return;
    const name = href.replace(/^\/+/, '').trim();
    if (name.length === 0 || seen.has(name)) return;
    seen.add(name);
    out.push(name);
  });
  return out;
}

/** 抓取 trending 页面（HTML，不消耗 API 配额）；单页失败记 warning 并继续。 */
export async function fetchTrending(
  fetchFn: typeof fetch,
  cfg: TrendingConfig,
  sleep: (ms: number) => Promise<void>,
): Promise<{ names: string[]; warnings: string[] }> {
  const names: string[] = [];
  const warnings: string[] = [];
  const seen = new Set<string>();
  let first = true;

  for (const lang of cfg.trendingLanguages) {
    for (const since of cfg.trendingSince) {
      if (!first) await sleep(PAGE_GAP_MS);
      first = false;
      const url = `${TRENDING_BASE}${lang === '' ? '' : `/${encodeURIComponent(lang)}`}?since=${since}`;
      const res = await fetchFn(url, {
        headers: { 'User-Agent': 'github-trend-collector', Accept: 'text/html' },
      });
      if (res.status !== 200) {
        warnings.push(`trending ${url} returned HTTP ${res.status}`);
        continue;
      }
      const parsed = parseTrending(await res.text());
      if (parsed.length === 0) {
        warnings.push(`trending ${url} parsed 0 repositories`);
        continue;
      }
      for (const name of parsed) {
        if (seen.has(name)) continue;
        seen.add(name);
        names.push(name);
      }
    }
  }

  return { names, warnings };
}
