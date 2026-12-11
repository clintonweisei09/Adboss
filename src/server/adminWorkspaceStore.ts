import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { AUTHORIZED_ADMIN_EMAIL } from '../lib/accessControl.ts';

const DATA_DIR = path.resolve(process.cwd(), '.data');
const WORKSPACE_FILE = path.join(DATA_DIR, 'admin-workspace.json');
const DEFAULT_PORTABLE_SNAPSHOT_FILE = path.resolve(process.cwd(), 'data', 'saved-accounts.json');

function getPortableSnapshotPath(): string | null {
  const override = (process.env.MEGAMANAGER_SAVED_ACCOUNTS_PATH || '').trim();
  if (override) {
    return path.resolve(override);
  }
  if (process.env.VITEST === 'true') {
    return null;
  }
  return DEFAULT_PORTABLE_SNAPSHOT_FILE;
}

export const PORTABLE_ACCOUNT_COLLECTIONS = [
  'advertiser_accounts',
  'gmail_accounts',
  'us_mail_accounts',
  'authorized_ips',
  'advertisements',
  'advertisement_locations',
  'email_connections',
  'integration_credentials',
  'google_login_records',
] as const;

const CREDENTIAL_POINTER_FIELDS = [
  'megaCredentialId',
  'gmailCredentialId',
  'usMailCredentialId',
  'credentialId',
] as const;

export const ALLOWED_WORKSPACE_COLLECTIONS = new Set([
  'admins',
  'users',
  'advertiser_accounts',
  'gmail_accounts',
  'google_login_records',
  'us_mail_accounts',
  'authorized_ips',
  'ip_access_logs',
  'email_connections',
  'advertisements',
  'advertisement_templates',
  'advertisement_locations',
  'automation_tasks',
  'automation_logs',
  'automation_workflows',
  'automation_executions',
  'integration_credentials',
  'token_revocations',
  'token_usage_logs',
  'approval_requests',
  'audit_logs',
  'notifications',
  'verification_records',
  'account_credentials',
]);

export interface StoredTimestamp {
  seconds: number;
  nanoseconds: number;
}

export type WorkspaceDocument = Record<string, unknown> & {
  id: string;
  createdAt?: StoredTimestamp;
  updatedAt?: StoredTimestamp;
};

type WorkspaceCollectionsMap = Record<string, Record<string, WorkspaceDocument>>;

interface PortableSavedAccountsSnapshot {
  version: number;
  updatedAt: string;
  deletedIds: Record<string, string[]>;
  collections: Record<string, WorkspaceDocument[]>;
}

function makeTimestamp(): StoredTimestamp {
  return {
    seconds: Math.floor(Date.now() / 1000),
    nanoseconds: 0,
  };
}

function ensureDataDir(): void {
  if (!fs.existsSync(DATA_DIR)) {
    fs.mkdirSync(DATA_DIR, { recursive: true });
  }
}

function createInitialCollections(): WorkspaceCollectionsMap {
  const collections: WorkspaceCollectionsMap = {};
  for (const col of ALLOWED_WORKSPACE_COLLECTIONS) {
    collections[col] = {};
  }
  const now = makeTimestamp();
  collections.users.admin_local_root = {
    id: 'admin_local_root',
    uid: 'admin_local_root',
    email: AUTHORIZED_ADMIN_EMAIL,
    displayName: 'Admin (Root)',
    role: 'super_admin',
    status: 'ACTIVE',
    createdAt: now,
    updatedAt: now,
  };
  return collections;
}

