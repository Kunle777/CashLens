import { useEffect, useMemo, useState } from 'react';
import type { User } from 'firebase/auth';
import { AlertCircle, Building2, Loader2, RefreshCw } from 'lucide-react';
import { AiAnalystPage } from './components/AiAnalystPage';
import { CashFlowPage } from './components/CashFlowPage';
import {
  ConversationalEntryModal,
  type ConfirmedConversationalSavePayload,
} from './components/ConversationalEntryModal';
import { ErrorBoundary } from './components/ErrorBoundary';
import { ImportModal } from './components/ImportModal';
import { OverviewPage } from './components/OverviewPage';
import { ReportsPage } from './components/ReportsPage';
import { ScenariosPage } from './components/ScenariosPage';
import { SettingsPage } from './components/SettingsPage';
import { Sidebar } from './components/Sidebar';
import { TopBar } from './components/TopBar';
import { TransactionFormModal } from './components/TransactionFormModal';
import { TransactionsPage } from './components/TransactionsPage';
import { BUSINESS_TYPE_TEMPLATES } from './data/businessTemplates';
import {
  DEMO_BUSINESS_SETTINGS,
  DEMO_PAYABLES,
  DEMO_RECEIVABLES,
  DEMO_SCENARIOS,
  DEMO_TRANSACTIONS,
  LOCAL_PREVIEW_ID_PREFIX,
} from './data/demoBusiness';
import {
  batchSaveTransactions,
  createBusinessWorkspace,
  deleteReconciliationRecordDoc,
  deleteScenarioRecord,
  deleteTransactionRecord,
  formatFirestoreUserMessage,
  sanitizeFirestoreId,
  saveImportBatchRecord,
  saveScenarioRecord,
  signInWithGoogle,
  signOutUser,
  subscribeToAuth,
  subscribeToBusinessImportBatches,
  subscribeToBusinessPayables,
  subscribeToBusinessReceivables,
  subscribeToBusinessReconciliations,
  subscribeToBusinessScenarios,
  subscribeToBusinessTransactions,
  subscribeToUserBusinesses,
  updateBusinessWorkspace,
  upsertPayableRecord,
  upsertReceivableRecord,
  upsertReconciliationRecordDoc,
  upsertTransactionRecord,
} from './lib/firebase';
import {
  addMinor,
  generateFinancialAlerts,
  getReferenceDate,
  minorToMajor,
  parseToMinorUnits,
  subMinor,
} from './lib/finance';
import {
  clearLocalTraceabilityCache,
  loadImportedFileHistory,
  loadReconciliationRecords,
  saveImportedFileHistory,
  saveReconciliationRecords,
} from './lib/traceability';
import type {
  BusinessSettings,
  BusinessType,
  ForecastAssumptions,
  ImportedFileRecord,
  ImportSummaryResult,
  NavSection,
  Payable,
  Receivable,
  ReconciliationRecord,
  ReportingPeriod,
  ScenarioConfig,
  TransactionRecord,
} from './types/finance';

const CLOUD_PLACEHOLDER_SETTINGS: BusinessSettings = {
  id: '',
  name: 'Cloud Workspace',
  businessType: 'wholesale_distribution',
  currency: 'NGN',
  openingCashBalance: 0,
  reportingPeriod: '30d',
  ownedAccounts: ['Main Bank Account'],
  lowCashThreshold: 0,
  paymentTermsDays: 14,
  fiscalYearStartMonth: 1,
  isDemo: false,
};

