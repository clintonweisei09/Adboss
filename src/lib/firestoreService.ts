import {
  addDoc as fsAddDoc,
  collection,
  deleteDoc as fsDeleteDoc,
  deleteField as fsDeleteField,
  doc,
  getDoc as fsGetDoc,
  getDocs as fsGetDocs,
  limit,
  onSnapshot,
  query,
  serverTimestamp as fsServerTimestamp,
  setDoc as fsSetDoc,
  updateDoc as fsUpdateDoc,
  where,
  type CollectionReference,
  type DocumentReference,
  type Unsubscribe,
} from 'firebase/firestore';
import { auth, db, handleFirestoreError, OperationType } from './firebase.ts';
import { apiFetch, apiFetchRaw, isApiBackendConfigured } from './apiClient.ts';
import { getAdminSessionToken, getAdminSessionUser } from './adminSession.ts';
import {
  adminWorkspaceAddDoc,
  adminWorkspaceDeleteDoc,
  adminWorkspaceGetDoc,
  adminWorkspaceSetDoc,
  adminWorkspaceUpdateDoc,
  subscribeAdminWorkspaceCollection,
} from './adminWorkspaceClient.ts';
import {
  ADMIN_ONLY_ERROR_MESSAGE,
  isAuthorizedAdminEmail,
} from './accessControl.ts';
import { getVariedStarterTokenBalance } from './csvUtils.ts';
import { isSafeProfilePhotoUrl } from './imageUtils.ts';
import {
  normalizeEmailAddress,
  normalizeUsLocation,
  sanitizeManualAccountCode,
} from './usResidencyMap.ts';
import type {
  Advertisement,
  AdvertisementLocation,
  AdvertisementTemplate,
  AdvertiserAccount,
  ApprovalRequest,
  AuditLog,
  AuthorizedIpRecord,
  AutomationExecution,
  AutomationLog,
  AutomationTask,
  AutomationWorkflow,
  EmailConnection,
  EncryptedCredentialRecord,
  GmailAccountRecord,
  GoogleLoginRecord,
  IntegrationCredential,
  IpAccessLogRecord,
  NotificationItem,
  TokenRevocationRecord,
  TokenUsageLogRecord,
  UsMailAccountRecord,
  UserProfile,
  VerificationRecord,
} from '../types/megamanager.ts';

function sanitizeId(raw: string): string {
  return raw.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 128);
}

function getTimestampSeconds(val: unknown): number {
  if (val === null) {
    // Pending local serverTimestamp() optimistic write — surface newest record at the top immediately.
    return Number.MAX_SAFE_INTEGER;
  }
  if (val && typeof val === 'object' && 'seconds' in val && typeof (val as { seconds: unknown }).seconds === 'number') {
    return (val as { seconds: number }).seconds;
  }
  return 0;
}

function isPermissionDeniedError(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false;
  const code = 'code' in err ? String((err as { code?: unknown }).code || '') : '';
  const message = 'message' in err ? String((err as { message?: unknown }).message || '') : '';
  return (
    code === 'permission-denied' ||
    code === 'firestore/permission-denied' ||
    message.includes('Missing or insufficient permissions')
  );
}

function isCustomAdminWorkspaceMode(): boolean {
  return !auth.currentUser && Boolean(getAdminSessionToken() && getAdminSessionUser());
}

function serverTimestamp() {
  return isCustomAdminWorkspaceMode()
    ? ({ __serverTimestamp: true } as unknown as ReturnType<typeof fsServerTimestamp>)
    : fsServerTimestamp();
}

function deleteField() {
  return isCustomAdminWorkspaceMode()
    ? ({ __deleteField: true } as unknown as ReturnType<typeof fsDeleteField>)
    : fsDeleteField();
}

async function getDoc(ref: DocumentReference) {
  if (isCustomAdminWorkspaceMode()) {
    return adminWorkspaceGetDoc(ref.parent.id, ref.id);
  }
  return fsGetDoc(ref);
}

async function addDoc(colRef: CollectionReference, data: Record<string, unknown>) {
  if (isCustomAdminWorkspaceMode()) {
    return adminWorkspaceAddDoc(colRef.id, data);
  }
  return fsAddDoc(colRef, data);
}

async function setDoc(ref: DocumentReference, data: Record<string, unknown>) {
  if (isCustomAdminWorkspaceMode()) {
    return adminWorkspaceSetDoc(ref.parent.id, ref.id, data);
  }
  return fsSetDoc(ref, data);
}

async function updateDoc(ref: DocumentReference, data: Record<string, unknown>) {
  if (isCustomAdminWorkspaceMode()) {
    return adminWorkspaceUpdateDoc(ref.parent.id, ref.id, data);
  }
  return fsUpdateDoc(ref, data);
}

async function deleteDoc(ref: DocumentReference) {
  if (isCustomAdminWorkspaceMode()) {
    return adminWorkspaceDeleteDoc(ref.parent.id, ref.id);
  }
  return fsDeleteDoc(ref);
}

function assertAuthorizedAdmin(): void {
  if (isCustomAdminWorkspaceMode()) {
    return;
  }
  const currentUser = auth.currentUser;
  if (!currentUser || !currentUser.emailVerified || !isAuthorizedAdminEmail(currentUser.email)) {
    throw new Error(ADMIN_ONLY_ERROR_MESSAGE);
  }
}