function isDemoEmailOrStub(rawEmail: unknown, extra?: { code?: unknown; env?: unknown; label?: unknown }): boolean {
  const email = typeof rawEmail === 'string' ? rawEmail.trim().toLowerCase() : '';
  const code = typeof extra?.code === 'string' ? extra.code.trim().toUpperCase() : '';
  const label = typeof extra?.label === 'string' ? extra.label.trim().toLowerCase() : '';

  if (
    email === 'irenekodhek@gmail.com' ||
    email === 'irenekodhek@usmail.com' ||
    email === 'ochiengzue@gmail.com' ||
    email === 'ochiengzue@usmail.com' ||
    email === AUTHORIZED_ADMIN_EMAIL.toLowerCase()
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

function stripDemoFromCollections(collections: WorkspaceCollectionsMap): number {
  let deleted = 0;
  for (const col of ALLOWED_WORKSPACE_COLLECTIONS) {
    const bucket = collections[col];
    if (!bucket) continue;
    for (const [id, record] of Object.entries(bucket)) {
      if (col === 'users' && id === 'admin_local_root') continue;
      if (
        isDemoEmailOrStub(
          record.email || record.gmailEmail || record.usMailEmail || record.associatedGmailEmail,
          {
            code: record.accountCode || record.targetId || record.accountRef,
            env: record.environment,
            label: record.accountLabel || record.label || record.associatedAccountLabel,
          }
        )
      ) {
        delete bucket[id];
        deleted += 1;
      }
    }
  }
  return deleted;
}

function readPortableSnapshot(): PortableSavedAccountsSnapshot {
  const snapshotPath = getPortableSnapshotPath();
  if (!snapshotPath || !fs.existsSync(snapshotPath)) {
    return {
      version: 1,
      updatedAt: '',
      deletedIds: {},
      collections: {},
    };
  }
  try {
    const raw = JSON.parse(fs.readFileSync(snapshotPath, 'utf-8')) as Partial<PortableSavedAccountsSnapshot>;
    const deletedIds: Record<string, string[]> = {};
    if (raw.deletedIds && typeof raw.deletedIds === 'object') {
      for (const [k, list] of Object.entries(raw.deletedIds)) {
        if (Array.isArray(list)) {
          deletedIds[k] = list.filter((item): item is string => typeof item === 'string');
        }
      }
    }
    const collections: Record<string, WorkspaceDocument[]> = {};
    if (raw.collections && typeof raw.collections === 'object') {
      for (const col of PORTABLE_ACCOUNT_COLLECTIONS) {
        const list = raw.collections[col];
        if (Array.isArray(list)) {
          collections[col] = list.filter(
            (doc): doc is WorkspaceDocument => Boolean(doc && typeof doc === 'object' && typeof doc.id === 'string')
          );
        }
      }
    }
    return {
      version: typeof raw.version === 'number' ? raw.version : 1,
      updatedAt: typeof raw.updatedAt === 'string' ? raw.updatedAt : '',
      deletedIds,
      collections,
    };
  } catch {
    return {
      version: 1,
      updatedAt: '',
      deletedIds: {},
      collections: {},
    };
  }
}

function sanitizeDocForPortableSnapshot(doc: WorkspaceDocument): WorkspaceDocument {
  const clean: Record<string, unknown> = {};
  for (const [key, val] of Object.entries(doc)) {
    if (key === 'syncedToFirestore') continue;
    if ((CREDENTIAL_POINTER_FIELDS as readonly string[]).includes(key)) continue;
    clean[key] = val;
  }
  clean.id = doc.id;
  if (typeof clean.ownerId === 'string' && clean.ownerId) {
    clean.ownerId = 'admin_local_root';
  }
  return clean as WorkspaceDocument;
}

function stripMissingCredentialPointers(
  doc: WorkspaceDocument,
  availableCredentials: Record<string, WorkspaceDocument>
): WorkspaceDocument {
  let changed = false;
  const next: Record<string, unknown> = { ...doc };
  for (const field of CREDENTIAL_POINTER_FIELDS) {
    const credId = next[field];
    if (typeof credId === 'string' && credId && !availableCredentials[credId]) {
      delete next[field];
      changed = true;
    }
  }
  return changed ? (next as WorkspaceDocument) : doc;
}

interface PortableSnapshotMutation {
  added?: { col: string; id: string };
  deleted?: Array<{ col: string; id: string }>;
}

function writePortableSnapshot(
  collections: WorkspaceCollectionsMap,
  mutation?: PortableSnapshotMutation
): void {
  const snapshotPath = getPortableSnapshotPath();
  if (!snapshotPath) return;

  const existing = readPortableSnapshot();
  const nextDeletedIds: Record<string, string[]> = {};
  for (const col of PORTABLE_ACCOUNT_COLLECTIONS) {
    const set = new Set<string>(existing.deletedIds[col] || []);
    if (mutation?.added && mutation.added.col === col) {
      set.delete(mutation.added.id);
    }
    if (mutation?.deleted) {
      for (const del of mutation.deleted) {
        if (del.col === col) {
          set.add(del.id);
        }
      }
    }
    for (const id of Object.keys(collections[col] || {})) {
      set.delete(id);
    }
    if (set.size > 0) {
      nextDeletedIds[col] = Array.from(set).slice(-500);
    }
  }

  const portableCols: Record<string, WorkspaceDocument[]> = {};
  for (const col of PORTABLE_ACCOUNT_COLLECTIONS) {
    const docs = Object.values(collections[col] || {}).map((doc) => sanitizeDocForPortableSnapshot(doc));
    portableCols[col] = sortDescByCreatedAt(docs);
  }

  const payload: PortableSavedAccountsSnapshot = {
    version: 1,
    updatedAt: new Date().toISOString(),
    deletedIds: nextDeletedIds,
    collections: portableCols,
  };

  try {
    fs.mkdirSync(path.dirname(snapshotPath), { recursive: true });
    fs.writeFileSync(snapshotPath, JSON.stringify(payload, null, 2), { encoding: 'utf-8', mode: 0o644 });
  } catch (err) {
    console.warn('Unable to write portable saved accounts snapshot:', err);
  }
}

function getCredentialSortSeconds(doc: WorkspaceDocument): number {
  const upd = typeof doc.updatedAt?.seconds === 'number' ? doc.updatedAt.seconds : 0;
  const crt = typeof doc.createdAt?.seconds === 'number' ? doc.createdAt.seconds : 0;
  return Math.max(upd, crt);
}

function hasValidEncryptedEnvelope(doc: WorkspaceDocument | undefined): boolean {
  if (!doc) return false;
  return (
    typeof doc.ciphertext === 'string' &&
    doc.ciphertext.length > 0 &&
    typeof doc.iv === 'string' &&
    doc.iv.length > 0 &&
    typeof doc.authTag === 'string' &&
    doc.authTag.length > 0
  );
}

export function relinkCredentialsInCollections(collections: WorkspaceCollectionsMap): number {
  const credsBucket = collections.account_credentials || {};
  const gmailsBucket = collections.gmail_accounts || {};
  const usMailsBucket = collections.us_mail_accounts || {};
  const accountsBucket = collections.advertiser_accounts || {};

  const sortedCreds = Object.values(credsBucket)
    .filter((cred) => hasValidEncryptedEnvelope(cred))
    .sort((a, b) => getCredentialSortSeconds(b) - getCredentialSortSeconds(a));

  const latestByTypeLabel = new Map<string, WorkspaceDocument>();
  const latestMegaByCode = new Map<string, WorkspaceDocument>();

  for (const cred of sortedCreds) {
    const type = typeof cred.credentialType === 'string' ? cred.credentialType.trim().toUpperCase() : '';
    const rawLabel = typeof cred.accountLabel === 'string' ? cred.accountLabel.trim().toLowerCase() : '';
    if (!type || !rawLabel) continue;
    const key = `${type}:${rawLabel}`;
    if (!latestByTypeLabel.has(key)) {
      latestByTypeLabel.set(key, cred);
    }
    if (type === 'MEGA') {
      const parenMatch = rawLabel.match(/\(([^)]+)\)\s*$/);
      if (parenMatch?.[1]) {
        const codeKey = parenMatch[1].trim();
        if (codeKey && !latestMegaByCode.has(codeKey)) {
          latestMegaByCode.set(codeKey, cred);
        }
      }
      if (!latestMegaByCode.has(rawLabel)) {
        latestMegaByCode.set(rawLabel, cred);
      }
    }
  }

  let relinked = 0;

  const isMissingCredRef = (id: unknown): boolean =>
    typeof id !== 'string' || !id.trim() || !hasValidEncryptedEnvelope(credsBucket[id.trim()]);

  // 1) Relink Gmail directory records by email
  for (const gmailDoc of Object.values(gmailsBucket)) {
    const email = typeof gmailDoc.email === 'string' ? gmailDoc.email.trim().toLowerCase() : '';
    if (!email) continue;
    if (isMissingCredRef(gmailDoc.credentialId)) {
      const match = latestByTypeLabel.get(`GMAIL:${email}`);
      if (match) {
        gmailDoc.credentialId = match.id;
        relinked += 1;
      }
    }
  }

  // 2) Relink US Mail directory records by email
  for (const usDoc of Object.values(usMailsBucket)) {
    const email = typeof usDoc.email === 'string' ? usDoc.email.trim().toLowerCase() : '';
    if (!email) continue;
    if (isMissingCredRef(usDoc.credentialId)) {
      const match = latestByTypeLabel.get(`US_MAIL:${email}`);
      if (match) {
        usDoc.credentialId = match.id;
        relinked += 1;
      }
    }
  }

  // Build quick email lookup maps for cross-linking
  const gmailDocByEmail = new Map<string, WorkspaceDocument>();
  for (const g of Object.values(gmailsBucket)) {
    const em = typeof g.email === 'string' ? g.email.trim().toLowerCase() : '';
    if (em && !gmailDocByEmail.has(em)) gmailDocByEmail.set(em, g);
  }
  const usMailDocByEmail = new Map<string, WorkspaceDocument>();
  for (const u of Object.values(usMailsBucket)) {
    const em = typeof u.email === 'string' ? u.email.trim().toLowerCase() : '';
    if (em && !usMailDocByEmail.has(em)) usMailDocByEmail.set(em, u);
  }

  // 3) Relink advertiser_accounts across MEGA, GMAIL, and US_MAIL pointers bidirectionally
  for (const acct of Object.values(accountsBucket)) {
    const gmailEmail = String(acct.gmailEmail || acct.email || '').trim().toLowerCase();
    const usMailEmail = String(acct.usMailEmail || '').trim().toLowerCase();
    const accountCode = String(acct.accountCode || '').trim().toLowerCase();
    const advertiserName = String(acct.advertiserName || '').trim().toLowerCase();

    const linkedGmail =
      (typeof acct.gmailAccountId === 'string' && gmailsBucket[acct.gmailAccountId]) ||
      (gmailEmail ? gmailDocByEmail.get(gmailEmail) : undefined);

    const linkedUsMail =
      (typeof acct.usMailAccountId === 'string' && usMailsBucket[acct.usMailAccountId]) ||
      (usMailEmail ? usMailDocByEmail.get(usMailEmail) : undefined);

    // GMAIL pointer sync
    if (isMissingCredRef(acct.gmailCredentialId)) {
      const directMatch = gmailEmail ? latestByTypeLabel.get(`GMAIL:${gmailEmail}`) : undefined;
      const fromLinkedId =
        linkedGmail && !isMissingCredRef(linkedGmail.credentialId) ? String(linkedGmail.credentialId) : '';
      const resolvedId = directMatch?.id || fromLinkedId;
      if (resolvedId) {
        acct.gmailCredentialId = resolvedId;
        relinked += 1;
      }
    }
    if (linkedGmail && isMissingCredRef(linkedGmail.credentialId) && !isMissingCredRef(acct.gmailCredentialId)) {
      linkedGmail.credentialId = acct.gmailCredentialId;
      relinked += 1;
    }

    // US_MAIL pointer sync
    if (isMissingCredRef(acct.usMailCredentialId)) {
      const directMatch = usMailEmail ? latestByTypeLabel.get(`US_MAIL:${usMailEmail}`) : undefined;
      const fromLinkedId =
        linkedUsMail && !isMissingCredRef(linkedUsMail.credentialId) ? String(linkedUsMail.credentialId) : '';
      const resolvedId = directMatch?.id || fromLinkedId;
      if (resolvedId) {
        acct.usMailCredentialId = resolvedId;
        relinked += 1;
      }
    }
    if (linkedUsMail && isMissingCredRef(linkedUsMail.credentialId) && !isMissingCredRef(acct.usMailCredentialId)) {
      linkedUsMail.credentialId = acct.usMailCredentialId;
      relinked += 1;
    }

    // MEGA pointer sync
    if (isMissingCredRef(acct.megaCredentialId)) {
      const compositeLabel = advertiserName && accountCode ? `${advertiserName} (${accountCode})` : '';
      const match =
        (compositeLabel ? latestByTypeLabel.get(`MEGA:${compositeLabel}`) : undefined) ||
        (accountCode ? latestMegaByCode.get(accountCode) : undefined) ||
        (advertiserName ? latestByTypeLabel.get(`MEGA:${advertiserName}`) : undefined) ||
        (gmailEmail ? latestByTypeLabel.get(`MEGA:${gmailEmail}`) : undefined);
      if (match) {
        acct.megaCredentialId = match.id;
        relinked += 1;
      }
    }
  }

  return relinked;
}

function loadCollections(): WorkspaceCollectionsMap {
  const result = createInitialCollections();
  try {
    if (fs.existsSync(WORKSPACE_FILE)) {
      const raw = fs.readFileSync(WORKSPACE_FILE, 'utf-8');
      const parsed = JSON.parse(raw) as WorkspaceCollectionsMap;
      for (const col of ALLOWED_WORKSPACE_COLLECTIONS) {
        if (parsed[col] && typeof parsed[col] === 'object') {
          result[col] = parsed[col];
        }
      }
    }
  } catch {
    // Fall back cleanly to initial + portable snapshot
  }

  // Merge permanently saved portable accounts (e.g. after GitHub clone or user transfer)
  const portable = readPortableSnapshot();
  let hydratedFromPortable = false;
  for (const col of PORTABLE_ACCOUNT_COLLECTIONS) {
    const deletedSet = new Set(portable.deletedIds[col] || []);
    const portableDocs = portable.collections[col] || [];
    for (const doc of portableDocs) {
      if (!doc?.id || deletedSet.has(doc.id)) continue;
      if (
        isDemoEmailOrStub(
          doc.email || doc.gmailEmail || doc.usMailEmail || doc.associatedGmailEmail,
          {
            code: doc.accountCode || doc.targetId || doc.accountRef,
            env: doc.environment,
            label: doc.accountLabel || doc.label || doc.associatedAccountLabel,
          }
        )
      ) {
        continue;
      }
      if (!result[col][doc.id]) {
        result[col][doc.id] = stripMissingCredentialPointers(doc, result.account_credentials || {});
        hydratedFromPortable = true;
      }
    }
  }

  const removed = stripDemoFromCollections(result);
  const relinked = relinkCredentialsInCollections(result);
  const snapshotPath = getPortableSnapshotPath();
  const missingSnapshotFile = Boolean(snapshotPath && !fs.existsSync(snapshotPath));
  if (removed > 0 || hydratedFromPortable || relinked > 0 || missingSnapshotFile) {
    saveCollections(result);
  }
  return result;
}

function saveCollections(
  collections: WorkspaceCollectionsMap,
  mutation?: PortableSnapshotMutation
): void {
  ensureDataDir();
  fs.writeFileSync(WORKSPACE_FILE, JSON.stringify(collections, null, 2), { encoding: 'utf-8', mode: 0o600 });
  writePortableSnapshot(collections, mutation);
}

function sanitizeFieldValue(val: unknown): unknown {
  if (val && typeof val === 'object' && !Array.isArray(val)) {
    const rec = val as Record<string, unknown>;
    if (rec.__serverTimestamp === true) {
      return makeTimestamp();
    }
    if (rec.__deleteField === true) {
      return undefined;
    }
    const cleanObj: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(rec)) {
      const sanitized = sanitizeFieldValue(v);
      if (sanitized !== undefined) {
        cleanObj[k] = sanitized;
      }
    }
    return cleanObj;
  }
  return val;
}

