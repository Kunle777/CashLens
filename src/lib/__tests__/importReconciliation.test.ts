import test from 'node:test';
import assert from 'node:assert/strict';
import * as XLSX from 'xlsx';
import {
  autoDetectColumnMapping,
  computeFileFingerprint,
  detectCandidateDuplicates,
  findReconciliationSuggestions,
  mapRowsToCandidates,
  parseSpreadsheetContent,
  suggestCategoryForRow,
} from '../importExport';
import {
  decodeTraceabilityNotes,
  encodeTraceabilityNotes,
  findPriorImportedFileMatch,
} from '../traceability';
import type { ImportedFileRecord, ReconciliationRecord, Transaction } from '../../types/finance';

const EXISTING_LEDGER: Transaction[] = [
  {
    id: 'tx-man-1',
    businessId: 'biz-test',
    date: '2026-11-20',
    description: 'Wholesale beverage order from Ade Stores',
    amount: 250000,
    type: 'income',
    category: 'Wholesale Goods Sales',
    paymentMethod: 'Bank Transfer',
    account: 'Zenith Commercial Main',
    reference: 'INV-2026-901',
    counterparty: 'Ade Stores',
    status: 'valid',
    source: 'manual',
    notes: '',
  },
  {
    id: 'tx-man-2',
    businessId: 'biz-test',
    date: '2026-11-21',
    description: 'Diesel purchase for Lagos delivery van',
    amount: 45000,
    type: 'expense',
    category: 'Power, Diesel & Utilities',
    paymentMethod: 'Bank Transfer',
    account: 'GTBank Operations',
    reference: 'DSL-442',
    counterparty: 'TotalEnergies Station',
    status: 'valid',
    source: 'manual',
    notes: '',
  },
];

test('CSV parsing preserves all rows including invalid/ambiguous rows and detects columns', async () => {
  const csv = [
    'Transaction Date,Narration,Debit,Credit,Ref No',
    '2026-11-20,Transfer from Ade Stores INV-2026-901,,250000,NIP-77881',
    '2026-11-21,Diesel for generator at warehouse,85000,,NIP-77882',
    '2026-02-30,Invalid calendar date entry,12000,,NIP-BAD1',
    '2026-11-22,Ambiguous both debit and credit,5000,5000,NIP-BOTH',
  ].join('\n');

  const sheet = await parseSpreadsheetContent({ fileName: 'zenith-nov.csv', text: csv });
  assert.equal(sheet.source, 'csv_import');
  assert.equal(sheet.rows.length, 4);

  const mapping = autoDetectColumnMapping(sheet.headers);
  assert.equal(mapping.date, 'Transaction Date');
  assert.equal(mapping.description, 'Narration');
  assert.equal(mapping.debitAmount, 'Debit');
  assert.equal(mapping.creditAmount, 'Credit');
  assert.equal(mapping.reference, 'Ref No');

  const candidates = mapRowsToCandidates(
    sheet,
    mapping,
    'wholesale_distribution',
    'Zenith Commercial Main',
    EXISTING_LEDGER
  );

  // Never silently discards any row
  assert.equal(candidates.length, 4);

  // Row 1: matches existing manual Ade Stores tx on date + amount + counterparty/desc
  assert.equal(candidates[0].type, 'income');
  assert.equal(candidates[0].amount, 250000);
  assert.equal(candidates[0].originalReference, 'NIP-77881');
  assert.equal(candidates[0].isPossibleDuplicate, true);
  assert.equal(candidates[0].included, false);

  // Row 2: diesel keyword suggests Power, Diesel & Utilities
  assert.equal(candidates[1].type, 'expense');
  assert.equal(candidates[1].amount, 85000);
  assert.equal(candidates[1].category, 'Power, Diesel & Utilities');
  assert.equal(candidates[1].categoryWasSuggested, true);
  assert.equal(candidates[1].validationError, null);
  assert.equal(candidates[1].included, true);

  // Row 3: invalid date 2026-02-30 is retained and flagged invalid (not rolled to March 2)
  assert.ok(candidates[2].validationError);
  assert.equal(candidates[2].included, false);

  // Row 4: both debit and credit > 0 flagged as invalid/ambiguous
  assert.ok(candidates[3].validationError?.includes('Both Debit and Credit'));
  assert.equal(candidates[3].included, false);
});

