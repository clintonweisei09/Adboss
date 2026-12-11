export interface AdminSessionUser {
  uid: string;
  username: string;
  email: string;
  displayName: string;
  role: 'super_admin';
  emailVerified: true;
  authMethod: 'admin_password';
}

type AdminSessionListener = (user: AdminSessionUser | null, token: string | null) => void;

// Strictly held in JS memory only (never stored in localStorage or sessionStorage)
let currentAdminToken: string | null = null;
let currentAdminUser: AdminSessionUser | null = null;
const listeners = new Set<AdminSessionListener>();

function emit(): void {
  for (const listener of listeners) {
    listener(currentAdminUser, currentAdminToken);
  }
}

export function getAdminSessionToken(): string | null {
  return currentAdminToken;
}

export function getAdminSessionUser(): AdminSessionUser | null {
  return currentAdminUser;
}

export function setAdminSession(token: string, user: AdminSessionUser): void {
  currentAdminToken = token;
  currentAdminUser = user;
  emit();
}

export function clearAdminSession(): void {
  const hadSession = Boolean(currentAdminToken || currentAdminUser);
  currentAdminToken = null;
  currentAdminUser = null;
  if (hadSession) {
    emit();
  }
}

export function subscribeAdminSession(listener: AdminSessionListener): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
