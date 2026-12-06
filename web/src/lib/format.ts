/** 紧凑数字：999 → 999，1234 → 1.2k，1_250_000 → 1.3M。 */
export function compact(n: number): string {
  if (!Number.isFinite(n)) return '—';
  const sign = n < 0 ? '-' : '';
  const abs = Math.abs(n);
  if (abs < 1_000) return `${sign}${Math.round(abs)}`;
  if (abs < 1_000_000) return `${sign}${(abs / 1_000).toFixed(1)}k`;
  if (abs < 1_000_000_000) return `${sign}${(abs / 1_000_000).toFixed(1)}M`;
  return `${sign}${(abs / 1_000_000_000).toFixed(1)}B`;
}

/** 百分比：0.1234 → 12.3% */
export function percent(x: number): string {
  if (!Number.isFinite(x)) return '—';
  return `${(x * 100).toFixed(1)}%`;
}

/** 带符号整数：+12 / -3 / 0 */
export function signed(n: number): string {
  if (n > 0) return `+${n}`;
  if (n < 0) return `-${Math.abs(n)}`;
  return '0';
}

/** 倍数：prev ≤ 0 无法定义比值，返回 null。 */
export function ratio(gain: number, prev: number): string | null {
  if (!Number.isFinite(gain) || !Number.isFinite(prev) || prev <= 0) return null;
  return `${(gain / prev).toFixed(1)}×`;
}
