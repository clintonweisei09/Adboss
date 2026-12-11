import { getApps, initializeApp } from 'firebase-admin/app';
import { getAuth, type DecodedIdToken } from 'firebase-admin/auth';
import type { NextFunction, Request, Response } from 'express';
import firebaseConfig from '../../firebase-applet-config.json' with { type: 'json' };
import { ADMIN_ONLY_ERROR_MESSAGE, isAuthorizedAdminEmail } from '../lib/accessControl.ts';
import { verifyAdminSessionToken } from './adminAuthService.ts';

if (!getApps().length) {
  initializeApp({
    projectId: firebaseConfig.projectId,
  });
}

export const adminAuth = getAuth();

export interface AuthRequest extends Request {
  user?: DecodedIdToken & { username?: string; authMethod?: 'firebase' | 'admin_password' };
}

export async function requireAuth(
  req: AuthRequest,
  res: Response,
  next: NextFunction
): Promise<void> {
  const authHeader = req.headers.authorization;
  if (!authHeader || !authHeader.startsWith('Bearer ')) {
    res.status(401).json({ error: 'Unauthorized: Missing bearer token' });
    return;
  }

  const token = authHeader.slice('Bearer '.length).trim();
  if (!token) {
    res.status(401).json({ error: 'Unauthorized: Empty bearer token' });
    return;
  }

  if (token.startsWith('mm_admin_')) {
    const adminClaims = verifyAdminSessionToken(token);
    if (!adminClaims) {
      res.status(401).json({ error: 'Unauthorized: Invalid or expired admin session token' });
      return;
    }
    req.user = {
      uid: adminClaims.sub,
      email: adminClaims.email,
      email_verified: true,
      name: `Admin (${adminClaims.username})`,
      username: adminClaims.username,
      authMethod: 'admin_password',
      aud: firebaseConfig.projectId,
      auth_time: Math.floor(adminClaims.iat / 1000),
      exp: Math.floor(adminClaims.exp / 1000),
      iat: Math.floor(adminClaims.iat / 1000),
      iss: 'megamanager-admin-auth',
      sub: adminClaims.sub,
      firebase: {
        identities: {},
        sign_in_provider: 'password',
      },
    };
    next();
    return;
  }

  try {
    const decoded = await adminAuth.verifyIdToken(token);
    if (!decoded.email_verified) {
      res.status(403).json({ error: 'Forbidden: Verified email required' });
      return;
    }
    req.user = decoded;
    next();
  } catch (err) {
    console.error('Firebase ID token verification failed:', err);
    res.status(401).json({ error: 'Unauthorized: Invalid or expired token' });
  }
}

export function requireAdmin(
  req: AuthRequest,
  res: Response,
  next: NextFunction
): void {
  if (!req.user || !req.user.email_verified || !isAuthorizedAdminEmail(req.user.email)) {
    res.status(403).json({ error: `Forbidden: ${ADMIN_ONLY_ERROR_MESSAGE}` });
    return;
  }
  next();
}
