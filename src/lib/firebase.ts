import { getApps, initializeApp } from 'firebase/app';
import {
  getAuth,
  GoogleAuthProvider,
  onAuthStateChanged,
  signInWithPopup,
  signOut,
  type User,
} from 'firebase/auth';
import {
  deleteDoc,
  doc,
  getDoc,
  getDocFromServer,
  getFirestore,
  serverTimestamp,
  setDoc,
  updateDoc,
} from 'firebase/firestore';
import firebaseConfig from '../../firebase-applet-config.json';
import { ADMIN_ONLY_ERROR_MESSAGE, isAuthorizedAdminEmail } from './accessControl.ts';
import {
  clearAdminSession,
  getAdminSessionToken,
  getAdminSessionUser,
  subscribeAdminSession,
} from './adminSession.ts';
import { isApiBackendConfigured, resolveApiUrl } from './apiClient.ts';

const app = initializeApp(firebaseConfig);
const dbId = (firebaseConfig as { firestoreDatabaseId?: string }).firestoreDatabaseId || '(default)';
export const db = getFirestore(app, dbId);
export const auth = getAuth(app);

const GMAIL_OAUTH_APP_NAME = 'gmail_oauth_client';

function getGmailOAuthClientAuth() {
  const existing = getApps().find((candidate) => candidate.name === GMAIL_OAUTH_APP_NAME);
  const gmailApp = existing || initializeApp(firebaseConfig, GMAIL_OAUTH_APP_NAME);
  return getAuth(gmailApp);
}

export const GOOGLE_WORKSPACE_SCOPES = [
  'https://www.googleapis.com/auth/gmail.readonly',
  'https://www.googleapis.com/auth/gmail.send',
];

const PRIVATE_GMAIL_OAUTH_DOC_ID = 'gmail_oauth';
const GOOGLE_ACCESS_TOKEN_TTL_MS = 55 * 60 * 1000;

const baseGoogleProvider = new GoogleAuthProvider();
baseGoogleProvider.addScope('profile');
baseGoogleProvider.addScope('email');
baseGoogleProvider.setCustomParameters({
  prompt: 'select_account',
});

const gmailGoogleProvider = new GoogleAuthProvider();
for (const scope of GOOGLE_WORKSPACE_SCOPES) {
  gmailGoogleProvider.addScope(scope);
}
gmailGoogleProvider.setCustomParameters({
  prompt: 'select_account consent',
  include_granted_scopes: 'true',
});

let cachedGoogleAccessToken: string | null = null;
let cachedGoogleEmail: string | null = null;
let cachedGoogleTokenExpiresAtMs: number | null = null;
let cachedSignInOAuthAccessToken: string | null = null;
let cachedSignInOAuthUid: string | null = null;
let isSigningIn = false;
let inFlightSignIn: Promise<{ user: User; oauthAccessToken: string | null }> | null = null;
let inFlightGmailOAuth: Promise<{
  accessToken: string;
  email: string | null;
  uid: string | null;
  user: User;
}> | null = null;

function sanitizeFirestoreId(raw: string): string {
  return raw.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 128);
}

function getPrivateGmailOAuthPath(uid: string): string {
  return `users/${sanitizeFirestoreId(uid)}/private/${PRIVATE_GMAIL_OAUTH_DOC_ID}`;
}

function getPrivateGmailOAuthRef(uid: string) {
  return doc(db, 'users', sanitizeFirestoreId(uid), 'private', PRIVATE_GMAIL_OAUTH_DOC_ID);
}

function clearInMemoryGoogleSession(): void {
  cachedGoogleAccessToken = null;
  cachedGoogleEmail = null;
  cachedGoogleTokenExpiresAtMs = null;
  cachedSignInOAuthAccessToken = null;
  cachedSignInOAuthUid = null;
}

export function getCachedSignInOAuthAccessToken(uid?: string): string | null {
  if (!cachedSignInOAuthAccessToken) return null;
  if (uid && cachedSignInOAuthUid && uid !== cachedSignInOAuthUid) {
    return null;
  }
  return cachedSignInOAuthAccessToken;
}

