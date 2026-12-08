import { describe, expect, it } from 'vitest';
import { safeHttpUrl } from '../../web/src/lib/url.js';

describe('safeHttpUrl', () => {
  it('null / undefined / 空白返回 null', () => {
    expect(safeHttpUrl(null)).toBeNull();
    expect(safeHttpUrl(undefined)).toBeNull();
    expect(safeHttpUrl('')).toBeNull();
    expect(safeHttpUrl('   ')).toBeNull();
    expect(safeHttpUrl('\n\t')).toBeNull();
  });

  it('http 与 https 返回规范化 href', () => {
    expect(safeHttpUrl('https://example.com')).toBe('https://example.com/');
    expect(safeHttpUrl('http://example.com/a?b=1#c')).toBe('http://example.com/a?b=1#c');
    expect(safeHttpUrl('  https://example.com/x  ')).toBe('https://example.com/x');
  });

  it('非 http/https 协议一律 null', () => {
    expect(safeHttpUrl('javascript:alert(1)')).toBeNull();
    expect(safeHttpUrl('JavaScript:alert(1)')).toBeNull();
    expect(safeHttpUrl('data:text/html;base64,PHNjcmlwdD4=')).toBeNull();
    expect(safeHttpUrl('ftp://example.com/file')).toBeNull();
    expect(safeHttpUrl('file:///etc/passwd')).toBeNull();
    expect(safeHttpUrl('vbscript:msgbox(1)')).toBeNull();
  });

  it('非法 URL 返回 null', () => {
    expect(safeHttpUrl('example.com')).toBeNull();
    expect(safeHttpUrl('/relative/path')).toBeNull();
    expect(safeHttpUrl('://broken')).toBeNull();
    expect(safeHttpUrl('http://')).toBeNull();
  });
});
