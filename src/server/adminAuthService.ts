import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { AUTHORIZED_ADMIN_EMAIL } from '../lib/accessControl.ts';
import {
  deleteStoredAdminAuthRecord,
  getStoredAdminAuthRecord,
  saveStoredAdminAuthRecord,
} from './adminWorkspaceStore.ts';

function getDataDir(): string {
  if (process.env.MEGAMANAGER_DATA_DIR) {
    return path.resolve(process.env.MEGAMANAGER_DATA_DIR);
  }
  if (process.env.VITEST === 'true') {
    return path.join(os.tmpdir(), 'megamanager-vitest-data');
  }
  return path.resolve(process.cwd(), '.data');
}

function getAdminAuthFilePath(): string {
  return path.join(getDataDir(), 'admin-auth.json');
}

// Pre-hashed initial bootstrap credentials (username: 'Root') stored permanently as salted scrypt hash
const BOOTSTRAP_ROOT_USERNAME = 'Root';
const BOOTSTRAP_ROOT_SALT = '474ae5d52d788c1d30b9fd65c3ef1136';
const BOOTSTRAP_ROOT_HASH =
  'b6bd747c5ccd286b31198e14005524bc0e50465d86ecbdbdf87f149bc42c1dfb66e7c8f8b4c0d4a3edef8bd7d92e67f4753576ba6bb6961b917c0f5740d610f8';

const SESSION_TTL_MS = 12 * 60 * 60 * 1000;
const TOKEN_PREFIX = 'mm_admin_';

// Ephemeral fallback signing key when SESSION_SECRET is unset (never persisted to disk)
const IN_MEMORY_SESSION_SECRET = crypto.randomBytes(32);

interface PersistedAdminRecord {
  username: string;
  passwordSalt: string;
  passwordHash: string;
  pinSalt?: string;
  pinHash?: string;
  pinUpdatedAt?: string;
  minTokenIat?: number;
  createdAt: string;
  updatedAt: string;
}

export interface AdminAuthStatus {
  configured: boolean;
  needsSetup: boolean;
  envConfigured: boolean;
  pinConfigured: boolean;
  username: string;
}

export interface AdminSessionClaims {
  jti: string;
  sub: string;
  username: string;
  email: string;
  role: 'super_admin';
  authMethod: 'admin_password';
  iat: number;
  exp: number;
}

const revokedTokenJtis = new Set<string>();
const attemptWindows = new Map<string, { count: number; resetAt: number }>();

function shouldAutoSeedRoot(): boolean {
  return process.env.VITEST !== 'true' || process.env.MEGAMANAGER_ENABLE_ROOT_SEED === 'true';
}

function getDefaultAdminUsername(): string {
  return shouldAutoSeedRoot() ? BOOTSTRAP_ROOT_USERNAME : 'admin';
}

function getSigningKey(): Buffer {
  const configured = (process.env.SESSION_SECRET || '').trim();
  if (configured) {
    return crypto.createHash('sha256').update(configured, 'utf-8').digest();
  }
  return IN_MEMORY_SESSION_SECRET;
}

function encodeBase64Url(input: Buffer | string): string {
  const buf = typeof input === 'string' ? Buffer.from(input, 'utf-8') : input;
  return buf.toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function decodeBase64Url(input: string): Buffer {
  const padded = input.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - (input.length % 4)) % 4);
  return Buffer.from(padded, 'base64');
}

function ensureDataDir(): void {
  const dir = getDataDir();
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }
}

function parseAdminRecordShape(raw: unknown): PersistedAdminRecord | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const parsed = raw as Partial<PersistedAdminRecord>;
  if (
    typeof parsed.username === 'string' &&
    parsed.username.trim().length >= 2 &&
    typeof parsed.passwordSalt === 'string' &&
    parsed.passwordSalt.length >= 16 &&
    typeof parsed.passwordHash === 'string' &&
    parsed.passwordHash.length === 128
  ) {
    const hasPin =
      typeof parsed.pinSalt === 'string' &&
      parsed.pinSalt.length >= 16 &&
      typeof parsed.pinHash === 'string' &&
      parsed.pinHash.length === 128;

    return {
      username: parsed.username.trim(),
      passwordSalt: parsed.passwordSalt,
      passwordHash: parsed.passwordHash,
      ...(hasPin
        ? {
            pinSalt: parsed.pinSalt,
            pinHash: parsed.pinHash,
            ...(typeof parsed.pinUpdatedAt === 'string' ? { pinUpdatedAt: parsed.pinUpdatedAt } : {}),
          }
        : {}),
      ...(typeof parsed.minTokenIat === 'number' && Number.isFinite(parsed.minTokenIat)
        ? { minTokenIat: parsed.minTokenIat }
        : {}),
      createdAt: typeof parsed.createdAt === 'string' ? parsed.createdAt : new Date().toISOString(),
      updatedAt: typeof parsed.updatedAt === 'string' ? parsed.updatedAt : new Date().toISOString(),
    };
  }
  return null;
}