function sortDescByCreatedAt(docs: WorkspaceDocument[]): WorkspaceDocument[] {
  return [...docs].sort((a, b) => {
    const aSec = typeof a.createdAt?.seconds === 'number' ? a.createdAt.seconds : 0;
    const bSec = typeof b.createdAt?.seconds === 'number' ? b.createdAt.seconds : 0;
    return bSec - aSec;
  });
}

function assertValidCollection(collectionName: string): void {
  if (!ALLOWED_WORKSPACE_COLLECTIONS.has(collectionName)) {
    throw new Error(`Unsupported collection: ${collectionName}`);
  }
}

function assertValidDocId(docId: string): string {
  const trimmed = docId.trim();
  if (!/^[a-zA-Z0-9_-]{1,128}$/.test(trimmed)) {
    throw new Error('Invalid document ID.');
  }
  return trimmed;
}

export function getWorkspaceSnapshot(): Record<string, WorkspaceDocument[]> {
  const collections = loadCollections();
  const snapshot: Record<string, WorkspaceDocument[]> = {};
  for (const col of ALLOWED_WORKSPACE_COLLECTIONS) {
    // Never return server password/PIN hash records from `admins` over workspace state API
    if (col === 'admins') continue;
    snapshot[col] = sortDescByCreatedAt(Object.values(collections[col] || {}));
  }
  return snapshot;
}

