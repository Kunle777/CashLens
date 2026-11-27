import { detectTransactionAnomalies } from './anomalies.ts';
import { calculateFinancialMetrics, calculatePeriodComparison } from './metrics.ts';
import {
  addMinor,
  formatMinorCompact,
  formatMinorCurrency,
  minorToMajor,
  parseToMinorUnits,
  subMinor,
  toMinorUnitsSafe,
} from './money.ts';
import {
  DEFAULT_REFERENCE_TODAY,
  addDaysISO,
  diffDaysISO,
  formatDisplayDate,
  getPeriodBounds,
  getReferenceDate,
} from './periods.ts';
import { classifyTransactions, isValidIsoDate } from './validation.ts';
import type {
  Business,
  CashProjectionPoint,
  CashTimelinePoint,
  CategorySummary,
  FinancialAlert,
  ForecastAssumptions,
  MonthlyCashSummary,
  Payable,
  Receivable,
  ReportingPeriod,
  ScenarioType,
  Transaction,
} from '../types/finance.ts';

export function buildCashTimeline(
  transactions: Transaction[],
  receivables: Receivable[],
  payables: Payable[],
  business: Business,
  period: ReportingPeriod,
  referenceToday: string = DEFAULT_REFERENCE_TODAY
): CashTimelinePoint[] {
  const refDate = getReferenceDate(transactions, referenceToday);
  const bounds = getPeriodBounds(period, transactions, refDate);
  const metrics = calculateFinancialMetrics(
    transactions,
    receivables,
    payables,
    business,
    period,
    refDate
  );
  const classified = classifyTransactions(transactions, business, receivables, payables);

  const byDate = new Map<string, { receivedMinor: number; spentMinor: number }>();
  for (const item of classified) {
    if (!item.included) continue;
    const { tx, amountMinor } = item;
    if (tx.date < bounds.startDate || tx.date > bounds.endDate) continue;
    const existing = byDate.get(tx.date) || { receivedMinor: 0, spentMinor: 0 };
    if (tx.type === 'income') existing.receivedMinor = addMinor(existing.receivedMinor, amountMinor);
    else existing.spentMinor = addMinor(existing.spentMinor, amountMinor);
    byDate.set(tx.date, existing);
  }

  let runningCashMinor = metrics.openingCashBalanceMinor;
  const points: CashTimelinePoint[] = [
    {
      date: bounds.startDate,
      label: formatDisplayDate(bounds.startDate),
      received: 0,
      spent: 0,
      cashBalance: minorToMajor(runningCashMinor),
    },
  ];

  const sortedDates = Array.from(byDate.keys()).sort();
  for (const date of sortedDates) {
    const day = byDate.get(date)!;
    runningCashMinor = subMinor(addMinor(runningCashMinor, day.receivedMinor), day.spentMinor);
    if (date === bounds.startDate && points.length === 1) {
      points[0] = {
        date,
        label: formatDisplayDate(date),
        received: minorToMajor(day.receivedMinor),
        spent: minorToMajor(day.spentMinor),
        cashBalance: minorToMajor(runningCashMinor),
      };
    } else {
      points.push({
        date,
        label: formatDisplayDate(date),
        received: minorToMajor(day.receivedMinor),
        spent: minorToMajor(day.spentMinor),
        cashBalance: minorToMajor(runningCashMinor),
      });
    }
  }

  if (points[points.length - 1].date !== bounds.endDate) {
    points.push({
      date: bounds.endDate,
      label: formatDisplayDate(bounds.endDate),
      received: 0,
      spent: 0,
      cashBalance: minorToMajor(runningCashMinor),
    });
  }

  return points;
}