function readPersistedAdminRecordRaw(): PersistedAdminRecord | null {
  try {
    // 1. Check permanent workspace database (`admins/root_admin` in admin-workspace.json)
    const dbDoc = parseAdminRecordShape(getStoredAdminAuthRecord());
    // 2. Check dedicated auth store file (`.data/admin-auth.json`)
    const filePath = getAdminAuthFilePath();
    let fileDoc: PersistedAdminRecord | null = null;
    if (fs.existsSync(filePath)) {
      const raw = fs.readFileSync(filePath, 'utf-8');
      fileDoc = parseAdminRecordShape(JSON.parse(raw));
    }

    if (dbDoc && fileDoc) {
      // Pick the most recently updated copy so both stores remain synchronized
      const dbTime = Date.parse(dbDoc.updatedAt) || 0;
      const fileTime = Date.parse(fileDoc.updatedAt) || 0;
      const winner = dbTime >= fileTime ? dbDoc : fileDoc;
      if (dbTime !== fileTime) {
        if (winner === dbDoc) {
          ensureDataDir();
          fs.writeFileSync(filePath, JSON.stringify(winner, null, 2), { encoding: 'utf-8', mode: 0o600 });
        } else {
          saveStoredAdminAuthRecord({ ...winner });
        }
      }
      return winner;
    }

    if (dbDoc) {
      ensureDataDir();
      fs.writeFileSync(filePath, JSON.stringify(dbDoc, null, 2), { encoding: 'utf-8', mode: 0o600 });
      return dbDoc;
    }

    if (fileDoc) {
      saveStoredAdminAuthRecord({ ...fileDoc });
      return fileDoc;
    }

    return null;
  } catch {
    return null;
  }
}

function writePersistedAdminRecord(record: PersistedAdminRecord, exclusive = false): void {
  ensureDataDir();
  const filePath = getAdminAuthFilePath();
  if (exclusive) {
    const fd = fs.openSync(filePath, 'wx', 0o600);
    try {
      fs.writeFileSync(fd, JSON.stringify(record, null, 2), 'utf-8');
    } finally {
      fs.closeSync(fd);
    }
    saveStoredAdminAuthRecord({ ...record });
    return;
  }
  fs.writeFileSync(filePath, JSON.stringify(record, null, 2), { encoding: 'utf-8', mode: 0o600 });
  saveStoredAdminAuthRecord({ ...record });
}

function readPersistedAdminRecord(): PersistedAdminRecord | null {
  const existing = readPersistedAdminRecordRaw();
  if (existing) {
    return existing;
  }
  if (!shouldAutoSeedRoot()) {
    return null;
  }
  const now = new Date().toISOString();
  const seeded: PersistedAdminRecord = {
    username: BOOTSTRAP_ROOT_USERNAME,
    passwordSalt: BOOTSTRAP_ROOT_SALT,
    passwordHash: BOOTSTRAP_ROOT_HASH,
    createdAt: now,
    updatedAt: now,
  };
  try {
    writePersistedAdminRecord(seeded, false);
  } catch {
    return readPersistedAdminRecordRaw() || seeded;
  }
  return seeded;
}

function hashPasswordScrypt(password: string, saltHex: string): string {
  return crypto.scryptSync(password, saltHex, 64).toString('hex');
}

function verifyPasswordScrypt(candidate: string, saltHex: string, expectedHashHex: string): boolean {
  const actualBuf = Buffer.from(hashPasswordScrypt(candidate, saltHex), 'hex');
  const expectedBuf = Buffer.from(expectedHashHex, 'hex');
  if (actualBuf.length !== expectedBuf.length) return false;
  return crypto.timingSafeEqual(actualBuf, expectedBuf);
}

function verifySecretConstantTime(candidate: string, expected: string): boolean {
  const candidateDigest = crypto.createHash('sha256').update(candidate, 'utf-8').digest();
  const expectedDigest = crypto.createHash('sha256').update(expected, 'utf-8').digest();
  return crypto.timingSafeEqual(candidateDigest, expectedDigest);
}