export function getStoredAdminAuthRecord(): WorkspaceDocument | null {
  const collections = loadCollections();
  return collections.admins?.root_admin || null;
}

export function saveStoredAdminAuthRecord(record: Record<string, unknown>): WorkspaceDocument {
  const collections = loadCollections();
  const cleanPayload = (sanitizeFieldValue(record) || {}) as Record<string, unknown>;
  const now = makeTimestamp();
  const existing = collections.admins?.root_admin;
  const docRecord: WorkspaceDocument = {
    ...(existing || {}),
    ...cleanPayload,
    id: 'root_admin',
    createdAt: existing?.createdAt || now,
    updatedAt: now,
  };
  collections.admins.root_admin = docRecord;
  if (typeof cleanPayload.username === 'string' && cleanPayload.username.trim() && collections.users?.admin_local_root) {
    collections.users.admin_local_root = {
      ...collections.users.admin_local_root,
      displayName: `Admin (${cleanPayload.username.trim()})`,
      updatedAt: now,
    };
  }
  saveCollections(collections);
  return docRecord;
}

export function deleteStoredAdminAuthRecord(): boolean {
  const collections = loadCollections();
  if (!collections.admins || !collections.admins.root_admin) {
    return false;
  }
  delete collections.admins.root_admin;
  saveCollections(collections);
  return true;
}

