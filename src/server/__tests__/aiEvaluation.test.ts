import assert from 'node:assert/strict';
import test from 'node:test';
import {
  buildQuestionFinancialContext,
  retrieveScopedBusinessLedger,
  type ScopedBusinessLedger,
} from '../financialContextService.ts';
import { normalizeAndValidateExtractedEntry } from '../conversationalEntryService.ts';
import {
  ANALYST_EVALUATION_CASES,
  CONVERSATIONAL_ENTRY_EVALUATION_CASES,
  type WorkspaceFixture,
} from './aiEvaluationBenchmark.ts';

async function loadFixtureLedger(fixture: WorkspaceFixture): Promise<ScopedBusinessLedger> {
  if (fixture.businessId === 'demo-zaria-wholesale') {
    return retrieveScopedBusinessLedger({ businessId: fixture.businessId });
  }
  return retrieveScopedBusinessLedger({
    businessId: fixture.businessId,
    workspacePayload: {
      business: fixture.business,
      transactions: fixture.transactions || [],
      receivables: fixture.receivables || [],
      payables: fixture.payables || [],
    },
  });
}

test(`AI Evaluation Benchmark contains at least 30 realistic Nigerian SME cases (found ${ANALYST_EVALUATION_CASES.length + CONVERSATIONAL_ENTRY_EVALUATION_CASES.length})`, () => {
  const totalCases =
    ANALYST_EVALUATION_CASES.length + CONVERSATIONAL_ENTRY_EVALUATION_CASES.length;
  assert.ok(totalCases >= 30, `Expected >= 30 test cases, got ${totalCases}`);

  for (const tc of ANALYST_EVALUATION_CASES) {
    assert.ok(tc.expectedAnswer.length > 0, `${tc.id} missing expectedAnswer`);
    assert.ok(tc.requiredEvidence.length > 0, `${tc.id} missing requiredEvidence`);
    assert.ok(tc.rejectedAnswers.length > 0, `${tc.id} missing rejectedAnswers`);
  }
  for (const tc of CONVERSATIONAL_ENTRY_EVALUATION_CASES) {
    assert.ok(tc.expectedAnswer.length > 0, `${tc.id} missing expectedAnswer`);
    assert.ok(tc.requiredEvidence.length > 0, `${tc.id} missing requiredEvidence`);
    assert.ok(tc.rejectedAnswers.length > 0, `${tc.id} missing rejectedAnswers`);
  }
});

