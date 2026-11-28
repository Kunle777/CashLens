import { useEffect, useMemo, useRef, useState } from 'react';
import type { User } from 'firebase/auth';
import { AlertCircle, AlertTriangle, Building2, Loader2, RefreshCw } from 'lucide-react';
import { AiAnalystPage } from './components/AiAnalystPage';
import { CashFlowPage } from './components/CashFlowPage';
import {
  ConversationalEntryModal,
  type ConfirmedConversationalSavePayload,
} from './components/ConversationalEntryModal';
import { CreditRecordModal } from './components/CreditRecordModal';
import { ErrorBoundary } from './components/ErrorBoundary';
import { ImportModal } from './components/ImportModal';
import { LandingPage } from './components/LandingPage';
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
  deleteTransactionWithLinkedInvoiceAtomic,
  formatAuthErrorMessage,
  formatFirestoreUserMessage,
  recordPayableSettlementAtomic,
  recordReceivableSettlementAtomic,
  sanitizeFirestoreId,
  saveConversationalLinkedTransactionAtomic,
  saveImportBatchRecord,
  saveScenarioRecord,
  saveTransactionWithLinkedInvoiceAtomic,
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
  generateFinancialAlerts,
  getReferenceDate,
} from './lib/finance';
import {
  isValidLocalBlankBusiness,
  loadLocalBlankWorkspace,
  saveLocalBlankWorkspace,
  setLocalWorkspaceActiveMode,
  type PersistedLocalWorkspace,
} from './lib/localWorkspaceStorage';
import {
  parseAppRoute,
  resolveInitialRouteState,
  routeToPath,
  shouldRedirectUnauthenticatedWorkspace,
  type AppRoute,
} from './lib/routing';
import {
  createSettlementTransactionId,
  executeAtomicConversationalLinkedSave,
  executeAtomicPayableSettlement,
  executeAtomicReceivableSettlement,
  executeAtomicTransactionWithInvoiceSync,
  type AtomicSettlementStore,
  type SettlementInput,
} from './lib/settlement';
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
  // Restore any saved local_blank browser workspace before resolving initial route
  const [initialLocalSnapshot] = useState<PersistedLocalWorkspace | null>(() =>
    loadLocalBlankWorkspace()
  );
  const [initialRouteResolution] = useState(() =>
    resolveInitialRouteState(
      typeof window !== 'undefined' ? window.location.pathname : '/',
      initialLocalSnapshot
    )
  );

  const [currentRoute, setCurrentRoute] = useState<AppRoute>(initialRouteResolution.route);
  const currentRouteRef = useRef<AppRoute>(initialRouteResolution.route);

  const [user, setUser] = useState<User | null>(null);
  const [authInitializing, setAuthInitializing] = useState(true);
  const [authLoading, setAuthLoading] = useState(false);
  const [authError, setAuthError] = useState<string | null>(null);
  const [userInitiatedDemo, setUserInitiatedDemo] = useState(
    initialRouteResolution.userInitiatedDemo
  );

  const [activeSection, setActiveSection] = useState<NavSection>('overview');
  const [mobileNavOpen, setMobileNavOpen] = useState(false);

  const [savedLocalSnapshot, setSavedLocalSnapshot] = useState<PersistedLocalWorkspace | null>(
    initialLocalSnapshot
  );
  const [localStorageWarning, setLocalStorageWarning] = useState<string | null>(null);
  const userExplicitModeRef = useRef<'demo' | 'local_blank' | null>(
    initialRouteResolution.explicitMode
  );
  const authInFlightRef = useRef(false);
  const inFlightSettlementIdsRef = useRef<Set<string>>(new Set());

  // Mode: 'demo' shows isolated fictional Nigerian wholesale dataset;
  // 'cloud' binds strictly to the signed-in user's Firestore business;
  // 'local_blank' supports testing a persistent local browser workspace without login.
  const [workspaceMode, setWorkspaceMode] = useState<'demo' | 'cloud' | 'local_blank'>(
    initialRouteResolution.workspaceMode
  );

  const initialUsesLocalBlank = initialRouteResolution.workspaceMode === 'local_blank';

  // Local / Demo State
  const [localSettings, setLocalSettings] = useState<BusinessSettings>(() =>
    initialUsesLocalBlank && initialLocalSnapshot
      ? initialLocalSnapshot.business
      : DEMO_BUSINESS_SETTINGS
  );
  const [localTransactions, setLocalTransactions] = useState<TransactionRecord[]>(() =>
    initialUsesLocalBlank && initialLocalSnapshot
      ? initialLocalSnapshot.transactions
      : DEMO_TRANSACTIONS
  );
  const [localReceivables, setLocalReceivables] = useState<Receivable[]>(() =>
    initialUsesLocalBlank && initialLocalSnapshot
      ? initialLocalSnapshot.receivables
      : DEMO_RECEIVABLES
  );
  const [localPayables, setLocalPayables] = useState<Payable[]>(() =>
    initialUsesLocalBlank && initialLocalSnapshot
      ? initialLocalSnapshot.payables
      : DEMO_PAYABLES
  );
  const [localScenarios, setLocalScenarios] = useState<ScenarioConfig[]>(() =>
    initialUsesLocalBlank && initialLocalSnapshot
      ? initialLocalSnapshot.scenarios
      : DEMO_SCENARIOS
  );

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

  const localTransactionsRef = useRef<TransactionRecord[]>(localTransactions);
  const localReceivablesRef = useRef<Receivable[]>(localReceivables);
  const localPayablesRef = useRef<Payable[]>(localPayables);
  localTransactionsRef.current = localTransactions;
  localReceivablesRef.current = localReceivables;
  localPayablesRef.current = localPayables;
  const localMutationQueueRef = useRef<Promise<unknown>>(Promise.resolve());

  // Onboarding form state for empty signed-in cloud account
  const [onboardingName, setOnboardingName] = useState('');
  const [onboardingType, setOnboardingType] = useState<BusinessType>('wholesale_distribution');
  const [onboardingOpeningBalance, setOnboardingOpeningBalance] = useState('0');
  const [creatingOnboardingBiz, setCreatingOnboardingBiz] = useState(false);

  const [period, setPeriod] = useState<ReportingPeriod>(() =>
    initialUsesLocalBlank && initialLocalSnapshot
      ? initialLocalSnapshot.period
      : '30d'
  );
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
  const [creditModalState, setCreditModalState] = useState<{
    kind: 'receivable' | 'payable';
    initialReceivable?: Receivable | null;
    initialPayable?: Payable | null;
  } | null>(null);
  const [importModalOpen, setImportModalOpen] = useState(false);
  const [conversationalModalOpen, setConversationalModalOpen] = useState(false);
  const [conversationalInitialStatement, setConversationalInitialStatement] = useState<string>('');
  const [localImportedFiles, setLocalImportedFiles] = useState<ImportedFileRecord[]>([]);
  const [localReconciliationRecords, setLocalReconciliationRecords] = useState<ReconciliationRecord[]>([]);

  function navigateToRoute(nextRoute: AppRoute, options?: { replace?: boolean }) {
    currentRouteRef.current = nextRoute;
    setCurrentRoute(nextRoute);
    if (typeof window !== 'undefined') {
      const targetPath = routeToPath(nextRoute);
      if (window.location.pathname !== targetPath) {
        if (options?.replace) {
          window.history.replaceState({}, '', targetPath);
        } else {
          window.history.pushState({}, '', targetPath);
        }
      }
    }
  }

  // Sync browser Back/Forward history navigation
  useEffect(() => {
    if (typeof window === 'undefined') return;
    function handlePopState() {
      const nextRoute = parseAppRoute(window.location.pathname);
      currentRouteRef.current = nextRoute;
      setCurrentRoute(nextRoute);
      setAuthError(null);
      setActionError(null);
      if (nextRoute === 'demo') {
        userExplicitModeRef.current = 'demo';
        setUserInitiatedDemo(true);
        setWorkspaceMode('demo');
        setLocalSettings(DEMO_BUSINESS_SETTINGS);
        setLocalTransactions(DEMO_TRANSACTIONS);
        setLocalReceivables(DEMO_RECEIVABLES);
        setLocalPayables(DEMO_PAYABLES);
        setLocalScenarios(DEMO_SCENARIOS);
        setPeriod(DEMO_BUSINESS_SETTINGS.reportingPeriod);
      } else if (nextRoute === 'workspace') {
        const persisted = loadLocalBlankWorkspace();
        if (user) {
          userExplicitModeRef.current = null;
          setUserInitiatedDemo(false);
          setWorkspaceMode('cloud');
        } else if (persisted?.activeWorkspaceMode === 'local_blank') {
          userExplicitModeRef.current = 'local_blank';
          setUserInitiatedDemo(false);
          setWorkspaceMode('local_blank');
          setLocalSettings(persisted.business);
          setLocalTransactions(persisted.transactions);
          setLocalReceivables(persisted.receivables);
          setLocalPayables(persisted.payables);
          setLocalScenarios(persisted.scenarios);
          setPeriod(persisted.period);
        } else {
          navigateToRoute('landing', { replace: true });
        }
      }
    }
    window.addEventListener('popstate', handlePopState);
    return () => window.removeEventListener('popstate', handlePopState);
  }, [user]);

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
      } else if (
        currentRouteRef.current === 'workspace' &&
        !userInitiatedDemo &&
        userExplicitModeRef.current === null
      ) {
        setWorkspaceMode('cloud');
      }
    });
    return unsub;
  }, [userInitiatedDemo]);

  // Protect `/app` route against unauthenticated access (unless an explicit local_blank workspace is active)
  useEffect(() => {
    if (
      shouldRedirectUnauthenticatedWorkspace({
        route: currentRoute,
        authInitializing,
        isAuthenticated: Boolean(user),
        workspaceMode,
      })
    ) {
      navigateToRoute('landing', { replace: true });
    }
  }, [currentRoute, authInitializing, user, workspaceMode]);

  // Persist local_blank workspace continuously to browser localStorage
  useEffect(() => {
    if (workspaceMode !== 'local_blank' || !isValidLocalBlankBusiness(localSettings)) {
      return;
    }
    const result = saveLocalBlankWorkspace({
      activeWorkspaceMode: 'local_blank',
      business: localSettings,
      period,
      transactions: localTransactions,
      receivables: localReceivables,
      payables: localPayables,
      scenarios: localScenarios,
    });
    if (!result.saved) {
      setLocalStorageWarning(
        result.error ||
          'Browser storage is unavailable; records in this local workspace cannot persist across reloads.'
      );
    } else {
      setLocalStorageWarning(null);
      setSavedLocalSnapshot(loadLocalBlankWorkspace());
    }
  }, [
    workspaceMode,
    localSettings,
    period,
    localTransactions,
    localReceivables,
    localPayables,
    localScenarios,
  ]);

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
    if (authInFlightRef.current) return;
    authInFlightRef.current = true;
    setAuthLoading(true);
    setAuthError(null);
    setActionError(null);
    try {
      await signInWithGoogle();
      setLocalWorkspaceActiveMode('demo');
      setSavedLocalSnapshot(loadLocalBlankWorkspace());
      userExplicitModeRef.current = null;
      setUserInitiatedDemo(false);
      setWorkspaceMode('cloud');
      setSelectedTransaction(null);
      setActiveSection('overview');
      navigateToRoute('workspace');
    } catch (err) {
      const hostname = typeof window !== 'undefined' ? window.location.hostname : undefined;
      setAuthError(formatAuthErrorMessage(err, hostname));
    } finally {
      authInFlightRef.current = false;
      setAuthLoading(false);
    }
  }

  function handleOpenCloudWorkspace() {
    if (!user) {
      void handleSignIn();
      return;
    }
    setAuthError(null);
    setActionError(null);
    setCloudError(null);
    setLocalWorkspaceActiveMode('demo');
    setSavedLocalSnapshot(loadLocalBlankWorkspace());
    userExplicitModeRef.current = null;
    setUserInitiatedDemo(false);
    setWorkspaceMode('cloud');
    setSelectedTransaction(null);
    setActiveSection('overview');
    navigateToRoute('workspace');
  }

  function handleGoToLanding() {
    setAuthError(null);
    setActionError(null);
    navigateToRoute('landing');
  }

  async function handleSignOut() {
    setAuthError(null);
    setActionError(null);
    setCloudError(null);
    await signOutUser();
    userExplicitModeRef.current = null;
    setUserInitiatedDemo(false);
    setCloudBusinesses([]);
    setActiveCloudBusinessId('');
    setCloudTransactions([]);
    setCloudReceivables([]);
    setCloudPayables([]);
    setCloudScenarios([]);
    setCloudImportBatches([]);
    setCloudReconciliations([]);

    const persistedLocal = loadLocalBlankWorkspace();
    setSavedLocalSnapshot(persistedLocal);
    setWorkspaceMode('demo');
    setLocalSettings(DEMO_BUSINESS_SETTINGS);
    setLocalTransactions(DEMO_TRANSACTIONS);
    setLocalReceivables(DEMO_RECEIVABLES);
    setLocalPayables(DEMO_PAYABLES);
    setLocalScenarios(DEMO_SCENARIOS);
    setPeriod(DEMO_BUSINESS_SETTINGS.reportingPeriod);
    setSelectedTransaction(null);
    setActiveSection('overview');
    navigateToRoute('landing');
  }

  function handleExploreDemo() {
    setAuthError(null);
    setActionError(null);
    setCloudError(null);
    // Preserve any existing local_blank browser workspace before switching to demo view
    if (workspaceMode === 'local_blank' && isValidLocalBlankBusiness(localSettings)) {
      saveLocalBlankWorkspace({
        activeWorkspaceMode: 'demo',
        business: localSettings,
        period,
        transactions: localTransactions,
        receivables: localReceivables,
        payables: localPayables,
        scenarios: localScenarios,
      });
    } else {
      setLocalWorkspaceActiveMode('demo');
    }
    setSavedLocalSnapshot(loadLocalBlankWorkspace());

    userExplicitModeRef.current = 'demo';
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
    navigateToRoute('demo');
  }

  function handleResumeLocalWorkspace() {
    const persisted = loadLocalBlankWorkspace();
    if (!persisted) return;
    setAuthError(null);
    setActionError(null);
    setCloudError(null);
    setLocalWorkspaceActiveMode('local_blank');
    setSavedLocalSnapshot(loadLocalBlankWorkspace());
    userExplicitModeRef.current = 'local_blank';
    setUserInitiatedDemo(false);
    setWorkspaceMode('local_blank');
    setLocalSettings(persisted.business);
    setLocalTransactions(persisted.transactions);
    setLocalReceivables(persisted.receivables);
    setLocalPayables(persisted.payables);
    setLocalScenarios(persisted.scenarios);
    setPeriod(persisted.period);
    setSelectedTransaction(null);
    setActiveSection('overview');
    navigateToRoute('workspace');
  }

  async function handleStartBlankWorkspace(
    businessType: BusinessType,
    businessName: string,
    openingCashBalance = 0
  ) {
    setActionError(null);
    if (!Number.isFinite(openingCashBalance) || openingCashBalance < 0) {
      const msg = 'Opening cash balance must be zero or positive.';
      setActionError(msg);
      throw new Error(msg);
    }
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
      openingCashBalance,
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
        userExplicitModeRef.current = null;
        setUserInitiatedDemo(false);
        setActiveCloudBusinessId(newId);
        setWorkspaceMode('cloud');
      } else {
        userExplicitModeRef.current = 'local_blank';
        setUserInitiatedDemo(false);
        setWorkspaceMode('local_blank');
        setLocalSettings(blankSettings);
        setLocalTransactions([]);
        setLocalReceivables([]);
        setLocalPayables([]);
        setLocalScenarios([]);
        const saveRes = saveLocalBlankWorkspace({
          activeWorkspaceMode: 'local_blank',
          business: blankSettings,
          period: '30d',
          transactions: [],
          receivables: [],
          payables: [],
          scenarios: [],
        });
        setSavedLocalSnapshot(loadLocalBlankWorkspace());
        if (!saveRes.saved) {
          setLocalStorageWarning(
            saveRes.error ||
              'Browser storage is unavailable; records in this local workspace cannot persist across reloads.'
          );
        } else {
          setLocalStorageWarning(null);
        }
      }
      setPeriod('30d');
      setSelectedTransaction(null);
      setActiveSection('overview');
      navigateToRoute('workspace');
    } catch (err) {
      const msg = formatFirestoreUserMessage(err);
      setActionError(msg);
      throw new Error(msg);
    }
  }

  function runLocalAtomicOperation<T>(
    operation: (ctx: {
      store: AtomicSettlementStore;
      transactions: TransactionRecord[];
      receivables: Receivable[];
      payables: Payable[];
    }) => Promise<T>
  ): Promise<T> {
    const run = async (): Promise<T> => {
      let draftTransactions = [...localTransactionsRef.current];
      let draftReceivables = [...localReceivablesRef.current];
      let draftPayables = [...localPayablesRef.current];

      const store: AtomicSettlementStore = {
        async getReceivable(receivableId) {
          return draftReceivables.find((r) => r.id === receivableId) ?? null;
        },
        async updateReceivable(rec) {
          draftReceivables = draftReceivables.map((r) => (r.id === rec.id ? rec : r));
        },
        async getPayable(payableId) {
          return draftPayables.find((p) => p.id === payableId) ?? null;
        },
        async updatePayable(pay) {
          draftPayables = draftPayables.map((p) => (p.id === pay.id ? pay : p));
        },
        async getTransaction(txId) {
          return draftTransactions.find((t) => t.id === txId) ?? null;
        },
        async createTransaction(tx) {
          draftTransactions = [tx, ...draftTransactions];
        },
        async updateTransaction(tx) {
          draftTransactions = draftTransactions.map((t) => (t.id === tx.id ? tx : t));
        },
        async deleteTransaction(txId) {
          draftTransactions = draftTransactions.filter((t) => t.id !== txId);
        },
      };

      const result = await operation({
        store,
        transactions: draftTransactions,
        receivables: draftReceivables,
        payables: draftPayables,
      });

      // Commit staged snapshots together only after atomic operation succeeds
      localTransactionsRef.current = draftTransactions;
      localReceivablesRef.current = draftReceivables;
      localPayablesRef.current = draftPayables;
      setLocalTransactions(draftTransactions);
      setLocalReceivables(draftReceivables);
      setLocalPayables(draftPayables);
      return result;
    };

    const next = localMutationQueueRef.current.then(run, run);
    localMutationQueueRef.current = next.catch(() => undefined);
    return next;
  }

  async function handleSaveTransaction(tx: TransactionRecord, isNew: boolean) {
    try {
      const prevTx = !isNew
        ? activeTransactions.find((item) => item.id === tx.id) ?? null
        : null;
      const needsInvoiceSync = Boolean(prevTx?.linkedInvoiceId || tx.linkedInvoiceId);

      if (workspaceMode === 'cloud' && user && activeCloudBusinessId) {
        const scopedTx: TransactionRecord = { ...tx, businessId: activeCloudBusinessId };
        if (needsInvoiceSync) {
          await saveTransactionWithLinkedInvoiceAtomic({
            businessId: activeCloudBusinessId,
            uid: user.uid,
            tx: scopedTx,
            isNew,
            referenceToday: getReferenceDate(activeTransactions),
            fallbackLinkedIds: prevTx?.linkedInvoiceId ? [prevTx.linkedInvoiceId] : undefined,
          });
        } else {
          await upsertTransactionRecord(activeCloudBusinessId, user.uid, scopedTx, isNew);
        }
        if (selectedTransaction?.id === scopedTx.id) {
          setSelectedTransaction(scopedTx);
        }
      } else {
        const scopedTx: TransactionRecord = { ...tx, businessId: activeSettings.id };
        if (needsInvoiceSync) {
          await runLocalAtomicOperation(({ store, transactions }) =>
            executeAtomicTransactionWithInvoiceSync({
              store,
              mode: isNew ? 'create' : 'update',
              txId: scopedTx.id,
              nextTx: scopedTx,
              businessId: activeSettings.id,
              referenceToday: getReferenceDate(transactions),
              fallbackLinkedIds: prevTx?.linkedInvoiceId ? [prevTx.linkedInvoiceId] : undefined,
            })
          );
        } else {
          setLocalTransactions((prev) => {
            const next = isNew
              ? [scopedTx, ...prev]
              : prev.map((item) => (item.id === scopedTx.id ? scopedTx : item));
            localTransactionsRef.current = next;
            return next;
          });
        }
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
      const prevTx = activeTransactions.find((t) => t.id === txId) ?? null;
      if (workspaceMode === 'cloud' && user && activeCloudBusinessId) {
        if (prevTx?.linkedInvoiceId) {
          await deleteTransactionWithLinkedInvoiceAtomic({
            businessId: activeCloudBusinessId,
            uid: user.uid,
            txId,
            referenceToday: getReferenceDate(activeTransactions),
            fallbackLinkedIds: [prevTx.linkedInvoiceId],
          });
        } else {
          await deleteTransactionRecord(activeCloudBusinessId, txId);
        }
      } else {
        if (prevTx?.linkedInvoiceId) {
          await runLocalAtomicOperation(({ store, transactions }) =>
            executeAtomicTransactionWithInvoiceSync({
              store,
              mode: 'delete',
              txId,
              nextTx: null,
              businessId: activeSettings.id,
              referenceToday: getReferenceDate(transactions),
              fallbackLinkedIds: [prevTx.linkedInvoiceId!],
            })
          );
        } else {
          setLocalTransactions((prev) => {
            const next = prev.filter((t) => t.id !== txId);
            localTransactionsRef.current = next;
            return next;
          });
        }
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

  async function handleSaveReceivable(rec: Receivable, isNew: boolean) {
    try {
      if (workspaceMode === 'cloud' && user && activeCloudBusinessId) {
        const scopedRec: Receivable = { ...rec, businessId: activeCloudBusinessId };
        await upsertReceivableRecord(activeCloudBusinessId, user.uid, scopedRec, isNew);
      } else {
        const scopedRec: Receivable = { ...rec, businessId: activeSettings.id };
        setLocalReceivables((prev) =>
          isNew ? [scopedRec, ...prev] : prev.map((item) => (item.id === scopedRec.id ? scopedRec : item))
        );
      }
    } catch (err) {
      const msg = formatFirestoreUserMessage(err);
      setActionError(msg);
      throw new Error(msg);
    }
  }

  async function handleSavePayable(pay: Payable, isNew: boolean) {
    try {
      if (workspaceMode === 'cloud' && user && activeCloudBusinessId) {
        const scopedPay: Payable = { ...pay, businessId: activeCloudBusinessId };
        await upsertPayableRecord(activeCloudBusinessId, user.uid, scopedPay, isNew);
      } else {
        const scopedPay: Payable = { ...pay, businessId: activeSettings.id };
        setLocalPayables((prev) =>
          isNew ? [scopedPay, ...prev] : prev.map((item) => (item.id === scopedPay.id ? scopedPay : item))
        );
      }
    } catch (err) {
      const msg = formatFirestoreUserMessage(err);
      setActionError(msg);
      throw new Error(msg);
    }
  }

  async function handleRecordReceivablePayment(rec: Receivable, input: SettlementInput) {
    if (inFlightSettlementIdsRef.current.has(rec.id)) {
      const msg = 'A settlement for this customer invoice is already being recorded.';
      setActionError(msg);
      throw new Error(msg);
    }

    const txId = createSettlementTransactionId('tx-rec');
    inFlightSettlementIdsRef.current.add(rec.id);
    try {
      if (workspaceMode === 'cloud' && user && activeCloudBusinessId) {
        await recordReceivableSettlementAtomic({
          businessId: activeCloudBusinessId,
          uid: user.uid,
          receivableId: rec.id,
          ownedAccounts: activeSettings.ownedAccounts,
          input,
          existingTransactions: activeTransactions,
          transactionId: txId,
        });
      } else {
        await runLocalAtomicOperation(({ store, transactions }) =>
          executeAtomicReceivableSettlement({
            store,
            receivableId: rec.id,
            businessId: activeSettings.id,
            ownedAccounts: activeSettings.ownedAccounts,
            input,
            existingTransactions: transactions,
            transactionId: txId,
          })
        );
      }
    } catch (err) {
      const msg = formatFirestoreUserMessage(err);
      setActionError(msg);
      throw new Error(msg);
    } finally {
      inFlightSettlementIdsRef.current.delete(rec.id);
    }
  }

  async function handleRecordPayablePayment(pay: Payable, input: SettlementInput) {
    if (inFlightSettlementIdsRef.current.has(pay.id)) {
      const msg = 'A settlement for this supplier bill is already being recorded.';
      setActionError(msg);
      throw new Error(msg);
    }

    const txId = createSettlementTransactionId('tx-pay');
    inFlightSettlementIdsRef.current.add(pay.id);
    try {
      if (workspaceMode === 'cloud' && user && activeCloudBusinessId) {
        await recordPayableSettlementAtomic({
          businessId: activeCloudBusinessId,
          uid: user.uid,
          payableId: pay.id,
          ownedAccounts: activeSettings.ownedAccounts,
          input,
          existingTransactions: activeTransactions,
          transactionId: txId,
        });
      } else {
        await runLocalAtomicOperation(({ store, transactions }) =>
          executeAtomicPayableSettlement({
            store,
            payableId: pay.id,
            businessId: activeSettings.id,
            ownedAccounts: activeSettings.ownedAccounts,
            input,
            existingTransactions: transactions,
            transactionId: txId,
          })
        );
      }
    } catch (err) {
      const msg = formatFirestoreUserMessage(err);
      setActionError(msg);
      throw new Error(msg);
    } finally {
      inFlightSettlementIdsRef.current.delete(pay.id);
    }
  }

  async function handleSaveConversationalEntry(payload: ConfirmedConversationalSavePayload) {
    try {
      if (payload.kind === 'transaction') {
        const tx: TransactionRecord = {
          ...payload.transaction,
          businessId: activeSettings.id,
          linkedInvoiceId: payload.linkedInvoiceId || payload.transaction.linkedInvoiceId || null,
        };

        if (payload.linkedInvoiceId) {
          if (workspaceMode === 'cloud' && user && activeCloudBusinessId) {
            await saveConversationalLinkedTransactionAtomic({
              businessId: activeCloudBusinessId,
              uid: user.uid,
              transaction: tx,
              linkedInvoiceId: payload.linkedInvoiceId,
            });
          } else {
            await runLocalAtomicOperation(({ store }) =>
              executeAtomicConversationalLinkedSave({
                store,
                businessId: activeSettings.id,
                transaction: tx,
                linkedInvoiceId: payload.linkedInvoiceId!,
              })
            );
          }
        } else {
          await handleSaveTransaction(tx, true);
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
          setLocalReceivables((prev) => {
            const next = [rec, ...prev];
            localReceivablesRef.current = next;
            return next;
          });
        }
        setActiveSection('cashflow');
        return;
      }

      if (payload.kind === 'payable') {
        const pay: Payable = { ...payload.payable, businessId: activeSettings.id };
        if (workspaceMode === 'cloud' && user && activeCloudBusinessId) {
          await upsertPayableRecord(activeCloudBusinessId, user.uid, pay, true);
        } else {
          setLocalPayables((prev) => {
            const next = [pay, ...prev];
            localPayablesRef.current = next;
            return next;
          });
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

  if (currentRoute === 'landing') {
    return (
      <LandingPage
        user={user}
        authInitializing={authInitializing}
        authLoading={authLoading}
        authError={authError}
        hasSavedLocalWorkspace={Boolean(savedLocalSnapshot)}
        savedLocalBusinessName={savedLocalSnapshot?.business.name}
        onExploreDemo={handleExploreDemo}
        onContinueWithGoogle={handleSignIn}
        onOpenCloudWorkspace={handleOpenCloudWorkspace}
        onResumeLocalWorkspace={handleResumeLocalWorkspace}
        onSignOut={handleSignOut}
        onDismissAuthError={() => setAuthError(null)}
      />
    );
  }

  return (
    <div className="min-h-screen bg-[#F7F8F6] text-[#0F1E36] flex">
      <Sidebar
        activeSection={activeSection}
        onSelectSection={setActiveSection}
        isDemoMode={workspaceMode === 'demo'}
        workspaceMode={workspaceMode}
        hasSavedLocalWorkspace={Boolean(savedLocalSnapshot)}
        savedLocalBusinessName={savedLocalSnapshot?.business.name}
        onResumeLocalWorkspace={handleResumeLocalWorkspace}
        onExploreDemo={handleExploreDemo}
        savedBusinesses={cloudBusinesses}
        activeBusinessId={activeCloudBusinessId}
        onSelectSavedBusiness={(id) => {
          userExplicitModeRef.current = null;
          setUserInitiatedDemo(false);
          setActiveCloudBusinessId(id);
          setWorkspaceMode('cloud');
          setSelectedTransaction(null);
          navigateToRoute('workspace');
        }}
        onCreateNewBusiness={() => setActiveSection('settings')}
        onGoToLanding={handleGoToLanding}
        isAuthenticated={Boolean(user)}
        mobileOpen={mobileNavOpen}
        onCloseMobile={() => setMobileNavOpen(false)}
      />

      <div className="flex-1 min-w-0 flex flex-col">
        <TopBar
          settings={activeSettings}
          workspaceMode={workspaceMode}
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
              or local accounts.
            </div>
            <div className="flex flex-wrap items-center gap-3 shrink-0">
              {savedLocalSnapshot && (
                <>
                  <button
                    type="button"
                    onClick={handleResumeLocalWorkspace}
                    className="font-semibold text-amber-900 hover:underline whitespace-nowrap"
                  >
                    Resume Local Workspace ({savedLocalSnapshot.business.name})
                  </button>
                  <span className="text-amber-400" aria-hidden="true">
                    ·
                  </span>
                </>
              )}
              {user ? (
                cloudBusinesses.length > 0 ? (
                  <button
                    type="button"
                    onClick={() => {
                      userExplicitModeRef.current = null;
                      setUserInitiatedDemo(false);
                      setActiveCloudBusinessId((prev) => prev || cloudBusinesses[0].id);
                      setWorkspaceMode('cloud');
                      setSelectedTransaction(null);
                      navigateToRoute('workspace');
                    }}
                    className="font-semibold text-[#0F294A] hover:underline whitespace-nowrap"
                  >
                    Switch to Saved Business
                  </button>
                ) : (
                  <button
                    type="button"
                    onClick={() => {
                      userExplicitModeRef.current = null;
                      setUserInitiatedDemo(false);
                      setWorkspaceMode('cloud');
                      navigateToRoute('workspace');
                    }}
                    className="font-semibold text-[#0F294A] hover:underline whitespace-nowrap"
                  >
                    Create Business Workspace
                  </button>
                )
              ) : (
                <button
                  type="button"
                  disabled={authLoading || authInitializing}
                  onClick={handleSignIn}
                  className="font-semibold text-[#0F294A] hover:underline whitespace-nowrap disabled:opacity-50"
                >
                  Continue with Google to Save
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

        {/* Persistent Local Browser Workspace Warning */}
        {workspaceMode === 'local_blank' && !activeSettings.isDemo && (
          <div className="bg-amber-50 border-b border-amber-300 px-4 sm:px-6 lg:px-8 py-2.5 flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-xs text-amber-950">
            <div className="flex items-start sm:items-center gap-2">
              <AlertTriangle className="w-4 h-4 text-amber-700 shrink-0 mt-0.5 sm:mt-0" />
              <div>
                <strong className="font-semibold">
                  Local Browser Workspace (Not Cloud Backed Up):
                </strong>{' '}
                Records for <em>{activeSettings.name}</em> are saved only in this browser.
                {localStorageWarning
                  ? ` ${localStorageWarning}`
                  : ' Clearing site data or switching devices will lose access unless you sign in for cloud backup.'}
              </div>
            </div>
            <div className="flex flex-wrap items-center gap-3 shrink-0 pl-6 sm:pl-0">
              {!user && (
                <button
                  type="button"
                  onClick={handleSignIn}
                  className="font-semibold text-[#0F294A] hover:underline whitespace-nowrap"
                >
                  Sign In for Cloud Backup
                </button>
              )}
              <button
                type="button"
                onClick={handleExploreDemo}
                className="font-semibold text-emerald-800 hover:underline whitespace-nowrap"
              >
                Explore Demo Business
              </button>
            </div>
          </div>
        )}

        {authError && (
          <div
            role="alert"
            className="bg-red-50 border-b border-red-200 px-4 sm:px-6 lg:px-8 py-2.5 text-xs text-red-900 flex flex-col sm:flex-row sm:items-center justify-between gap-2"
          >
            <div className="flex items-start sm:items-center gap-2">
              <AlertCircle className="w-4 h-4 text-red-700 shrink-0 mt-0.5 sm:mt-0" />
              <span>{authError}</span>
            </div>
            <div className="flex items-center gap-3 shrink-0 pl-6 sm:pl-0">
              <button
                type="button"
                disabled={authLoading || authInitializing}
                onClick={handleSignIn}
                className="font-semibold text-[#0F294A] hover:underline shrink-0 disabled:opacity-50"
              >
                Retry Google Sign-In
              </button>
              <button
                type="button"
                onClick={() => setAuthError(null)}
                className="font-semibold text-red-800 hover:underline shrink-0"
              >
                Dismiss
              </button>
            </div>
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
                  const parsedOpening = onboardingOpeningBalance.trim()
                    ? Number(onboardingOpeningBalance)
                    : 0;
                  setCreatingOnboardingBiz(true);
                  try {
                    await handleStartBlankWorkspace(onboardingType, chosenName, parsedOpening);
                    setOnboardingName('');
                    setOnboardingOpeningBalance('0');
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

                <div>
                  <label
                    htmlFor="onboard-opening-balance"
                    className="block text-xs font-medium text-slate-700 mb-1"
                  >
                    Opening Cash Balance (NGN, optional)
                  </label>
                  <input
                    id="onboard-opening-balance"
                    type="number"
                    min={0}
                    step="any"
                    placeholder="0"
                    value={onboardingOpeningBalance}
                    onChange={(e) => setOnboardingOpeningBalance(e.target.value)}
                    className="w-full px-3 py-2 text-sm border border-slate-200 rounded-lg font-mono tabular-nums focus:outline-none focus:ring-2 focus:ring-emerald-600"
                  />
                  <p className="text-[11px] text-slate-500 mt-1 leading-relaxed">
                    Cash in bank and cash till before your first recorded transaction. Leave 0 if
                    unsure; you can edit this later in Settings.
                  </p>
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
                  onOpenAddReceivable={() =>
                    setCreditModalState({ kind: 'receivable', initialReceivable: null })
                  }
                  onOpenAddPayable={() =>
                    setCreditModalState({ kind: 'payable', initialPayable: null })
                  }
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
                  onOpenAddReceivable={() =>
                    setCreditModalState({ kind: 'receivable', initialReceivable: null })
                  }
                  onOpenEditReceivable={(rec) =>
                    setCreditModalState({ kind: 'receivable', initialReceivable: rec })
                  }
                  onOpenAddPayable={() =>
                    setCreditModalState({ kind: 'payable', initialPayable: null })
                  }
                  onOpenEditPayable={(pay) =>
                    setCreditModalState({ kind: 'payable', initialPayable: pay })
                  }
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
          onSwitchToReceivable={() => {
            setFormModalOpen(false);
            setEditingTransaction(null);
            setCreditModalState({ kind: 'receivable', initialReceivable: null });
          }}
        />
      )}

      {creditModalState && (
        <CreditRecordModal
          settings={activeSettings}
          kind={creditModalState.kind}
          referenceToday={
            activeSettings.isDemo
              ? getReferenceDate(activeTransactions)
              : new Date().toISOString().slice(0, 10)
          }
          initialReceivable={creditModalState.initialReceivable}
          initialPayable={creditModalState.initialPayable}
          onClose={() => setCreditModalState(null)}
          onSaveReceivable={handleSaveReceivable}
          onSavePayable={handleSavePayable}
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