export function getSavedAccountsSnapshot(): Record<string, WorkspaceDocument[]> {
  const collections = loadCollections();
  const snapshot: Record<string, WorkspaceDocument[]> = {};
  for (const col of PORTABLE_ACCOUNT_COLLECTIONS) {
    const docs = Object.values(collections[col] || {}).map((doc) => sanitizeDocForPortableSnapshot(doc));
    snapshot[col] = sortDescByCreatedAt(docs);
  }
  return snapshot;
}

export function getWorkspaceDoc(collectionName: string, docId: string): WorkspaceDocument | null {
  assertValidCollection(collectionName);
  const safeId = assertValidDocId(docId);
  const collections = loadCollections();
  return collections[collectionName]?.[safeId] || null;
}

export function addWorkspaceDoc(
  collectionName: string,
  payload: Record<string, unknown>
): WorkspaceDocument {
  assertValidCollection(collectionName);
  const collections = loadCollections();
  const id = `ws_${Date.now().toString(36)}_${crypto.randomBytes(4).toString('hex')}`;
  const cleanPayload = (sanitizeFieldValue(payload) || {}) as Record<string, unknown>;
  const now = makeTimestamp();
  const docRecord: WorkspaceDocument = {
    ...cleanPayload,
    id,
    createdAt: (cleanPayload.createdAt as StoredTimestamp | undefined) || now,
    ...(cleanPayload.updatedAt ? { updatedAt: cleanPayload.updatedAt as StoredTimestamp } : {}),
  };
  collections[collectionName][id] = docRecord;
  saveCollections(collections, { added: { col: collectionName, id } });
  return docRecord;
}

