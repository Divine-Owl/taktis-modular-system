export function assertSafeInteger(value: number, label: string): void {
  if (!Number.isInteger(value) || !Number.isSafeInteger(value)) {
    throw new Error(`${label} must be a safe integer, got ${value}`);
  }
}

/** Renders whole rupiah: 1234567 -> "Rp1.234.567", -5000 -> "-Rp5.000". */
export function formatIdr(amount: number): string {
  assertSafeInteger(amount, 'amount');
  const negative = amount < 0;
  const digits = Math.abs(amount).toString();
  const grouped = digits.replace(/\B(?=(\d{3})+(?!\d))/g, '.');
  return `${negative ? '-' : ''}Rp${grouped}`;
}

/**
 * Splits a total into `parts` integers that sum back to the total. The
 * remainder goes to the earliest parts and follows the sign of the total, so
 * splitIdr(-7, 4) is [-2, -2, -2, -1] and each line cancels its positive twin.
 */
export function splitIdr(total: number, parts: number): number[] {
  assertSafeInteger(total, 'total');
  if (!Number.isInteger(parts) || parts <= 0) throw new Error(`parts must be a positive integer, got ${parts}`);
  const bigTotal = BigInt(total);
  const bigParts = BigInt(parts);
  const base = bigTotal / bigParts;
  const remainder = bigTotal - base * bigParts;
  const step = remainder < 0n ? -1n : 1n;
  const extra = Number(remainder < 0n ? -remainder : remainder);
  return Array.from({ length: parts }, (_, index) => Number(base + (index < extra ? step : 0n)));
}

/**
 * Applies a percentage once and rounds half away from zero. 11 percent of
 * 100000 is 11000; 2.5 percent of 100 is 3; -2.5 percent of 100 is -3.
 */
export function taxIdr(base: number, ratePct: number): number {
  assertSafeInteger(base, 'base');
  if (!Number.isFinite(ratePct) || ratePct < 0 || ratePct > 100) {
    throw new Error(`ratePct must be between 0 and 100, got ${ratePct}`);
  }
  const basisPoints = Math.round(ratePct * 100);
  const numerator = BigInt(base) * BigInt(basisPoints);
  const denominator = BigInt(10000);
  const quotient = numerator / denominator;
  const rest = numerator - quotient * denominator;
  const sign = numerator < 0n ? -1n : 1n;
  const doubled = (rest < 0n ? -rest : rest) * 2n;
  return Number(doubled >= denominator ? quotient + sign : quotient);
}