export function buildMonthlyIncomeExpense(
  transactions: Transaction[],
  receivables: Receivable[],
  payables: Payable[],
  business: Business
): MonthlyCashSummary[] {
  const classified = classifyTransactions(transactions, business, receivables, payables);
  const months = new Map<string, { receivedMinor: number; spentMinor: number }>();

  for (const item of classified) {
    if (!item.included) continue;
    const monthKey = item.tx.date.slice(0, 7);
    const entry = months.get(monthKey) || { receivedMinor: 0, spentMinor: 0 };
    if (item.tx.type === 'income') entry.receivedMinor = addMinor(entry.receivedMinor, item.amountMinor);
    else entry.spentMinor = addMinor(entry.spentMinor, item.amountMinor);
    months.set(monthKey, entry);
  }

  const sortedKeys = Array.from(months.keys()).sort();
  let runningCashMinor = Math.max(0, toMinorUnitsSafe(business.openingCashBalance, 0));

  return sortedKeys.map((monthKey) => {
    const { receivedMinor, spentMinor } = months.get(monthKey)!;
    const netMinor = subMinor(receivedMinor, spentMinor);
    runningCashMinor = addMinor(runningCashMinor, netMinor);
    const [y, m] = monthKey.split('-').map(Number);
    const label = new Date(Date.UTC(y, m - 1, 1)).toLocaleDateString('en-NG', {
      month: 'short',
      year: '2-digit',
      timeZone: 'UTC',
    });
    return {
      monthKey,
      monthLabel: label,
      received: minorToMajor(receivedMinor),
      spent: minorToMajor(spentMinor),
      netMovement: minorToMajor(netMinor),
      closingCash: minorToMajor(runningCashMinor),
    };
  });
}

export function buildCategoryBreakdown(
  transactions: Transaction[],
  receivables: Receivable[],
  payables: Payable[],
  business: Business,
  period: ReportingPeriod,
  referenceToday: string = DEFAULT_REFERENCE_TODAY
): { incomeCategories: CategorySummary[]; expenseCategories: CategorySummary[] } {
  const refDate = getReferenceDate(transactions, referenceToday);
  const bounds = getPeriodBounds(period, transactions, refDate);
  const classified = classifyTransactions(transactions, business, receivables, payables);

  const incomeMap = new Map<string, { totalMinor: number; count: number }>();
  const expenseMap = new Map<string, { totalMinor: number; count: number }>();
  let totalInMinor = 0;
  let totalOutMinor = 0;

  for (const item of classified) {
    if (!item.included) continue;
    const { tx, amountMinor } = item;
    if (tx.date < bounds.startDate || tx.date > bounds.endDate) continue;
    const cat = tx.category?.trim() || 'Uncategorized';

    if (tx.type === 'income') {
      totalInMinor = addMinor(totalInMinor, amountMinor);
      const cur = incomeMap.get(cat) || { totalMinor: 0, count: 0 };
      cur.totalMinor = addMinor(cur.totalMinor, amountMinor);
      cur.count += 1;
      incomeMap.set(cat, cur);
    } else {
      totalOutMinor = addMinor(totalOutMinor, amountMinor);
      const cur = expenseMap.get(cat) || { totalMinor: 0, count: 0 };
      cur.totalMinor = addMinor(cur.totalMinor, amountMinor);
      cur.count += 1;
      expenseMap.set(cat, cur);
    }
  }

  const incomeCategories: CategorySummary[] = Array.from(incomeMap.entries())
    .map(([category, data]) => ({
      category,
      type: 'income' as const,
      total: minorToMajor(data.totalMinor),
      totalMinor: data.totalMinor,
      count: data.count,
      sharePercent: totalInMinor > 0 ? Math.round((data.totalMinor * 1000) / totalInMinor) / 10 : 0,
    }))
    .sort((a, b) => b.totalMinor - a.totalMinor);

  const expenseCategories: CategorySummary[] = Array.from(expenseMap.entries())
    .map(([category, data]) => ({
      category,
      type: 'expense' as const,
      total: minorToMajor(data.totalMinor),
      totalMinor: data.totalMinor,
      count: data.count,
      sharePercent: totalOutMinor > 0 ? Math.round((data.totalMinor * 1000) / totalOutMinor) / 10 : 0,
    }))
    .sort((a, b) => b.totalMinor - a.totalMinor);

  return { incomeCategories, expenseCategories };
}

