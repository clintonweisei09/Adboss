import express from 'express';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import dotenv from 'dotenv';
import { GoogleGenAI, Type } from '@google/genai';
import { createServer as createViteServer } from 'vite';
import { requireAdmin, requireAuth, type AuthRequest } from './src/server/authMiddleware.ts';
import { isAuthorizedAdminEmail } from './src/lib/accessControl.ts';
import {
  authenticateAdminPassword,
  checkAdminAuthRateLimit,
  claimFirstRunAdminAccount,
  getAdminAuthStatus,
  resetAdminPasswordWithPin,
  revokeAdminSessionToken,
  rotateAdminPassword,
  setAdminResetPin,
} from './src/server/adminAuthService.ts';
import {
  addWorkspaceDoc,
  deleteWorkspaceDoc,
  getSavedAccountsSnapshot,
  getWorkspaceDoc,
  getWorkspaceSnapshot,
  markWorkspaceDocsSynced,
  mirrorSnapshotToWorkspace,
  purgeDemoRecordsInWorkspace,
  relinkWorkspaceCredentials,
  replaceDemoAccountsInWorkspace,
  setWorkspaceDoc,
  updateWorkspaceDoc,
} from './src/server/adminWorkspaceStore.ts';
import {
  getCredentialVaultStatus,
  revealSecret,
  sealSecret,
} from './src/server/credentialVault.ts';
import {
  enforceIpAllowlistMiddleware,
  evaluateIpAccess,
  getIpSecuritySnapshot,
  getTrustedClientIp,
  removeServerIpEntry,
  revokeServerIpEntry,
  setIpEnforcementMode,
  setVpnSiteGuardEnabled,
  syncAllowlistEntriesFromClient,
  upsertServerIpEntry,
  validateIpAddress,
  type ServerIpEntry,
  type UsResidencyCheckResult,
} from './src/server/ipAuthService.ts';
import {
  evaluateClientUsResidency,
  fetchGoogleOAuthUserInfo,
  inspectIpIntelligence,
  type UsResidencyIntelligenceResult,
} from './src/server/ipIntelligenceService.ts';
import {
  checkAndConsumeTokenRateLimit,
  checkComplianceRules,
  evaluateTaskCompliance,
  generateInternalToken,
  getBulkOnboardingQuotaStatus,
  prepareBulkOnboardingBatch,
  revokeServerTokenHash,
  verifyInternalTokenWithPolicy,
  type BulkOnboardingInputRow,
} from './src/server/services.ts';
import {
  confirmSmsOtp,
  createAgeSmartSession,
  getVerificationProvidersStatus,
  mapProviderStatusToRecordStatus,
  requestSmsOtp,
  runDemoVerificationSimulation,
  syncVerificationWithProvider,
  validatePhoneNumber,
  verifyAgeSmartWebhookSignature,
} from './src/server/verificationService.ts';
import {
  checkIntegrationConnection,
  getIntegrationsOverview,
  isIntegrationEnabled,
  isIntegrationsTabEnabled,
  isValidIntegrationCategory,
  setIntegrationEnabled,
} from './src/server/integrationManager.ts';
import { parseAccountsCsv } from './src/lib/csvUtils.ts';
import firebaseConfig from './firebase-applet-config.json' with { type: 'json' };

dotenv.config();

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.env.PORT || 3000);
const FIRESTORE_DATABASE_ID =
  (firebaseConfig as { firestoreDatabaseId?: string }).firestoreDatabaseId || '(default)';

function getGeminiClient(): GoogleGenAI | null {
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) return null;
  return new GoogleGenAI({
    apiKey,
    httpOptions: {
      headers: {
        'User-Agent': 'aistudio-build',
      },
    },
  });
}

function encodeBase64Url(input: string): string {
  return Buffer.from(input, 'utf-8')
    .toString('base64')
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/, '');
}