async function deletePersistedGoogleAccessToken(uid: string | undefined): Promise<void> {
  if (!uid || !auth.currentUser || auth.currentUser.uid !== uid) {
    return;
  }
  try {
    await deleteDoc(getPrivateGmailOAuthRef(uid));
  } catch {
    // Non-fatal cleanup when doc does not exist or auth session already ended
  }
}

async function persistGoogleAccessToken(
  uid: string,
  accessToken: string,
  email: string | null
): Promise<string> {
  if (!auth.currentUser?.emailVerified || !isAuthorizedAdminEmail(auth.currentUser?.email)) {
    throw new Error(ADMIN_ONLY_ERROR_MESSAGE);
  }
  const safeUid = sanitizeFirestoreId(uid);
  const path = getPrivateGmailOAuthPath(safeUid);
  const tokenRef = getPrivateGmailOAuthRef(safeUid);
  const expiresAtMs = Date.now() + GOOGLE_ACCESS_TOKEN_TTL_MS;
  const cleanToken = accessToken.slice(0, 4096);
  const cleanEmail = (email || '').trim().slice(0, 160);

  try {
    const snap = await getDoc(tokenRef);
    if (!snap.exists()) {
      await setDoc(tokenRef, {
        uid: safeUid,
        gmailAccessToken: cleanToken,
        gmailEmail: cleanEmail,
        expiresAtMs,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    } else {
      await updateDoc(tokenRef, {
        gmailAccessToken: cleanToken,
        gmailEmail: cleanEmail,
        expiresAtMs,
        updatedAt: serverTimestamp(),
      });
    }
    cachedGoogleAccessToken = cleanToken;
    cachedGoogleEmail = cleanEmail || null;
    cachedGoogleTokenExpiresAtMs = expiresAtMs;
    return cleanToken;
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, path);
  }
}

export async function loadPersistedGoogleAccessToken(uid: string): Promise<string | null> {
  if (
    !uid ||
    !auth.currentUser ||
    auth.currentUser.uid !== uid ||
    !auth.currentUser.emailVerified ||
    !isAuthorizedAdminEmail(auth.currentUser.email)
  ) {
    return null;
  }
  const tokenRef = getPrivateGmailOAuthRef(uid);
  try {
    const snap = await getDoc(tokenRef);
    if (!snap.exists()) {
      return null;
    }
    const data = snap.data() as {
      gmailAccessToken?: unknown;
      gmailEmail?: unknown;
      expiresAtMs?: unknown;
    };
    const token = typeof data.gmailAccessToken === 'string' ? data.gmailAccessToken : '';
    const email = typeof data.gmailEmail === 'string' && data.gmailEmail ? data.gmailEmail : null;
    const expiresAtMs = typeof data.expiresAtMs === 'number' ? data.expiresAtMs : 0;

    if (!token || expiresAtMs <= Date.now()) {
      clearInMemoryGoogleSession();
      await deleteDoc(tokenRef).catch(() => {});
      return null;
    }

    cachedGoogleAccessToken = token;
    cachedGoogleEmail = email;
    cachedGoogleTokenExpiresAtMs = expiresAtMs;
    return token;
  } catch (err) {
    console.warn('Unable to hydrate persisted Gmail OAuth token:', err);
    return null;
  }
}

export function getCachedGoogleAccessToken(): string | null {
  if (
    cachedGoogleAccessToken &&
    cachedGoogleTokenExpiresAtMs !== null &&
    Date.now() >= cachedGoogleTokenExpiresAtMs
  ) {
    clearInMemoryGoogleSession();
    return null;
  }
  return cachedGoogleAccessToken;
}

export function getCachedGoogleEmail(): string | null {
  return getCachedGoogleAccessToken() ? cachedGoogleEmail : null;
}

export function clearCachedGoogleAccessToken(): void {
  clearInMemoryGoogleSession();
  void deletePersistedGoogleAccessToken(auth.currentUser?.uid);
}

export function formatFirebaseAuthError(err: unknown): string {
  const raw = err instanceof Error ? err.message : String(err || 'Google sign-in failed.');
  if (raw.includes('auth/cancelled-popup-request')) {
    return 'A Google authorization popup was already open or interrupted. Please complete the open popup or click Authorize once to retry.';
  }
  if (
    raw.includes('access_denied') ||
    raw.includes('auth/user-cancelled') ||
    raw.includes('auth/popup-closed-by-user') ||
    raw.includes('admin_policy_enforced') ||
    raw.includes('org_internal')
  ) {
    return `Google blocked or closed the Gmail authorization popup ("Error 403: access_denied"). Because project ${firebaseConfig.projectId} is in OAuth Testing mode for restricted Gmail permissions, open "Add OAuth Test Users" below and add the Gmail address you want to authorize under Test users, then retry.`;
  }
  if (raw.includes('auth/popup-blocked')) {
    return 'Your browser blocked the Google sign-in popup. Allow popups for this site and click Authorize again.';
  }
  if (raw.includes('auth/unauthorized-domain')) {
    const host = typeof window !== 'undefined' ? window.location.hostname : '';
    return host
      ? `Domain "${host}" is not yet authorized in Firebase Authentication for project "${firebaseConfig.projectId}". Add "${host}" in Firebase Console → Project "${firebaseConfig.projectId}" → Build → Authentication → Settings tab → Authorized domains (or Google Cloud Console → Identity Platform → Settings → Security → Authorized domains).`
      : 'This preview or published URL is not authorized in Firebase Authentication settings.';
  }
  return raw;
}

export async function signInWithGoogle(): Promise<{ user: User; oauthAccessToken: string | null }> {
  if (inFlightSignIn) {
    return inFlightSignIn;
  }
  const previousUid = auth.currentUser?.uid || null;
  inFlightSignIn = (async () => {
    try {
      isSigningIn = true;
      const result = await signInWithPopup(auth, baseGoogleProvider);
      if (previousUid && previousUid !== result.user.uid) {
        clearInMemoryGoogleSession();
      }
      const credential = GoogleAuthProvider.credentialFromResult(result);
      const oauthAccessToken = credential?.accessToken || null;
      cachedSignInOAuthAccessToken = oauthAccessToken;
      cachedSignInOAuthUid = result.user.uid;
      return { user: result.user, oauthAccessToken };
    } finally {
      isSigningIn = false;
      inFlightSignIn = null;
    }
  })();
  return inFlightSignIn;
}

export async function reconnectGmailOAuth(): Promise<{
  accessToken: string;
  email: string | null;
  uid: string | null;
  user: User;
}> {
  if (inFlightGmailOAuth) {
    return inFlightGmailOAuth;
  }
  inFlightGmailOAuth = (async () => {
    const primaryUser = auth.currentUser;
    const adminUser = getAdminSessionUser();
    if (!primaryUser && adminUser) {
      throw new Error(
        'Gmail OAuth popups require a signed-in Google account. Click "Continue with Google" to authorize Gmail API access.'
      );
    }
    if (!primaryUser?.emailVerified || !isAuthorizedAdminEmail(primaryUser?.email)) {
      throw new Error(ADMIN_ONLY_ERROR_MESSAGE);
    }
    const targetAuth = getGmailOAuthClientAuth();
    try {
      isSigningIn = true;
      const result = await signInWithPopup(targetAuth, gmailGoogleProvider);
      const credential = GoogleAuthProvider.credentialFromResult(result);
      if (!credential?.accessToken) {
        throw new Error(
          'Google did not return a Gmail OAuth access token. Please grant Gmail access in the Google popup and try again.'
        );
      }
      const ownerUid = primaryUser?.uid || result.user.uid;
      const authorizedEmail = result.user.email || primaryUser?.email || null;
      const persistedToken = await persistGoogleAccessToken(
        ownerUid,
        credential.accessToken,
        authorizedEmail
      );
      if (primaryUser) {
        void signOut(targetAuth).catch(() => {});
      }
      return {
        accessToken: persistedToken,
        email: authorizedEmail,
        uid: ownerUid || null,
        user: primaryUser || result.user,
      };
    } finally {
      isSigningIn = false;
      inFlightGmailOAuth = null;
    }
  })();
  return inFlightGmailOAuth;
}

export async function signOutUser(): Promise<void> {
  const uid = auth.currentUser?.uid;
  const adminToken = getAdminSessionToken();
  clearInMemoryGoogleSession();
  clearAdminSession();
  if (adminToken && !adminToken.startsWith('mm_static_admin_') && isApiBackendConfigured()) {
    void fetch(resolveApiUrl('/api/admin-auth/logout'), {
      method: 'POST',
      headers: { Authorization: `Bearer ${adminToken}` },
    }).catch(() => {});
  }
  await deletePersistedGoogleAccessToken(uid);
  await signOut(auth);
}

export function subscribeAuthState(
  onUser: (user: User | null, accessToken: string | null) => void
) {
  let latestEventId = 0;
  let latestFirebaseUser: User | null = auth.currentUser;

  const resolveEffectiveUser = () => {
    const adminSession = getAdminSessionUser();
    if (latestFirebaseUser) {
      return latestFirebaseUser;
    }
    if (adminSession) {
      return adminSession as unknown as User;
    }
    return null;
  };

  const emitEffective = () => {
    const eventId = ++latestEventId;
    const effective = resolveEffectiveUser();
    if (!effective) {
      clearInMemoryGoogleSession();
      onUser(null, null);
      return;
    }
    const emitCurrentAuthState = () => {
      if (eventId === latestEventId) {
        onUser(effective, getCachedGoogleAccessToken());
      }
    };

    if (latestFirebaseUser && inFlightSignIn) {
      void inFlightSignIn.then(emitCurrentAuthState, emitCurrentAuthState);
    } else {
      emitCurrentAuthState();
    }

    if (latestFirebaseUser) {
      if (inFlightGmailOAuth) {
        void inFlightGmailOAuth.then(emitCurrentAuthState, emitCurrentAuthState);
      } else if (!getCachedGoogleAccessToken()) {
        void loadPersistedGoogleAccessToken(latestFirebaseUser.uid).then((token) => {
          if (token) {
            emitCurrentAuthState();
          }
        });
      }
    }
  };

  const unsubFirebase = onAuthStateChanged(auth, (user) => {
    if (!user && isSigningIn) {
      return;
    }
    latestFirebaseUser = user;
    emitEffective();
  });

  const unsubAdmin = subscribeAdminSession(() => {
    emitEffective();
  });

  return () => {
    unsubFirebase();
    unsubAdmin();
  };
}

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
    email?: string | null;
    emailVerified?: boolean | null;
    isAnonymous?: boolean | null;
    tenantId?: string | null;
    providerInfo?: {
      providerId?: string | null;
      email?: string | null;
    }[];
  };
}