export function generateFinancialAlerts(
  transactions: Transaction[],
  receivables: Receivable[],
  payables: Payable[],
  business: Business,
  period: ReportingPeriod,
  referenceToday: string = DEFAULT_REFERENCE_TODAY
): FinancialAlert[] {
  const refDate = getReferenceDate(transactions, referenceToday);
  const metrics = calculateFinancialMetrics(
    transactions,
    receivables,
    payables,
    business,
    period,
    refDate
  );
  const cur = business.currency;
  const alerts: FinancialAlert[] = [];

  const overdueReceivables = receivables.filter((r) => {
    if (r.status === 'voided' || r.status === 'paid') return false;
    const rem = subMinor(parseToMinorUnits(r.amount) ?? 0, parseToMinorUnits(r.amountPaid) ?? 0);
    return rem > 0 && isValidIsoDate(r.dueDate) && r.dueDate < refDate;
  });

  if (metrics.overdueReceivablesMinor > 0 && overdueReceivables.length > 0) {
    alerts.push({
      id: 'alert-overdue-receivables',
      severity: 'critical',
      title: `${overdueReceivables.length} overdue customer ${overdueReceivables.length === 1 ? 'invoice' : 'invoices'} (${formatMinorCurrency(metrics.overdueReceivablesMinor, cur)})`,
      detail: `Past-due balances from ${overdueReceivables.map((r) => r.customerName).slice(0, 2).join(', ')} are holding up cash inflows.`,
      actionLabel: 'Inspect receivables',
      targetSection: 'cashflow',
    });
  }

  const upcomingPayables = payables.filter((p) => {
    if (p.status === 'voided' || p.status === 'paid') return false;
    const rem = subMinor(parseToMinorUnits(p.amount) ?? 0, parseToMinorUnits(p.amountPaid) ?? 0);
    if (rem <= 0 || !isValidIsoDate(p.dueDate)) return false;
    const days = diffDaysISO(refDate, p.dueDate);
    return days >= -30 && days <= 7;
  });

  if (upcomingPayables.length > 0) {
    const sumMinor = upcomingPayables.reduce(
      (acc, p) =>
        addMinor(acc, subMinor(parseToMinorUnits(p.amount) ?? 0, parseToMinorUnits(p.amountPaid) ?? 0)),
      0
    );
    alerts.push({
      id: 'alert-upcoming-payables',
      severity: 'warning',
      title: `Payables due within 7 days: ${formatMinorCurrency(sumMinor, cur)}`,
      detail: `${upcomingPayables.length} supplier or payroll ${upcomingPayables.length === 1 ? 'bill requires' : 'bills require'} settlement soon.`,
      actionLabel: 'Review cash flow',
      targetSection: 'cashflow',
    });
  }

  const lowThresholdMinor = toMinorUnitsSafe(business.lowCashThreshold, 0);
  if (metrics.recordedCashPositionMinor < lowThresholdMinor) {
    alerts.push({
      id: 'alert-low-cash-buffer',
      severity: 'critical',
      title: `Cash position below ${formatMinorCurrency(lowThresholdMinor, cur)} safety buffer`,
      detail: `Recorded cash is ${formatMinorCurrency(metrics.recordedCashPositionMinor, cur)}. Prioritize invoice collection before discretionary spending.`,
      actionLabel: 'Run scenario check',
      targetSection: 'scenarios',
    });
  } else if (metrics.netCashMovementMinor < 0) {
    alerts.push({
      id: 'alert-negative-net-movement',
      severity: 'warning',
      title: `Net cash outflow of ${formatMinorCurrency(Math.abs(metrics.netCashMovementMinor), cur)} in ${metrics.periodLabel}`,
      detail: `Cash spent (${formatMinorCurrency(metrics.totalMoneySpentMinor, cur)}) exceeded cash received (${formatMinorCurrency(metrics.totalMoneyReceivedMinor, cur)}).`,
      actionLabel: 'Ask AI Analyst',
      targetSection: 'analyst',
    });
  }

  const comparison = calculatePeriodComparison(
    transactions,
    receivables,
    payables,
    business,
    period,
    refDate
  );
  if (comparison.expenseDeltaPct !== null && comparison.expenseDeltaPct >= 15) {
    alerts.push({
      id: 'alert-period-expense-increase',
      severity: 'info',
      title: `Expenses rose ${comparison.expenseDeltaPct}% vs ${comparison.previousPeriod.label}`,
      detail: `Spent ${formatMinorCurrency(comparison.currentExpenseMinor, cur)} vs ${formatMinorCurrency(comparison.previousExpenseMinor, cur)} in the prior equivalent period.`,
      actionLabel: 'Inspect comparison',
      targetSection: 'analyst',
    });
  }

  const anomalies = detectTransactionAnomalies(
    transactions,
    receivables,
    payables,
    business,
    period,
    refDate
  );
  if (anomalies.length > 0) {
    alerts.push({
      id: 'alert-anomalies-review',
      severity: 'info',
      title: `${anomalies.length} transaction ${anomalies.length === 1 ? 'pattern' : 'patterns'} flagged for review`,
      detail: anomalies[0].title,
      actionLabel: 'Review anomalies',
      targetSection: 'transactions',
    });
  }

  return alerts;
}