for (const tc of ANALYST_EVALUATION_CASES) {
  test(`Analyst Eval [${tc.id}] ${tc.category}: ${tc.question}`, async () => {
    const ledger = await loadFixtureLedger(tc.fixture);
    const result = buildQuestionFinancialContext({
      ledger,
      question: tc.question,
      selectedPeriod: tc.selectedPeriod,
      referenceToday: tc.referenceToday,
    });

    assert.equal(
      result.meta.startDate,
      tc.expectedResolvedStartDate,
      `${tc.id} resolved startDate mismatch: got ${result.meta.startDate} (${result.meta.resolvedPeriodLabel})`
    );
    assert.equal(
      result.meta.endDate,
      tc.expectedResolvedEndDate,
      `${tc.id} resolved endDate mismatch: got ${result.meta.endDate} (${result.meta.resolvedPeriodLabel})`
    );
    assert.equal(
      result.insufficientData,
      tc.expectedInsufficientData,
      `${tc.id} insufficientData mismatch`
    );

    const core = result.scopedContext.coreCashMetrics as Record<string, unknown>;
    assert.equal(
      core.periodHasTransactions,
      tc.expectedPeriodHasTransactions,
      `${tc.id} coreCashMetrics.periodHasTransactions mismatch (got ${String(core.periodHasTransactions)})`
    );

    const resolvedPeriod = result.scopedContext.resolvedPeriod as Record<string, unknown>;
    assert.equal(
      resolvedPeriod.inferredFromQuestion,
      tc.expectedInferredFromQuestion,
      `${tc.id} inferredFromQuestion mismatch`
    );

    for (const sliceKey of tc.expectedSliceKeys) {
      assert.ok(
        sliceKey in result.scopedContext,
        `${tc.id} missing required context slice "${sliceKey}". Present: ${Object.keys(result.scopedContext).join(', ')}`
      );
    }

    if (tc.expectedForbiddenSliceKeys) {
      for (const forbidden of tc.expectedForbiddenSliceKeys) {
        assert.ok(
          !(forbidden in result.scopedContext),
          `${tc.id} included forbidden unrelated slice "${forbidden}"`
        );
      }
    }

    // Verify exact deterministic calculations inside the context slices
    if (tc.id === 'Q01') {
      assert.equal(core.totalIncomeReceivedInPeriod, '₦1,800,000');
      assert.equal(core.totalExpensesPaidInPeriod, '₦2,300,000');
      assert.equal(core.netCashMovementInPeriod, '-₦500,000');
      assert.equal(core.currentOverallRecordedCashPosition, '₦1,200,000');
      assert.equal(core.outstandingReceivablesTotal, '₦650,000');
    } else if (tc.id === 'Q02' || tc.id === 'Q10') {
      assert.equal(core.totalIncomeReceivedInPeriod, '₦4,840,000');
      assert.equal(core.totalExpensesPaidInPeriod, '₦6,631,000');
      assert.equal(core.netCashMovementInPeriod, '-₦1,791,000');
      const catTotals = result.scopedContext.categoryTotals as {
        expenseCategories: Array<{ category: string; totalFormatted: string }>;
      };
      assert.equal(catTotals.expenseCategories[0].category, 'Inventory & Stock Purchase');
      assert.equal(catTotals.expenseCategories[0].totalFormatted, '₦3,920,000');
      const bankCat = catTotals.expenseCategories.find((c) => c.category === 'Bank & POS Charges');
      assert.equal(bankCat?.totalFormatted, '₦68,000');
    } else if (tc.id === 'Q03') {
      assert.equal(core.totalIncomeReceivedInPeriod, '₦5,700,000');
      assert.equal(core.totalExpensesPaidInPeriod, '₦4,599,000');
      assert.equal(core.netCashMovementInPeriod, '+₦1,101,000');
    } else if (tc.id === 'Q04') {
      assert.equal(core.outstandingReceivablesTotal, '₦5,200,000');
      assert.equal(core.overdueReceivablesTotal, '₦2,830,000');
      const openRecs = result.scopedContext.openCustomerReceivables as Array<{
        customerName: string;
        outstandingBalance: string;
      }>;
      assert.equal(openRecs.length, 4);
      assert.ok(!openRecs.some((r) => r.customerName.includes('Ibadan Provision Hub')));
    } else if (tc.id === 'Q05') {
      assert.equal(core.outstandingPayablesTotal, '₦3,740,000');
      const openPay = result.scopedContext.openSupplierPayables as Array<{
        supplierName: string;
        outstandingBalance: string;
      }>;
      assert.equal(openPay.length, 3);
    } else if (tc.id === 'Q07') {
      const cmp = result.scopedContext.periodOverPeriodComparison as Record<string, unknown>;
      assert.equal(cmp.currentExpenses, '₦6,631,000');
      assert.equal(cmp.previousExpenses, '₦4,599,000');
      assert.equal(cmp.expenseDelta, '+₦2,032,000');
    } else if (tc.id === 'Q11') {
      const excl = result.scopedContext.excludedTransactionsInPeriod as Array<{
        reference: string;
        amount: string;
        exclusionReason: string;
      }>;
      assert.ok(
        excl.some((e) => e.reference === 'TRF-2026-1115' && e.amount === '₦900,000' && e.exclusionReason === 'internal_transfer'),
        'Q11 must surface TRF-2026-1115 (₦900,000 internal_transfer) in excludedTransactionsInPeriod'
      );
    } else if (tc.id === 'Q12') {
      const excl = result.scopedContext.excludedTransactionsInPeriod as Array<{
        reference: string;
        amount: string;
        exclusionReason: string;
      }>;
      assert.ok(
        excl.some((e) => e.reference === 'MNT-2026-VOID' && e.amount === '₦185,000' && e.exclusionReason === 'voided_or_deleted'),
        'Q12 must surface MNT-2026-VOID (₦185,000 voided_or_deleted) in excludedTransactionsInPeriod'
      );
    } else if (tc.id === 'Q15') {
      assert.equal(core.totalIncomeReceivedInPeriod, '₦0');
      assert.equal(core.totalExpensesPaidInPeriod, '₦0');
    } else if (tc.id === 'Q16') {
      assert.equal(core.totalIncomeReceivedInPeriod, '₦24,120,000');
      assert.equal(core.totalExpensesPaidInPeriod, '₦25,220,000');
      assert.equal(core.netCashMovementInPeriod, '-₦1,100,000');
    } else if (tc.id === 'Q17') {
      assert.equal(core.totalIncomeReceivedInPeriod, '₦15,760,000');
      assert.equal(core.totalExpensesPaidInPeriod, '₦16,320,000');
      assert.equal(core.netCashMovementInPeriod, '-₦560,000');
    } else if (tc.id === 'Q20') {
      assert.equal(core.totalExpensesPaidInPeriod, '₦0');
    } else if (tc.id === 'Q22') {
      assert.equal(core.totalIncomeReceivedInPeriod, '₦3,200,000');
      assert.equal(core.outstandingReceivablesTotal, '₦650,000');
    }
  });
}

