import { shallowRef, watch, type Ref } from 'vue';
import { createDescZhGate } from '../lib/descZhState.js';
import { loadDescZh, type DescZhMap } from '../lib/descMap.js';

/**
 * 中文描述词典按需加载：仅当界面语言为 zh-CN 时才请求异步 chunk；
 * 英文模式永不请求。加载失败时保留空映射（回落 GitHub 原文），不打断页面渲染。
 *
 * 竞态守卫与「是否请求」的判定放在 lib/descZhState.ts（纯逻辑、可单测）；
 * loader 可注入，便于测试替换真实 JSON chunk 加载。
 */
export function useDescZh(
  locale: Ref<string>,
  loader: () => Promise<DescZhMap> = loadDescZh,
): { descZh: Ref<DescZhMap> } {
  const descZh = shallowRef<DescZhMap>({});
  const gate = createDescZhGate();

  watch(
    locale,
    (value) => {
      void gate.handle(
        value,
        loader,
        (map) => {
          descZh.value = map as DescZhMap;
        },
        (err: unknown) => {
          console.warn('[descZh] 中文描述词典加载失败，已回落原文：', err);
        },
      );
    },
    { immediate: true },
  );

  return { descZh };
}