export function buildCashFlowProjection(
  transactions: Transaction[],
  receivables: Receivable[],
  payables: Payable[],
  business: Business,
  assumptions: ForecastAssumptions,
  referenceToday: string = DEFAULT_REFERENCE_TODAY
): CashProjectionPoint[] {
  const refDate = getReferenceDate(transactions, referenceToday);
  const allMetrics = calculateFinancialMetrics(
    transactions,
    receivables,
    payables,
    business,
    'all',
    refDate
  );
  const startCashMinor = allMetrics.recordedCashPositionMinor;
  const classified = classifyTransactions(transactions, business, receivables, payables);

  const windowStart = addDaysISO(refDate, -59);
  let recentInMinor = 0;
  let recentOutMinor = 0;

  for (const item of classified) {
    if (!item.included) continue;
    if (item.tx.date >= windowStart && item.tx.date <= refDate) {
      if (item.tx.type === 'income') recentInMinor = addMinor(recentInMinor, item.amountMinor);
      else recentOutMinor = addMinor(recentOutMinor, item.amountMinor);
    }
  }

  const weeksInWindow = Math.max(1, 60 / 7);
  const baseWeeklyInMinor = Math.round(recentInMinor / weeksInWindow);
  const baseWeeklyOutMinor = Math.round(recentOutMinor / weeksInWindow);

  const openReceivables = receivables.filter((r) => {
    if (r.status === 'voided' || r.status === 'paid') return false;
    return subMinor(parseToMinorUnits(r.amount) ?? 0, parseToMinorUnits(r.amountPaid) ?? 0) > 0;
  });

  const openPayables = payables.filter((p) => {
    if (p.status === 'voided' || p.status === 'paid') return false;
    return subMinor(parseToMinorUnits(p.amount) ?? 0, parseToMinorUnits(p.amountPaid) ?? 0) > 0;
  });

  const totalWeeks = Math.round(assumptions.horizonDays / 7);
  const points: CashProjectionPoint[] = [
    {
      weekLabel: 'Today',
      date: refDate,
      projectedBalance: minorToMajor(startCashMinor),
      expectedInflows: 0,
      expectedOutflows: 0,
    },
  ];

  let runningCashMinor = startCashMinor;
  const collectionFactor = Math.max(0, Math.min(100, assumptions.receivableCollectionRate)) / 100;
  const revGrowthFactor = 1 + assumptions.monthlyRevenueGrowthPct / 100;
  const expVarianceFactor = 1 + assumptions.monthlyExpenseVariancePct / 100;

  for (let w = 1; w <= totalWeeks; w += 1) {
    const weekStart = addDaysISO(refDate, (w - 1) * 7 + 1);
    const weekEnd = addDaysISO(refDate, w * 7);

    let scheduledInMinor = 0;
    for (const r of openReceivables) {
      const due = isValidIsoDate(r.dueDate) ? r.dueDate : refDate;
      const remMinor = subMinor(parseToMinorUnits(r.amount) ?? 0, parseToMinorUnits(r.amountPaid) ?? 0);
      if (w === 1 && due <= weekEnd) {
        scheduledInMinor = addMinor(scheduledInMinor, Math.round(remMinor * collectionFactor));
      } else if (w > 1 && due >= weekStart && due <= weekEnd) {
        scheduledInMinor = addMinor(scheduledInMinor, Math.round(remMinor * collectionFactor));
      }
    }

    let scheduledOutMinor = 0;
    for (const p of openPayables) {
      const due = isValidIsoDate(p.dueDate) ? p.dueDate : refDate;
      const remMinor = subMinor(parseToMinorUnits(p.amount) ?? 0, parseToMinorUnits(p.amountPaid) ?? 0);
      if (w === 1 && due <= weekEnd) {
        scheduledOutMinor = addMinor(scheduledOutMinor, remMinor);
      } else if (w > 1 && due >= weekStart && due <= weekEnd) {
        scheduledOutMinor = addMinor(scheduledOutMinor, remMinor);
      }
    }

    const recurringInMinor = Math.round(
      baseWeeklyInMinor * 0.7 * Math.pow(revGrowthFactor, w / 4.33)
    );
    const recurringOutMinor = Math.round(
      baseWeeklyOutMinor * 0.7 * Math.pow(expVarianceFactor, w / 4.33)
    );

    const weekInMinor = addMinor(recurringInMinor, scheduledInMinor);
    const weekOutMinor = addMinor(recurringOutMinor, scheduledOutMinor);
    runningCashMinor = subMinor(addMinor(runningCashMinor, weekInMinor), weekOutMinor);

    points.push({
      weekLabel: `Wk ${w}`,
      date: weekEnd,
      projectedBalance: minorToMajor(runningCashMinor),
      expectedInflows: minorToMajor(weekInMinor),
      expectedOutflows: minorToMajor(weekOutMinor),
    });
  }

  return points;
}