test('XLSX parsing extracts rows and detects within-file duplicates', async () => {
  const wb = XLSX.utils.book_new();
  const ws = XLSX.utils.json_to_sheet([
    {
      Date: '2026-11-22',
      Description: 'POS sale settlement - Balogun Outlet',
      Debit: '',
      Credit: '180000',
      Reference: 'POS-9910',
    },
    {
      Date: '2026-11-22',
      Description: 'POS sale settlement - Balogun Outlet',
      Debit: '',
      Credit: '180000',
      Reference: 'POS-9910',
    },
  ]);
  XLSX.utils.book_append_sheet(wb, ws, 'POS_Statement');
  const buffer = XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' }) as Buffer;

  const sheet = await parseSpreadsheetContent({
    fileName: 'moniepoint-pos.xlsx',
    buffer: new Uint8Array(buffer),
  });
  assert.equal(sheet.source, 'excel_import');
  assert.equal(sheet.sheetName, 'POS_Statement');
  assert.equal(sheet.rows.length, 2);

  const mapping = autoDetectColumnMapping(sheet.headers);
  const candidates = mapRowsToCandidates(
    sheet,
    mapping,
    'retail_store',
    'POS Terminal Settlement',
    []
  );
  assert.equal(candidates.length, 2);
  assert.equal(candidates[0].isPossibleDuplicate, false);
  assert.equal(candidates[0].included, true);
  assert.equal(candidates[0].category, 'POS & Counter Sales');

  assert.equal(candidates[1].isPossibleDuplicate, true);
  assert.ok(candidates[1].duplicateReason?.includes('Row #1'));
  assert.equal(candidates[1].included, false);
});

test('Duplicate file fingerprinting catches identical content even if file is renamed', async () => {
  const csv = 'Date,Description,Amount,Reference\n2026-11-20,Sale,50000,REF-1\n';
  const hash1 = await computeFileFingerprint(csv);
  const hash2 = await computeFileFingerprint(csv);
  assert.equal(hash1, hash2);

  const stored: ImportedFileRecord[] = [
    {
      fileHash: hash1,
      fileName: 'original-statement.csv',
      source: 'csv_import',
      batchId: 'batch-1',
      importedAt: '2026-11-21T10:00:00Z',
      totalRowsParsed: 1,
      savedCount: 1,
    },
  ];
  const match = findPriorImportedFileMatch(hash2, [], stored);
  assert.ok(match);
  assert.equal(match.fileName, 'original-statement.csv');
});

test('Category suggestion adapts across configured Nigerian business industries', () => {
  assert.equal(
    suggestCategoryForRow({
      description: 'Interstate haulage waybill to Abuja',
      counterparty: 'ABC Transport',
      type: 'expense',
      businessType: 'wholesale_distribution',
    }),
    'Haulage & Transport'
  );

  assert.equal(
    suggestCategoryForRow({
      description: 'Raw cassava & flour restock',
      counterparty: 'Ogun Agro Suppliers',
      type: 'expense',
      businessType: 'agro_manufacturing',
    }),
    'Raw Materials & Inputs'
  );

  assert.equal(
    suggestCategoryForRow({
      description: 'LIRS PAYE tax remittance',
      counterparty: 'Lagos State Internal Revenue',
      type: 'expense',
      businessType: 'professional_services',
    }),
    'Tax, WHT & Statutory Remittances'
  );
});

test('Traceability metadata encodes cleanly within 300-char notes and decodes accurately', () => {
  const tx: Transaction = {
    ...EXISTING_LEDGER[0],
    id: 'imp-1',
    source: 'csv_import',
    importFileName: 'zenith-nov-statement.csv',
    originalReference: 'NIP-00981234',
    importFileHash: 'abcdef1234567890abcdef',
    importBatchId: 'batch-12345',
    reconciledTransactionId: 'tx-man-1',
    notes: 'Imported from zenith-nov-statement.csv',
  };

  const encoded = encodeTraceabilityNotes(tx);
  assert.ok(encoded.length <= 300);

  const decoded = decodeTraceabilityNotes(encoded);
  assert.equal(decoded.importFileName, 'zenith-nov-statement.csv');
  assert.equal(decoded.originalReference, 'NIP-00981234');
  assert.equal(decoded.importFileHash, 'abcdef1234567890');
  assert.equal(decoded.importBatchId, 'batch-12345');
  assert.equal(decoded.reconciledTransactionId, 'tx-man-1');
});