async function startServer() {
  const app = express();
  app.set('trust proxy', 1);
  app.use(express.json({ limit: '25mb' }));
  app.use(express.urlencoded({ extended: true, limit: '25mb' }));

  const configuredOrigins = new Set(
    [process.env.APP_URL, ...(process.env.ALLOWED_ORIGINS || '').split(',')]
      .map((item) => (item || '').trim().replace(/\/+$/, ''))
      .filter(Boolean)
  );

  function isAllowedCorsOrigin(origin: string): boolean {
    if (configuredOrigins.has(origin)) return true;
    try {
      const parsed = new URL(origin);
      if (parsed.protocol === 'https:') {
        if (parsed.hostname.endsWith('.github.io')) return true;
        if (parsed.hostname.endsWith('.run.app')) return true;
        if (parsed.hostname.endsWith('.web.app') || parsed.hostname.endsWith('.firebaseapp.com')) return true;
      }
      if (
        (parsed.protocol === 'http:' || parsed.protocol === 'https:') &&
        (parsed.hostname === 'localhost' || parsed.hostname === '127.0.0.1')
      ) {
        return true;
      }
    } catch {
      return false;
    }
    return false;
  }

  app.use('/api', (req, res, next) => {
    const origin = req.headers.origin;
    if (typeof origin === 'string' && isAllowedCorsOrigin(origin)) {
      res.setHeader('Access-Control-Allow-Origin', origin);
      res.setHeader('Vary', 'Origin');
      res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PUT, PATCH, DELETE, OPTIONS');
      res.setHeader(
        'Access-Control-Allow-Headers',
        'Authorization, Content-Type, Accept, x-google-access-token'
      );
      if (req.method === 'OPTIONS') {
        res.status(204).end();
        return;
      }
    }
    next();
  });

  // Lightweight pre-auth website traffic buffer (flushed into Firestore site_metrics/global by signed-in clients)
  const seenVisitorIds = new Set<string>();
  const pendingVisitorIds = new Set<string>();
  let pendingViewCount = 0;
  let cachedBaselineTotals = { totalVisitors: 0, totalViews: 0 };

  function isValidVisitorId(val: unknown): val is string {
    return typeof val === 'string' && /^[a-zA-Z0-9_-]{4,80}$/.test(val);
  }

  app.get('/api/health', (_req, res) => {
    res.json({ status: 'ok', service: 'megamanager-api', timestamp: new Date().toISOString() });
  });

  app.get('/api/metrics/traffic', (_req, res) => {
    res.json({
      totalVisitors: cachedBaselineTotals.totalVisitors + pendingVisitorIds.size,
      totalViews: cachedBaselineTotals.totalViews + pendingViewCount,
    });
  });

  app.post('/api/metrics/visit', (req, res) => {
    const rawVisitorId = req.body?.visitorId;
    const visitorId = isValidVisitorId(rawVisitorId)
      ? rawVisitorId
      : `anon_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;

    pendingViewCount += 1;
    if (!seenVisitorIds.has(visitorId)) {
      if (seenVisitorIds.size >= 50000) {
        seenVisitorIds.clear();
      }
      seenVisitorIds.add(visitorId);
      pendingVisitorIds.add(visitorId);
    }

    res.json({
      totalVisitors: cachedBaselineTotals.totalVisitors + pendingVisitorIds.size,
      totalViews: cachedBaselineTotals.totalViews + pendingViewCount,
    });
  });

  app.post('/api/metrics/claim-pending', requireAuth, requireAdmin, (req: AuthRequest, res) => {
    const rawVisitorId = req.body?.visitorId;
    const includeCurrentView = Boolean(req.body?.includeCurrentView);
    const isNewBrowserVisitor = Boolean(req.body?.isNewBrowserVisitor);

    let visitorDelta = 0;
    const drainedIds: string[] = [];
    for (const id of pendingVisitorIds) {
      if (drainedIds.length >= 10) break;
      drainedIds.push(id);
    }
    for (const id of drainedIds) {
      pendingVisitorIds.delete(id);
      visitorDelta += 1;
    }

    const drainedViews = Math.min(25, pendingViewCount);
    pendingViewCount = Math.max(0, pendingViewCount - drainedViews);
    let viewDelta = drainedViews;

    if (includeCurrentView) {
      viewDelta = Math.min(25, viewDelta + 1);
    }
    if (isNewBrowserVisitor && isValidVisitorId(rawVisitorId)) {
      if (!seenVisitorIds.has(rawVisitorId)) {
        seenVisitorIds.add(rawVisitorId);
        visitorDelta = Math.min(10, visitorDelta + 1);
      } else if (visitorDelta === 0 && !pendingVisitorIds.has(rawVisitorId)) {
        visitorDelta = Math.min(10, visitorDelta + 1);
      }
    }

    res.json({
      visitorDelta,
      viewDelta,
      remainingPendingVisitors: pendingVisitorIds.size,
      remainingPendingViews: pendingViewCount,
    });
  });

  app.post('/api/metrics/baseline', requireAuth, requireAdmin, (req: AuthRequest, res) => {
    const totalVisitors = Number(req.body?.totalVisitors);
    const totalViews = Number(req.body?.totalViews);
    if (
      Number.isFinite(totalVisitors) &&
      totalVisitors >= 0 &&
      Number.isFinite(totalViews) &&
      totalViews >= 0
    ) {
      cachedBaselineTotals = {
        totalVisitors: Math.round(totalVisitors),
        totalViews: Math.round(totalViews),
      };
    }
    res.json({
      totalVisitors: cachedBaselineTotals.totalVisitors + pendingVisitorIds.size,
      totalViews: cachedBaselineTotals.totalViews + pendingViewCount,
    });
  });

  app.get('/api/system/info', requireAuth, (req: AuthRequest, res) => {
    const mapsKey = process.env.VITE_GOOGLE_MAPS_API_KEY || process.env.GOOGLE_MAPS_API_KEY || '';
    res.json({
      service: 'megamanager-api',
      runtime: 'node-express',
      firebase: {
        projectId: firebaseConfig.projectId,
        firestoreDatabaseId: FIRESTORE_DATABASE_ID,
        authDomain: firebaseConfig.authDomain,
        consoleDataUrl: `https://console.firebase.google.com/project/${firebaseConfig.projectId}/firestore/databases/${FIRESTORE_DATABASE_ID}/data`,
      },
      caller: {
        uid: req.user?.uid || null,
        email: req.user?.email || null,
        emailVerified: Boolean(req.user?.email_verified),
        role: isAuthorizedAdminEmail(req.user?.email) ? 'super_admin' : 'subscriber',
        isAdmin: isAuthorizedAdminEmail(req.user?.email),
      },
      optionalEnvFlags: {
        geminiConfigured: Boolean(process.env.GEMINI_API_KEY),
        mapsConfigured: Boolean(mapsKey),
        integrationsTabEnabled: isIntegrationsTabEnabled(),
      },
      integrationsTabEnabled: isIntegrationsTabEnabled(),
      integrations: getIntegrationsOverview(),
      endpoints: [
        'GET /api/health',
        'GET /api/system/info',
        'GET /api/accounts/samples',
        'POST /api/accounts/validate-csv',
        'GET /api/integrations',
        'GET /api/integrations/status',
        'POST /api/integrations/:category/toggle',
        'POST /api/integrations/:category/check',
        'POST /api/tokens/generate',
        'POST /api/tokens/verify',
        'POST /api/tokens/revoke',
        'POST /api/ip-auth/validate',
        'POST /api/automation/evaluate',
        'POST /api/automation/workflows/execute',
        'GET /api/automation/quota',
        'POST /api/automation/bulk-onboarding/plan',
        'POST /api/automation/ads/prepare-batch',
        'GET /api/verifications/providers',
        'POST /api/verifications/phone/validate',
        'POST /api/verifications/phone/request-otp',
        'POST /api/verifications/phone/confirm-otp',
        'POST /api/verifications/agesmart/session',
        'POST /api/verifications/sync',
        'POST /api/verifications/demo/simulate',
        'GET /api/gmail/messages',
        'POST /api/gmail/messages',
        'POST /api/gmail/send',
        'POST /api/ai/ad-assistant',
      ],
      timestamp: new Date().toISOString(),
    });
  });

  // --- Admin Username / Password Authentication & First-Run Bootstrap ---

  app.get('/api/admin-auth/status', (_req, res) => {
    res.json(getAdminAuthStatus());
  });

  const toResolvedGeo = (residency: UsResidencyIntelligenceResult): UsResidencyCheckResult => ({
    isUsResident: residency.isUsResident,
    countryCode: residency.countryCode,
    region: residency.region,
    city: residency.city,
    source:
      residency.source === 'EDGE_HEADER' ||
      residency.source === 'LOCAL_DEV' ||
      residency.source === 'GEOIP_DB' ||
      residency.source === 'UNKNOWN_PUBLIC'
        ? residency.source
        : 'GEOIP_DB',
    reason: residency.reason,
  });

  app.post('/api/admin-auth/setup', async (req, res) => {
    const { ipAddress, ipVersion } = getTrustedClientIp(req);
    const rate = checkAdminAuthRateLimit(`admin-setup:${ipAddress}`, 10, 60_000);
    if (!rate.allowed) {
      res.status(429).json({
        error: `Too many setup attempts. Retry in ${rate.retryAfterSeconds}s.`,
      });
      return;
    }
    const residency = await evaluateClientUsResidency(ipAddress, req.headers);
    if (!residency.isUsResident) {
      evaluateIpAccess({
        ipAddress,
        ipVersion,
        actorEmail: typeof req.body?.username === 'string' ? req.body.username : 'admin-setup',
        kind: 'LOGIN',
        resourcePath: '/api/admin-auth/setup',
        headers: req.headers,
        isAdmin: false,
        resolvedGeo: toResolvedGeo(residency),
      });
      res.status(403).json({
        error: residency.reason,
        code: 'US_RESIDENTS_ONLY',
        clientIp: residency.clientIp,
        countryCode: residency.countryCode,
        isUsResident: false,
        isVpn: residency.isVpn,
        isProxy: residency.isProxy,
        detectionLabel: residency.detectionLabel,
      });
      return;
    }
    try {
      const result = claimFirstRunAdminAccount({
        username: req.body?.username,
        password: req.body?.password,
        resetPin: req.body?.resetPin,
      });
      res.json({
        token: result.token,
        expiresAt: result.expiresAt,
        admin: {
          uid: result.claims.sub,
          username: result.claims.username,
          email: result.claims.email,
          displayName: `Admin (${result.claims.username})`,
          role: result.claims.role,
          emailVerified: true,
        },
        status: result.status,
      });
    } catch (err) {
      const statusCode =
        err && typeof err === 'object' && 'statusCode' in err && typeof (err as { statusCode?: unknown }).statusCode === 'number'
          ? (err as { statusCode: number }).statusCode
          : 400;
      res.status(statusCode).json({
        error: err instanceof Error ? err.message : 'Unable to initialize admin account.',
      });
    }
  });

  app.post('/api/admin-auth/login', async (req, res) => {
    const { ipAddress, ipVersion } = getTrustedClientIp(req);
    const rate = checkAdminAuthRateLimit(`admin-login:${ipAddress}`, 12, 60_000);
    if (!rate.allowed) {
      res.status(429).json({
        error: `Too many login attempts. Retry in ${rate.retryAfterSeconds}s.`,
      });
      return;
    }
    const residency = await evaluateClientUsResidency(ipAddress, req.headers);
    if (!residency.isUsResident) {
      evaluateIpAccess({
        ipAddress,
        ipVersion,
        actorEmail: typeof req.body?.username === 'string' ? req.body.username : 'admin-login',
        kind: 'LOGIN',
        resourcePath: '/api/admin-auth/login',
        headers: req.headers,
        isAdmin: false,
        resolvedGeo: toResolvedGeo(residency),
      });
      res.status(403).json({
        error: residency.reason,
        code: 'US_RESIDENTS_ONLY',
        clientIp: residency.clientIp,
        countryCode: residency.countryCode,
        isUsResident: false,
        isVpn: residency.isVpn,
        isProxy: residency.isProxy,
        detectionLabel: residency.detectionLabel,
      });
      return;
    }
    try {
      const result = authenticateAdminPassword({
        username: req.body?.username,
        password: req.body?.password,
      });
      res.json({
        token: result.token,
        expiresAt: result.expiresAt,
        admin: {
          uid: result.claims.sub,
          username: result.claims.username,
          email: result.claims.email,
          displayName: `Admin (${result.claims.username})`,
          role: result.claims.role,
          emailVerified: true,
        },
      });
    } catch (err) {
      const statusCode =
        err && typeof err === 'object' && 'statusCode' in err && typeof (err as { statusCode?: unknown }).statusCode === 'number'
          ? (err as { statusCode: number }).statusCode
          : 401;
      res.status(statusCode).json({
        error: err instanceof Error ? err.message : 'Invalid admin credentials.',
      });
    }
  });

  app.post('/api/admin-auth/logout', (req, res) => {
    const authHeader = req.headers.authorization || '';
    const token = authHeader.startsWith('Bearer ') ? authHeader.slice('Bearer '.length).trim() : '';
    if (token) {
      revokeAdminSessionToken(token);
    }
    res.json({ loggedOut: true });
  });

  app.post('/api/admin-auth/change-password', requireAuth, requireAdmin, (req: AuthRequest, res) => {
    try {
      const bypassCurrentPasswordForGoogleAdmin =
        req.user?.authMethod === 'firebase' &&
        Boolean(req.user?.email_verified && isAuthorizedAdminEmail(req.user?.email));
      const updated = rotateAdminPassword({
        currentPassword: req.body?.currentPassword,
        newUsername: req.body?.newUsername,
        newPassword: req.body?.newPassword,
        bypassCurrentPasswordForGoogleAdmin,
      });
      res.json({
        updated: true,
        username: updated.username,
        updatedAt: updated.updatedAt,
        status: getAdminAuthStatus(),
      });
    } catch (err) {
      const statusCode =
        err && typeof err === 'object' && 'statusCode' in err && typeof (err as { statusCode?: unknown }).statusCode === 'number'
          ? (err as { statusCode: number }).statusCode
          : 400;
      res.status(statusCode).json({
        error: err instanceof Error ? err.message : 'Unable to update admin credentials.',
      });
    }
  });

  app.post('/api/admin-auth/set-pin', requireAuth, requireAdmin, (req: AuthRequest, res) => {
    try {
      const bypassCurrentPasswordForGoogleAdmin =
        req.user?.authMethod === 'firebase' &&
        Boolean(req.user?.email_verified && isAuthorizedAdminEmail(req.user?.email));
      const result = setAdminResetPin({
        currentPassword: req.body?.currentPassword,
        pin: req.body?.pin,
        bypassCurrentPasswordForGoogleAdmin,
      });
      res.json({
        ...result,
        status: getAdminAuthStatus(),
      });
    } catch (err) {
      const statusCode =
        err && typeof err === 'object' && 'statusCode' in err && typeof (err as { statusCode?: unknown }).statusCode === 'number'
          ? (err as { statusCode: number }).statusCode
          : 400;
      res.status(statusCode).json({
        error: err instanceof Error ? err.message : 'Unable to save admin Reset PIN.',
      });
    }
  });

  app.post('/api/admin-auth/reset-with-pin', async (req, res) => {
    const { ipAddress, ipVersion } = getTrustedClientIp(req);
    const rate = checkAdminAuthRateLimit(`admin-pin-reset:${ipAddress}`, 8, 60_000);
    if (!rate.allowed) {
      res.status(429).json({
        error: `Too many PIN reset attempts. Retry in ${rate.retryAfterSeconds}s.`,
      });
      return;
    }
    const residency = await evaluateClientUsResidency(ipAddress, req.headers);
    if (!residency.isUsResident) {
      evaluateIpAccess({
        ipAddress,
        ipVersion,
        actorEmail: typeof req.body?.username === 'string' ? req.body.username : 'admin-pin-reset',
        kind: 'LOGIN',
        resourcePath: '/api/admin-auth/reset-with-pin',
        headers: req.headers,
        isAdmin: false,
        resolvedGeo: toResolvedGeo(residency),
      });
      res.status(403).json({
        error: residency.reason,
        code: 'US_RESIDENTS_ONLY',
        clientIp: residency.clientIp,
        countryCode: residency.countryCode,
        isUsResident: false,
      });
      return;
    }
    try {
      const result = resetAdminPasswordWithPin({
        username: req.body?.username,
        pin: req.body?.pin,
        newPassword: req.body?.newPassword,
      });
      res.json({
        token: result.token,
        expiresAt: result.expiresAt,
        admin: {
          uid: result.claims.sub,
          username: result.claims.username,
          email: result.claims.email,
          displayName: `Admin (${result.claims.username})`,
          role: result.claims.role,
          emailVerified: true,
        },
        status: result.status,
      });
    } catch (err) {
      const statusCode =
        err && typeof err === 'object' && 'statusCode' in err && typeof (err as { statusCode?: unknown }).statusCode === 'number'
          ? (err as { statusCode: number }).statusCode
          : 400;
      res.status(statusCode).json({
        error: err instanceof Error ? err.message : 'Unable to reset password with PIN.',
      });
    }
  });

  // --- Server-Backed Workspace Persistence for Admin Password Sessions ---

  app.get('/api/admin-workspace/state', requireAuth, requireAdmin, (_req: AuthRequest, res) => {
    res.json({ collections: getWorkspaceSnapshot() });
  });

  app.get('/api/admin-workspace/doc/:collectionName/:docId', requireAuth, requireAdmin, (req: AuthRequest, res) => {
    try {
      const collectionName = String(req.params.collectionName || '');
      if (collectionName === 'admins') {
        res.status(403).json({ error: 'Direct access to admin credential hashes is forbidden.' });
        return;
      }
      const found = getWorkspaceDoc(collectionName, String(req.params.docId || ''));
      res.json({ exists: Boolean(found), doc: found });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Unable to fetch workspace document.' });
    }
  });

  app.post('/api/admin-workspace/mutate', requireAuth, requireAdmin, (req: AuthRequest, res) => {
    try {
      const op = String(req.body?.op || '');
      const collectionName = String(req.body?.collectionName || '');
      if (collectionName === 'admins') {
        res.status(403).json({ error: 'Admin credential records can only be modified via /api/admin-auth endpoints.' });
        return;
      }
      const docId = typeof req.body?.docId === 'string' ? req.body.docId : '';
      const data =
        req.body?.data && typeof req.body.data === 'object' && !Array.isArray(req.body.data)
          ? (req.body.data as Record<string, unknown>)
          : {};

      if (op === 'add') {
        const docRecord = addWorkspaceDoc(collectionName, data);
        res.json({ id: docRecord.id, doc: docRecord });
        return;
      }
      if (op === 'set') {
        const docRecord = setWorkspaceDoc(collectionName, docId, data);
        res.json({ id: docRecord.id, doc: docRecord });
        return;
      }
      if (op === 'update') {
        const docRecord = updateWorkspaceDoc(collectionName, docId, data);
        res.json({ id: docRecord.id, doc: docRecord });
        return;
      }
      if (op === 'delete') {
        const deleted = deleteWorkspaceDoc(collectionName, docId);
        res.json({ deleted });
        return;
      }
      res.status(400).json({ error: 'Unsupported workspace operation.' });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Workspace mutation failed.' });
    }
  });

  app.post('/api/admin-workspace/replace-demo', requireAuth, requireAdmin, (req: AuthRequest, res) => {
    try {
      const ownerId = typeof req.body?.ownerId === 'string' ? req.body.ownerId : req.user?.uid || 'admin_local_root';
      const actorEmail =
        typeof req.body?.actorEmail === 'string' ? req.body.actorEmail : req.user?.email || 'hpokenya@gmail.com';
      const accounts = Array.isArray(req.body?.accounts)
        ? (req.body.accounts as Array<Record<string, unknown>>)
        : [];
      const result = replaceDemoAccountsInWorkspace(ownerId, actorEmail, accounts);
      res.json(result);
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Unable to replace demo sandbox accounts.' });
    }
  });

  app.post('/api/admin-workspace/purge-demo', requireAuth, requireAdmin, (_req: AuthRequest, res) => {
    try {
      const result = purgeDemoRecordsInWorkspace();
      res.json(result);
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Unable to purge demo records.' });
    }
  });

  app.post('/api/admin-workspace/mark-synced', requireAuth, requireAdmin, (req: AuthRequest, res) => {
    try {
      const collectionIds =
        req.body?.collectionIds && typeof req.body.collectionIds === 'object' && !Array.isArray(req.body.collectionIds)
          ? (req.body.collectionIds as Record<string, string[]>)
          : {};
      const result = markWorkspaceDocsSynced(collectionIds);
      res.json(result);
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Unable to mark workspace docs synced.' });
    }
  });

  app.post('/api/admin-workspace/mirror-snapshot', requireAuth, requireAdmin, (req: AuthRequest, res) => {
    try {
      const rawSnapshot =
        req.body?.collections && typeof req.body.collections === 'object' && !Array.isArray(req.body.collections)
          ? req.body.collections
          : req.body?.snapshot && typeof req.body.snapshot === 'object' && !Array.isArray(req.body.snapshot)
          ? req.body.snapshot
          : {};
      const collections = rawSnapshot as Record<string, Array<Record<string, unknown>>>;
      const result = mirrorSnapshotToWorkspace(collections);
      res.json(result);
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Unable to mirror snapshot to workspace.' });
    }
  });

  app.post('/api/admin-workspace/relink-credentials', requireAuth, requireAdmin, (_req: AuthRequest, res) => {
    try {
      const result = relinkWorkspaceCredentials();
      res.json({ ...result, collections: getWorkspaceSnapshot() });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Unable to relink workspace credentials.' });
    }
  });

  app.get('/api/workspace/saved-accounts', requireAuth, requireAdmin, async (req: AuthRequest, res) => {
    const { ipAddress } = getTrustedClientIp(req);
    const residency = await evaluateClientUsResidency(ipAddress, req.headers);
    if (!residency.isUsResident) {
      res.status(403).json({
        error: residency.reason,
        code: 'US_RESIDENTS_ONLY',
        clientIp: residency.clientIp,
        countryCode: residency.countryCode,
        isUsResident: false,
      });
      return;
    }
    res.json({ collections: getSavedAccountsSnapshot() });
  });

  // --- Server-Side IP Authorization & Encrypted Credential Vault ---

  app.get('/api/ip-auth/geo-check', async (req, res) => {
    const { ipAddress } = getTrustedClientIp(req);
    const residency = await evaluateClientUsResidency(ipAddress, req.headers);
    const snapshot = getIpSecuritySnapshot();
    res.json({
      clientIp: residency.clientIp,
      ipVersion: residency.ipVersion,
      isUsResident: residency.isUsResident,
      countryCode: residency.countryCode,
      region: residency.region,
      city: residency.city,
      isp: residency.isp,
      isVpn: residency.isVpn,
      isProxy: residency.isProxy,
      isTor: residency.isTor,
      isDatacenter: residency.isDatacenter,
      vpnOrProxyDetected: residency.vpnOrProxyDetected,
      detectionLabel: residency.detectionLabel,
      ...(residency.vpnService ? { vpnService: residency.vpnService } : {}),
      vpnSiteGuardEnabled: snapshot.vpnSiteGuardEnabled,
      source: residency.source,
      reason: residency.reason,
      checkedAt: new Date().toISOString(),
    });
  });

  app.get('/api/ip-auth/intelligence', requireAuth, async (req: AuthRequest, res) => {
    const { ipAddress } = getTrustedClientIp(req);
    const ipIntelligence = await inspectIpIntelligence(ipAddress, req.headers);
    res.json({ ipIntelligence });
  });

  app.post('/api/google-auth/capture-login', requireAuth, async (req: AuthRequest, res) => {
    if (!req.user || req.user.authMethod === 'admin_password') {
      res.status(400).json({ error: 'Google login capture requires a Google-authenticated session.' });
      return;
    }

    const bodyToken =
      typeof req.body?.googleAccessToken === 'string' ? req.body.googleAccessToken.trim() : '';
    const headerToken = (req.header('x-google-access-token') || '').trim();
    const googleAccessToken = bodyToken || headerToken;

    let oauthInfo = googleAccessToken ? await fetchGoogleOAuthUserInfo(googleAccessToken) : null;
    const tokenEmail = typeof req.user.email === 'string' ? req.user.email.trim().toLowerCase() : '';
    if (oauthInfo && tokenEmail && oauthInfo.gmailAddress.toLowerCase() !== tokenEmail) {
      oauthInfo = null;
    }

    const gmailAddress = (oauthInfo?.gmailAddress || tokenEmail).slice(0, 160);
    if (!gmailAddress || !gmailAddress.includes('@')) {
      res.status(400).json({ error: 'Verified Gmail address not available on authenticated session.' });
      return;
    }

    const tokenName = typeof req.user.name === 'string' ? req.user.name.trim() : '';
    const fullName = (
      oauthInfo?.fullName ||
      tokenName ||
      gmailAddress.split('@')[0] ||
      'Google User'
    ).slice(0, 120);
    const emailVerified = oauthInfo ? oauthInfo.emailVerified : Boolean(req.user.email_verified);
    const avatarUrl =
      oauthInfo?.picture ||
      (typeof req.user.picture === 'string' && req.user.picture.startsWith('https://')
        ? req.user.picture.slice(0, 400)
        : undefined);
    const identitySource = oauthInfo ? 'google_oauth_userinfo' : 'firebase_id_token';

    const { ipAddress } = getTrustedClientIp(req);
    const [ipIntel, residency] = await Promise.all([
      inspectIpIntelligence(ipAddress, req.headers),
      evaluateClientUsResidency(ipAddress, req.headers),
    ]);
    const accessAllowed = residency.isUsResident;
    const nowIso = new Date().toISOString();

    const recordPayload = {
      ownerId: req.user.uid,
      uid: req.user.uid,
      fullName,
      gmailAddress,
      emailVerified,
      ...(avatarUrl ? { avatarUrl } : {}),
      identitySource,
      publicIp: ipIntel.publicIp,
      ipVersion: ipIntel.ipVersion,
      countryCode: ipIntel.countryCode,
      region: ipIntel.region || '',
      city: ipIntel.city || '',
      isp: ipIntel.isp,
      organization: ipIntel.organization,
      asn: ipIntel.asn || '',
      isVpn: ipIntel.isVpn,
      isProxy: ipIntel.isProxy,
      isTor: ipIntel.isTor,
      isDatacenter: ipIntel.isDatacenter,
      vpnOrProxyDetected: ipIntel.vpnOrProxyDetected,
      detectionLabel: ipIntel.detectionLabel,
      ...(ipIntel.vpnService ? { vpnService: ipIntel.vpnService } : {}),
      intelligenceSource: ipIntel.intelligenceSource,
      isUsResident: ipIntel.isUsResident,
      accessAllowed,
      loggedInAt: nowIso,
    };

    const record = addWorkspaceDoc('google_login_records', recordPayload);
    res.json({
      record,
      ipIntelligence: ipIntel,
    });
  });

  app.get('/api/google-auth/records', requireAuth, requireAdmin, (_req: AuthRequest, res) => {
    const snapshot = getWorkspaceSnapshot();
    const allRecords = Array.isArray(snapshot.google_login_records)
      ? snapshot.google_login_records
      : [];
    res.json({
      records: allRecords.slice(0, 100),
    });
  });

  app.get('/api/ip-auth/context', requireAuth, async (req: AuthRequest, res) => {
    const { ipAddress, ipVersion } = getTrustedClientIp(req);
    const residency = await evaluateClientUsResidency(ipAddress, req.headers);
    const snapshot = getIpSecuritySnapshot();
    const isAdmin =
      req.user?.authMethod === 'admin_password' ||
      Boolean(req.user?.email_verified && isAuthorizedAdminEmail(req.user?.email));
    const matched = isAdmin ? snapshot.entries.find((e) => e.ipAddress === ipAddress) || null : null;
    res.json({
      clientIp: residency.clientIp || ipAddress,
      ipVersion: residency.ipVersion || ipVersion,
      countryCode: residency.countryCode,
      region: residency.region,
      city: residency.city,
      isUsResident: residency.isUsResident,
      isVpn: residency.isVpn,
      isProxy: residency.isProxy,
      vpnOrProxyDetected: residency.vpnOrProxyDetected,
      detectionLabel: residency.detectionLabel,
      geoReason: residency.reason,
      enforcementMode: snapshot.enforcementMode,
      vpnSiteGuardEnabled: snapshot.vpnSiteGuardEnabled,
      isAllowlisted: Boolean(snapshot.entries.find((e) => e.ipAddress === ipAddress && e.status === 'ACTIVE')),
      matchedEntry: matched,
      totalRegisteredIps: isAdmin ? snapshot.entries.length : 0,
      onlineAuthorizedIps: isAdmin ? snapshot.entries.filter((e) => e.status === 'ACTIVE').length : 0,
      logs: isAdmin ? snapshot.logs.slice(0, 120) : [],
      vaultStatus: getCredentialVaultStatus(),
      checkedAt: new Date().toISOString(),
    });
  });

  app.post('/api/ip-auth/verify-session', requireAuth, async (req: AuthRequest, res) => {
    const { ipAddress, ipVersion } = getTrustedClientIp(req);
    const actorEmail = req.user?.email || 'unknown';
    const isAdmin =
      req.user?.authMethod === 'admin_password' ||
      Boolean(req.user?.email_verified && isAuthorizedAdminEmail(req.user.email));
    const usCitizenConfirmed =
      typeof req.body?.usCitizenConfirmed === 'boolean' ? req.body.usCitizenConfirmed : undefined;
    const residency = await evaluateClientUsResidency(ipAddress, req.headers);
    const resolvedGeo = toResolvedGeo(residency);

    // Enforce US IP / US VPN residency for EVERY caller on session verification
    if (!residency.isUsResident) {
      const denied = evaluateIpAccess({
        ipAddress,
        ipVersion,
        actorEmail,
        kind: 'LOGIN',
        resourcePath: '/login',
        headers: req.headers,
        isAdmin: false,
        usCitizenConfirmed,
        resolvedGeo,
      });
      res.status(403).json({
        allowed: false,
        code: 'US_RESIDENTS_ONLY',
        clientIp: residency.clientIp || ipAddress,
        ipVersion: residency.ipVersion || ipVersion,
        countryCode: residency.countryCode,
        isUsResident: false,
        isVpn: residency.isVpn,
        isProxy: residency.isProxy,
        detectionLabel: residency.detectionLabel,
        enforcementMode: denied.enforcementMode,
        reason: residency.reason,
        logEntry: denied.logEntry,
      });
      return;
    }

    const result = evaluateIpAccess({
      ipAddress,
      ipVersion,
      actorEmail,
      kind: 'LOGIN',
      resourcePath: '/login',
      headers: req.headers,
      isAdmin,
      usCitizenConfirmed,
      resolvedGeo,
    });

    if (!result.allowed) {
      res.status(403).json({
        allowed: false,
        code: result.code || 'IP_NOT_AUTHORIZED',
        clientIp: residency.clientIp || ipAddress,
        ipVersion: residency.ipVersion || ipVersion,
        countryCode: result.countryCode,
        isUsResident: result.isUsResident,
        isVpn: residency.isVpn,
        isProxy: residency.isProxy,
        detectionLabel: residency.detectionLabel,
        enforcementMode: result.enforcementMode,
        reason: result.reason,
        logEntry: result.logEntry,
      });
      return;
    }

    res.json({
      allowed: true,
      clientIp: residency.clientIp || ipAddress,
      ipVersion: residency.ipVersion || ipVersion,
      countryCode: result.countryCode,
      isUsResident: result.isUsResident,
      isVpn: residency.isVpn,
      isProxy: residency.isProxy,
      vpnOrProxyDetected: residency.vpnOrProxyDetected,
      detectionLabel: residency.detectionLabel,
      enforcementMode: result.enforcementMode,
      reason: result.reason,
      matchedEntry: result.matchedEntry,
      logEntry: result.logEntry,
    });
  });

  app.post('/api/ip-auth/allowlist/sync', requireAuth, requireAdmin, (req: AuthRequest, res) => {
    const entries = Array.isArray(req.body?.entries) ? (req.body.entries as ServerIpEntry[]) : [];
    syncAllowlistEntriesFromClient(entries);
    const snapshot = getIpSecuritySnapshot();
    res.json({
      syncedCount: snapshot.entries.length,
      enforcementMode: snapshot.enforcementMode,
      entries: snapshot.entries,
    });
  });

  app.post('/api/ip-auth/validate', requireAuth, (req: AuthRequest, res) => {
    const raw = String(req.body?.ipAddress || '');
    const allowSuspectRange = Boolean(req.body?.confirmSuspectIpOverride);
    res.json(validateIpAddress(raw, { allowSuspectRange }));
  });

  app.post('/api/ip-auth/allowlist', requireAuth, requireAdmin, (req: AuthRequest, res) => {
    try {
      const connStatus = req.body?.connectionStatus;
      const entry = upsertServerIpEntry(
        {
          id: typeof req.body?.id === 'string' ? req.body.id : undefined,
          ipAddress: String(req.body?.ipAddress || ''),
          proxyLabel: String(req.body?.proxyLabel || 'Authorized IP'),
          proxyReference: typeof req.body?.proxyReference === 'string' ? req.body.proxyReference : undefined,
          associatedAccountId:
            typeof req.body?.associatedAccountId === 'string' ? req.body.associatedAccountId : undefined,
          associatedAccountLabel:
            typeof req.body?.associatedAccountLabel === 'string' ? req.body.associatedAccountLabel : undefined,
          associatedGmailId:
            typeof req.body?.associatedGmailId === 'string' ? req.body.associatedGmailId : undefined,
          associatedGmailEmail:
            typeof req.body?.associatedGmailEmail === 'string' ? req.body.associatedGmailEmail : undefined,
          connectionStatus:
            connStatus === 'ONLINE' || connStatus === 'OFFLINE' || connStatus === 'DEGRADED' || connStatus === 'UNKNOWN'
              ? connStatus
              : undefined,
          status:
            req.body?.status === 'REVOKED' || req.body?.status === 'BLOCKED' ? req.body.status : 'ACTIVE',
          enforceLoginRestriction:
            typeof req.body?.enforceLoginRestriction === 'boolean' ? req.body.enforceLoginRestriction : true,
          confirmSuspectIpOverride: Boolean(req.body?.confirmSuspectIpOverride),
        },
        req.user?.email || 'admin'
      );
      res.json({ entry, snapshot: getIpSecuritySnapshot() });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Unable to register IP.' });
    }
  });

  app.post('/api/ip-auth/revoke', requireAuth, requireAdmin, (req: AuthRequest, res) => {
    const target = String(req.body?.id || req.body?.ipAddress || '').trim();
    if (!target) {
      res.status(400).json({ error: 'IP id or ipAddress is required.' });
      return;
    }
    const updated = revokeServerIpEntry(target, req.user?.email || 'admin');
    if (!updated) {
      res.status(404).json({ error: 'IP entry not found in server allowlist.' });
      return;
    }
    res.json({ entry: updated, snapshot: getIpSecuritySnapshot() });
  });

  app.delete('/api/ip-auth/allowlist/:id', requireAuth, requireAdmin, (req: AuthRequest, res) => {
    const idRemoved = removeServerIpEntry(String(req.params.id || ''));
    const ipParam = typeof req.query.ip === 'string' ? req.query.ip : '';
    const ipRemoved = ipParam ? removeServerIpEntry(ipParam) : false;
    res.json({ removed: idRemoved || ipRemoved, snapshot: getIpSecuritySnapshot() });
  });

  app.post('/api/ip-auth/settings', requireAuth, requireAdmin, (req: AuthRequest, res) => {
    const hasVpnToggle = typeof req.body?.vpnSiteGuardEnabled === 'boolean';
    const requestedVpnGuard = hasVpnToggle
      ? Boolean(req.body.vpnSiteGuardEnabled)
      : req.body?.enforcementMode === 'MONITOR'
      ? false
      : undefined;
    const requestedMode =
      req.body?.enforcementMode === 'ENFORCE' || requestedVpnGuard === true
        ? 'ENFORCE'
        : req.body?.enforcementMode === 'MONITOR' || requestedVpnGuard === false
        ? 'MONITOR'
        : getIpSecuritySnapshot().enforcementMode;
    const { ipAddress, ipVersion } = getTrustedClientIp(req);

    let autoRegisteredEntry: ServerIpEntry | null = null;
    const snapshotBefore = getIpSecuritySnapshot();
    const currentAllowed = snapshotBefore.entries.some(
      (e) => e.ipAddress === ipAddress && e.status === 'ACTIVE'
    );

    if ((requestedMode === 'ENFORCE' || requestedVpnGuard === true) && !currentAllowed) {
      if (req.body?.autoRegisterCurrentIp === false) {
        res.status(400).json({
          error: `Register and activate your current IP (${ipAddress}) before enabling VPN / Strict IP Enforcement so you do not lock yourself out.`,
        });
        return;
      }
      autoRegisteredEntry = upsertServerIpEntry(
        {
          ipAddress,
          proxyLabel: 'Current Admin Session IP',
          connectionStatus: 'ONLINE',
          status: 'ACTIVE',
          enforceLoginRestriction: true,
          confirmSuspectIpOverride: true,
        },
        req.user?.email || 'admin'
      );
    }

    const mode = setIpEnforcementMode(
      requestedMode,
      req.user?.email || 'admin',
      ipAddress,
      ipVersion
    );
    const vpnGuard =
      requestedVpnGuard !== undefined
        ? setVpnSiteGuardEnabled(requestedVpnGuard, req.user?.email || 'admin', ipAddress, ipVersion)
        : snapshotBefore.vpnSiteGuardEnabled;
    res.json({
      enforcementMode: mode,
      vpnSiteGuardEnabled: vpnGuard,
      autoRegisteredEntry,
      snapshot: getIpSecuritySnapshot(),
    });
  });

  app.get('/api/ip-auth/logs', requireAuth, requireAdmin, (_req: AuthRequest, res) => {
    const snapshot = getIpSecuritySnapshot();
    res.json({
      enforcementMode: snapshot.enforcementMode,
      vpnSiteGuardEnabled: snapshot.vpnSiteGuardEnabled,
      logs: snapshot.logs,
    });
  });

  app.get('/api/credentials/status', requireAuth, (_req: AuthRequest, res) => {
    res.json(getCredentialVaultStatus());
  });

  app.post(
    '/api/credentials/seal',
    requireAuth,
    requireAdmin,
    enforceIpAllowlistMiddleware,
    (req: AuthRequest, res) => {
      try {
        const envelope = sealSecret(String(req.body?.plaintext || ''));
        res.json(envelope);
      } catch (err) {
        res.status(400).json({ error: err instanceof Error ? err.message : 'Unable to seal credential.' });
      }
    }
  );

  app.post(
    '/api/credentials/reveal',
    requireAuth,
    requireAdmin,
    enforceIpAllowlistMiddleware,
    (req: AuthRequest, res) => {
      try {
        const plaintext = revealSecret({
          ciphertext: String(req.body?.ciphertext || ''),
          iv: String(req.body?.iv || ''),
          authTag: String(req.body?.authTag || ''),
          algorithm: typeof req.body?.algorithm === 'string' ? req.body.algorithm : 'aes-256-gcm',
        });
        res.json({ plaintext });
      } catch (err) {
        res.status(400).json({ error: err instanceof Error ? err.message : 'Unable to reveal credential.' });
      }
    }
  );

  app.get('/api/accounts/samples', requireAuth, enforceIpAllowlistMiddleware, (_req: AuthRequest, res) => {
    res.json({
      count: 0,
      collection: 'advertiser_accounts',
      firestoreDatabaseId: FIRESTORE_DATABASE_ID,
      samples: [],
    });
  });

  app.get('/api/integrations/status', requireAuth, (_req: AuthRequest, res) => {
    const mapsKey = process.env.VITE_GOOGLE_MAPS_API_KEY || process.env.GOOGLE_MAPS_API_KEY || '';
    res.json({
      geminiConfigured: Boolean(process.env.GEMINI_API_KEY),
      mapsConfigured: Boolean(mapsKey),
      mapsBrowserKey: mapsKey,
      gmailOAuthSupported: true,
      integrationsTabEnabled: isIntegrationsTabEnabled(),
    });
  });

  app.get('/api/integrations', requireAuth, (_req: AuthRequest, res) => {
    res.json({
      integrationsTabEnabled: isIntegrationsTabEnabled(),
      integrations: getIntegrationsOverview(),
      checkedAt: new Date().toISOString(),
      optionalNotice:
        'All third-party verification credentials are optional during development. Unconfigured integrations safely remain NOT CONFIGURED.',
    });
  });

  app.post('/api/integrations/:category/toggle', requireAuth, requireAdmin, (req: AuthRequest, res) => {
    const rawCategory = String(req.params.category || '').toUpperCase();
    if (!isValidIntegrationCategory(rawCategory)) {
      res.status(400).json({ error: 'Unknown integration category.' });
      return;
    }
    const enabled = Boolean(req.body?.enabled);
    const updated = setIntegrationEnabled(rawCategory, enabled);
    res.json({
      integration: updated,
      updatedBy: req.user?.email || 'authenticated-user',
      updatedAt: new Date().toISOString(),
    });
  });

  app.post('/api/integrations/:category/check', requireAuth, requireAdmin, async (req: AuthRequest, res) => {
    const rawCategory = String(req.params.category || '').toUpperCase();
    if (!isValidIntegrationCategory(rawCategory)) {
      res.status(400).json({ error: 'Unknown integration category.' });
      return;
    }
    const updated = await checkIntegrationConnection(rawCategory);
    res.json({
      integration: updated,
      checkedBy: req.user?.email || 'authenticated-user',
    });
  });

  app.post('/api/tokens/generate', requireAuth, requireAdmin, enforceIpAllowlistMiddleware, (req: AuthRequest, res) => {
    const rate = checkAndConsumeTokenRateLimit(`token-gen:${req.user?.uid || 'admin'}`, 20);
    if (!rate.allowed) {
      res.status(429).json({
        error: `Token generation rate limit exceeded. Retry in ${rate.retryAfterSeconds}s.`,
        retryAfterSeconds: rate.retryAfterSeconds,
      });
      return;
    }
    try {
      const body = req.body ?? {};
      const hasExplicitDays = typeof body.ttlDays === 'number' && Number.isFinite(body.ttlDays);
      const expirationType =
        body.expirationType === 'NEVER_EXPIRES' || body.expirationType === 'CUSTOM_DATE' || body.expirationType === 'DAYS'
          ? body.expirationType
          : body.neverExpires === true
          ? 'NEVER_EXPIRES'
          : typeof body.customExpiresAt === 'string' && body.customExpiresAt.trim()
          ? 'CUSTOM_DATE'
          : hasExplicitDays && body.neverExpires !== true
          ? 'DAYS'
          : 'NEVER_EXPIRES';
      const generated = generateInternalToken({
        ttlDays: hasExplicitDays ? body.ttlDays : null,
        expirationType,
        customExpiresAt: typeof body.customExpiresAt === 'string' ? body.customExpiresAt : undefined,
        neverExpires: expirationType === 'NEVER_EXPIRES' || Boolean(body.neverExpires),
        scopes: Array.isArray(body.scopes) ? body.scopes.map(String) : undefined,
        rateLimitPerMin: typeof body.rateLimitPerMin === 'number' ? body.rateLimitPerMin : undefined,
      });
      res.json(generated);
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Invalid token generation parameters.' });
    }
  });

  app.post('/api/tokens/verify', requireAuth, requireAdmin, enforceIpAllowlistMiddleware, (req: AuthRequest, res) => {
    const {
      candidate,
      expectedHash,
      status,
      expiresAt,
      neverExpires,
      scopes,
      requiredScope,
      rateLimitPerMin,
    } = req.body ?? {};
    if (typeof candidate !== 'string' || typeof expectedHash !== 'string') {
      res.status(400).json({ error: 'candidate and expectedHash strings are required.' });
      return;
    }
    const result = verifyInternalTokenWithPolicy({
      candidate,
      expectedHash,
      status: typeof status === 'string' ? status : undefined,
      expiresAt: typeof expiresAt === 'string' ? expiresAt : undefined,
      neverExpires: Boolean(neverExpires),
      scopes: Array.isArray(scopes) ? scopes.map(String) : undefined,
      requiredScope: typeof requiredScope === 'string' ? requiredScope : undefined,
      rateLimitPerMin: typeof rateLimitPerMin === 'number' ? rateLimitPerMin : undefined,
    });
    if (result.outcome === 'RATE_LIMITED') {
      res.status(429).json(result);
      return;
    }
    res.json(result);
  });

  app.post('/api/tokens/revoke', requireAuth, requireAdmin, enforceIpAllowlistMiddleware, (req: AuthRequest, res) => {
    const tokenHash = typeof req.body?.tokenHash === 'string' ? req.body.tokenHash.trim() : '';
    if (!tokenHash) {
      res.status(400).json({ error: 'tokenHash is required.' });
      return;
    }
    revokeServerTokenHash(tokenHash);
    res.json({ revoked: true, tokenHashPrefix: tokenHash.slice(0, 12), revokedAt: new Date().toISOString() });
  });

  app.post('/api/accounts/validate-csv', requireAuth, requireAdmin, enforceIpAllowlistMiddleware, (req: AuthRequest, res) => {
    const csvText = req.body?.csvText;
    const MAX_CSV_BYTES = 20 * 1024 * 1024;
    if (typeof csvText !== 'string' || Buffer.byteLength(csvText, 'utf-8') > MAX_CSV_BYTES) {
      res.status(400).json({ error: 'Invalid CSV payload (must be text under 20 MB).' });
      return;
    }
    const fillMissingDefaults =
      typeof req.body?.fillMissingDefaults === 'boolean' ? req.body.fillMissingDefaults : true;
    const defaultEnvironment =
      req.body?.defaultEnvironment === 'demo_sandbox'
        ? 'demo_sandbox'
        : req.body?.defaultEnvironment === 'production'
        ? 'production'
        : undefined;
    const emailColumnIndex =
      typeof req.body?.emailColumnIndex === 'number' &&
      Number.isInteger(req.body.emailColumnIndex) &&
      req.body.emailColumnIndex >= 0 &&
      req.body.emailColumnIndex < 500
        ? req.body.emailColumnIndex
        : undefined;
    const allowGeneratedEmail = Boolean(req.body?.allowGeneratedEmail);
    const parsed = parseAccountsCsv(csvText, {
      fillMissingDefaults,
      ...(defaultEnvironment ? { defaultEnvironment } : {}),
      ...(emailColumnIndex !== undefined ? { emailColumnIndex } : {}),
      allowGeneratedEmail,
    });
    res.json(parsed);
  });

  app.post('/api/automation/evaluate', requireAuth, requireAdmin, (req: AuthRequest, res) => {
    const { taskType, requiresManualApproval, isApproved, retryCount, maxRetries, simulateTechnicalError } =
      req.body ?? {};
    if (typeof taskType !== 'string') {
      res.status(400).json({ error: 'taskType is required.' });
      return;
    }
    const result = evaluateTaskCompliance({
      taskType: taskType as Parameters<typeof evaluateTaskCompliance>[0]['taskType'],
      requiresManualApproval: Boolean(requiresManualApproval),
      isApproved: Boolean(isApproved),
      retryCount: Number(retryCount || 0),
      maxRetries: Number(maxRetries || 3),
      simulateTechnicalError: Boolean(simulateTechnicalError),
    });
    res.json(result);
  });

  app.post(
    '/api/automation/workflows/execute',
    requireAuth,
    requireAdmin,
    enforceIpAllowlistMiddleware,
    async (req: AuthRequest, res) => {
      const body = req.body ?? {};
      const platform = body.platform === 'GMAIL' ? 'GMAIL' : body.platform === 'MEGAPERSONALS' ? 'MEGAPERSONALS' : null;
      const action = ['START', 'PAUSE', 'RESUME', 'COMPLETE_MANUAL'].includes(body.action)
        ? (body.action as 'START' | 'PAUSE' | 'RESUME' | 'COMPLETE_MANUAL')
        : null;
      const accountRef = typeof body.accountRef === 'string' ? body.accountRef.trim() : '';
      const gmailEmail = typeof body.gmailEmail === 'string' ? body.gmailEmail.trim() : '';
      const assignedIpAddress =
        typeof body.assignedIpAddress === 'string' ? body.assignedIpAddress.trim() : '';
      const startedAt = new Date().toISOString();

      if (!platform || !action) {
        res.status(400).json({ error: 'Valid platform (GMAIL or MEGAPERSONALS) and action are required.' });
        return;
      }

      if (action === 'PAUSE') {
        res.json({
          status: 'PAUSED',
          progressPercent:
            typeof body.currentProgress === 'number' ? Math.max(0, Math.min(99, Math.round(body.currentProgress))) : 25,
          setupStage: 'Paused by Administrator',
          executionResult: 'Workflow paused by administrator. Resume or complete manually when ready.',
          startedAt,
          lastActivityAt: startedAt,
        });
        return;
      }

      if (action === 'COMPLETE_MANUAL') {
        if (!accountRef || (platform === 'MEGAPERSONALS' && (!gmailEmail || !gmailEmail.includes('@')))) {
          res.json({
            status: 'FAILED',
            progressPercent: 20,
            setupStage: 'Preflight Validation Failed',
            lastError:
              platform === 'MEGAPERSONALS'
                ? 'Cannot complete manually without both an Account Reference and a valid associated Gmail address.'
                : 'Account reference is required to complete Gmail workflow.',
            executionResult: 'Manual completion blocked by missing account metadata.',
            startedAt,
            completedAt: new Date().toISOString(),
            lastActivityAt: new Date().toISOString(),
          });
          return;
        }
        if (assignedIpAddress) {
          const ipCheck = validateIpAddress(assignedIpAddress);
          if (!ipCheck.valid) {
            res.json({
              status: 'FAILED',
              progressPercent: 25,
              setupStage: 'IP Validation Failed',
              lastError: ipCheck.error || 'Assigned IP address is invalid.',
              executionResult: 'Manual completion blocked due to invalid assigned IP address.',
              startedAt,
              completedAt: new Date().toISOString(),
              lastActivityAt: new Date().toISOString(),
            });
            return;
          }
        }
        const now = new Date().toISOString();
        res.json({
          status: 'COMPLETED',
          progressPercent: 100,
          manualCompleted: true,
          setupStage: 'Manually Completed',
          executionResult: `Confirmed manually by ${req.user?.email || 'admin'} after official ${
            platform === 'GMAIL' ? 'Google OAuth / Gmail' : 'MegaPersonals portal'
          } verification.`,
          startedAt,
          completedAt: now,
          lastActivityAt: now,
        });
        return;
      }

      // START or RESUME
      if (platform === 'GMAIL') {
        const googleAccessToken =
          req.header('x-google-access-token') ||
          (typeof body.googleAccessToken === 'string' ? body.googleAccessToken : '');

        if (!gmailEmail || !gmailEmail.includes('@')) {
          const now = new Date().toISOString();
          res.json({
            status: 'FAILED',
            progressPercent: 10,
            oauthConnected: false,
            setupStage: 'Email Validation Failed',
            lastError: 'Enter or select a valid Gmail email address before running the Gmail connection workflow.',
            executionResult: 'Gmail connection check failed: invalid email address.',
            startedAt,
            completedAt: now,
            lastActivityAt: now,
          });
          return;
        }

        if (!googleAccessToken) {
          const now = new Date().toISOString();
          res.json({
            status: 'MANUAL_ACTION_REQUIRED',
            progressPercent: 35,
            oauthConnected: false,
            setupStage: 'Google OAuth Authorization Required',
            executionResult:
              'No active Google OAuth token in this session. Click Connect Google OAuth to authorize Gmail API access, or complete manually.',
            startedAt,
            lastActivityAt: now,
          });
          return;
        }

        try {
          const profileRes = await fetch('https://gmail.googleapis.com/gmail/v1/users/me/profile', {
            headers: { Authorization: `Bearer ${googleAccessToken}` },
          });
          const now = new Date().toISOString();
          if (!profileRes.ok) {
            const errText = await profileRes.text();
            res.json({
              status: 'FAILED',
              progressPercent: 40,
              oauthConnected: false,
              setupStage: 'OAuth Profile Check Failed',
              lastError: `Gmail API returned HTTP ${profileRes.status}: ${errText.slice(0, 220)}`,
              executionResult: `Gmail OAuth verification failed with HTTP ${profileRes.status}.`,
              startedAt,
              completedAt: now,
              lastActivityAt: now,
            });
            return;
          }

          const profile = (await profileRes.json()) as {
            emailAddress?: string;
            messagesTotal?: number;
          };
          const authedEmail = (profile.emailAddress || '').trim();
          res.json({
            status: 'COMPLETED',
            progressPercent: 100,
            oauthConnected: true,
            connectedEmail: authedEmail || gmailEmail,
            setupStage: 'OAuth Verified',
            executionResult: `Verified live Gmail OAuth session (${authedEmail || gmailEmail}, ${
              profile.messagesTotal ?? 0
            } total messages).`,
            startedAt,
            completedAt: now,
            lastActivityAt: now,
          });
          return;
        } catch (err) {
          const now = new Date().toISOString();
          res.json({
            status: 'FAILED',
            progressPercent: 40,
            oauthConnected: false,
            setupStage: 'Gmail API Network Error',
            lastError: err instanceof Error ? err.message : 'Unable to reach Gmail API.',
            executionResult: 'Gmail OAuth profile verification failed due to network error.',
            startedAt,
            completedAt: now,
            lastActivityAt: now,
          });
          return;
        }
      }

      // MEGAPERSONALS START / RESUME (strictly authorized/compliant preflight + manual official portal handoff)
      if (!accountRef || !gmailEmail || !gmailEmail.includes('@')) {
        const now = new Date().toISOString();
        res.json({
          status: 'FAILED',
          progressPercent: 15,
          setupStage: 'Missing Account Reference or Gmail',
          lastError:
            'MegaPersonals setup requires a valid Account Reference and an associated Gmail address.',
          executionResult: 'Preflight failed: missing account reference or associated Gmail.',
          startedAt,
          completedAt: now,
          lastActivityAt: now,
        });
        return;
      }

      if (assignedIpAddress) {
        const ipCheck = validateIpAddress(assignedIpAddress);
        if (!ipCheck.valid) {
          const now = new Date().toISOString();
          res.json({
            status: 'FAILED',
            progressPercent: 25,
            setupStage: 'Invalid Assigned IP',
            lastError: ipCheck.error || 'Assigned IP address failed IPv4/IPv6 validation.',
            executionResult: 'Preflight failed: invalid assigned IP address.',
            startedAt,
            completedAt: now,
            lastActivityAt: now,
          });
          return;
        }
      }

      const compliance = evaluateTaskCompliance({
        taskType: 'ACCOUNT_SYNC',
        requiresManualApproval: false,
        isApproved: true,
        retryCount: 0,
        maxRetries: 3,
      });

      const now = new Date().toISOString();
      if (!compliance.allowed) {
        res.json({
          status: 'FAILED',
          progressPercent: 30,
          setupStage: 'Compliance Guard Blocked',
          lastError: compliance.reason,
          executionResult: compliance.reason,
          startedAt,
          completedAt: now,
          lastActivityAt: now,
        });
        return;
      }

      res.json({
        status: 'MANUAL_ACTION_REQUIRED',
        progressPercent: 65,
        setupStage: 'Authorized Portal Verification Required',
        executionResult: `Preflight checks passed for ${accountRef} (Gmail: ${gmailEmail}). Complete official MegaPersonals verification in the authorized portal, then click Complete Manually.`,
        startedAt,
        lastActivityAt: now,
      });
    }
  );

  app.get('/api/automation/quota', requireAuth, requireAdmin, (_req: AuthRequest, res) => {
    res.json(getBulkOnboardingQuotaStatus());
  });

  app.post(
    '/api/automation/bulk-onboarding/plan',
    requireAuth,
    requireAdmin,
    enforceIpAllowlistMiddleware,
    (req: AuthRequest, res) => {
      const body = req.body ?? {};
      const dryRun = Boolean(body.dryRun);
      let rows: BulkOnboardingInputRow[] = [];

      if (Array.isArray(body.rows)) {
        rows = body.rows.map((r: Record<string, unknown>, idx: number) => ({
          accountCode: String(r.accountCode || `MP-${(idx + 1).toString().padStart(3, '0')}`),
          advertiserName: String(r.advertiserName || ''),
          email: String(r.email || ''),
          gmailProvider: typeof r.gmailProvider === 'string' ? r.gmailProvider : undefined,
          primaryState: String(r.primaryState || 'NY'),
          primaryCity: String(r.primaryCity || 'New York City'),
          targetZip: String(r.targetZip || '10019'),
          mobileNumber: typeof r.mobileNumber === 'string' ? r.mobileNumber : undefined,
          ipAddress: typeof r.ipAddress === 'string' ? r.ipAddress : undefined,
          proxyReference: typeof r.proxyReference === 'string' ? r.proxyReference : undefined,
        }));
      } else if (typeof body.csvText === 'string' && body.csvText.trim()) {
        const parsed = parseAccountsCsv(body.csvText, {
          fillMissingDefaults: true,
          defaultEnvironment: 'production',
        });
        if (parsed.errors.length > 0 && parsed.validRows.length === 0) {
          res.status(400).json({ error: parsed.errors[0], errors: parsed.errors, quota: getBulkOnboardingQuotaStatus() });
          return;
        }
        rows = parsed.validRows.map((r) => ({
          accountCode: r.accountCode,
          advertiserName: r.advertiserName,
          email: r.email,
          gmailProvider: r.email.split('@')[1] || 'gmail.com',
          primaryState: r.primaryState,
          primaryCity: r.primaryCity,
          targetZip: r.targetZip,
          mobileNumber: r.mobileNumber,
        }));
      }

      const result = prepareBulkOnboardingBatch(rows, { dryRun });
      if (!result.ok && result.accepted.length === 0) {
        res.status(400).json(result);
        return;
      }
      res.json(result);
    }
  );

  app.post(
    '/api/automation/ads/prepare-batch',
    requireAuth,
    requireAdmin,
    enforceIpAllowlistMiddleware,
    (req: AuthRequest, res) => {
      const items = Array.isArray(req.body?.items) ? req.body.items : [];
      if (items.length === 0 || items.length > 100) {
        res.status(400).json({ error: 'Provide between 1 and 100 advertisement items to prepare.' });
        return;
      }

      const prepared: Array<{
        accountId: string;
        accountCode: string;
        title: string;
        category: 'WOMEN SEEK MEN';
        description: string;
        targetCity: string;
        targetState: string;
        targetZip: string;
        age: number;
      }> = [];
      const rejected: Array<{ accountCode: string; reason: string }> = [];

      for (const raw of items as Array<Record<string, unknown>>) {
        const accountId = String(raw.accountId || '').trim();
        const accountCode = String(raw.accountCode || '').trim();
        const advertiserName = String(raw.advertiserName || accountCode).trim();
        const targetCity = String(raw.targetCity || 'New York City').trim();
        const targetState = String(raw.targetState || 'NY').trim().toUpperCase().slice(0, 2);
        const targetZip = String(raw.targetZip || '10019').trim();
        const rawAge = Number(raw.age);
        const age = Number.isInteger(rawAge) && rawAge >= 18 && rawAge <= 99 ? rawAge : 24;
        const title =
          String(raw.title || `${advertiserName} — Verified Companion in ${targetCity}, ${targetState}`).trim();
        const description = String(
          raw.description ||
            `Verified adult directory listing (${accountCode}) welcoming respectful inquiries in ${targetCity}, ${targetState} (${targetZip}). Category: Women seek men. Consenting adults 18+ only.`
        ).trim();

        const compliance = checkComplianceRules(title, description);
        if (!accountId || !accountCode) {
          rejected.push({ accountCode: accountCode || 'UNKNOWN', reason: 'Missing accountId or accountCode.' });
          continue;
        }
        if (!compliance.compliant) {
          rejected.push({ accountCode, reason: compliance.issues.join(' ') });
          continue;
        }
        prepared.push({
          accountId,
          accountCode,
          title: title.slice(0, 140),
          category: 'WOMEN SEEK MEN',
          description: description.slice(0, 2000),
          targetCity,
          targetState,
          targetZip,
          age,
        });
      }

      res.json({ prepared, rejected });
    }
  );

  app.get('/api/verifications/providers', requireAuth, (_req: AuthRequest, res) => {
    res.json({
      providers: getVerificationProvidersStatus(),
      checkedAt: new Date().toISOString(),
    });
  });

  app.post('/api/verifications/phone/validate', requireAuth, requireAdmin, (req: AuthRequest, res) => {
    const phone = typeof req.body?.phone === 'string' ? req.body.phone : '';
    const result = validatePhoneNumber(phone);
    res.json({
      valid: result.valid,
      masked: result.masked,
      error: result.error || null,
    });
  });

  app.post('/api/verifications/phone/request-otp', requireAuth, requireAdmin, async (req: AuthRequest, res) => {
    const phoneRaw = typeof req.body?.phone === 'string' ? req.body.phone : '';
    const accountCode = typeof req.body?.accountCode === 'string' ? req.body.accountCode.slice(0, 40) : 'UNKNOWN';
    try {
      const result = await requestSmsOtp({ phoneRaw, accountCode });
      res.status(result.httpStatus).json(result);
    } catch (err) {
      res.status(502).json({
        configured: true,
        status: 'FAILED',
        message: err instanceof Error ? err.message : 'Unable to reach SMS verification provider.',
      });
    }
  });

  app.post('/api/verifications/phone/confirm-otp', requireAuth, requireAdmin, async (req: AuthRequest, res) => {
    const phoneRaw = typeof req.body?.phone === 'string' ? req.body.phone : '';
    const code = typeof req.body?.code === 'string' ? req.body.code : '';
    try {
      const result = await confirmSmsOtp({ phoneRaw, code });
      res.status(result.httpStatus).json(result);
    } catch (err) {
      res.status(502).json({
        configured: true,
        status: 'FAILED',
        message: err instanceof Error ? err.message : 'Unable to verify OTP with provider.',
      });
    }
  });

  app.post('/api/verifications/agesmart/session', requireAuth, requireAdmin, async (req: AuthRequest, res) => {
    const accountCode = typeof req.body?.accountCode === 'string' ? req.body.accountCode.slice(0, 40) : '';
    const returnUrl = typeof req.body?.returnUrl === 'string' ? req.body.returnUrl : undefined;
    if (!accountCode) {
      res.status(400).json({ error: 'accountCode is required.' });
      return;
    }
    try {
      const result = await createAgeSmartSession({ accountCode, returnUrl });
      res.status(result.httpStatus).json(result);
    } catch (err) {
      res.status(502).json({
        configured: true,
        status: 'FAILED',
        officialPortalUrl: 'https://agesmart.eu',
        message: err instanceof Error ? err.message : 'Unable to reach AgeSmart.eu API.',
      });
    }
  });

  app.post('/api/verifications/sync', requireAuth, requireAdmin, async (req: AuthRequest, res) => {
    const verificationType = req.body?.verificationType;
    const providerRefId = typeof req.body?.providerRefId === 'string' ? req.body.providerRefId : undefined;
    if (!['PHONE', 'AGE_18', 'AGESMART_EU', 'IDENTITY', 'KYC'].includes(verificationType)) {
      res.status(400).json({ error: 'Valid verificationType is required.' });
      return;
    }
    try {
      const result = await syncVerificationWithProvider({ verificationType, providerRefId });
      res.status(result.httpStatus).json(result);
    } catch (err) {
      res.status(502).json({
        configured: true,
        status: 'FAILED',
        checkedAt: new Date().toISOString(),
        message: err instanceof Error ? err.message : 'Provider status sync failed.',
      });
    }
  });

  app.post('/api/verifications/demo/simulate', requireAuth, requireAdmin, (req: AuthRequest, res) => {
    const environment = req.body?.environment;
    const verificationType = req.body?.verificationType;
    const accountCode = typeof req.body?.accountCode === 'string' ? req.body.accountCode.slice(0, 40) : 'DEMO-ACCOUNT';
    const phoneRaw = typeof req.body?.phone === 'string' ? req.body.phone : undefined;
    const outcome = req.body?.outcome;

    if (!['PHONE', 'AGE_18', 'AGESMART_EU', 'IDENTITY', 'KYC'].includes(verificationType)) {
      res.status(400).json({ error: 'Valid verificationType is required.' });
      return;
    }

    const result = runDemoVerificationSimulation({
      environment: environment === 'demo_sandbox' ? 'demo_sandbox' : 'production',
      verificationType,
      accountCode,
      phoneRaw,
      outcome: ['COMPLETED', 'APPROVED', 'PENDING', 'FAILED', 'EXPIRED'].includes(outcome) ? outcome : undefined,
    });
    res.status(result.httpStatus).json(result);
  });

  app.post('/api/verifications/agesmart/webhook', (req, res) => {
    if (!isIntegrationEnabled('AGE_VERIFICATION')) {
      res.status(200).json({
        received: false,
        configured: Boolean(process.env.AGESMART_WEBHOOK_SECRET),
        status: 'DISABLED',
        message: 'AgeSmart.eu integration is disabled by administrator.',
      });
      return;
    }

    const webhookSecret = process.env.AGESMART_WEBHOOK_SECRET || '';
    if (!webhookSecret) {
      res.status(200).json({
        received: false,
        configured: false,
        status: 'NOT_CONFIGURED',
        message: 'AGESMART_WEBHOOK_SECRET is not configured on the server; webhook processing skipped.',
      });
      return;
    }

    const sig = req.header('x-agesmart-signature') || '';
    const rawBody = JSON.stringify(req.body ?? {});
    if (!verifyAgeSmartWebhookSignature(rawBody, sig, webhookSecret)) {
      res.status(401).json({ error: 'Invalid AgeSmart.eu webhook signature.' });
      return;
    }

    const mappedStatus = mapProviderStatusToRecordStatus(String(req.body?.status || 'PENDING'));
    res.json({
      received: true,
      sessionId: String(req.body?.sessionId || ''),
      status: mappedStatus,
      processedAt: new Date().toISOString(),
    });
  });

  app.post('/api/ai/ad-assistant', requireAuth, requireAdmin, async (req: AuthRequest, res) => {
    const { category, city, stateCode, tone, existingTitle, existingDescription } = req.body ?? {};
    const safeCategory = typeof category === 'string' ? category : 'WOMEN SEEK MEN';
    const safeCity = typeof city === 'string' ? city.slice(0, 80) : 'New York City';
    const safeState = typeof stateCode === 'string' ? stateCode.slice(0, 2).toUpperCase() : 'NY';
    const safeTone = typeof tone === 'string' ? tone.slice(0, 60) : 'professional, discreet, and clear';

    const localCheck = checkComplianceRules(
      typeof existingTitle === 'string' ? existingTitle : 'Draft Title',
      typeof existingDescription === 'string' ? existingDescription : 'Draft description content'
    );
    if (!localCheck.compliant) {
      res.status(400).json({ error: localCheck.issues.join(' ') });
      return;
    }

    const ai = getGeminiClient();
    if (!ai) {
      res.status(503).json({
        error: 'Gemini API key is not configured on the server. Add GEMINI_API_KEY in Settings > Secrets.',
      });
      return;
    }

    try {
      const prompt = [
        `Draft or refine a tasteful, strictly compliant adult directory advertisement for category "${safeCategory}" targeting ${safeCity}, ${safeState}.`,
        `Tone: ${safeTone}.`,
        existingTitle ? `Current draft title: ${String(existingTitle).slice(0, 140)}` : '',
        existingDescription ? `Current draft description: ${String(existingDescription).slice(0, 1000)}` : '',
        'Rules: Keep copy respectful, clearly for consenting adults only, and include no prohibited claims, no verification bypasses, and no explicit slurs.',
      ]
        .filter(Boolean)
        .join('\n');

      const response = await ai.models.generateContent({
        model: 'gemini-4-hydrogen',
        contents: prompt,
        config: {
          systemInstruction:
            'You are a compliance-focused ad copy assistant for verified adult advertisers. Always produce concise, tasteful copy and a compliance check note.',
          responseMimeType: 'application/json',
          responseSchema: {
            type: Type.OBJECT,
            properties: {
              suggestedTitle: { type: Type.STRING, description: 'Advertisement title under 100 characters.' },
              suggestedDescription: { type: Type.STRING, description: 'Advertisement description under 600 characters.' },
              complianceNotes: { type: Type.STRING, description: 'Brief compliance check summary.' },
            },
            required: ['suggestedTitle', 'suggestedDescription', 'complianceNotes'],
          },
        },
      });

      const parsed = JSON.parse((response.text ?? '{}').trim());
      res.json(parsed);
    } catch (err) {
      console.error('Gemini ad-assistant error:', err);
      res.status(502).json({
        error: err instanceof Error ? err.message : 'Failed to generate advertisement draft via Gemini.',
      });
    }
  });

  async function handleGmailMessages(req: AuthRequest, res: express.Response) {
    const bodyToken =
      req.body && typeof req.body === 'object' && typeof req.body.googleAccessToken === 'string'
        ? req.body.googleAccessToken
        : '';
    const googleAccessToken = req.header('x-google-access-token') || bodyToken;
    if (!googleAccessToken) {
      res.status(400).json({
        error: 'Missing Google OAuth access token. Connect Gmail using Sign in with Google first.',
      });
      return;
    }

    const bodyQuery = req.body && typeof req.body === 'object' && typeof req.body.q === 'string' ? req.body.q.trim() : '';
    const rawQuery = typeof req.query.q === 'string' && req.query.q.trim() ? req.query.q.trim() : bodyQuery;
    const q = rawQuery || 'in:inbox';
    try {
      const listUrl = new URL('https://gmail.googleapis.com/gmail/v1/users/me/messages');
      listUrl.searchParams.set('maxResults', '12');
      listUrl.searchParams.set('q', q);

      const listRes = await fetch(listUrl.toString(), {
        headers: { Authorization: `Bearer ${googleAccessToken}` },
      });

      if (!listRes.ok) {
        const errBody = await listRes.text();
        res.status(listRes.status).json({ error: `Gmail API error (${listRes.status}): ${errBody.slice(0, 300)}` });
        return;
      }

      const listJson = (await listRes.json()) as { messages?: { id: string; threadId: string }[] };
      const messages = listJson.messages || [];

      const details = await Promise.all(
        messages.slice(0, 10).map(async (m) => {
          const msgRes = await fetch(
            `https://gmail.googleapis.com/gmail/v1/users/me/messages/${encodeURIComponent(m.id)}?format=metadata&metadataHeaders=Subject&metadataHeaders=From&metadataHeaders=Date`,
            { headers: { Authorization: `Bearer ${googleAccessToken}` } }
          );
          if (!msgRes.ok) return null;
          const msgData = (await msgRes.json()) as {
            id: string;
            threadId: string;
            snippet?: string;
            payload?: { headers?: { name: string; value: string }[] };
          };
          const headers = msgData.payload?.headers || [];
          const getHeader = (name: string) =>
            headers.find((h) => h.name.toLowerCase() === name.toLowerCase())?.value || '';

          const subject = getHeader('Subject') || '(No Subject)';
          const from = getHeader('From') || 'Unknown';
          const date = getHeader('Date') || '';
          const snippet = msgData.snippet || '';
          const combined = `${subject} ${from} ${snippet}`.toLowerCase();
          const isConfirmationCandidate =
            combined.includes('confirm') ||
            combined.includes('verify') ||
            combined.includes('megapersonals') ||
            combined.includes('registration');

          return {
            id: msgData.id,
            threadId: msgData.threadId,
            subject,
            from,
            date,
            snippet,
            isConfirmationCandidate,
          };
        })
      );

      res.json({ messages: details.filter(Boolean) });
    } catch (err) {
      console.error('Gmail list proxy failed:', err);
      res.status(502).json({ error: 'Failed to contact Gmail API.' });
    }
  }

  app.get('/api/gmail/messages', requireAuth, requireAdmin, enforceIpAllowlistMiddleware, handleGmailMessages);
  app.post('/api/gmail/messages', requireAuth, requireAdmin, enforceIpAllowlistMiddleware, handleGmailMessages);

  app.post('/api/gmail/send', requireAuth, requireAdmin, enforceIpAllowlistMiddleware, async (req: AuthRequest, res) => {
    const bodyToken =
      req.body && typeof req.body === 'object' && typeof req.body.googleAccessToken === 'string'
        ? req.body.googleAccessToken
        : '';
    const googleAccessToken = req.header('x-google-access-token') || bodyToken;
    if (!googleAccessToken) {
      res.status(400).json({ error: 'Missing Google OAuth access token. Reconnect Gmail first.' });
      return;
    }

    const { to, subject, body } = req.body ?? {};
    if (
      typeof to !== 'string' ||
      !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(to.trim()) ||
      typeof subject !== 'string' ||
      typeof body !== 'string'
    ) {
      res.status(400).json({ error: 'Valid recipient email, subject, and body are required.' });
      return;
    }

    const cleanTo = to.trim().replace(/[\r\n]/g, '');
    const cleanSubject = subject.trim().replace(/[\r\n]/g, '').slice(0, 160);
    const cleanBody = body.trim().slice(0, 4000);

    const mimeMessage = [
      `To: ${cleanTo}`,
      `Subject: ${cleanSubject}`,
      'Content-Type: text/plain; charset="UTF-8"',
      '',
      cleanBody,
    ].join('\r\n');

    try {
      const sendRes = await fetch('https://gmail.googleapis.com/gmail/v1/users/me/messages/send', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${googleAccessToken}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ raw: encodeBase64Url(mimeMessage) }),
      });

      if (!sendRes.ok) {
        const errText = await sendRes.text();
        res.status(sendRes.status).json({ error: `Gmail send failed (${sendRes.status}): ${errText.slice(0, 300)}` });
        return;
      }

      const data = await sendRes.json();
      res.json({ sent: true, id: data.id });
    } catch (err) {
      console.error('Gmail send proxy failed:', err);
      res.status(502).json({ error: 'Failed to send email via Gmail API.' });
    }
  });

  app.use('/api', (_req, res) => {
    res.status(404).json({ error: 'API endpoint not found.' });
  });

  if (process.env.NODE_ENV !== 'production') {
    const vite = await createViteServer({
      server: { middlewareMode: true, allowedHosts: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.resolve(__dirname, 'dist');
    app.use(express.static(distPath));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distPath, 'index.html'));
    });
  }

  app.listen(PORT, '0.0.0.0', () => {
    const overview = getIntegrationsOverview();
    const summary = overview.map((i) => `${i.category}:${i.connectionStatus}`).join(', ');
    console.log(`MegaManager server running on http://0.0.0.0:${PORT} [Optional Integrations -> ${summary}]`);
  });
}

startServer();
