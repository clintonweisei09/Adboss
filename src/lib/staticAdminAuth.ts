import { AUTHORIZED_ADMIN_EMAIL } from './accessControl.ts';
import type { AdminSessionUser } from './adminSession.ts';

// Pre-hashed initial bootstrap credentials (username: 'Root') matching src/server/adminAuthService.ts
export const BOOTSTRAP_ROOT_USERNAME = 'Root';
export const BOOTSTRAP_ROOT_SALT = '474ae5d52d788c1d30b9fd65c3ef1136';
export const BOOTSTRAP_ROOT_HASH =
  'b6bd747c5ccd286b31198e14005524bc0e50465d86ecbdbdf87f149bc42c1dfb66e7c8f8b4c0d4a3edef8bd7d92e67f4753576ba6bb6961b917c0f5740d610f8';

const STATIC_ADMIN_AUTH_STORAGE_KEY = 'mm_static_admin_auth_v1';
const SCRYPT_N = 16384;
const SCRYPT_R = 8;
const SCRYPT_P = 1;
const SCRYPT_DK_LEN = 64;

export interface StaticAdminRecord {
  username: string;
  passwordSalt: string;
  passwordHash: string;
  pinSalt?: string;
  pinHash?: string;
  pinUpdatedAt?: string;
  createdAt: string;
  updatedAt: string;
}

export interface StaticAdminAuthStatus {
  configured: boolean;
  needsSetup: boolean;
  envConfigured: boolean;
  pinConfigured: boolean;
  username: string;
}

export interface StaticAdminSessionResult {
  token: string;
  admin: AdminSessionUser;
  expiresAt: string;
  status: StaticAdminAuthStatus;
}

function bytesToHex(bytes: Uint8Array): string {
  let hex = '';
  for (let i = 0; i < bytes.length; i += 1) {
    hex += bytes[i].toString(16).padStart(2, '0');
  }
  return hex;
}

function randomHex(byteLength = 16): string {
  const bytes = new Uint8Array(byteLength);
  globalThis.crypto.getRandomValues(bytes);
  return bytesToHex(bytes);
}

function constantTimeHexEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i += 1) {
    diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  }
  return diff === 0;
}

function rotl32(value: number, shift: number): number {
  return (value << shift) | (value >>> (32 - shift));
}

function salsa20_8(block: Uint32Array): void {
  const x = new Uint32Array(block);
  for (let i = 0; i < 8; i += 2) {
    // Column quarter-rounds
    x[4] ^= rotl32((x[0] + x[12]) | 0, 7);
    x[8] ^= rotl32((x[4] + x[0]) | 0, 9);
    x[12] ^= rotl32((x[8] + x[4]) | 0, 13);
    x[0] ^= rotl32((x[12] + x[8]) | 0, 18);

    x[9] ^= rotl32((x[5] + x[1]) | 0, 7);
    x[13] ^= rotl32((x[9] + x[5]) | 0, 9);
    x[1] ^= rotl32((x[13] + x[9]) | 0, 13);
    x[5] ^= rotl32((x[1] + x[13]) | 0, 18);

    x[14] ^= rotl32((x[10] + x[6]) | 0, 7);
    x[2] ^= rotl32((x[14] + x[10]) | 0, 9);
    x[6] ^= rotl32((x[2] + x[14]) | 0, 13);
    x[10] ^= rotl32((x[6] + x[2]) | 0, 18);

    x[3] ^= rotl32((x[15] + x[11]) | 0, 7);
    x[7] ^= rotl32((x[3] + x[15]) | 0, 9);
    x[11] ^= rotl32((x[7] + x[3]) | 0, 13);
    x[15] ^= rotl32((x[11] + x[7]) | 0, 18);

    // Row quarter-rounds
    x[1] ^= rotl32((x[0] + x[3]) | 0, 7);
    x[2] ^= rotl32((x[1] + x[0]) | 0, 9);
    x[3] ^= rotl32((x[2] + x[1]) | 0, 13);
    x[0] ^= rotl32((x[3] + x[2]) | 0, 18);

    x[6] ^= rotl32((x[5] + x[4]) | 0, 7);
    x[7] ^= rotl32((x[6] + x[5]) | 0, 9);
    x[4] ^= rotl32((x[7] + x[6]) | 0, 13);
    x[5] ^= rotl32((x[4] + x[7]) | 0, 18);

    x[11] ^= rotl32((x[10] + x[9]) | 0, 7);
    x[8] ^= rotl32((x[11] + x[10]) | 0, 9);
    x[9] ^= rotl32((x[8] + x[11]) | 0, 13);
    x[10] ^= rotl32((x[9] + x[8]) | 0, 18);

    x[12] ^= rotl32((x[15] + x[14]) | 0, 7);
    x[13] ^= rotl32((x[12] + x[15]) | 0, 9);
    x[14] ^= rotl32((x[13] + x[12]) | 0, 13);
    x[15] ^= rotl32((x[14] + x[13]) | 0, 18);
  }
  for (let i = 0; i < 16; i += 1) {
    block[i] = (block[i] + x[i]) >>> 0;
  }
}