export function normalizeAdminUsername(raw: unknown): string {
  return typeof raw === 'string' ? raw.trim() : '';
}

export function getEnvAdminConfig(): {
  configured: boolean;
  username: string;
  password: string;
  resetPin: string;
} {
  const allowEnvOverride =
    process.env.VITEST === 'true' || process.env.MEGAMANAGER_FORCE_ENV_ADMIN === 'true';
  const envPassword = allowEnvOverride ? (process.env.ADMIN_PASSWORD || '').trim() : '';
  const defaultName = getDefaultAdminUsername();
  const envUsername = allowEnvOverride
    ? (process.env.ADMIN_USERNAME || defaultName).trim() || defaultName
    : defaultName;
  const resetPin = (process.env.ADMIN_RESET_PIN || '').trim();
  return {
    configured: envPassword.length > 0,
    username: envUsername,
    password: envPassword,
    resetPin,
  };
}

export function getAdminAuthStatus(): AdminAuthStatus {
  const envCfg = getEnvAdminConfig();
  if (envCfg.configured) {
    return {
      configured: true,
      needsSetup: false,
      envConfigured: true,
      pinConfigured: envCfg.resetPin.length >= 4,
      username: envCfg.username,
    };
  }
  const persisted = readPersistedAdminRecord();
  if (persisted) {
    return {
      configured: true,
      needsSetup: false,
      envConfigured: false,
      pinConfigured: Boolean(persisted.pinHash && persisted.pinSalt) || envCfg.resetPin.length >= 4,
      username: persisted.username,
    };
  }
  return {
    configured: false,
    needsSetup: true,
    envConfigured: false,
    pinConfigured: envCfg.resetPin.length >= 4,
    username: envCfg.username,
  };
}

export function checkAdminAuthRateLimit(
  clientIp: string,
  maxAttempts = 12,
  windowMs = 60_000
): { allowed: boolean; retryAfterSeconds: number } {
  const now = Date.now();
  const key = clientIp || 'unknown';
  const entry = attemptWindows.get(key);
  if (!entry || now >= entry.resetAt) {
    attemptWindows.set(key, { count: 1, resetAt: now + windowMs });
    return { allowed: true, retryAfterSeconds: 0 };
  }
  if (entry.count >= maxAttempts) {
    return {
      allowed: false,
      retryAfterSeconds: Math.max(1, Math.ceil((entry.resetAt - now) / 1000)),
    };
  }
  entry.count += 1;
  attemptWindows.set(key, entry);
  return { allowed: true, retryAfterSeconds: 0 };
}

export function issueAdminSessionToken(
  username: string,
  issuedAtMs = Date.now()
): {
  token: string;
  claims: AdminSessionClaims;
  expiresAt: string;
} {
  const now = issuedAtMs;
  const exp = now + SESSION_TTL_MS;
  const defaultName = getDefaultAdminUsername();
  const claims: AdminSessionClaims = {
    jti: crypto.randomBytes(16).toString('hex'),
    sub: 'admin_local_root',
    username: username.trim() || defaultName,
    email: AUTHORIZED_ADMIN_EMAIL,
    role: 'super_admin',
    authMethod: 'admin_password',
    iat: now,
    exp,
  };
  const payloadB64 = encodeBase64Url(JSON.stringify(claims));
  const sigB64 = encodeBase64Url(
    crypto.createHmac('sha256', getSigningKey()).update(payloadB64).digest()
  );
  return {
    token: `${TOKEN_PREFIX}${payloadB64}.${sigB64}`,
    claims,
    expiresAt: new Date(exp).toISOString(),
  };
}

