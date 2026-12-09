export type DescZhMapLike = Readonly<Record<string, string>>;

export interface DescZhGate {
  /**
   * 每次语言变化都调用：先自增序号，再决定是否请求。
   * 仅 zh-CN 会真正调用 loader；只有序号仍为最新时才回调 onLoaded / onError。
   */
  handle(
    locale: string,
    loader: () => Promise<DescZhMapLike>,
    onLoaded: (map: DescZhMapLike) => void,
    onError: (err: unknown) => void,
  ): Promise<void>;
}

/**
 * 中文描述词典按需加载的竞态守卫（纯逻辑，不引用 descMap.ts，
 * 因此可被 tests/** 在 NodeNext 下直接导入，不破坏 JSON 隔离边界）。
 *
 * 序号在函数体同步前缀内自增：切换到英文会立即作废在途请求，
 * 慢响应晚到时不得再写入映射。
 */
export function createDescZhGate(): DescZhGate {
  let seq = 0;
  return {
    async handle(locale, loader, onLoaded, onError) {
      const id = ++seq;
      if (locale !== 'zh-CN') return;
      try {
        const map = await loader();
        if (id === seq) onLoaded(map);
      } catch (err) {
        if (id === seq) onError(err);
      }
    },
  };
}
