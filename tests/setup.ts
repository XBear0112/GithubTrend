/**
 * 自动化防线（LESSONS.md 2026-12-04「GitHub API 未鉴权限额」复发记录）：
 * 测试中任何真实网络访问立即失败。所有网络相关逻辑必须注入 fetch 并使用 fixture。
 */
globalThis.fetch = (() => {
  throw new Error('Real network access is forbidden in tests');
}) as typeof fetch;