export function verifyAdminSessionToken(token: string): AdminSessionClaims | null {
  if (!token || !token.startsWith(TOKEN_PREFIX)) return null;
  const body = token.slice(TOKEN_PREFIX.length);
  const dotIdx = body.indexOf('.');
  if (dotIdx <= 0) return null;
  const payloadB64 = body.slice(0, dotIdx);
  const sigB64 = body.slice(dotIdx + 1);
  if (!payloadB64 || !sigB64) return null;

  try {
    const expectedSig = crypto.createHmac('sha256', getSigningKey()).update(payloadB64).digest();
    const providedSig = decodeBase64Url(sigB64);
    if (expectedSig.length !== providedSig.length || !crypto.timingSafeEqual(expectedSig, providedSig)) {
      return null;
    }
    const parsed = JSON.parse(decodeBase64Url(payloadB64).toString('utf-8')) as Partial<AdminSessionClaims>;
    if (
      typeof parsed.jti !== 'string' ||
      revokedTokenJtis.has(parsed.jti) ||
      parsed.role !== 'super_admin' ||
      parsed.authMethod !== 'admin_password' ||
      typeof parsed.iat !== 'number' ||
      typeof parsed.exp !== 'number' ||
      Date.now() >= parsed.exp ||
      typeof parsed.email !== 'string' ||
      typeof parsed.username !== 'string'
    ) {
      return null;
    }
    const persisted = readPersistedAdminRecordRaw();
    if (persisted?.minTokenIat && parsed.iat < persisted.minTokenIat) {
      return null;
    }
    return parsed as AdminSessionClaims;
  } catch {
    return null;
  }
}

export function revokeAdminSessionToken(token: string): boolean {
  const claims = verifyAdminSessionToken(token);
  if (!claims) return false;
  if (revokedTokenJtis.size >= 5000) {
    revokedTokenJtis.clear();
  }
  revokedTokenJtis.add(claims.jti);
  return true;
}

export function claimFirstRunAdminAccount(input: {
  username?: unknown;
  password?: unknown;
  resetPin?: unknown;
}): { token: string; claims: AdminSessionClaims; expiresAt: string; status: AdminAuthStatus } {
  const envCfg = getEnvAdminConfig();
  if (envCfg.configured || readPersistedAdminRecord() !== null) {
    const err = new Error('Admin account has already been configured. Sign in with your admin credentials.');
    (err as Error & { statusCode?: number }).statusCode = 409;
    throw err;
  }

  const defaultName = getDefaultAdminUsername();
  const rawUsername = normalizeAdminUsername(input.username || envCfg.username || defaultName);
  const cleanUsername = rawUsername || defaultName;
  if (!/^[a-zA-Z0-9._-]{2,64}$/.test(cleanUsername)) {
    const err = new Error('Admin username must be 2-64 characters using letters, numbers, dots, underscores, or hyphens.');
    (err as Error & { statusCode?: number }).statusCode = 400;
    throw err;
  }

  const password = typeof input.password === 'string' ? input.password : '';
  if (password.length < 6 || password.length > 128) {
    const err = new Error('Admin password must be between 6 and 128 characters.');
    (err as Error & { statusCode?: number }).statusCode = 400;
    throw err;
  }

  let pinFields: { pinSalt: string; pinHash: string; pinUpdatedAt: string } | undefined;
  const rawPin = typeof input.resetPin === 'string' ? input.resetPin.trim() : '';
  if (rawPin) {
    if (!/^[a-zA-Z0-9]{4,16}$/.test(rawPin)) {
      const err = new Error('Reset PIN must be 4-16 alphanumeric or numeric characters.');
      (err as Error & { statusCode?: number }).statusCode = 400;
      throw err;
    }
    const pinSalt = crypto.randomBytes(16).toString('hex');
    const pinHash = hashPasswordScrypt(rawPin, pinSalt);
    pinFields = {
      pinSalt,
      pinHash,
      pinUpdatedAt: new Date().toISOString(),
    };
  }

  const salt = crypto.randomBytes(16).toString('hex');
  const hash = hashPasswordScrypt(password, salt);
  const now = new Date().toISOString();

  try {
    writePersistedAdminRecord(
      {
        username: cleanUsername,
        passwordSalt: salt,
        passwordHash: hash,
        ...(pinFields || {}),
        createdAt: now,
        updatedAt: now,
      },
      true
    );
  } catch (err) {
    const code = err && typeof err === 'object' && 'code' in err ? String((err as { code?: unknown }).code) : '';
    if (code === 'EEXIST') {
      const conflictErr = new Error('Admin account was already claimed. Sign in instead.');
      (conflictErr as Error & { statusCode?: number }).statusCode = 409;
      throw conflictErr;
    }
    throw err;
  }

  const session = issueAdminSessionToken(cleanUsername);
  return {
    ...session,
    status: getAdminAuthStatus(),
  };
}

