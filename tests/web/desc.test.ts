import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import type { RepoMeta } from '../../shared/types.js';
import { descriptionOf } from '../../web/src/lib/desc.js';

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
