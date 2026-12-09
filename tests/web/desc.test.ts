import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import type { RepoMeta } from '../../shared/types.js';
import { descriptionOf } from '../../web/src/lib/desc.js';
import { createDescZhGate } from '../../web/src/lib/descZhState.js';

function meta(over: Partial<RepoMeta> = {}): RepoMeta {
  return {
    id: 1,
    name: 'owner/repo',
    description: 'Original English',
    topics: [],
    license: null,
    homepage: null,
    createdAt: '2020-01-01',
    pushedAt: '2026-12-01',
    avatar: '',
    ...over,
  };
}

const map = { 'owner/repo': '中文描述' };

describe('descriptionOf', () => {
  it('中文界面优先取中文映射', () => {
    expect(descriptionOf(meta(), 'zh-CN', map)).toBe('中文描述');
  });

  it('映射缺失时回落 GitHub 原文', () => {
    expect(descriptionOf(meta(), 'zh-CN', {})).toBe('Original English');
  });

  it('映射为空白字符串时回落原文', () => {
    expect(descriptionOf(meta(), 'zh-CN', { 'owner/repo': '   ' })).toBe('Original English');
  });

  it('英文界面始终用原文', () => {
    expect(descriptionOf(meta(), 'en', map)).toBe('Original English');
  });

  it('meta 为 null 返回 null', () => {
    expect(descriptionOf(null, 'zh-CN', map)).toBeNull();
  });

  it('无原文但有中文映射时返回中文', () => {
    expect(descriptionOf(meta({ description: null }), 'zh-CN', map)).toBe('中文描述');
  });

  it('无原文且无映射返回 null', () => {
    expect(descriptionOf(meta({ description: null }), 'zh-CN', {})).toBeNull();
  });
});

describe('createDescZhGate（中文词典按需加载状态机）', () => {
  it('zh-CN 才请求，成功后应用映射', async () => {
    const gate = createDescZhGate();
    const applied: string[] = [];
    await gate.handle(
      'zh-CN',
      async () => ({ 'owner/repo': '中文描述' }),
      (map) => applied.push(map['owner/repo'] ?? ''),
      () => applied.push('ERR'),
    );
    expect(applied).toEqual(['中文描述']);
  });

  it('英文模式绝不调用 loader', async () => {
    const gate = createDescZhGate();
    let calls = 0;
    const applied: unknown[] = [];
    await gate.handle(
      'en',
      async () => {
        calls += 1;
        return {};
      },
      (map) => applied.push(map),
      () => applied.push('ERR'),
    );
    expect(calls).toBe(0);
    expect(applied).toEqual([]);
  });

  it('慢响应晚到时不得写入（切换到英文作废在途请求）', async () => {
    const gate = createDescZhGate();
    let resolveSlow: (map: Record<string, string>) => void = () => {};
    const applied: unknown[] = [];
    const slow = gate.handle(
      'zh-CN',
      () =>
        new Promise<Record<string, string>>((resolve) => {
          resolveSlow = resolve;
        }),
      (map) => applied.push(map),
      () => applied.push('ERR'),
    );
    // 切到英文：序号自增，在途请求即被作废
    await gate.handle('en', async () => ({}), (map) => applied.push(map), () => applied.push('ERR'));
    resolveSlow({ 'owner/repo': '中文描述' });
    await slow;
    expect(applied).toEqual([]);
  });

  it('加载失败回调 onError，且后续可重试成功', async () => {
    const gate = createDescZhGate();
    const errors: unknown[] = [];
    await gate.handle(
      'zh-CN',
      () => Promise.reject(new Error('offline')),
      () => errors.push('LOADED'),
      (err) => errors.push(err),
    );
    expect(errors).toHaveLength(1);
    expect(errors[0]).toBeInstanceOf(Error);

    const applied: unknown[] = [];
    await gate.handle('zh-CN', async () => ({ a: 'b' }), (map) => applied.push(map), () => applied.push('ERR'));
    expect(applied).toEqual([{ a: 'b' }]);
  });
});

describe('config/descriptions.zh.json 校验', () => {
  const raw: unknown = JSON.parse(
    readFileSync(new URL('../../config/descriptions.zh.json', import.meta.url), 'utf8'),
  );

  it('文件内容是非空对象（避免下面两条校验退化为恒真）', () => {
    expect(typeof raw).toBe('object');
    expect(raw).not.toBeNull();
    expect(Array.isArray(raw)).toBe(false);
    expect(Object.keys(raw as Record<string, unknown>).length).toBeGreaterThan(0);
  });

  it('键均为 owner/repo 形式', () => {
    for (const key of Object.keys(raw as Record<string, unknown>)) {
      expect(key).toMatch(/^[^/\s]+\/[^/\s]+$/);
    }
  });

  it('值均为非空字符串', () => {
    for (const [key, value] of Object.entries(raw as Record<string, unknown>)) {
      expect(typeof value, key).toBe('string');
      expect((value as string).trim(), key).not.toBe('');
    }
  });
});
