import { describe, expect, it } from 'vitest';
import { compact, percent, ratio, signed } from '../../web/src/lib/format.js';

describe('compact', () => {
  it('规格示例', () => {
    expect(compact(999)).toBe('999');
    expect(compact(1234)).toBe('1.2k');
    expect(compact(1_250_000)).toBe('1.3M');
  });

  it('边界与负数', () => {
    expect(compact(0)).toBe('0');
    expect(compact(1000)).toBe('1.0k');
    expect(compact(999_999)).toBe('1000.0k');
    expect(compact(1_000_000)).toBe('1.0M');
    expect(compact(2_500_000_000)).toBe('2.5B');
    expect(compact(-1234)).toBe('-1.2k');
    expect(compact(Number.NaN)).toBe('—');
  });
});

describe('percent', () => {
  it('保留 1 位小数', () => {
    expect(percent(0.1234)).toBe('12.3%');
    expect(percent(0)).toBe('0.0%');
    expect(percent(1)).toBe('100.0%');
    expect(percent(-0.055)).toBe('-5.5%');
  });
});

describe('signed', () => {
  it('正负零', () => {
    expect(signed(12)).toBe('+12');
    expect(signed(-3)).toBe('-3');
    expect(signed(0)).toBe('0');
    expect(signed(-0)).toBe('0');
  });
});

describe('ratio', () => {
  it('prev ≤ 0 返回 null', () => {
    expect(ratio(10, 0)).toBeNull();
    expect(ratio(10, -5)).toBeNull();
    expect(ratio(0, 0)).toBeNull();
  });

  it('保留 1 位小数', () => {
    expect(ratio(24, 10)).toBe('2.4×');
    expect(ratio(10, 10)).toBe('1.0×');
    expect(ratio(5, 10)).toBe('0.5×');
  });
});