function scryptBlockMix(bWords: Uint32Array, yWords: Uint32Array, r: number): void {
  const x = new Uint32Array(16);
  const lastBlockOffset = (2 * r - 1) * 16;
  for (let k = 0; k < 16; k += 1) {
    x[k] = bWords[lastBlockOffset + k];
  }

  for (let i = 0; i < 2 * r; i += 1) {
    const srcOffset = i * 16;
    for (let k = 0; k < 16; k += 1) {
      x[k] ^= bWords[srcOffset + k];
    }
    salsa20_8(x);
    const dstBlock = (i & 1) === 0 ? i >>> 1 : r + (i >>> 1);
    const dstOffset = dstBlock * 16;
    for (let k = 0; k < 16; k += 1) {
      yWords[dstOffset + k] = x[k];
    }
  }
}

function scryptRoMix(bBytes: Uint8Array, r: number, n: number): void {
  const blockWords = 32 * r; // 256 words when r = 8
  const x = new Uint32Array(blockWords);
  const y = new Uint32Array(blockWords);
  const v = new Uint32Array(n * blockWords);

  const view = new DataView(bBytes.buffer, bBytes.byteOffset, bBytes.byteLength);
  for (let k = 0; k < blockWords; k += 1) {
    x[k] = view.getUint32(k * 4, true);
  }

  for (let i = 0; i < n; i += 1) {
    v.set(x, i * blockWords);
    scryptBlockMix(x, y, r);
    x.set(y);
  }

  const integerifyIndex = (2 * r - 1) * 16;
  const mask = n - 1;
  for (let i = 0; i < n; i += 1) {
    const j = x[integerifyIndex] & mask;
    const vOffset = j * blockWords;
    for (let k = 0; k < blockWords; k += 1) {
      x[k] ^= v[vOffset + k];
    }
    scryptBlockMix(x, y, r);
    x.set(y);
  }

  for (let k = 0; k < blockWords; k += 1) {
    view.setUint32(k * 4, x[k], true);
  }
}

async function pbkdf2Sha256(
  passwordBytes: Uint8Array,
  saltBytes: Uint8Array,
  outputBytes: number
): Promise<Uint8Array> {
  const subtle = globalThis.crypto?.subtle;
  if (!subtle) {
    throw new Error('WebCrypto subtle API is unavailable in this browser environment.');
  }
  const key = await subtle.importKey(
    'raw',
    passwordBytes.buffer.slice(
      passwordBytes.byteOffset,
      passwordBytes.byteOffset + passwordBytes.byteLength
    ) as ArrayBuffer,
    'PBKDF2',
    false,
    ['deriveBits']
  );
  const bits = await subtle.deriveBits(
    {
      name: 'PBKDF2',
      hash: 'SHA-256',
      salt: saltBytes.buffer.slice(
        saltBytes.byteOffset,
        saltBytes.byteOffset + saltBytes.byteLength
      ) as ArrayBuffer,
      iterations: 1,
    },
    key,
    outputBytes * 8
  );
  return new Uint8Array(bits);
}

/**
 * RFC 7914 scrypt (N=16384, r=8, p=1, dkLen=64) matching Node.js `crypto.scryptSync(password, salt, 64)`.
 */
export async function deriveScryptHex(password: string, salt: string): Promise<string> {
  const encoder = new TextEncoder();
  const passwordBytes = encoder.encode(password);
  const saltBytes = encoder.encode(salt);
  const blockSize = 128 * SCRYPT_R;
  const b = await pbkdf2Sha256(passwordBytes, saltBytes, SCRYPT_P * blockSize);
  for (let i = 0; i < SCRYPT_P; i += 1) {
    scryptRoMix(b.subarray(i * blockSize, (i + 1) * blockSize), SCRYPT_R, SCRYPT_N);
  }
  const derived = await pbkdf2Sha256(passwordBytes, b, SCRYPT_DK_LEN);
  return bytesToHex(derived);
}

function getStorage(): Storage | null {
  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      return window.localStorage;
    }
  } catch {
    return null;
  }
  return null;
}

