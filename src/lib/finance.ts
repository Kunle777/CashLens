export * from '../engine';

import { formatMinorCompact, formatMinorCurrency, parseToMinorUnits } from '../engine/money';
import type { CurrencyCode } from '../types/finance';

export function formatCurrency(
  amount: number,
  currency: CurrencyCode = 'NGN',
  showDecimals = false
): string {
  const minor = parseToMinorUnits(amount) ?? 0;
  return formatMinorCurrency(minor, currency, showDecimals);
}

export function formatCompactCurrency(amount: number, currency: CurrencyCode = 'NGN'): string {
  const minor = parseToMinorUnits(amount) ?? 0;
  return formatMinorCompact(minor, currency);
}