function CashLensApp() {
  const [user, setUser] = useState<User | null>(null);
  const [authInitializing, setAuthInitializing] = useState(true);
  const [authLoading, setAuthLoading] = useState(false);
  const [authError, setAuthError] = useState<string | null>(null);
  const [userInitiatedDemo, setUserInitiatedDemo] = useState(false);

  const [activeSection, setActiveSection] = useState<NavSection>('overview');
  const [mobileNavOpen, setMobileNavOpen] = useState(false);

  // Mode: 'demo' shows isolated fictional Nigerian wholesale dataset;
  // 'cloud' binds strictly to the signed-in user's Firestore business;
  // 'local_blank' supports testing an empty local preview without login.
  const [workspaceMode, setWorkspaceMode] = useState<'demo' | 'cloud' | 'local_blank'>('demo');

  // Local / Demo State
  const [localSettings, setLocalSettings] = useState<BusinessSettings>(DEMO_BUSINESS_SETTINGS);
  const [localTransactions, setLocalTransactions] = useState<TransactionRecord[]>(DEMO_TRANSACTIONS);
  const [localReceivables, setLocalReceivables] = useState<Receivable[]>(DEMO_RECEIVABLES);
  const [localPayables, setLocalPayables] = useState<Payable[]>(DEMO_PAYABLES);
  const [localScenarios, setLocalScenarios] = useState<ScenarioConfig[]>(DEMO_SCENARIOS);

  // Cloud Firestore State
  const [cloudBusinesses, setCloudBusinesses] = useState<BusinessSettings[]>([]);
  const [cloudBusinessesLoading, setCloudBusinessesLoading] = useState(false);
  const [cloudSubLoading, setCloudSubLoading] = useState(false);
  const [cloudError, setCloudError] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [syncNonce, setSyncNonce] = useState(0);

  const [activeCloudBusinessId, setActiveCloudBusinessId] = useState<string>('');
  const [cloudTransactions, setCloudTransactions] = useState<TransactionRecord[]>([]);
  const [cloudReceivables, setCloudReceivables] = useState<Receivable[]>([]);
  const [cloudPayables, setCloudPayables] = useState<Payable[]>([]);
  const [cloudScenarios, setCloudScenarios] = useState<ScenarioConfig[]>([]);
  const [cloudImportBatches, setCloudImportBatches] = useState<ImportedFileRecord[]>([]);
  const [cloudReconciliations, setCloudReconciliations] = useState<ReconciliationRecord[]>([]);

  // Onboarding form state for empty signed-in cloud account
  const [onboardingName, setOnboardingName] = useState('');
  const [onboardingType, setOnboardingType] = useState<BusinessType>('wholesale_distribution');
  const [creatingOnboardingBiz, setCreatingOnboardingBiz] = useState(false);

  const [period, setPeriod] = useState<ReportingPeriod>('30d');
  const [assumptions, setAssumptions] = useState<ForecastAssumptions>({
    horizonDays: 60,
    receivableCollectionRate: 85,
    monthlyRevenueGrowthPct: 5,
    monthlyExpenseVariancePct: 0,
  });

  // Modals & Selection
  const [selectedTransaction, setSelectedTransaction] = useState<TransactionRecord | null>(null);
  const [transactionsTab, setTransactionsTab] = useState<'ledger' | 'reconciliation'>('ledger');
  const [formModalOpen, setFormModalOpen] = useState(false);
  const [editingTransaction, setEditingTransaction] = useState<TransactionRecord | null>(null);
  const [importModalOpen, setImportModalOpen] = useState(false);
  const [conversationalModalOpen, setConversationalModalOpen] = useState(false);
  const [conversationalInitialStatement, setConversationalInitialStatement] = useState<string>('');
  const [localImportedFiles, setLocalImportedFiles] = useState<ImportedFileRecord[]>([]);
  const [localReconciliationRecords, setLocalReconciliationRecords] = useState<ReconciliationRecord[]>([]);

  // Subscribe to Firebase Auth
  useEffect(() => {
    const unsub = subscribeToAuth((nextUser) => {
      setUser(nextUser);
      setAuthInitializing(false);
      if (!nextUser) {
        setCloudBusinesses([]);
        setCloudBusinessesLoading(false);
        setCloudSubLoading(false);
        setCloudError(null);
        setActiveCloudBusinessId('');
        setUserInitiatedDemo(false);
        setWorkspaceMode((prev) => (prev === 'cloud' ? 'demo' : prev));
      } else if (!userInitiatedDemo) {
        setWorkspaceMode('cloud');
      }
    });
    return unsub;
  }, [userInitiatedDemo]);

  // Subscribe to user's Firestore businesses when signed in
  useEffect(() => {
    if (!user) {
      setCloudBusinesses([]);
      setCloudBusinessesLoading(false);
      setActiveCloudBusinessId('');
      return;
    }

    setCloudBusinessesLoading(true);
    setCloudError(null);
    const unsub = subscribeToUserBusinesses(
      user.uid,
      (businesses) => {
        setCloudBusinesses(businesses);
        setCloudBusinessesLoading(false);
        setActiveCloudBusinessId((prev) => {
          if (businesses.length === 0) return '';
          if (prev && businesses.some((b) => b.id === prev)) return prev;
          return businesses[0].id;
        });
      },
      (err) => {
        setCloudBusinessesLoading(false);
        setCloudError(err.message);
      }
    );
    return unsub;
  }, [user, syncNonce]);

  // Subscribe to active cloud business subcollections
  useEffect(() => {
    if (!user || workspaceMode !== 'cloud' || !activeCloudBusinessId) {
      setCloudTransactions([]);
      setCloudReceivables([]);
      setCloudPayables([]);
      setCloudScenarios([]);
      setCloudImportBatches([]);
      setCloudReconciliations([]);
      setCloudSubLoading(false);
      return;
    }

    setCloudSubLoading(true);
    setCloudError(null);
    clearLocalTraceabilityCache(activeCloudBusinessId);

    const ready = {
      tx: false,
      rec: false,
      pay: false,
      scen: false,
      imp: false,
      reconcile: false,
    };
    const markReady = (key: keyof typeof ready) => {
      ready[key] = true;
      if (Object.values(ready).every(Boolean)) {
        setCloudSubLoading(false);
      }
    };
    const onSubError = (err: Error) => {
      setCloudSubLoading(false);
      setCloudError(err.message);
    };

    const unsubTx = subscribeToBusinessTransactions(
      activeCloudBusinessId,
      user.uid,
      (list) => {
        setCloudTransactions(list);
        markReady('tx');
      },
      onSubError
    );
    const unsubRec = subscribeToBusinessReceivables(
      activeCloudBusinessId,
      user.uid,
      (list) => {
        setCloudReceivables(list);
        markReady('rec');
      },
      onSubError
    );
    const unsubPay = subscribeToBusinessPayables(
      activeCloudBusinessId,
      user.uid,
      (list) => {
        setCloudPayables(list);
        markReady('pay');
      },
      onSubError
    );
    const unsubScen = subscribeToBusinessScenarios(
      activeCloudBusinessId,
      user.uid,
      (list) => {
        setCloudScenarios(list);
        markReady('scen');
      },
      onSubError
    );
    const unsubImp = subscribeToBusinessImportBatches(
      activeCloudBusinessId,
      user.uid,
      (list) => {
        setCloudImportBatches(list);
        markReady('imp');
      },
      onSubError
    );
    const unsubReconcile = subscribeToBusinessReconciliations(
      activeCloudBusinessId,
      user.uid,
      (list) => {
        setCloudReconciliations(list);
        markReady('reconcile');
      },
      onSubError
    );

    return () => {
      unsubTx();
      unsubRec();
      unsubPay();
      unsubScen();
      unsubImp();
      unsubReconcile();
    };
  }, [user, workspaceMode, activeCloudBusinessId, syncNonce]);

  const activeSettings = useMemo<BusinessSettings>(() => {
    if (workspaceMode === 'cloud') {
      const found = cloudBusinesses.find((b) => b.id === activeCloudBusinessId);
      return found ?? CLOUD_PLACEHOLDER_SETTINGS;
    }
    return localSettings;
  }, [workspaceMode, cloudBusinesses, activeCloudBusinessId, localSettings]);

  // Sync local-only traceability cache exclusively for Demo or Local Preview modes
  useEffect(() => {
    if (workspaceMode === 'cloud') {
      setLocalImportedFiles([]);
      setLocalReconciliationRecords([]);
      return;
    }
    setLocalImportedFiles(loadImportedFileHistory(activeSettings.id));
    setLocalReconciliationRecords(loadReconciliationRecords(activeSettings.id));
  }, [workspaceMode, activeSettings.id]);

  const activeTransactions =
    workspaceMode === 'cloud' ? cloudTransactions : localTransactions;

  const activeReceivables =
    workspaceMode === 'cloud' ? cloudReceivables : localReceivables;

  const activePayables =
    workspaceMode === 'cloud' ? cloudPayables : localPayables;

  const activeScenarios =
    workspaceMode === 'cloud' ? cloudScenarios : localScenarios;

  const activeImportedFiles =
    workspaceMode === 'cloud' ? cloudImportBatches : localImportedFiles;

  const activeReconciliationRecords =
    workspaceMode === 'cloud' ? cloudReconciliations : localReconciliationRecords;

  const alerts = useMemo(
    () =>
      generateFinancialAlerts(
        activeTransactions,
        activeReceivables,
        activePayables,
        activeSettings,
        period
      ),
    [activeTransactions, activeReceivables, activePayables, activeSettings, period]
  );

  async function handleSignIn() {
    setAuthLoading(true);
    setAuthError(null);
    setActionError(null);
    try {
      setUserInitiatedDemo(false);
      await signInWithGoogle();
      setWorkspaceMode('cloud');
      setSelectedTransaction(null);
    } catch (err) {
      setAuthError(err instanceof Error ? err.message : 'Google sign-in failed.');
    } finally {
      setAuthLoading(false);
    }
  }

  async function handleSignOut() {
    setAuthError(null);
    setActionError(null);
    setCloudError(null);
    await signOutUser();
    setUserInitiatedDemo(false);
    setWorkspaceMode('demo');
    setCloudBusinesses([]);
    setActiveCloudBusinessId('');
    setCloudTransactions([]);
    setCloudReceivables([]);
    setCloudPayables([]);
    setCloudScenarios([]);
    setCloudImportBatches([]);
    setCloudReconciliations([]);
    setLocalSettings(DEMO_BUSINESS_SETTINGS);
    setLocalTransactions(DEMO_TRANSACTIONS);
    setLocalReceivables(DEMO_RECEIVABLES);
    setLocalPayables(DEMO_PAYABLES);
    setLocalScenarios(DEMO_SCENARIOS);
    setPeriod(DEMO_BUSINESS_SETTINGS.reportingPeriod);
    setSelectedTransaction(null);
    setActiveSection('overview');
  }

  function handleExploreDemo() {
    setActionError(null);
    setCloudError(null);
    setUserInitiatedDemo(true);
    setWorkspaceMode('demo');
    setLocalSettings(DEMO_BUSINESS_SETTINGS);
    setLocalTransactions(DEMO_TRANSACTIONS);
    setLocalReceivables(DEMO_RECEIVABLES);
    setLocalPayables(DEMO_PAYABLES);
    setLocalScenarios(DEMO_SCENARIOS);
    setPeriod(DEMO_BUSINESS_SETTINGS.reportingPeriod);
    setSelectedTransaction(null);
    setActiveSection('overview');
  }

  async function handleStartBlankWorkspace(businessType: BusinessType, businessName: string) {
    setActionError(null);
    const tpl = BUSINESS_TYPE_TEMPLATES[businessType];
    const cleanName = businessName.trim().slice(0, 140) || `My ${tpl.shortLabel} Business`;
    const newId = user
      ? sanitizeFirestoreId(`biz-${Date.now()}`)
      : sanitizeFirestoreId(`${LOCAL_PREVIEW_ID_PREFIX}${Date.now()}`);
    const blankSettings: BusinessSettings = {
      id: newId,
      name: cleanName,
      businessType,
      currency: 'NGN',
      openingCashBalance: 0,
      reportingPeriod: '30d',
      ownedAccounts: ['Main Bank Account', 'Cash Register'],
      lowCashThreshold: tpl.defaultLowCashThreshold,
      paymentTermsDays: tpl.defaultPaymentTermsDays,
      fiscalYearStartMonth: 1,
      isDemo: false,
    };

    try {
      if (user) {
        await createBusinessWorkspace(user.uid, blankSettings);
        setUserInitiatedDemo(false);
        setActiveCloudBusinessId(newId);
        setWorkspaceMode('cloud');
      } else {
        setWorkspaceMode('local_blank');
        setLocalSettings(blankSettings);
        setLocalTransactions([]);
        setLocalReceivables([]);
        setLocalPayables([]);
        setLocalScenarios([]);
      }
      setPeriod('30d');
      setSelectedTransaction(null);
      setActiveSection('overview');
    } catch (err) {
      const msg = formatFirestoreUserMessage(err);
      setActionError(msg);
      throw new Error(msg);
    }
  }

  async function handleSaveTransaction(tx: TransactionRecord, isNew: boolean) {
    try {
      if (workspaceMode === 'cloud' && user && activeCloudBusinessId) {
        const scopedTx: TransactionRecord = { ...tx, businessId: activeCloudBusinessId };
        await upsertTransactionRecord(activeCloudBusinessId, user.uid, scopedTx, isNew);
        if (selectedTransaction?.id === scopedTx.id) {
          setSelectedTransaction(scopedTx);
        }
      } else {
        const scopedTx: TransactionRecord = { ...tx, businessId: activeSettings.id };
        setLocalTransactions((prev) => {
          if (isNew) return [scopedTx, ...prev];
          return prev.map((item) => (item.id === scopedTx.id ? scopedTx : item));
        });
        if (selectedTransaction?.id === scopedTx.id) {
          setSelectedTransaction(scopedTx);
        }
      }
    } catch (err) {
      const msg = formatFirestoreUserMessage(err);
      setActionError(msg);
      throw new Error(msg);
    }
  }

  async function handleSaveImported(
    records: TransactionRecord[],
    fileRecord: ImportedFileRecord,
    _summary: ImportSummaryResult
  ) {
    try {
      if (workspaceMode === 'cloud' && user && activeCloudBusinessId) {
        const scopedRecords = records.map((r) => ({ ...r, businessId: activeCloudBusinessId }));
        const scopedFileRecord: ImportedFileRecord = {
          ...fileRecord,
          businessId: activeCloudBusinessId,
        };
        await batchSaveTransactions(activeCloudBusinessId, user.uid, scopedRecords);
        await saveImportBatchRecord(activeCloudBusinessId, user.uid, scopedFileRecord);
      } else {
        const scopedRecords = records.map((r) => ({ ...r, businessId: activeSettings.id }));
        const scopedFileRecord: ImportedFileRecord = {
          ...fileRecord,
          businessId: activeSettings.id,
        };
        setLocalTransactions((prev) => [...scopedRecords, ...prev]);
        const nextHistory = saveImportedFileHistory(activeSettings.id, scopedFileRecord);
        setLocalImportedFiles(nextHistory);
      }
    } catch (err) {
      const msg = formatFirestoreUserMessage(err);
      setActionError(msg);
      throw new Error(msg);
    }
  }

  async function handleConfirmReconcileMatch(params: {
    importedTx: TransactionRecord;
    matchedTx: TransactionRecord;
    voidDuplicateTarget: 'none' | 'imported' | 'manual';
  }) {
    const { importedTx, matchedTx, voidDuplicateTarget } = params;
    const voidedDuplicateTxId =
      voidDuplicateTarget === 'imported'
        ? importedTx.id
        : voidDuplicateTarget === 'manual'
          ? matchedTx.id
          : null;

    const updatedImported: TransactionRecord = {
      ...importedTx,
      businessId: activeSettings.id,
      reconciledTransactionId: matchedTx.id,
      status: voidDuplicateTarget === 'imported' ? 'voided' : importedTx.status,
    };
    const updatedMatched: TransactionRecord = {
      ...matchedTx,
      businessId: activeSettings.id,
      reconciledTransactionId: importedTx.id,
      status: voidDuplicateTarget === 'manual' ? 'voided' : matchedTx.status,
    };

    try {
      await handleSaveTransaction(updatedImported, false);
      await handleSaveTransaction(updatedMatched, false);

      const nextRecord: ReconciliationRecord = {
        id: `rec-${importedTx.id}`,
        businessId: activeSettings.id,
        importedTxId: importedTx.id,
        matchedTxId: matchedTx.id,
        status: 'confirmed',
        voidedDuplicateTxId,
        confirmedAt: new Date().toISOString(),
      };

      if (workspaceMode === 'cloud' && user && activeCloudBusinessId) {
        const isNew = !cloudReconciliations.some((r) => r.id === nextRecord.id);
        await upsertReconciliationRecordDoc(activeCloudBusinessId, user.uid, nextRecord, isNew);
      } else {
        const nextList = [
          nextRecord,
          ...localReconciliationRecords.filter((r) => r.importedTxId !== importedTx.id),
        ];
        saveReconciliationRecords(activeSettings.id, nextList);
        setLocalReconciliationRecords(nextList);
      }
    } catch (err) {
      setActionError(formatFirestoreUserMessage(err));
    }
  }

  async function handleDismissReconcileSuggestion(importedTxId: string) {
    const nextRecord: ReconciliationRecord = {
      id: `rec-${importedTxId}`,
      businessId: activeSettings.id,
      importedTxId,
      matchedTxId: null,
      status: 'rejected',
      confirmedAt: new Date().toISOString(),
    };

    try {
      if (workspaceMode === 'cloud' && user && activeCloudBusinessId) {
        const isNew = !cloudReconciliations.some((r) => r.id === nextRecord.id);
        await upsertReconciliationRecordDoc(activeCloudBusinessId, user.uid, nextRecord, isNew);
      } else {
        const nextList = [
          nextRecord,
          ...localReconciliationRecords.filter((r) => r.importedTxId !== importedTxId),
        ];
        saveReconciliationRecords(activeSettings.id, nextList);
        setLocalReconciliationRecords(nextList);
      }
    } catch (err) {
      setActionError(formatFirestoreUserMessage(err));
    }
  }

  async function handleUndoReconciliation(record: ReconciliationRecord) {
    const impTx = activeTransactions.find((t) => t.id === record.importedTxId);
    const manTx = record.matchedTxId
      ? activeTransactions.find((t) => t.id === record.matchedTxId)
      : undefined;

    try {
      if (impTx) {
        await handleSaveTransaction(
          {
            ...impTx,
            reconciledTransactionId: null,
            status: record.voidedDuplicateTxId === impTx.id ? 'valid' : impTx.status,
          },
          false
        );
      }
      if (manTx) {
        await handleSaveTransaction(
          {
            ...manTx,
            reconciledTransactionId: null,
            status: record.voidedDuplicateTxId === manTx.id ? 'valid' : manTx.status,
          },
          false
        );
      }

      if (workspaceMode === 'cloud' && activeCloudBusinessId) {
        await deleteReconciliationRecordDoc(activeCloudBusinessId, record.id);
      } else {
        const nextList = localReconciliationRecords.filter(
          (r) => r.importedTxId !== record.importedTxId
        );
        saveReconciliationRecords(activeSettings.id, nextList);
        setLocalReconciliationRecords(nextList);
      }
    } catch (err) {
      setActionError(formatFirestoreUserMessage(err));
    }
  }

  async function handleDeleteTransaction(txId: string) {
    try {
      if (workspaceMode === 'cloud' && activeCloudBusinessId) {
        await deleteTransactionRecord(activeCloudBusinessId, txId);
      } else {
        setLocalTransactions((prev) => prev.filter((t) => t.id !== txId));
      }
      if (selectedTransaction?.id === txId) {
        setSelectedTransaction(null);
      }
    } catch (err) {
      setActionError(formatFirestoreUserMessage(err));
    }
  }

  async function handleToggleVoidTransaction(tx: TransactionRecord) {
    const nextStatus = tx.status === 'voided' ? 'valid' : 'voided';
    const updated: TransactionRecord = {
      ...tx,
      status: nextStatus,
    };
    try {
      await handleSaveTransaction(updated, false);
    } catch (err) {
      setActionError(formatFirestoreUserMessage(err));
    }
  }

  async function handleRecordReceivablePayment(rec: Receivable, paymentAmount: number) {
    const amtMinor = parseToMinorUnits(rec.amount) ?? 0;
    const paidMinor = parseToMinorUnits(rec.amountPaid) ?? 0;
    const payMinor = Math.min(subMinor(amtMinor, paidMinor), parseToMinorUnits(paymentAmount) ?? 0);
    if (payMinor <= 0) return;

    const newPaidMinor = addMinor(paidMinor, payMinor);
    const updatedRec: Receivable = {
      ...rec,
      businessId: activeSettings.id,
      amountPaid: minorToMajor(newPaidMinor),
      status: newPaidMinor >= amtMinor ? 'paid' : 'partial',
    };

    const paymentDate = activeSettings.isDemo
      ? getReferenceDate(activeTransactions)
      : new Date().toISOString().slice(0, 10);

    const paymentTx: TransactionRecord = {
      id: `tx-rec-${Date.now()}`,
      businessId: activeSettings.id,
      date: paymentDate,
      description: `Invoice settlement received for ${rec.invoiceReference}`,
      amount: minorToMajor(payMinor),
      type: 'income',
      category: 'Credit Invoice Settlement',
      paymentMethod: 'Bank Transfer',
      account: activeSettings.ownedAccounts[0] || 'Main Bank Account',
      reference: rec.invoiceReference,
      counterparty: rec.customerName,
      status: 'valid',
      source: 'manual',
      notes: `Linked payment for receivable ${rec.invoiceReference}`,
      linkedInvoiceId: rec.id,
    };

    try {
      if (workspaceMode === 'cloud' && user && activeCloudBusinessId) {
        await upsertReceivableRecord(activeCloudBusinessId, user.uid, updatedRec, false);
        await upsertTransactionRecord(activeCloudBusinessId, user.uid, paymentTx, true);
      } else {
        setLocalReceivables((prev) => prev.map((r) => (r.id === rec.id ? updatedRec : r)));
        setLocalTransactions((prev) => [paymentTx, ...prev]);
      }
    } catch (err) {
      const msg = formatFirestoreUserMessage(err);
      setActionError(msg);
      throw new Error(msg);
    }
  }

  async function handleRecordPayablePayment(pay: Payable, paymentAmount: number) {
    const amtMinor = parseToMinorUnits(pay.amount) ?? 0;
    const paidMinor = parseToMinorUnits(pay.amountPaid) ?? 0;
    const payMinor = Math.min(subMinor(amtMinor, paidMinor), parseToMinorUnits(paymentAmount) ?? 0);
    if (payMinor <= 0) return;

    const newPaidMinor = addMinor(paidMinor, payMinor);
    const updatedPay: Payable = {
      ...pay,
      businessId: activeSettings.id,
      amountPaid: minorToMajor(newPaidMinor),
      status: newPaidMinor >= amtMinor ? 'paid' : 'partial',
    };

    const paymentDate = activeSettings.isDemo
      ? getReferenceDate(activeTransactions)
      : new Date().toISOString().slice(0, 10);

    const paymentTx: TransactionRecord = {
      id: `tx-pay-${Date.now()}`,
      businessId: activeSettings.id,
      date: paymentDate,
      description: `Supplier bill payment for ${pay.invoiceReference}`,
      amount: minorToMajor(payMinor),
      type: 'expense',
      category: pay.category || 'Inventory & Stock Purchase',
      paymentMethod: 'Bank Transfer',
      account: activeSettings.ownedAccounts[0] || 'Main Bank Account',
      reference: pay.invoiceReference,
      counterparty: pay.supplierName,
      status: 'valid',
      source: 'manual',
      notes: `Linked settlement for payable ${pay.invoiceReference}`,
      linkedInvoiceId: pay.id,
    };

    try {
      if (workspaceMode === 'cloud' && user && activeCloudBusinessId) {
        await upsertPayableRecord(activeCloudBusinessId, user.uid, updatedPay, false);
        await upsertTransactionRecord(activeCloudBusinessId, user.uid, paymentTx, true);
      } else {
        setLocalPayables((prev) => prev.map((p) => (p.id === pay.id ? updatedPay : p)));
        setLocalTransactions((prev) => [paymentTx, ...prev]);
      }
    } catch (err) {
      const msg = formatFirestoreUserMessage(err);
      setActionError(msg);
      throw new Error(msg);
    }
  }

  async function handleSaveConversationalEntry(payload: ConfirmedConversationalSavePayload) {
    try {
      if (payload.kind === 'transaction') {
        const tx: TransactionRecord = {
          ...payload.transaction,
          businessId: activeSettings.id,
        };
        await handleSaveTransaction(tx, true);

        if (payload.linkedInvoiceId) {
          const payMinor = parseToMinorUnits(tx.amount) ?? 0;
          const linkedRec = activeReceivables.find((r) => r.id === payload.linkedInvoiceId);
          if (linkedRec && payMinor > 0) {
            const amtMinor = parseToMinorUnits(linkedRec.amount) ?? 0;
            const paidMinor = parseToMinorUnits(linkedRec.amountPaid) ?? 0;
            const nextPaidMinor = Math.min(amtMinor, addMinor(paidMinor, payMinor));
            const updatedRec: Receivable = {
              ...linkedRec,
              businessId: activeSettings.id,
              amountPaid: minorToMajor(nextPaidMinor),
              status: nextPaidMinor >= amtMinor ? 'paid' : 'partial',
            };
            if (workspaceMode === 'cloud' && user && activeCloudBusinessId) {
              await upsertReceivableRecord(activeCloudBusinessId, user.uid, updatedRec, false);
            } else {
              setLocalReceivables((prev) =>
                prev.map((r) => (r.id === linkedRec.id ? updatedRec : r))
              );
            }
          }

          const linkedPay = activePayables.find((p) => p.id === payload.linkedInvoiceId);
          if (linkedPay && payMinor > 0) {
            const amtMinor = parseToMinorUnits(linkedPay.amount) ?? 0;
            const paidMinor = parseToMinorUnits(linkedPay.amountPaid) ?? 0;
            const nextPaidMinor = Math.min(amtMinor, addMinor(paidMinor, payMinor));
            const updatedPay: Payable = {
              ...linkedPay,
              businessId: activeSettings.id,
              amountPaid: minorToMajor(nextPaidMinor),
              status: nextPaidMinor >= amtMinor ? 'paid' : 'partial',
            };
            if (workspaceMode === 'cloud' && user && activeCloudBusinessId) {
              await upsertPayableRecord(activeCloudBusinessId, user.uid, updatedPay, false);
            } else {
              setLocalPayables((prev) =>
                prev.map((p) => (p.id === linkedPay.id ? updatedPay : p))
              );
            }
          }
        }
        setActiveSection('transactions');
        setSelectedTransaction(tx);
        return;
      }

      if (payload.kind === 'receivable') {
        const rec: Receivable = { ...payload.receivable, businessId: activeSettings.id };
        if (workspaceMode === 'cloud' && user && activeCloudBusinessId) {
          await upsertReceivableRecord(activeCloudBusinessId, user.uid, rec, true);
        } else {
          setLocalReceivables((prev) => [rec, ...prev]);
        }
        setActiveSection('cashflow');
        return;
      }

      if (payload.kind === 'payable') {
        const pay: Payable = { ...payload.payable, businessId: activeSettings.id };
        if (workspaceMode === 'cloud' && user && activeCloudBusinessId) {
          await upsertPayableRecord(activeCloudBusinessId, user.uid, pay, true);
        } else {
          setLocalPayables((prev) => [pay, ...prev]);
        }
        setActiveSection('cashflow');
      }
    } catch (err) {
      const msg = formatFirestoreUserMessage(err);
      setActionError(msg);
      throw new Error(msg);
    }
  }

  async function handleSaveSettings(next: BusinessSettings) {
    try {
      if (workspaceMode === 'cloud' && user && !next.isDemo) {
        await updateBusinessWorkspace(next);
      } else {
        setLocalSettings(next);
      }
      setPeriod(next.reportingPeriod);
    } catch (err) {
      const msg = formatFirestoreUserMessage(err);
      setActionError(msg);
      throw new Error(msg);
    }
  }

  async function handleSaveScenario(scenario: ScenarioConfig) {
    try {
      if (workspaceMode === 'cloud' && user && activeCloudBusinessId) {
        await saveScenarioRecord(activeCloudBusinessId, user.uid, {
          ...scenario,
          businessId: activeCloudBusinessId,
        });
      } else {
        setLocalScenarios((prev) => [{ ...scenario, businessId: activeSettings.id }, ...prev]);
      }
    } catch (err) {
      setActionError(formatFirestoreUserMessage(err));
    }
  }

  async function handleDeleteScenario(scenarioId: string) {
    try {
      if (workspaceMode === 'cloud' && activeCloudBusinessId) {
        await deleteScenarioRecord(activeCloudBusinessId, scenarioId);
      } else {
        setLocalScenarios((prev) => prev.filter((s) => s.id !== scenarioId));
      }
    } catch (err) {
      setActionError(formatFirestoreUserMessage(err));
    }
  }

  const isCloudLoading =
    authInitializing ||
    (workspaceMode === 'cloud' &&
      Boolean(user) &&
      (cloudBusinessesLoading || (Boolean(activeCloudBusinessId) && cloudSubLoading)));

  const isEmptyCloudAccount =
    !authInitializing &&
    workspaceMode === 'cloud' &&
    Boolean(user) &&
    !cloudBusinessesLoading &&
    cloudBusinesses.length === 0 &&
    !cloudError;

  return (
    <div className="min-h-screen bg-[#F7F8F6] text-[#0F1E36] flex">
      <Sidebar
        activeSection={activeSection}
        onSelectSection={setActiveSection}
        isDemoMode={workspaceMode === 'demo'}
        onExploreDemo={handleExploreDemo}
        savedBusinesses={cloudBusinesses}
        activeBusinessId={activeCloudBusinessId}
        onSelectSavedBusiness={(id) => {
          setUserInitiatedDemo(false);
          setActiveCloudBusinessId(id);
          setWorkspaceMode('cloud');
          setSelectedTransaction(null);
        }}
        onCreateNewBusiness={() => setActiveSection('settings')}
        isAuthenticated={Boolean(user)}
        mobileOpen={mobileNavOpen}
        onCloseMobile={() => setMobileNavOpen(false)}
      />

      <div className="flex-1 min-w-0 flex flex-col">
        <TopBar
          settings={activeSettings}
          period={period}
          onChangePeriod={setPeriod}
          alerts={alerts}
          onNavigate={setActiveSection}
          user={user}
          authLoading={authLoading || authInitializing}
          onSignIn={handleSignIn}
          onSignOut={handleSignOut}
          onOpenMobileNav={() => setMobileNavOpen(true)}
          onExploreDemo={handleExploreDemo}
        />

        {/* Demonstration Mode Notice (Strictly Isolated from Registered Accounts) */}
        {activeSettings.isDemo && (
          <div className="bg-amber-50/75 border-b border-amber-200/80 px-4 sm:px-6 lg:px-8 py-2 flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-xs text-amber-950">
            <div>
              <strong className="font-semibold">Demo Workspace:</strong> Viewing fictional NGN
              records for <em>{activeSettings.name}</em>. Demo records never mix with registered
              accounts.
            </div>
            <div className="flex flex-wrap items-center gap-3 shrink-0">
              {user ? (
                cloudBusinesses.length > 0 ? (
                  <button
                    type="button"
                    onClick={() => {
                      setUserInitiatedDemo(false);
                      setActiveCloudBusinessId((prev) => prev || cloudBusinesses[0].id);
                      setWorkspaceMode('cloud');
                      setSelectedTransaction(null);
                    }}
                    className="font-semibold text-[#0F294A] hover:underline whitespace-nowrap"
                  >
                    Switch to Saved Business
                  </button>
                ) : (
                  <button
                    type="button"
                    onClick={() => {
                      setUserInitiatedDemo(false);
                      setWorkspaceMode('cloud');
                    }}
                    className="font-semibold text-[#0F294A] hover:underline whitespace-nowrap"
                  >
                    Create Business Workspace
                  </button>
                )
              ) : (
                <button
                  type="button"
                  onClick={handleSignIn}
                  className="font-semibold text-[#0F294A] hover:underline whitespace-nowrap"
                >
                  Sign In to Save Your Business
                </button>
              )}
              <span className="text-amber-400" aria-hidden="true">
                ·
              </span>
              <button
                type="button"
                onClick={() => setActiveSection('settings')}
                className="font-semibold text-emerald-800 hover:underline whitespace-nowrap"
              >
                Start Clean Workspace
              </button>
            </div>
          </div>
        )}

        {authError && (
          <div className="bg-red-50 border-b border-red-200 px-4 sm:px-6 lg:px-8 py-2 text-xs text-red-800 flex items-center justify-between gap-3">
            <span>{authError}</span>
            <button
              type="button"
              onClick={() => setAuthError(null)}
              className="font-semibold hover:underline shrink-0"
            >
              Dismiss
            </button>
          </div>
        )}

        {cloudError && workspaceMode === 'cloud' && (
          <div className="bg-red-50 border-b border-red-200 px-4 sm:px-6 lg:px-8 py-2.5 text-xs text-red-800 flex flex-col sm:flex-row sm:items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <AlertCircle className="w-4 h-4 text-red-600 shrink-0" />
              <span>{cloudError}</span>
            </div>
            <div className="flex items-center gap-3 shrink-0">
              <button
                type="button"
                onClick={() => {
                  setCloudError(null);
                  setSyncNonce((n) => n + 1);
                }}
                className="inline-flex items-center gap-1 font-semibold text-[#0F294A] hover:underline whitespace-nowrap"
              >
                <RefreshCw className="w-3.5 h-3.5" />
                <span>Retry Sync</span>
              </button>
              <button
                type="button"
                onClick={handleExploreDemo}
                className="font-semibold text-emerald-800 hover:underline whitespace-nowrap"
              >
                Explore Demo Instead
              </button>
            </div>
          </div>
        )}

        {actionError && (
          <div className="bg-red-50 border-b border-red-200 px-4 sm:px-6 lg:px-8 py-2 text-xs text-red-800 flex items-center justify-between gap-3">
            <span>{actionError}</span>
            <button
              type="button"
              onClick={() => setActionError(null)}
              className="font-semibold hover:underline shrink-0"
            >
              Dismiss
            </button>
          </div>
        )}

        <main className="flex-1 p-4 sm:p-6 lg:p-8 max-w-[1380px] w-full mx-auto">
          {isCloudLoading && !cloudError ? (
            <div className="bg-white border border-slate-200/90 shadow-[0_1px_2px_rgba(15,23,42,0.03)] rounded-xl p-10 flex flex-col items-center justify-center text-center space-y-3 max-w-xl mx-auto mt-8">
              <Loader2 className="w-7 h-7 animate-spin text-emerald-700" />
              <h2 className="text-base font-semibold text-[#0F1E36]">
                {authInitializing
                  ? 'Checking session...'
                  : 'Loading your protected business ledger...'}
              </h2>
              <p className="text-xs text-slate-500 max-w-sm leading-relaxed">
                Verifying account ownership and fetching records scoped strictly to your authorized
                business workspace.
              </p>
            </div>
          ) : isEmptyCloudAccount && activeSection !== 'settings' ? (
            <div className="bg-white border border-slate-200/90 shadow-[0_1px_2px_rgba(15,23,42,0.03)] rounded-xl p-6 sm:p-8 max-w-xl mx-auto mt-6 space-y-5">
              <div className="flex items-start gap-3.5 pb-4 border-b border-slate-100">
                <div className="p-2.5 bg-emerald-50 border border-emerald-200/80 rounded-lg text-emerald-700 shrink-0">
                  <Building2 className="w-5 h-5" />
                </div>
                <div>
                  <h1 className="text-lg font-bold text-[#0F1E36]">
                    Set Up Your First Business Workspace
                  </h1>
                  <p className="text-xs text-slate-600 mt-1 leading-relaxed">
                    Your account has no saved businesses yet. Create a clean ledger for your SME to
                    record transactions, import bank statements, and run private AI analysis.
                  </p>
                </div>
              </div>

              <form
                onSubmit={async (e) => {
                  e.preventDefault();
                  const tpl = BUSINESS_TYPE_TEMPLATES[onboardingType];
                  const chosenName =
                    onboardingName.trim() || `My ${tpl.shortLabel} Business`;
                  setCreatingOnboardingBiz(true);
                  try {
                    await handleStartBlankWorkspace(onboardingType, chosenName);
                    setOnboardingName('');
                  } catch {
                    // Handled cleanly via actionError banner
                  } finally {
                    setCreatingOnboardingBiz(false);
                  }
                }}
                className="space-y-4"
              >
                <div>
                  <label
                    htmlFor="onboard-biz-name"
                    className="block text-xs font-medium text-slate-700 mb-1"
                  >
                    Business Name
                  </label>
                  <input
                    id="onboard-biz-name"
                    type="text"
                    required
                    minLength={2}
                    maxLength={140}
                    placeholder="e.g. Kano Star Trading Ltd."
                    value={onboardingName}
                    onChange={(e) => setOnboardingName(e.target.value)}
                    className="w-full px-3 py-2 text-sm border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-emerald-600"
                  />
                </div>

                <div>
                  <label
                    htmlFor="onboard-biz-type"
                    className="block text-xs font-medium text-slate-700 mb-1"
                  >
                    Industry Sector
                  </label>
                  <select
                    id="onboard-biz-type"
                    value={onboardingType}
                    onChange={(e) => setOnboardingType(e.target.value as BusinessType)}
                    className="w-full px-3 py-2 text-sm border border-slate-200 rounded-lg bg-white focus:outline-none focus:ring-2 focus:ring-emerald-600"
                  >
                    {Object.values(BUSINESS_TYPE_TEMPLATES).map((tpl) => (
                      <option key={tpl.id} value={tpl.id}>
                        {tpl.label}
                      </option>
                    ))}
                  </select>
                </div>

                <div className="pt-2 flex flex-col sm:flex-row gap-2.5">
                  <button
                    type="submit"
                    disabled={creatingOnboardingBiz}
                    className="flex-1 px-4 py-2.5 text-xs font-semibold text-white bg-[#0F294A] hover:bg-[#17365E] rounded-lg disabled:opacity-50 whitespace-nowrap"
                  >
                    {creatingOnboardingBiz
                      ? 'Creating Workspace...'
                      : 'Create Clean Business Workspace'}
                  </button>
                  <button
                    type="button"
                    onClick={handleExploreDemo}
                    className="px-4 py-2.5 text-xs font-medium text-slate-700 bg-white border border-slate-200 rounded-lg hover:bg-slate-50 whitespace-nowrap"
                  >
                    Explore Demo Business
                  </button>
                </div>
              </form>
            </div>
          ) : (
            <>
              {activeSection === 'overview' && (
                <OverviewPage
                  settings={activeSettings}
                  transactions={activeTransactions}
                  receivables={activeReceivables}
                  payables={activePayables}
                  period={period}
                  onNavigate={setActiveSection}
                  onSelectTransaction={setSelectedTransaction}
                  onOpenImportModal={() => setImportModalOpen(true)}
                  onOpenConversationalEntry={() => setConversationalModalOpen(true)}
                  onOpenAddModal={() => {
                    setEditingTransaction(null);
                    setFormModalOpen(true);
                  }}
                />
              )}

              {activeSection === 'transactions' && (
                <TransactionsPage
                  settings={activeSettings}
                  transactions={activeTransactions}
                  receivables={activeReceivables}
                  payables={activePayables}
                  period={period}
                  activeTab={transactionsTab}
                  onChangeTab={setTransactionsTab}
                  reconciliationRecords={activeReconciliationRecords}
                  onConfirmReconcileMatch={handleConfirmReconcileMatch}
                  onDismissReconcileSuggestion={handleDismissReconcileSuggestion}
                  onUndoReconciliation={handleUndoReconciliation}
                  selectedTransaction={selectedTransaction}
                  onSelectTransaction={setSelectedTransaction}
                  onOpenAddModal={() => {
                    setEditingTransaction(null);
                    setFormModalOpen(true);
                  }}
                  onOpenEditModal={(tx) => {
                    setEditingTransaction(tx);
                    setFormModalOpen(true);
                  }}
                  onOpenImportModal={() => setImportModalOpen(true)}
                  onOpenConversationalEntry={() => setConversationalModalOpen(true)}
                  onDeleteTransaction={handleDeleteTransaction}
                  onToggleVoidTransaction={handleToggleVoidTransaction}
                />
              )}

              {activeSection === 'analyst' && (
                <AiAnalystPage
                  settings={activeSettings}
                  transactions={activeTransactions}
                  receivables={activeReceivables}
                  payables={activePayables}
                  period={period}
                  onOpenConversationalEntry={(initialText) => {
                    setConversationalInitialStatement(initialText || '');
                    setConversationalModalOpen(true);
                  }}
                />
              )}

              {activeSection === 'cashflow' && (
                <CashFlowPage
                  settings={activeSettings}
                  transactions={activeTransactions}
                  receivables={activeReceivables}
                  payables={activePayables}
                  period={period}
                  assumptions={assumptions}
                  onChangeAssumptions={setAssumptions}
                  onRecordReceivablePayment={handleRecordReceivablePayment}
                  onRecordPayablePayment={handleRecordPayablePayment}
                />
              )}

              {activeSection === 'scenarios' && (
                <ScenariosPage
                  settings={activeSettings}
                  transactions={activeTransactions}
                  receivables={activeReceivables}
                  payables={activePayables}
                  assumptions={assumptions}
                  savedScenarios={activeScenarios}
                  onSaveScenario={handleSaveScenario}
                  onDeleteScenario={handleDeleteScenario}
                />
              )}

              {activeSection === 'reports' && (
                <ReportsPage
                  settings={activeSettings}
                  transactions={activeTransactions}
                  receivables={activeReceivables}
                  payables={activePayables}
                  period={period}
                  onChangePeriod={setPeriod}
                />
              )}

              {activeSection === 'settings' && (
                <SettingsPage
                  settings={activeSettings}
                  isAuthenticated={Boolean(user)}
                  onSaveSettings={handleSaveSettings}
                  onResetDemo={handleExploreDemo}
                  onStartBlankWorkspace={handleStartBlankWorkspace}
                />
              )}
            </>
          )}
        </main>
      </div>

      {formModalOpen && (
        <TransactionFormModal
          settings={activeSettings}
          initialTransaction={editingTransaction}
          onClose={() => {
            setFormModalOpen(false);
            setEditingTransaction(null);
          }}
          onSave={handleSaveTransaction}
        />
      )}

      {importModalOpen && (
        <ImportModal
          settings={activeSettings}
          transactions={activeTransactions}
          importedFiles={activeImportedFiles}
          onClose={() => setImportModalOpen(false)}
          onSaveImported={handleSaveImported}
          onOpenReconciliation={() => {
            setActiveSection('transactions');
            setTransactionsTab('reconciliation');
          }}
        />
      )}

      {conversationalModalOpen && (
        <ConversationalEntryModal
          settings={activeSettings}
          transactions={activeTransactions}
          receivables={activeReceivables}
          payables={activePayables}
          initialStatement={conversationalInitialStatement}
          onClose={() => {
            setConversationalModalOpen(false);
            setConversationalInitialStatement('');
          }}
          onConfirmSave={handleSaveConversationalEntry}
          onOpenScenarios={() => setActiveSection('scenarios')}
        />
      )}
    </div>
  );
}

export default function App() {
  return (
    <ErrorBoundary>
      <CashLensApp />
    </ErrorBoundary>
  );
}