function parseStaticAdminRecord(raw: unknown): StaticAdminRecord | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const rec = raw as Partial<StaticAdminRecord>;
  if (
    typeof rec.username === 'string' &&
    rec.username.trim().length >= 2 &&
    typeof rec.passwordSalt === 'string' &&
    rec.passwordSalt.length >= 16 &&
    typeof rec.passwordHash === 'string' &&
    rec.passwordHash.length === 128
  ) {
    const hasPin =
      typeof rec.pinSalt === 'string' &&
      rec.pinSalt.length >= 16 &&
      typeof rec.pinHash === 'string' &&
      rec.pinHash.length === 128;

    return {
      username: rec.username.trim(),
      passwordSalt: rec.passwordSalt,
      passwordHash: rec.passwordHash,
      ...(hasPin
        ? {
            pinSalt: rec.pinSalt,
            pinHash: rec.pinHash,
            ...(typeof rec.pinUpdatedAt === 'string' ? { pinUpdatedAt: rec.pinUpdatedAt } : {}),
          }
        : {}),
      createdAt: typeof rec.createdAt === 'string' ? rec.createdAt : new Date().toISOString(),
      updatedAt: typeof rec.updatedAt === 'string' ? rec.updatedAt : new Date().toISOString(),
    };
  }
  return null;
}

function readStaticAdminRecord(): StaticAdminRecord {
  const storage = getStorage();
  if (storage) {
    try {
      const raw = storage.getItem(STATIC_ADMIN_AUTH_STORAGE_KEY);
      if (raw) {
        const parsed = parseStaticAdminRecord(JSON.parse(raw));
        if (parsed) return parsed;
      }
    } catch {
      // Fall back to bootstrap Root record
    }
  }
  const now = new Date().toISOString();
  return {
    username: BOOTSTRAP_ROOT_USERNAME,
    passwordSalt: BOOTSTRAP_ROOT_SALT,
    passwordHash: BOOTSTRAP_ROOT_HASH,
    createdAt: now,
    updatedAt: now,
  };
}

function writeStaticAdminRecord(record: StaticAdminRecord): void {
  const storage = getStorage();
  if (!storage) return;
  try {
    storage.setItem(STATIC_ADMIN_AUTH_STORAGE_KEY, JSON.stringify(record));
  } catch {
    // Non-fatal if storage quota is blocked
  }
}

export function getStaticAdminAuthStatus(): StaticAdminAuthStatus {
  const record = readStaticAdminRecord();
  return {
    configured: true,
    needsSetup: false,
    envConfigured: false,
    pinConfigured: Boolean(record.pinSalt && record.pinHash),
    username: record.username,
  };
}

function issueStaticAdminSession(record: StaticAdminRecord): StaticAdminSessionResult {
  const expiresAt = new Date(Date.now() + 12 * 60 * 60 * 1000).toISOString();
  const token = `mm_static_admin_${randomHex(24)}`;
  const admin: AdminSessionUser = {
    uid: 'admin_local_root',
    username: record.username,
    email: AUTHORIZED_ADMIN_EMAIL,
    displayName: `${record.username} (Super Admin)`,
    role: 'super_admin',
    emailVerified: true,
    authMethod: 'admin_password',
  };
  return {
    token,
    admin,
    expiresAt,
    status: {
      configured: true,
      needsSetup: false,
      envConfigured: false,
      pinConfigured: Boolean(record.pinSalt && record.pinHash),
      username: record.username,
    },
  };
}

export async function staticAdminLogin(
  username: string,
  password: string
): Promise<StaticAdminSessionResult> {
  const cleanUsername = username.trim();
  if (!cleanUsername || !password) {
    throw new Error('Username and password are required.');
  }
  const record = readStaticAdminRecord();
  const usernameOk = cleanUsername.toLowerCase() === record.username.toLowerCase();
  const derivedHash = await deriveScryptHex(password, record.passwordSalt);
  const passwordOk = constantTimeHexEqual(derivedHash, record.passwordHash);
  if (!usernameOk || !passwordOk) {
    throw new Error('Invalid admin username or password.');
  }
  return issueStaticAdminSession(record);
}

export async function staticAdminSetup(
  username: string,
  password: string
): Promise<StaticAdminSessionResult> {
  const cleanUsername = username.trim() || BOOTSTRAP_ROOT_USERNAME;
  if (!/^[a-zA-Z0-9._-]{2,64}$/.test(cleanUsername)) {
    throw new Error(
      'Admin username must be 2-64 characters using letters, numbers, dots, underscores, or hyphens.'
    );
  }
  if (password.length < 6 || password.length > 128) {
    throw new Error('Admin password must be between 6 and 128 characters.');
  }
  const salt = randomHex(16);
  const hash = await deriveScryptHex(password, salt);
  const now = new Date().toISOString();
  const record: StaticAdminRecord = {
    username: cleanUsername,
    passwordSalt: salt,
    passwordHash: hash,
    createdAt: now,
    updatedAt: now,
  };
  writeStaticAdminRecord(record);
  return issueStaticAdminSession(record);
}

