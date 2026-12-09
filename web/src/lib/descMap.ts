export type DescZhMap = Readonly<Record<string, string>>;

let cache: DescZhMap | null = null;
let inflight: Promise<DescZhMap> | null = null;

/**
 * 按需异步加载手工维护的中文描述映射（config/descriptions.zh.json），键为 owner/repo。
 * 仅前端引用：node 侧 tsconfig（NodeNext）不允许无导入属性的 JSON 导入，因此把 JSON 动态导入
 * 隔离在本文件，纯逻辑放在 desc.ts。
 *
 * 使用动态 import() 让打包器把词典拆成独立异步 chunk：英文界面永不请求它，
 * 也不会打进首屏主入口 JS。
 *
 * 模块级缓存 + 在途请求复用；失败时清除 inflight 以便后续重试，并向上抛出原始错误。
 */
export async function loadDescZh(): Promise<DescZhMap> {
  if (cache !== null) return cache;
  if (inflight !== null) return inflight;
  inflight = import('../../../config/descriptions.zh.json')
    .then((mod) => {
      const loaded = (mod as { default?: Record<string, string> }).default;
      cache = (loaded ?? (mod as unknown as Record<string, string>)) as DescZhMap;
      return cache;
    })
    .finally(() => {
      inflight = null;
    });
  return inflight;
}