export function setWorkspaceDoc(
  collectionName: string,
  docId: string,
  payload: Record<string, unknown>
): WorkspaceDocument {
  assertValidCollection(collectionName);
  const safeId = assertValidDocId(docId);
  const collections = loadCollections();
  const cleanPayload = (sanitizeFieldValue(payload) || {}) as Record<string, unknown>;
  const now = makeTimestamp();
  const existing = collections[collectionName][safeId];
  const docRecord: WorkspaceDocument = {
    ...(existing || {}),
    ...cleanPayload,
    id: safeId,
    createdAt: existing?.createdAt || (cleanPayload.createdAt as StoredTimestamp | undefined) || now,
    updatedAt: (cleanPayload.updatedAt as StoredTimestamp | undefined) || now,
  };
  collections[collectionName][safeId] = docRecord;
  saveCollections(collections, { added: { col: collectionName, id: safeId } });
  return docRecord;
}

export function updateWorkspaceDoc(
  collectionName: string,
  docId: string,
  updates: Record<string, unknown>
): WorkspaceDocument {
  assertValidCollection(collectionName);
  const safeId = assertValidDocId(docId);
  const collections = loadCollections();
  const existing = collections[collectionName][safeId];
  if (!existing) {
    throw new Error(`Document ${collectionName}/${safeId} not found.`);
  }
  const nextDoc: Record<string, unknown> = { ...existing };
  for (const [k, rawVal] of Object.entries(updates)) {
    if (k === 'id' || k === 'createdAt') continue;
    if (rawVal && typeof rawVal === 'object' && (rawVal as { __deleteField?: unknown }).__deleteField === true) {
      delete nextDoc[k];
    } else {
      const cleanVal = sanitizeFieldValue(rawVal);
      if (cleanVal === undefined) {
        delete nextDoc[k];
      } else {
        nextDoc[k] = cleanVal;
      }
    }
  }
  if (!nextDoc.updatedAt) {
    nextDoc.updatedAt = makeTimestamp();
  }
  const saved = nextDoc as WorkspaceDocument;
  collections[collectionName][safeId] = saved;
  saveCollections(collections);
  return saved;
}