test('Reconciliation suggests matches between uploaded Bank/POS imports and manual entries without auto-confirming', () => {
  const importedFromBank: Transaction = {
    id: 'imp-bank-1',
    businessId: 'biz-test',
    date: '2026-11-21', // +1 day settlement lag
    description: 'NIP Transfer from Ade Stores INV-2026-901',
    amount: 250000,
    type: 'income',
    category: 'Wholesale Goods Sales',
    paymentMethod: 'Bank Transfer',
    account: 'Zenith Commercial Main',
    reference: 'NIP-88812',
    originalReference: 'NIP-88812',
    importFileName: 'zenith-nov.csv',
    counterparty: 'ADE STORES LTD',
    status: 'valid',
    source: 'csv_import',
    notes: '',
  };

  const unmatchedBankCharge: Transaction = {
    id: 'imp-bank-2',
    businessId: 'biz-test',
    date: '2026-11-21',
    description: 'SMS Alert & NIP Transfer Fee',
    amount: 52.5,
    type: 'expense',
    category: 'Bank & POS Charges',
    paymentMethod: 'Bank Transfer',
    account: 'Zenith Commercial Main',
    reference: 'CHG-11',
    originalReference: 'CHG-11',
    importFileName: 'zenith-nov.csv',
    counterparty: 'Zenith Bank',
    status: 'valid',
    source: 'csv_import',
    notes: '',
  };

  const allTxs = [...EXISTING_LEDGER, importedFromBank, unmatchedBankCharge];
  const suggestions = findReconciliationSuggestions(allTxs, []);

  assert.equal(suggestions.length, 1);
  assert.equal(suggestions[0].importedTx.id, 'imp-bank-1');
  assert.equal(suggestions[0].candidateTx.id, 'tx-man-1');
  assert.equal(suggestions[0].dayDiff, 1);
  assert.ok(suggestions[0].reasons.length >= 2);
  // Ensure suggestion never mutates reconciledTransactionId automatically
  assert.equal(importedFromBank.reconciledTransactionId, undefined);

  // Once user confirms or dismisses, suggestion is cleared from pending queue
  const confirmed: ReconciliationRecord[] = [
    {
      id: 'rec-imp-bank-1',
      businessId: 'biz-test',
      importedTxId: 'imp-bank-1',
      matchedTxId: 'tx-man-1',
      status: 'confirmed',
      confirmedAt: '2026-11-22T09:00:00Z',
    },
  ];
  assert.equal(findReconciliationSuggestions(allTxs, confirmed).length, 0);

  // Also test detectCandidateDuplicates directly
  const dupChecked = detectCandidateDuplicates(
    [
      {
        tempId: 'cand-1',
        rowNumber: 1,
        included: true,
        date: '2026-11-21',
        rawDate: '2026-11-21',
        type: 'expense',
        status: 'valid',
        amount: 45000,
        rawDebit: '45000',
        rawCredit: '',
        rawAmount: '',
        category: 'Power, Diesel & Utilities',
        suggestedCategory: 'Power, Diesel & Utilities',
        categoryWasSuggested: false,
        counterparty: 'TotalEnergies Station',
        paymentMethod: 'Bank Transfer',
        account: 'GTBank Operations',
        reference: 'DSL-442',
        originalReference: 'DSL-442',
        description: 'Diesel purchase for Lagos delivery van',
        source: 'csv_import',
        validationError: null,
        ambiguityReason: null,
        isPossibleDuplicate: false,
        duplicateReason: null,
        duplicateMatchId: null,
      },
    ],
    EXISTING_LEDGER
  );
  assert.equal(dupChecked[0].isPossibleDuplicate, true);
  assert.equal(dupChecked[0].included, false);
});

test('XLSX handles Excel Date cells, serial date numbers, negative Debit columns, and flags negative Credit entries', async () => {
  const wb = XLSX.utils.book_new();
  const ws = XLSX.utils.aoa_to_sheet([
    ['Date', 'Narration', 'Debit', 'Credit', 'Reference'],
    [46350, 'Excel serial date row', '₦15,000.50', '', 'XLS-1'],
    [new Date(Date.UTC(2026, 10, 21)), 'Excel native Date cell', '25000', '', 'XLS-DATE'],
    ['2026-11-20', 'Negative debit bank export', '-12500', '', 'XLS-NEG'],
    ['2026-11-21', 'Negative credit reversal', '', '(45000)', 'XLS-CRNEG'],
  ]);
  XLSX.utils.book_append_sheet(wb, ws, 'Sheet1');
  const buffer = XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' }) as Buffer;

  const sheet = await parseSpreadsheetContent({
    fileName: 'bank-dates.xlsx',
    buffer: new Uint8Array(buffer),
  });
  const mapping = autoDetectColumnMapping(sheet.headers);
  const cands = mapRowsToCandidates(sheet, mapping, 'wholesale_distribution', 'Main Bank', []);

  assert.equal(cands.length, 4);
  // Row 1: Excel serial 46350 -> 2026-11-24
  assert.equal(cands[0].date, '2026-11-24');
  assert.equal(cands[0].amount, 15000.5);
  assert.equal(cands[0].validationError, null);
  assert.equal(cands[0].included, true);

  // Row 2: Excel native Date -> 2026-11-21
  assert.equal(cands[1].date, '2026-11-21');
  assert.equal(cands[1].amount, 25000);
  assert.equal(cands[1].validationError, null);

  // Row 3: Negative debit -> expense 12500
  assert.equal(cands[2].type, 'expense');
  assert.equal(cands[2].amount, 12500);
  assert.equal(cands[2].validationError, null);
  assert.equal(cands[2].included, true);

  // Row 4: Negative/parenthesized credit flagged for review
  assert.ok(cands[3].validationError);
  assert.equal(cands[3].included, false);
});