function isSerializedFirestoreError(message: string): boolean {
  try {
    const parsed = JSON.parse(message) as Partial<FirestoreErrorInfo>;
    return (
      typeof parsed === 'object' &&
      parsed !== null &&
      typeof parsed.error === 'string' &&
      'operationType' in parsed &&
      'path' in parsed &&
      'authInfo' in parsed
    );
  } catch {
    return false;
  }
}

export function handleFirestoreError(
  error: unknown,
  operationType: OperationType,
  path: string | null
): never {
  if (error instanceof Error && isSerializedFirestoreError(error.message)) {
    throw error;
  }
  const errInfo: FirestoreErrorInfo = {
    error: error instanceof Error ? error.message : String(error),
    authInfo: {
      userId: auth.currentUser?.uid,
      email: auth.currentUser?.email,
      emailVerified: auth.currentUser?.emailVerified,
      isAnonymous: auth.currentUser?.isAnonymous,
      tenantId: auth.currentUser?.tenantId,
      providerInfo:
        auth.currentUser?.providerData?.map((provider) => ({
          providerId: provider.providerId,
          email: provider.email,
        })) || [],
    },
    operationType,
    path,
  };
  console.error('Firestore Error: ', JSON.stringify(errInfo));
  throw new Error(JSON.stringify(errInfo));
}

export async function testConnection(): Promise<boolean> {
  if (!auth.currentUser && getAdminSessionToken()) {
    return true;
  }
  try {
    await getDocFromServer(doc(db, 'test', 'connection'));
    return true;
  } catch (error) {
    if (error instanceof Error && error.message.includes('the client is offline')) {
      console.error('Please check your Firebase configuration.');
      return false;
    }
    // Permission denied on nonexistent test/connection doc still proves server connectivity
    return true;
  }
}