export async function staticAdminChangePassword(input: {
  currentPassword?: string;
  newUsername?: string;
  newPassword: string;
  bypassCurrentPasswordForGoogleAdmin?: boolean;
}): Promise<{ username: string; updatedAt: string; status: StaticAdminAuthStatus }> {
  const record = readStaticAdminRecord();
  const currentPassword = input.currentPassword || '';
  if (!input.bypassCurrentPasswordForGoogleAdmin) {
    const derived = await deriveScryptHex(currentPassword, record.passwordSalt);
    if (!constantTimeHexEqual(derived, record.passwordHash)) {
      throw new Error('Current admin password is incorrect.');
    }
  }
  const candidateUsername = (input.newUsername || record.username).trim() || record.username;
  if (!/^[a-zA-Z0-9._-]{2,64}$/.test(candidateUsername)) {
    throw new Error('Admin username must be 2-64 characters.');
  }
  if (input.newPassword.length < 6 || input.newPassword.length > 128) {
    throw new Error('New password must be between 6 and 128 characters.');
  }
  const salt = randomHex(16);
  const hash = await deriveScryptHex(input.newPassword, salt);
  const updatedAt = new Date().toISOString();
  const next: StaticAdminRecord = {
    ...record,
    username: candidateUsername,
    passwordSalt: salt,
    passwordHash: hash,
    updatedAt,
  };
  writeStaticAdminRecord(next);
  return {
    username: candidateUsername,
    updatedAt,
    status: getStaticAdminAuthStatus(),
  };
}

export async function staticAdminSetPin(input: {
  currentPassword?: string;
  pin: string;
  bypassCurrentPasswordForGoogleAdmin?: boolean;
}): Promise<{ pinConfigured: boolean; pinUpdatedAt: string; status: StaticAdminAuthStatus }> {
  const record = readStaticAdminRecord();
  const currentPassword = input.currentPassword || '';
  if (!input.bypassCurrentPasswordForGoogleAdmin) {
    const derived = await deriveScryptHex(currentPassword, record.passwordSalt);
    if (!constantTimeHexEqual(derived, record.passwordHash)) {
      throw new Error('Current admin password is incorrect.');
    }
  }
  const cleanPin = input.pin.trim();
  if (!/^[a-zA-Z0-9]{4,16}$/.test(cleanPin)) {
    throw new Error('Reset PIN must be 4-16 digits or letters with no spaces.');
  }
  const pinSalt = randomHex(16);
  const pinHash = await deriveScryptHex(cleanPin, pinSalt);
  const now = new Date().toISOString();
  const next: StaticAdminRecord = {
    ...record,
    pinSalt,
    pinHash,
    pinUpdatedAt: now,
    updatedAt: now,
  };
  writeStaticAdminRecord(next);
  return {
    pinConfigured: true,
    pinUpdatedAt: now,
    status: getStaticAdminAuthStatus(),
  };
}

export async function staticAdminResetWithPin(input: {
  username: string;
  pin: string;
  newPassword: string;
}): Promise<StaticAdminSessionResult> {
  const record = readStaticAdminRecord();
  const cleanUsername = input.username.trim();
  const cleanPin = input.pin.trim();
  if (!cleanUsername || !cleanPin) {
    throw new Error('Username and Reset PIN are required.');
  }
  if (!record.pinSalt || !record.pinHash) {
    throw new Error(
      'No Reset PIN is configured yet. Sign in with your Admin password and set a Recovery PIN in Settings.'
    );
  }
  const usernameOk = cleanUsername.toLowerCase() === record.username.toLowerCase();
  const pinDerived = await deriveScryptHex(cleanPin, record.pinSalt);
  const pinOk = constantTimeHexEqual(pinDerived, record.pinHash);
  if (!usernameOk || !pinOk) {
    throw new Error('Invalid username or Reset PIN.');
  }
  if (input.newPassword.length < 6 || input.newPassword.length > 128) {
    throw new Error('New password must be between 6 and 128 characters.');
  }
  const salt = randomHex(16);
  const hash = await deriveScryptHex(input.newPassword, salt);
  const now = new Date().toISOString();
  const next: StaticAdminRecord = {
    ...record,
    passwordSalt: salt,
    passwordHash: hash,
    updatedAt: now,
  };
  writeStaticAdminRecord(next);
  return issueStaticAdminSession(next);
}

export function clearStaticAdminAuthForTests(): void {
  const storage = getStorage();
  if (storage) {
    storage.removeItem(STATIC_ADMIN_AUTH_STORAGE_KEY);
  }
}
