import assert from 'node:assert/strict';
import test from 'node:test';
import { DEMO_BUSINESS_ID } from '../../data/demoBusiness';
import { normalizeDateInput, validateFinancialEntryCandidate } from '../../engine';
import { normalizeAndValidateExtractedEntry } from '../conversationalEntryService';
import { retrieveScopedBusinessLedger } from '../financialContextService';

test('normalizeAndValidateExtractedEntry approves clear actual transaction ("I received ₦250,000 from Ade Stores today.")', async () => {
  const ledger = await retrieveScopedBusinessLedger({ businessId: DEMO_BUSINESS_ID });

  const res = normalizeAndValidateExtractedEntry(
    {
      recordKind: 'transaction',
      type: 'income',
      date: '2026-11-24',
      dueDate: '',
      amount: 250000,
      counterparty: 'Ade Stores',
      category: 'Wholesale Goods Sales',
      description: 'Cash received from Ade Stores',
      paymentMethod: 'Bank Transfer',
      account: 'Zenith Commercial Main',
      isAmbiguous: false,
      missingFields: [],
      clarificationQuestion: '',
    },
    ledger,
    '2026-11-24'
  );

  assert.equal(res.draft.recordKind, 'transaction');
  assert.equal(res.draft.type, 'income');
  assert.equal(res.draft.amount, 250000);
  assert.equal(res.draft.counterparty, 'Ade Stores');
  assert.equal(res.validation.isValid, true);
  assert.equal(res.validation.canSave, true);
  assert.equal(res.draft.isAmbiguous, false);
});

test('normalizeAndValidateExtractedEntry flags missing counterparty ("I paid ₦45,000 for transportation.") and prevents saving', async () => {
  const ledger = await retrieveScopedBusinessLedger({ businessId: DEMO_BUSINESS_ID });

  const res = normalizeAndValidateExtractedEntry(
    {
      recordKind: 'transaction',
      type: 'expense',
      date: '2026-11-24',
      amount: 45000,
      counterparty: '',
      category: 'Haulage & Transport',
      description: 'Transportation payment',
      isAmbiguous: true,
      missingFields: ['counterparty'],
      clarificationQuestion: 'Which transporter or driver did you pay ₦45,000 to?',
    },
    ledger,
    '2026-11-24'
  );

  assert.equal(res.draft.recordKind, 'transaction');
  assert.equal(res.draft.type, 'expense');
  assert.equal(res.draft.isAmbiguous, true);
  assert.ok(res.draft.missingFields.includes('counterparty'));
  assert.ok(res.draft.clarificationQuestion.length > 0);
  assert.equal(res.validation.isValid, false);
  assert.equal(res.validation.canSave, false);
});

test('normalizeAndValidateExtractedEntry rejects generic counterparty ("my supplier") and surfaces open payables', async () => {
  const ledger = await retrieveScopedBusinessLedger({ businessId: DEMO_BUSINESS_ID });

  const res = normalizeAndValidateExtractedEntry(
    {
      recordKind: 'transaction',
      type: 'expense',
      date: '2026-11-24',
      amount: 300000,
      counterparty: 'my supplier',
      category: 'Inventory & Stock Purchase',
      description: 'Supplier payment',
      isAmbiguous: false,
    },
    ledger,
    '2026-11-24'
  );

  assert.equal(res.draft.counterparty, '');
  assert.equal(res.draft.isAmbiguous, true);
  assert.ok(res.draft.missingFields.includes('counterparty'));
  assert.equal(res.validation.canSave, false);
  assert.ok(res.matchingOpenInvoices.length > 0);
  assert.equal(res.matchingOpenInvoices[0].kind, 'payable');
});

test('normalizeAndValidateExtractedEntry distinguishes customer receivable ("Sunrise Supermarket still owes me ₦180,000.")', async () => {
  const ledger = await retrieveScopedBusinessLedger({ businessId: DEMO_BUSINESS_ID });

  const missingDue = normalizeAndValidateExtractedEntry(
    {
      recordKind: 'receivable',
      type: 'income',
      date: '2026-11-24',
      dueDate: '',
      amount: 180000,
      counterparty: 'Sunrise Supermarket',
      category: 'Wholesale Goods Sales',
      description: 'Unpaid customer balance owed by Sunrise Supermarket',
      isAmbiguous: true,
      missingFields: ['dueDate'],
    },
    ledger,
    '2026-11-24'
  );

  assert.equal(missingDue.draft.recordKind, 'receivable');
  assert.equal(missingDue.draft.type, 'income');
  assert.equal(missingDue.validation.canSave, false);
  assert.ok(missingDue.draft.missingFields.includes('dueDate'));

  const withDue = normalizeAndValidateExtractedEntry(
    {
      recordKind: 'receivable',
      type: 'income',
      date: '2026-11-24',
      dueDate: '2026-12-08',
      amount: 180000,
      counterparty: 'Sunrise Supermarket',
      category: 'Wholesale Goods Sales',
      description: 'Unpaid customer balance owed by Sunrise Supermarket',
      isAmbiguous: false,
      missingFields: [],
    },
    ledger,
    '2026-11-24'
  );

  assert.equal(withDue.validation.isValid, true);
  assert.equal(withDue.validation.canSave, true);
});

test('normalizeAndValidateExtractedEntry keeps user estimates strictly non-savable into ledgers', async () => {
  const ledger = await retrieveScopedBusinessLedger({ businessId: DEMO_BUSINESS_ID });

  const est = normalizeAndValidateExtractedEntry(
    {
      recordKind: 'estimate',
      type: 'expense',
      date: '2026-12-01',
      amount: 150000,
      counterparty: 'Fuel Station',
      category: 'Power, Diesel & Utilities',
      description: 'Estimated diesel expense for next month',
      isAmbiguous: true,
    },
    ledger,
    '2026-11-24'
  );

  assert.equal(est.draft.recordKind, 'estimate');
  assert.equal(est.validation.isValid, false);
  assert.equal(est.validation.canSave, false);
  assert.ok(est.validation.fieldErrors.recordKind);
});

test('shared spreadsheet/conversational validator rejects invalid calendar dates and normalizes minor units', () => {
  assert.equal(normalizeDateInput('24/11/2026'), '2026-11-24');
  assert.equal(normalizeDateInput('2026-02-30'), null);

  const valid = validateFinancialEntryCandidate({
    recordKind: 'transaction',
    date: '2026-11-24',
    amount: '250000.555',
    counterparty: 'Ade Stores',
    category: 'Wholesale Goods Sales',
    requireSpecificCounterparty: true,
  });
  assert.equal(valid.isValid, true);
  assert.equal(valid.normalizedAmount, 250000.56);
  assert.equal(valid.normalizedAmountMinor, 25000056);

  const badDate = validateFinancialEntryCandidate({
    recordKind: 'transaction',
    date: '2026-02-30',
    amount: 5000,
    counterparty: 'Ade Stores',
    category: 'Wholesale Goods Sales',
  });
  assert.equal(badDate.isValid, false);
  assert.ok(badDate.fieldErrors.date);
});