for (const tc of CONVERSATIONAL_ENTRY_EVALUATION_CASES) {
  test(`Entry Eval [${tc.id}] ${tc.category}: ${tc.statement}`, async () => {
    const ledger = await loadFixtureLedger(tc.fixture);
    const res = normalizeAndValidateExtractedEntry(
      tc.simulatedRawLlmPayload,
      ledger,
      tc.referenceToday,
      tc.statement
    );

    assert.equal(
      res.draft.recordKind,
      tc.expectedRecordKind,
      `${tc.id} recordKind mismatch: got ${res.draft.recordKind}`
    );
    assert.equal(
      res.draft.type,
      tc.expectedType,
      `${tc.id} type mismatch: got ${res.draft.type}`
    );
    assert.equal(
      res.draft.amount,
      tc.expectedAmount,
      `${tc.id} amount mismatch: got ${String(res.draft.amount)}`
    );
    assert.equal(
      res.validation.canSave,
      tc.expectedCanSave,
      `${tc.id} canSave mismatch: got ${res.validation.canSave} (errors: ${res.validation.errors.join('; ')})`
    );
    assert.equal(
      res.draft.isAmbiguous,
      tc.expectedIsAmbiguous,
      `${tc.id} isAmbiguous mismatch: got ${res.draft.isAmbiguous}`
    );

    if (tc.expectedCounterparty !== undefined) {
      assert.equal(res.draft.counterparty, tc.expectedCounterparty);
    }
    if (tc.expectedDate !== undefined) {
      assert.equal(res.draft.date, tc.expectedDate);
    }
    if (tc.expectedDueDate !== undefined) {
      assert.equal(res.draft.dueDate, tc.expectedDueDate);
    }
    if (tc.expectedPaymentMethod !== undefined) {
      assert.equal(res.draft.paymentMethod, tc.expectedPaymentMethod);
    }
    if (tc.expectedLinkedInvoiceId !== undefined) {
      assert.equal(res.draft.linkedInvoiceId, tc.expectedLinkedInvoiceId);
    }
    if (tc.expectedMissingFields) {
      for (const field of tc.expectedMissingFields) {
        assert.ok(
          res.draft.missingFields.includes(field),
          `${tc.id} missingFields should include "${field}", got [${res.draft.missingFields.join(', ')}]`
        );
      }
    }
    if (tc.id === 'E13') {
      // Ensure category was normalized onto allowed expense categories
      assert.notEqual(res.draft.category, 'Wholesale Goods Sales');
    }
  });
}