export function deleteWorkspaceDoc(collectionName: string, docId: string): boolean {
  assertValidCollection(collectionName);
  const safeId = assertValidDocId(docId);
  const collections = loadCollections();
  if (!(safeId in collections[collectionName])) {
    return false;
  }
  delete collections[collectionName][safeId];
  saveCollections(collections, { deleted: [{ col: collectionName, id: safeId }] });
  return true;
}

export function purgeDemoRecordsInWorkspace(): { deletedCount: number } {
  const collections = loadCollections();
  const deletedCount = stripDemoFromCollections(collections);
  if (deletedCount > 0) {
    saveCollections(collections);
  }
  return { deletedCount };
}

export function markWorkspaceDocsSynced(
  collectionIds: Record<string, string[]>
): { markedCount: number } {
  const collections = loadCollections();
  let markedCount = 0;
  for (const [col, ids] of Object.entries(collectionIds)) {
    if (!ALLOWED_WORKSPACE_COLLECTIONS.has(col) || !Array.isArray(ids)) continue;
    for (const rawId of ids) {
      if (typeof rawId !== 'string' || !collections[col]?.[rawId]) continue;
      collections[col][rawId] = {
        ...collections[col][rawId],
        syncedToFirestore: true,
      };
      markedCount += 1;
    }
  }
  if (markedCount > 0) {
    saveCollections(collections);
  }
  return { markedCount };
}

export function relinkWorkspaceCredentials(): { relinkedCount: number } {
  const collections = loadCollections();
  const relinkedCount = relinkCredentialsInCollections(collections);
  if (relinkedCount > 0) {
    saveCollections(collections);
  }
  return { relinkedCount };
}