export interface ScenarioSimulationResult {
  points: CashProjectionPoint[];
  baselineEndingCash: number;
  scenarioEndingCash: number;
  netCashImpact: number;
  baselineMinCash: number;
  scenarioMinCash: number;
  breachesThreshold: boolean;
  explanation: string;
}

export function simulateScenario(
  transactions: Transaction[],
  receivables: Receivable[],
  payables: Payable[],
  business: Business,
  assumptions: ForecastAssumptions,
  params: {
    scenarioType: ScenarioType;
    amount: number;
    delayDays: number;
    percentChange: number;
    resaleUpliftPct?: number;
    sellThroughWeeks?: number;
  },
  referenceToday?: string
): ScenarioSimulationResult {
  const baseline = buildCashFlowProjection(
    transactions,
    receivables,
    payables,
    business,
    assumptions,
    referenceToday
  );
  const cur = business.currency;
  const totalWeeks = Math.max(1, baseline.length - 1);

  const points: CashProjectionPoint[] = baseline.map((pt) => ({
    ...pt,
    scenarioBalance: pt.projectedBalance,
  }));

  const amountMinor = Math.max(0, toMinorUnitsSafe(params.amount, 0));
  let cumulativeDeltaMinor = 0;
  let explanation = '';

  if (params.scenarioType === 'stock_purchase') {
    const uplift = 1 + Math.max(0, params.resaleUpliftPct ?? 18) / 100;
    const sellWeeks = Math.max(2, params.sellThroughWeeks ?? 6);
    const expectedRecoveryPerWeekMinor = Math.round((amountMinor * uplift) / sellWeeks);
    const recoveryEndWeek = Math.min(totalWeeks, 1 + sellWeeks);
    const activeRecoveryWeeks = Math.max(0, recoveryEndWeek - 1);

    for (let i = 1; i < points.length; i += 1) {
      if (i === 1) cumulativeDeltaMinor = subMinor(cumulativeDeltaMinor, amountMinor);
      if (i >= 2 && i <= recoveryEndWeek) {
        cumulativeDeltaMinor = addMinor(cumulativeDeltaMinor, expectedRecoveryPerWeekMinor);
      }
      const baseMinor = toMinorUnitsSafe(points[i].projectedBalance, 0);
      points[i].scenarioBalance = minorToMajor(addMinor(baseMinor, cumulativeDeltaMinor));
    }
    const horizonNote =
      activeRecoveryWeeks < sellWeeks
        ? ` (${activeRecoveryWeeks} of ${sellWeeks} recovery weeks fall within this ${totalWeeks}-week horizon)`
        : '';
    explanation = `Paying ${formatMinorCurrency(amountMinor, cur)} upfront reduces Week 1 cash by ${formatMinorCurrency(amountMinor, cur)}, then recovers via stock sales over ${sellWeeks} weeks at an assumed ${params.resaleUpliftPct ?? 18}% margin uplift${horizonNote} (net ${totalWeeks}-week cash effect: ${cumulativeDeltaMinor >= 0 ? '+' : ''}${formatMinorCurrency(cumulativeDeltaMinor, cur)}).`;
  } else if (params.scenarioType === 'large_expense') {
    const rawDelayDays = Math.max(0, params.delayDays ?? 7);
    const targetWeek = Math.max(1, Math.min(totalWeeks, Math.ceil((rawDelayDays || 1) / 7)));
    for (let i = 1; i < points.length; i += 1) {
      if (i >= targetWeek) {
        const baseMinor = toMinorUnitsSafe(points[i].projectedBalance, 0);
        points[i].scenarioBalance = minorToMajor(subMinor(baseMinor, amountMinor));
      }
    }
    explanation = `A one-off expense of ${formatMinorCurrency(amountMinor, cur)} in Week ${targetWeek} reduces cash reserves by ${formatMinorCurrency(amountMinor, cur)} across the remaining projection horizon.`;
  } else if (params.scenarioType === 'delayed_receivable') {
    const rawDelayDays = Math.max(0, Math.round(params.delayDays ?? 30));
    if (rawDelayDays === 0) {
      explanation = `A 0-day delay on ${formatMinorCurrency(amountMinor, cur)} creates no collection timing gap across the projection horizon.`;
    } else {
      const delayWeeks = Math.max(1, Math.round(rawDelayDays / 7));
      for (let i = 1; i < points.length; i += 1) {
        if (i <= delayWeeks) {
          const baseMinor = toMinorUnitsSafe(points[i].projectedBalance, 0);
          points[i].scenarioBalance = minorToMajor(subMinor(baseMinor, amountMinor));
        }
      }
      explanation = `Delaying collection of ${formatMinorCurrency(amountMinor, cur)} by ${rawDelayDays} days (${delayWeeks} weeks) creates a temporary ${formatMinorCurrency(amountMinor, cur)} liquidity gap from Week 1 through Week ${Math.min(delayWeeks, totalWeeks)}.`;
    }
  } else if (params.scenarioType === 'opex_change') {
    const classified = classifyTransactions(transactions, business, receivables, payables);
    const activeMonths = new Set(
      classified.filter((c) => c.included).map((c) => c.tx.date.slice(0, 7))
    );
    const monthCount = Math.max(1, activeMonths.size);
    const nonStockExpensesMinor = classified
      .filter(
        (c) =>
          c.included &&
          c.tx.type === 'expense' &&
          c.tx.category !== 'Inventory & Stock Purchase'
      )
      .reduce((s, c) => addMinor(s, c.amountMinor), 0);
    const monthlySpendBaseMinor = Math.round(nonStockExpensesMinor / monthCount);
    const monthlyDeltaMinor =
      amountMinor > 0
        ? amountMinor * (params.percentChange < 0 ? -1 : 1)
        : Math.round((monthlySpendBaseMinor * params.percentChange) / 100);
    const weeklyDeltaMinor = Math.round(monthlyDeltaMinor / 4.33);

    for (let i = 1; i < points.length; i += 1) {
      cumulativeDeltaMinor = subMinor(cumulativeDeltaMinor, weeklyDeltaMinor);
      const baseMinor = toMinorUnitsSafe(points[i].projectedBalance, 0);
      points[i].scenarioBalance = minorToMajor(addMinor(baseMinor, cumulativeDeltaMinor));
    }
    if (amountMinor === 0 && monthlySpendBaseMinor === 0) {
      explanation = `No historical non-stock operating expenses were found to scale by ${params.percentChange >= 0 ? '+' : ''}${params.percentChange}% (0/month impact). Enter an explicit monthly amount to simulate OPEX changes from zero baseline.`;
    } else {
      explanation = `Adjusting monthly operating expenses by ${params.percentChange >= 0 ? '+' : ''}${params.percentChange}% (${formatMinorCurrency(monthlyDeltaMinor, cur)}/month) shifts cumulative ${assumptions.horizonDays}-day cash by ${cumulativeDeltaMinor >= 0 ? '+' : ''}${formatMinorCurrency(cumulativeDeltaMinor, cur)}.`;
    }
  }

  const baselineEndingCash = points[points.length - 1].projectedBalance;
  const scenarioEndingCash = points[points.length - 1].scenarioBalance ?? baselineEndingCash;
  const baselineMinCash = Math.min(...points.map((p) => p.projectedBalance));
  const scenarioMinCash = Math.min(...points.map((p) => p.scenarioBalance ?? p.projectedBalance));

  const netCashImpact = minorToMajor(
    subMinor(toMinorUnitsSafe(scenarioEndingCash, 0), toMinorUnitsSafe(baselineEndingCash, 0))
  );

  return {
    points,
    baselineEndingCash,
    scenarioEndingCash,
    netCashImpact,
    baselineMinCash,
    scenarioMinCash,
    breachesThreshold: scenarioMinCash < business.lowCashThreshold,
    explanation,
  };
}

export { formatMinorCompact, formatMinorCurrency };