export function authenticateAdminPassword(input: {
  username?: unknown;
  password?: unknown;
}): { token: string; claims: AdminSessionClaims; expiresAt: string } {
  const cleanUsername = normalizeAdminUsername(input.username);
  const password = typeof input.password === 'string' ? input.password : '';

  if (!cleanUsername || !password) {
    const err = new Error('Username and password are required.');
    (err as Error & { statusCode?: number }).statusCode = 400;
    throw err;
  }

  const envCfg = getEnvAdminConfig();
  if (envCfg.configured) {
    const usernameOk = cleanUsername.toLowerCase() === envCfg.username.toLowerCase();
    const passwordOk = verifySecretConstantTime(password, envCfg.password);
    if (!usernameOk || !passwordOk) {
      const err = new Error('Invalid admin username or password.');
      (err as Error & { statusCode?: number }).statusCode = 401;
      throw err;
    }
    return issueAdminSessionToken(envCfg.username);
  }

  const persisted = readPersistedAdminRecord();
  if (!persisted) {
    const err = new Error('Admin password is not configured yet. Complete first-run setup first.');
    (err as Error & { statusCode?: number }).statusCode = 412;
    throw err;
  }

  const usernameOk = cleanUsername.toLowerCase() === persisted.username.toLowerCase();
  const passwordOk = verifyPasswordScrypt(password, persisted.passwordSalt, persisted.passwordHash);
  if (!usernameOk || !passwordOk) {
    const err = new Error('Invalid admin username or password.');
    (err as Error & { statusCode?: number }).statusCode = 401;
    throw err;
  }

  return issueAdminSessionToken(persisted.username);
}

export function rotateAdminPassword(input: {
  currentPassword?: unknown;
  newUsername?: unknown;
  newPassword?: unknown;
  bypassCurrentPasswordForGoogleAdmin?: boolean;
}): { username: string; updatedAt: string } {
  const envCfg = getEnvAdminConfig();
  if (envCfg.configured) {
    const err = new Error('Admin credentials are controlled by ADMIN_PASSWORD in environment secrets.');
    (err as Error & { statusCode?: number }).statusCode = 409;
    throw err;
  }
  const persisted = readPersistedAdminRecord();
  if (!persisted) {
    const err = new Error('Admin account has not been set up yet.');
    (err as Error & { statusCode?: number }).statusCode = 404;
    throw err;
  }

  const currentPassword = typeof input.currentPassword === 'string' ? input.currentPassword : '';
  const newPassword = typeof input.newPassword === 'string' ? input.newPassword : '';
  const candidateUsername = normalizeAdminUsername(input.newUsername || persisted.username) || persisted.username;

  if (
    !input.bypassCurrentPasswordForGoogleAdmin &&
    !verifyPasswordScrypt(currentPassword, persisted.passwordSalt, persisted.passwordHash)
  ) {
    const err = new Error('Current admin password is incorrect.');
    (err as Error & { statusCode?: number }).statusCode = 401;
    throw err;
  }
  if (!/^[a-zA-Z0-9._-]{2,64}$/.test(candidateUsername)) {
    const err = new Error('Admin username must be 2-64 characters.');
    (err as Error & { statusCode?: number }).statusCode = 400;
    throw err;
  }
  if (newPassword.length < 6 || newPassword.length > 128) {
    const err = new Error('New password must be between 6 and 128 characters.');
    (err as Error & { statusCode?: number }).statusCode = 400;
    throw err;
  }

  const salt = crypto.randomBytes(16).toString('hex');
  const hash = hashPasswordScrypt(newPassword, salt);
  const updatedAt = new Date().toISOString();
  writePersistedAdminRecord(
    {
      ...persisted,
      username: candidateUsername,
      passwordSalt: salt,
      passwordHash: hash,
      minTokenIat: Date.now() + 1,
      updatedAt,
    },
    false
  );
  return { username: candidateUsername, updatedAt };
}

