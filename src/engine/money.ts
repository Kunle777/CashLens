import type { CurrencyCode } from '../types/finance.ts';

export const MINOR_UNITS_PER_MAJOR = 100;

/**
 * Parses a numeric or string monetary value into exact integer minor units (e.g. kobo / cents).
 * Uses string decimal splitting first to prevent IEEE-754 binary floating-point drift.
 * Returns null if the input is missing, NaN, infinite, or non-numeric.
 */
export function parseToMinorUnits(value: unknown): number | null {
  if (value === null || value === undefined || value === '') return null;
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) return null;
    // Convert via fixed-point decimal string to avoid binary float rounding errors like 1.005 * 100
    return parseDecimalStringToMinorUnits(value.toString());
  }
  if (typeof value === 'string') {
    const cleaned = value.replace(/[₦$£€,\s]|(?:NGN|USD|GBP|EUR)/gi, '').trim();
    if (!cleaned) return null;
    return parseDecimalStringToMinorUnits(cleaned);
  }
  return null;
}

function parseDecimalStringToMinorUnits(raw: string): number | null {
  // Handle scientific notation safely if present
  if (/e/i.test(raw)) {
    const num = Number(raw);
    if (!Number.isFinite(num)) return null;
    return Math.round(num * MINOR_UNITS_PER_MAJOR);
  }
  const match = raw.match(/^([+-])?(\d+)(?:\.(\d*))?$/);
  if (!match) return null;
  const sign = match[1] === '-' ? -1 : 1;
  const wholePart = Number(match[2]);
  const fracRaw = match[3] || '';
  const paddedFrac = (fracRaw + '00').slice(0, 2);
  const thirdDigit = fracRaw.length > 2 ? Number(fracRaw[2]) : 0;
  let minor = wholePart * MINOR_UNITS_PER_MAJOR + Number(paddedFrac);
  if (thirdDigit >= 5) {
    minor += 1;
  }
  const signed = sign * minor;
  return Number.isSafeInteger(signed) ? signed : null;
}

export function toMinorUnitsSafe(value: unknown, fallbackMinor = 0): number {
  const parsed = parseToMinorUnits(value);
  return parsed === null ? fallbackMinor : parsed;
}

export function minorToMajor(minorUnits: number): number {
  return minorUnits / MINOR_UNITS_PER_MAJOR;
}

export function addMinor(a: number, b: number): number {
  return Math.trunc(a) + Math.trunc(b);
}

export function subMinor(a: number, b: number): number {
  return Math.trunc(a) - Math.trunc(b);
}

export function sumMinor(values: number[]): number {
  let total = 0;
  for (const v of values) {
    if (Number.isSafeInteger(v)) {
      total += v;
    } else if (Number.isFinite(v)) {
      total += Math.trunc(v);
    }
  }
  return total;
}

export function pctChange(currentMinor: number, previousMinor: number): number | null {
  if (previousMinor === 0) return null;
  const diff = currentMinor - previousMinor;
  return Math.round((diff * 1000) / Math.abs(previousMinor)) / 10;
}

export function getCurrencySymbol(currency: CurrencyCode): string {
  switch (currency) {
    case 'NGN':
      return '₦';
    case 'USD':
      return '$';
    case 'GBP':
      return '£';
    case 'EUR':
      return '€';
    default:
      return '₦';
  }
}

export function formatMinorCurrency(
  minorUnits: number,
  currency: CurrencyCode = 'NGN',
  showDecimals = false
): string {
  const symbol = getCurrencySymbol(currency);
  const absMinor = Math.abs(Math.trunc(minorUnits));
  const whole = Math.floor(absMinor / MINOR_UNITS_PER_MAJOR);
  const kobo = absMinor % MINOR_UNITS_PER_MAJOR;

  const formattedWhole = new Intl.NumberFormat('en-NG').format(whole);
  const hasRemainder = kobo !== 0;
  const suffix = showDecimals || hasRemainder ? `.${String(kobo).padStart(2, '0')}` : '';

  return minorUnits < 0
    ? `-${symbol}${formattedWhole}${suffix}`
    : `${symbol}${formattedWhole}${suffix}`;
}

export function formatMinorCompact(minorUnits: number, currency: CurrencyCode = 'NGN'): string {
  const symbol = getCurrencySymbol(currency);
  const major = minorUnits / MINOR_UNITS_PER_MAJOR;
  const abs = Math.abs(major);
  const sign = major < 0 ? '-' : '';
  if (abs >= 1_000_000_000) {
    return `${sign}${symbol}${(abs / 1_000_000_000).toFixed(2)}B`;
  }
  if (abs >= 1_000_000) {
    return `${sign}${symbol}${(abs / 1_000_000).toFixed(2)}M`;
  }
  if (abs >= 1_000) {
    return `${sign}${symbol}${(abs / 1_000).toFixed(0)}k`;
  }
  return `${sign}${symbol}${Math.round(abs)}`;
}
