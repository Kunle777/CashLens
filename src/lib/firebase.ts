import { initializeApp } from 'firebase/app';
import {
  GoogleAuthProvider,
  getAuth,
  onAuthStateChanged,
  signInWithPopup,
  signOut,
  type User,
} from 'firebase/auth';
import {
  collection,
  deleteDoc,
  doc,
  getDocFromServer,
  getFirestore,
  onSnapshot,
  orderBy,
  query,
  runTransaction,
  serverTimestamp,
  setDoc,
  updateDoc,
  where,
  writeBatch,
  type Transaction as FirestoreTransaction,
} from 'firebase/firestore';
import firebaseConfig from '../../firebase-applet-config.json';
import { isRegisteredBusinessId } from '../data/demoBusiness';
import {
  decodeInvoiceIssueDateNotes,
  decodeTraceabilityNotes,
  encodeInvoiceIssueDateNotes,
  encodeTraceabilityNotes,
} from './traceability';
import { formatAuthErrorMessage, getAuthDiagnosticCode } from './authErrors';
import {
  executeAtomicConversationalLinkedSave,
  executeAtomicPayableSettlement,
  executeAtomicReceivableSettlement,
  executeAtomicTransactionWithInvoiceSync,
  type AtomicSettlementStore,
  type PreparedPayableSettlement,
  type PreparedReceivableSettlement,
  type SettlementInput,
} from './settlement';
import {
  BLUEPRINT_LIMITS,
  type Business,
  type ImportedFileRecord,
  type Payable,
  type Receivable,
  type ReconciliationRecord,
  type ScenarioConfig,
  type Transaction,
} from '../types/finance';

export { formatAuthErrorMessage };

const app = initializeApp(firebaseConfig);
export const db = getFirestore(app, firebaseConfig.firestoreDatabaseId);
export const auth = getAuth(app);
const googleProvider = new GoogleAuthProvider();
googleProvider.setCustomParameters({ prompt: 'select_account' });

export enum OperationType {
  CREATE = 'create',
  UPDATE = 'update',
  DELETE = 'delete',
  LIST = 'list',
  GET = 'get',
  WRITE = 'write',
}

export interface FirestoreErrorInfo {
  error: string;
  operationType: OperationType;
  path: string | null;
  authInfo: {
    userId?: string | null;
    emailVerified?: boolean | null;
    isAnonymous?: boolean | null;
    tenantId?: string | null;
    providerInfo?: {
      providerId?: string | null;
    }[];
  };
}

function extractRawErrorMessage(error: unknown): string {
  const raw = error instanceof Error ? error.message : String(error);
  try {
    const parsed = JSON.parse(raw) as { error?: string };
    if (parsed && typeof parsed.error === 'string') {
      return parsed.error;
    }
  } catch {
    // Plain error message
  }
  return raw;
}

export function formatFirestoreUserMessage(error: unknown): string {
  const message = extractRawErrorMessage(error);
  const lower = message.toLowerCase();

  if (lower.includes('permission-denied') || lower.includes('insufficient permissions')) {
    return 'Access denied for this business record. Ensure you are signed in with the verified owner account.';
  }
  if (lower.includes('the client is offline') || lower.includes('unavailable')) {
    return 'Unable to reach cloud storage right now. Check your internet connection and click Retry Sync.';
  }
  if (lower.includes('resource-exhausted') || lower.includes('quota exceeded')) {
    return `Cloud database daily write/read quota was reached. Review quota usage at https://console.firebase.google.com/project/${firebaseConfig.projectId}/firestore/databases/${firebaseConfig.firestoreDatabaseId}/usage`;
  }
  if (
    lower.includes('demo') ||
    lower.includes('local preview') ||
    lower.includes('businessid')
  ) {
    return message;
  }
  return message || 'Cloud storage operation failed. Please try again.';
}

export function handleFirestoreError(
  error: unknown,
  operationType: OperationType,
  path: string | null
): never {
  const rawMessage = error instanceof Error ? error.message : String(error);
  const errInfo: FirestoreErrorInfo = {
    error: rawMessage,
    authInfo: {
      userId: auth.currentUser?.uid ?? null,
      emailVerified: auth.currentUser?.emailVerified ?? null,
      isAnonymous: auth.currentUser?.isAnonymous ?? null,
      tenantId: auth.currentUser?.tenantId ?? null,
      providerInfo:
        auth.currentUser?.providerData?.map((provider) => ({
          providerId: provider.providerId,
        })) || [],
    },
    operationType,
    path,
  };
  console.error(
    'Firestore Error:',
    JSON.stringify({
      error: rawMessage,
      operationType,
      path,
      authenticated: Boolean(auth.currentUser?.uid),
    })
  );
  throw new Error(JSON.stringify(errInfo));
}

async function testConnection() {
  try {
    await getDocFromServer(doc(db, 'test', 'connection'));
  } catch (error) {
    if (error instanceof Error && error.message.includes('the client is offline')) {
      console.error('Please check your Firebase configuration.');
    }
  }
}
testConnection();

export function sanitizeFirestoreId(raw: string): string {
  const cleaned = raw.replace(/[^a-zA-Z0-9_-]/g, '-').slice(0, 120);
  return cleaned.length > 0 ? cleaned : `id-${Date.now()}`;
}

function assertRegisteredWriteTarget(businessId: string, uid: string): string {
  if (!uid || !BLUEPRINT_LIMITS.ID_PATTERN.test(uid)) {
    throw new Error('Authentication required before modifying cloud business data.');
  }
  if (!isRegisteredBusinessId(businessId) || !BLUEPRINT_LIMITS.ID_PATTERN.test(businessId)) {
    throw new Error('Demo or local preview records cannot be persisted to a registered cloud workspace.');
  }
  return businessId;
}