export async function ensureUserProfile(
  uid: string,
  email: string,
  displayName: string
): Promise<{ rulesPublishRequired: boolean }> {
  const safeUid = sanitizeId(uid);
  const path = `users/${safeUid}`;
  const isAdminUser = isAuthorizedAdminEmail(email);
  const cleanName = (displayName || email.split('@')[0] || 'Subscriber').slice(0, 120);
  const userRef = doc(db, 'users', safeUid);

  try {
    const snap = await getDoc(userRef);
    if (!snap.exists()) {
      await setDoc(userRef, {
        uid: safeUid,
        email: email.slice(0, 160),
        displayName: cleanName,
        role: isAdminUser ? 'super_admin' : 'subscriber',
        status: 'ACTIVE',
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    } else if (isAdminUser) {
      const existing = snap.data() as Partial<UserProfile>;
      if (existing.role !== 'super_admin' || existing.status !== 'ACTIVE' || existing.displayName !== cleanName) {
        await updateDoc(userRef, {
          displayName: cleanName,
          role: 'super_admin',
          status: 'ACTIVE',
          updatedAt: serverTimestamp(),
        });
      }
    }
    // Existing Subscriber profiles are strictly read-only and never modified on sign-in.
    return { rulesPublishRequired: false };
  } catch (err) {
    if (!isAdminUser) {
      // Allow read-only Subscribers to sign in cleanly even if legacy rules reject initial profile creation.
      console.warn('Subscriber profile sync skipped (read-only mode):', err);
      return { rulesPublishRequired: false };
    }
    if (isPermissionDeniedError(err)) {
      // Live Firestore rules on the external project still need publishing for the authorized admin account.
      return { rulesPublishRequired: true };
    }
    handleFirestoreError(err, OperationType.WRITE, path);
  }
}

const DEFAULT_COLLECTION_LIMIT = 500;

export function subscribeCollection<T>(
  collectionName: string,
  ownerId: string,
  isBootstrappedAdmin: boolean,
  onData: (items: T[]) => void,
  onError?: (err: Error) => void,
  onAdminRulesSyncNeeded?: () => void
): Unsubscribe {
  if (isCustomAdminWorkspaceMode()) {
    return subscribeAdminWorkspaceCollection<T>(collectionName, onData, onError);
  }
  const colRef = collection(db, collectionName);
  const filterField = collectionName === 'users' ? 'uid' : 'ownerId';
  let disposed = false;
  let activeUnsub: Unsubscribe = () => {};

  const mapAndEmit = (docs: Array<{ id: string; data: () => unknown }>) => {
    const rows = docs
      .map((d) => ({
        id: d.id,
        ...(d.data() as Record<string, unknown>),
      }) as Record<string, unknown>)
      .sort((a, b) => getTimestampSeconds(b.createdAt) - getTimestampSeconds(a.createdAt)) as T[];
    onData(rows);
  };

  const attachOwnerScoped = () => {
    if (disposed) return;
    const scopedQuery = query(
      colRef,
      where(filterField, '==', ownerId),
      limit(DEFAULT_COLLECTION_LIMIT)
    );
    activeUnsub = onSnapshot(
      scopedQuery,
      (snapshot) => mapAndEmit(snapshot.docs),
      (error) => {
        if (isBootstrappedAdmin && isPermissionDeniedError(error)) {
          onAdminRulesSyncNeeded?.();
          onData([]);
          return;
        }
        try {
          handleFirestoreError(error, OperationType.LIST, collectionName);
        } catch (e) {
          if (onError && e instanceof Error) onError(e);
        }
      }
    );
  };

  if (!isBootstrappedAdmin) {
    attachOwnerScoped();
  } else {
    const adminQuery = query(
      colRef,
      limit(DEFAULT_COLLECTION_LIMIT)
    );
    activeUnsub = onSnapshot(
      adminQuery,
      (snapshot) => mapAndEmit(snapshot.docs),
      (error) => {
        if (isPermissionDeniedError(error)) {
          // If live Firestore rules have not been published yet for the new admin email,
          // seamlessly fall back to owner-scoped listening and surface one clear rules-sync notice.
          activeUnsub();
          onAdminRulesSyncNeeded?.();
          attachOwnerScoped();
          return;
        }
        try {
          handleFirestoreError(error, OperationType.LIST, collectionName);
        } catch (e) {
          if (onError && e instanceof Error) onError(e);
        }
      }
    );
  }

  return () => {
    disposed = true;
    activeUnsub();
  };
}

export async function recordAuditLog(
  ownerId: string,
  actorUid: string,
  actorEmail: string,
  action: string,
  resourceType: string,
  resourceId: string,
  summary: string
): Promise<void> {
  assertAuthorizedAdmin();
  try {
    await addDoc(collection(db, 'audit_logs'), {
      ownerId,
      actorUid,
      actorEmail: actorEmail.slice(0, 160),
      action: action.slice(0, 80),
      resourceType: resourceType.slice(0, 60),
      resourceId: resourceId.slice(0, 128),
      summary: summary.slice(0, 400),
      createdAt: serverTimestamp(),
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.CREATE, 'audit_logs');
  }
}

async function safeRecordAuditLog(
  ownerId: string,
  actorUid: string,
  actorEmail: string,
  action: string,
  resourceType: string,
  resourceId: string,
  summary: string
): Promise<void> {
  try {
    await recordAuditLog(ownerId, actorUid, actorEmail, action, resourceType, resourceId, summary);
  } catch (auditErr) {
    console.warn(`Primary write succeeded; audit log (${action}) skipped:`, auditErr);
  }
}

export async function addNotification(
  ownerId: string,
  title: string,
  message: string,
  severity: NotificationItem['severity'] = 'info'
): Promise<void> {
  assertAuthorizedAdmin();
  try {
    await addDoc(collection(db, 'notifications'), {
      ownerId,
      title: title.slice(0, 120),
      message: message.slice(0, 400),
      severity,
      read: false,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.CREATE, 'notifications');
  }
}

export async function markNotificationRead(id: string): Promise<void> {
  assertAuthorizedAdmin();
  try {
    await updateDoc(doc(db, 'notifications', id), {
      read: true,
      updatedAt: serverTimestamp(),
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, `notifications/${id}`);
  }
}

export async function createAdvertiserAccount(
  ownerId: string,
  actorEmail: string,
  payload: Omit<AdvertiserAccount, 'id' | 'ownerId' | 'createdAt' | 'updatedAt'>
): Promise<string> {
  assertAuthorizedAdmin();
  const cleanCode = sanitizeManualAccountCode(payload.accountCode);
  const rawName = (payload.advertiserName || '').trim().slice(0, 120);
  const cleanName = rawName.length >= 2 ? rawName : cleanCode;
  const rawBiz = (payload.businessIdentifier || '').trim().slice(0, 120);
  const cleanBiz = rawBiz.length >= 2 ? rawBiz : cleanName;
  const cleanEmail = normalizeEmailAddress(payload.email, 'gmail.com', cleanCode);
  const usLoc = normalizeUsLocation({
    primaryState: payload.primaryState,
    primaryCity: payload.primaryCity,
    targetZip: payload.targetZip,
    notes: payload.notes,
  });
  const cleanState = usLoc.stateCode;
  const cleanCity = usLoc.city;
  const cleanZip = usLoc.zipCode;

  try {
    const tokenBalance =
      typeof payload.tokenBalance === 'number' && Number.isFinite(payload.tokenBalance)
        ? Math.max(0, Math.min(1000000, Math.round(payload.tokenBalance)))
        : getVariedStarterTokenBalance(cleanCode);
    const accountDoc: Record<string, unknown> = {
      ownerId,
      accountCode: cleanCode,
      advertiserName: cleanName,
      businessIdentifier: cleanBiz,
      email: cleanEmail,
      status: payload.status || 'ACTIVE',
      verificationStatus: payload.verificationStatus || 'VERIFIED_MANUAL',
      availabilityStatus: payload.availabilityStatus || 'AVAILABLE',
      primaryState: cleanState,
      primaryCity: cleanCity,
      targetZip: cleanZip,
      environment: payload.environment === 'demo_sandbox' ? 'demo_sandbox' : 'production',
      tokenBalance,
      notes: (payload.notes || '').slice(0, 1000),
      lastSyncedAt: new Date().toISOString(),
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    };
    if (payload.profileTokenPrefix) {
      accountDoc.profileTokenPrefix = payload.profileTokenPrefix.slice(0, 40);
    }
    if (typeof payload.mobileNumber === 'string' && payload.mobileNumber.trim()) {
      const cleanMobile = payload.mobileNumber
        .replace(/\./g, '-')
        .replace(/\s+/g, ' ')
        .trim()
        .slice(0, 24);
      if (/^[+0-9()\-\s]{7,24}$/.test(cleanMobile)) {
        accountDoc.mobileNumber = cleanMobile;
      }
    }
    if (
      typeof payload.age === 'number' &&
      Number.isInteger(payload.age) &&
      payload.age >= 18 &&
      payload.age <= 99
    ) {
      accountDoc.age = payload.age;
    }
    if (typeof payload.profilePhotoUrl === 'string' && payload.profilePhotoUrl.trim()) {
      const cleanPhoto = payload.profilePhotoUrl.trim();
      if (isSafeProfilePhotoUrl(cleanPhoto)) {
        accountDoc.profilePhotoUrl = cleanPhoto;
      }
    }
    if (payload.megaCredentialId) accountDoc.megaCredentialId = payload.megaCredentialId.slice(0, 128);
    if (payload.gmailAccountId) accountDoc.gmailAccountId = payload.gmailAccountId.slice(0, 128);
    if (payload.gmailProvider) accountDoc.gmailProvider = payload.gmailProvider.slice(0, 80);
    if (payload.gmailEmail) accountDoc.gmailEmail = payload.gmailEmail.slice(0, 160);
    if (payload.gmailCredentialId) accountDoc.gmailCredentialId = payload.gmailCredentialId.slice(0, 128);
    if (payload.usMailAccountId) accountDoc.usMailAccountId = payload.usMailAccountId.slice(0, 128);
    if (payload.usMailEmail) accountDoc.usMailEmail = payload.usMailEmail.slice(0, 160);
    if (payload.usMailCredentialId) accountDoc.usMailCredentialId = payload.usMailCredentialId.slice(0, 128);
    if (payload.assignedIpId) accountDoc.assignedIpId = payload.assignedIpId.slice(0, 128);
    if (payload.assignedIpAddress) accountDoc.assignedIpAddress = payload.assignedIpAddress.slice(0, 64);
    if (payload.proxyReference) accountDoc.proxyReference = payload.proxyReference.slice(0, 60);
    if (typeof payload.ipRestrictionEnabled === 'boolean') {
      accountDoc.ipRestrictionEnabled = payload.ipRestrictionEnabled;
    }
    if (typeof payload.archived === 'boolean') accountDoc.archived = payload.archived;

    const docRef = await addDoc(collection(db, 'advertiser_accounts'), accountDoc);
    try {
      await recordAuditLog(
        ownerId,
        ownerId,
        actorEmail,
        'CREATE_ACCOUNT',
        'advertiser_accounts',
        docRef.id,
        `Added authorized account ${cleanCode} (${cleanName}) [${payload.environment}] with ${tokenBalance} tokens.`
      );
    } catch (auditErr) {
      console.warn('Account saved, audit log entry skipped:', auditErr);
    }
    return docRef.id;
  } catch (err) {
    handleFirestoreError(err, OperationType.CREATE, 'advertiser_accounts');
  }
}

export async function updateAdvertiserAccount(
  id: string,
  ownerId: string,
  actorEmail: string,
  updates: Partial<AdvertiserAccount>
): Promise<void> {
  assertAuthorizedAdmin();
  const allowed: Record<string, unknown> = { updatedAt: serverTimestamp() };

  if (updates.advertiserName !== undefined) {
    const cleanName = updates.advertiserName.trim().slice(0, 120);
    if (cleanName.length < 2) {
      throw new Error('Advertiser Name must be at least 2 characters.');
    }
    allowed.advertiserName = cleanName;
  }
  if (updates.businessIdentifier !== undefined) {
    const cleanBiz = updates.businessIdentifier.trim().slice(0, 120);
    if (cleanBiz.length < 2) {
      throw new Error('Business Identifier must be at least 2 characters.');
    }
    allowed.businessIdentifier = cleanBiz;
  }
  if (updates.email !== undefined) {
    const cleanEmail = updates.email.trim().slice(0, 160);
    if (cleanEmail.length < 5 || !cleanEmail.includes('@')) {
      throw new Error('A valid Email Address (at least 5 characters) is required.');
    }
    allowed.email = cleanEmail;
  }
  if (updates.status !== undefined) allowed.status = updates.status;
  if (updates.verificationStatus !== undefined) allowed.verificationStatus = updates.verificationStatus;
  if (updates.availabilityStatus !== undefined) allowed.availabilityStatus = updates.availabilityStatus;
  if (updates.primaryState !== undefined) {
    const cleanState = updates.primaryState.trim().slice(0, 2).toUpperCase();
    if (cleanState.length !== 2) {
      throw new Error('US State must be a 2-letter state code.');
    }
    allowed.primaryState = cleanState;
  }
  if (updates.primaryCity !== undefined) {
    const cleanCity = updates.primaryCity.trim().slice(0, 80);
    if (cleanCity.length < 2) {
      throw new Error('City must be at least 2 characters.');
    }
    allowed.primaryCity = cleanCity;
  }
  if (updates.targetZip !== undefined) {
    const cleanZip = updates.targetZip.trim().slice(0, 10);
    if (cleanZip.length < 5) {
      throw new Error('ZIP Code must be at least 5 characters.');
    }
    allowed.targetZip = cleanZip;
  }
  if (updates.environment === 'production' || updates.environment === 'demo_sandbox') {
    allowed.environment = updates.environment;
  }
  if (updates.tokenBalance !== undefined) {
    allowed.tokenBalance = Math.max(0, Math.min(1000000, Math.round(updates.tokenBalance)));
  }
  if (updates.profileTokenPrefix !== undefined) {
    allowed.profileTokenPrefix = updates.profileTokenPrefix.slice(0, 40);
  }
  if (updates.mobileNumber !== undefined) {
    const cleanMobile = updates.mobileNumber
      .replace(/\./g, '-')
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, 24);
    if (cleanMobile === '') {
      allowed.mobileNumber = deleteField();
    } else if (/^[+0-9()\-\s]{7,24}$/.test(cleanMobile)) {
      allowed.mobileNumber = cleanMobile;
    } else {
      throw new Error('Phone number must be 7-24 characters using digits, spaces, +, -, or parentheses.');
    }
  }
  if (updates.age !== undefined) {
    if (updates.age === null) {
      allowed.age = deleteField();
    } else if (Number.isInteger(updates.age) && updates.age >= 18 && updates.age <= 99) {
      allowed.age = updates.age;
    } else {
      throw new Error('Age must be a whole number between 18 and 99.');
    }
  }
  if (updates.profilePhotoUrl !== undefined) {
    const cleanPhoto = updates.profilePhotoUrl.trim();
    if (cleanPhoto === '') {
      allowed.profilePhotoUrl = deleteField();
    } else if (isSafeProfilePhotoUrl(cleanPhoto)) {
      allowed.profilePhotoUrl = cleanPhoto;
    } else {
      throw new Error('Profile photo must be a compressed JPG/PNG/WebP image under the Firestore size limit or an HTTPS URL.');
    }
  }
  if (updates.notes !== undefined) allowed.notes = updates.notes.slice(0, 1000);
  if (updates.lastSyncedAt !== undefined) allowed.lastSyncedAt = updates.lastSyncedAt.slice(0, 64);
  if (updates.megaCredentialId !== undefined) {
    allowed.megaCredentialId = updates.megaCredentialId ? updates.megaCredentialId.slice(0, 128) : deleteField();
  }
  if (updates.gmailAccountId !== undefined) {
    allowed.gmailAccountId = updates.gmailAccountId ? updates.gmailAccountId.slice(0, 128) : deleteField();
  }
  if (updates.gmailProvider !== undefined) {
    allowed.gmailProvider = updates.gmailProvider ? updates.gmailProvider.slice(0, 80) : deleteField();
  }
  if (updates.gmailEmail !== undefined) {
    allowed.gmailEmail = updates.gmailEmail ? updates.gmailEmail.slice(0, 160) : deleteField();
  }
  if (updates.gmailCredentialId !== undefined) {
    allowed.gmailCredentialId = updates.gmailCredentialId ? updates.gmailCredentialId.slice(0, 128) : deleteField();
  }
  if (updates.usMailAccountId !== undefined) {
    allowed.usMailAccountId = updates.usMailAccountId ? updates.usMailAccountId.slice(0, 128) : deleteField();
  }
  if (updates.usMailEmail !== undefined) {
    allowed.usMailEmail = updates.usMailEmail ? updates.usMailEmail.slice(0, 160) : deleteField();
  }
  if (updates.usMailCredentialId !== undefined) {
    allowed.usMailCredentialId = updates.usMailCredentialId ? updates.usMailCredentialId.slice(0, 128) : deleteField();
  }
  if (updates.assignedIpId !== undefined) {
    allowed.assignedIpId = updates.assignedIpId ? updates.assignedIpId.slice(0, 128) : deleteField();
  }
  if (updates.assignedIpAddress !== undefined) {
    allowed.assignedIpAddress = updates.assignedIpAddress ? updates.assignedIpAddress.slice(0, 64) : deleteField();
  }
  if (updates.proxyReference !== undefined) {
    allowed.proxyReference = updates.proxyReference ? updates.proxyReference.slice(0, 60) : deleteField();
  }
  if (updates.ipRestrictionEnabled !== undefined) {
    allowed.ipRestrictionEnabled = Boolean(updates.ipRestrictionEnabled);
  }
  if (updates.archived !== undefined) {
    allowed.archived = Boolean(updates.archived);
  }

  try {
    await updateDoc(doc(db, 'advertiser_accounts', id), allowed);
    try {
      await recordAuditLog(
        ownerId,
        ownerId,
        actorEmail,
        'UPDATE_ACCOUNT',
        'advertiser_accounts',
        id,
        `Updated account ${updates.accountCode || id} profile/status.`
      );
    } catch (auditErr) {
      console.warn('Account updated, audit log entry skipped:', auditErr);
    }
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, `advertiser_accounts/${id}`);
  }
}

export async function deleteAdvertiserAccount(
  id: string,
  ownerId: string,
  actorEmail: string,
  accountCode: string
): Promise<void> {
  assertAuthorizedAdmin();
  try {
    await deleteDoc(doc(db, 'advertiser_accounts', id));
    try {
      await recordAuditLog(
        ownerId,
        ownerId,
        actorEmail,
        'DELETE_ACCOUNT',
        'advertiser_accounts',
        id,
        `Removed account record ${accountCode}.`
      );
    } catch (auditErr) {
      console.warn('Account deleted, audit log entry skipped:', auditErr);
    }
  } catch (err) {
    handleFirestoreError(err, OperationType.DELETE, `advertiser_accounts/${id}`);
  }
}

export interface ReplaceDemoSandboxResult {
  sourceCount: number;
  createdCount: number;
  deletedCount: number;
  usedFallbackAllProd: boolean;
  failedCreates: string[];
  failedDeletes: string[];
}

/**
 * Permanently replaces all `demo_sandbox` advertiser accounts with the current
 * `production` active accounts (saved in Firestore under `environment: 'demo_sandbox'`).
 * Creates the new default demo records FIRST and only removes old demo records
 * once the new copies have succeeded without error so data is never lost mid-sync.
 */
export async function replaceDemoSandboxWithProductionAccounts(
  ownerId: string,
  actorEmail: string,
  allAccounts: AdvertiserAccount[],
  onProgress?: (done: number, total: number, phase: string) => void
): Promise<ReplaceDemoSandboxResult> {
  assertAuthorizedAdmin();

  const prodAccounts = allAccounts.filter((a) => a.environment === 'production');
  const activeProdAccounts = prodAccounts.filter((a) => a.status === 'ACTIVE');
  const usedFallbackAllProd = activeProdAccounts.length === 0 && prodAccounts.length > 0;
  const rawSources = activeProdAccounts.length > 0 ? activeProdAccounts : prodAccounts;

  // Deduplicate source accounts by accountCode (case-insensitive)
  const seenCodes = new Set<string>();
  const sources: AdvertiserAccount[] = [];
  for (const acc of rawSources) {
    const key = acc.accountCode.trim().toLowerCase();
    if (!key || seenCodes.has(key)) continue;
    seenCodes.add(key);
    sources.push(acc);
  }

  if (sources.length === 0) {
    throw new Error('No Production accounts found. Import or add at least one Production account first.');
  }

  const oldDemoAccounts = allAccounts.filter((a) => a.environment === 'demo_sandbox');
  const totalSteps = sources.length + oldDemoAccounts.length;
  let completed = 0;
  let createdCount = 0;
  let deletedCount = 0;
  const failedCreates: string[] = [];
  const failedDeletes: string[] = [];
  const CONCURRENCY = 4;

  let permissionDeniedErr: unknown = null;

  // Phase 1: Permanently save each source Production account as an ACTIVE Demo Sandbox default
  for (let i = 0; i < sources.length; i += CONCURRENCY) {
    if (permissionDeniedErr) break;
    const chunk = sources.slice(i, i + CONCURRENCY);
    await Promise.all(
      chunk.map(async (src) => {
        if (permissionDeniedErr) return;
        try {
          const rawCode = (src.accountCode || '').trim().replace(/[^a-zA-Z0-9_-]/g, '-').slice(0, 40);
          const cleanCode = rawCode.length >= 3 ? rawCode : `MP-SYNC-${Math.random().toString(36).slice(2, 6).toUpperCase()}`;
          const rawName = (src.advertiserName || cleanCode).trim().slice(0, 120);
          const cleanName = rawName.length >= 2 ? rawName : cleanCode;
          const rawBiz = (src.businessIdentifier || cleanCode).trim().slice(0, 120);
          const cleanBiz = rawBiz.length >= 2 ? rawBiz : cleanCode;
          const rawEmail = (src.email || '').trim().slice(0, 160);
          const cleanEmail = normalizeEmailAddress(rawEmail, 'gmail.com', cleanCode);
          const rawState = (src.primaryState || 'NY').trim().replace(/[^a-zA-Z]/g, '').slice(0, 2).toUpperCase();
          const cleanState = rawState.length === 2 ? rawState : 'NY';
          const rawCity = (src.primaryCity || 'New York City').trim().slice(0, 80);
          const cleanCity = rawCity.length >= 2 ? rawCity : 'New York City';
          const rawZip = (src.targetZip || '10019').trim().slice(0, 10);
          const cleanZip = rawZip.length >= 5 ? rawZip : '10019';
          const tokenBalance =
            typeof src.tokenBalance === 'number' && Number.isFinite(src.tokenBalance)
              ? Math.max(0, Math.min(1000000, Math.round(src.tokenBalance)))
              : getVariedStarterTokenBalance(cleanCode);

          const demoDoc: Record<string, unknown> = {
            ownerId,
            accountCode: cleanCode,
            advertiserName: cleanName,
            businessIdentifier: cleanBiz,
            email: cleanEmail,
            status: 'ACTIVE',
            verificationStatus: 'VERIFIED_MANUAL',
            availabilityStatus: 'AVAILABLE',
            primaryState: cleanState,
            primaryCity: cleanCity,
            targetZip: cleanZip,
            environment: 'demo_sandbox',
            tokenBalance,
            notes: (src.notes || 'Default Demo Sandbox account synced from active Production directory.').slice(0, 1000),
            lastSyncedAt: new Date().toISOString(),
            createdAt: serverTimestamp(),
            updatedAt: serverTimestamp(),
          };
          if (src.profileTokenPrefix) {
            demoDoc.profileTokenPrefix = src.profileTokenPrefix.slice(0, 40);
          }
          if (typeof src.age === 'number' && Number.isInteger(src.age) && src.age >= 18 && src.age <= 99) {
            demoDoc.age = src.age;
          }
          if (typeof src.mobileNumber === 'string' && src.mobileNumber.trim()) {
            const cleanMobile = src.mobileNumber.replace(/\./g, '-').replace(/\s+/g, ' ').trim().slice(0, 24);
            if (/^[+0-9()\-\s]{7,24}$/.test(cleanMobile)) {
              demoDoc.mobileNumber = cleanMobile;
            }
          }
          if (typeof src.profilePhotoUrl === 'string' && src.profilePhotoUrl.trim() && isSafeProfilePhotoUrl(src.profilePhotoUrl)) {
            demoDoc.profilePhotoUrl = src.profilePhotoUrl.trim();
          }

          await addDoc(collection(db, 'advertiser_accounts'), demoDoc);
          createdCount += 1;
        } catch (err) {
          failedCreates.push(`${src.accountCode}: ${err instanceof Error ? err.message : 'Save failed'}`);
          if (isPermissionDeniedError(err) && !permissionDeniedErr) {
            permissionDeniedErr = err;
          }
        } finally {
          completed += 1;
          onProgress?.(completed, totalSteps, 'Saving active Demo Sandbox defaults');
        }
      })
    );
  }

  if (permissionDeniedErr) {
    handleFirestoreError(permissionDeniedErr, OperationType.CREATE, 'advertiser_accounts');
  }

  // Phase 2: Only remove old Demo Sandbox accounts once all new replacements succeeded
  if (createdCount > 0 && failedCreates.length === 0 && oldDemoAccounts.length > 0) {
    for (let i = 0; i < oldDemoAccounts.length; i += CONCURRENCY) {
      const chunk = oldDemoAccounts.slice(i, i + CONCURRENCY);
      await Promise.all(
        chunk.map(async (oldAcc) => {
          try {
            await deleteDoc(doc(db, 'advertiser_accounts', oldAcc.id));
            deletedCount += 1;
          } catch (err) {
            failedDeletes.push(`${oldAcc.accountCode}: ${err instanceof Error ? err.message : 'Delete failed'}`);
          } finally {
            completed += 1;
            onProgress?.(completed, totalSteps, 'Removing replaced Demo Sandbox accounts');
          }
        })
      );
    }
  }

  try {
    await recordAuditLog(
      ownerId,
      ownerId,
      actorEmail,
      'REPLACE_DEMO_SANDBOX_DEFAULTS',
      'advertiser_accounts',
      'demo_sandbox',
      `Saved ${createdCount} active Production account(s) as permanent default Demo Sandbox accounts and removed ${deletedCount} older demo record(s).`
    );
  } catch (auditErr) {
    console.warn('Demo sandbox replaced, audit log entry skipped:', auditErr);
  }

  return {
    sourceCount: sources.length,
    createdCount,
    deletedCount,
    usedFallbackAllProd,
    failedCreates,
    failedDeletes,
  };
}

export async function createEmailConnection(
  ownerId: string,
  actorEmail: string,
  payload: Omit<EmailConnection, 'id' | 'ownerId' | 'createdAt' | 'updatedAt'>
): Promise<string> {
  assertAuthorizedAdmin();
  try {
    const docRef = await addDoc(collection(db, 'email_connections'), {
      ownerId,
      email: payload.email.slice(0, 160),
      provider: 'google_gmail_oauth',
      connectionHealth: payload.connectionHealth,
      verificationStatus: payload.verificationStatus,
      confirmationMessageCount: payload.confirmationMessageCount,
      lastCheckedAt: payload.lastCheckedAt || new Date().toISOString(),
      environment: payload.environment,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
    await safeRecordAuditLog(
      ownerId,
      ownerId,
      actorEmail,
      'CONNECT_GMAIL',
      'email_connections',
      docRef.id,
      `Connected authorized Gmail inbox ${payload.email}.`
    );
    return docRef.id;
  } catch (err) {
    handleFirestoreError(err, OperationType.CREATE, 'email_connections');
  }
}

export async function updateEmailConnection(
  id: string,
  updates: Partial<EmailConnection>
): Promise<void> {
  assertAuthorizedAdmin();
  try {
    const allowed: Record<string, unknown> = { updatedAt: serverTimestamp() };
    if (updates.connectionHealth !== undefined) allowed.connectionHealth = updates.connectionHealth;
    if (updates.verificationStatus !== undefined) allowed.verificationStatus = updates.verificationStatus;
    if (updates.confirmationMessageCount !== undefined) allowed.confirmationMessageCount = updates.confirmationMessageCount;
    if (updates.lastCheckedAt !== undefined) allowed.lastCheckedAt = updates.lastCheckedAt;
    await updateDoc(doc(db, 'email_connections', id), allowed);
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, `email_connections/${id}`);
  }
}

export async function createAdvertisement(
  ownerId: string,
  actorEmail: string,
  payload: Omit<Advertisement, 'id' | 'ownerId' | 'createdAt' | 'updatedAt'>
): Promise<string> {
  assertAuthorizedAdmin();
  try {
    const docRef = await addDoc(collection(db, 'advertisements'), {
      ownerId,
      title: payload.title.slice(0, 140),
      category: payload.category,
      description: payload.description.slice(0, 2000),
      accountId: payload.accountId,
      accountCode: payload.accountCode.slice(0, 40),
      targetState: payload.targetState.slice(0, 2).toUpperCase(),
      targetCity: payload.targetCity.slice(0, 80),
      targetZip: payload.targetZip.slice(0, 10),
      imageUrls: (payload.imageUrls || []).slice(0, 5),
      status: payload.status,
      publishMode: payload.publishMode,
      confirmationRef: (payload.confirmationRef || '').slice(0, 120),
      environment: payload.environment,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
    await safeRecordAuditLog(
      ownerId,
      ownerId,
      actorEmail,
      'CREATE_AD',
      'advertisements',
      docRef.id,
      `Created advertisement draft "${payload.title}" for ${payload.accountCode}.`
    );
    return docRef.id;
  } catch (err) {
    handleFirestoreError(err, OperationType.CREATE, 'advertisements');
  }
}

export async function updateAdvertisement(
  id: string,
  ownerId: string,
  actorEmail: string,
  updates: Partial<Advertisement>
): Promise<void> {
  assertAuthorizedAdmin();
  try {
    const allowed: Record<string, unknown> = { updatedAt: serverTimestamp() };
    if (updates.title !== undefined) allowed.title = updates.title.slice(0, 140);
    if (updates.category !== undefined) allowed.category = updates.category;
    if (updates.description !== undefined) allowed.description = updates.description.slice(0, 2000);
    if (updates.targetState !== undefined) allowed.targetState = updates.targetState.slice(0, 2).toUpperCase();
    if (updates.targetCity !== undefined) allowed.targetCity = updates.targetCity.slice(0, 80);
    if (updates.targetZip !== undefined) allowed.targetZip = updates.targetZip.slice(0, 10);
    if (updates.imageUrls !== undefined) allowed.imageUrls = updates.imageUrls.slice(0, 5);
    if (updates.status !== undefined) allowed.status = updates.status;
    if (updates.publishMode !== undefined) allowed.publishMode = updates.publishMode;
    if (updates.confirmationRef !== undefined) allowed.confirmationRef = updates.confirmationRef.slice(0, 120);

    await updateDoc(doc(db, 'advertisements', id), allowed);
    await safeRecordAuditLog(
      ownerId,
      ownerId,
      actorEmail,
      'UPDATE_AD',
      'advertisements',
      id,
      `Updated advertisement ${id} (status: ${updates.status || 'edited'}).`
    );
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, `advertisements/${id}`);
  }
}

export async function deleteAdvertisement(id: string, ownerId: string, actorEmail: string): Promise<void> {
  assertAuthorizedAdmin();
  try {
    await deleteDoc(doc(db, 'advertisements', id));
    await safeRecordAuditLog(ownerId, ownerId, actorEmail, 'DELETE_AD', 'advertisements', id, `Deleted advertisement ${id}.`);
  } catch (err) {
    handleFirestoreError(err, OperationType.DELETE, `advertisements/${id}`);
  }
}

export async function createTemplate(
  ownerId: string,
  payload: Omit<AdvertisementTemplate, 'id' | 'ownerId' | 'createdAt' | 'updatedAt'>
): Promise<string> {
  assertAuthorizedAdmin();
  try {
    const docRef = await addDoc(collection(db, 'advertisement_templates'), {
      ownerId,
      name: payload.name.slice(0, 100),
      category: payload.category,
      titleTemplate: payload.titleTemplate.slice(0, 140),
      descriptionTemplate: payload.descriptionTemplate.slice(0, 2000),
      defaultState: payload.defaultState.slice(0, 2).toUpperCase(),
      defaultCity: payload.defaultCity.slice(0, 80),
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
    return docRef.id;
  } catch (err) {
    handleFirestoreError(err, OperationType.CREATE, 'advertisement_templates');
  }
}

export async function createAdLocation(
  ownerId: string,
  actorEmail: string,
  payload: Omit<AdvertisementLocation, 'id' | 'ownerId' | 'createdAt' | 'updatedAt'>
): Promise<string> {
  assertAuthorizedAdmin();
  const cleanAdId = (payload.adId || '').trim().slice(0, 128);
  const cleanAccountId = (payload.accountId || '').trim().slice(0, 128);
  if (!cleanAdId || !cleanAccountId) {
    throw new Error('Target location requires both a valid Advertisement ID and Account ID.');
  }
  const cleanStateCode = (payload.stateCode || 'NY').trim().slice(0, 2).toUpperCase().padEnd(2, 'X');
  const rawStateName = (payload.stateName || cleanStateCode).trim().slice(0, 60);
  const cleanStateName = rawStateName.length >= 2 ? rawStateName : cleanStateCode;
  const rawCity = (payload.city || 'New York City').trim().slice(0, 80);
  const cleanCity = rawCity.length >= 2 ? rawCity : 'US City';
  const rawZip = (payload.zipCode || '10019').trim().slice(0, 10);
  const cleanZip = rawZip.length >= 5 ? rawZip : rawZip.padEnd(5, '0');
  const rawCampaign = (payload.campaignName || `${cleanCity} Campaign`).trim().slice(0, 120);
  const cleanCampaign = rawCampaign.length >= 2 ? rawCampaign : 'US Campaign';

  try {
    const docRef = await addDoc(collection(db, 'advertisement_locations'), {
      ownerId,
      campaignName: cleanCampaign,
      adId: cleanAdId,
      accountId: cleanAccountId,
      stateCode: cleanStateCode,
      stateName: cleanStateName,
      city: cleanCity,
      zipCode: cleanZip,
      lat: typeof payload.lat === 'number' && Number.isFinite(payload.lat) ? payload.lat : 40.7128,
      lng: typeof payload.lng === 'number' && Number.isFinite(payload.lng) ? payload.lng : -74.006,
      status: payload.status || 'ACTIVE',
      environment: payload.environment === 'demo_sandbox' ? 'demo_sandbox' : 'production',
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
    await safeRecordAuditLog(
      ownerId,
      ownerId,
      actorEmail,
      'ASSIGN_LOCATION',
      'advertisement_locations',
      docRef.id,
      `Assigned campaign "${cleanCampaign}" to ${cleanCity}, ${cleanStateCode} (${cleanZip}).`
    );
    return docRef.id;
  } catch (err) {
    handleFirestoreError(err, OperationType.CREATE, 'advertisement_locations');
  }
}

export async function deleteAdLocation(id: string): Promise<void> {
  assertAuthorizedAdmin();
  try {
    await deleteDoc(doc(db, 'advertisement_locations', id));
  } catch (err) {
    handleFirestoreError(err, OperationType.DELETE, `advertisement_locations/${id}`);
  }
}

export async function submitApprovalRequest(
  ownerId: string,
  actorEmail: string,
  payload: Omit<ApprovalRequest, 'id' | 'ownerId' | 'status' | 'createdAt' | 'updatedAt'>
): Promise<string> {
  assertAuthorizedAdmin();
  try {
    const docBody: Record<string, unknown> = {
      ownerId,
      requestType: payload.requestType,
      targetId: payload.targetId.slice(0, 128),
      targetTitle: payload.targetTitle.slice(0, 160),
      accountCode: payload.accountCode.slice(0, 40),
      requestedByEmail: payload.requestedByEmail.slice(0, 160),
      status: 'PENDING',
      environment: payload.environment === 'demo_sandbox' ? 'demo_sandbox' : 'production',
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    };
    if (payload.reviewerEmail) docBody.reviewerEmail = payload.reviewerEmail.slice(0, 160);
    if (payload.reviewNotes) docBody.reviewNotes = payload.reviewNotes.slice(0, 500);
    if (payload.confirmationEvidence) docBody.confirmationEvidence = payload.confirmationEvidence.slice(0, 200);
    const docRef = await addDoc(collection(db, 'approval_requests'), docBody);
    await safeRecordAuditLog(
      ownerId,
      ownerId,
      actorEmail,
      'SUBMIT_APPROVAL',
      'approval_requests',
      docRef.id,
      `Submitted ${payload.requestType} request for "${payload.targetTitle}".`
    );
    return docRef.id;
  } catch (err) {
    handleFirestoreError(err, OperationType.CREATE, 'approval_requests');
  }
}

export async function resolveApprovalRequest(
  id: string,
  ownerId: string,
  reviewerEmail: string,
  decision: 'APPROVED' | 'REJECTED',
  reviewNotes: string,
  confirmationEvidence?: string
): Promise<void> {
  assertAuthorizedAdmin();
  try {
    await updateDoc(doc(db, 'approval_requests', id), {
      status: decision,
      reviewerEmail: reviewerEmail.slice(0, 160),
      reviewNotes: reviewNotes.slice(0, 500),
      confirmationEvidence: (confirmationEvidence || '').slice(0, 200),
      updatedAt: serverTimestamp(),
    });
    await safeRecordAuditLog(
      ownerId,
      ownerId,
      reviewerEmail,
      `APPROVAL_${decision}`,
      'approval_requests',
      id,
      `${decision} request ${id}: ${reviewNotes}`
    );
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, `approval_requests/${id}`);
  }
}

export async function createAutomationTask(
  ownerId: string,
  payload: Omit<AutomationTask, 'id' | 'ownerId' | 'createdAt' | 'updatedAt'>
): Promise<string> {
  assertAuthorizedAdmin();
  try {
    const docBody: Record<string, unknown> = {
      ownerId,
      name: payload.name.slice(0, 140),
      taskType: payload.taskType,
      targetId: (payload.targetId || 'GENERAL').slice(0, 128),
      status: payload.status,
      retryCount: Math.max(0, Math.min(10, Math.round(payload.retryCount ?? 0))),
      maxRetries: Math.max(0, Math.min(10, Math.round(payload.maxRetries ?? 3))),
      requiresManualApproval: Boolean(payload.requiresManualApproval),
      environment: payload.environment === 'demo_sandbox' ? 'demo_sandbox' : 'production',
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    };
    if (payload.scheduleCron) docBody.scheduleCron = payload.scheduleCron.slice(0, 64);
    if (payload.lastError) docBody.lastError = payload.lastError.slice(0, 500);
    const docRef = await addDoc(collection(db, 'automation_tasks'), docBody);
    return docRef.id;
  } catch (err) {
    handleFirestoreError(err, OperationType.CREATE, 'automation_tasks');
  }
}

export async function updateAutomationTask(
  id: string,
  updates: Partial<AutomationTask>
): Promise<void> {
  assertAuthorizedAdmin();
  try {
    const allowed: Record<string, unknown> = { updatedAt: serverTimestamp() };
    if (updates.status !== undefined) allowed.status = updates.status;
    if (updates.retryCount !== undefined) {
      allowed.retryCount = Math.max(0, Math.min(10, Math.round(updates.retryCount)));
    }
    if (updates.lastError !== undefined) allowed.lastError = updates.lastError.slice(0, 500);
    if (updates.scheduleCron !== undefined) allowed.scheduleCron = updates.scheduleCron.slice(0, 64);
    await updateDoc(doc(db, 'automation_tasks', id), allowed);
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, `automation_tasks/${id}`);
  }
}

export async function appendAutomationLog(
  ownerId: string,
  payload: Omit<AutomationLog, 'id' | 'ownerId' | 'createdAt'>
): Promise<void> {
  assertAuthorizedAdmin();
  try {
    await addDoc(collection(db, 'automation_logs'), {
      ownerId,
      taskId: payload.taskId.slice(0, 128),
      taskName: payload.taskName.slice(0, 140),
      taskType: payload.taskType.slice(0, 60),
      level: payload.level,
      message: payload.message.slice(0, 500),
      environment: payload.environment === 'demo_sandbox' ? 'demo_sandbox' : 'production',
      createdAt: serverTimestamp(),
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.CREATE, 'automation_logs');
  }
}

export async function saveIntegrationCredential(
  ownerId: string,
  actorEmail: string,
  payload: Omit<IntegrationCredential, 'id' | 'ownerId' | 'createdAt' | 'updatedAt'>
): Promise<string> {
  assertAuthorizedAdmin();
  try {
    const docBody: Record<string, unknown> = {
      ownerId,
      label: payload.label.slice(0, 100),
      tokenKind: payload.tokenKind,
      provider: payload.provider,
      tokenPrefix: payload.tokenPrefix.slice(0, 24),
      tokenHash: payload.tokenHash.slice(0, 128),
      status: payload.status,
      health: payload.health,
      scopes: (payload.scopes || []).slice(0, 10),
      expiresAt: payload.expiresAt.slice(0, 64),
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    };
    if (payload.expirationType) docBody.expirationType = payload.expirationType;
    if (typeof payload.neverExpires === 'boolean') docBody.neverExpires = payload.neverExpires;
    if (payload.validityDays !== undefined) {
      docBody.validityDays =
        payload.validityDays === null
          ? null
          : Math.max(1, Math.min(3650, Math.round(payload.validityDays)));
    }
    if (typeof payload.rateLimitPerMin === 'number' && Number.isFinite(payload.rateLimitPerMin)) {
      docBody.rateLimitPerMin = Math.max(1, Math.min(10000, Math.round(payload.rateLimitPerMin)));
    }
    if (typeof payload.usageCount === 'number' && Number.isFinite(payload.usageCount)) {
      docBody.usageCount = Math.max(0, Math.round(payload.usageCount));
    }

    const docRef = await addDoc(collection(db, 'integration_credentials'), docBody);
    await safeRecordAuditLog(
      ownerId,
      ownerId,
      actorEmail,
      'CREATE_TOKEN',
      'integration_credentials',
      docRef.id,
      `Created ${payload.tokenKind} "${payload.label}" (${payload.tokenPrefix}..., ${payload.neverExpires ? 'Never Expires' : `expires ${payload.expiresAt}`}).`
    );
    return docRef.id;
  } catch (err) {
    handleFirestoreError(err, OperationType.CREATE, 'integration_credentials');
  }
}

export async function updateIntegrationCredential(
  id: string,
  ownerId: string,
  actorEmail: string,
  updates: Partial<IntegrationCredential>,
  actionLabel = 'UPDATE_TOKEN'
): Promise<void> {
  assertAuthorizedAdmin();
  try {
    const allowed: Record<string, unknown> = { updatedAt: serverTimestamp() };
    if (updates.status !== undefined) allowed.status = updates.status;
    if (updates.health !== undefined) allowed.health = updates.health;
    if (updates.tokenPrefix !== undefined) allowed.tokenPrefix = updates.tokenPrefix;
    if (updates.tokenHash !== undefined) allowed.tokenHash = updates.tokenHash;
    if (updates.expiresAt !== undefined) allowed.expiresAt = updates.expiresAt;
    if (updates.expirationType !== undefined) allowed.expirationType = updates.expirationType;
    if (updates.neverExpires !== undefined) allowed.neverExpires = Boolean(updates.neverExpires);
    if (updates.validityDays !== undefined) {
      allowed.validityDays =
        updates.validityDays === null
          ? null
          : Math.max(1, Math.min(3650, Math.round(updates.validityDays)));
    }
    if (updates.rateLimitPerMin !== undefined) {
      allowed.rateLimitPerMin = Math.max(1, Math.min(10000, Math.round(updates.rateLimitPerMin)));
    }
    if (updates.revokedAt !== undefined) {
      allowed.revokedAt = updates.revokedAt ? updates.revokedAt.slice(0, 64) : deleteField();
    }
    if (updates.revocationReason !== undefined) {
      allowed.revocationReason = updates.revocationReason ? updates.revocationReason.slice(0, 300) : deleteField();
    }
    if (updates.lastUsedAt !== undefined) {
      allowed.lastUsedAt = updates.lastUsedAt ? updates.lastUsedAt.slice(0, 64) : deleteField();
    }
    if (updates.usageCount !== undefined) {
      allowed.usageCount = Math.max(0, Math.round(updates.usageCount));
    }

    await updateDoc(doc(db, 'integration_credentials', id), allowed);
    await safeRecordAuditLog(
      ownerId,
      ownerId,
      actorEmail,
      actionLabel,
      'integration_credentials',
      id,
      `${actionLabel} on credential ${id} (status: ${updates.status || 'updated'}).`
    );
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, `integration_credentials/${id}`);
  }
}

export async function updateUserRole(
  targetUid: string,
  ownerId: string,
  actorEmail: string,
  _role: UserProfile['role'],
  status: UserProfile['status']
): Promise<void> {
  assertAuthorizedAdmin();
  const safeTargetUid = sanitizeId(targetUid);
  // Single-admin enforcement: other accounts always remain read-only 'subscriber'.
  const enforcedRole: UserProfile['role'] = 'subscriber';
  try {
    await updateDoc(doc(db, 'users', safeTargetUid), {
      role: enforcedRole,
      status,
      updatedAt: serverTimestamp(),
    });
    const adminRef = doc(db, 'admins', safeTargetUid);
    await deleteDoc(adminRef).catch(() => {});
    await safeRecordAuditLog(
      ownerId,
      ownerId,
      actorEmail,
      'UPDATE_USER_STATUS',
      'users',
      safeTargetUid,
      `Updated subscriber ${safeTargetUid} status to ${status}.`
    );
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, `users/${safeTargetUid}`);
  }
}

export async function createVerificationRecord(
  ownerId: string,
  actorEmail: string,
  payload: Omit<VerificationRecord, 'id' | 'ownerId' | 'createdAt' | 'updatedAt'>
): Promise<string> {
  assertAuthorizedAdmin();
  try {
    const isDemoSim = Boolean(payload.isDemoSimulated) && payload.environment === 'demo_sandbox';
    const docBody: Record<string, unknown> = {
      ownerId,
      accountId: payload.accountId,
      accountCode: payload.accountCode.slice(0, 40),
      verificationType: payload.verificationType,
      providerName: payload.providerName.slice(0, 80),
      ageConfirmed18Plus: Boolean(payload.ageConfirmed18Plus),
      isDemoSimulated: isDemoSim,
      status: payload.status,
      environment: payload.environment,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    };

    if (payload.providerRefId) docBody.providerRefId = payload.providerRefId.slice(0, 128);
    if (payload.phoneMasked) docBody.phoneMasked = payload.phoneMasked.slice(0, 32);
    if (payload.kycDecisionNotes) docBody.kycDecisionNotes = payload.kycDecisionNotes.slice(0, 500);
    if (payload.reviewerEmail) docBody.reviewerEmail = payload.reviewerEmail.slice(0, 160);
    if (payload.expiresAt) docBody.expiresAt = payload.expiresAt.slice(0, 64);
    if (payload.verifiedAt) docBody.verifiedAt = payload.verifiedAt.slice(0, 64);
    if (payload.lastCheckedAt) docBody.lastCheckedAt = payload.lastCheckedAt.slice(0, 64);

    const docRef = await addDoc(collection(db, 'verification_records'), docBody);

    await safeRecordAuditLog(
      ownerId,
      ownerId,
      actorEmail,
      isDemoSim ? 'DEMO_SIMULATE_VERIFICATION' : 'CREATE_VERIFICATION',
      'verification_records',
      docRef.id,
      `${isDemoSim ? 'DEMO ONLY: Simulated' : 'Initiated'} ${payload.verificationType} verification (${payload.status}) for ${payload.accountCode}.`
    );

    if (payload.status === 'PENDING') {
      try {
        await addNotification(
          ownerId,
          `Verification Attention: ${payload.accountCode}`,
          `${payload.verificationType} check via ${payload.providerName} is PENDING.`,
          'info'
        );
      } catch (notifErr) {
        console.warn('Verification saved; follow-up notification skipped:', notifErr);
      }
    }

    return docRef.id;
  } catch (err) {
    handleFirestoreError(err, OperationType.CREATE, 'verification_records');
  }
}

export async function updateVerificationRecord(
  id: string,
  ownerId: string,
  actorEmail: string,
  updates: Partial<VerificationRecord>,
  actionLabel = 'UPDATE_VERIFICATION'
): Promise<void> {
  assertAuthorizedAdmin();
  try {
    const allowed: Record<string, unknown> = { updatedAt: serverTimestamp() };
    if (updates.providerName !== undefined) allowed.providerName = updates.providerName.slice(0, 80);
    if (updates.providerRefId !== undefined) allowed.providerRefId = updates.providerRefId.slice(0, 128);
    if (updates.phoneMasked !== undefined) allowed.phoneMasked = updates.phoneMasked.slice(0, 32);
    if (updates.ageConfirmed18Plus !== undefined) allowed.ageConfirmed18Plus = Boolean(updates.ageConfirmed18Plus);
    if (updates.isDemoSimulated !== undefined) allowed.isDemoSimulated = Boolean(updates.isDemoSimulated);
    if (updates.kycDecisionNotes !== undefined) allowed.kycDecisionNotes = updates.kycDecisionNotes.slice(0, 500);
    if (updates.reviewerEmail !== undefined) allowed.reviewerEmail = updates.reviewerEmail.slice(0, 160);
    if (updates.status !== undefined) allowed.status = updates.status;
    if (updates.expiresAt !== undefined) allowed.expiresAt = updates.expiresAt.slice(0, 64);
    if (updates.verifiedAt !== undefined) allowed.verifiedAt = updates.verifiedAt.slice(0, 64);
    if (updates.lastCheckedAt !== undefined) allowed.lastCheckedAt = updates.lastCheckedAt.slice(0, 64);

    await updateDoc(doc(db, 'verification_records', id), allowed);
    await safeRecordAuditLog(
      ownerId,
      ownerId,
      actorEmail,
      actionLabel,
      'verification_records',
      id,
      `${actionLabel} on verification ${id} (status: ${updates.status || 'updated'}).`
    );
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, `verification_records/${id}`);
  }
}

export async function createGmailAccount(
  ownerId: string,
  actorEmail: string,
  payload: Omit<GmailAccountRecord, 'id' | 'ownerId' | 'createdAt' | 'updatedAt'>
): Promise<string> {
  assertAuthorizedAdmin();
  const cleanEmail = normalizeEmailAddress(
    payload.email,
    'gmail.com',
    `gmail.${Date.now().toString(36).slice(-4)}`
  );
  try {
    const docBody: Record<string, unknown> = {
      ownerId,
      email: cleanEmail,
      provider: (payload.provider || 'gmail.com').trim().slice(0, 80),
      status: payload.status || 'ACTIVE',
      oauthConnected: Boolean(payload.oauthConnected),
      connectionHealth: payload.connectionHealth || 'NEEDS_REAUTH',
      lastUpdatedAt: new Date().toISOString(),
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    };
    if (payload.credentialId) docBody.credentialId = payload.credentialId.slice(0, 128);
    if (payload.linkedMegaAccountId) docBody.linkedMegaAccountId = payload.linkedMegaAccountId.slice(0, 128);
    if (payload.linkedUsMailId) docBody.linkedUsMailId = payload.linkedUsMailId.slice(0, 128);
    if (payload.notes) docBody.notes = payload.notes.slice(0, 500);

    const docRef = await addDoc(collection(db, 'gmail_accounts'), docBody);
    await safeRecordAuditLog(
      ownerId,
      ownerId,
      actorEmail,
      'CREATE_GMAIL_ACCOUNT',
      'gmail_accounts',
      docRef.id,
      `Added Gmail account ${cleanEmail} (${docBody.status}).`
    );
    return docRef.id;
  } catch (err) {
    handleFirestoreError(err, OperationType.CREATE, 'gmail_accounts');
  }
}

export async function updateGmailAccount(
  id: string,
  ownerId: string,
  actorEmail: string,
  updates: Partial<GmailAccountRecord>
): Promise<void> {
  assertAuthorizedAdmin();
  try {
    const allowed: Record<string, unknown> = {
      lastUpdatedAt: new Date().toISOString(),
      updatedAt: serverTimestamp(),
    };
    if (updates.email !== undefined) allowed.email = updates.email.trim().slice(0, 160);
    if (updates.provider !== undefined) allowed.provider = updates.provider.trim().slice(0, 80);
    if (updates.status !== undefined) allowed.status = updates.status;
    if (updates.oauthConnected !== undefined) allowed.oauthConnected = Boolean(updates.oauthConnected);
    if (updates.connectionHealth !== undefined) allowed.connectionHealth = updates.connectionHealth;
    if (updates.credentialId !== undefined) {
      allowed.credentialId = updates.credentialId ? updates.credentialId.slice(0, 128) : deleteField();
    }
    if (updates.linkedMegaAccountId !== undefined) {
      allowed.linkedMegaAccountId = updates.linkedMegaAccountId ? updates.linkedMegaAccountId.slice(0, 128) : deleteField();
    }
    if (updates.linkedUsMailId !== undefined) {
      allowed.linkedUsMailId = updates.linkedUsMailId ? updates.linkedUsMailId.slice(0, 128) : deleteField();
    }
    if (updates.notes !== undefined) allowed.notes = updates.notes.slice(0, 500);

    await updateDoc(doc(db, 'gmail_accounts', id), allowed);
    await safeRecordAuditLog(
      ownerId,
      ownerId,
      actorEmail,
      updates.status === 'ACTIVE'
        ? 'ACTIVATE_GMAIL_ACCOUNT'
        : updates.status === 'INACTIVE'
        ? 'DEACTIVATE_GMAIL_ACCOUNT'
        : 'UPDATE_GMAIL_ACCOUNT',
      'gmail_accounts',
      id,
      `Updated Gmail record ${updates.email || id}${updates.status ? ` (status: ${updates.status})` : ''}.`
    );
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, `gmail_accounts/${id}`);
  }
}

export async function deleteGmailAccount(
  id: string,
  ownerId: string,
  actorEmail: string,
  emailLabel: string
): Promise<void> {
  assertAuthorizedAdmin();
  try {
    await deleteDoc(doc(db, 'gmail_accounts', id));
    await safeRecordAuditLog(
      ownerId,
      ownerId,
      actorEmail,
      'DELETE_GMAIL_ACCOUNT',
      'gmail_accounts',
      id,
      `Removed Gmail record ${emailLabel}.`
    );
  } catch (err) {
    handleFirestoreError(err, OperationType.DELETE, `gmail_accounts/${id}`);
  }
}

export async function createUsMailAccount(
  ownerId: string,
  actorEmail: string,
  payload: Omit<UsMailAccountRecord, 'id' | 'ownerId' | 'createdAt' | 'updatedAt'>
): Promise<string> {
  assertAuthorizedAdmin();
  const cleanEmail = normalizeEmailAddress(
    payload.email,
    'usmail.com',
    `usmail.${Date.now().toString(36).slice(-4)}`
  );
  try {
    const docBody: Record<string, unknown> = {
      ownerId,
      email: cleanEmail,
      provider: (payload.provider || 'usmail.com').trim().slice(0, 80),
      status: payload.status || 'ACTIVE',
      lastUpdatedAt: new Date().toISOString(),
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    };
    if (payload.credentialId) docBody.credentialId = payload.credentialId.slice(0, 128);
    if (payload.linkedGmailId) docBody.linkedGmailId = payload.linkedGmailId.slice(0, 128);
    if (payload.linkedMegaAccountId) docBody.linkedMegaAccountId = payload.linkedMegaAccountId.slice(0, 128);
    if (payload.assignedIpId) docBody.assignedIpId = payload.assignedIpId.slice(0, 128);
    if (payload.notes) docBody.notes = payload.notes.slice(0, 500);

    const docRef = await addDoc(collection(db, 'us_mail_accounts'), docBody);
    await safeRecordAuditLog(
      ownerId,
      ownerId,
      actorEmail,
      'CREATE_USMAIL_ACCOUNT',
      'us_mail_accounts',
      docRef.id,
      `Added US Mail account ${cleanEmail} (${docBody.status}).`
    );
    return docRef.id;
  } catch (err) {
    handleFirestoreError(err, OperationType.CREATE, 'us_mail_accounts');
  }
}

export async function updateUsMailAccount(
  id: string,
  ownerId: string,
  actorEmail: string,
  updates: Partial<UsMailAccountRecord>
): Promise<void> {
  assertAuthorizedAdmin();
  try {
    const allowed: Record<string, unknown> = {
      lastUpdatedAt: new Date().toISOString(),
      updatedAt: serverTimestamp(),
    };
    if (updates.email !== undefined) allowed.email = updates.email.trim().slice(0, 160);
    if (updates.provider !== undefined) allowed.provider = updates.provider.trim().slice(0, 80);
    if (updates.status !== undefined) allowed.status = updates.status;
    if (updates.credentialId !== undefined) {
      allowed.credentialId = updates.credentialId ? updates.credentialId.slice(0, 128) : deleteField();
    }
    if (updates.linkedGmailId !== undefined) {
      allowed.linkedGmailId = updates.linkedGmailId ? updates.linkedGmailId.slice(0, 128) : deleteField();
    }
    if (updates.linkedMegaAccountId !== undefined) {
      allowed.linkedMegaAccountId = updates.linkedMegaAccountId ? updates.linkedMegaAccountId.slice(0, 128) : deleteField();
    }
    if (updates.assignedIpId !== undefined) {
      allowed.assignedIpId = updates.assignedIpId ? updates.assignedIpId.slice(0, 128) : deleteField();
    }
    if (updates.notes !== undefined) allowed.notes = updates.notes.slice(0, 500);

    await updateDoc(doc(db, 'us_mail_accounts', id), allowed);
    await safeRecordAuditLog(
      ownerId,
      ownerId,
      actorEmail,
      'UPDATE_USMAIL_ACCOUNT',
      'us_mail_accounts',
      id,
      `Updated US Mail record ${updates.email || id}.`
    );
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, `us_mail_accounts/${id}`);
  }
}

export async function deleteUsMailAccount(
  id: string,
  ownerId: string,
  actorEmail: string,
  emailLabel: string
): Promise<void> {
  assertAuthorizedAdmin();
  try {
    await deleteDoc(doc(db, 'us_mail_accounts', id));
    await safeRecordAuditLog(
      ownerId,
      ownerId,
      actorEmail,
      'DELETE_USMAIL_ACCOUNT',
      'us_mail_accounts',
      id,
      `Removed US Mail record ${emailLabel}.`
    );
  } catch (err) {
    handleFirestoreError(err, OperationType.DELETE, `us_mail_accounts/${id}`);
  }
}

export async function createAuthorizedIp(
  ownerId: string,
  actorEmail: string,
  payload: Omit<AuthorizedIpRecord, 'id' | 'ownerId' | 'createdAt' | 'updatedAt'>
): Promise<string> {
  assertAuthorizedAdmin();
  try {
    const docBody: Record<string, unknown> = {
      ownerId,
      ipAddress: payload.ipAddress.trim().slice(0, 64),
      ipVersion: payload.ipVersion,
      proxyLabel: (payload.proxyLabel || 'Authorized IP').trim().slice(0, 80),
      status: payload.status || 'ACTIVE',
      enforceLoginRestriction: Boolean(payload.enforceLoginRestriction),
      lastConnectionStatus: payload.lastConnectionStatus || 'NEVER',
      connectionStatus: payload.connectionStatus || (payload.status === 'ACTIVE' ? 'ONLINE' : 'OFFLINE'),
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    };
    if (payload.proxyReference) docBody.proxyReference = payload.proxyReference.trim().slice(0, 60);
    if (payload.associatedAccountId) docBody.associatedAccountId = payload.associatedAccountId.slice(0, 128);
    if (payload.associatedAccountLabel) docBody.associatedAccountLabel = payload.associatedAccountLabel.slice(0, 120);
    if (payload.associatedGmailId) docBody.associatedGmailId = payload.associatedGmailId.slice(0, 128);
    if (payload.associatedGmailEmail) docBody.associatedGmailEmail = payload.associatedGmailEmail.slice(0, 160);
    if (payload.lastConnectionAt) docBody.lastConnectionAt = payload.lastConnectionAt.slice(0, 64);
    if (payload.notes) docBody.notes = payload.notes.slice(0, 500);

    const docRef = await addDoc(collection(db, 'authorized_ips'), docBody);
    await safeRecordAuditLog(
      ownerId,
      ownerId,
      actorEmail,
      'ADD_AUTHORIZED_IP',
      'authorized_ips',
      docRef.id,
      `Registered ${payload.ipVersion} address ${docBody.ipAddress} (${docBody.proxyLabel}${docBody.proxyReference ? ` · Ref ${docBody.proxyReference}` : ''}).`
    );
    return docRef.id;
  } catch (err) {
    handleFirestoreError(err, OperationType.CREATE, 'authorized_ips');
  }
}

export async function updateAuthorizedIp(
  id: string,
  ownerId: string,
  actorEmail: string,
  updates: Partial<AuthorizedIpRecord>
): Promise<void> {
  assertAuthorizedAdmin();
  try {
    const allowed: Record<string, unknown> = { updatedAt: serverTimestamp() };
    if (updates.ipAddress !== undefined) allowed.ipAddress = updates.ipAddress.trim().slice(0, 64);
    if (updates.ipVersion !== undefined) allowed.ipVersion = updates.ipVersion;
    if (updates.proxyLabel !== undefined) allowed.proxyLabel = updates.proxyLabel.trim().slice(0, 80);
    if (updates.proxyReference !== undefined) {
      allowed.proxyReference = updates.proxyReference ? updates.proxyReference.trim().slice(0, 60) : deleteField();
    }
    if (updates.associatedAccountId !== undefined) {
      allowed.associatedAccountId = updates.associatedAccountId ? updates.associatedAccountId.slice(0, 128) : deleteField();
    }
    if (updates.associatedAccountLabel !== undefined) {
      allowed.associatedAccountLabel = updates.associatedAccountLabel ? updates.associatedAccountLabel.slice(0, 120) : deleteField();
    }
    if (updates.associatedGmailId !== undefined) {
      allowed.associatedGmailId = updates.associatedGmailId ? updates.associatedGmailId.slice(0, 128) : deleteField();
    }
    if (updates.associatedGmailEmail !== undefined) {
      allowed.associatedGmailEmail = updates.associatedGmailEmail ? updates.associatedGmailEmail.slice(0, 160) : deleteField();
    }
    if (updates.connectionStatus !== undefined) allowed.connectionStatus = updates.connectionStatus;
    if (updates.status !== undefined) allowed.status = updates.status;
    if (updates.enforceLoginRestriction !== undefined) {
      allowed.enforceLoginRestriction = Boolean(updates.enforceLoginRestriction);
    }
    if (updates.lastConnectionAt !== undefined) allowed.lastConnectionAt = updates.lastConnectionAt.slice(0, 64);
    if (updates.lastConnectionStatus !== undefined) allowed.lastConnectionStatus = updates.lastConnectionStatus;
    if (updates.notes !== undefined) allowed.notes = updates.notes.slice(0, 500);

    await updateDoc(doc(db, 'authorized_ips', id), allowed);
    await safeRecordAuditLog(
      ownerId,
      ownerId,
      actorEmail,
      updates.status === 'REVOKED' ? 'REVOKE_IP' : 'UPDATE_AUTHORIZED_IP',
      'authorized_ips',
      id,
      `${updates.status === 'REVOKED' ? 'Revoked' : 'Updated'} IP entry ${updates.ipAddress || id}.`
    );
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, `authorized_ips/${id}`);
  }
}

export async function deleteAuthorizedIp(
  id: string,
  ownerId: string,
  actorEmail: string,
  ipLabel: string
): Promise<void> {
  assertAuthorizedAdmin();
  try {
    await deleteDoc(doc(db, 'authorized_ips', id));
    await safeRecordAuditLog(
      ownerId,
      ownerId,
      actorEmail,
      'DELETE_AUTHORIZED_IP',
      'authorized_ips',
      id,
      `Deleted IP authorization entry ${ipLabel}.`
    );
  } catch (err) {
    handleFirestoreError(err, OperationType.DELETE, `authorized_ips/${id}`);
  }
}

export async function recordIpAccessLog(
  ownerId: string,
  payload: Omit<IpAccessLogRecord, 'id' | 'ownerId' | 'createdAt'>
): Promise<void> {
  assertAuthorizedAdmin();
  try {
    const body: Record<string, unknown> = {
      ownerId,
      ipAddress: (payload.ipAddress || 'unknown').slice(0, 64),
      ipVersion: payload.ipVersion || 'UNKNOWN',
      actorEmail: (payload.actorEmail || 'unknown').slice(0, 160),
      outcome: payload.outcome,
      reason: payload.reason.slice(0, 300),
      recordedAt: payload.recordedAt || new Date().toISOString(),
      createdAt: serverTimestamp(),
    };
    if (payload.accountCode) body.accountCode = payload.accountCode.slice(0, 60);
    await addDoc(collection(db, 'ip_access_logs'), body);
  } catch (err) {
    console.warn('Non-fatal ip_access_logs write skipped:', err);
  }
}

export async function saveEncryptedCredentialEnvelope(
  ownerId: string,
  payload: Omit<EncryptedCredentialRecord, 'id' | 'ownerId' | 'createdAt' | 'updatedAt'>
): Promise<string> {
  assertAuthorizedAdmin();
  const trimmedLabel = (payload.accountLabel || '').trim().slice(0, 160);
  const safeAccountLabel = trimmedLabel.length >= 2 ? trimmedLabel : 'Account Credential';
  try {
    const docRef = await addDoc(collection(db, 'account_credentials'), {
      ownerId,
      credentialType: payload.credentialType,
      accountLabel: safeAccountLabel,
      ciphertext: payload.ciphertext,
      iv: payload.iv,
      authTag: payload.authTag,
      algorithm: payload.algorithm,
      keyVersion: payload.keyVersion,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
    return docRef.id;
  } catch (err) {
    handleFirestoreError(err, OperationType.CREATE, 'account_credentials');
  }
}

export async function getEncryptedCredentialEnvelope(id: string): Promise<EncryptedCredentialRecord | null> {
  assertAuthorizedAdmin();
  try {
    const snap = await getDoc(doc(db, 'account_credentials', id));
    if (snap.exists()) {
      return {
        id: snap.id,
        ...(snap.data() as Omit<EncryptedCredentialRecord, 'id'>),
      };
    }
    if (!isCustomAdminWorkspaceMode() && isApiBackendConfigured()) {
      const wsSnap = await adminWorkspaceGetDoc('account_credentials', id).catch(() => null);
      if (wsSnap && wsSnap.exists()) {
        return {
          id: wsSnap.id,
          ...(wsSnap.data() as Omit<EncryptedCredentialRecord, 'id'>),
        };
      }
    }
    return null;
  } catch (err) {
    if (!isCustomAdminWorkspaceMode() && isApiBackendConfigured()) {
      const wsSnap = await adminWorkspaceGetDoc('account_credentials', id).catch(() => null);
      if (wsSnap && wsSnap.exists()) {
        return {
          id: wsSnap.id,
          ...(wsSnap.data() as Omit<EncryptedCredentialRecord, 'id'>),
        };
      }
    }
    handleFirestoreError(err, OperationType.GET, `account_credentials/${id}`);
  }
}

export async function createAutomationWorkflow(
  ownerId: string,
  actorEmail: string,
  payload: Omit<AutomationWorkflow, 'id' | 'ownerId' | 'createdAt' | 'updatedAt'>
): Promise<string> {
  assertAuthorizedAdmin();
  try {
    const docBody: Record<string, unknown> = {
      ownerId,
      workflowName: payload.workflowName.trim().slice(0, 140),
      accountRef: payload.accountRef.trim().slice(0, 160),
      platform: payload.platform,
      trigger: payload.trigger,
      status: payload.status,
      progressPercent: Math.max(0, Math.min(100, Math.round(payload.progressPercent))),
      environment: payload.environment,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    };
    if (payload.accountId) docBody.accountId = payload.accountId.slice(0, 128);
    if (payload.gmailAccountId) docBody.gmailAccountId = payload.gmailAccountId.slice(0, 128);
    if (payload.gmailEmail) docBody.gmailEmail = payload.gmailEmail.slice(0, 160);
    if (payload.setupStage) docBody.setupStage = payload.setupStage.slice(0, 120);
    if (payload.startedAt) docBody.startedAt = payload.startedAt.slice(0, 64);
    if (payload.completedAt) docBody.completedAt = payload.completedAt.slice(0, 64);
    if (payload.lastActivityAt) docBody.lastActivityAt = payload.lastActivityAt.slice(0, 64);
    if (payload.executionResult) docBody.executionResult = payload.executionResult.slice(0, 400);
    if (payload.lastError) docBody.lastError = payload.lastError.slice(0, 500);
    if (typeof payload.manualCompleted === 'boolean') docBody.manualCompleted = payload.manualCompleted;
    if (typeof payload.oauthConnected === 'boolean') docBody.oauthConnected = payload.oauthConnected;

    const docRef = await addDoc(collection(db, 'automation_workflows'), docBody);
    await safeRecordAuditLog(
      ownerId,
      ownerId,
      actorEmail,
      'CREATE_WORKFLOW',
      'automation_workflows',
      docRef.id,
      `Created ${payload.platform} workflow "${docBody.workflowName}" for ${docBody.accountRef}.`
    );
    return docRef.id;
  } catch (err) {
    handleFirestoreError(err, OperationType.CREATE, 'automation_workflows');
  }
}

export async function updateAutomationWorkflow(
  id: string,
  ownerId: string,
  actorEmail: string,
  updates: Partial<AutomationWorkflow>
): Promise<void> {
  assertAuthorizedAdmin();
  try {
    const allowed: Record<string, unknown> = { updatedAt: serverTimestamp() };
    if (updates.workflowName !== undefined) allowed.workflowName = updates.workflowName.trim().slice(0, 140);
    if (updates.accountRef !== undefined) allowed.accountRef = updates.accountRef.trim().slice(0, 160);
    if (updates.accountId !== undefined) {
      allowed.accountId = updates.accountId ? updates.accountId.slice(0, 128) : deleteField();
    }
    if (updates.gmailAccountId !== undefined) {
      allowed.gmailAccountId = updates.gmailAccountId ? updates.gmailAccountId.slice(0, 128) : deleteField();
    }
    if (updates.gmailEmail !== undefined) {
      allowed.gmailEmail = updates.gmailEmail ? updates.gmailEmail.slice(0, 160) : deleteField();
    }
    if (updates.trigger !== undefined) allowed.trigger = updates.trigger;
    if (updates.status !== undefined) allowed.status = updates.status;
    if (updates.progressPercent !== undefined) {
      allowed.progressPercent = Math.max(0, Math.min(100, Math.round(updates.progressPercent)));
    }
    if (updates.setupStage !== undefined) {
      allowed.setupStage = updates.setupStage ? updates.setupStage.slice(0, 120) : deleteField();
    }
    if (updates.startedAt !== undefined) {
      allowed.startedAt = updates.startedAt ? updates.startedAt.slice(0, 64) : deleteField();
    }
    if (updates.completedAt !== undefined) {
      allowed.completedAt = updates.completedAt ? updates.completedAt.slice(0, 64) : deleteField();
    }
    if (updates.lastActivityAt !== undefined) {
      allowed.lastActivityAt = updates.lastActivityAt ? updates.lastActivityAt.slice(0, 64) : deleteField();
    }
    if (updates.executionResult !== undefined) {
      allowed.executionResult = updates.executionResult ? updates.executionResult.slice(0, 400) : deleteField();
    }
    if (updates.lastError !== undefined) {
      allowed.lastError = updates.lastError ? updates.lastError.slice(0, 500) : deleteField();
    }
    if (updates.manualCompleted !== undefined) allowed.manualCompleted = Boolean(updates.manualCompleted);
    if (updates.oauthConnected !== undefined) allowed.oauthConnected = Boolean(updates.oauthConnected);

    await updateDoc(doc(db, 'automation_workflows', id), allowed);
    await safeRecordAuditLog(
      ownerId,
      ownerId,
      actorEmail,
      'UPDATE_WORKFLOW',
      'automation_workflows',
      id,
      `Workflow ${id} transitioned to ${updates.status || 'updated'}.`
    );
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, `automation_workflows/${id}`);
  }
}

export async function deleteAutomationWorkflow(id: string): Promise<void> {
  assertAuthorizedAdmin();
  try {
    await deleteDoc(doc(db, 'automation_workflows', id));
  } catch (err) {
    handleFirestoreError(err, OperationType.DELETE, `automation_workflows/${id}`);
  }
}

export async function recordAutomationExecution(
  ownerId: string,
  payload: Omit<AutomationExecution, 'id' | 'ownerId' | 'createdAt'>
): Promise<string> {
  assertAuthorizedAdmin();
  try {
    const docBody: Record<string, unknown> = {
      ownerId,
      workflowId: payload.workflowId.slice(0, 128),
      workflowName: payload.workflowName.slice(0, 140),
      accountRef: payload.accountRef.slice(0, 160),
      platform: payload.platform,
      trigger: payload.trigger,
      status: payload.status,
      summary: payload.summary.slice(0, 500),
      startedAt: payload.startedAt.slice(0, 64),
      createdAt: serverTimestamp(),
    };
    if (payload.errorMessage) docBody.errorMessage = payload.errorMessage.slice(0, 500);
    if (payload.actorEmail) docBody.actorEmail = payload.actorEmail.slice(0, 160);
    if (payload.completedAt) docBody.completedAt = payload.completedAt.slice(0, 64);
    if (payload.environment) docBody.environment = payload.environment;

    const ref = await addDoc(collection(db, 'automation_executions'), docBody);
    return ref.id;
  } catch (err) {
    handleFirestoreError(err, OperationType.CREATE, 'automation_executions');
  }
}

export async function recordTokenRevocation(
  ownerId: string,
  payload: Omit<TokenRevocationRecord, 'id' | 'ownerId' | 'createdAt'>
): Promise<string> {
  assertAuthorizedAdmin();
  try {
    const ref = await addDoc(collection(db, 'token_revocations'), {
      ownerId,
      tokenId: payload.tokenId.slice(0, 128),
      tokenLabel: payload.tokenLabel.slice(0, 100),
      tokenPrefix: payload.tokenPrefix.slice(0, 24),
      revokedByEmail: payload.revokedByEmail.slice(0, 160),
      reason: payload.reason.slice(0, 300),
      revokedAt: payload.revokedAt.slice(0, 64),
      createdAt: serverTimestamp(),
    });
    return ref.id;
  } catch (err) {
    handleFirestoreError(err, OperationType.CREATE, 'token_revocations');
  }
}

export async function recordTokenUsageLog(
  ownerId: string,
  payload: Omit<TokenUsageLogRecord, 'id' | 'ownerId' | 'createdAt'>
): Promise<void> {
  assertAuthorizedAdmin();
  try {
    const docBody: Record<string, unknown> = {
      ownerId,
      tokenId: payload.tokenId.slice(0, 128),
      tokenLabel: payload.tokenLabel.slice(0, 100),
      action: payload.action.slice(0, 80),
      outcome: payload.outcome,
      actorEmail: payload.actorEmail.slice(0, 160),
      recordedAt: payload.recordedAt.slice(0, 64),
      createdAt: serverTimestamp(),
    };
    if (payload.scopeChecked) docBody.scopeChecked = payload.scopeChecked.slice(0, 120);
    if (payload.clientIp) docBody.clientIp = payload.clientIp.slice(0, 64);
    if (payload.details) docBody.details = payload.details.slice(0, 300);

    await addDoc(collection(db, 'token_usage_logs'), docBody);
  } catch (err) {
    console.warn('Non-fatal token_usage_logs write skipped:', err);
  }
}

function isDemoEmailOrStubClient(
  rawEmail: unknown,
  extra?: { code?: unknown; env?: unknown; label?: unknown }
): boolean {
  const email = typeof rawEmail === 'string' ? rawEmail.trim().toLowerCase() : '';
  const code = typeof extra?.code === 'string' ? extra.code.trim().toUpperCase() : '';
  const label = typeof extra?.label === 'string' ? extra.label.trim().toLowerCase() : '';

  // Strictly protect live production accounts and authorized Super Admin
  if (
    email === 'irenekodhek@gmail.com' ||
    email === 'irenekodhek@usmail.com' ||
    email === 'ochiengzue@gmail.com' ||
    email === 'ochiengzue@usmail.com' ||
    email === 'hpokenya@gmail.com'
  ) {
    return false;
  }

  if (code.startsWith('MP-DEMO-') || code.startsWith('DEMO-') || code.startsWith('MP-AUTO-10')) return true;
  if (
    email.endsWith('@example.com') ||
    email.endsWith('@placeholder.megamanager.local') ||
    email === 'maya.luxe.ops@gmail.com' ||
    email === 'elena.hart.ops@gmail.com' ||
    email === 'chloe.vance.ops@gmail.com' ||
    email === 'amber.lane.ny@gmail.com' ||
    email === 'amber.lane.ny@usmail.com'
  ) {
    return true;
  }
  if (label.startsWith('mp-demo-') || label.includes('@example.com')) return true;
  return false;
}

/**
 * Automatically and permanently saves a verified, US-residency-permitted user's
 * Continue-with-Google email record into `gmail_accounts/signin_${safeUid}`.
 * Never invoked for blocked/rejected non-US logins without US VPN.
 */
export async function syncSignedInUserEmailRecord(
  uid: string,
  email: string,
  displayName: string,
  oauthConnected: boolean
): Promise<void> {
  const cleanEmail = email.trim().slice(0, 160);
  if (cleanEmail.length < 5 || !cleanEmail.includes('@')) return;
  const safeUid = sanitizeId(uid);
  if (!safeUid) return;
  const docId = `signin_${safeUid}`;
  const gmailRef = doc(db, 'gmail_accounts', docId);
  const domainPart = (cleanEmail.split('@')[1] || 'gmail.com').trim();
  const provider = (domainPart.length >= 2 ? domainPart : 'gmail.com').slice(0, 80);
  const nowIso = new Date().toISOString();
  const cleanNotes = `Signed in via Continue with Google (${(displayName || cleanEmail).trim().slice(0, 80)})`.slice(
    0,
    500
  );

  try {
    const snap = await getDoc(gmailRef);
    if (!snap.exists()) {
      await setDoc(gmailRef, {
        ownerId: safeUid,
        email: cleanEmail,
        provider,
        status: 'ACTIVE',
        oauthConnected: Boolean(oauthConnected),
        connectionHealth: oauthConnected ? 'HEALTHY' : 'NEEDS_REAUTH',
        lastUpdatedAt: nowIso,
        notes: cleanNotes,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    } else {
      const existing = snap.data() as Partial<GmailAccountRecord>;
      await updateDoc(gmailRef, {
        ownerId: existing.ownerId || safeUid,
        email: cleanEmail,
        provider,
        status: existing.status || 'ACTIVE',
        oauthConnected: Boolean(oauthConnected),
        connectionHealth: oauthConnected ? 'HEALTHY' : existing.connectionHealth || 'NEEDS_REAUTH',
        lastUpdatedAt: nowIso,
        notes: cleanNotes,
        updatedAt: serverTimestamp(),
      });
    }
  } catch (err) {
    console.warn('Verified sign-in Gmail record sync skipped:', err);
  }
}

export async function persistGoogleLoginRecordToFirestore(
  record: GoogleLoginRecord
): Promise<{ syncedToFirestore: boolean; rulesPublishRequired: boolean }> {
  if (!auth.currentUser || isCustomAdminWorkspaceMode()) {
    return { syncedToFirestore: false, rulesPublishRequired: false };
  }
  const safeId = sanitizeId(record.id || `glogin_${Date.now()}`);
  const safeUid = sanitizeId(record.ownerId || auth.currentUser.uid);
  if (!safeId || !safeUid) {
    return { syncedToFirestore: false, rulesPublishRequired: false };
  }
  const payload: Record<string, unknown> = {
    ownerId: safeUid,
    uid: sanitizeId(record.uid || safeUid),
    fullName: (record.fullName || 'Google User').slice(0, 120),
    gmailAddress: (record.gmailAddress || '').trim().toLowerCase().slice(0, 160),
    emailVerified: Boolean(record.emailVerified),
    identitySource: record.identitySource || 'firebase_id_token',
    publicIp: (record.publicIp || '127.0.0.1').slice(0, 64),
    ipVersion: record.ipVersion || 'UNKNOWN',
    countryCode: (record.countryCode || 'US').slice(0, 16),
    region: (record.region || '').slice(0, 100),
    city: (record.city || '').slice(0, 100),
    isp: (record.isp || 'Unknown ISP').slice(0, 160),
    organization: (record.organization || record.isp || 'Unknown ISP').slice(0, 160),
    asn: (record.asn || '').slice(0, 40),
    isVpn: Boolean(record.isVpn),
    isProxy: Boolean(record.isProxy),
    isTor: Boolean(record.isTor),
    isDatacenter: Boolean(record.isDatacenter),
    vpnOrProxyDetected: Boolean(record.vpnOrProxyDetected),
    detectionLabel: (record.detectionLabel || 'Residential / Direct').slice(0, 80),
    intelligenceSource: record.intelligenceSource || 'geoip-lite',
    isUsResident: Boolean(record.isUsResident),
    accessAllowed: Boolean(record.accessAllowed),
    loggedInAt: (record.loggedInAt || new Date().toISOString()).slice(0, 64),
    createdAt: fsServerTimestamp(),
  };
  if (record.avatarUrl) payload.avatarUrl = record.avatarUrl.slice(0, 400);
  if (record.vpnService) payload.vpnService = record.vpnService.slice(0, 120);

  try {
    const ref = doc(db, 'google_login_records', safeId);
    const snap = await fsGetDoc(ref);
    if (!snap.exists()) {
      await fsSetDoc(ref, payload);
    }
    return { syncedToFirestore: true, rulesPublishRequired: false };
  } catch (err) {
    if (isPermissionDeniedError(err)) {
      return { syncedToFirestore: false, rulesPublishRequired: true };
    }
    console.warn('Non-fatal google_login_records Firestore write skipped:', err);
    return { syncedToFirestore: false, rulesPublishRequired: false };
  }
}

const FIRESTORE_COLLECTION_ALLOWED_KEYS: Record<string, readonly string[]> = {
  account_credentials: [
    'ownerId', 'credentialType', 'accountLabel', 'ciphertext', 'iv',
    'authTag', 'algorithm', 'keyVersion', 'createdAt', 'updatedAt',
  ],
  authorized_ips: [
    'ownerId', 'ipAddress', 'ipVersion', 'proxyLabel', 'proxyReference',
    'associatedAccountId', 'associatedAccountLabel', 'associatedGmailId', 'associatedGmailEmail',
    'connectionStatus', 'status', 'enforceLoginRestriction',
    'lastConnectionAt', 'lastConnectionStatus', 'notes', 'createdAt', 'updatedAt',
  ],
  gmail_accounts: [
    'ownerId', 'email', 'provider', 'status', 'oauthConnected', 'connectionHealth',
    'credentialId', 'linkedMegaAccountId', 'linkedUsMailId', 'lastUpdatedAt', 'notes',
    'createdAt', 'updatedAt',
  ],
  us_mail_accounts: [
    'ownerId', 'email', 'provider', 'status', 'credentialId', 'linkedGmailId',
    'linkedMegaAccountId', 'assignedIpId', 'lastUpdatedAt', 'notes', 'createdAt', 'updatedAt',
  ],
  advertiser_accounts: [
    'ownerId', 'accountCode', 'advertiserName', 'businessIdentifier', 'email',
    'status', 'verificationStatus', 'availabilityStatus',
    'primaryState', 'primaryCity', 'targetZip', 'environment',
    'tokenBalance', 'profileTokenPrefix', 'age', 'mobileNumber', 'profilePhotoUrl',
    'notes', 'lastSyncedAt', 'megaCredentialId',
    'gmailAccountId', 'gmailProvider', 'gmailEmail', 'gmailCredentialId',
    'usMailAccountId', 'usMailEmail', 'usMailCredentialId',
    'assignedIpId', 'assignedIpAddress', 'proxyReference', 'ipRestrictionEnabled', 'archived',
    'createdAt', 'updatedAt',
  ],
  integration_credentials: [
    'ownerId', 'label', 'tokenKind', 'provider', 'tokenPrefix', 'tokenHash',
    'status', 'health', 'scopes', 'expiresAt',
    'expirationType', 'neverExpires', 'validityDays', 'rateLimitPerMin',
    'revokedAt', 'revocationReason', 'lastUsedAt', 'usageCount',
    'createdAt', 'updatedAt',
  ],
  advertisements: [
    'ownerId', 'title', 'category', 'description', 'accountId', 'accountCode',
    'targetState', 'targetCity', 'targetZip', 'imageUrls', 'status', 'publishMode',
    'confirmationRef', 'environment', 'createdAt', 'updatedAt',
  ],
  advertisement_locations: [
    'ownerId', 'campaignName', 'adId', 'accountId', 'stateCode', 'stateName',
    'city', 'zipCode', 'lat', 'lng', 'status', 'environment', 'createdAt', 'updatedAt',
  ],
  advertisement_templates: [
    'ownerId', 'name', 'category', 'titleTemplate', 'descriptionTemplate',
    'defaultState', 'defaultCity', 'createdAt', 'updatedAt',
  ],
  email_connections: [
    'ownerId', 'email', 'provider', 'connectionHealth', 'verificationStatus',
    'confirmationMessageCount', 'lastCheckedAt', 'environment', 'createdAt', 'updatedAt',
  ],
  automation_tasks: [
    'ownerId', 'name', 'taskType', 'targetId', 'status', 'scheduleCron',
    'retryCount', 'maxRetries', 'lastError', 'requiresManualApproval', 'environment',
    'createdAt', 'updatedAt',
  ],
  automation_workflows: [
    'ownerId', 'workflowName', 'accountRef', 'accountId', 'gmailAccountId', 'gmailEmail',
    'platform', 'trigger', 'status', 'progressPercent', 'setupStage',
    'startedAt', 'completedAt', 'lastActivityAt', 'executionResult', 'lastError',
    'manualCompleted', 'oauthConnected', 'environment', 'createdAt', 'updatedAt',
  ],
  approval_requests: [
    'ownerId', 'requestType', 'targetId', 'targetTitle', 'accountCode', 'requestedByEmail',
    'status', 'reviewerEmail', 'reviewNotes', 'confirmationEvidence', 'environment',
    'createdAt', 'updatedAt',
  ],
  notifications: ['ownerId', 'title', 'message', 'severity', 'read', 'createdAt', 'updatedAt'],
  verification_records: [
    'ownerId', 'accountId', 'accountCode', 'verificationType', 'providerName',
    'providerRefId', 'phoneMasked', 'ageConfirmed18Plus', 'isDemoSimulated', 'kycDecisionNotes',
    'reviewerEmail', 'status', 'expiresAt', 'verifiedAt', 'lastCheckedAt',
    'environment', 'createdAt', 'updatedAt',
  ],
  google_login_records: [
    'ownerId', 'uid', 'fullName', 'gmailAddress', 'emailVerified', 'avatarUrl',
    'identitySource', 'publicIp', 'ipVersion', 'countryCode', 'region', 'city',
    'isp', 'organization', 'asn', 'isVpn', 'isProxy', 'isTor', 'isDatacenter',
    'vpnOrProxyDetected', 'detectionLabel', 'vpnService', 'intelligenceSource',
    'isUsResident', 'accessAllowed', 'loggedInAt', 'createdAt',
  ],
};

function sanitizeLocalDocForFirestore(
  colName: string,
  rawDoc: Record<string, unknown>,
  targetUid: string
): Record<string, unknown> | null {
  const allowedKeys = FIRESTORE_COLLECTION_ALLOWED_KEYS[colName];
  if (!allowedKeys) return null;
  const clean: Record<string, unknown> = {};
  for (const key of allowedKeys) {
    if (key === 'createdAt' || key === 'updatedAt') continue;
    const val = rawDoc[key];
    if (val === undefined) continue;
    if (key === 'ownerId') {
      clean.ownerId = typeof val === 'string' && val !== 'admin_local_root' && val.trim() ? val.trim() : targetUid;
    } else {
      clean[key] = val;
    }
  }
  if (!clean.ownerId) {
    clean.ownerId = targetUid;
  }
  if (colName === 'advertiser_accounts' && clean.environment !== 'demo_sandbox') {
    clean.environment = 'production';
  }
  clean.createdAt = fsServerTimestamp();
  if (allowedKeys.includes('updatedAt')) {
    clean.updatedAt = fsServerTimestamp();
  }
  return clean;
}

/**
 * Purges any lingering demo/stub emails from both local server workspace and Firestore
 * while preserving all real production records (Irene Kodhek, Ochieng Zue) and verified sign-in emails.
 */
export async function purgeAllDemoRecords(): Promise<{ deletedCount: number }> {
  assertAuthorizedAdmin();
  let deletedCount = 0;

  if (isApiBackendConfigured() && !getAdminSessionToken()?.startsWith('mm_static_admin_')) {
    try {
      const serverRes = await apiFetchRaw<{ deletedCount?: number }>('/api/admin-workspace/purge-demo', {
        method: 'POST',
      });
      if (serverRes.ok && typeof serverRes.data?.deletedCount === 'number') {
        deletedCount += serverRes.data.deletedCount;
      }
    } catch {
      // Non-fatal if workspace store endpoint is unavailable
    }
  }

  if (isCustomAdminWorkspaceMode() || !auth.currentUser || !isAuthorizedAdminEmail(auth.currentUser.email)) {
    return { deletedCount };
  }

  const targetCollections = [
    'advertiser_accounts',
    'gmail_accounts',
    'us_mail_accounts',
    'advertisements',
    'advertisement_locations',
    'email_connections',
    'authorized_ips',
    'account_credentials',
    'integration_credentials',
    'automation_tasks',
    'automation_workflows',
    'verification_records',
    'approval_requests',
  ];

  for (const colName of targetCollections) {
    try {
      const snap = await fsGetDocs(collection(db, colName));
      const matches = snap.docs.filter((d) => {
        if (colName === 'gmail_accounts' && d.id.startsWith('signin_')) return false;
        const data = d.data() as Record<string, unknown>;
        return isDemoEmailOrStubClient(
          data.email || data.gmailEmail || data.usMailEmail || data.associatedGmailEmail,
          {
            code: data.accountCode || data.targetId || data.accountRef,
            env: data.environment,
            label: data.accountLabel || data.label || data.associatedAccountLabel,
          }
        );
      });
      for (const matchDoc of matches) {
        await fsDeleteDoc(doc(db, colName, matchDoc.id)).catch(() => {});
        deletedCount += 1;
      }
    } catch (err) {
      if (isPermissionDeniedError(err)) {
        break;
      }
    }
  }

  return { deletedCount };
}

const POINTER_BACKFILL_FIELDS: Record<string, readonly string[]> = {
  advertiser_accounts: [
    'megaCredentialId',
    'gmailCredentialId',
    'usMailCredentialId',
    'gmailAccountId',
    'usMailAccountId',
    'assignedIpId',
    'assignedIpAddress',
    'proxyReference',
  ],
  gmail_accounts: ['credentialId', 'linkedMegaAccountId', 'linkedUsMailId'],
  us_mail_accounts: ['credentialId', 'linkedGmailId', 'linkedMegaAccountId', 'assignedIpId'],
  authorized_ips: ['associatedAccountId', 'associatedAccountLabel', 'associatedGmailId', 'associatedGmailEmail'],
};

function isValidCredentialEnvelopeRow(row: Record<string, unknown>): boolean {
  return (
    typeof row.id === 'string' &&
    row.id.trim().length > 0 &&
    typeof row.ciphertext === 'string' &&
    row.ciphertext.trim().length > 0 &&
    typeof row.iv === 'string' &&
    row.iv.trim().length > 0 &&
    typeof row.authTag === 'string' &&
    row.authTag.trim().length > 0
  );
}

/**
 * Re-links orphaned encrypted credentials in `account_credentials` (across both Firestore and
 * local admin workspace) back onto matching Gmail, US Mail, and Mega accounts and persists missing
 * pointers to Firestore.
 */
export async function relinkFirestoreCredentialPointers(
  _targetUid: string,
  collections: Record<string, Array<Record<string, unknown>>>
): Promise<number> {
  if (!auth.currentUser || !isAuthorizedAdminEmail(auth.currentUser.email)) {
    return 0;
  }

  const credMap = new Map<string, Record<string, unknown>>();
  for (const row of collections.account_credentials || []) {
    if (isValidCredentialEnvelopeRow(row)) {
      credMap.set(String(row.id), row);
    }
  }

  if (isApiBackendConfigured()) {
    try {
      const stateRes = await apiFetchRaw<{ collections?: Record<string, Array<Record<string, unknown>>> }>(
        '/api/admin-workspace/state'
      );
      if (stateRes.ok && stateRes.data?.collections) {
        for (const row of stateRes.data.collections.account_credentials || []) {
          if (isValidCredentialEnvelopeRow(row) && !credMap.has(String(row.id))) {
            credMap.set(String(row.id), row);
          }
        }
      }
    } catch {
      // Continue with Firestore-only credentials
    }
  }

  const sortedCreds = Array.from(credMap.values()).sort(
    (a, b) => getTimestampSeconds(b.createdAt) - getTimestampSeconds(a.createdAt)
  );
  const validCredIds = new Set(credMap.keys());

  const latestByTypeLabel = new Map<string, string>();
  for (const cred of sortedCreds) {
    const type = typeof cred.credentialType === 'string' ? cred.credentialType.trim().toUpperCase() : '';
    const label = typeof cred.accountLabel === 'string' ? cred.accountLabel.trim().toLowerCase() : '';
    if (!type || !label) continue;
    const key = `${type}:${label}`;
    if (!latestByTypeLabel.has(key)) {
      latestByTypeLabel.set(key, String(cred.id));
    }
  }

  const gmailRows = collections.gmail_accounts || [];
  const usMailRows = collections.us_mail_accounts || [];
  const megaRows = collections.advertiser_accounts || [];

  const pendingWrites: Array<{ col: string; id: string; updates: Record<string, unknown> }> = [];
  const queueUpdate = (col: string, row: Record<string, unknown>, field: string, value: string) => {
    const cur = typeof row[field] === 'string' ? (row[field] as string).trim() : '';
    if (cur === value || !value) return false;
    row[field] = value;
    const existing = pendingWrites.find((w) => w.col === col && w.id === String(row.id));
    if (existing) {
      existing.updates[field] = value;
    } else {
      pendingWrites.push({ col, id: String(row.id), updates: { [field]: value } });
    }
    return true;
  };

  let relinkedCount = 0;

  for (const g of gmailRows) {
    const cur = typeof g.credentialId === 'string' ? g.credentialId.trim() : '';
    if (cur && validCredIds.has(cur)) continue;
    const email = typeof g.email === 'string' ? g.email.trim().toLowerCase() : '';
    const matchId = email ? latestByTypeLabel.get(`GMAIL:${email}`) : undefined;
    if (matchId && queueUpdate('gmail_accounts', g, 'credentialId', matchId)) {
      relinkedCount += 1;
    }
  }

  for (const u of usMailRows) {
    const cur = typeof u.credentialId === 'string' ? u.credentialId.trim() : '';
    if (cur && validCredIds.has(cur)) continue;
    const email = typeof u.email === 'string' ? u.email.trim().toLowerCase() : '';
    const matchId = email ? latestByTypeLabel.get(`US_MAIL:${email}`) : undefined;
    if (matchId && queueUpdate('us_mail_accounts', u, 'credentialId', matchId)) {
      relinkedCount += 1;
    }
  }

  for (const acc of megaRows) {
    const code = typeof acc.accountCode === 'string' ? acc.accountCode.trim().toLowerCase() : '';
    const name = typeof acc.advertiserName === 'string' ? acc.advertiserName.trim().toLowerCase() : '';
    const megaCur = typeof acc.megaCredentialId === 'string' ? acc.megaCredentialId.trim() : '';
    if (!megaCur || !validCredIds.has(megaCur)) {
      const megaCandidates = [
        name && code ? `MEGA:${name} (${code})` : '',
        code ? `MEGA:${code}` : '',
        name ? `MEGA:${name}` : '',
      ].filter(Boolean);
      for (const key of megaCandidates) {
        const matchId = latestByTypeLabel.get(key);
        if (matchId && queueUpdate('advertiser_accounts', acc, 'megaCredentialId', matchId)) {
          relinkedCount += 1;
          break;
        }
      }
    }

    const gmailEmail =
      (typeof acc.gmailEmail === 'string' ? acc.gmailEmail : typeof acc.email === 'string' ? acc.email : '')
        .trim()
        .toLowerCase();
    const linkedGmail = gmailRows.find(
      (g) =>
        (acc.gmailAccountId && g.id === acc.gmailAccountId) ||
        (gmailEmail && typeof g.email === 'string' && g.email.trim().toLowerCase() === gmailEmail)
    );
    const gmailCur = typeof acc.gmailCredentialId === 'string' ? acc.gmailCredentialId.trim() : '';
    const resolvedGmailCred =
      (gmailCur && validCredIds.has(gmailCur) ? gmailCur : '') ||
      (linkedGmail && typeof linkedGmail.credentialId === 'string' && validCredIds.has(linkedGmail.credentialId.trim())
        ? linkedGmail.credentialId.trim()
        : '') ||
      (gmailEmail ? latestByTypeLabel.get(`GMAIL:${gmailEmail}`) || '' : '');
    if (resolvedGmailCred) {
      if (!gmailCur && queueUpdate('advertiser_accounts', acc, 'gmailCredentialId', resolvedGmailCred)) {
        relinkedCount += 1;
      }
      if (
        linkedGmail &&
        (!linkedGmail.credentialId || !validCredIds.has(String(linkedGmail.credentialId))) &&
        queueUpdate('gmail_accounts', linkedGmail, 'credentialId', resolvedGmailCred)
      ) {
        relinkedCount += 1;
      }
    }

    const usEmail = (typeof acc.usMailEmail === 'string' ? acc.usMailEmail : '').trim().toLowerCase();
    const linkedUsMail = usMailRows.find(
      (u) =>
        (acc.usMailAccountId && u.id === acc.usMailAccountId) ||
        (usEmail && typeof u.email === 'string' && u.email.trim().toLowerCase() === usEmail)
    );
    const usCur = typeof acc.usMailCredentialId === 'string' ? acc.usMailCredentialId.trim() : '';
    const resolvedUsCred =
      (usCur && validCredIds.has(usCur) ? usCur : '') ||
      (linkedUsMail &&
      typeof linkedUsMail.credentialId === 'string' &&
      validCredIds.has(linkedUsMail.credentialId.trim())
        ? linkedUsMail.credentialId.trim()
        : '') ||
      (usEmail ? latestByTypeLabel.get(`US_MAIL:${usEmail}`) || '' : '');
    if (resolvedUsCred) {
      if (!usCur && queueUpdate('advertiser_accounts', acc, 'usMailCredentialId', resolvedUsCred)) {
        relinkedCount += 1;
      }
      if (
        linkedUsMail &&
        (!linkedUsMail.credentialId || !validCredIds.has(String(linkedUsMail.credentialId))) &&
        queueUpdate('us_mail_accounts', linkedUsMail, 'credentialId', resolvedUsCred)
      ) {
        relinkedCount += 1;
      }
    }
  }

  for (const item of pendingWrites) {
    if (!/^[a-zA-Z0-9_-]{1,128}$/.test(item.id)) continue;
    try {
      await fsUpdateDoc(doc(db, item.col, item.id), {
        ...item.updates,
        updatedAt: fsServerTimestamp(),
      });
    } catch {
      // Non-fatal: in-memory collections are already updated for reveal & display
    }
  }

  return relinkedCount;
}

/**
 * Promotes unsynced manual accounts & linked credentials/proxies/ads from the local
 * admin workspace (`Root`/`Root@123`) permanently into Firestore while preserving doc IDs,
 * and backfills any missing credential or account link pointers onto existing Firestore docs.
 */
export async function syncLocalWorkspaceToFirestore(targetUid: string): Promise<{ syncedCount: number }> {
  if (!auth.currentUser || !isAuthorizedAdminEmail(auth.currentUser.email) || !isApiBackendConfigured()) {
    return { syncedCount: 0 };
  }
  const safeUid = sanitizeId(targetUid);
  if (!safeUid) return { syncedCount: 0 };

  const stateRes = await apiFetchRaw<{ collections?: Record<string, Array<Record<string, unknown>>> }>(
    '/api/admin-workspace/state'
  );
  if (!stateRes.ok || !stateRes.data?.collections) {
    return { syncedCount: 0 };
  }

  const syncOrder = [
    'account_credentials',
    'authorized_ips',
    'gmail_accounts',
    'us_mail_accounts',
    'advertiser_accounts',
    'integration_credentials',
    'advertisements',
    'advertisement_locations',
    'advertisement_templates',
    'email_connections',
    'automation_tasks',
    'automation_workflows',
    'approval_requests',
    'notifications',
    'verification_records',
    'google_login_records',
  ];

  const markedIds: Record<string, string[]> = {};
  let syncedCount = 0;

  for (const colName of syncOrder) {
    const rawDocs = stateRes.data.collections[colName];
    if (!Array.isArray(rawDocs) || rawDocs.length === 0) continue;

    const backfillFields = POINTER_BACKFILL_FIELDS[colName];
    const shouldVerifyExisting = colName === 'account_credentials' || Boolean(backfillFields);

    for (const rawDoc of rawDocs) {
      const docId = typeof rawDoc.id === 'string' ? rawDoc.id.trim() : '';
      if (!/^[a-zA-Z0-9_-]{1,128}$/.test(docId)) continue;
      if (rawDoc.syncedToFirestore === true && !shouldVerifyExisting) continue;
      if (
        isDemoEmailOrStubClient(
          rawDoc.email || rawDoc.gmailEmail || rawDoc.usMailEmail || rawDoc.associatedGmailEmail,
          {
            code: rawDoc.accountCode || rawDoc.targetId || rawDoc.accountRef,
            env: rawDoc.environment,
            label: rawDoc.accountLabel || rawDoc.label || rawDoc.associatedAccountLabel,
          }
        )
      ) {
        continue;
      }

      const cleanDoc = sanitizeLocalDocForFirestore(colName, rawDoc, safeUid);
      if (!cleanDoc) continue;

      try {
        const ref = doc(db, colName, docId);
        const existingSnap = await fsGetDoc(ref);
        if (!existingSnap.exists()) {
          await fsSetDoc(ref, cleanDoc);
          if (colName === 'advertiser_accounts' || colName === 'account_credentials') {
            syncedCount += 1;
          }
        } else if (backfillFields) {
          const existingData = existingSnap.data() as Record<string, unknown>;
          const missingUpdates: Record<string, unknown> = {};
          for (const field of backfillFields) {
            const localVal = cleanDoc[field];
            const fsVal = existingData[field];
            if (
              typeof localVal === 'string' &&
              localVal.trim().length > 0 &&
              (typeof fsVal !== 'string' || fsVal.trim().length === 0)
            ) {
              missingUpdates[field] = localVal;
            }
          }
          if (Object.keys(missingUpdates).length > 0) {
            missingUpdates.updatedAt = fsServerTimestamp();
            await fsUpdateDoc(ref, missingUpdates);
            syncedCount += 1;
          }
        }
        if (rawDoc.syncedToFirestore !== true) {
          if (!markedIds[colName]) markedIds[colName] = [];
          markedIds[colName].push(docId);
        }
      } catch (err) {
        if (isPermissionDeniedError(err)) {
          if (colName === 'google_login_records') {
            break;
          }
          throw err;
        }
        console.warn(`Local workspace sync skipped for ${colName}/${docId}:`, err);
      }
    }
  }

  if (Object.keys(markedIds).length > 0) {
    await apiFetch('/api/admin-workspace/mark-synced', {
      method: 'POST',
      body: JSON.stringify({ collectionIds: markedIds }),
    }).catch(() => {});
  }

  return { syncedCount };
}

export interface FirestoreRestoreSnapshotResult {
  collections: Record<string, Array<Record<string, unknown>>>;
  totalDocs: number;
  accountCount: number;
  gmailCount: number;
  usMailCount: number;
  ipCount: number;
  connectionCount: number;
  restrictedCollections: string[];
}

const RESTORE_SNAPSHOT_COLLECTIONS = [
  'users',
  'advertiser_accounts',
  'gmail_accounts',
  'us_mail_accounts',
  'authorized_ips',
  'email_connections',
  'advertisements',
  'advertisement_locations',
  'advertisement_templates',
  'integration_credentials',
  'account_credentials',
  'verification_records',
  'approval_requests',
  'automation_tasks',
  'automation_workflows',
  'audit_logs',
  'ip_access_logs',
  'google_login_records',
] as const;

export async function fetchFirestoreAdminSnapshot(
  ownerId: string,
  isAdminUser: boolean
): Promise<FirestoreRestoreSnapshotResult> {
  if (!auth.currentUser) {
    throw new Error('Connect a Google account first to restore saved Firestore records.');
  }
  const safeUid = sanitizeId(ownerId || auth.currentUser.uid);
  const collections: Record<string, Array<Record<string, unknown>>> = {};
  const restrictedCollections: string[] = [];
  let totalDocs = 0;

  for (const colName of RESTORE_SNAPSHOT_COLLECTIONS) {
    const colRef = collection(db, colName);
    const filterField = colName === 'users' ? 'uid' : 'ownerId';
    let docs: Array<{ id: string; data: () => unknown }> = [];

    if (isAdminUser) {
      try {
        const adminSnap = await fsGetDocs(query(colRef, limit(DEFAULT_COLLECTION_LIMIT)));
        docs = adminSnap.docs;
      } catch (err) {
        if (isPermissionDeniedError(err)) {
          restrictedCollections.push(colName);
          try {
            const scopedSnap = await fsGetDocs(
              query(colRef, where(filterField, '==', safeUid), limit(DEFAULT_COLLECTION_LIMIT))
            );
            docs = scopedSnap.docs;
          } catch {
            docs = [];
          }
        } else {
          console.warn(`Restore query skipped for ${colName}:`, err);
          docs = [];
        }
      }
    } else {
      try {
        const scopedSnap = await fsGetDocs(
          query(colRef, where(filterField, '==', safeUid), limit(DEFAULT_COLLECTION_LIMIT))
        );
        docs = scopedSnap.docs;
      } catch (err) {
        if (isPermissionDeniedError(err)) {
          restrictedCollections.push(colName);
        }
        docs = [];
      }
    }

    const mapped = docs
      .map((d) => ({
        id: d.id,
        ...(d.data() as Record<string, unknown>),
      }) as Record<string, unknown>)
      .sort((a, b) => getTimestampSeconds(b.createdAt) - getTimestampSeconds(a.createdAt));

    collections[colName] = mapped;
    totalDocs += mapped.length;
  }

  return {
    collections,
    totalDocs,
    accountCount: (collections.advertiser_accounts || []).length,
    gmailCount: (collections.gmail_accounts || []).length,
    usMailCount: (collections.us_mail_accounts || []).length,
    ipCount: (collections.authorized_ips || []).length,
    connectionCount: (collections.email_connections || []).length,
    restrictedCollections,
  };
}