export function setAdminResetPin(input: {
  currentPassword?: unknown;
  pin?: unknown;
  bypassCurrentPasswordForGoogleAdmin?: boolean;
}): { pinConfigured: boolean; pinUpdatedAt: string } {
  const envCfg = getEnvAdminConfig();
  if (envCfg.configured) {
    const err = new Error(
      'Admin credentials are controlled by ADMIN_PASSWORD in environment secrets. Set ADMIN_RESET_PIN in environment secrets if needed.'
    );
    (err as Error & { statusCode?: number }).statusCode = 409;
    throw err;
  }
  const persisted = readPersistedAdminRecord();
  if (!persisted) {
    const err = new Error('Admin account has not been set up yet.');
    (err as Error & { statusCode?: number }).statusCode = 404;
    throw err;
  }

  const currentPassword = typeof input.currentPassword === 'string' ? input.currentPassword : '';
  const cleanPin = typeof input.pin === 'string' ? input.pin.trim() : '';

  if (
    !input.bypassCurrentPasswordForGoogleAdmin &&
    !verifyPasswordScrypt(currentPassword, persisted.passwordSalt, persisted.passwordHash)
  ) {
    const err = new Error('Current admin password is incorrect.');
    (err as Error & { statusCode?: number }).statusCode = 401;
    throw err;
  }

  if (!/^[a-zA-Z0-9]{4,16}$/.test(cleanPin)) {
    const err = new Error('Reset PIN must be 4-16 digits or letters with no spaces.');
    (err as Error & { statusCode?: number }).statusCode = 400;
    throw err;
  }

  const pinSalt = crypto.randomBytes(16).toString('hex');
  const pinHash = hashPasswordScrypt(cleanPin, pinSalt);
  const now = new Date().toISOString();

  writePersistedAdminRecord(
    {
      ...persisted,
      pinSalt,
      pinHash,
      pinUpdatedAt: now,
      updatedAt: now,
    },
    false
  );

  return { pinConfigured: true, pinUpdatedAt: now };
}

export function resetAdminPasswordWithPin(input: {
  username?: unknown;
  pin?: unknown;
  newPassword?: unknown;
}): { token: string; claims: AdminSessionClaims; expiresAt: string; status: AdminAuthStatus } {
  const envCfg = getEnvAdminConfig();
  if (envCfg.configured) {
    const err = new Error('Admin password is locked by ADMIN_PASSWORD in environment secrets.');
    (err as Error & { statusCode?: number }).statusCode = 409;
    throw err;
  }

  const persisted = readPersistedAdminRecord();
  if (!persisted) {
    const err = new Error('Admin account has not been configured yet.');
    (err as Error & { statusCode?: number }).statusCode = 412;
    throw err;
  }

  const cleanUsername = normalizeAdminUsername(input.username);
  const cleanPin = typeof input.pin === 'string' ? input.pin.trim() : '';
  const newPassword = typeof input.newPassword === 'string' ? input.newPassword : '';

  if (!cleanUsername || !cleanPin) {
    const err = new Error('Username and Reset PIN are required.');
    (err as Error & { statusCode?: number }).statusCode = 400;
    throw err;
  }

  const hasStoredPin = Boolean(persisted.pinSalt && persisted.pinHash);
  const hasEnvPin = envCfg.resetPin.length >= 4;
  if (!hasStoredPin && !hasEnvPin) {
    const err = new Error(
      'No Reset PIN is configured yet. Sign in with your Admin password or Google Super Admin and set a Recovery PIN in Settings.'
    );
    (err as Error & { statusCode?: number }).statusCode = 412;
    throw err;
  }

  const usernameOk = cleanUsername.toLowerCase() === persisted.username.toLowerCase();
  const pinMatchesStored =
    hasStoredPin && verifyPasswordScrypt(cleanPin, persisted.pinSalt!, persisted.pinHash!);
  const pinMatchesEnv = hasEnvPin && verifySecretConstantTime(cleanPin, envCfg.resetPin);

  if (!usernameOk || (!pinMatchesStored && !pinMatchesEnv)) {
    const err = new Error('Invalid username or Reset PIN.');
    (err as Error & { statusCode?: number }).statusCode = 401;
    throw err;
  }

  if (newPassword.length < 6 || newPassword.length > 128) {
    const err = new Error('New password must be between 6 and 128 characters.');
    (err as Error & { statusCode?: number }).statusCode = 400;
    throw err;
  }

  const salt = crypto.randomBytes(16).toString('hex');
  const hash = hashPasswordScrypt(newPassword, salt);
  const now = new Date().toISOString();
  const tokenCutoffMs = Date.now() + 1;

  writePersistedAdminRecord(
    {
      ...persisted,
      passwordSalt: salt,
      passwordHash: hash,
      minTokenIat: tokenCutoffMs,
      updatedAt: now,
    },
    false
  );

  const session = issueAdminSessionToken(persisted.username, tokenCutoffMs);
  return {
    ...session,
    status: getAdminAuthStatus(),
  };
}

export function clearAdminAuthStateForTests(): void {
  revokedTokenJtis.clear();
  attemptWindows.clear();
  const filePath = getAdminAuthFilePath();
  if (fs.existsSync(filePath)) {
    fs.rmSync(filePath, { force: true });
  }
  deleteStoredAdminAuthRecord();
}