export function mirrorSnapshotToWorkspace(
  snapshot: Record<string, Array<Record<string, unknown>>>
): {
  mirroredCollections: number;
  totalMirroredDocs: number;
  restoredCounts: Record<string, number>;
  relinkedCount: number;
} {
  const collections = loadCollections();
  let mirroredCollections = 0;
  let totalMirroredDocs = 0;
  const restoredCounts: Record<string, number> = {};
  const deletedFromMirror: Array<{ col: string; id: string }> = [];

  for (const [col, docs] of Object.entries(snapshot)) {
    if (!ALLOWED_WORKSPACE_COLLECTIONS.has(col) || !Array.isArray(docs)) continue;
    // Never overwrite existing local/mirrored records with a transient empty array
    if (docs.length === 0) continue;

    const prevBucket = collections[col] || {};
    const prevSyncedIds = Object.entries(prevBucket)
      .filter(([, existingDoc]) => existingDoc?.syncedToFirestore === true)
      .map(([id]) => id);

    const nextBucket: Record<string, WorkspaceDocument> = {};
    // Always keep local root admin user profile present
    if (col === 'users' && collections.users.admin_local_root) {
      nextBucket.admin_local_root = collections.users.admin_local_root;
    }
    // Never delete previously stored account_credentials envelopes during snapshot mirroring
    if (col === 'account_credentials') {
      for (const [id, existingDoc] of Object.entries(prevBucket)) {
        nextBucket[id] = existingDoc;
      }
    } else {
      // Preserve unsynced local-only records until promoted to Firestore
      for (const [id, existingDoc] of Object.entries(prevBucket)) {
        if (existingDoc.syncedToFirestore !== true) {
          nextBucket[id] = existingDoc;
        }
      }
    }

    let colMirroredCount = 0;
    for (const rawDoc of docs) {
      if (!rawDoc || typeof rawDoc.id !== 'string') continue;
      const safeId = rawDoc.id.trim();
      if (!/^[a-zA-Z0-9_-]{1,128}$/.test(safeId)) continue;
      const cleanPayload = (sanitizeFieldValue(rawDoc) || {}) as Record<string, unknown>;
      const prevDoc = prevBucket[safeId];
      const preservedPointers: Record<string, unknown> = {};
      if (prevDoc) {
        for (const ptrField of CREDENTIAL_POINTER_FIELDS) {
          const incomingVal = cleanPayload[ptrField];
          const prevVal = prevDoc[ptrField];
          if ((typeof incomingVal !== 'string' || !incomingVal.trim()) && typeof prevVal === 'string' && prevVal.trim()) {
            preservedPointers[ptrField] = prevVal.trim();
          }
        }
      }
      nextBucket[safeId] = {
        ...(prevDoc || {}),
        ...cleanPayload,
        ...preservedPointers,
        id: safeId,
        syncedToFirestore: true,
      };
      colMirroredCount += 1;
      totalMirroredDocs += 1;
    }
    if (colMirroredCount > 0) {
      if (col !== 'account_credentials') {
        for (const prevId of prevSyncedIds) {
          if (!nextBucket[prevId]) {
            deletedFromMirror.push({ col, id: prevId });
          }
        }
      }
      collections[col] = nextBucket;
      restoredCounts[col] = colMirroredCount;
      mirroredCollections += 1;
    }
  }
  stripDemoFromCollections(collections);
  const relinkedCount = relinkCredentialsInCollections(collections);
  saveCollections(
    collections,
    deletedFromMirror.length > 0 ? { deleted: deletedFromMirror } : undefined
  );
  return { mirroredCollections, totalMirroredDocs, restoredCounts, relinkedCount };
}

export function replaceDemoAccountsInWorkspace(
  ownerId: string,
  actorEmail: string,
  productionAccounts: Array<Record<string, unknown>>
): { deletedDemoCount: number; createdCount: number } {
  const collections = loadCollections();
  let deletedDemoCount = 0;
  for (const col of ['advertiser_accounts', 'advertisements', 'advertisement_locations', 'email_connections']) {
    for (const [id, record] of Object.entries(collections[col])) {
      if (record.environment === 'demo_sandbox') {
        delete collections[col][id];
        deletedDemoCount += 1;
      }
    }
  }
  const now = makeTimestamp();
  for (const acct of productionAccounts) {
    const id = `ws_${Date.now().toString(36)}_${crypto.randomBytes(4).toString('hex')}`;
    collections.advertiser_accounts[id] = {
      ...acct,
      id,
      ownerId,
      environment: 'production',
      createdAt: now,
      updatedAt: now,
    };
  }
  const auditId = `ws_${Date.now().toString(36)}_${crypto.randomBytes(4).toString('hex')}`;
  collections.audit_logs[auditId] = {
    id: auditId,
    ownerId,
    actorUid: ownerId,
    actorEmail: actorEmail.slice(0, 160),
    action: 'REPLACE_DEMO_SANDBOX',
    resourceType: 'advertiser_accounts',
    resourceId: 'bulk_replace',
    summary: `Removed ${deletedDemoCount} demo sandbox items and provisioned ${productionAccounts.length} production accounts.`,
    createdAt: now,
  };
  saveCollections(collections);
  return { deletedDemoCount, createdCount: productionAccounts.length };
}
