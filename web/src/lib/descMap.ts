import zhMap from '../../../config/descriptions.zh.json';

/**
 * 手工维护的中文描述映射（config/descriptions.zh.json），键为 owner/repo。
 * 仅前端引用：node 侧 tsconfig（NodeNext）不允许无导入属性的 JSON 导入，
 * 因此把 JSON 导入隔离在本文件，纯逻辑放在 desc.ts。
 */
export const DESC_ZH: Readonly<Record<string, string>> = zhMap as Record<string, string>;