export async function signInWithGoogle(): Promise<User> {
  const hostname = typeof window !== 'undefined' ? window.location.hostname : undefined;
  try {
    const result = await signInWithPopup(auth, googleProvider);
    await ensureUserProfile(result.user);
    return result.user;
  } catch (error) {
    const diagnosticCode = getAuthDiagnosticCode(error);
    console.error(
      'Google Sign-In Error:',
      JSON.stringify({
        code: diagnosticCode,
        hostname: hostname || null,
        projectId: firebaseConfig.projectId,
      })
    );
    throw new Error(formatAuthErrorMessage(error, hostname));
  }
}

export async function signOutUser(): Promise<void> {
  await signOut(auth);
}

export async function getCurrentUserIdToken(): Promise<string | null> {
  const user = auth.currentUser;
  if (!user) return null;
  try {
    return await user.getIdToken();
  } catch {
    return null;
  }
}

export function subscribeToAuth(callback: (user: User | null) => void): () => void {
  return onAuthStateChanged(auth, callback);
}

export async function ensureUserProfile(user: User): Promise<void> {
  const path = `users/${user.uid}`;
  try {
    const ref = doc(db, 'users', user.uid);
    const snap = await getDocFromServer(ref).catch(() => null);
    if (!snap || !snap.exists()) {
      await setDoc(ref, {
        uid: user.uid,
        displayName: (user.displayName || user.email?.split('@')[0] || 'Business Owner').slice(0, 120),
        email: (user.email || 'user@cashlens.ng').slice(0, 254),
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    } else {
      await updateDoc(ref, {
        displayName: (user.displayName || user.email?.split('@')[0] || 'Business Owner').slice(0, 120),
        email: (user.email || 'user@cashlens.ng').slice(0, 254),
        updatedAt: serverTimestamp(),
      });
    }
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, path);
  }
}

export function subscribeToUserBusinesses(
  uid: string,
  onData: (businesses: Business[]) => void,
  onError?: (err: Error) => void
): () => void {
  const path = 'businesses';
  const q = query(collection(db, path), where('ownerId', '==', uid));
  return onSnapshot(
    q,
    (snapshot) => {
      const items: Business[] = [];
      for (const d of snapshot.docs) {
        const data = d.data();
        const docId = String(data.id || d.id);
        if (!isRegisteredBusinessId(docId)) continue;
        items.push({
          id: docId,
          name: String(data.name || 'My Business'),
          businessType: data.businessType,
          currency: data.currency || 'NGN',
          openingCashBalance: Number(data.openingCashBalance ?? 0),
          reportingPeriod: data.reportingPeriod || data.defaultPeriod || '30d',
          ownedAccounts: Array.isArray(data.ownedAccounts)
            ? data.ownedAccounts.map(String)
            : ['Main Bank Account'],
          lowCashThreshold: Number(data.lowCashThreshold ?? 1000000),
          paymentTermsDays: Number(data.paymentTermsDays ?? 14),
          fiscalYearStartMonth: Number(data.fiscalYearStartMonth ?? 1),
          isDemo: false,
        });
      }
      onData(items);
    },
    (error) => {
      console.error(
        'Firestore Subscription Error:',
        JSON.stringify({
          operationType: OperationType.LIST,
          path,
          message: formatFirestoreUserMessage(error),
        })
      );
      if (onError) onError(new Error(formatFirestoreUserMessage(error)));
    }
  );
}

export function subscribeToBusinessTransactions(
  businessId: string,
  uid: string,
  onData: (transactions: Transaction[]) => void,
  onError?: (err: Error) => void
): () => void {
  if (!isRegisteredBusinessId(businessId)) {
    onData([]);
    return () => {};
  }
  const path = `businesses/${businessId}/transactions`;
  const q = query(
    collection(db, path),
    where('ownerId', '==', uid),
    orderBy('date', 'desc')
  );
  return onSnapshot(
    q,
    (snapshot) => {
      const list: Transaction[] = [];
      for (const d of snapshot.docs) {
        const data = d.data();
        const recordBizId = String(data.businessId || businessId);
        if (recordBizId !== businessId || data.source === 'demo') continue;
        const decoded = decodeTraceabilityNotes(String(data.notes || ''));
        list.push({
          id: String(data.id || d.id),
          businessId: recordBizId,
          date: String(data.date),
          description: String(data.description || ''),
          amount: Number(data.amount),
          type: data.type,
          category: String(data.category),
          paymentMethod: data.paymentMethod,
          account: String(data.account || 'Main Bank Account'),
          reference: String(data.reference || ''),
          counterparty: String(data.counterparty),
          status: data.status || 'valid',
          source: data.source || 'manual',
          notes: decoded.cleanNotes,
          isInternalTransfer: Boolean(data.isInternalTransfer),
          linkedInvoiceId: data.linkedInvoiceId ? String(data.linkedInvoiceId) : null,
          importFileName: decoded.importFileName,
          originalReference: decoded.originalReference,
          importFileHash: decoded.importFileHash,
          importBatchId: decoded.importBatchId,
          reconciledTransactionId: decoded.reconciledTransactionId ?? null,
        });
      }
      onData(list);
    },
    (error) => {
      console.error(
        'Firestore Subscription Error:',
        JSON.stringify({
          operationType: OperationType.LIST,
          path,
          message: formatFirestoreUserMessage(error),
        })
      );
      if (onError) onError(new Error(formatFirestoreUserMessage(error)));
    }
  );
}

export function subscribeToBusinessReceivables(
  businessId: string,
  uid: string,
  onData: (receivables: Receivable[]) => void,
  onError?: (err: Error) => void
): () => void {
  if (!isRegisteredBusinessId(businessId)) {
    onData([]);
    return () => {};
  }
  const path = `businesses/${businessId}/receivables`;
  const q = query(collection(db, path), where('ownerId', '==', uid));
  return onSnapshot(
    q,
    (snapshot) => {
      const list: Receivable[] = [];
      for (const d of snapshot.docs) {
        const data = d.data();
        const recordBizId = String(data.businessId || businessId);
        if (recordBizId !== businessId) continue;
        const decodedNotes = decodeInvoiceIssueDateNotes(
          data.notes ? String(data.notes) : ''
        );
        list.push({
          id: String(data.id || d.id),
          businessId: recordBizId,
          customerName: String(data.customerName),
          invoiceReference: String(data.invoiceReference || ''),
          amount: Number(data.amount),
          amountPaid: Number(data.amountPaid ?? 0),
          dueDate: String(data.dueDate),
          issueDate: decodedNotes.issueDate,
          status: data.status || 'open',
          notes: decodedNotes.cleanNotes || undefined,
        });
      }
      onData(list);
    },
    (error) => {
      console.error(
        'Firestore Subscription Error:',
        JSON.stringify({
          operationType: OperationType.LIST,
          path,
          message: formatFirestoreUserMessage(error),
        })
      );
      if (onError) onError(new Error(formatFirestoreUserMessage(error)));
    }
  );
}

export function subscribeToBusinessPayables(
  businessId: string,
  uid: string,
  onData: (payables: Payable[]) => void,
  onError?: (err: Error) => void
): () => void {
  if (!isRegisteredBusinessId(businessId)) {
    onData([]);
    return () => {};
  }
  const path = `businesses/${businessId}/payables`;
  const q = query(collection(db, path), where('ownerId', '==', uid));
  return onSnapshot(
    q,
    (snapshot) => {
      const list: Payable[] = [];
      for (const d of snapshot.docs) {
        const data = d.data();
        const recordBizId = String(data.businessId || businessId);
        if (recordBizId !== businessId) continue;
        const decodedNotes = decodeInvoiceIssueDateNotes(
          data.notes ? String(data.notes) : ''
        );
        list.push({
          id: String(data.id || d.id),
          businessId: recordBizId,
          supplierName: String(data.supplierName),
          invoiceReference: String(data.invoiceReference || ''),
          amount: Number(data.amount),
          amountPaid: Number(data.amountPaid ?? 0),
          dueDate: String(data.dueDate),
          issueDate: decodedNotes.issueDate,
          category: data.category ? String(data.category) : undefined,
          status: data.status || 'open',
          notes: decodedNotes.cleanNotes || undefined,
        });
      }
      onData(list);
    },
    (error) => {
      console.error(
        'Firestore Subscription Error:',
        JSON.stringify({
          operationType: OperationType.LIST,
          path,
          message: formatFirestoreUserMessage(error),
        })
      );
      if (onError) onError(new Error(formatFirestoreUserMessage(error)));
    }
  );
}

export function subscribeToBusinessScenarios(
  businessId: string,
  uid: string,
  onData: (scenarios: ScenarioConfig[]) => void,
  onError?: (err: Error) => void
): () => void {
  if (!isRegisteredBusinessId(businessId)) {
    onData([]);
    return () => {};
  }
  const path = `businesses/${businessId}/scenarios`;
  const q = query(collection(db, path), where('ownerId', '==', uid));
  return onSnapshot(
    q,
    (snapshot) => {
      const list: ScenarioConfig[] = [];
      for (const d of snapshot.docs) {
        const data = d.data();
        const recordBizId = String(data.businessId || businessId);
        if (recordBizId !== businessId) continue;
        list.push({
          id: String(data.id || d.id),
          businessId: recordBizId,
          name: String(data.name),
          scenarioType: data.scenarioType,
          amount: Number(data.amount ?? 0),
          delayDays: Number(data.delayDays ?? 0),
          percentChange: Number(data.percentChange ?? 0),
          notes: String(data.notes || ''),
        });
      }
      onData(list);
    },
    (error) => {
      console.error(
        'Firestore Subscription Error:',
        JSON.stringify({
          operationType: OperationType.LIST,
          path,
          message: formatFirestoreUserMessage(error),
        })
      );
      if (onError) onError(new Error(formatFirestoreUserMessage(error)));
    }
  );
}

export function subscribeToBusinessImportBatches(
  businessId: string,
  uid: string,
  onData: (batches: ImportedFileRecord[]) => void,
  onError?: (err: Error) => void
): () => void {
  if (!isRegisteredBusinessId(businessId)) {
    onData([]);
    return () => {};
  }
  const path = `businesses/${businessId}/importBatches`;
  const q = query(collection(db, path), where('ownerId', '==', uid));
  return onSnapshot(
    q,
    (snapshot) => {
      const list: ImportedFileRecord[] = [];
      for (const d of snapshot.docs) {
        const data = d.data();
        const recordBizId = String(data.businessId || businessId);
        if (recordBizId !== businessId) continue;
        list.push({
          businessId: recordBizId,
          fileHash: String(data.fileHash || ''),
          fileName: String(data.fileName || ''),
          source: data.source === 'excel_import' ? 'excel_import' : 'csv_import',
          batchId: String(data.batchId || d.id),
          importedAt: String(data.importedAt || ''),
          totalRowsParsed: Number(data.totalRowsParsed ?? 0),
          savedCount: Number(data.savedCount ?? 0),
        });
      }
      list.sort((a, b) => b.importedAt.localeCompare(a.importedAt));
      onData(list);
    },
    (error) => {
      console.error(
        'Firestore Subscription Error:',
        JSON.stringify({
          operationType: OperationType.LIST,
          path,
          message: formatFirestoreUserMessage(error),
        })
      );
      if (onError) onError(new Error(formatFirestoreUserMessage(error)));
    }
  );
}

export function subscribeToBusinessReconciliations(
  businessId: string,
  uid: string,
  onData: (records: ReconciliationRecord[]) => void,
  onError?: (err: Error) => void
): () => void {
  if (!isRegisteredBusinessId(businessId)) {
    onData([]);
    return () => {};
  }
  const path = `businesses/${businessId}/reconciliations`;
  const q = query(collection(db, path), where('ownerId', '==', uid));
  return onSnapshot(
    q,
    (snapshot) => {
      const list: ReconciliationRecord[] = [];
      for (const d of snapshot.docs) {
        const data = d.data();
        const recordBizId = String(data.businessId || businessId);
        if (recordBizId !== businessId) continue;
        list.push({
          id: String(data.id || d.id),
          businessId: recordBizId,
          importedTxId: String(data.importedTxId || ''),
          matchedTxId: data.matchedTxId ? String(data.matchedTxId) : null,
          status: data.status === 'rejected' ? 'rejected' : 'confirmed',
          voidedDuplicateTxId: data.voidedDuplicateTxId ? String(data.voidedDuplicateTxId) : null,
          confirmedAt: String(data.confirmedAt || ''),
        });
      }
      list.sort((a, b) => b.confirmedAt.localeCompare(a.confirmedAt));
      onData(list);
    },
    (error) => {
      console.error(
        'Firestore Subscription Error:',
        JSON.stringify({
          operationType: OperationType.LIST,
          path,
          message: formatFirestoreUserMessage(error),
        })
      );
      if (onError) onError(new Error(formatFirestoreUserMessage(error)));
    }
  );
}

export async function createBusinessWorkspace(
  uid: string,
  settings: Omit<Business, 'isDemo'>
): Promise<void> {
  const safeId = assertRegisteredWriteTarget(sanitizeFirestoreId(settings.id), uid);
  const path = `businesses/${safeId}`;
  try {
    await setDoc(doc(db, 'businesses', safeId), {
      id: safeId,
      ownerId: uid,
      name: settings.name.trim().slice(0, 140),
      businessType: settings.businessType,
      currency: settings.currency,
      openingCashBalance: Math.max(0, Number(settings.openingCashBalance) || 0),
      reportingPeriod: settings.reportingPeriod,
      ownedAccounts: (settings.ownedAccounts || ['Main Bank Account']).slice(0, 20),
      lowCashThreshold: Math.max(0, Number(settings.lowCashThreshold) || 0),
      paymentTermsDays: Math.max(0, Math.min(365, Math.round(settings.paymentTermsDays || 14))),
      fiscalYearStartMonth: Math.max(1, Math.min(12, Math.round(settings.fiscalYearStartMonth || 1))),
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.CREATE, path);
  }
}

export async function updateBusinessWorkspace(settings: Business): Promise<void> {
  if (settings.isDemo || !isRegisteredBusinessId(settings.id)) {
    throw new Error('Demo or local preview workspaces cannot be saved to Firestore.');
  }
  const safeId = sanitizeFirestoreId(settings.id);
  const path = `businesses/${safeId}`;
  try {
    await updateDoc(doc(db, 'businesses', safeId), {
      name: settings.name.trim().slice(0, 140),
      businessType: settings.businessType,
      currency: settings.currency,
      openingCashBalance: Math.max(0, Number(settings.openingCashBalance) || 0),
      reportingPeriod: settings.reportingPeriod,
      ownedAccounts: (settings.ownedAccounts || ['Main Bank Account']).slice(0, 20),
      lowCashThreshold: Math.max(0, Number(settings.lowCashThreshold) || 0),
      paymentTermsDays: Math.max(0, Math.min(365, Math.round(settings.paymentTermsDays || 14))),
      fiscalYearStartMonth: Math.max(1, Math.min(12, Math.round(settings.fiscalYearStartMonth || 1))),
      updatedAt: serverTimestamp(),
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, path);
  }
}

export async function upsertTransactionRecord(
  businessId: string,
  uid: string,
  tx: Transaction,
  isNew: boolean
): Promise<void> {
  const safeBizId = assertRegisteredWriteTarget(businessId, uid);
  if (tx.source === 'demo') {
    throw new Error('Demo transactions cannot be saved into a registered business workspace.');
  }
  if (tx.businessId && sanitizeFirestoreId(tx.businessId) !== safeBizId) {
    throw new Error('Transaction businessId does not match the active registered business.');
  }

  const safeTxId = sanitizeFirestoreId(tx.id);
  const path = `businesses/${safeBizId}/transactions/${safeTxId}`;

  try {
    const encodedNotes = encodeTraceabilityNotes(tx);
    if (isNew) {
      await setDoc(doc(db, 'businesses', safeBizId, 'transactions', safeTxId), {
        id: safeTxId,
        businessId: safeBizId,
        ownerId: uid,
        date: tx.date,
        description: tx.description.trim().slice(0, 300),
        amount: Math.max(0.01, Number(tx.amount)),
        type: tx.type,
        category: tx.category.trim().slice(0, 80),
        paymentMethod: tx.paymentMethod,
        account: (tx.account || 'Main Bank Account').trim().slice(0, 80),
        reference: tx.reference.trim().slice(0, 64),
        counterparty: tx.counterparty.trim().slice(0, 140),
        status: tx.status,
        source: tx.source,
        notes: encodedNotes,
        isInternalTransfer: Boolean(tx.isInternalTransfer),
        linkedInvoiceId: tx.linkedInvoiceId || null,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    } else {
      await updateDoc(doc(db, 'businesses', safeBizId, 'transactions', safeTxId), {
        date: tx.date,
        description: tx.description.trim().slice(0, 300),
        amount: Math.max(0.01, Number(tx.amount)),
        type: tx.type,
        category: tx.category.trim().slice(0, 80),
        paymentMethod: tx.paymentMethod,
        account: (tx.account || 'Main Bank Account').trim().slice(0, 80),
        reference: tx.reference.trim().slice(0, 64),
        counterparty: tx.counterparty.trim().slice(0, 140),
        status: tx.status,
        source: tx.source,
        notes: encodedNotes,
        isInternalTransfer: Boolean(tx.isInternalTransfer),
        linkedInvoiceId: tx.linkedInvoiceId || null,
        updatedAt: serverTimestamp(),
      });
    }
  } catch (error) {
    handleFirestoreError(error, isNew ? OperationType.CREATE : OperationType.UPDATE, path);
  }
}

export async function batchSaveTransactions(
  businessId: string,
  uid: string,
  records: Transaction[]
): Promise<void> {
  const safeBizId = assertRegisteredWriteTarget(businessId, uid);
  for (const tx of records) {
    if (tx.source === 'demo') {
      throw new Error('Demo transactions cannot be imported into a registered business workspace.');
    }
    if (tx.businessId && sanitizeFirestoreId(tx.businessId) !== safeBizId) {
      throw new Error('Imported record businessId does not match the active registered business.');
    }
  }

  const path = `businesses/${safeBizId}/transactions`;
  try {
    const chunkSize = 400;
    for (let i = 0; i < records.length; i += chunkSize) {
      const batch = writeBatch(db);
      const chunk = records.slice(i, i + chunkSize);
      for (const tx of chunk) {
        const safeTxId = sanitizeFirestoreId(tx.id);
        const ref = doc(db, 'businesses', safeBizId, 'transactions', safeTxId);
        batch.set(ref, {
          id: safeTxId,
          businessId: safeBizId,
          ownerId: uid,
          date: tx.date,
          description: tx.description.trim().slice(0, 300),
          amount: Math.max(0.01, Number(tx.amount)),
          type: tx.type,
          category: tx.category.trim().slice(0, 80),
          paymentMethod: tx.paymentMethod,
          account: (tx.account || 'Main Bank Account').trim().slice(0, 80),
          reference: tx.reference.trim().slice(0, 64),
          counterparty: tx.counterparty.trim().slice(0, 140),
          status: tx.status,
          source: tx.source,
          notes: encodeTraceabilityNotes(tx),
          isInternalTransfer: Boolean(tx.isInternalTransfer),
          linkedInvoiceId: tx.linkedInvoiceId || null,
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });
      }
      await batch.commit();
    }
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, path);
  }
}

export async function deleteTransactionRecord(businessId: string, txId: string): Promise<void> {
  if (!isRegisteredBusinessId(businessId)) {
    throw new Error('Cannot delete demo or local preview records from cloud storage.');
  }
  const safeBizId = sanitizeFirestoreId(businessId);
  const safeTxId = sanitizeFirestoreId(txId);
  const path = `businesses/${safeBizId}/transactions/${safeTxId}`;
  try {
    await deleteDoc(doc(db, 'businesses', safeBizId, 'transactions', safeTxId));
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, path);
  }
}

export async function upsertReceivableRecord(
  businessId: string,
  uid: string,
  rec: Receivable,
  isNew: boolean
): Promise<void> {
  const safeBizId = assertRegisteredWriteTarget(businessId, uid);
  if (rec.businessId && sanitizeFirestoreId(rec.businessId) !== safeBizId) {
    throw new Error('Receivable businessId does not match the active registered business.');
  }
  const safeId = sanitizeFirestoreId(rec.id);
  const path = `businesses/${safeBizId}/receivables/${safeId}`;
  const encodedNotes = encodeInvoiceIssueDateNotes(rec.notes, rec.issueDate);
  try {
    if (isNew) {
      await setDoc(doc(db, 'businesses', safeBizId, 'receivables', safeId), {
        id: safeId,
        businessId: safeBizId,
        ownerId: uid,
        customerName: rec.customerName.trim().slice(0, 140),
        invoiceReference: rec.invoiceReference.trim().slice(0, 64),
        amount: Math.max(0.01, Number(rec.amount)),
        amountPaid: Math.max(0, Math.min(Number(rec.amount), Number(rec.amountPaid) || 0)),
        dueDate: rec.dueDate,
        status: rec.status,
        notes: encodedNotes,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    } else {
      await updateDoc(doc(db, 'businesses', safeBizId, 'receivables', safeId), {
        customerName: rec.customerName.trim().slice(0, 140),
        invoiceReference: rec.invoiceReference.trim().slice(0, 64),
        amount: Math.max(0.01, Number(rec.amount)),
        amountPaid: Math.max(0, Math.min(Number(rec.amount), Number(rec.amountPaid) || 0)),
        dueDate: rec.dueDate,
        status: rec.status,
        notes: encodedNotes,
        updatedAt: serverTimestamp(),
      });
    }
  } catch (error) {
    handleFirestoreError(error, isNew ? OperationType.CREATE : OperationType.UPDATE, path);
  }
}

export async function upsertPayableRecord(
  businessId: string,
  uid: string,
  pay: Payable,
  isNew: boolean
): Promise<void> {
  const safeBizId = assertRegisteredWriteTarget(businessId, uid);
  if (pay.businessId && sanitizeFirestoreId(pay.businessId) !== safeBizId) {
    throw new Error('Payable businessId does not match the active registered business.');
  }
  const safeId = sanitizeFirestoreId(pay.id);
  const path = `businesses/${safeBizId}/payables/${safeId}`;
  const encodedNotes = encodeInvoiceIssueDateNotes(pay.notes, pay.issueDate);
  try {
    if (isNew) {
      await setDoc(doc(db, 'businesses', safeBizId, 'payables', safeId), {
        id: safeId,
        businessId: safeBizId,
        ownerId: uid,
        supplierName: pay.supplierName.trim().slice(0, 140),
        invoiceReference: pay.invoiceReference.trim().slice(0, 64),
        amount: Math.max(0.01, Number(pay.amount)),
        amountPaid: Math.max(0, Math.min(Number(pay.amount), Number(pay.amountPaid) || 0)),
        dueDate: pay.dueDate,
        status: pay.status,
        category: (pay.category || 'Supplier Bill').trim().slice(0, 80),
        notes: encodedNotes,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    } else {
      await updateDoc(doc(db, 'businesses', safeBizId, 'payables', safeId), {
        supplierName: pay.supplierName.trim().slice(0, 140),
        invoiceReference: pay.invoiceReference.trim().slice(0, 64),
        amount: Math.max(0.01, Number(pay.amount)),
        amountPaid: Math.max(0, Math.min(Number(pay.amount), Number(pay.amountPaid) || 0)),
        dueDate: pay.dueDate,
        status: pay.status,
        category: (pay.category || 'Supplier Bill').trim().slice(0, 80),
        notes: encodedNotes,
        updatedAt: serverTimestamp(),
      });
    }
  } catch (error) {
    handleFirestoreError(error, isNew ? OperationType.CREATE : OperationType.UPDATE, path);
  }
}

export async function saveScenarioRecord(
  businessId: string,
  uid: string,
  scenario: ScenarioConfig
): Promise<void> {
  const safeBizId = assertRegisteredWriteTarget(businessId, uid);
  if (scenario.businessId && sanitizeFirestoreId(scenario.businessId) !== safeBizId) {
    throw new Error('Scenario businessId does not match the active registered business.');
  }
  const safeScenId = sanitizeFirestoreId(scenario.id);
  const path = `businesses/${safeBizId}/scenarios/${safeScenId}`;
  try {
    await setDoc(doc(db, 'businesses', safeBizId, 'scenarios', safeScenId), {
      id: safeScenId,
      businessId: safeBizId,
      ownerId: uid,
      name: scenario.name.trim().slice(0, 120),
      scenarioType: scenario.scenarioType,
      amount: Math.max(0, Number(scenario.amount) || 0),
      delayDays: Math.max(0, Math.min(365, Math.round(scenario.delayDays || 0))),
      percentChange: Math.max(-100, Math.min(500, Number(scenario.percentChange) || 0)),
      notes: scenario.notes.trim().slice(0, 300),
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.CREATE, path);
  }
}

export async function deleteScenarioRecord(businessId: string, scenarioId: string): Promise<void> {
  if (!isRegisteredBusinessId(businessId)) {
    throw new Error('Cannot delete demo or local preview scenarios from cloud storage.');
  }
  const safeBizId = sanitizeFirestoreId(businessId);
  const safeScenId = sanitizeFirestoreId(scenarioId);
  const path = `businesses/${safeBizId}/scenarios/${safeScenId}`;
  try {
    await deleteDoc(doc(db, 'businesses', safeBizId, 'scenarios', safeScenId));
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, path);
  }
}

export async function saveImportBatchRecord(
  businessId: string,
  uid: string,
  record: ImportedFileRecord
): Promise<void> {
  const safeBizId = assertRegisteredWriteTarget(businessId, uid);
  if (record.businessId && sanitizeFirestoreId(record.businessId) !== safeBizId) {
    throw new Error('Import batch businessId does not match the active registered business.');
  }
  const safeBatchId = sanitizeFirestoreId(record.batchId);
  const safeFileHash = sanitizeFirestoreId(record.fileHash);
  if (safeFileHash.length < 8) {
    throw new Error('Uploaded file fingerprint is invalid.');
  }
  const path = `businesses/${safeBizId}/importBatches/${safeBatchId}`;
  try {
    await setDoc(doc(db, 'businesses', safeBizId, 'importBatches', safeBatchId), {
      id: safeBatchId,
      businessId: safeBizId,
      ownerId: uid,
      batchId: safeBatchId,
      fileHash: safeFileHash,
      fileName: record.fileName.trim().slice(0, 160) || 'imported-ledger',
      source: record.source === 'excel_import' ? 'excel_import' : 'csv_import',
      importedAt: (record.importedAt || new Date().toISOString()).slice(0, 40),
      totalRowsParsed: Math.max(0, Math.min(5000, Math.round(record.totalRowsParsed || 0))),
      savedCount: Math.max(0, Math.min(5000, Math.round(record.savedCount || 0))),
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.CREATE, path);
  }
}

export async function upsertReconciliationRecordDoc(
  businessId: string,
  uid: string,
  record: ReconciliationRecord,
  isNew: boolean
): Promise<void> {
  const safeBizId = assertRegisteredWriteTarget(businessId, uid);
  if (record.businessId && sanitizeFirestoreId(record.businessId) !== safeBizId) {
    throw new Error('Reconciliation businessId does not match the active registered business.');
  }
  const safeId = sanitizeFirestoreId(record.id);
  const safeImportedTxId = sanitizeFirestoreId(record.importedTxId);
  const safeMatchedTxId = record.matchedTxId ? sanitizeFirestoreId(record.matchedTxId) : null;
  const safeVoidedTxId = record.voidedDuplicateTxId
    ? sanitizeFirestoreId(record.voidedDuplicateTxId)
    : null;
  const path = `businesses/${safeBizId}/reconciliations/${safeId}`;
  try {
    if (isNew) {
      await setDoc(doc(db, 'businesses', safeBizId, 'reconciliations', safeId), {
        id: safeId,
        businessId: safeBizId,
        ownerId: uid,
        importedTxId: safeImportedTxId,
        matchedTxId: safeMatchedTxId,
        status: record.status === 'rejected' ? 'rejected' : 'confirmed',
        voidedDuplicateTxId: safeVoidedTxId,
        confirmedAt: (record.confirmedAt || new Date().toISOString()).slice(0, 40),
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    } else {
      await updateDoc(doc(db, 'businesses', safeBizId, 'reconciliations', safeId), {
        matchedTxId: safeMatchedTxId,
        status: record.status === 'rejected' ? 'rejected' : 'confirmed',
        voidedDuplicateTxId: safeVoidedTxId,
        confirmedAt: (record.confirmedAt || new Date().toISOString()).slice(0, 40),
        updatedAt: serverTimestamp(),
      });
    }
  } catch (error) {
    handleFirestoreError(error, isNew ? OperationType.CREATE : OperationType.UPDATE, path);
  }
}

export async function deleteReconciliationRecordDoc(
  businessId: string,
  reconciliationId: string
): Promise<void> {
  if (!isRegisteredBusinessId(businessId)) {
    throw new Error('Cannot delete demo or local preview reconciliation records from cloud storage.');
  }
  const safeBizId = sanitizeFirestoreId(businessId);
  const safeId = sanitizeFirestoreId(reconciliationId);
  const path = `businesses/${safeBizId}/reconciliations/${safeId}`;
  try {
    await deleteDoc(doc(db, 'businesses', safeBizId, 'reconciliations', safeId));
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, path);
  }
}

function buildTransactionCreatePayload(
  safeBizId: string,
  safeTxId: string,
  uid: string,
  tx: Transaction
) {
  return {
    id: safeTxId,
    businessId: safeBizId,
    ownerId: uid,
    date: tx.date,
    description: tx.description.trim().slice(0, 300),
    amount: Math.max(0.01, Number(tx.amount)),
    type: tx.type,
    category: tx.category.trim().slice(0, 80),
    paymentMethod: tx.paymentMethod,
    account: (tx.account || 'Main Bank Account').trim().slice(0, 80),
    reference: tx.reference.trim().slice(0, 64),
    counterparty: tx.counterparty.trim().slice(0, 140),
    status: tx.status,
    source: tx.source,
    notes: encodeTraceabilityNotes(tx),
    isInternalTransfer: Boolean(tx.isInternalTransfer),
    linkedInvoiceId: tx.linkedInvoiceId || null,
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
  };
}

function buildTransactionUpdatePayload(tx: Transaction) {
  return {
    date: tx.date,
    description: tx.description.trim().slice(0, 300),
    amount: Math.max(0.01, Number(tx.amount)),
    type: tx.type,
    category: tx.category.trim().slice(0, 80),
    paymentMethod: tx.paymentMethod,
    account: (tx.account || 'Main Bank Account').trim().slice(0, 80),
    reference: tx.reference.trim().slice(0, 64),
    counterparty: tx.counterparty.trim().slice(0, 140),
    status: tx.status,
    source: tx.source,
    notes: encodeTraceabilityNotes(tx),
    isInternalTransfer: Boolean(tx.isInternalTransfer),
    linkedInvoiceId: tx.linkedInvoiceId || null,
    updatedAt: serverTimestamp(),
  };
}

function createFirestoreAtomicSettlementStore(
  trx: FirestoreTransaction,
  safeBizId: string,
  uid: string
): AtomicSettlementStore {
  return {
    async getReceivable(receivableId) {
      const safeId = sanitizeFirestoreId(receivableId);
      const snap = await trx.get(doc(db, 'businesses', safeBizId, 'receivables', safeId));
      if (!snap.exists()) return null;
      const data = snap.data();
      if (data.businessId !== safeBizId || data.ownerId !== uid) return null;
      const decodedNotes = decodeInvoiceIssueDateNotes(data.notes ? String(data.notes) : '');
      return {
        id: String(data.id || snap.id),
        businessId: safeBizId,
        customerName: String(data.customerName),
        invoiceReference: String(data.invoiceReference || ''),
        amount: Number(data.amount),
        amountPaid: Number(data.amountPaid ?? 0),
        dueDate: String(data.dueDate),
        issueDate: decodedNotes.issueDate,
        status: data.status || 'open',
        notes: decodedNotes.cleanNotes || undefined,
      };
    },
    async updateReceivable(rec) {
      const safeId = sanitizeFirestoreId(rec.id);
      trx.update(doc(db, 'businesses', safeBizId, 'receivables', safeId), {
        customerName: rec.customerName.trim().slice(0, 140),
        invoiceReference: rec.invoiceReference.trim().slice(0, 64),
        amount: Math.max(0.01, Number(rec.amount)),
        amountPaid: Math.max(0, Math.min(Number(rec.amount), Number(rec.amountPaid) || 0)),
        dueDate: rec.dueDate,
        status: rec.status,
        notes: encodeInvoiceIssueDateNotes(rec.notes, rec.issueDate),
        updatedAt: serverTimestamp(),
      });
    },
    async getPayable(payableId) {
      const safeId = sanitizeFirestoreId(payableId);
      const snap = await trx.get(doc(db, 'businesses', safeBizId, 'payables', safeId));
      if (!snap.exists()) return null;
      const data = snap.data();
      if (data.businessId !== safeBizId || data.ownerId !== uid) return null;
      const decodedNotes = decodeInvoiceIssueDateNotes(data.notes ? String(data.notes) : '');
      return {
        id: String(data.id || snap.id),
        businessId: safeBizId,
        supplierName: String(data.supplierName),
        invoiceReference: String(data.invoiceReference || ''),
        amount: Number(data.amount),
        amountPaid: Number(data.amountPaid ?? 0),
        dueDate: String(data.dueDate),
        issueDate: decodedNotes.issueDate,
        category: data.category ? String(data.category) : undefined,
        status: data.status || 'open',
        notes: decodedNotes.cleanNotes || undefined,
      };
    },
    async updatePayable(pay) {
      const safeId = sanitizeFirestoreId(pay.id);
      trx.update(doc(db, 'businesses', safeBizId, 'payables', safeId), {
        supplierName: pay.supplierName.trim().slice(0, 140),
        invoiceReference: pay.invoiceReference.trim().slice(0, 64),
        amount: Math.max(0.01, Number(pay.amount)),
        amountPaid: Math.max(0, Math.min(Number(pay.amount), Number(pay.amountPaid) || 0)),
        dueDate: pay.dueDate,
        status: pay.status,
        category: (pay.category || 'Supplier Bill').trim().slice(0, 80),
        notes: encodeInvoiceIssueDateNotes(pay.notes, pay.issueDate),
        updatedAt: serverTimestamp(),
      });
    },
    async getTransaction(txId) {
      const safeTxId = sanitizeFirestoreId(txId);
      const snap = await trx.get(doc(db, 'businesses', safeBizId, 'transactions', safeTxId));
      if (!snap.exists()) return null;
      const data = snap.data();
      if (data.businessId !== safeBizId || data.ownerId !== uid || data.source === 'demo') {
        return null;
      }
      const decoded = decodeTraceabilityNotes(String(data.notes || ''));
      return {
        id: String(data.id || snap.id),
        businessId: safeBizId,
        date: String(data.date),
        description: String(data.description || ''),
        amount: Number(data.amount),
        type: data.type,
        category: String(data.category),
        paymentMethod: data.paymentMethod,
        account: String(data.account || 'Main Bank Account'),
        reference: String(data.reference || ''),
        counterparty: String(data.counterparty),
        status: data.status || 'valid',
        source: data.source || 'manual',
        notes: decoded.cleanNotes,
        isInternalTransfer: Boolean(data.isInternalTransfer),
        linkedInvoiceId: data.linkedInvoiceId ? String(data.linkedInvoiceId) : null,
        importFileName: decoded.importFileName,
        originalReference: decoded.originalReference,
        importFileHash: decoded.importFileHash,
        importBatchId: decoded.importBatchId,
        reconciledTransactionId: decoded.reconciledTransactionId ?? null,
      };
    },
    async createTransaction(tx) {
      if (tx.source === 'demo') {
        throw new Error('Demo transactions cannot be saved into a registered business workspace.');
      }
      if (tx.businessId && sanitizeFirestoreId(tx.businessId) !== safeBizId) {
        throw new Error('Transaction businessId does not match the active registered business.');
      }
      const safeTxId = sanitizeFirestoreId(tx.id);
      trx.set(
        doc(db, 'businesses', safeBizId, 'transactions', safeTxId),
        buildTransactionCreatePayload(safeBizId, safeTxId, uid, tx)
      );
    },
    async updateTransaction(tx) {
      if (tx.source === 'demo') {
        throw new Error('Demo transactions cannot be saved into a registered business workspace.');
      }
      if (tx.businessId && sanitizeFirestoreId(tx.businessId) !== safeBizId) {
        throw new Error('Transaction businessId does not match the active registered business.');
      }
      const safeTxId = sanitizeFirestoreId(tx.id);
      trx.update(
        doc(db, 'businesses', safeBizId, 'transactions', safeTxId),
        buildTransactionUpdatePayload(tx)
      );
    },
    async deleteTransaction(txId) {
      const safeTxId = sanitizeFirestoreId(txId);
      trx.delete(doc(db, 'businesses', safeBizId, 'transactions', safeTxId));
    },
  };
}

export async function recordReceivableSettlementAtomic(params: {
  businessId: string;
  uid: string;
  receivableId: string;
  ownedAccounts: string[];
  input: SettlementInput;
  existingTransactions: Transaction[];
  transactionId: string;
}): Promise<PreparedReceivableSettlement> {
  const safeBizId = assertRegisteredWriteTarget(params.businessId, params.uid);
  const path = `businesses/${safeBizId}/receivables/${sanitizeFirestoreId(params.receivableId)}`;
  try {
    return await runTransaction(db, async (trx) => {
      const store = createFirestoreAtomicSettlementStore(trx, safeBizId, params.uid);
      return executeAtomicReceivableSettlement({
        store,
        receivableId: params.receivableId,
        businessId: safeBizId,
        ownedAccounts: params.ownedAccounts,
        input: params.input,
        existingTransactions: params.existingTransactions,
        transactionId: params.transactionId,
      });
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, path);
  }
}

export async function recordPayableSettlementAtomic(params: {
  businessId: string;
  uid: string;
  payableId: string;
  ownedAccounts: string[];
  input: SettlementInput;
  existingTransactions: Transaction[];
  transactionId: string;
}): Promise<PreparedPayableSettlement> {
  const safeBizId = assertRegisteredWriteTarget(params.businessId, params.uid);
  const path = `businesses/${safeBizId}/payables/${sanitizeFirestoreId(params.payableId)}`;
  try {
    return await runTransaction(db, async (trx) => {
      const store = createFirestoreAtomicSettlementStore(trx, safeBizId, params.uid);
      return executeAtomicPayableSettlement({
        store,
        payableId: params.payableId,
        businessId: safeBizId,
        ownedAccounts: params.ownedAccounts,
        input: params.input,
        existingTransactions: params.existingTransactions,
        transactionId: params.transactionId,
      });
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, path);
  }
}

export async function saveConversationalLinkedTransactionAtomic(params: {
  businessId: string;
  uid: string;
  transaction: Transaction;
  linkedInvoiceId: string;
}): Promise<void> {
  const safeBizId = assertRegisteredWriteTarget(params.businessId, params.uid);
  const path = `businesses/${safeBizId}/transactions/${sanitizeFirestoreId(params.transaction.id)}`;
  try {
    await runTransaction(db, async (trx) => {
      const store = createFirestoreAtomicSettlementStore(trx, safeBizId, params.uid);
      await executeAtomicConversationalLinkedSave({
        store,
        businessId: safeBizId,
        transaction: params.transaction,
        linkedInvoiceId: params.linkedInvoiceId,
      });
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, path);
  }
}

export async function saveTransactionWithLinkedInvoiceAtomic(params: {
  businessId: string;
  uid: string;
  tx: Transaction;
  isNew: boolean;
  referenceToday: string;
  fallbackLinkedIds?: string[];
}): Promise<void> {
  const safeBizId = assertRegisteredWriteTarget(params.businessId, params.uid);
  const path = `businesses/${safeBizId}/transactions/${sanitizeFirestoreId(params.tx.id)}`;
  try {
    await runTransaction(db, async (trx) => {
      const store = createFirestoreAtomicSettlementStore(trx, safeBizId, params.uid);
      await executeAtomicTransactionWithInvoiceSync({
        store,
        mode: params.isNew ? 'create' : 'update',
        txId: params.tx.id,
        nextTx: params.tx,
        businessId: safeBizId,
        referenceToday: params.referenceToday,
        fallbackLinkedIds: params.fallbackLinkedIds,
      });
    });
  } catch (error) {
    handleFirestoreError(error, params.isNew ? OperationType.CREATE : OperationType.UPDATE, path);
  }
}

export async function deleteTransactionWithLinkedInvoiceAtomic(params: {
  businessId: string;
  uid: string;
  txId: string;
  referenceToday: string;
  fallbackLinkedIds?: string[];
}): Promise<void> {
  const safeBizId = assertRegisteredWriteTarget(params.businessId, params.uid);
  const path = `businesses/${safeBizId}/transactions/${sanitizeFirestoreId(params.txId)}`;
  try {
    await runTransaction(db, async (trx) => {
      const store = createFirestoreAtomicSettlementStore(trx, safeBizId, params.uid);
      await executeAtomicTransactionWithInvoiceSync({
        store,
        mode: 'delete',
        txId: params.txId,
        nextTx: null,
        businessId: safeBizId,
        referenceToday: params.referenceToday,
        fallbackLinkedIds: params.fallbackLinkedIds,
      });
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, path);
  }
}

