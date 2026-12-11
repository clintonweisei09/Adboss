import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { User } from 'firebase/auth';
import { MotionConfig, AnimatePresence, motion } from 'motion/react';
import { AlertTriangle, Check, Copy, ExternalLink, Lock, RefreshCw, ShieldAlert, X } from 'lucide-react';
import firebaseConfig from '../firebase-applet-config.json';
import bundledSavedAccountsSnapshot from '../data/saved-accounts.json';
import firestoreRulesSource from '../firestore.rules?raw';
import { ErrorBoundary } from './components/ErrorBoundary.tsx';
import {
  AuthGateScreen,
  type AdminAuthStatus,
  type AuthGeoStatus,
} from './components/GoogleSignInButton.tsx';
import { Sidebar } from './components/Sidebar.tsx';
import { TopBar } from './components/TopBar.tsx';
import { ToastContainer, type ToastMessage } from './components/ToastContainer.tsx';
import { ConfirmDialog } from './components/ConfirmDialog.tsx';
import {
  DashboardView,
  type CompleteAccountCreatedResult,
  type CompleteAccountFormInput,
  type DashboardImportResult,
} from './components/DashboardView.tsx';
import { GmailAccountsView } from './components/GmailAccountsView.tsx';
import { MegaAccountsHubView } from './components/MegaAccountsHubView.tsx';
import { ProxyIpView } from './components/ProxyIpView.tsx';
import { HelpSupportView } from './components/HelpSupportView.tsx';
import { EmailConnectionsView } from './components/EmailConnectionsView.tsx';
import { AdvertisementsView } from './components/AdvertisementsView.tsx';
import { CampaignsView } from './components/CampaignsView.tsx';
import { USLocationsView } from './components/USLocationsView.tsx';
import { AutomationView } from './components/AutomationView.tsx';
import { AutomationDashboardView } from './components/AutomationDashboardView.tsx';
import { TokenManagementView } from './components/TokenManagementView.tsx';
import { ActivityLogsView } from './components/ActivityLogsView.tsx';
import { ReportsView } from './components/ReportsView.tsx';
import { SettingsView } from './components/SettingsView.tsx';
import { VerificationManagementView } from './components/VerificationManagementView.tsx';
import { IntegrationsView } from './components/IntegrationsView.tsx';
import { SecurityAlertCenter } from './components/SecurityAlertCenter.tsx';
import {
  auth,
  clearCachedGoogleAccessToken,
  formatFirebaseAuthError,
  getCachedGoogleAccessToken,
  getCachedSignInOAuthAccessToken,
  reconnectGmailOAuth,
  signInWithGoogle,
  signOutUser,
  subscribeAuthState,
  testConnection,
} from './lib/firebase.ts';
import {
  addNotification,
  appendAutomationLog,
  createAdLocation,
  createAdvertisement,
  createAdvertiserAccount,
  createAuthorizedIp,
  createAutomationTask,
  createAutomationWorkflow,
  createEmailConnection,
  createGmailAccount,
  createTemplate,
  createUsMailAccount,
  createVerificationRecord,
  deleteAdLocation,
  deleteAdvertisement,
  deleteAdvertiserAccount,
  deleteAuthorizedIp,
  deleteAutomationWorkflow,
  deleteGmailAccount,
  deleteUsMailAccount,
  ensureUserProfile,
  fetchFirestoreAdminSnapshot,
  getEncryptedCredentialEnvelope,
  markNotificationRead,
  persistGoogleLoginRecordToFirestore,
  purgeAllDemoRecords,
  recordAuditLog,
  recordAutomationExecution,
  recordIpAccessLog,
  recordTokenRevocation,
  recordTokenUsageLog,
  relinkFirestoreCredentialPointers,
  replaceDemoSandboxWithProductionAccounts,
  resolveApprovalRequest,
  saveEncryptedCredentialEnvelope,
  saveIntegrationCredential,
  submitApprovalRequest,
  subscribeCollection,
  syncLocalWorkspaceToFirestore,
  syncSignedInUserEmailRecord,
  updateAdvertisement,
  updateAdvertiserAccount,
  updateAuthorizedIp,
  updateAutomationTask,
  updateAutomationWorkflow,
  updateEmailConnection,
  updateGmailAccount,
  updateIntegrationCredential,
  updateUsMailAccount,
  updateUserRole,
  updateVerificationRecord,
} from './lib/firestoreService.ts';
import {
  buildStarterWomenSeekMenAd,
  filterByEnvironment,
  type DashboardImportRow,
} from './lib/csvUtils.ts';
import { getCitiesByState, getStateByCode } from './data/usLocations.ts';
import {
  allocateUniqueProxyAssignment,
  findProxyOrIpConflict,
  validateClientIpAddress,
} from './lib/ipValidation.ts';
import { normalizeManualAccountInput } from './lib/usResidencyMap.ts';
import {
  apiFetch,
  apiFetchRaw,
  isApiBackendConfigured,
  isBackendUnavailableError,
  readSafeJsonResponse,
  resolveApiUrl,
} from './lib/apiClient.ts';
import { resolvePublicAssetUrl } from './lib/assetUrl.ts';
import { isLocalPreviewHost, verifyClientUsGeoIp } from './lib/clientGeoCheck.ts';
import {
  getStaticAdminAuthStatus,
  staticAdminLogin,
  staticAdminResetWithPin,
  staticAdminSetup,
} from './lib/staticAdminAuth.ts';
import { getAdminSessionToken, setAdminSession, type AdminSessionUser } from './lib/adminSession.ts';
import { refreshAdminWorkspaceFromServer } from './lib/adminWorkspaceClient.ts';
import {
  generateClientProfileToken,
  isBrowserVaultKeyVersion,
  revealWithBrowserVault,
  sealWithBrowserVault,
} from './lib/clientCredentialVault.ts';
import {
  collectSecurityAlerts,
  loadSecurityAlertPrefs,
  playSecurityAlertTone,
  saveSecurityAlertPrefs,
  type SecurityAlertPrefs,
} from './lib/alertAudio.ts';
import {
  ADMIN_ONLY_ERROR_MESSAGE,
  AUTHORIZED_ADMIN_EMAIL,
  formatFriendlyAppError,
  formatUserRoleLabel,
  isAuthorizedAdminEmail,
  isFirestorePermissionError,
} from './lib/accessControl.ts';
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
  EnvironmentMode,
  GmailAccountRecord,
  GoogleLoginRecord,
  IntegrationCredential,
  IpAccessLogRecord,
  NavSection,
  NotificationItem,
  SiteMetrics,
  TokenRevocationRecord,
  TokenUsageLogRecord,
  UsMailAccountRecord,
  UserProfile,
  VerificationRecord,
} from './types/megamanager.ts';

interface VaultStatusState {
  configured: boolean;
  keyVersion: string;
  algorithm: string;
  warning: string | null;
}

interface IpContextState {
  clientIp: string;
  ipVersion: 'IPv4' | 'IPv6' | 'UNKNOWN';
  countryCode?: string;
  region?: string;
  city?: string;
  isUsResident?: boolean;
  enforcementMode: 'MONITOR' | 'ENFORCE';
  vpnSiteGuardEnabled: boolean;
  isAllowlisted: boolean;
  logs: IpAccessLogRecord[];
  vaultStatus: VaultStatusState | null;
}

interface SavedWorkspaceCollections {
  advertiser_accounts?: AdvertiserAccount[];
  gmail_accounts?: GmailAccountRecord[];
  us_mail_accounts?: UsMailAccountRecord[];
  authorized_ips?: AuthorizedIpRecord[];
  advertisements?: Advertisement[];
  advertisement_locations?: AdvertisementLocation[];
  email_connections?: EmailConnection[];
  integration_credentials?: IntegrationCredential[];
  google_login_records?: GoogleLoginRecord[];
}

function mergeSavedRecords<T extends { id: string }>(
  primary: T[],
  saved: T[] | undefined,
  colName: string,
  deletedKeys: Set<string>,
  dedupeKeyFn?: (item: T) => string
): T[] {
  if (!saved || saved.length === 0) return primary;
  const seenIds = new Set<string>();
  const seenKeys = new Set<string>();
  const merged: T[] = [];

  for (const item of primary) {
    if (!item?.id) continue;
    if (deletedKeys.has(`${colName}:${item.id}`)) continue;
    seenIds.add(item.id);
    if (dedupeKeyFn) {
      const k = dedupeKeyFn(item);
      if (k) seenKeys.add(k);
    }
    merged.push(item);
  }

  for (const item of saved) {
    if (!item?.id) continue;
    if (deletedKeys.has(`${colName}:${item.id}`) || seenIds.has(item.id)) continue;
    if (dedupeKeyFn) {
      const k = dedupeKeyFn(item);
      if (k && seenKeys.has(k)) continue;
      if (k) seenKeys.add(k);
    }
    seenIds.add(item.id);
    merged.push(item);
  }

  return merged;
}

function MegaManagerShell() {
  const [user, setUser] = useState<User | null>(null);
  const [authReady, setAuthReady] = useState(false);
  const [authLoading, setAuthLoading] = useState(false);
  const [authError, setAuthError] = useState<string | null>(null);
  const [googleAccessToken, setGoogleAccessToken] = useState<string | null>(null);

  const [activeSection, setActiveSection] = useState<NavSection>('dashboard');
  const [mobileNavOpen, setMobileNavOpen] = useState(false);
  const [desktopSidebarCollapsed, setDesktopSidebarCollapsed] = useState(false);
  const [logoutConfirmOpen, setLogoutConfirmOpen] = useState(false);
  const [envFilter] = useState<'all' | EnvironmentMode>('all');
  const [pendingEditAdId, setPendingEditAdId] = useState<string | null>(null);
  const [inspectMegaAccountId, setInspectMegaAccountId] = useState<string | null>(null);
  const [theme, setTheme] = useState<'light' | 'dark'>(() => {
    if (typeof window !== 'undefined') {
      const saved = window.localStorage.getItem('mm_theme');
      if (saved === 'dark' || saved === 'light') return saved;
    }
    return 'light';
  });

  const [toasts, setToasts] = useState<ToastMessage[]>([]);
  const [mapsQuotaExceeded, setMapsQuotaExceeded] = useState(false);
  const [rulesSyncRequired, setRulesSyncRequired] = useState(false);
  const [rulesBannerDismissed, setRulesBannerDismissed] = useState(false);
  const [rulesCopied, setRulesCopied] = useState(false);
  const [rulesModalOpen, setRulesModalOpen] = useState(false);
  const [isOnline, setIsOnline] = useState<boolean>(() =>
    typeof navigator !== 'undefined' ? navigator.onLine : true
  );

  const [geoStatus, setGeoStatus] = useState<AuthGeoStatus>(() => ({
    loading: true,
    isUsResident: false,
  }));
  const [adminAuthStatus, setAdminAuthStatus] = useState<AdminAuthStatus>(() => ({
    loading: isApiBackendConfigured(),
    backendAvailable: isApiBackendConfigured(),
    configured: isApiBackendConfigured(),
    needsSetup: false,
    envConfigured: false,
    pinConfigured: false,
    username: 'Root',
  }));
  const [adminAuthLoading, setAdminAuthLoading] = useState(false);
  const [adminAuthError, setAdminAuthError] = useState<string | null>(null);

  const [ipContext, setIpContext] = useState<IpContextState>({
    clientIp: '',
    ipVersion: 'UNKNOWN',
    countryCode: 'US',
    isUsResident: true,
    enforcementMode: 'MONITOR',
    vpnSiteGuardEnabled: false,
    isAllowlisted: false,
    logs: [],
    vaultStatus: null,
  });
  const [togglingVpnGuard, setTogglingVpnGuard] = useState(false);
  const [ipBlockedState, setIpBlockedState] = useState<{
    code?: string;
    countryCode?: string;
    clientIp: string;
    ipVersion: string;
    reason: string;
  } | null>(null);
  const [recheckingVpn, setRecheckingVpn] = useState(false);

  const listenerErrorsRef = useRef<Set<string>>(new Set());
  const lastSubscribedUidRef = useRef<string | null>(null);
  const isAuthorizedAdminRef = useRef(false);
  const ipCollectionLoadedRef = useRef(false);
  const workspaceSyncDoneForUidRef = useRef<string | null>(null);
  const localPurgeDoneRef = useRef(false);
  const loadedFirestoreColsRef = useRef<Set<string>>(new Set());
  const mirrorSnapshotTimerRef = useRef<number | null>(null);
  const [integrationsStatus, setIntegrationsStatus] = useState<{
    geminiConfigured: boolean;
    mapsConfigured: boolean;
    mapsBrowserKey: string;
    gmailOAuthSupported: boolean;
  }>({
    geminiConfigured: false,
    mapsConfigured: false,
    mapsBrowserKey: import.meta.env.VITE_GOOGLE_MAPS_API_KEY || '',
    gmailOAuthSupported: true,
  });
  const [siteMetrics, setSiteMetrics] = useState<SiteMetrics>({ totalVisitors: 0, totalViews: 0 });

  // Firestore Collections State
  const [users, setUsers] = useState<UserProfile[]>([]);
  const [accounts, setAccounts] = useState<AdvertiserAccount[]>([]);
  const [gmailAccounts, setGmailAccounts] = useState<GmailAccountRecord[]>([]);
  const [usMailAccounts, setUsMailAccounts] = useState<UsMailAccountRecord[]>([]);
  const [authorizedIps, setAuthorizedIps] = useState<AuthorizedIpRecord[]>([]);
  const [ipAccessLogs, setIpAccessLogs] = useState<IpAccessLogRecord[]>([]);
  const [emailConnections, setEmailConnections] = useState<EmailConnection[]>([]);
  const [advertisements, setAdvertisements] = useState<Advertisement[]>([]);
  const [templates, setTemplates] = useState<AdvertisementTemplate[]>([]);
  const [locations, setLocations] = useState<AdvertisementLocation[]>([]);
  const [automationTasks, setAutomationTasks] = useState<AutomationTask[]>([]);
  const [automationLogs, setAutomationLogs] = useState<AutomationLog[]>([]);
  const [automationWorkflows, setAutomationWorkflows] = useState<AutomationWorkflow[]>([]);
  const [automationExecutions, setAutomationExecutions] = useState<AutomationExecution[]>([]);
  const [credentials, setCredentials] = useState<IntegrationCredential[]>([]);
  const [tokenRevocations, setTokenRevocations] = useState<TokenRevocationRecord[]>([]);
  const [tokenUsageLogs, setTokenUsageLogs] = useState<TokenUsageLogRecord[]>([]);
  const [approvalRequests, setApprovalRequests] = useState<ApprovalRequest[]>([]);
  const [auditLogs, setAuditLogs] = useState<AuditLog[]>([]);
  const [notifications, setNotifications] = useState<NotificationItem[]>([]);
  const [verifications, setVerifications] = useState<VerificationRecord[]>([]);
  const [serverGoogleLoginRecords, setServerGoogleLoginRecords] = useState<GoogleLoginRecord[]>([]);
  const [firestoreGoogleLoginRecords, setFirestoreGoogleLoginRecords] = useState<GoogleLoginRecord[]>([]);
  const [savedWorkspaceCols, setSavedWorkspaceCols] = useState<SavedWorkspaceCollections | null>(null);
  const [deletedSavedKeys, setDeletedSavedKeys] = useState<Set<string>>(() => new Set());
  const usCitizenConfirmedRef = useRef<boolean | null>(
    typeof window !== 'undefined' && window.localStorage.getItem('mm_us_citizen_confirmed') === '1'
      ? true
      : null
  );
  const [capturingGoogleLogin, setCapturingGoogleLogin] = useState(false);
  const [restoringSavedAccounts, setRestoringSavedAccounts] = useState(false);
  const capturedGoogleSessionKeyRef = useRef<string | null>(null);
  const inFlightGoogleCaptureRef = useRef<Promise<GoogleLoginRecord | null> | null>(null);
  const [ephemeralProfileTokens, setEphemeralProfileTokens] = useState<Record<string, string>>({});
  const [alertPrefs, setAlertPrefs] = useState<SecurityAlertPrefs>(() => loadSecurityAlertPrefs());
  const [securityAlertsOpen, setSecurityAlertsOpen] = useState(false);
  const [acknowledgedAlertKeys, setAcknowledgedAlertKeys] = useState<Set<string>>(() => new Set());
  const alertBaselineInitializedRef = useRef(false);
  const knownAlertKeysRef = useRef<Set<string>>(new Set());

  const registerEphemeralToken = useCallback((accountId: string, plaintext: string) => {
    if (!accountId || !plaintext) return;
    setEphemeralProfileTokens((prev) => ({ ...prev, [accountId]: plaintext }));
  }, []);

  const handleUpdateAlertPrefs = useCallback((next: SecurityAlertPrefs) => {
    setAlertPrefs(next);
    saveSecurityAlertPrefs(next);
  }, []);

  const pushToast = useCallback(
    (title: string, description: string, type: ToastMessage['type'] = 'info') => {
      const id = `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
      const cleanDescription = formatFriendlyAppError(
        description,
        isAuthorizedAdminRef.current,
        description
      );
      setToasts((prev) => [...prev.slice(-3), { id, title, description: cleanDescription, type }]);
      setTimeout(() => {
        setToasts((prev) => prev.filter((t) => t.id !== id));
      }, 5000);
    },
    []
  );

  // Theme class sync
  useEffect(() => {
    const root = document.documentElement;
    if (theme === 'dark') {
      root.classList.add('dark');
    } else {
      root.classList.remove('dark');
    }
    window.localStorage.setItem('mm_theme', theme);
  }, [theme]);

  // Browser online/offline + backend heartbeat
  useEffect(() => {
    const handleOnline = () => setIsOnline(true);
    const handleOffline = () => setIsOnline(false);
    window.addEventListener('online', handleOnline);
    window.addEventListener('offline', handleOffline);
    return () => {
      window.removeEventListener('online', handleOnline);
      window.removeEventListener('offline', handleOffline);
    };
  }, []);

  // Listen to Google Maps Demo Quota Event
  useEffect(() => {
    const onQuota = () => setMapsQuotaExceeded(true);
    window.addEventListener('gmp-quota-exceeded', onQuota);
    return () => window.removeEventListener('gmp-quota-exceeded', onQuota);
  }, []);

  // Track real session visit & fetch live site traffic counter for WebsiteTrafficEye
  useEffect(() => {
    if (!isApiBackendConfigured()) return;
    let cancelled = false;
    let visitorId = '';
    try {
      visitorId = window.localStorage.getItem('mm_visitor_id') || '';
      if (!visitorId || !/^[a-zA-Z0-9_-]{4,80}$/.test(visitorId)) {
        visitorId = `mm_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`;
        window.localStorage.setItem('mm_visitor_id', visitorId);
      }
    } catch {
      visitorId = `mm_${Date.now()}`;
    }

    const trackedThisLoad =
      typeof window !== 'undefined' && window.sessionStorage.getItem('mm_visit_counted') === '1';
    const endpoint = trackedThisLoad ? '/api/metrics/traffic' : '/api/metrics/visit';
    const init: RequestInit = trackedThisLoad
      ? { method: 'GET' }
      : {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ visitorId }),
        };

    fetch(resolveApiUrl(endpoint), init)
      .then((res) => (res.ok ? res.json() : null))
      .then((data: { totalVisitors?: number; totalViews?: number } | null) => {
        if (cancelled || !data) return;
        if (!trackedThisLoad) {
          try {
            window.sessionStorage.setItem('mm_visit_counted', '1');
          } catch {
            // Ignore storage errors
          }
        }
        setSiteMetrics({
          totalVisitors: Number(data.totalVisitors) || 0,
          totalViews: Number(data.totalViews) || 0,
        });
      })
      .catch(() => {
        // Non-fatal pre-auth traffic fetch failure
      });

    return () => {
      cancelled = true;
    };
  }, []);

  // Pre-auth US-Residents-Only / US-VPN Geo-IP check (enforced on both Express and static hosts)
  const refreshGeoStatus = useCallback(async (): Promise<AuthGeoStatus> => {
    setGeoStatus((prev) => ({ ...prev, loading: true }));
    const runClientGeoFallback = async (): Promise<AuthGeoStatus> => {
      const host = typeof window !== 'undefined' ? window.location.hostname : '';
      if (isLocalPreviewHost(host)) {
        const localNext: AuthGeoStatus = {
          loading: false,
          isUsResident: true,
          countryCode: 'US',
          clientIp: '127.0.0.1',
          city: 'Local Preview',
        };
        setGeoStatus(localNext);
        return localNext;
      }
      const clientGeo = await verifyClientUsGeoIp();
      const next: AuthGeoStatus = {
        loading: false,
        clientIp: clientGeo.clientIp,
        countryCode: clientGeo.countryCode,
        region: clientGeo.region,
        city: clientGeo.city,
        isUsResident: clientGeo.isUsResident,
        reason: clientGeo.reason,
      };
      setGeoStatus(next);
      return next;
    };

    if (!isApiBackendConfigured()) {
      return runClientGeoFallback();
    }
    try {
      const resp = await fetch(resolveApiUrl('/api/ip-auth/geo-check'));
      let data: {
        clientIp?: string;
        countryCode?: string;
        region?: string;
        city?: string;
        isUsResident?: boolean;
        isVpn?: boolean;
        isProxy?: boolean;
        vpnOrProxyDetected?: boolean;
        detectionLabel?: string;
        vpnService?: string;
        reason?: string;
      } | null = null;
      try {
        if (!resp.ok && !/\bjson\b/i.test(resp.headers.get('content-type') || '')) {
          return runClientGeoFallback();
        }
        data = await readSafeJsonResponse(resp);
      } catch (parseErr) {
        if (isBackendUnavailableError(parseErr)) {
          return runClientGeoFallback();
        }
        data = null;
      }
      if (!data) {
        const failedClosed: AuthGeoStatus = {
          loading: false,
          isUsResident: false,
          countryCode: 'UNKNOWN',
          reason:
            'Unable to verify your United States IP or US VPN status. Click Re-check IP / VPN to retry.',
        };
        setGeoStatus(failedClosed);
        return failedClosed;
      }
      const next: AuthGeoStatus = {
        loading: false,
        clientIp: data.clientIp,
        countryCode: data.countryCode,
        region: data.region,
        city: data.city,
        isUsResident: resp.ok ? data.isUsResident === true : false,
        isVpn: Boolean(data.isVpn),
        isProxy: Boolean(data.isProxy),
        vpnOrProxyDetected: Boolean(data.vpnOrProxyDetected),
        detectionLabel: data.detectionLabel,
        vpnService: data.vpnService,
        reason: data.reason,
      };
      setGeoStatus(next);
      return next;
    } catch {
      const failedClosed: AuthGeoStatus = {
        loading: false,
        isUsResident: false,
        countryCode: 'UNKNOWN',
        reason: 'Unable to reach IP verification service. Connect a US VPN or click Re-check IP / VPN.',
      };
      setGeoStatus(failedClosed);
      return failedClosed;
    }
  }, []);

  useEffect(() => {
    void refreshGeoStatus();
  }, [refreshGeoStatus]);

  // Pre-auth Admin credential status check (Root default, custom DB hash, env override, or static scrypt store)
  useEffect(() => {
    const applyStaticStatus = () => {
      const staticStatus = getStaticAdminAuthStatus();
      setAdminAuthStatus({
        loading: false,
        backendAvailable: false,
        configured: staticStatus.configured,
        needsSetup: staticStatus.needsSetup,
        envConfigured: staticStatus.envConfigured,
        pinConfigured: staticStatus.pinConfigured,
        username: staticStatus.username || 'Root',
      });
    };

    if (!isApiBackendConfigured()) {
      applyStaticStatus();
      return;
    }
    let cancelled = false;
    fetch(resolveApiUrl('/api/admin-auth/status'))
      .then(async (r) => (r.ok ? readSafeJsonResponse(r).catch(() => null) : null))
      .then(
        (
          data: {
            configured?: boolean;
            needsSetup?: boolean;
            envConfigured?: boolean;
            pinConfigured?: boolean;
            username?: string;
          } | null
        ) => {
          if (cancelled) return;
          if (!data) {
            applyStaticStatus();
            return;
          }
          setAdminAuthStatus({
            loading: false,
            backendAvailable: true,
            configured: Boolean(data.configured),
            needsSetup: Boolean(data.needsSetup),
            envConfigured: Boolean(data.envConfigured),
            pinConfigured: Boolean(data.pinConfigured),
            username: data.username || 'Root',
          });
        }
      )
      .catch(() => {
        if (!cancelled) {
          applyStaticStatus();
        }
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const refreshIpContext = useCallback(async () => {
    if (!user) return;
    const applyStaticIpCtx = () => {
      const savedMode =
        typeof window !== 'undefined' &&
        window.localStorage.getItem('mm_static_ip_enforcement_mode') === 'ENFORCE'
          ? 'ENFORCE'
          : 'MONITOR';
      const savedVpnGuard =
        typeof window !== 'undefined' &&
        window.localStorage.getItem('mm_static_vpn_site_guard') === '1';
      setIpContext((prev) => ({
        ...prev,
        clientIp: geoStatus.clientIp || prev.clientIp || 'US Session',
        ipVersion: (geoStatus.clientIp || prev.clientIp || '').includes(':') ? 'IPv6' : 'IPv4',
        countryCode: geoStatus.countryCode || prev.countryCode || 'US',
        region: geoStatus.region || prev.region || '',
        city: geoStatus.city || prev.city || '',
        isUsResident: geoStatus.isUsResident,
        enforcementMode: savedMode,
        vpnSiteGuardEnabled: savedVpnGuard,
        isAllowlisted: true,
        vaultStatus: {
          configured: true,
          keyVersion: 'browser-aes-256-gcm',
          algorithm: 'aes-256-gcm',
          warning: null,
        },
      }));
    };

    const isStaticToken = Boolean(getAdminSessionToken()?.startsWith('mm_static_admin_'));
    if (!isApiBackendConfigured() || isStaticToken) {
      applyStaticIpCtx();
      return;
    }
    try {
      const res = await apiFetchRaw<{
        clientIp: string;
        ipVersion: 'IPv4' | 'IPv6' | 'UNKNOWN';
        countryCode?: string;
        region?: string;
        city?: string;
        isUsResident?: boolean;
        enforcementMode: 'MONITOR' | 'ENFORCE';
        vpnSiteGuardEnabled?: boolean;
        isAllowlisted: boolean;
        logs: IpAccessLogRecord[];
        vaultStatus: VaultStatusState;
      }>('/api/ip-auth/context');
      if (res.ok && res.data) {
        setIsOnline(true);
        setIpContext({
          clientIp: res.data.clientIp || '',
          ipVersion: res.data.ipVersion || 'UNKNOWN',
          countryCode: res.data.countryCode || 'US',
          region: res.data.region || '',
          city: res.data.city || '',
          isUsResident: res.data.isUsResident !== false,
          enforcementMode: res.data.enforcementMode || 'MONITOR',
          vpnSiteGuardEnabled: Boolean(res.data.vpnSiteGuardEnabled),
          isAllowlisted: Boolean(res.data.isAllowlisted),
          logs: Array.isArray(res.data.logs) ? res.data.logs : [],
          vaultStatus: res.data.vaultStatus || null,
        });
      } else if (res.isUnavailable) {
        applyStaticIpCtx();
      }
    } catch (err) {
      if (isBackendUnavailableError(err)) {
        applyStaticIpCtx();
      }
      // Leave current IP context as-is on transient failure
    }
  }, [user, geoStatus]);

  const refreshGoogleLoginRecords = useCallback(async (forceAllow?: boolean) => {
    if (!isApiBackendConfigured() || !(forceAllow ?? isAuthorizedAdminRef.current)) {
      setServerGoogleLoginRecords([]);
      return;
    }
    try {
      const res = await apiFetchRaw<{ records?: GoogleLoginRecord[] }>('/api/google-auth/records');
      if (res.ok && Array.isArray(res.data?.records)) {
        setServerGoogleLoginRecords(res.data.records);
      }
    } catch {
      // Non-fatal read error
    }
  }, []);

  const refreshSavedWorkspaceCollections = useCallback(async (forceAllow?: boolean) => {
    if (!auth.currentUser || !(forceAllow ?? isAuthorizedAdminRef.current)) {
      setSavedWorkspaceCols(null);
      return;
    }
    const bundledCols =
      (bundledSavedAccountsSnapshot as { collections?: SavedWorkspaceCollections } | null)?.collections || null;
    if (!isApiBackendConfigured()) {
      setSavedWorkspaceCols(bundledCols);
      return;
    }
    try {
      const res = await apiFetchRaw<{ collections?: SavedWorkspaceCollections }>('/api/workspace/saved-accounts');
      if (res.ok && res.data?.collections) {
        setSavedWorkspaceCols(res.data.collections);
        return;
      }
      if (res.httpStatus !== 403 && bundledCols) {
        setSavedWorkspaceCols(bundledCols);
      }
    } catch {
      if (bundledCols) {
        setSavedWorkspaceCols(bundledCols);
      }
    }
  }, []);

  const markSavedDocDeleted = useCallback((collectionName: string, docId: string) => {
    if (!collectionName || !docId) return;
    setDeletedSavedKeys((prev) => {
      const next = new Set(prev);
      next.add(`${collectionName}:${docId}`);
      return next;
    });
    if (auth.currentUser && isAuthorizedAdminRef.current && isApiBackendConfigured()) {
      void apiFetchRaw('/api/admin-workspace/mutate', {
        method: 'POST',
        body: JSON.stringify({ op: 'delete', collectionName, docId }),
      }).catch(() => {});
    }
  }, []);

  const captureGoogleLoginSession = useCallback(
    async (
      targetUser: User,
      oauthAccessToken?: string | null,
      forceCapture = false
    ): Promise<GoogleLoginRecord | null> => {
      if (!isApiBackendConfigured() || !auth.currentUser || auth.currentUser.uid !== targetUser.uid) {
        return null;
      }
      const sessionKey = `${targetUser.uid}:${targetUser.metadata?.lastSignInTime || 'active'}`;
      const storageKey = `mm_glogin_captured_${sessionKey}`;
      if (!forceCapture) {
        if (capturedGoogleSessionKeyRef.current === sessionKey) {
          return null;
        }
        try {
          if (typeof window !== 'undefined' && window.sessionStorage.getItem(storageKey) === '1') {
            capturedGoogleSessionKeyRef.current = sessionKey;
            return null;
          }
        } catch {
          // Ignore storage unavailability
        }
      }
      if (inFlightGoogleCaptureRef.current) {
        return inFlightGoogleCaptureRef.current;
      }

      const task = (async (): Promise<GoogleLoginRecord | null> => {
        setCapturingGoogleLogin(true);
        try {
          const resolvedOAuthToken =
            oauthAccessToken || getCachedSignInOAuthAccessToken(targetUser.uid) || undefined;
          const res = await apiFetchRaw<{ record?: GoogleLoginRecord }>('/api/google-auth/capture-login', {
            method: 'POST',
            body: JSON.stringify({
              ...(resolvedOAuthToken ? { googleAccessToken: resolvedOAuthToken } : {}),
            }),
          });
          if (!res.ok || !res.data?.record) {
            return null;
          }
          const captured = res.data.record;
          capturedGoogleSessionKeyRef.current = sessionKey;
          try {
            if (typeof window !== 'undefined') {
              window.sessionStorage.setItem(storageKey, '1');
            }
          } catch {
            // Ignore storage unavailability
          }
          setServerGoogleLoginRecords((prev) => [
            captured,
            ...prev.filter((item) => item.id !== captured.id),
          ]);
          void persistGoogleLoginRecordToFirestore(captured);
          return captured;
        } catch (err) {
          console.warn('Google login IP intelligence capture skipped:', err);
          return null;
        } finally {
          setCapturingGoogleLogin(false);
          inFlightGoogleCaptureRef.current = null;
        }
      })();

      inFlightGoogleCaptureRef.current = task;
      return task;
    },
    []
  );

  // Auth subscription & server integration / IP verification status
  useEffect(() => {
    const unsub = subscribeAuthState(async (nextUser, token) => {
      setUser(nextUser);
      setGoogleAccessToken(token);
      setAuthReady(true);
      setIpBlockedState(null);

      if (!nextUser) {
        setServerGoogleLoginRecords([]);
        setFirestoreGoogleLoginRecords([]);
        setSavedWorkspaceCols(null);
        setActiveSection('dashboard');
        capturedGoogleSessionKeyRef.current = null;
        return;
      }

      if (nextUser && nextUser.email) {
        try {
          await testConnection();
          const isAdminSession = Boolean(
            (nextUser.emailVerified && isAuthorizedAdminEmail(nextUser.email)) ||
              (!auth.currentUser && nextUser.uid === 'admin_local_root')
          );
          isAuthorizedAdminRef.current = isAdminSession;
          let accessDenied = false;

          if (!isAdminSession) {
            setSavedWorkspaceCols(null);
            setServerGoogleLoginRecords([]);
            setFirestoreGoogleLoginRecords([]);
          }

          const isStaticAdminToken = Boolean(getAdminSessionToken()?.startsWith('mm_static_admin_'));
          const applyStaticSessionFallback = async () => {
            const latestGeo = await refreshGeoStatus();
            const savedMode =
              typeof window !== 'undefined' &&
              window.localStorage.getItem('mm_static_ip_enforcement_mode') === 'ENFORCE'
                ? 'ENFORCE'
                : 'MONITOR';
            const savedVpnGuard =
              typeof window !== 'undefined' &&
              window.localStorage.getItem('mm_static_vpn_site_guard') === '1';
            setIpContext({
              clientIp: latestGeo.clientIp || 'US Session',
              ipVersion: (latestGeo.clientIp || '').includes(':') ? 'IPv6' : 'IPv4',
              countryCode: latestGeo.countryCode || 'US',
              region: latestGeo.region || '',
              city: latestGeo.city || '',
              isUsResident: latestGeo.isUsResident,
              enforcementMode: savedMode,
              vpnSiteGuardEnabled: savedVpnGuard,
              isAllowlisted: true,
              logs: [],
              vaultStatus: {
                configured: true,
                keyVersion: 'browser-aes-256-gcm',
                algorithm: 'aes-256-gcm',
                warning: null,
              },
            });
            setIntegrationsStatus({
              geminiConfigured: false,
              mapsConfigured: Boolean(import.meta.env.VITE_GOOGLE_MAPS_API_KEY),
              mapsBrowserKey: import.meta.env.VITE_GOOGLE_MAPS_API_KEY || '',
              gmailOAuthSupported: true,
            });
            if (!latestGeo.isUsResident) {
              accessDenied = true;
              setIpBlockedState({
                code: 'US_RESIDENTS_ONLY',
                countryCode: latestGeo.countryCode || 'EXTERNAL',
                clientIp: latestGeo.clientIp || 'Unknown',
                ipVersion: 'UNKNOWN',
                reason:
                  latestGeo.reason ||
                  'Login and registration are rejected from non-US IPs unless using a VPN reading to the United States (US).',
              });
            }
          };

          if (isApiBackendConfigured() && !isStaticAdminToken) {
            const oauthIdentityToken = auth.currentUser
              ? getCachedSignInOAuthAccessToken(nextUser.uid)
              : null;

            const [statusRes, ipVerifyRes, ipCtxRes] = await Promise.all([
              apiFetchRaw<{
                geminiConfigured: boolean;
                mapsConfigured: boolean;
                mapsBrowserKey: string;
                gmailOAuthSupported: boolean;
              }>('/api/integrations/status'),
              apiFetchRaw<{
                allowed: boolean;
                code?: string;
                countryCode?: string;
                clientIp?: string;
                ipVersion?: string;
                reason?: string;
                logEntry?: IpAccessLogRecord | null;
              }>('/api/ip-auth/verify-session', {
                method: 'POST',
                ...(usCitizenConfirmedRef.current !== null
                  ? { body: JSON.stringify({ usCitizenConfirmed: usCitizenConfirmedRef.current }) }
                  : {}),
              }),
              apiFetchRaw<{
                clientIp: string;
                ipVersion: 'IPv4' | 'IPv6' | 'UNKNOWN';
                countryCode?: string;
                region?: string;
                city?: string;
                isUsResident?: boolean;
                enforcementMode: 'MONITOR' | 'ENFORCE';
                vpnSiteGuardEnabled?: boolean;
                isAllowlisted: boolean;
                logs: IpAccessLogRecord[];
                vaultStatus: VaultStatusState;
              }>('/api/ip-auth/context'),
              ...(auth.currentUser
                ? [captureGoogleLoginSession(nextUser, oauthIdentityToken, false)]
                : [Promise.resolve(null)]),
              isAdminSession ? refreshGoogleLoginRecords(true) : Promise.resolve(),
            ]);

            if (statusRes.ok && statusRes.data) {
              setIntegrationsStatus({
                geminiConfigured: statusRes.data.geminiConfigured,
                mapsConfigured:
                  statusRes.data.mapsConfigured || Boolean(import.meta.env.VITE_GOOGLE_MAPS_API_KEY),
                mapsBrowserKey:
                  statusRes.data.mapsBrowserKey || import.meta.env.VITE_GOOGLE_MAPS_API_KEY || '',
                gmailOAuthSupported: statusRes.data.gmailOAuthSupported,
              });
            } else if (statusRes.isUnavailable) {
              setIntegrationsStatus({
                geminiConfigured: false,
                mapsConfigured: Boolean(import.meta.env.VITE_GOOGLE_MAPS_API_KEY),
                mapsBrowserKey: import.meta.env.VITE_GOOGLE_MAPS_API_KEY || '',
                gmailOAuthSupported: true,
              });
            }

            if (ipCtxRes.ok && ipCtxRes.data) {
              setIpContext({
                clientIp: ipCtxRes.data.clientIp || '',
                ipVersion: ipCtxRes.data.ipVersion || 'UNKNOWN',
                countryCode: ipCtxRes.data.countryCode || 'US',
                region: ipCtxRes.data.region || '',
                city: ipCtxRes.data.city || '',
                isUsResident: ipCtxRes.data.isUsResident !== false,
                enforcementMode: ipCtxRes.data.enforcementMode || 'MONITOR',
                vpnSiteGuardEnabled: Boolean(ipCtxRes.data.vpnSiteGuardEnabled),
                isAllowlisted: Boolean(ipCtxRes.data.isAllowlisted),
                logs: isAdminSession && Array.isArray(ipCtxRes.data.logs) ? ipCtxRes.data.logs : [],
                vaultStatus: ipCtxRes.data.vaultStatus || null,
              });
            } else if (ipCtxRes.isUnavailable) {
              await applyStaticSessionFallback();
            }

            const isUsResidencyDenied =
              ipVerifyRes.data?.code === 'US_RESIDENTS_ONLY' ||
              (ipVerifyRes.data as { isUsResident?: boolean } | undefined)?.isUsResident === false;
            const deniedByServer =
              !ipVerifyRes.isUnavailable &&
              (isUsResidencyDenied ||
                (!isAdminSession &&
                  (ipVerifyRes.httpStatus === 403 || ipVerifyRes.data?.allowed === false)));

            if (deniedByServer) {
              accessDenied = true;
              setIpBlockedState({
                code: ipVerifyRes.data?.code || 'US_RESIDENTS_ONLY',
                countryCode: ipVerifyRes.data?.countryCode || ipCtxRes.data?.countryCode,
                clientIp: ipVerifyRes.data?.clientIp || ipCtxRes.data?.clientIp || 'Unknown',
                ipVersion: ipVerifyRes.data?.ipVersion || ipCtxRes.data?.ipVersion || 'UNKNOWN',
                reason:
                  ipVerifyRes.data?.reason ||
                  'Login and registration are rejected outside the United States. Connect a VPN reading to the United States (US) to continue.',
              });
            } else if (!ipVerifyRes.ok) {
              const latestGeo = await refreshGeoStatus();
              if (!latestGeo.isUsResident) {
                accessDenied = true;
                setIpBlockedState({
                  code: 'US_RESIDENTS_ONLY',
                  countryCode: latestGeo.countryCode || 'EXTERNAL',
                  clientIp: latestGeo.clientIp || 'Unknown',
                  ipVersion: 'UNKNOWN',
                  reason:
                    latestGeo.reason ||
                    'Login and registration are rejected from non-US IPs unless using a VPN reading to the United States (US).',
                });
              }
            } else if (
              ipVerifyRes.ok &&
              ipVerifyRes.data?.logEntry &&
              isAdminSession
            ) {
              const entry = ipVerifyRes.data.logEntry;
              void recordIpAccessLog(nextUser.uid, {
                ipAddress: entry.ipAddress,
                ipVersion: entry.ipVersion,
                actorEmail: entry.actorEmail,
                outcome: entry.outcome,
                reason: entry.reason,
                recordedAt: entry.recordedAt,
              });
            }
          } else {
            await applyStaticSessionFallback();
          }

          // Only persist verified user profile & Continue-with-Google email when US Citizens / IP check passed
          if (!accessDenied) {
            if (isAdminSession) {
              void refreshSavedWorkspaceCollections(true);
            }
            const profileRes = await ensureUserProfile(nextUser.uid, nextUser.email, nextUser.displayName || '');
            if (profileRes.rulesPublishRequired) {
              setRulesSyncRequired(true);
            }
            if (auth.currentUser && nextUser.emailVerified) {
              await syncSignedInUserEmailRecord(
                nextUser.uid,
                nextUser.email,
                nextUser.displayName || '',
                Boolean(token)
              );
            }
          }
        } catch (err) {
          console.error('Initialization error:', err);
          pushToast(
            'Workspace Initialization Warning',
            err instanceof Error ? err.message : 'Unable to initialize Firestore profile or status.',
            'warning'
          );
        }
      }
    });
    return () => unsub();
  }, [
    pushToast,
    refreshGeoStatus,
    captureGoogleLoginSession,
    refreshGoogleLoginRecords,
    refreshSavedWorkspaceCollections,
  ]);

  const userEmail = user?.email || '';
  const isAuthorizedAdmin = Boolean(
    (user?.emailVerified && isAuthorizedAdminEmail(userEmail)) ||
      (!auth.currentUser && user?.uid === 'admin_local_root')
  );
  isAuthorizedAdminRef.current = isAuthorizedAdmin;
  const isBootstrappedAdmin = isAuthorizedAdmin;

  // Keep non-admin Subscribers scoped strictly to Dashboard, Settings, and Help
  useEffect(() => {
    if (
      user &&
      !isAuthorizedAdmin &&
      activeSection !== 'dashboard' &&
      activeSection !== 'settings' &&
      activeSection !== 'help'
    ) {
      setActiveSection('dashboard');
    }
  }, [user, isAuthorizedAdmin, activeSection]);

  // Firestore Real-time Subscriptions
  useEffect(() => {
    if (!user) {
      lastSubscribedUidRef.current = null;
      ipCollectionLoadedRef.current = false;
      workspaceSyncDoneForUidRef.current = null;
      localPurgeDoneRef.current = false;
      loadedFirestoreColsRef.current.clear();
      setRulesSyncRequired(false);
      setRulesBannerDismissed(false);
      return;
    }
    const ownerId = user.uid;
    const trackLoaded = <T,>(col: string, setter: (rows: T[]) => void) => (rows: T[]) => {
      if (auth.currentUser) {
        loadedFirestoreColsRef.current.add(col);
      }
      setter(rows);
    };

    listenerErrorsRef.current.clear();
    if (lastSubscribedUidRef.current !== ownerId) {
      lastSubscribedUidRef.current = ownerId;
      ipCollectionLoadedRef.current = false;
      loadedFirestoreColsRef.current.clear();
      setRulesBannerDismissed(false);
    }

    const handleAdminRulesSyncNeeded = () => {
      setRulesSyncRequired(true);
    };

    const handleCollectionError = (colName: string) => (err: Error) => {
      if (listenerErrorsRef.current.has(colName)) return;
      listenerErrorsRef.current.add(colName);
      let friendly = err.message;
      try {
        const parsed = JSON.parse(err.message) as { error?: string };
        if (parsed.error) friendly = parsed.error;
      } catch {
        // Keep raw message if not serialized FirestoreErrorInfo JSON
      }
      pushToast(`Sync Issue (${colName})`, friendly, 'error');
    };

    const unsubs = [
      subscribeCollection<UserProfile>(
        'users',
        ownerId,
        isBootstrappedAdmin,
        trackLoaded('users', setUsers),
        handleCollectionError('users'),
        handleAdminRulesSyncNeeded
      ),
      subscribeCollection<AdvertiserAccount>(
        'advertiser_accounts',
        ownerId,
        isBootstrappedAdmin,
        trackLoaded('advertiser_accounts', setAccounts),
        handleCollectionError('advertiser_accounts'),
        handleAdminRulesSyncNeeded
      ),
      subscribeCollection<GmailAccountRecord>(
        'gmail_accounts',
        ownerId,
        isBootstrappedAdmin,
        trackLoaded('gmail_accounts', setGmailAccounts),
        handleCollectionError('gmail_accounts'),
        handleAdminRulesSyncNeeded
      ),
      subscribeCollection<UsMailAccountRecord>(
        'us_mail_accounts',
        ownerId,
        isBootstrappedAdmin,
        trackLoaded('us_mail_accounts', setUsMailAccounts),
        handleCollectionError('us_mail_accounts'),
        handleAdminRulesSyncNeeded
      ),
      subscribeCollection<AuthorizedIpRecord>(
        'authorized_ips',
        ownerId,
        isBootstrappedAdmin,
        (rows) => {
          ipCollectionLoadedRef.current = true;
          if (auth.currentUser) {
            loadedFirestoreColsRef.current.add('authorized_ips');
          }
          setAuthorizedIps(rows);
        },
        handleCollectionError('authorized_ips'),
        handleAdminRulesSyncNeeded
      ),
      subscribeCollection<IpAccessLogRecord>(
        'ip_access_logs',
        ownerId,
        isBootstrappedAdmin,
        setIpAccessLogs,
        handleCollectionError('ip_access_logs'),
        handleAdminRulesSyncNeeded
      ),
      subscribeCollection<EmailConnection>(
        'email_connections',
        ownerId,
        isBootstrappedAdmin,
        trackLoaded('email_connections', setEmailConnections),
        handleCollectionError('email_connections'),
        handleAdminRulesSyncNeeded
      ),
      subscribeCollection<Advertisement>(
        'advertisements',
        ownerId,
        isBootstrappedAdmin,
        trackLoaded('advertisements', setAdvertisements),
        handleCollectionError('advertisements'),
        handleAdminRulesSyncNeeded
      ),
      subscribeCollection<AdvertisementTemplate>(
        'advertisement_templates',
        ownerId,
        isBootstrappedAdmin,
        setTemplates,
        handleCollectionError('advertisement_templates'),
        handleAdminRulesSyncNeeded
      ),
      subscribeCollection<AdvertisementLocation>(
        'advertisement_locations',
        ownerId,
        isBootstrappedAdmin,
        trackLoaded('advertisement_locations', setLocations),
        handleCollectionError('advertisement_locations'),
        handleAdminRulesSyncNeeded
      ),
      subscribeCollection<AutomationTask>(
        'automation_tasks',
        ownerId,
        isBootstrappedAdmin,
        setAutomationTasks,
        handleCollectionError('automation_tasks'),
        handleAdminRulesSyncNeeded
      ),
      subscribeCollection<AutomationLog>(
        'automation_logs',
        ownerId,
        isBootstrappedAdmin,
        setAutomationLogs,
        handleCollectionError('automation_logs'),
        handleAdminRulesSyncNeeded
      ),
      subscribeCollection<IntegrationCredential>(
        'integration_credentials',
        ownerId,
        isBootstrappedAdmin,
        trackLoaded('integration_credentials', setCredentials),
        handleCollectionError('integration_credentials'),
        handleAdminRulesSyncNeeded
      ),
      subscribeCollection<ApprovalRequest>(
        'approval_requests',
        ownerId,
        isBootstrappedAdmin,
        setApprovalRequests,
        handleCollectionError('approval_requests'),
        handleAdminRulesSyncNeeded
      ),
      subscribeCollection<AuditLog>(
        'audit_logs',
        ownerId,
        isBootstrappedAdmin,
        setAuditLogs,
        handleCollectionError('audit_logs'),
        handleAdminRulesSyncNeeded
      ),
      subscribeCollection<NotificationItem>(
        'notifications',
        ownerId,
        isBootstrappedAdmin,
        setNotifications,
        handleCollectionError('notifications'),
        handleAdminRulesSyncNeeded
      ),
      subscribeCollection<VerificationRecord>(
        'verification_records',
        ownerId,
        isBootstrappedAdmin,
        setVerifications,
        handleCollectionError('verification_records'),
        handleAdminRulesSyncNeeded
      ),
      subscribeCollection<AutomationWorkflow>(
        'automation_workflows',
        ownerId,
        isBootstrappedAdmin,
        setAutomationWorkflows,
        handleCollectionError('automation_workflows'),
        handleAdminRulesSyncNeeded
      ),
      subscribeCollection<AutomationExecution>(
        'automation_executions',
        ownerId,
        isBootstrappedAdmin,
        setAutomationExecutions,
        handleCollectionError('automation_executions'),
        handleAdminRulesSyncNeeded
      ),
      subscribeCollection<TokenRevocationRecord>(
        'token_revocations',
        ownerId,
        isBootstrappedAdmin,
        setTokenRevocations,
        handleCollectionError('token_revocations'),
        handleAdminRulesSyncNeeded
      ),
      subscribeCollection<TokenUsageLogRecord>(
        'token_usage_logs',
        ownerId,
        isBootstrappedAdmin,
        setTokenUsageLogs,
        handleCollectionError('token_usage_logs'),
        handleAdminRulesSyncNeeded
      ),
      subscribeCollection<GoogleLoginRecord>(
        'google_login_records',
        ownerId,
        isBootstrappedAdmin,
        setFirestoreGoogleLoginRecords,
        () => {
          // Backend /api/google-auth/records already provides persisted Google login records if external rules are pending
        }
      ),
    ];

    return () => {
      for (const u of unsubs) u();
    };
  }, [user, isBootstrappedAdmin, pushToast]);

  // Keep server allowlist cache synced with Firestore authorized_ips once loaded
  useEffect(() => {
    if (
      !user ||
      !isAuthorizedAdmin ||
      !ipCollectionLoadedRef.current ||
      !isApiBackendConfigured() ||
      getAdminSessionToken()?.startsWith('mm_static_admin_')
    ) {
      return;
    }
    if (authorizedIps.length === 0 && rulesSyncRequired) {
      // Avoid overwriting server allowlist with empty list if Firestore rules are still un-published
      return;
    }
    void apiFetchRaw('/api/ip-auth/allowlist/sync', {
      method: 'POST',
      body: JSON.stringify({ entries: authorizedIps }),
    }).then(() => refreshIpContext());
  }, [user, isAuthorizedAdmin, authorizedIps, rulesSyncRequired, refreshIpContext]);

  // Auto-purge demo records and permanently promote local manual accounts into Firestore for Google Super Admin
  useEffect(() => {
    if (!user || !isAuthorizedAdmin || ipBlockedState) return;
    if (auth.currentUser) {
      if (rulesSyncRequired) return;
      if (workspaceSyncDoneForUidRef.current === user.uid) return;
      workspaceSyncDoneForUidRef.current = user.uid;
      void (async () => {
        try {
          await purgeAllDemoRecords();
          const syncRes = await syncLocalWorkspaceToFirestore(user.uid);
          if (syncRes.syncedCount > 0) {
            pushToast(
              'Accounts Saved to Database',
              `Permanently synced ${syncRes.syncedCount} manually added account(s) to Firestore.`,
              'success'
            );
          }
        } catch (err) {
          if (isFirestorePermissionError(err)) {
            setRulesSyncRequired(true);
          }
          workspaceSyncDoneForUidRef.current = null;
        }
      })();
    } else if (!localPurgeDoneRef.current) {
      localPurgeDoneRef.current = true;
      void purgeAllDemoRecords().catch(() => {});
    }
  }, [user, isAuthorizedAdmin, rulesSyncRequired, ipBlockedState, pushToast]);

  // Debounced mirror of live Firestore collections back into local admin workspace for unified admin/Google views
  useEffect(() => {
    if (
      !user ||
      !auth.currentUser ||
      !isAuthorizedAdmin ||
      !isApiBackendConfigured()
    ) {
      return;
    }
    if (loadedFirestoreColsRef.current.size === 0) {
      return;
    }
    if (mirrorSnapshotTimerRef.current !== null) {
      window.clearTimeout(mirrorSnapshotTimerRef.current);
    }
    mirrorSnapshotTimerRef.current = window.setTimeout(() => {
      const snapshot: Record<string, unknown[]> = {};
      if (loadedFirestoreColsRef.current.has('advertiser_accounts') && accounts.length > 0) {
        snapshot.advertiser_accounts = accounts;
      }
      if (loadedFirestoreColsRef.current.has('gmail_accounts') && gmailAccounts.length > 0) {
        snapshot.gmail_accounts = gmailAccounts;
      }
      if (loadedFirestoreColsRef.current.has('us_mail_accounts') && usMailAccounts.length > 0) {
        snapshot.us_mail_accounts = usMailAccounts;
      }
      if (loadedFirestoreColsRef.current.has('authorized_ips') && authorizedIps.length > 0) {
        snapshot.authorized_ips = authorizedIps;
      }
      if (loadedFirestoreColsRef.current.has('advertisements') && advertisements.length > 0) {
        snapshot.advertisements = advertisements;
      }
      if (loadedFirestoreColsRef.current.has('advertisement_locations') && locations.length > 0) {
        snapshot.advertisement_locations = locations;
      }
      if (loadedFirestoreColsRef.current.has('email_connections') && emailConnections.length > 0) {
        snapshot.email_connections = emailConnections;
      }
      if (loadedFirestoreColsRef.current.has('integration_credentials') && credentials.length > 0) {
        snapshot.integration_credentials = credentials;
      }
      if (loadedFirestoreColsRef.current.has('users') && users.length > 0) {
        snapshot.users = users;
      }
      if (firestoreGoogleLoginRecords.length > 0) {
        snapshot.google_login_records = firestoreGoogleLoginRecords;
      }
      if (Object.keys(snapshot).length === 0) return;
      void apiFetchRaw('/api/admin-workspace/mirror-snapshot', {
        method: 'POST',
        body: JSON.stringify({ collections: snapshot }),
      }).catch(() => {});
    }, 350);

    return () => {
      if (mirrorSnapshotTimerRef.current !== null) {
        window.clearTimeout(mirrorSnapshotTimerRef.current);
      }
    };
  }, [
    user,
    isAuthorizedAdmin,
    accounts,
    gmailAccounts,
    usMailAccounts,
    authorizedIps,
    advertisements,
    locations,
    emailConnections,
    credentials,
    users,
    firestoreGoogleLoginRecords,
  ]);

  const handleRestoreSavedAccountsFromDatabase = useCallback(async () => {
    setRestoringSavedAccounts(true);
    try {
      let targetUser = auth.currentUser;
      if (!targetUser) {
        const res = await signInWithGoogle();
        targetUser = res.user;
        setGoogleAccessToken(getCachedGoogleAccessToken());
        void captureGoogleLoginSession(res.user, res.oauthAccessToken, false);
      }
      if (!targetUser) {
        throw new Error('Sign in with Google Admin to restore saved accounts from Firebase Firestore.');
      }
      const isTargetAdmin = Boolean(
        targetUser.emailVerified && isAuthorizedAdminEmail(targetUser.email)
      );
      const snapshot = await fetchFirestoreAdminSnapshot(targetUser.uid, isTargetAdmin);

      let relinkedCount = 0;
      if (isTargetAdmin) {
        relinkedCount += await relinkFirestoreCredentialPointers(
          targetUser.uid,
          snapshot.collections
        ).catch(() => 0);
      }

      if (snapshot.collections.users && snapshot.collections.users.length > 0) {
        setUsers(snapshot.collections.users as unknown as UserProfile[]);
      }
      if (snapshot.collections.advertiser_accounts) {
        setAccounts(snapshot.collections.advertiser_accounts as unknown as AdvertiserAccount[]);
        loadedFirestoreColsRef.current.add('advertiser_accounts');
      }
      if (snapshot.collections.gmail_accounts) {
        setGmailAccounts(snapshot.collections.gmail_accounts as unknown as GmailAccountRecord[]);
        loadedFirestoreColsRef.current.add('gmail_accounts');
      }
      if (snapshot.collections.us_mail_accounts) {
        setUsMailAccounts(snapshot.collections.us_mail_accounts as unknown as UsMailAccountRecord[]);
        loadedFirestoreColsRef.current.add('us_mail_accounts');
      }
      if (snapshot.collections.authorized_ips) {
        setAuthorizedIps(snapshot.collections.authorized_ips as unknown as AuthorizedIpRecord[]);
        loadedFirestoreColsRef.current.add('authorized_ips');
        ipCollectionLoadedRef.current = true;
      }
      if (snapshot.collections.email_connections) {
        setEmailConnections(snapshot.collections.email_connections as unknown as EmailConnection[]);
        loadedFirestoreColsRef.current.add('email_connections');
      }
      if (snapshot.collections.advertisements) {
        setAdvertisements(snapshot.collections.advertisements as unknown as Advertisement[]);
        loadedFirestoreColsRef.current.add('advertisements');
      }
      if (snapshot.collections.advertisement_locations) {
        setLocations(snapshot.collections.advertisement_locations as unknown as AdvertisementLocation[]);
        loadedFirestoreColsRef.current.add('advertisement_locations');
      }
      if (snapshot.collections.advertisement_templates) {
        setTemplates(snapshot.collections.advertisement_templates as unknown as AdvertisementTemplate[]);
      }
      if (snapshot.collections.integration_credentials) {
        setCredentials(snapshot.collections.integration_credentials as unknown as IntegrationCredential[]);
        loadedFirestoreColsRef.current.add('integration_credentials');
      }
      if (snapshot.collections.verification_records) {
        setVerifications(snapshot.collections.verification_records as unknown as VerificationRecord[]);
      }
      if (snapshot.collections.approval_requests) {
        setApprovalRequests(snapshot.collections.approval_requests as unknown as ApprovalRequest[]);
      }
      if (snapshot.collections.automation_tasks) {
        setAutomationTasks(snapshot.collections.automation_tasks as unknown as AutomationTask[]);
      }
      if (snapshot.collections.automation_workflows) {
        setAutomationWorkflows(snapshot.collections.automation_workflows as unknown as AutomationWorkflow[]);
      }
      if (snapshot.collections.audit_logs) {
        setAuditLogs(snapshot.collections.audit_logs as unknown as AuditLog[]);
      }
      if (snapshot.collections.ip_access_logs) {
        setIpAccessLogs(snapshot.collections.ip_access_logs as unknown as IpAccessLogRecord[]);
      }
      if (snapshot.collections.google_login_records) {
        setFirestoreGoogleLoginRecords(
          snapshot.collections.google_login_records as unknown as GoogleLoginRecord[]
        );
      }

      if (isTargetAdmin && isApiBackendConfigured()) {
        await apiFetchRaw('/api/admin-workspace/mirror-snapshot', {
          method: 'POST',
          body: JSON.stringify({ collections: snapshot.collections }),
        }).catch(() => {});
        const relinkRes = await apiFetchRaw<{ relinkedCount?: number }>(
          '/api/admin-workspace/relink-credentials',
          { method: 'POST' }
        ).catch(() => null);
        if (relinkRes?.ok && typeof relinkRes.data?.relinkedCount === 'number') {
          relinkedCount += relinkRes.data.relinkedCount;
        }
        await syncLocalWorkspaceToFirestore(targetUser.uid).catch(() => {});
        await refreshAdminWorkspaceFromServer().catch(() => {});
      }

      await Promise.all([refreshIpContext(), refreshGoogleLoginRecords()]);

      if (!isTargetAdmin && snapshot.totalDocs === 0) {
        pushToast(
          'Switch to Super Admin Google Account',
          `Signed in as ${targetUser.email}. Saved admin database records belong to ${AUTHORIZED_ADMIN_EMAIL} — sign in with that Google account to restore all saved accounts.`,
          'warning'
        );
      } else if (snapshot.totalDocs === 0) {
        pushToast(
          'No Saved Records Found in Firestore',
          `Connected to ${targetUser.email}, and Firestore returned 0 saved documents.`,
          'info'
        );
      } else {
        pushToast(
          'Saved Accounts Restored',
          `Restored ${snapshot.gmailCount} Gmail/Google account(s), ${snapshot.accountCount} Mega account(s), ${snapshot.usMailCount} US Mail account(s), and ${snapshot.ipCount} IP record(s)${
            relinkedCount > 0 ? ` · recovered ${relinkedCount} credential link(s)` : ''
          }.`,
          'success'
        );
      }
    } catch (err) {
      pushToast(
        'Restore Failed',
        err instanceof Error ? formatFirebaseAuthError(err) : 'Unable to restore saved accounts.',
        'error'
      );
    } finally {
      setRestoringSavedAccounts(false);
    }
  }, [captureGoogleLoginSession, pushToast, refreshIpContext, refreshGoogleLoginRecords]);

  const handleCopyFirestoreRules = useCallback(async () => {
    let copied = false;
    try {
      if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
        await navigator.clipboard.writeText(firestoreRulesSource);
        copied = true;
      }
    } catch {
      copied = false;
    }

    if (!copied && typeof document !== 'undefined') {
      try {
        const ta = document.createElement('textarea');
        ta.value = firestoreRulesSource;
        ta.setAttribute('readonly', '');
        ta.className = 'fixed -top-[9999px] -left-[9999px] opacity-0 pointer-events-none';
        document.body.appendChild(ta);
        ta.focus();
        ta.select();
        copied = document.execCommand('copy');
        document.body.removeChild(ta);
      } catch {
        copied = false;
      }
    }

    if (copied) {
      setRulesCopied(true);
      pushToast(
        'Firestore Rules Copied',
        'Sign into Firebase Console with the project owner account, paste into Firestore > Rules, click Publish, then refresh.',
        'success'
      );
      setTimeout(() => setRulesCopied(false), 3000);
    } else {
      setRulesModalOpen(true);
      pushToast(
        'Select & Copy Rules',
        'Browser clipboard was blocked inside preview. Press Ctrl+C / Cmd+C inside the rules box.',
        'info'
      );
    }
  }, [pushToast]);

  const currentUserProfile = useMemo(
    () => users.find((u) => u.uid === user?.uid) || null,
    [users, user]
  );

  const effectiveRole = isAuthorizedAdmin ? 'super_admin' : 'subscriber';
  const roleDisplayLabel = formatUserRoleLabel(effectiveRole, userEmail);
  const canEdit = isAuthorizedAdmin;
  const canApprove = isAuthorizedAdmin;

  const ensureAdminOrWarn = useCallback((): boolean => {
    if (isAuthorizedAdmin) return true;
    pushToast('Read-Only Subscriber', ADMIN_ONLY_ERROR_MESSAGE, 'warning');
    return false;
  }, [isAuthorizedAdmin, pushToast]);

  const runAdminMutation = useCallback(
    async <T,>(fn: () => Promise<T>): Promise<T> => {
      if (!ensureAdminOrWarn()) {
        throw new Error(ADMIN_ONLY_ERROR_MESSAGE);
      }
      try {
        return await fn();
      } catch (err) {
        if (isFirestorePermissionError(err)) {
          setRulesSyncRequired(true);
          setRulesBannerDismissed(false);
        }
        throw err;
      }
    },
    [ensureAdminOrWarn]
  );

  // Encrypted Credential Seal & Reveal Helpers (with WebCrypto AES-256-GCM fallback if Express API is offline/HTML)
  const sealAndSaveCredential = useCallback(
    async (
      credentialType: 'GMAIL' | 'US_MAIL' | 'MEGA',
      accountLabel: string,
      plaintext: string
    ): Promise<string> => {
      if (!user) throw new Error('Sign in required.');
      let sealed: {
        ciphertext: string;
        iv: string;
        authTag: string;
        algorithm: 'aes-256-gcm';
        keyVersion: string;
      };

      if (isApiBackendConfigured()) {
        try {
          sealed = await apiFetch<{
            ciphertext: string;
            iv: string;
            authTag: string;
            algorithm: 'aes-256-gcm';
            keyVersion: string;
          }>('/api/credentials/seal', {
            method: 'POST',
            body: JSON.stringify({ plaintext }),
          });
        } catch (err) {
          if (!isBackendUnavailableError(err)) {
            throw err;
          }
          sealed = await sealWithBrowserVault(user.uid, plaintext);
        }
      } else {
        sealed = await sealWithBrowserVault(user.uid, plaintext);
      }

      return saveEncryptedCredentialEnvelope(user.uid, {
        credentialType,
        accountLabel,
        ciphertext: sealed.ciphertext,
        iv: sealed.iv,
        authTag: sealed.authTag,
        algorithm: sealed.algorithm,
        keyVersion: sealed.keyVersion,
      });
    },
    [user]
  );

  const registerIpAllowlistWithFallback = useCallback(
    async (payload: {
      id?: string;
      ipAddress: string;
      proxyLabel: string;
      proxyReference?: string;
      associatedAccountId?: string;
      associatedAccountLabel?: string;
      associatedGmailId?: string;
      associatedGmailEmail?: string;
      connectionStatus?: 'ONLINE' | 'OFFLINE' | 'DEGRADED' | 'UNKNOWN';
      status?: 'ACTIVE' | 'REVOKED' | 'BLOCKED';
      enforceLoginRestriction?: boolean;
      confirmSuspectIpOverride?: boolean;
    }): Promise<{ id: string; ipAddress: string; ipVersion: 'IPv4' | 'IPv6' }> => {
      const localCheck = validateClientIpAddress(payload.ipAddress, {
        allowSuspectOverride: payload.confirmSuspectIpOverride,
      });
      if (!localCheck.valid || localCheck.version === 'UNKNOWN') {
        throw new Error(localCheck.error || 'Enter a valid IPv4 or IPv6 address before saving.');
      }

      if (isApiBackendConfigured()) {
        try {
          const serverRes = await apiFetch<{
            entry: { id: string; ipAddress: string; ipVersion: 'IPv4' | 'IPv6' };
          }>('/api/ip-auth/allowlist', {
            method: 'POST',
            body: JSON.stringify(payload),
          });
          return serverRes.entry;
        } catch (err) {
          if (!isBackendUnavailableError(err)) {
            throw err;
          }
        }
      }

      return {
        id: payload.id || `local-${Date.now()}`,
        ipAddress: localCheck.normalized,
        ipVersion: localCheck.version,
      };
    },
    []
  );

  const generateProfileTokenWithFallback = useCallback(async () => {
    if (isApiBackendConfigured()) {
      try {
        return await apiFetch<{
          tokenPrefix: string;
          tokenHash: string;
          plaintextTokenOnce: string;
          expiresAt: string;
          expirationType: 'NEVER_EXPIRES';
          neverExpires: boolean;
          validityDays: null;
          scopes: string[];
          rateLimitPerMin: number;
        }>('/api/tokens/generate', {
          method: 'POST',
          body: JSON.stringify({
            expirationType: 'NEVER_EXPIRES',
            neverExpires: true,
            scopes: ['profile:tokens', 'ad:women_seek_men', 'gmail:oauth'],
            rateLimitPerMin: 60,
          }),
        });
      } catch (err) {
        if (!isBackendUnavailableError(err)) {
          console.warn('Optional profile token generation failed, using local SHA-256 fallback:', err);
        }
      }
    }
    return generateClientProfileToken({
      scopes: ['profile:tokens', 'ad:women_seek_men', 'gmail:oauth'],
      rateLimitPerMin: 60,
    });
  }, []);

  const handleRevealCredential = useCallback(
    async (credentialId: string): Promise<string> => {
      if (!ensureAdminOrWarn() || !user) {
        throw new Error(ADMIN_ONLY_ERROR_MESSAGE);
      }
      let envelope: EncryptedCredentialRecord | null = null;
      try {
        envelope = await getEncryptedCredentialEnvelope(credentialId);
      } catch {
        envelope = null;
      }
      if (!envelope && isApiBackendConfigured()) {
        const fallbackRes = await apiFetchRaw<{
          exists?: boolean;
          doc?: EncryptedCredentialRecord | null;
        }>(`/api/admin-workspace/doc/account_credentials/${encodeURIComponent(credentialId)}`).catch(
          () => null
        );
        if (fallbackRes?.ok && fallbackRes.data?.exists && fallbackRes.data.doc) {
          envelope = fallbackRes.data.doc;
        }
      }
      if (!envelope) {
        throw new Error(
          'Password was not stored in Firestore or the local vault yet — click Set or Edit to encrypt and save it.'
        );
      }
      if (isBrowserVaultKeyVersion(envelope.keyVersion)) {
        return revealWithBrowserVault(user.uid, envelope, [
          envelope.ownerId,
          'admin_local_root',
          user.uid,
        ]);
      }
      try {
        const res = await apiFetch<{ plaintext: string }>('/api/credentials/reveal', {
          method: 'POST',
          body: JSON.stringify({
            ciphertext: envelope.ciphertext,
            iv: envelope.iv,
            authTag: envelope.authTag,
            algorithm: envelope.algorithm,
          }),
        });
        return res.plaintext;
      } catch (err) {
        if (isBackendUnavailableError(err)) {
          throw new Error(
            'This password was encrypted by the Express server vault, which is currently unreachable. Edit or Set a new password in this browser.'
          );
        }
        throw err;
      }
    },
    [ensureAdminOrWarn, user]
  );

  // Linked Complete Account CRUD from Dashboard & Accounts Hub (Zero-rejection + auto-sync to US)
  const handleCreateCompleteAccount = useCallback(
    async (input: CompleteAccountFormInput): Promise<CompleteAccountCreatedResult | void> => {
      if (!user) return;
      return runAdminMutation(async () => {
        const normalized = normalizeManualAccountInput({
          input: {
            accountCode: input.accountCode,
            advertiserName: input.advertiserName,
            businessIdentifier: input.businessIdentifier,
            gmailEmail: input.gmailEmail,
            gmailProvider: input.gmailProvider,
            usMailEmail: input.usMailEmail,
            assignedIpAddress: input.assignedIpAddress,
            proxyReference: input.proxyReference,
            primaryState: input.primaryState,
            primaryCity: input.primaryCity,
            targetZip: input.targetZip,
            mobileNumber: input.mobileNumber,
            age: input.age,
            status: input.status,
            environment: input.environment,
            notes: input.notes,
          },
          existingAccounts: accounts,
          existingIps: authorizedIps,
        });

        const accountCode = normalized.accountCode;
        const advertiserName = normalized.advertiserName;
        const businessIdentifier = normalized.businessIdentifier;
        const gmailEmail = normalized.gmailEmail;
        const gmailProvider = normalized.gmailProvider;
        const usMailEmail = normalized.usMailEmail;
        const usLoc = normalized.usLocation;
        let ipAddr = normalized.assignedIpAddress;
        let proxyRef = normalized.proxyReference;

        let megaCredId: string | undefined;
        if (input.megaPassword?.trim()) {
          try {
            megaCredId = await sealAndSaveCredential('MEGA', accountCode, input.megaPassword.trim());
          } catch (credErr) {
            console.warn('Optional Mega credential seal skipped:', credErr);
          }
        }

        let gmailCredId: string | undefined;
        if (input.gmailPassword?.trim()) {
          try {
            gmailCredId = await sealAndSaveCredential('GMAIL', gmailEmail, input.gmailPassword.trim());
          } catch (credErr) {
            console.warn('Optional Gmail credential seal skipped:', credErr);
          }
        }

        let usMailCredId: string | undefined;
        if (input.usMailPassword?.trim()) {
          try {
            usMailCredId = await sealAndSaveCredential(
              'US_MAIL',
              usMailEmail || gmailEmail,
              input.usMailPassword.trim()
            );
          } catch (credErr) {
            console.warn('Optional US Mail credential seal skipped:', credErr);
          }
        }

        let assignedIpId: string | undefined;
        let resolvedIpAddress: string | undefined = ipAddr;
        if (ipAddr) {
          const existingIp = authorizedIps.find((ip) => ip.ipAddress.toLowerCase() === ipAddr.toLowerCase());
          if (existingIp) {
            assignedIpId = existingIp.id;
            resolvedIpAddress = existingIp.ipAddress;
            try {
              await updateAuthorizedIp(existingIp.id, user.uid, userEmail, {
                ipAddress: existingIp.ipAddress,
                proxyReference: proxyRef || existingIp.proxyReference || '',
                associatedAccountLabel: `${advertiserName} (${accountCode})`,
                associatedGmailEmail: gmailEmail,
              });
            } catch (ipErr) {
              console.warn('Optional IP association update skipped:', ipErr);
            }
          } else {
            let registeredIp: { id: string; ipAddress: string; ipVersion: 'IPv4' | 'IPv6' } | null = null;
            try {
              registeredIp = await registerIpAllowlistWithFallback({
                ipAddress: ipAddr,
                proxyLabel: input.ipProxyLabel?.trim() || `${advertiserName} (${usLoc.stateCode}) Proxy`,
                proxyReference: proxyRef || undefined,
                associatedAccountLabel: `${advertiserName} (${accountCode})`,
                associatedGmailEmail: gmailEmail,
                status: 'ACTIVE',
                enforceLoginRestriction: input.ipRestrictionEnabled,
                confirmSuspectIpOverride: true,
              });
            } catch (firstIpErr) {
              console.warn('Primary proxy registration collided; auto-allocating fresh US proxy:', firstIpErr);
              const fallbackProxy = allocateUniqueProxyAssignment({
                existingIps: [...accounts.map((a) => a.assignedIpAddress || ''), ...authorizedIps.map((ip) => ip.ipAddress), ipAddr],
                existingProxyRefs: [...accounts.map((a) => a.proxyReference || ''), ...authorizedIps.map((ip) => ip.proxyReference || ''), proxyRef],
                seedIndex: accounts.length + authorizedIps.length + (Date.now() % 500),
              });
              ipAddr = fallbackProxy.ipAddress;
              proxyRef = fallbackProxy.proxyReference;
              try {
                registeredIp = await registerIpAllowlistWithFallback({
                  ipAddress: ipAddr,
                  proxyLabel: input.ipProxyLabel?.trim() || `${advertiserName} (${usLoc.stateCode}) Proxy`,
                  proxyReference: proxyRef,
                  associatedAccountLabel: `${advertiserName} (${accountCode})`,
                  associatedGmailEmail: gmailEmail,
                  status: 'ACTIVE',
                  enforceLoginRestriction: input.ipRestrictionEnabled,
                  confirmSuspectIpOverride: true,
                });
              } catch (retryErr) {
                console.warn('Server allowlist fallback used local IP entry:', retryErr);
                registeredIp = {
                  id: `local-${Date.now()}`,
                  ipAddress: ipAddr,
                  ipVersion: 'IPv4',
                };
              }
            }
            resolvedIpAddress = registeredIp.ipAddress;
            try {
              assignedIpId = await createAuthorizedIp(user.uid, userEmail, {
                ipAddress: registeredIp.ipAddress,
                ipVersion: registeredIp.ipVersion,
                proxyLabel: input.ipProxyLabel?.trim() || `${advertiserName} (${usLoc.stateCode}) Proxy`,
                proxyReference: proxyRef || undefined,
                associatedAccountLabel: `${advertiserName} (${accountCode})`,
                associatedGmailEmail: gmailEmail,
                connectionStatus: 'ONLINE',
                status: 'ACTIVE',
                enforceLoginRestriction: input.ipRestrictionEnabled,
                lastConnectionStatus: 'NEVER',
              });
            } catch (createIpErr) {
              console.warn('Optional authorized_ips record skipped:', createIpErr);
            }
          }
        }

        let gmailAccountId: string | undefined;
        try {
          const existingGmail = gmailAccounts.find(
            (g) => g.email.toLowerCase() === gmailEmail.toLowerCase()
          );
          if (existingGmail) {
            gmailAccountId = existingGmail.id;
            if (gmailCredId) {
              await updateGmailAccount(existingGmail.id, user.uid, userEmail, {
                credentialId: gmailCredId,
              });
            }
          } else {
            gmailAccountId = await createGmailAccount(user.uid, userEmail, {
              email: gmailEmail,
              provider: gmailProvider,
              status:
                normalized.status === 'ACTIVE'
                  ? 'ACTIVE'
                  : normalized.status.includes('PENDING')
                  ? 'PENDING'
                  : 'INACTIVE',
              oauthConnected: false,
              connectionHealth: 'NEEDS_REAUTH',
              credentialId: gmailCredId,
            });
          }
        } catch (gmailErr) {
          console.warn('Optional gmail_accounts sync skipped:', gmailErr);
        }

        let usMailAccountId: string | undefined;
        if (usMailEmail) {
          try {
            const existingUsMail = usMailAccounts.find(
              (u) => u.email.toLowerCase() === usMailEmail.toLowerCase()
            );
            if (existingUsMail) {
              usMailAccountId = existingUsMail.id;
              if (usMailCredId || assignedIpId) {
                await updateUsMailAccount(existingUsMail.id, user.uid, userEmail, {
                  ...(usMailCredId ? { credentialId: usMailCredId } : {}),
                  ...(assignedIpId ? { assignedIpId } : {}),
                });
              }
            } else {
              usMailAccountId = await createUsMailAccount(user.uid, userEmail, {
                email: usMailEmail,
                provider: 'usmail.com',
                status:
                  normalized.status === 'ACTIVE'
                    ? 'ACTIVE'
                    : normalized.status.includes('PENDING')
                    ? 'PENDING'
                    : 'INACTIVE',
                credentialId: usMailCredId,
                linkedGmailId: gmailAccountId,
                assignedIpId,
              });
            }
          } catch (usMailErr) {
            console.warn('Optional us_mail_accounts sync skipped:', usMailErr);
          }
        }

        // Generate unlimited NEVER_EXPIRES SHA-256 profile token for this account
        let generatedToken:
          | {
              tokenPrefix: string;
              tokenHash: string;
              plaintextTokenOnce: string;
              expiresAt: string;
              expirationType: 'NEVER_EXPIRES';
              neverExpires: boolean;
              validityDays: null;
              scopes: string[];
              rateLimitPerMin: number;
            }
          | null = null;
        try {
          generatedToken = await generateProfileTokenWithFallback();
        } catch (tokenErr) {
          console.warn('Optional profile token generation failed:', tokenErr);
        }

        const megaAccountId = await createAdvertiserAccount(user.uid, userEmail, {
          accountCode,
          advertiserName,
          businessIdentifier,
          megaCredentialId: megaCredId,
          email: gmailEmail,
          status: normalized.status,
          verificationStatus: normalized.status === 'ACTIVE' ? 'VERIFIED_MANUAL' : 'PENDING_CONFIRMATION',
          availabilityStatus: normalized.status === 'ACTIVE' ? 'AVAILABLE' : 'PAUSED',
          primaryState: usLoc.stateCode,
          primaryCity: usLoc.city,
          targetZip: usLoc.zipCode,
          ...(normalized.mobileNumber ? { mobileNumber: normalized.mobileNumber } : {}),
          ...(normalized.age !== undefined ? { age: normalized.age } : {}),
          ...(input.profilePhotoUrl ? { profilePhotoUrl: input.profilePhotoUrl } : {}),
          ...(input.tokenBalance !== undefined ? { tokenBalance: input.tokenBalance } : {}),
          environment: normalized.environment,
          notes: normalized.notes,
          profileTokenPrefix: generatedToken?.tokenPrefix,
          gmailAccountId,
          gmailProvider,
          gmailEmail,
          gmailCredentialId: gmailCredId,
          usMailAccountId,
          usMailEmail,
          usMailCredentialId: usMailCredId,
          assignedIpId,
          assignedIpAddress: resolvedIpAddress,
          proxyReference: proxyRef || undefined,
          ipRestrictionEnabled: input.ipRestrictionEnabled,
        });

        if (generatedToken) {
          registerEphemeralToken(megaAccountId, generatedToken.plaintextTokenOnce);
          try {
            await saveIntegrationCredential(user.uid, userEmail, {
              label: `Profile Token · ${accountCode}`,
              tokenKind: 'INTERNAL_APP_TOKEN',
              provider: 'MEGAMANAGER_INTERNAL',
              tokenPrefix: generatedToken.tokenPrefix,
              tokenHash: generatedToken.tokenHash,
              status: 'ACTIVE',
              health: 'HEALTHY',
              scopes: generatedToken.scopes,
              expiresAt: generatedToken.expiresAt,
              expirationType: 'NEVER_EXPIRES',
              neverExpires: true,
              validityDays: null,
              rateLimitPerMin: generatedToken.rateLimitPerMin,
            });
          } catch (saveTokErr) {
            console.warn('Optional token credential save skipped:', saveTokErr);
          }
        }

        // Automatically post starter WOMEN SEEK MEN advertisement & obtain Ad ID
        let starterAdId: string | undefined;
        if (input.autoPostWomenSeekMen !== false) {
          try {
            starterAdId = await createAdvertisement(
              user.uid,
              userEmail,
              buildStarterWomenSeekMenAd({
                accountId: megaAccountId,
                accountCode,
                advertiserName,
                primaryCity: usLoc.city,
                primaryState: usLoc.stateCode,
                targetZip: usLoc.zipCode,
                environment: normalized.environment,
              })
            );
          } catch (adErr) {
            console.warn('Optional starter advertisement skipped:', adErr);
          }
        }

        // Always sync US city/state/ZIP targeting record so every manually added account syncs to US
        try {
          await createAdLocation(user.uid, userEmail, {
            campaignName: `${advertiserName} (${accountCode})`,
            adId: starterAdId || `us-sync-${megaAccountId}`,
            accountId: megaAccountId,
            stateCode: usLoc.stateCode,
            stateName: usLoc.stateName.slice(0, 60),
            city: usLoc.city,
            zipCode: usLoc.zipCode,
            lat: usLoc.lat,
            lng: usLoc.lng,
            status: 'ACTIVE',
            environment: normalized.environment,
          });
        } catch (locErr) {
          console.warn('Optional US target location creation skipped:', locErr);
        }

        // Cross-link new Mega ID back to Gmail/US Mail/IP records
        if (gmailAccountId) {
          await updateGmailAccount(gmailAccountId, user.uid, userEmail, {
            linkedMegaAccountId: megaAccountId,
            linkedUsMailId: usMailAccountId,
          }).catch(() => {});
        }
        if (usMailAccountId) {
          await updateUsMailAccount(usMailAccountId, user.uid, userEmail, {
            linkedMegaAccountId: megaAccountId,
          }).catch(() => {});
        }
        if (assignedIpId) {
          await updateAuthorizedIp(assignedIpId, user.uid, userEmail, {
            associatedAccountId: megaAccountId,
            associatedAccountLabel: `${advertiserName} (${accountCode})`,
            associatedGmailId: gmailAccountId || '',
            associatedGmailEmail: gmailEmail,
          }).catch(() => {});
        }
        await refreshIpContext();

        return {
          accountId: megaAccountId,
          accountCode,
          advertiserName,
          tokenPrefix: generatedToken?.tokenPrefix,
          plaintextTokenOnce: generatedToken?.plaintextTokenOnce,
          starterAdId,
        };
      });
    },
    [
      user,
      userEmail,
      accounts,
      authorizedIps,
      gmailAccounts,
      usMailAccounts,
      runAdminMutation,
      sealAndSaveCredential,
      registerIpAllowlistWithFallback,
      generateProfileTokenWithFallback,
      registerEphemeralToken,
      refreshIpContext,
    ]
  );

  const handleUpdateCompleteAccount = useCallback(
    async (account: AdvertiserAccount, input: CompleteAccountFormInput) => {
      if (!user) return;
      await runAdminMutation(async () => {
        const normalized = normalizeManualAccountInput({
          input: {
            accountCode: account.accountCode,
            advertiserName: input.advertiserName,
            businessIdentifier: input.businessIdentifier,
            gmailEmail: input.gmailEmail,
            gmailProvider: input.gmailProvider,
            usMailEmail: input.usMailEmail,
            assignedIpAddress: input.assignedIpAddress,
            proxyReference: input.proxyReference,
            primaryState: input.primaryState,
            primaryCity: input.primaryCity,
            targetZip: input.targetZip,
            mobileNumber: input.mobileNumber,
            age: input.age,
            status: input.status,
            environment: input.environment,
            notes: input.notes,
            currentAccountId: account.id,
          },
          existingAccounts: accounts,
          existingIps: authorizedIps,
        });

        const gmailEmail = normalized.gmailEmail;
        const gmailProvider = normalized.gmailProvider;
        const usMailEmail = normalized.usMailEmail;
        const usLoc = normalized.usLocation;
        const advertiserName = normalized.advertiserName;
        const businessIdentifier = normalized.businessIdentifier;
        let ipAddr = normalized.assignedIpAddress;
        let proxyRef = normalized.proxyReference;

        let megaCredId = account.megaCredentialId;
        if (input.megaPassword?.trim()) {
          megaCredId = await sealAndSaveCredential(
            'MEGA',
            account.accountCode || advertiserName,
            input.megaPassword.trim()
          );
        }

        const matchedGmailFallback = gmailAccounts.find(
          (g) =>
            (account.gmailAccountId && g.id === account.gmailAccountId) ||
            (gmailEmail && g.email.toLowerCase() === gmailEmail.toLowerCase())
        );
        let gmailCredId = account.gmailCredentialId || matchedGmailFallback?.credentialId;
        if (input.gmailPassword?.trim()) {
          gmailCredId = await sealAndSaveCredential('GMAIL', gmailEmail, input.gmailPassword.trim());
        }

        const matchedUsMailFallback = usMailAccounts.find(
          (u) =>
            (account.usMailAccountId && u.id === account.usMailAccountId) ||
            (usMailEmail && u.email.toLowerCase() === usMailEmail.toLowerCase())
        );
        let usMailCredId = account.usMailCredentialId || matchedUsMailFallback?.credentialId;
        if (input.usMailPassword?.trim()) {
          usMailCredId = await sealAndSaveCredential(
            'US_MAIL',
            usMailEmail || gmailEmail,
            input.usMailPassword.trim()
          );
        }

        let assignedIpId = account.assignedIpId;
        let resolvedIpAddress: string | undefined = ipAddr || undefined;
        if (ipAddr) {
          const existingIp = authorizedIps.find((ip) => ip.ipAddress.toLowerCase() === ipAddr.toLowerCase());
          if (existingIp) {
            assignedIpId = existingIp.id;
            resolvedIpAddress = existingIp.ipAddress;
            await updateAuthorizedIp(existingIp.id, user.uid, userEmail, {
              ipAddress: existingIp.ipAddress,
              proxyReference: proxyRef || existingIp.proxyReference || '',
              associatedAccountId: account.id,
              associatedAccountLabel: `${advertiserName} (${account.accountCode})`,
              associatedGmailEmail: gmailEmail,
            });
          } else {
            let registeredIp: { id: string; ipAddress: string; ipVersion: 'IPv4' | 'IPv6' };
            try {
              registeredIp = await registerIpAllowlistWithFallback({
                ipAddress: ipAddr,
                proxyLabel: input.ipProxyLabel?.trim() || `${advertiserName} (${usLoc.stateCode}) Proxy`,
                proxyReference: proxyRef || undefined,
                associatedAccountId: account.id,
                associatedAccountLabel: `${advertiserName} (${account.accountCode})`,
                associatedGmailEmail: gmailEmail,
                status: 'ACTIVE',
                enforceLoginRestriction: input.ipRestrictionEnabled,
                confirmSuspectIpOverride: true,
              });
            } catch {
              const fallbackProxy = allocateUniqueProxyAssignment({
                existingIps: [...accounts.map((a) => a.assignedIpAddress || ''), ...authorizedIps.map((ip) => ip.ipAddress), ipAddr],
                existingProxyRefs: [...accounts.map((a) => a.proxyReference || ''), ...authorizedIps.map((ip) => ip.proxyReference || ''), proxyRef],
                seedIndex: accounts.length + authorizedIps.length + (Date.now() % 500),
              });
              ipAddr = fallbackProxy.ipAddress;
              proxyRef = fallbackProxy.proxyReference;
              registeredIp = {
                id: `local-${Date.now()}`,
                ipAddress: ipAddr,
                ipVersion: 'IPv4',
              };
            }
            resolvedIpAddress = registeredIp.ipAddress;
            assignedIpId = await createAuthorizedIp(user.uid, userEmail, {
              ipAddress: registeredIp.ipAddress,
              ipVersion: registeredIp.ipVersion,
              proxyLabel: input.ipProxyLabel?.trim() || `${advertiserName} (${usLoc.stateCode}) Proxy`,
              proxyReference: proxyRef || undefined,
              associatedAccountId: account.id,
              associatedAccountLabel: `${advertiserName} (${account.accountCode})`,
              associatedGmailEmail: gmailEmail,
              connectionStatus: 'ONLINE',
              status: 'ACTIVE',
              enforceLoginRestriction: input.ipRestrictionEnabled,
              lastConnectionStatus: 'NEVER',
            });
          }
        } else {
          assignedIpId = '';
          resolvedIpAddress = '';
        }

        let gmailAccountId = account.gmailAccountId;
        if (gmailAccountId) {
          await updateGmailAccount(gmailAccountId, user.uid, userEmail, {
            email: gmailEmail,
            provider: gmailProvider,
            ...(gmailCredId ? { credentialId: gmailCredId } : {}),
            linkedMegaAccountId: account.id,
          });
        } else {
          const existingGmail = gmailAccounts.find(
            (g) => g.email.toLowerCase() === gmailEmail.toLowerCase()
          );
          if (existingGmail) {
            gmailAccountId = existingGmail.id;
            await updateGmailAccount(existingGmail.id, user.uid, userEmail, {
              ...(gmailCredId ? { credentialId: gmailCredId } : {}),
              linkedMegaAccountId: account.id,
            });
          } else {
            gmailAccountId = await createGmailAccount(user.uid, userEmail, {
              email: gmailEmail,
              provider: gmailProvider,
              status:
                normalized.status === 'ACTIVE'
                  ? 'ACTIVE'
                  : normalized.status.includes('PENDING')
                  ? 'PENDING'
                  : 'INACTIVE',
              oauthConnected: false,
              connectionHealth: 'NEEDS_REAUTH',
              credentialId: gmailCredId,
              linkedMegaAccountId: account.id,
            });
          }
        }

        let usMailAccountId = account.usMailAccountId;
        if (usMailEmail) {
          if (usMailAccountId) {
            await updateUsMailAccount(usMailAccountId, user.uid, userEmail, {
              email: usMailEmail,
              ...(usMailCredId ? { credentialId: usMailCredId } : {}),
              linkedGmailId: gmailAccountId || '',
              linkedMegaAccountId: account.id,
              assignedIpId: assignedIpId || '',
            });
          } else {
            const existingUsMail = usMailAccounts.find(
              (u) => u.email.toLowerCase() === usMailEmail.toLowerCase()
            );
            if (existingUsMail) {
              usMailAccountId = existingUsMail.id;
              await updateUsMailAccount(existingUsMail.id, user.uid, userEmail, {
                ...(usMailCredId ? { credentialId: usMailCredId } : {}),
                linkedGmailId: gmailAccountId || '',
                linkedMegaAccountId: account.id,
                assignedIpId: assignedIpId || '',
              });
            } else {
              usMailAccountId = await createUsMailAccount(user.uid, userEmail, {
                email: usMailEmail,
                provider: 'usmail.com',
                status:
                  normalized.status === 'ACTIVE'
                    ? 'ACTIVE'
                    : normalized.status.includes('PENDING')
                    ? 'PENDING'
                    : 'INACTIVE',
                credentialId: usMailCredId,
                linkedGmailId: gmailAccountId,
                linkedMegaAccountId: account.id,
                assignedIpId: assignedIpId || undefined,
              });
            }
          }
          if (gmailAccountId && usMailAccountId) {
            await updateGmailAccount(gmailAccountId, user.uid, userEmail, {
              linkedUsMailId: usMailAccountId,
            });
          }
        } else {
          usMailAccountId = '';
        }

        // Release any previous IP/proxy record if it was reassigned or cleared
        const staleIps = authorizedIps.filter(
          (ip) =>
            (ip.id === account.assignedIpId || ip.associatedAccountId === account.id) &&
            ip.id !== (assignedIpId || '')
        );
        for (const staleIp of staleIps) {
            await updateAuthorizedIp(staleIp.id, user.uid, userEmail, {
              associatedAccountId: '',
              associatedAccountLabel: '',
              associatedGmailId: '',
              associatedGmailEmail: '',
            }).catch(() => {});
        }

        if (account.gmailAccountId && account.gmailAccountId !== gmailAccountId) {
          await updateGmailAccount(account.gmailAccountId, user.uid, userEmail, {
            linkedMegaAccountId: '',
          }).catch(() => {});
        }
        if (account.usMailAccountId && account.usMailAccountId !== usMailAccountId) {
          await updateUsMailAccount(account.usMailAccountId, user.uid, userEmail, {
            linkedMegaAccountId: '',
          }).catch(() => {});
        }

        await updateAdvertiserAccount(account.id, user.uid, userEmail, {
          accountCode: account.accountCode,
          advertiserName,
          businessIdentifier,
          ...(megaCredId ? { megaCredentialId: megaCredId } : {}),
          email: gmailEmail,
          status: normalized.status,
          primaryState: usLoc.stateCode,
          primaryCity: usLoc.city,
          targetZip: usLoc.zipCode,
          mobileNumber: normalized.mobileNumber,
          environment: normalized.environment,
          notes: normalized.notes,
          gmailAccountId: gmailAccountId || '',
          gmailProvider,
          gmailEmail,
          ...(gmailCredId ? { gmailCredentialId: gmailCredId } : {}),
          usMailAccountId: usMailAccountId || '',
          usMailEmail: usMailEmail || '',
          ...(usMailCredId && usMailEmail
            ? { usMailCredentialId: usMailCredId }
            : !usMailEmail
            ? { usMailCredentialId: '' }
            : {}),
          assignedIpId: assignedIpId || '',
          assignedIpAddress: resolvedIpAddress || '',
          proxyReference: proxyRef,
          ipRestrictionEnabled: input.ipRestrictionEnabled,
        });
        await refreshIpContext();
      });
    },
    [
      user,
      userEmail,
      accounts,
      authorizedIps,
      gmailAccounts,
      usMailAccounts,
      runAdminMutation,
      sealAndSaveCredential,
      registerIpAllowlistWithFallback,
      refreshIpContext,
    ]
  );

  const handleQuickSetAccountPassword = useCallback(
    async (account: AdvertiserAccount, kind: 'GMAIL' | 'US_MAIL' | 'MEGA', plaintext: string) => {
      if (!user) return;
      await runAdminMutation(async () => {
        const cleanPass = plaintext.trim();
        if (cleanPass.length < 4) {
          throw new Error('Password must be at least 4 characters.');
        }
        if (kind === 'MEGA') {
          const megaLabel = `${account.advertiserName} (${account.accountCode})`.trim();
          const credId = await sealAndSaveCredential('MEGA', megaLabel, cleanPass);
          await updateAdvertiserAccount(account.id, user.uid, userEmail, {
            megaCredentialId: credId,
          });
        } else if (kind === 'GMAIL') {
          const gmailLabel = (account.gmailEmail || account.email).trim();
          const credId = await sealAndSaveCredential('GMAIL', gmailLabel, cleanPass);
          await updateAdvertiserAccount(account.id, user.uid, userEmail, {
            gmailCredentialId: credId,
          });
          if (account.gmailAccountId) {
            await updateGmailAccount(account.gmailAccountId, user.uid, userEmail, {
              credentialId: credId,
            });
          }
        } else {
          const usMailLabel = (
            account.usMailEmail ||
            `${(account.gmailEmail || account.email).split('@')[0]}@usmail.com`
          ).trim();
          const credId = await sealAndSaveCredential('US_MAIL', usMailLabel, cleanPass);
          let usMailId = account.usMailAccountId;
          if (!usMailId) {
            usMailId = await createUsMailAccount(user.uid, userEmail, {
              email: usMailLabel,
              provider: 'usmail.com',
              status: 'ACTIVE',
              credentialId: credId,
              linkedGmailId: account.gmailAccountId,
              linkedMegaAccountId: account.id,
              assignedIpId: account.assignedIpId,
            });
          } else {
            await updateUsMailAccount(usMailId, user.uid, userEmail, {
              credentialId: credId,
            });
          }
          await updateAdvertiserAccount(account.id, user.uid, userEmail, {
            usMailAccountId: usMailId,
            usMailEmail: usMailLabel,
            usMailCredentialId: credId,
          });
        }
      });
    },
    [user, userEmail, runAdminMutation, sealAndSaveCredential]
  );

  const handleImportDashboardAccounts = useCallback(
    async (
      rows: DashboardImportRow[],
      options: { autoAssignUniqueProxies: boolean; sealProvidedPasswords: boolean }
    ): Promise<DashboardImportResult> => {
      if (!user) {
        return { importedCount: 0, skipped: [], createdSummaries: [] };
      }
      return runAdminMutation(async () => {
        const workingAccounts = accounts.map((a) => ({ ...a }));
        const workingIps = authorizedIps.map((ip) => ({ ...ip }));
        const existingEnvEmailSet = new Set(
          workingAccounts
            .filter((a) => !a.archived)
            .map((a) => {
              const em = (a.gmailEmail || a.email || '').trim().toLowerCase();
              const env = a.environment === 'demo_sandbox' ? 'demo_sandbox' : 'production';
              return em ? `${env}:${em}` : '';
            })
            .filter(Boolean)
        );
        const usedCodes = new Set(
          workingAccounts.map((a) => a.accountCode.trim().toLowerCase()).filter(Boolean)
        );

        const skipped: Array<{ email: string; reason: string }> = [];
        const createdSummaries: CompleteAccountCreatedResult[] = [];

        for (let idx = 0; idx < rows.length; idx += 1) {
          const row = rows[idx];
          const gmailEmail = row.gmailEmail.trim();
          const lowerEmail = gmailEmail.toLowerCase();
          const rowEnv = row.environment === 'demo_sandbox' ? 'demo_sandbox' : 'production';

          if (existingEnvEmailSet.has(`${rowEnv}:${lowerEmail}`)) {
            skipped.push({
              email: gmailEmail,
              reason: `An account with this Gmail already exists in ${rowEnv === 'demo_sandbox' ? 'Demo Sandbox' : 'Production'}.`,
            });
            continue;
          }

          let candidateCode = row.accountCode.trim();
          if (usedCodes.has(candidateCode.toLowerCase())) {
            candidateCode = `${candidateCode.slice(0, 32)}-${String(Date.now()).slice(-4)}-${idx + 1}`;
          }
          usedCodes.add(candidateCode.toLowerCase());

          let chosenIp = (row.assignedIpAddress || '').trim();
          let chosenProxyRef = (row.proxyReference || '').trim();

          if (chosenIp) {
            const check = validateClientIpAddress(chosenIp);
            if (!check.valid) {
              if (options.autoAssignUniqueProxies) {
                chosenIp = '';
              } else {
                skipped.push({ email: gmailEmail, reason: check.error || 'Invalid IP address.' });
                continue;
              }
            } else {
              chosenIp = check.normalized;
            }
          }

          if (chosenIp || chosenProxyRef) {
            const conflict = findProxyOrIpConflict({
              ipAddress: chosenIp,
              proxyReference: chosenProxyRef,
              currentEmail: gmailEmail,
              existingAccounts: workingAccounts,
              existingIps: workingIps,
            });
            if (conflict.conflict) {
              if (options.autoAssignUniqueProxies) {
                chosenIp = '';
                chosenProxyRef = '';
              } else {
                skipped.push({
                  email: gmailEmail,
                  reason: conflict.message || 'Proxy IP or Proxy # collides with another account.',
                });
                continue;
              }
            }
          }

          if (!chosenIp || !chosenProxyRef) {
            const allocated = allocateUniqueProxyAssignment({
              existingIps: [
                ...workingAccounts.map((a) => a.assignedIpAddress || ''),
                ...workingIps.map((i) => i.ipAddress),
              ],
              existingProxyRefs: [
                ...workingAccounts.map((a) => a.proxyReference || ''),
                ...workingIps.map((i) => i.proxyReference || ''),
              ],
              seedIndex: workingAccounts.length + idx,
            });
            if (!chosenIp) chosenIp = allocated.ipAddress;
            if (!chosenProxyRef) chosenProxyRef = allocated.proxyReference;
          }

          let megaCredId: string | undefined;
          let gmailCredId: string | undefined;
          let usMailCredId: string | undefined;
          if (options.sealProvidedPasswords) {
            if (row.megaPassword?.trim()) {
              megaCredId = await sealAndSaveCredential('MEGA', candidateCode, row.megaPassword.trim());
            }
            if (row.gmailPassword?.trim()) {
              gmailCredId = await sealAndSaveCredential('GMAIL', gmailEmail, row.gmailPassword.trim());
            }
            if (row.usMailPassword?.trim()) {
              usMailCredId = await sealAndSaveCredential('US_MAIL', row.usMailEmail, row.usMailPassword.trim());
            }
          }

          let assignedIpId = '';
          let resolvedIp = chosenIp;
          if (chosenIp) {
            const registeredIp = await registerIpAllowlistWithFallback({
              ipAddress: chosenIp,
              proxyLabel: `${row.advertiserName} Proxy`,
              proxyReference: chosenProxyRef || undefined,
              associatedAccountLabel: `${row.advertiserName} (${candidateCode})`,
              associatedGmailEmail: gmailEmail,
              status: 'ACTIVE',
              enforceLoginRestriction: true,
            });
            resolvedIp = registeredIp.ipAddress;
            assignedIpId = await createAuthorizedIp(user.uid, userEmail, {
              ipAddress: resolvedIp,
              ipVersion: registeredIp.ipVersion,
              proxyLabel: `${row.advertiserName} Proxy`,
              proxyReference: chosenProxyRef || undefined,
              associatedAccountLabel: `${row.advertiserName} (${candidateCode})`,
              associatedGmailEmail: gmailEmail,
              connectionStatus: 'ONLINE',
              status: 'ACTIVE',
              enforceLoginRestriction: true,
              lastConnectionStatus: 'NEVER',
            });
            workingIps.push({
              id: assignedIpId,
              ownerId: user.uid,
              ipAddress: resolvedIp,
              ipVersion: registeredIp.ipVersion,
              proxyLabel: `${row.advertiserName} Proxy`,
              proxyReference: chosenProxyRef || undefined,
              associatedAccountLabel: `${row.advertiserName} (${candidateCode})`,
              associatedGmailEmail: gmailEmail,
              status: 'ACTIVE',
              enforceLoginRestriction: true,
              createdAt: '',
              updatedAt: '',
            });
          }

          const gmailAccountId = await createGmailAccount(user.uid, userEmail, {
            email: gmailEmail,
            provider: row.gmailProvider || 'gmail.com',
            status: row.status === 'ACTIVE' ? 'ACTIVE' : 'PENDING',
            oauthConnected: false,
            connectionHealth: 'NEEDS_REAUTH',
            credentialId: gmailCredId,
          });

          const usMailAccountId = await createUsMailAccount(user.uid, userEmail, {
            email: row.usMailEmail,
            provider: 'usmail.com',
            status: row.status === 'ACTIVE' ? 'ACTIVE' : 'PENDING',
            credentialId: usMailCredId,
            linkedGmailId: gmailAccountId,
            assignedIpId: assignedIpId || undefined,
          });

          let generatedToken: {
            tokenPrefix: string;
            tokenHash: string;
            plaintextTokenOnce: string;
            expiresAt: string;
            scopes: string[];
            rateLimitPerMin: number;
          } | null = null;
          try {
            generatedToken = await generateProfileTokenWithFallback();
          } catch {
            // Optional token generation fallback
          }

          const megaAccountId = await createAdvertiserAccount(user.uid, userEmail, {
            accountCode: candidateCode,
            advertiserName: row.advertiserName,
            businessIdentifier: row.businessIdentifier,
            megaCredentialId: megaCredId,
            email: gmailEmail,
            status: row.status,
            verificationStatus: row.status === 'ACTIVE' ? 'VERIFIED_MANUAL' : 'PENDING_CONFIRMATION',
            availabilityStatus: row.status === 'ACTIVE' ? 'AVAILABLE' : 'PAUSED',
            primaryState: row.primaryState,
            primaryCity: row.primaryCity,
            targetZip: row.targetZip,
            mobileNumber: row.mobileNumber,
            environment: row.environment,
            notes: row.notes,
            profileTokenPrefix: generatedToken?.tokenPrefix,
            gmailAccountId,
            gmailProvider: row.gmailProvider || 'gmail.com',
            gmailEmail,
            gmailCredentialId: gmailCredId,
            usMailAccountId,
            usMailEmail: row.usMailEmail,
            usMailCredentialId: usMailCredId,
            assignedIpId: assignedIpId || undefined,
            assignedIpAddress: resolvedIp || undefined,
            proxyReference: chosenProxyRef || undefined,
            ipRestrictionEnabled: true,
          });

          if (generatedToken) {
            registerEphemeralToken(megaAccountId, generatedToken.plaintextTokenOnce);
            await saveIntegrationCredential(user.uid, userEmail, {
              label: `Profile Token · ${candidateCode}`,
              tokenKind: 'INTERNAL_APP_TOKEN',
              provider: 'MEGAMANAGER_INTERNAL',
              tokenPrefix: generatedToken.tokenPrefix,
              tokenHash: generatedToken.tokenHash,
              status: 'ACTIVE',
              health: 'HEALTHY',
              scopes: generatedToken.scopes,
              expiresAt: generatedToken.expiresAt,
              expirationType: 'NEVER_EXPIRES',
              neverExpires: true,
              validityDays: null,
              rateLimitPerMin: generatedToken.rateLimitPerMin,
            });
          }

          const starterAdId = await createAdvertisement(
            user.uid,
            userEmail,
            buildStarterWomenSeekMenAd({
              accountId: megaAccountId,
              accountCode: candidateCode,
              advertiserName: row.advertiserName,
              primaryCity: row.primaryCity,
              primaryState: row.primaryState,
              targetZip: row.targetZip,
              environment: row.environment,
            })
          );

          try {
            const stateMeta = getStateByCode(row.primaryState);
            const cityMeta = getCitiesByState(row.primaryState).find(
              (c) => c.name.toLowerCase() === row.primaryCity.trim().toLowerCase()
            );
            await createAdLocation(user.uid, userEmail, {
              campaignName: `${row.advertiserName} (${candidateCode})`,
              adId: starterAdId,
              accountId: megaAccountId,
              stateCode: (row.primaryState || 'NY').toUpperCase(),
              stateName: stateMeta?.name || row.primaryState || 'New York',
              city: row.primaryCity || cityMeta?.name || 'New York City',
              zipCode: row.targetZip || cityMeta?.zipCodes[0] || '10019',
              lat: cityMeta?.lat ?? stateMeta?.lat ?? 40.7128,
              lng: cityMeta?.lng ?? stateMeta?.lng ?? -74.006,
              status: 'ACTIVE',
              environment: row.environment,
            });
          } catch {
            // Optional market pin creation
          }

          await updateGmailAccount(gmailAccountId, user.uid, userEmail, {
            linkedMegaAccountId: megaAccountId,
            linkedUsMailId: usMailAccountId,
          });
          await updateUsMailAccount(usMailAccountId, user.uid, userEmail, {
            linkedMegaAccountId: megaAccountId,
          });
          if (assignedIpId) {
            await updateAuthorizedIp(assignedIpId, user.uid, userEmail, {
              associatedAccountId: megaAccountId,
              associatedAccountLabel: `${row.advertiserName} (${candidateCode})`,
              associatedGmailId: gmailAccountId,
              associatedGmailEmail: gmailEmail,
            });
          }

          existingEnvEmailSet.add(`${rowEnv}:${lowerEmail}`);
          workingAccounts.push({
            id: megaAccountId,
            ownerId: user.uid,
            accountCode: candidateCode,
            advertiserName: row.advertiserName,
            businessIdentifier: row.businessIdentifier,
            email: gmailEmail,
            gmailEmail,
            status: row.status,
            verificationStatus: 'VERIFIED_MANUAL',
            availabilityStatus: 'AVAILABLE',
            primaryState: row.primaryState,
            primaryCity: row.primaryCity,
            targetZip: row.targetZip,
            environment: row.environment,
            notes: row.notes,
            assignedIpAddress: resolvedIp,
            proxyReference: chosenProxyRef,
            createdAt: '',
            updatedAt: '',
          });

          createdSummaries.push({
            accountId: megaAccountId,
            accountCode: candidateCode,
            advertiserName: row.advertiserName,
            tokenPrefix: generatedToken?.tokenPrefix,
            plaintextTokenOnce: generatedToken?.plaintextTokenOnce,
            starterAdId,
          });
        }

        await refreshIpContext();
        return {
          importedCount: createdSummaries.length,
          skipped,
          createdSummaries,
        };
      });
    },
    [
      user,
      userEmail,
      accounts,
      authorizedIps,
      runAdminMutation,
      sealAndSaveCredential,
      registerIpAllowlistWithFallback,
      generateProfileTokenWithFallback,
      registerEphemeralToken,
      refreshIpContext,
    ]
  );

  const baseMergedAccounts = useMemo(
    () =>
      mergeSavedRecords(
        accounts,
        savedWorkspaceCols?.advertiser_accounts,
        'advertiser_accounts',
        deletedSavedKeys,
        (a) => `${a.environment === 'demo_sandbox' ? 'demo' : 'prod'}:${(a.accountCode || '').trim().toUpperCase()}`
      ),
    [accounts, savedWorkspaceCols, deletedSavedKeys]
  );
  const baseMergedGmailAccounts = useMemo(
    () =>
      mergeSavedRecords(
        gmailAccounts,
        savedWorkspaceCols?.gmail_accounts,
        'gmail_accounts',
        deletedSavedKeys,
        (g) => (g.email || '').trim().toLowerCase()
      ),
    [gmailAccounts, savedWorkspaceCols, deletedSavedKeys]
  );
  const baseMergedUsMailAccounts = useMemo(
    () =>
      mergeSavedRecords(
        usMailAccounts,
        savedWorkspaceCols?.us_mail_accounts,
        'us_mail_accounts',
        deletedSavedKeys,
        (u) => (u.email || '').trim().toLowerCase()
      ),
    [usMailAccounts, savedWorkspaceCols, deletedSavedKeys]
  );

  const mergedAccounts = useMemo(() => {
    const gmailById = new Map(baseMergedGmailAccounts.map((g) => [g.id, g]));
    const gmailByEmail = new Map(
      baseMergedGmailAccounts.map((g) => [(g.email || '').trim().toLowerCase(), g])
    );
    const usMailById = new Map(baseMergedUsMailAccounts.map((u) => [u.id, u]));
    const usMailByEmail = new Map(
      baseMergedUsMailAccounts.map((u) => [(u.email || '').trim().toLowerCase(), u])
    );
    return baseMergedAccounts.map((acc) => {
      const gEmail = (acc.gmailEmail || acc.email || '').trim().toLowerCase();
      const linkedGmail =
        (acc.gmailAccountId ? gmailById.get(acc.gmailAccountId) : undefined) ||
        (gEmail ? gmailByEmail.get(gEmail) : undefined);
      const uEmail = (acc.usMailEmail || '').trim().toLowerCase();
      const linkedUsMail =
        (acc.usMailAccountId ? usMailById.get(acc.usMailAccountId) : undefined) ||
        (uEmail ? usMailByEmail.get(uEmail) : undefined);
      const resolvedGmailCred = acc.gmailCredentialId || linkedGmail?.credentialId;
      const resolvedUsCred = acc.usMailCredentialId || linkedUsMail?.credentialId;
      if (
        resolvedGmailCred === acc.gmailCredentialId &&
        resolvedUsCred === acc.usMailCredentialId
      ) {
        return acc;
      }
      return {
        ...acc,
        ...(resolvedGmailCred ? { gmailCredentialId: resolvedGmailCred } : {}),
        ...(resolvedUsCred ? { usMailCredentialId: resolvedUsCred } : {}),
      };
    });
  }, [baseMergedAccounts, baseMergedGmailAccounts, baseMergedUsMailAccounts]);

  const mergedGmailAccounts = useMemo(() => {
    const credByEmail = new Map<string, string>();
    for (const acc of baseMergedAccounts) {
      const em = (acc.gmailEmail || acc.email || '').trim().toLowerCase();
      if (em && acc.gmailCredentialId) credByEmail.set(em, acc.gmailCredentialId);
    }
    return baseMergedGmailAccounts.map((g) => {
      if (g.credentialId) return g;
      const fallbackCred = credByEmail.get((g.email || '').trim().toLowerCase());
      return fallbackCred ? { ...g, credentialId: fallbackCred } : g;
    });
  }, [baseMergedGmailAccounts, baseMergedAccounts]);

  const mergedUsMailAccounts = useMemo(() => {
    const credByEmail = new Map<string, string>();
    for (const acc of baseMergedAccounts) {
      const em = (acc.usMailEmail || '').trim().toLowerCase();
      if (em && acc.usMailCredentialId) credByEmail.set(em, acc.usMailCredentialId);
    }
    return baseMergedUsMailAccounts.map((u) => {
      if (u.credentialId) return u;
      const fallbackCred = credByEmail.get((u.email || '').trim().toLowerCase());
      return fallbackCred ? { ...u, credentialId: fallbackCred } : u;
    });
  }, [baseMergedUsMailAccounts, baseMergedAccounts]);
  const mergedAuthorizedIps = useMemo(
    () =>
      mergeSavedRecords(
        authorizedIps,
        savedWorkspaceCols?.authorized_ips,
        'authorized_ips',
        deletedSavedKeys,
        (ip) => (ip.ipAddress || '').trim().toLowerCase()
      ),
    [authorizedIps, savedWorkspaceCols, deletedSavedKeys]
  );
  const mergedEmailConnections = useMemo(
    () =>
      mergeSavedRecords(
        emailConnections,
        savedWorkspaceCols?.email_connections,
        'email_connections',
        deletedSavedKeys,
        (c) => (c.email || '').trim().toLowerCase()
      ),
    [emailConnections, savedWorkspaceCols, deletedSavedKeys]
  );
  const mergedAdvertisements = useMemo(
    () =>
      mergeSavedRecords(
        advertisements,
        savedWorkspaceCols?.advertisements,
        'advertisements',
        deletedSavedKeys
      ),
    [advertisements, savedWorkspaceCols, deletedSavedKeys]
  );
  const mergedLocations = useMemo(
    () =>
      mergeSavedRecords(
        locations,
        savedWorkspaceCols?.advertisement_locations,
        'advertisement_locations',
        deletedSavedKeys
      ),
    [locations, savedWorkspaceCols, deletedSavedKeys]
  );
  const mergedCredentials = useMemo(
    () =>
      mergeSavedRecords(
        credentials,
        savedWorkspaceCols?.integration_credentials,
        'integration_credentials',
        deletedSavedKeys,
        (c) => (c.tokenHash || '').trim().toLowerCase()
      ),
    [credentials, savedWorkspaceCols, deletedSavedKeys]
  );

  // Environment-scoped collections for legacy views
  const scopedAccounts = useMemo(
    () => filterByEnvironment(mergedAccounts, envFilter),
    [mergedAccounts, envFilter]
  );
  const scopedEmails = useMemo(
    () => filterByEnvironment(mergedEmailConnections, envFilter),
    [mergedEmailConnections, envFilter]
  );
  const scopedAds = useMemo(
    () => filterByEnvironment(mergedAdvertisements, envFilter),
    [mergedAdvertisements, envFilter]
  );
  const scopedLocations = useMemo(
    () => filterByEnvironment(mergedLocations, envFilter),
    [mergedLocations, envFilter]
  );
  const scopedTasks = useMemo(
    () => filterByEnvironment(automationTasks, envFilter),
    [automationTasks, envFilter]
  );
  const scopedLogs = useMemo(
    () => filterByEnvironment(automationLogs, envFilter),
    [automationLogs, envFilter]
  );
  const scopedApprovals = useMemo(
    () => filterByEnvironment(approvalRequests, envFilter),
    [approvalRequests, envFilter]
  );
  const scopedVerifications = useMemo(
    () => filterByEnvironment(verifications, envFilter),
    [verifications, envFilter]
  );

  const unreadNotifications = notifications.filter((n) => !n.read).length;

  const googleLoginRecords = useMemo(() => {
    const byId = new Map<string, GoogleLoginRecord>();
    for (const rec of firestoreGoogleLoginRecords) {
      if (rec?.id) byId.set(rec.id, rec);
    }
    for (const rec of serverGoogleLoginRecords) {
      if (rec?.id) byId.set(rec.id, rec);
    }
    return Array.from(byId.values()).sort((a, b) => {
      const aMs = a.loggedInAt ? Date.parse(a.loggedInAt) || 0 : 0;
      const bMs = b.loggedInAt ? Date.parse(b.loggedInAt) || 0 : 0;
      return bMs - aMs;
    });
  }, [serverGoogleLoginRecords, firestoreGoogleLoginRecords]);

  const latestGoogleSessionRecord = useMemo(() => {
    if (!auth.currentUser) return null;
    const uid = auth.currentUser.uid;
    const email = (auth.currentUser.email || '').trim().toLowerCase();
    return (
      googleLoginRecords.find(
        (rec) => rec.uid === uid || (email && rec.gmailAddress.toLowerCase() === email)
      ) || null
    );
  }, [googleLoginRecords, user]);

  const securityAlerts = useMemo(
    () =>
      collectSecurityAlerts({
        ipLogs: ipContext.logs.length > 0 ? ipContext.logs : ipAccessLogs,
        tokenUsageLogs,
        notifications,
        urgentOnly: alertPrefs.urgentOnly,
      }),
    [ipContext.logs, ipAccessLogs, tokenUsageLogs, notifications, alertPrefs.urgentOnly]
  );

  const unacknowledgedAlertCount = useMemo(
    () => securityAlerts.filter((a) => !acknowledgedAlertKeys.has(a.key)).length,
    [securityAlerts, acknowledgedAlertKeys]
  );

  // Play customizable alert sound & auto-show popup when NEW urgent security/IP events arrive
  useEffect(() => {
    if (!user) {
      alertBaselineInitializedRef.current = false;
      knownAlertKeysRef.current = new Set();
      return;
    }
    if (!alertBaselineInitializedRef.current) {
      if (securityAlerts.length > 0) {
        knownAlertKeysRef.current = new Set(securityAlerts.map((a) => a.key));
        alertBaselineInitializedRef.current = true;
      } else {
        // Arm listener after initial empty cycle settles
        const t = window.setTimeout(() => {
          alertBaselineInitializedRef.current = true;
        }, 1200);
        return () => window.clearTimeout(t);
      }
      return;
    }

    const newlyArrived = securityAlerts.filter((a) => !knownAlertKeysRef.current.has(a.key));
    if (newlyArrived.length > 0) {
      for (const item of newlyArrived) {
        knownAlertKeysRef.current.add(item.key);
      }
      const hasUrgent = newlyArrived.some((a) => a.severity === 'URGENT' || !alertPrefs.urgentOnly);
      if (hasUrgent) {
        playSecurityAlertTone(alertPrefs);
        if (alertPrefs.popupAutoShow) {
          setSecurityAlertsOpen(true);
        }
      }
    }
  }, [user, securityAlerts, alertPrefs]);

  const handleAutoPostStarterAd = useCallback(
    async (account: AdvertiserAccount): Promise<string> => {
      if (!user) throw new Error('Sign in required.');
      return runAdminMutation(() =>
        createAdvertisement(
          user.uid,
          userEmail,
          buildStarterWomenSeekMenAd({
            accountId: account.id,
            accountCode: account.accountCode,
            advertiserName: account.advertiserName,
            primaryCity: account.primaryCity,
            primaryState: account.primaryState,
            targetZip: account.targetZip,
            environment: account.environment,
          })
        )
      );
    },
    [user, userEmail, runAdminMutation]
  );

  const handleSignIn = async (usCitizenConfirmed?: boolean) => {
    setAuthLoading(true);
    setAuthError(null);
    setAdminAuthError(null);
    if (typeof usCitizenConfirmed === 'boolean') {
      usCitizenConfirmedRef.current = usCitizenConfirmed;
      try {
        window.localStorage.setItem('mm_us_citizen_confirmed', usCitizenConfirmed ? '1' : '0');
      } catch {
        // Ignore storage errors
      }
    }
    try {
      // Pre-flight check: reject non-US login or registration before opening Google OAuth popup
      const preflightGeo = await refreshGeoStatus();
      if (!preflightGeo.isUsResident) {
        const rejectionReason =
          preflightGeo.reason ||
          `Access Rejected (US Citizens Only): Detected IP (${preflightGeo.clientIp || 'External'}, ${preflightGeo.countryCode || 'Non-US'}) is outside the United States. Connect a VPN reading to the United States (US) to log in or register.`;
        setAuthError(rejectionReason);
        pushToast('US IP or US VPN Required', rejectionReason, 'error');
        return;
      }

      const res = await signInWithGoogle();
      setGoogleAccessToken(getCachedGoogleAccessToken());
      const [latestGeo, capturedRecord] = await Promise.all([
        refreshGeoStatus(),
        captureGoogleLoginSession(res.user, res.oauthAccessToken, false),
      ]);
      if (!latestGeo.isUsResident) {
        pushToast(
          'US Citizens Only · US VPN Required',
          'Non-US logins and registrations are rejected unless connected via a VPN reading to the United States (US).',
          'error'
        );
      } else {
        const displayLabel = capturedRecord?.fullName || res.user.displayName || res.user.email;
        const ipSummary = capturedRecord
          ? ` · IP ${capturedRecord.publicIp} (${capturedRecord.detectionLabel})`
          : '';
        pushToast('Signed In with Google', `Welcome, ${displayLabel}${ipSummary}`, 'success');
      }
    } catch (err) {
      setAuthError(formatFirebaseAuthError(err));
    } finally {
      setAuthLoading(false);
    }
  };

  const handleRecheckVpnAccess = useCallback(async () => {
    setRecheckingVpn(true);
    try {
      const latestGeo = await refreshGeoStatus();
      if (!isApiBackendConfigured()) {
        if (latestGeo.isUsResident) {
          setIpBlockedState(null);
          void refreshSavedWorkspaceCollections();
          if (user && user.email) {
            await ensureUserProfile(user.uid, user.email, user.displayName || '').catch(() => {});
            if (auth.currentUser && user.emailVerified) {
              await syncSignedInUserEmailRecord(
                user.uid,
                user.email,
                user.displayName || '',
                Boolean(googleAccessToken)
              ).catch(() => {});
            }
          }
        }
        return;
      }
      const ipVerifyRes = await apiFetchRaw<{
        allowed: boolean;
        code?: string;
        countryCode?: string;
        clientIp?: string;
        ipVersion?: string;
        isUsResident?: boolean;
        reason?: string;
      }>('/api/ip-auth/verify-session', {
        method: 'POST',
        ...(usCitizenConfirmedRef.current !== null
          ? { body: JSON.stringify({ usCitizenConfirmed: usCitizenConfirmedRef.current }) }
          : {}),
      });

      if (ipVerifyRes.ok && ipVerifyRes.data?.allowed) {
        setIpBlockedState(null);
        void refreshSavedWorkspaceCollections();
        if (user && user.email) {
          await ensureUserProfile(user.uid, user.email, user.displayName || '').catch(() => {});
          if (auth.currentUser && user.emailVerified) {
            await syncSignedInUserEmailRecord(
              user.uid,
              user.email,
              user.displayName || '',
              Boolean(googleAccessToken)
            ).catch(() => {});
          }
        }
        await refreshIpContext();
        pushToast('US Connection Verified', 'Your IP or US VPN now resolves to the United States.', 'success');
      } else {
        setIpBlockedState({
          code: ipVerifyRes.data?.code || 'US_RESIDENTS_ONLY',
          countryCode: ipVerifyRes.data?.countryCode || latestGeo.countryCode || 'EXTERNAL',
          clientIp: ipVerifyRes.data?.clientIp || latestGeo.clientIp || 'Unknown',
          ipVersion: ipVerifyRes.data?.ipVersion || 'UNKNOWN',
          reason:
            ipVerifyRes.data?.reason ||
            latestGeo.reason ||
            'Your current connection still reads outside the United States. Connect a US VPN and try again.',
        });
        pushToast(
          'Still Non-US IP',
          'Your IP still reads outside the United States. Switch your VPN server to the US and retry.',
          'warning'
        );
      }
    } catch {
      pushToast('Verification Failed', 'Unable to verify network IP. Try again in a moment.', 'error');
    } finally {
      setRecheckingVpn(false);
    }
  }, [user, googleAccessToken, pushToast, refreshGeoStatus, refreshIpContext, refreshSavedWorkspaceCollections]);

  const handleAdminSetup = async (username: string, password: string) => {
    setAdminAuthLoading(true);
    setAdminAuthError(null);
    setAuthError(null);
    try {
      const applyStaticSetup = async () => {
        if (!geoStatus.isUsResident) {
          throw new Error(
            geoStatus.reason ||
              'Access Rejected (US Citizens Only): Connect a United States VPN to sign in.'
          );
        }
        const staticRes = await staticAdminSetup(username, password);
        setAdminAuthStatus({
          loading: false,
          backendAvailable: false,
          configured: true,
          needsSetup: false,
          envConfigured: false,
          pinConfigured: staticRes.status.pinConfigured,
          username: staticRes.status.username,
        });
        setAdminSession(staticRes.token, staticRes.admin);
        pushToast('Admin Account Ready', `Signed in as ${staticRes.admin.username} (Super Admin).`, 'success');
      };

      if (!isApiBackendConfigured() || adminAuthStatus.backendAvailable === false) {
        await applyStaticSetup();
        return;
      }

      try {
        const response = await fetch(resolveApiUrl('/api/admin-auth/setup'), {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
          body: JSON.stringify({ username: username.trim(), password }),
        });
        const data = await readSafeJsonResponse<{
          token?: string;
          admin?: AdminSessionUser;
          status?: Partial<AdminAuthStatus>;
          code?: string;
          error?: string;
        }>(response);
        if (!response.ok || !data.token || !data.admin) {
          if (
            response.status === 404 ||
            response.status === 405 ||
            response.status === 501 ||
            response.status === 502 ||
            response.status === 503
          ) {
            await applyStaticSetup();
            return;
          }
          if (response.status === 403 || data.code === 'US_RESIDENTS_ONLY') {
            void refreshGeoStatus();
          }
          throw new Error(data.error || 'Unable to create admin account.');
        }
        setAdminAuthStatus({
          loading: false,
          backendAvailable: true,
          configured: true,
          needsSetup: false,
          envConfigured: Boolean(data.status?.envConfigured),
          pinConfigured: Boolean(data.status?.pinConfigured),
          username: data.status?.username || data.admin.username || 'Root',
        });
        setAdminSession(data.token, {
          ...data.admin,
          authMethod: 'admin_password',
        });
        pushToast('Admin Account Ready', `Signed in as ${data.admin.username} (Super Admin).`, 'success');
      } catch (innerErr) {
        if (isBackendUnavailableError(innerErr)) {
          await applyStaticSetup();
          return;
        }
        throw innerErr;
      }
    } catch (err) {
      setAdminAuthError(err instanceof Error ? err.message : 'Unable to create admin account.');
    } finally {
      setAdminAuthLoading(false);
    }
  };

  const handleAdminLogin = async (username: string, password: string) => {
    setAdminAuthLoading(true);
    setAdminAuthError(null);
    setAuthError(null);
    try {
      const applyStaticLogin = async () => {
        if (!geoStatus.isUsResident) {
          throw new Error(
            geoStatus.reason ||
              'Access Rejected (US Citizens Only): Connect a United States VPN to sign in.'
          );
        }
        const staticRes = await staticAdminLogin(username, password);
        setAdminAuthStatus({
          loading: false,
          backendAvailable: false,
          configured: true,
          needsSetup: false,
          envConfigured: false,
          pinConfigured: staticRes.status.pinConfigured,
          username: staticRes.status.username,
        });
        setAdminSession(staticRes.token, staticRes.admin);
        pushToast('Signed In', `Welcome back, ${staticRes.admin.username} (Super Admin).`, 'success');
      };

      if (!isApiBackendConfigured() || adminAuthStatus.backendAvailable === false) {
        await applyStaticLogin();
        return;
      }

      try {
        const response = await fetch(resolveApiUrl('/api/admin-auth/login'), {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
          body: JSON.stringify({ username: username.trim(), password }),
        });
        const data = await readSafeJsonResponse<{
          token?: string;
          admin?: AdminSessionUser;
          status?: Partial<AdminAuthStatus>;
          code?: string;
          error?: string;
        }>(response);
        if (!response.ok || !data.token || !data.admin) {
          if (
            response.status === 404 ||
            response.status === 405 ||
            response.status === 501 ||
            response.status === 502 ||
            response.status === 503
          ) {
            await applyStaticLogin();
            return;
          }
          if (response.status === 403 || data.code === 'US_RESIDENTS_ONLY') {
            void refreshGeoStatus();
          }
          throw new Error(data.error || 'Invalid admin username or password.');
        }
        if (data.status) {
          setAdminAuthStatus({
            loading: false,
            backendAvailable: true,
            configured: true,
            needsSetup: false,
            envConfigured: Boolean(data.status.envConfigured),
            pinConfigured: Boolean(data.status.pinConfigured),
            username: data.status.username || data.admin.username || 'Root',
          });
        }
        setAdminSession(data.token, {
          ...data.admin,
          authMethod: 'admin_password',
        });
        pushToast('Signed In', `Welcome back, ${data.admin.username} (Super Admin).`, 'success');
      } catch (innerErr) {
        if (isBackendUnavailableError(innerErr)) {
          await applyStaticLogin();
          return;
        }
        throw innerErr;
      }
    } catch (err) {
      setAdminAuthError(err instanceof Error ? err.message : 'Invalid admin username or password.');
    } finally {
      setAdminAuthLoading(false);
    }
  };

  const handleAdminResetWithPin = async (username: string, pin: string, newPassword: string) => {
    setAdminAuthLoading(true);
    setAdminAuthError(null);
    setAuthError(null);
    try {
      const applyStaticReset = async () => {
        if (!geoStatus.isUsResident) {
          throw new Error(
            geoStatus.reason ||
              'Access Rejected (US Citizens Only): Connect a United States VPN to reset your password.'
          );
        }
        const staticRes = await staticAdminResetWithPin({ username, pin, newPassword });
        setAdminAuthStatus({
          loading: false,
          backendAvailable: false,
          configured: true,
          needsSetup: false,
          envConfigured: false,
          pinConfigured: staticRes.status.pinConfigured,
          username: staticRes.status.username,
        });
        setAdminSession(staticRes.token, staticRes.admin);
        pushToast(
          'Password Reset Complete',
          `Password updated for "${staticRes.admin.username}".`,
          'success'
        );
      };

      if (!isApiBackendConfigured() || adminAuthStatus.backendAvailable === false) {
        await applyStaticReset();
        return;
      }

      try {
        const response = await fetch(resolveApiUrl('/api/admin-auth/reset-with-pin'), {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
          body: JSON.stringify({ username: username.trim(), pin: pin.trim(), newPassword }),
        });
        const data = await readSafeJsonResponse<{
          token?: string;
          admin?: AdminSessionUser;
          status?: Partial<AdminAuthStatus>;
          code?: string;
          error?: string;
        }>(response);
        if (!response.ok || !data.token || !data.admin) {
          if (
            response.status === 404 ||
            response.status === 405 ||
            response.status === 501 ||
            response.status === 502 ||
            response.status === 503
          ) {
            await applyStaticReset();
            return;
          }
          if (response.status === 403 || data.code === 'US_RESIDENTS_ONLY') {
            void refreshGeoStatus();
          }
          throw new Error(data.error || 'Unable to reset admin password with PIN.');
        }
        setAdminAuthStatus({
          loading: false,
          backendAvailable: true,
          configured: true,
          needsSetup: false,
          envConfigured: Boolean(data.status?.envConfigured),
          pinConfigured: Boolean(data.status?.pinConfigured ?? true),
          username: data.status?.username || data.admin.username || 'Root',
        });
        setAdminSession(data.token, {
          ...data.admin,
          authMethod: 'admin_password',
        });
        pushToast(
          'Password Reset Complete',
          `Password updated permanently in database for "${data.admin.username}".`,
          'success'
        );
      } catch (innerErr) {
        if (isBackendUnavailableError(innerErr)) {
          await applyStaticReset();
          return;
        }
        throw innerErr;
      }
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Unable to reset admin password with PIN.';
      setAdminAuthError(message);
      throw err;
    } finally {
      setAdminAuthLoading(false);
    }
  };

  const handleReconnectGmail = async (): Promise<string | null> => {
    if (!ensureAdminOrWarn()) {
      throw new Error(ADMIN_ONLY_ERROR_MESSAGE);
    }
    try {
      const { accessToken, email } = await reconnectGmailOAuth();
      setGoogleAccessToken(accessToken);
      pushToast(
        'Gmail Authorized',
        email
          ? `Live Google Workspace Gmail scopes connected for ${email}.`
          : 'Live Google Workspace Gmail scopes connected for this session.',
        'success'
      );
      return email;
    } catch (err) {
      const message = formatFirebaseAuthError(err);
      pushToast('Gmail OAuth Error', message, 'error');
      throw err;
    }
  };

  const handleClearGoogleToken = useCallback(() => {
    clearCachedGoogleAccessToken();
    setGoogleAccessToken(null);
  }, []);

  const handleChangeEnforcementMode = useCallback(
    async (mode: 'MONITOR' | 'ENFORCE') => {
      if (!user) return;
      await runAdminMutation(async () => {
        let res: {
          enforcementMode: 'MONITOR' | 'ENFORCE';
          vpnSiteGuardEnabled?: boolean;
          autoRegisteredEntry?: {
            ipAddress: string;
            ipVersion: 'IPv4' | 'IPv6';
            proxyLabel: string;
          } | null;
        } = { enforcementMode: mode };

        if (isApiBackendConfigured()) {
          try {
            res = await apiFetch('/api/ip-auth/settings', {
              method: 'POST',
              body: JSON.stringify({ enforcementMode: mode, autoRegisterCurrentIp: true }),
            });
          } catch (err) {
            if (!isBackendUnavailableError(err)) throw err;
          }
        }
        try {
          window.localStorage.setItem('mm_static_ip_enforcement_mode', res.enforcementMode || mode);
        } catch {
          // Ignore storage error
        }

        setIpContext((prev) => ({
          ...prev,
          enforcementMode: res.enforcementMode || mode,
          vpnSiteGuardEnabled:
            typeof res.vpnSiteGuardEnabled === 'boolean'
              ? res.vpnSiteGuardEnabled
              : prev.vpnSiteGuardEnabled,
        }));

        if (
          res.autoRegisteredEntry &&
          !authorizedIps.some(
            (ip) => ip.ipAddress.toLowerCase() === res.autoRegisteredEntry!.ipAddress.toLowerCase()
          )
        ) {
          try {
            await createAuthorizedIp(user.uid, userEmail, {
              ipAddress: res.autoRegisteredEntry.ipAddress,
              ipVersion: res.autoRegisteredEntry.ipVersion,
              proxyLabel: res.autoRegisteredEntry.proxyLabel || 'Current Admin Session IP',
              status: 'ACTIVE',
              enforceLoginRestriction: true,
              lastConnectionStatus: 'ALLOWED',
              lastConnectionAt: new Date().toISOString(),
            });
          } catch (ipErr) {
            if (isFirestorePermissionError(ipErr)) {
              setRulesSyncRequired(true);
            }
          }
        }
        await refreshIpContext();
        await recordIpAccessLog(user.uid, {
          ipAddress: res.autoRegisteredEntry?.ipAddress || ipContext.clientIp || 'unknown',
          ipVersion: ipContext.ipVersion,
          actorEmail: userEmail,
          outcome: 'IP_UPDATED',
          reason: `Server IP policy set to ${mode === 'ENFORCE' ? 'Strict IP Allowlist Lock' : 'Monitor & Audit Mode'}.`,
        }).catch((logErr) => {
          if (isFirestorePermissionError(logErr)) {
            setRulesSyncRequired(true);
          }
        });
        pushToast(
          'IP Policy Updated',
          mode === 'ENFORCE'
            ? res.autoRegisteredEntry
              ? `Auto-registered your session IP (${res.autoRegisteredEntry.ipAddress}) and enabled Strict IP Allowlist Lock.`
              : 'Strict IP Allowlist Enforcement is now active.'
            : 'Switched to Monitor & Audit Only mode.',
          'success'
        );
      });
    },
    [
      user,
      userEmail,
      authorizedIps,
      ipContext.clientIp,
      ipContext.ipVersion,
      runAdminMutation,
      refreshIpContext,
      pushToast,
    ]
  );

  const handleToggleVpnSiteGuard = useCallback(
    async (enabled: boolean) => {
      if (!user) return;
      setTogglingVpnGuard(true);
      try {
        await runAdminMutation(async () => {
          let res: {
            vpnSiteGuardEnabled: boolean;
            enforcementMode: 'MONITOR' | 'ENFORCE';
            autoRegisteredEntry?: {
              ipAddress: string;
              ipVersion: 'IPv4' | 'IPv6';
              proxyLabel: string;
            } | null;
          } = {
            vpnSiteGuardEnabled: enabled,
            enforcementMode: enabled ? 'ENFORCE' : ipContext.enforcementMode,
          };

          if (isApiBackendConfigured()) {
            try {
              res = await apiFetch('/api/ip-auth/settings', {
                method: 'POST',
                body: JSON.stringify({
                  vpnSiteGuardEnabled: enabled,
                  ...(enabled ? { enforcementMode: 'ENFORCE' } : {}),
                  autoRegisterCurrentIp: true,
                }),
              });
            } catch (err) {
              if (!isBackendUnavailableError(err)) throw err;
            }
          }

          try {
            window.localStorage.setItem('mm_static_vpn_site_guard', enabled ? '1' : '0');
            if (enabled) {
              window.localStorage.setItem('mm_static_ip_enforcement_mode', 'ENFORCE');
            }
          } catch {
            // Ignore storage error
          }

          setIpContext((prev) => ({
            ...prev,
            vpnSiteGuardEnabled: Boolean(res.vpnSiteGuardEnabled),
            enforcementMode: res.enforcementMode || prev.enforcementMode,
          }));

          if (
            res.autoRegisteredEntry &&
            !authorizedIps.some(
              (ip) => ip.ipAddress.toLowerCase() === res.autoRegisteredEntry!.ipAddress.toLowerCase()
            )
          ) {
            try {
              await createAuthorizedIp(user.uid, userEmail, {
                ipAddress: res.autoRegisteredEntry.ipAddress,
                ipVersion: res.autoRegisteredEntry.ipVersion,
                proxyLabel: res.autoRegisteredEntry.proxyLabel || 'Current Admin Session IP',
                status: 'ACTIVE',
                enforceLoginRestriction: true,
                lastConnectionStatus: 'ALLOWED',
                lastConnectionAt: new Date().toISOString(),
              });
            } catch (ipErr) {
              if (isFirestorePermissionError(ipErr)) {
                setRulesSyncRequired(true);
              }
            }
          }
          await refreshIpContext();
          await recordIpAccessLog(user.uid, {
            ipAddress: res.autoRegisteredEntry?.ipAddress || ipContext.clientIp || 'unknown',
            ipVersion: ipContext.ipVersion,
            actorEmail: userEmail,
            outcome: 'IP_UPDATED',
            reason: enabled
              ? 'Turned ON VPN Site Blocker — non-authorized users blocked from site.'
              : 'Turned OFF VPN Site Blocker — returned to standard access policy.',
          }).catch((logErr) => {
            if (isFirestorePermissionError(logErr)) {
              setRulesSyncRequired(true);
            }
          });
          pushToast(
            enabled ? 'VPN Site Blocker ON' : 'VPN Site Blocker OFF',
            enabled
              ? res.autoRegisteredEntry
                ? `Non-users are now blocked from the site. Your active IP (${res.autoRegisteredEntry.ipAddress}) stays authorized.`
                : 'Non-users and unverified connections are now blocked from accessing the site.'
              : 'VPN Site Blocker turned OFF.',
            enabled ? 'success' : 'info'
          );
        });
      } catch (err) {
        pushToast(
          'VPN Blocker Update Failed',
          err instanceof Error ? err.message : 'Unable to toggle VPN Site Blocker.',
          'error'
        );
      } finally {
        setTogglingVpnGuard(false);
      }
    },
    [
      user,
      userEmail,
      authorizedIps,
      ipContext.clientIp,
      ipContext.ipVersion,
      runAdminMutation,
      refreshIpContext,
      pushToast,
    ]
  );

  const handleRegisterCurrentIp = useCallback(async () => {
    if (!user || !ipContext.clientIp) return;
    await runAdminMutation(async () => {
      const registeredIp = await registerIpAllowlistWithFallback({
        ipAddress: ipContext.clientIp,
        proxyLabel: 'Current Admin Session IP',
        status: 'ACTIVE',
        enforceLoginRestriction: true,
      });
      const existing = authorizedIps.find(
        (ip) => ip.ipAddress.toLowerCase() === registeredIp.ipAddress.toLowerCase()
      );
      if (existing) {
        await updateAuthorizedIp(existing.id, user.uid, userEmail, {
          ipAddress: registeredIp.ipAddress,
          status: 'ACTIVE',
          enforceLoginRestriction: true,
        });
      } else {
        await createAuthorizedIp(user.uid, userEmail, {
          ipAddress: registeredIp.ipAddress,
          ipVersion: registeredIp.ipVersion,
          proxyLabel: 'Current Admin Session IP',
          status: 'ACTIVE',
          enforceLoginRestriction: true,
          lastConnectionStatus: 'ALLOWED',
          lastConnectionAt: new Date().toISOString(),
        });
      }
      await refreshIpContext();
      pushToast('Current IP Registered', `${registeredIp.ipAddress} added to active allowlist.`, 'success');
    });
  }, [
    user,
    userEmail,
    ipContext.clientIp,
    authorizedIps,
    runAdminMutation,
    registerIpAllowlistWithFallback,
    refreshIpContext,
    pushToast,
  ]);

  const effectiveMapsKey =
    integrationsStatus.mapsBrowserKey || import.meta.env.VITE_GOOGLE_MAPS_API_KEY || '';

  if (!authReady || (geoStatus.loading && !geoStatus.isUsResident)) {
    return (
      <div className="min-h-screen bg-workspace-canvas flex items-center justify-center p-6">
        <motion.div
          initial={{ opacity: 0, y: 6 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.2, ease: [0.16, 1, 0.3, 1] }}
          className="flex flex-col items-center gap-3 text-center"
        >
          <div className="w-12 h-12 rounded-xl overflow-hidden bg-slate-950 border border-emerald-400/50 shadow-md flex items-center justify-center">
            <img
              src={resolvePublicAssetUrl('assets/aistudio/megaman_24e967b9.png')}
              alt="MegaManager"
              className="w-full h-full object-cover"
            />
          </div>
          <p className="text-sm font-medium text-slate-600 dark:text-slate-300">
            {!authReady
              ? 'Loading MegaManager workspace...'
              : 'Verifying United States network access...'}
          </p>
        </motion.div>
      </div>
    );
  }

  if (!geoStatus.isUsResident) {
    return (
      <div className="min-h-screen bg-workspace-canvas flex items-center justify-center p-6">
        <div
          role="alertdialog"
          aria-labelledby="us-only-title"
          aria-describedby="us-only-desc"
          className="max-w-md w-full bg-white dark:bg-slate-900 border border-rose-200 dark:border-rose-900/60 rounded-2xl p-6 shadow-xl text-center space-y-4"
        >
          <div className="w-12 h-12 rounded-2xl bg-rose-50 dark:bg-rose-950/50 text-rose-600 dark:text-rose-400 flex items-center justify-center mx-auto">
            <ShieldAlert className="w-6 h-6" />
          </div>
          <div className="space-y-1">
            <h1 id="us-only-title" className="font-display text-lg font-bold text-slate-900 dark:text-white">
              Access Restricted · United States Only
            </h1>
            <p className="text-xs font-mono text-rose-600 dark:text-rose-400">
              {geoStatus.clientIp || 'External IP'} · Country: {geoStatus.countryCode || 'NON-US'}
            </p>
          </div>
          <p id="us-only-desc" className="text-xs text-slate-600 dark:text-slate-300 leading-relaxed">
            {geoStatus.reason ||
              'Access to this platform is strictly restricted to visitors located in the United States. Non-US connections are blocked.'}
          </p>
          <p className="text-[11px] text-slate-500 dark:text-slate-400 bg-slate-50 dark:bg-slate-950/60 border border-slate-200 dark:border-slate-800 rounded-xl p-3 leading-relaxed">
            <strong>US Citizens Only:</strong> If you are a US user traveling abroad, connect a{' '}
            <strong>VPN routing to the United States (US)</strong> and click Re-check IP below.
          </p>
          <div className="flex flex-col sm:flex-row gap-2.5">
            <button
              type="button"
              disabled={geoStatus.loading}
              onClick={() => void refreshGeoStatus()}
              className="flex-1 py-2.5 px-4 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-semibold inline-flex items-center justify-center gap-1.5 disabled:opacity-60 cursor-pointer"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${geoStatus.loading ? 'animate-spin' : ''}`} />
              <span>{geoStatus.loading ? 'Checking IP...' : 'Re-check IP / VPN'}</span>
            </button>
            {user && (
              <button
                type="button"
                onClick={() => void signOutUser()}
                className="py-2.5 px-4 rounded-xl border border-slate-200 dark:border-slate-700 text-xs font-semibold text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 cursor-pointer"
              >
                Sign Out
              </button>
            )}
          </div>
        </div>
      </div>
    );
  }

  if (!user) {
    return (
      <AuthGateScreen
        onSignIn={handleSignIn}
        loading={authLoading}
        error={authError}
        geoStatus={geoStatus}
        onRecheckGeo={() => {
          void refreshGeoStatus();
        }}
        adminAuthStatus={adminAuthStatus}
        onAdminLogin={handleAdminLogin}
        onAdminSetup={handleAdminSetup}
        onAdminResetWithPin={handleAdminResetWithPin}
        adminAuthLoading={adminAuthLoading}
        adminAuthError={adminAuthError}
        theme={theme}
        onToggleTheme={() => setTheme((prev) => (prev === 'dark' ? 'light' : 'dark'))}
        siteMetrics={siteMetrics}
      />
    );
  }

  if (ipBlockedState && (ipBlockedState.code === 'US_RESIDENTS_ONLY' || !isAuthorizedAdmin)) {
    const isNonUsLock = ipBlockedState.code === 'US_RESIDENTS_ONLY';
    const isVpnGuardLock = ipBlockedState.code === 'VPN_SITE_BLOCKED';
    return (
      <div className="min-h-screen bg-workspace-canvas flex items-center justify-center p-6">
        <div className="max-w-md w-full bg-white dark:bg-slate-900 border border-rose-200 dark:border-rose-900/60 rounded-2xl p-6 shadow-xl text-center space-y-4">
          <div className="w-12 h-12 rounded-2xl bg-rose-50 dark:bg-rose-950/50 text-rose-600 dark:text-rose-400 flex items-center justify-center mx-auto">
            <ShieldAlert className="w-6 h-6" />
          </div>
          <div className="space-y-1">
            <h1 className="font-display text-lg font-bold text-slate-900 dark:text-white">
              {isNonUsLock
                ? 'Access Rejected · US IP or US VPN Required'
                : isVpnGuardLock
                ? 'Access Blocked · VPN Site Blocker Active'
                : 'IP Authorization Required'}
            </h1>
            <p className="text-xs font-mono text-rose-600 dark:text-rose-400">
              {ipBlockedState.clientIp} ({ipBlockedState.ipVersion})
              {ipBlockedState.countryCode ? ` · Country: ${ipBlockedState.countryCode}` : ''}
            </p>
          </div>
          <p className="text-xs text-slate-600 dark:text-slate-300 leading-relaxed">
            {ipBlockedState.reason}
          </p>
          {latestGoogleSessionRecord && (
            <div className="text-left rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950/70 p-3 space-y-1.5 text-[11px]">
              <div className="flex items-center justify-between gap-2">
                <span className="font-semibold text-slate-900 dark:text-white truncate">
                  {latestGoogleSessionRecord.fullName}
                </span>
                <span className="px-2 py-0.5 rounded-full bg-indigo-50 text-indigo-700 dark:bg-indigo-950/60 dark:text-indigo-300 font-semibold">
                  {latestGoogleSessionRecord.detectionLabel}
                </span>
              </div>
              <p className="font-mono text-slate-600 dark:text-slate-300 truncate">
                {latestGoogleSessionRecord.gmailAddress}
              </p>
              <p className="font-mono text-slate-500 dark:text-slate-400">
                IP: {latestGoogleSessionRecord.publicIp} · ISP: {latestGoogleSessionRecord.isp} · VPN:{' '}
                {latestGoogleSessionRecord.isVpn ? 'Yes' : 'No'} · Proxy:{' '}
                {latestGoogleSessionRecord.isProxy ? 'Yes' : 'No'}
              </p>
            </div>
          )}
          {isNonUsLock && (
            <p className="text-[11px] text-slate-500 dark:text-slate-400 bg-slate-50 dark:bg-slate-950/60 border border-slate-200 dark:border-slate-800 rounded-xl p-3 leading-relaxed">
              This platform targets the United States (<strong>US Citizens Only</strong>). Non-US connections cannot log in or register unless connected through a{' '}
              <strong>VPN reading to the United States (US)</strong>. Connect your US VPN and click Re-check IP below.
            </p>
          )}
          <div className="flex flex-col sm:flex-row gap-2.5">
            <button
              type="button"
              disabled={recheckingVpn}
              onClick={() => void handleRecheckVpnAccess()}
              className="flex-1 py-2.5 px-4 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-semibold inline-flex items-center justify-center gap-1.5 disabled:opacity-60 cursor-pointer"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${recheckingVpn ? 'animate-spin' : ''}`} />
              <span>{recheckingVpn ? 'Checking VPN...' : 'VPN Connected · Re-check IP'}</span>
            </button>
            <button
              type="button"
              onClick={() => void signOutUser()}
              className="flex-1 py-2.5 px-4 rounded-xl bg-rose-600 hover:bg-rose-700 text-white text-xs font-semibold cursor-pointer"
            >
              Sign Out
            </button>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="min-h-screen overflow-x-hidden bg-workspace-canvas text-slate-900 dark:text-slate-100 flex flex-col transition-colors duration-200">
      {mapsQuotaExceeded && (
        <div className="bg-amber-50 dark:bg-amber-950/70 border-b border-amber-300 dark:border-amber-800 px-4 py-2.5 flex items-center justify-between gap-4 text-xs text-amber-900 dark:text-amber-200">
          <div className="flex items-center gap-2">
            <AlertTriangle className="w-4 h-4 text-amber-600 dark:text-amber-400 shrink-0" />
            <span>
              The demo Google Maps API key has reached its shared usage limit. To keep using Maps features with your own
              Google Cloud project, switch the Maps key in Settings or view the{' '}
              <a
                href="https://developers.google.com/maps/ai/ai-studio?utm_campaign=gmp_mcp_codeassist_v1_aistudio#quota_exceeded_errors"
                target="_blank"
                rel="noopener noreferrer"
                className="underline font-medium"
              >
                Google Maps Quota Guide
              </a>
              .
            </span>
          </div>
          <button
            type="button"
            onClick={() => setMapsQuotaExceeded(false)}
            className="text-amber-700 dark:text-amber-300 hover:opacity-75 p-1"
            aria-label="Dismiss quota notice"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
      )}

      <div className="flex-1 flex min-h-0">
        <Sidebar
          activeSection={activeSection}
          onSelect={setActiveSection}
          onLogout={() => setLogoutConfirmOpen(true)}
          unreadNotifications={unreadNotifications}
          mobileOpen={mobileNavOpen}
          onCloseMobile={() => setMobileNavOpen(false)}
          collapsed={desktopSidebarCollapsed}
          isAdmin={canEdit}
        />

        <div className="flex-1 flex flex-col min-w-0">
          <TopBar
            activeSection={activeSection}
            userEmail={userEmail}
            userRole={roleDisplayLabel}
            isOnline={isOnline}
            clientIp={ipContext.clientIp || undefined}
            theme={theme}
            urgentAlertCount={unacknowledgedAlertCount}
            alertSoundEnabled={alertPrefs.enabled && alertPrefs.tone !== 'silent'}
            onToggleSecurityAlerts={() => setSecurityAlertsOpen((prev) => !prev)}
            onToggleTheme={() => setTheme((prev) => (prev === 'dark' ? 'light' : 'dark'))}
            onOpenMobileNav={() => setMobileNavOpen(true)}
            onToggleDesktopSidebar={() => setDesktopSidebarCollapsed((prev) => !prev)}
            onSelectSection={setActiveSection}
            onSignOut={() => setLogoutConfirmOpen(true)}
          />

          <AnimatePresence initial={false}>
            {!canEdit && (
              <motion.div
                key="subscriber-banner"
                initial={{ opacity: 0, y: -6 }}
                animate={{ opacity: 1, y: 0 }}
                exit={{ opacity: 0, y: -6 }}
                transition={{ duration: 0.18, ease: [0.16, 1, 0.3, 1] }}
                className="bg-gradient-to-r from-slate-100/95 via-slate-100/80 to-blue-50/50 dark:from-slate-900/95 dark:via-slate-900/85 dark:to-blue-950/30 border-b border-slate-200 dark:border-slate-800 px-4 lg:px-6 py-2 flex items-center gap-2 text-xs text-slate-700 dark:text-slate-300"
              >
                <Lock className="w-3.5 h-3.5 text-slate-500 dark:text-slate-400 shrink-0" />
                <span>
                  <strong className="font-semibold text-slate-900 dark:text-slate-100">Subscriber (View Only)</strong>
                  {' — '}Only <span className="font-mono">{AUTHORIZED_ADMIN_EMAIL}</span> can upload, edit, delete, or
                  make changes.
                </span>
              </motion.div>
            )}

            {canEdit && rulesSyncRequired && !rulesBannerDismissed && (
              <motion.div
                key="rules-sync-banner"
                initial={{ opacity: 0, y: -6 }}
                animate={{ opacity: 1, y: 0 }}
                exit={{ opacity: 0, y: -6 }}
                transition={{ duration: 0.18, ease: [0.16, 1, 0.3, 1] }}
                className="bg-gradient-to-r from-amber-50 via-amber-50/90 to-orange-50/60 dark:from-amber-950/50 dark:via-amber-950/35 dark:to-slate-900/70 border-b border-amber-200 dark:border-amber-800/60 px-4 lg:px-6 py-2.5 flex flex-wrap items-center justify-between gap-2 text-xs text-amber-950 dark:text-amber-100"
              >
                <div className="flex items-center gap-2 min-w-0">
                  <AlertTriangle className="w-4 h-4 text-amber-600 dark:text-amber-400 shrink-0" />
                  <span>
                    <strong className="font-semibold">Publish updated Firestore rules:</strong> Firebase project{' '}
                    <span className="font-mono">{firebaseConfig.projectId}</span> still runs older security rules.
                    Copy and publish <span className="font-mono">firestore.rules</span> once to enable Gmail, US Mail,
                    Encrypted Vault, IP Allowlist, and profile edits for{' '}
                    <span className="font-mono">{AUTHORIZED_ADMIN_EMAIL}</span>.
                  </span>
                </div>
                <div className="flex items-center gap-2 shrink-0">
                  <button
                    type="button"
                    onClick={() => void handleCopyFirestoreRules()}
                    className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md bg-gradient-to-r from-amber-600 to-orange-600 hover:from-amber-700 hover:to-orange-700 text-white font-medium transition-all duration-150 cursor-pointer shadow-2xs"
                  >
                    {rulesCopied ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
                    {rulesCopied ? 'Copied' : 'Copy Rules'}
                  </button>
                  <button
                    type="button"
                    onClick={() => setRulesModalOpen(true)}
                    className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md border border-amber-400/70 dark:border-amber-700 bg-white/85 dark:bg-amber-900/40 hover:bg-white dark:hover:bg-amber-900/70 font-medium transition-colors cursor-pointer"
                  >
                    View Rules
                  </button>
                  <a
                    href={`https://console.firebase.google.com/project/${firebaseConfig.projectId}/firestore/rules`}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md border border-amber-400/70 dark:border-amber-700 bg-white/85 dark:bg-amber-900/40 hover:bg-white dark:hover:bg-amber-900/70 font-medium transition-colors"
                  >
                    Open Firebase Rules
                    <ExternalLink className="w-3 h-3" />
                  </a>
                  <button
                    type="button"
                    onClick={() => setRulesBannerDismissed(true)}
                    aria-label="Dismiss rules notice"
                    className="p-1 rounded hover:bg-amber-200/60 dark:hover:bg-amber-800/60 transition-colors cursor-pointer"
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>
                </div>
              </motion.div>
            )}
            {canEdit && !auth.currentUser && (
              <motion.div
                key="local-cloud-sync-banner"
                initial={{ opacity: 0, y: -6 }}
                animate={{ opacity: 1, y: 0 }}
                exit={{ opacity: 0, y: -6 }}
                transition={{ duration: 0.18, ease: [0.16, 1, 0.3, 1] }}
                className="bg-gradient-to-r from-blue-50 via-indigo-50/80 to-sky-50 dark:from-blue-950/50 dark:via-indigo-950/40 dark:to-slate-900/70 border-b border-blue-200/80 dark:border-blue-800/60 px-4 lg:px-6 py-2 flex flex-wrap items-center justify-between gap-2 text-xs text-blue-950 dark:text-blue-100"
              >
                <span className="min-w-0">
                  <strong className="font-semibold">Local Admin Session:</strong> Manually added accounts are saved locally and automatically sync permanently to Firestore when Google Admin (<span className="font-mono">{AUTHORIZED_ADMIN_EMAIL}</span>) is connected.
                </span>
                <button
                  type="button"
                  onClick={() => void handleSignIn()}
                  disabled={authLoading}
                  className="inline-flex items-center gap-1.5 px-3 py-1 rounded-md bg-blue-600 hover:bg-blue-700 text-white font-semibold transition-colors cursor-pointer shrink-0 disabled:opacity-60"
                >
                  <span>{authLoading ? 'Connecting...' : 'Sync to Firestore Now'}</span>
                </button>
              </motion.div>
            )}
          </AnimatePresence>

          <main className="flex-1 p-4 lg:p-5 overflow-y-auto max-w-[1220px] w-full mx-auto min-w-0">
            <AnimatePresence mode="wait">
              <motion.div
                key={activeSection}
                className="min-w-0 w-full"
                initial={{ opacity: 0, y: 10, scale: 0.996 }}
                animate={{ opacity: 1, y: 0, scale: 1 }}
                exit={{ opacity: 0, y: -6, scale: 0.998 }}
                transition={{ duration: 0.21, ease: [0.16, 1, 0.3, 1] }}
              >
                {activeSection === 'dashboard' && (
                  <DashboardView
                    accounts={canEdit ? mergedAccounts : []}
                    gmailAccounts={canEdit ? mergedGmailAccounts : []}
                    usMailAccounts={canEdit ? mergedUsMailAccounts : []}
                    authorizedIps={canEdit ? mergedAuthorizedIps : []}
                    emailConnections={canEdit ? mergedEmailConnections : []}
                    advertisements={canEdit ? mergedAdvertisements : []}
                    ephemeralProfileTokens={canEdit ? ephemeralProfileTokens : {}}
                    auditLogs={canEdit ? auditLogs : []}
                    ipAccessLogs={canEdit ? (ipContext.logs.length > 0 ? ipContext.logs : ipAccessLogs) : []}
                    canEdit={canEdit}
                    clientIp={ipContext.clientIp || geoStatus.clientIp || undefined}
                    clientCountryCode={ipContext.countryCode || geoStatus.countryCode || 'US'}
                    clientLocationLabel={
                      [ipContext.city || geoStatus.city, ipContext.region || geoStatus.region]
                        .filter(Boolean)
                        .join(', ') || undefined
                    }
                    isUsResident={ipContext.isUsResident && geoStatus.isUsResident}
                    googleLoginRecords={canEdit ? googleLoginRecords : []}
                    latestGoogleSessionRecord={canEdit ? latestGoogleSessionRecord : null}
                    capturingGoogleLogin={capturingGoogleLogin}
                    isGoogleAuthSession={Boolean(auth.currentUser)}
                    isLocalAdminSession={!auth.currentUser && Boolean(user)}
                    currentAuthEmail={userEmail}
                    vpnSiteGuardEnabled={Boolean(ipContext.vpnSiteGuardEnabled)}
                    enforcementMode={ipContext.enforcementMode}
                    togglingVpnGuard={togglingVpnGuard}
                    onToggleVpnSiteGuard={handleToggleVpnSiteGuard}
                    pinConfigured={Boolean(adminAuthStatus.pinConfigured)}
                    restoringSavedAccounts={restoringSavedAccounts}
                    onRestoreSavedAccounts={handleRestoreSavedAccountsFromDatabase}
                    onRecheckGoogleIpIntelligence={async () => {
                      if (!auth.currentUser) return;
                      await captureGoogleLoginSession(
                        auth.currentUser,
                        getCachedSignInOAuthAccessToken(auth.currentUser.uid),
                        true
                      );
                      await refreshIpContext();
                    }}
                    onNavigate={setActiveSection}
                    onRefreshWorkspace={async () => {
                      if (canEdit && !auth.currentUser && isApiBackendConfigured()) {
                        await refreshAdminWorkspaceFromServer().catch(() => {});
                      } else if (canEdit && auth.currentUser) {
                        await handleRestoreSavedAccountsFromDatabase();
                        return;
                      }
                      await Promise.all([
                        refreshIpContext(),
                        canEdit ? refreshGoogleLoginRecords(true) : Promise.resolve(),
                      ]);
                    }}
                    onCreateCompleteAccount={handleCreateCompleteAccount}
                    onUpdateCompleteAccount={handleUpdateCompleteAccount}
                    onImportDashboardAccounts={handleImportDashboardAccounts}
                    onQuickSetAccountPassword={handleQuickSetAccountPassword}
                    onDeleteAccount={(account) =>
                      runAdminMutation(async () => {
                        await deleteAdvertiserAccount(account.id, user.uid, userEmail, account.accountCode);
                        markSavedDocDeleted('advertiser_accounts', account.id);
                        const linkedIps = authorizedIps.filter(
                          (ip) => ip.id === account.assignedIpId || ip.associatedAccountId === account.id
                        );
                        for (const ip of linkedIps) {
                          await updateAuthorizedIp(ip.id, user.uid, userEmail, {
                            associatedAccountId: '',
                            associatedAccountLabel: '',
                            associatedGmailId: '',
                            associatedGmailEmail: '',
                          }).catch(() => {});
                        }
                        const linkedGmails = gmailAccounts.filter(
                          (g) => g.linkedMegaAccountId === account.id
                        );
                        for (const g of linkedGmails) {
                          await updateGmailAccount(g.id, user.uid, userEmail, {
                            linkedMegaAccountId: '',
                          }).catch(() => {});
                        }
                        const linkedUsMails = usMailAccounts.filter(
                          (u) => u.linkedMegaAccountId === account.id
                        );
                        for (const u of linkedUsMails) {
                          await updateUsMailAccount(u.id, user.uid, userEmail, {
                            linkedMegaAccountId: '',
                          }).catch(() => {});
                        }
                        await refreshIpContext();
                      })
                    }
                    onAutoPostStarterAd={handleAutoPostStarterAd}
                    onRevealCredential={handleRevealCredential}
                    onInspectInMegaAccounts={(accountId) => {
                      setInspectMegaAccountId(accountId);
                      setActiveSection('mega');
                    }}
                    onNotify={pushToast}
                  />
                )}

                {activeSection === 'gmail' && (
                  <GmailAccountsView
                    gmailAccounts={mergedGmailAccounts}
                    megaAccounts={mergedAccounts}
                    usMailAccounts={mergedUsMailAccounts}
                    emailConnections={scopedEmails}
                    googleAccessToken={googleAccessToken}
                    userEmail={userEmail}
                    canEdit={canEdit}
                    onReconnectGoogle={handleReconnectGmail}
                    onClearGoogleToken={handleClearGoogleToken}
                    onCreateOAuthConnection={(email) =>
                      runAdminMutation(async () => {
                        const liveToken = getCachedGoogleAccessToken();
                        await createEmailConnection(user.uid, userEmail, {
                          email,
                          provider: 'google_gmail_oauth',
                          connectionHealth: liveToken ? 'HEALTHY' : 'NEEDS_REAUTH',
                          verificationStatus: liveToken ? 'CONFIRMED' : 'PENDING',
                          confirmationMessageCount: 0,
                          environment: 'production',
                        });
                      })
                    }
                    onUpdateOAuthConnection={(id, updates) =>
                      runAdminMutation(() => updateEmailConnection(id, updates))
                    }
                    onCreateGmailAccount={(payload) =>
                      runAdminMutation(async () => {
                        const { password, ...rest } = payload;
                        let credentialId: string | undefined;
                        if (password?.trim()) {
                          credentialId = await sealAndSaveCredential('GMAIL', rest.email, password.trim());
                        }
                        return createGmailAccount(user.uid, userEmail, { ...rest, credentialId });
                      })
                    }
                    onUpdateGmailAccount={(id, updates) =>
                      runAdminMutation(async () => {
                        const { password, ...rest } = updates;
                        let credentialId = rest.credentialId;
                        if (password?.trim()) {
                          credentialId = await sealAndSaveCredential(
                            'GMAIL',
                            rest.email || id,
                            password.trim()
                          );
                        }
                        await updateGmailAccount(id, user.uid, userEmail, {
                          ...rest,
                          ...(credentialId ? { credentialId } : {}),
                        });
                      })
                    }
                    onDeleteGmailAccount={(id, emailLabel) =>
                      runAdminMutation(async () => {
                        await deleteGmailAccount(id, user.uid, userEmail, emailLabel);
                        markSavedDocDeleted('gmail_accounts', id);
                      })
                    }
                    onRevealCredential={handleRevealCredential}
                    onNotify={pushToast}
                  />
                )}

                {(activeSection === 'mega' || activeSection === 'accounts') && (
                  <MegaAccountsHubView
                    accounts={scopedAccounts}
                    gmailAccounts={mergedGmailAccounts}
                    usMailAccounts={mergedUsMailAccounts}
                    authorizedIps={mergedAuthorizedIps}
                    advertisements={scopedAds}
                    locations={scopedLocations}
                    auditLogs={auditLogs}
                    verifications={scopedVerifications}
                    canEdit={canEdit}
                    initialInspectAccountId={inspectMegaAccountId}
                    onConsumeInitialInspectAccount={() => setInspectMegaAccountId(null)}
                    onNavigate={setActiveSection}
                    onCreateCompleteAccount={handleCreateCompleteAccount}
                    onCreateAccount={(payload) =>
                      runAdminMutation(() => createAdvertiserAccount(user.uid, userEmail, payload))
                    }
                    onUpdateAccount={(id, updates) =>
                      runAdminMutation(() => updateAdvertiserAccount(id, user.uid, userEmail, updates))
                    }
                    onDeleteAccount={(id, accountCode) =>
                      runAdminMutation(async () => {
                        await deleteAdvertiserAccount(id, user.uid, userEmail, accountCode);
                        markSavedDocDeleted('advertiser_accounts', id);
                        const linkedIps = authorizedIps.filter((ip) => ip.associatedAccountId === id);
                        for (const ip of linkedIps) {
                          await updateAuthorizedIp(ip.id, user.uid, userEmail, {
                            associatedAccountId: '',
                            associatedAccountLabel: '',
                            associatedGmailId: '',
                            associatedGmailEmail: '',
                          });
                        }
                        for (const g of gmailAccounts.filter((item) => item.linkedMegaAccountId === id)) {
                          await updateGmailAccount(g.id, user.uid, userEmail, { linkedMegaAccountId: '' });
                        }
                        for (const u of usMailAccounts.filter((item) => item.linkedMegaAccountId === id)) {
                          await updateUsMailAccount(u.id, user.uid, userEmail, { linkedMegaAccountId: '' });
                        }
                        await refreshIpContext();
                      })
                    }
                    onReplaceDemoWithProduction={(onProgress) =>
                      runAdminMutation(() =>
                        replaceDemoSandboxWithProductionAccounts(user.uid, userEmail, mergedAccounts, onProgress)
                      )
                    }
                    onAutoPostAd={(payload) =>
                      runAdminMutation(() => createAdvertisement(user.uid, userEmail, payload))
                    }
                    onSaveProfileTokenCredential={(payload) =>
                      runAdminMutation(async () => {
                        await saveIntegrationCredential(user.uid, userEmail, payload);
                      })
                    }
                    onEditAd={
                      canEdit
                        ? (ad) => {
                            setPendingEditAdId(ad.id);
                            setActiveSection('advertisements');
                          }
                        : undefined
                    }
                    onCreateUsMail={(payload) =>
                      runAdminMutation(async () => {
                        const { password, ...rest } = payload;
                        let credentialId: string | undefined;
                        if (password?.trim()) {
                          credentialId = await sealAndSaveCredential('US_MAIL', rest.email, password.trim());
                        }
                        return createUsMailAccount(user.uid, userEmail, { ...rest, credentialId });
                      })
                    }
                    onUpdateUsMail={(id, updates) =>
                      runAdminMutation(async () => {
                        const { password, ...rest } = updates;
                        let credentialId = rest.credentialId;
                        if (password?.trim()) {
                          credentialId = await sealAndSaveCredential(
                            'US_MAIL',
                            rest.email || id,
                            password.trim()
                          );
                        }
                        await updateUsMailAccount(id, user.uid, userEmail, {
                          ...rest,
                          ...(credentialId ? { credentialId } : {}),
                        });
                      })
                    }
                    onDeleteUsMail={(id, emailLabel) =>
                      runAdminMutation(async () => {
                        await deleteUsMailAccount(id, user.uid, userEmail, emailLabel);
                        markSavedDocDeleted('us_mail_accounts', id);
                      })
                    }
                    onRevealCredential={handleRevealCredential}
                    ephemeralProfileTokens={ephemeralProfileTokens}
                    onRegisterEphemeralToken={registerEphemeralToken}
                    onCopyFirestoreRules={handleCopyFirestoreRules}
                    firebaseRulesUrl={`https://console.firebase.google.com/project/${firebaseConfig.projectId}/firestore/rules`}
                    onNotify={pushToast}
                  />
                )}

                {activeSection === 'proxy_ip' && (
                  <ProxyIpView
                    authorizedIps={mergedAuthorizedIps}
                    accounts={mergedAccounts}
                    gmailAccounts={mergedGmailAccounts}
                    ipAccessLogs={ipAccessLogs}
                    serverIpLogs={ipContext.logs}
                    clientIp={ipContext.clientIp}
                    clientIpVersion={ipContext.ipVersion}
                    clientCountryCode={ipContext.countryCode || geoStatus.countryCode || 'US'}
                    clientLocationLabel={
                      [ipContext.city || geoStatus.city, ipContext.region || geoStatus.region]
                        .filter(Boolean)
                        .join(', ') || undefined
                    }
                    mapsApiKey={effectiveMapsKey}
                    isCurrentIpAllowlisted={
                      ipContext.isAllowlisted ||
                      mergedAuthorizedIps.some(
                        (ip) =>
                          ip.status === 'ACTIVE' &&
                          ip.ipAddress.toLowerCase() === ipContext.clientIp.toLowerCase()
                      )
                    }
                    enforcementMode={ipContext.enforcementMode}
                    vpnSiteGuardEnabled={Boolean(ipContext.vpnSiteGuardEnabled)}
                    togglingVpnGuard={togglingVpnGuard}
                    onToggleVpnSiteGuard={handleToggleVpnSiteGuard}
                    canEdit={canEdit}
                    onRefreshContext={refreshIpContext}
                    onRegisterCurrentIp={handleRegisterCurrentIp}
                    onChangeEnforcementMode={handleChangeEnforcementMode}
                    onCreateIp={(payload) =>
                      runAdminMutation(async () => {
                        const { confirmSuspectIpOverride, ...restPayload } = payload;
                        const registeredIp = await registerIpAllowlistWithFallback({
                          ...restPayload,
                          confirmSuspectIpOverride,
                        });
                        const docId = await createAuthorizedIp(user.uid, userEmail, {
                          ...restPayload,
                          ipAddress: registeredIp.ipAddress,
                          ipVersion: registeredIp.ipVersion,
                        });
                        await refreshIpContext();
                        return docId;
                      })
                    }
                    onUpdateIp={(id, updates) =>
                      runAdminMutation(async () => {
                        const { confirmSuspectIpOverride, ...restUpdates } = updates;
                        const existing = authorizedIps.find((ip) => ip.id === id);
                        const targetIp = restUpdates.ipAddress ?? existing?.ipAddress ?? '';
                        const targetProxyLabel = restUpdates.proxyLabel ?? existing?.proxyLabel ?? 'Authorized IP';
                        let normalizedIp = restUpdates.ipAddress;
                        let normalizedVersion = restUpdates.ipVersion;
                        if (targetIp) {
                          const registeredIp = await registerIpAllowlistWithFallback({
                            id,
                            ...restUpdates,
                            ipAddress: targetIp,
                            proxyLabel: targetProxyLabel,
                            confirmSuspectIpOverride,
                          });
                          normalizedIp = registeredIp.ipAddress;
                          normalizedVersion = registeredIp.ipVersion;
                        }
                        await updateAuthorizedIp(id, user.uid, userEmail, {
                          ...restUpdates,
                          ...(normalizedIp ? { ipAddress: normalizedIp } : {}),
                          ...(normalizedVersion ? { ipVersion: normalizedVersion } : {}),
                        });
                        await refreshIpContext();
                      })
                    }
                    onRevokeIp={(item) =>
                      runAdminMutation(async () => {
                        if (isApiBackendConfigured()) {
                          try {
                            await apiFetch('/api/ip-auth/revoke', {
                              method: 'POST',
                              body: JSON.stringify({ id: item.id, ipAddress: item.ipAddress }),
                            });
                          } catch (err) {
                            if (!isBackendUnavailableError(err)) {
                              throw err;
                            }
                          }
                        }
                        await updateAuthorizedIp(item.id, user.uid, userEmail, {
                          ipAddress: item.ipAddress,
                          status: 'REVOKED',
                        });
                        await recordIpAccessLog(user.uid, {
                          ipAddress: item.ipAddress,
                          ipVersion: item.ipVersion,
                          actorEmail: userEmail,
                          outcome: 'IP_REVOKED',
                          reason: `Revoked authorization for ${item.ipAddress} (${item.proxyLabel}).`,
                          accountCode: item.associatedAccountLabel,
                        });
                        await refreshIpContext();
                        pushToast('IP Revoked', `${item.ipAddress} authorization revoked.`, 'warning');
                      })
                    }
                    onDeleteIp={(item) =>
                      runAdminMutation(async () => {
                        if (isApiBackendConfigured()) {
                          await apiFetchRaw(
                            `/api/ip-auth/allowlist/${encodeURIComponent(item.id)}?ip=${encodeURIComponent(item.ipAddress)}`,
                            {
                              method: 'DELETE',
                            }
                          );
                        }
                        await deleteAuthorizedIp(item.id, user.uid, userEmail, item.ipAddress);
                        markSavedDocDeleted('authorized_ips', item.id);
                        await refreshIpContext();
                      })
                    }
                    onNotify={pushToast}
                  />
                )}

                {activeSection === 'verifications' && (
                  <VerificationManagementView
                    verifications={scopedVerifications}
                    accounts={scopedAccounts}
                    userEmail={userEmail}
                    canApprove={canApprove}
                    onCreateVerification={(payload) =>
                      runAdminMutation(() => createVerificationRecord(user.uid, userEmail, payload))
                    }
                    onUpdateVerification={(id, updates, actionLabel) =>
                      runAdminMutation(() =>
                        updateVerificationRecord(id, user.uid, userEmail, updates, actionLabel)
                      )
                    }
                    onNotifyAdmins={(title, message, severity) =>
                      runAdminMutation(() => addNotification(user.uid, title, message, severity))
                    }
                    onScheduleReminderTask={(payload) =>
                      runAdminMutation(async () => {
                        await createAutomationTask(user.uid, payload);
                      })
                    }
                    onNavigate={setActiveSection}
                    onNotify={pushToast}
                  />
                )}

                {activeSection === 'integrations' && (
                  <IntegrationsView
                    canManage={canApprove}
                    onNavigate={setActiveSection}
                    onLogAdminAudit={(action, summary) =>
                      runAdminMutation(() =>
                        recordAuditLog(
                          user.uid,
                          user.uid,
                          userEmail,
                          action,
                          'integrations',
                          'external_providers',
                          summary
                        )
                      )
                    }
                    onNotify={pushToast}
                  />
                )}

                {activeSection === 'emails' && (
                  <EmailConnectionsView
                    connections={scopedEmails}
                    googleAccessToken={googleAccessToken}
                    userEmail={userEmail}
                    onReconnectGoogle={handleReconnectGmail}
                    onClearGoogleToken={handleClearGoogleToken}
                    onCreateConnection={(email) =>
                      runAdminMutation(async () => {
                        const liveToken = getCachedGoogleAccessToken();
                        await createEmailConnection(user.uid, userEmail, {
                          email,
                          provider: 'google_gmail_oauth',
                          connectionHealth: liveToken ? 'HEALTHY' : 'NEEDS_REAUTH',
                          verificationStatus: liveToken ? 'CONFIRMED' : 'PENDING',
                          confirmationMessageCount: 0,
                          environment: envFilter === 'demo_sandbox' ? 'demo_sandbox' : 'production',
                        });
                      })
                    }
                    onUpdateConnection={(id, updates) =>
                      runAdminMutation(() => updateEmailConnection(id, updates))
                    }
                    onNotify={pushToast}
                  />
                )}

                {activeSection === 'advertisements' && (
                  <AdvertisementsView
                    advertisements={scopedAds}
                    templates={templates}
                    accounts={scopedAccounts}
                    approvalRequests={scopedApprovals}
                    verifications={scopedVerifications}
                    userEmail={userEmail}
                    canApprove={canApprove}
                    initialEditAdId={pendingEditAdId}
                    onConsumeInitialEditAd={() => setPendingEditAdId(null)}
                    onCreateAd={(payload) =>
                      runAdminMutation(() => createAdvertisement(user.uid, userEmail, payload))
                    }
                    onUpdateAd={(id, updates) =>
                      runAdminMutation(() => updateAdvertisement(id, user.uid, userEmail, updates))
                    }
                    onDeleteAd={(id) =>
                      runAdminMutation(async () => {
                        await deleteAdvertisement(id, user.uid, userEmail);
                        markSavedDocDeleted('advertisements', id);
                      })
                    }
                    onCreateTemplate={(payload) =>
                      runAdminMutation(async () => {
                        await createTemplate(user.uid, payload);
                      })
                    }
                    onSubmitApproval={(payload) =>
                      runAdminMutation(async () => {
                        await submitApprovalRequest(user.uid, userEmail, payload);
                        await addNotification(
                          user.uid,
                          'Approval Checkpoint Created',
                          `${payload.targetTitle} (${payload.accountCode}) awaits administrator approval.`,
                          'info'
                        );
                      })
                    }
                    onNavigateToVerifications={() => setActiveSection('verifications')}
                    onNotify={pushToast}
                  />
                )}

                {activeSection === 'campaigns' && (
                  <CampaignsView
                    advertisements={scopedAds}
                    locations={scopedLocations}
                    accounts={scopedAccounts}
                    approvalRequests={scopedApprovals}
                    verifications={scopedVerifications}
                    userEmail={userEmail}
                    canApprove={canApprove}
                    onResolveApproval={(request, decision, notes, evidence) =>
                      runAdminMutation(async () => {
                        await resolveApprovalRequest(request.id, user.uid, userEmail, decision, notes, evidence);
                        if (request.requestType === 'PUBLISH_AD' && request.targetId) {
                          await updateAdvertisement(request.targetId, user.uid, userEmail, {
                            status: decision === 'APPROVED' ? 'MANUAL_PUBLISH_REQUIRED' : 'REJECTED',
                          });
                        }
                      })
                    }
                    onNotify={pushToast}
                  />
                )}

                {activeSection === 'locations' && (
                  <USLocationsView
                    mapsApiKey={effectiveMapsKey}
                    locations={scopedLocations}
                    advertisements={scopedAds}
                    onAssignLocation={(payload) =>
                      runAdminMutation(async () => {
                        await createAdLocation(user.uid, userEmail, payload);
                      })
                    }
                    onDeleteLocation={(id) =>
                      runAdminMutation(async () => {
                        await deleteAdLocation(id);
                        markSavedDocDeleted('advertisement_locations', id);
                      })
                    }
                    onNotify={pushToast}
                  />
                )}

                {activeSection === 'automation_dashboard' && (
                  <AutomationDashboardView
                    workflows={automationWorkflows}
                    executions={automationExecutions}
                    accounts={mergedAccounts}
                    gmailAccounts={mergedGmailAccounts}
                    advertisements={scopedAds}
                    ephemeralProfileTokens={ephemeralProfileTokens}
                    googleAccessToken={googleAccessToken}
                    userEmail={userEmail}
                    canEdit={canEdit}
                    onReconnectGoogle={handleReconnectGmail}
                    onCreateWorkflow={(payload) =>
                      runAdminMutation(() => createAutomationWorkflow(user.uid, userEmail, payload))
                    }
                    onUpdateWorkflow={(id, updates) =>
                      runAdminMutation(() => updateAutomationWorkflow(id, user.uid, userEmail, updates))
                    }
                    onDeleteWorkflow={(id) =>
                      runAdminMutation(() => deleteAutomationWorkflow(id))
                    }
                    onRecordExecution={(payload) =>
                      runAdminMutation(() => recordAutomationExecution(user.uid, payload))
                    }
                    onCreateAccount={(payload) =>
                      runAdminMutation(() => createAdvertiserAccount(user.uid, userEmail, payload))
                    }
                    onCreateGmailAccount={(payload) =>
                      runAdminMutation(() => createGmailAccount(user.uid, userEmail, payload))
                    }
                    onCreateAuthorizedIp={(payload) =>
                      runAdminMutation(() => createAuthorizedIp(user.uid, userEmail, payload))
                    }
                    onSaveProfileTokenCredential={(payload) =>
                      runAdminMutation(async () => {
                        await saveIntegrationCredential(user.uid, userEmail, payload);
                      })
                    }
                    onRegisterEphemeralToken={registerEphemeralToken}
                    onAutoPostAd={(payload) =>
                      runAdminMutation(() => createAdvertisement(user.uid, userEmail, payload))
                    }
                    onSubmitApproval={(payload) =>
                      runAdminMutation(async () => {
                        await submitApprovalRequest(user.uid, userEmail, payload);
                        await addNotification(
                          user.uid,
                          'Approval Checkpoint Created',
                          `${payload.targetTitle} (${payload.accountCode}) awaits administrator approval.`,
                          'info'
                        );
                      })
                    }
                    onNavigate={setActiveSection}
                    onNotify={pushToast}
                  />
                )}

                {activeSection === 'automation' && (
                  <AutomationView
                    tasks={scopedTasks}
                    logs={scopedLogs}
                    onCreateTask={(payload) =>
                      runAdminMutation(async () => {
                        await createAutomationTask(user.uid, payload);
                      })
                    }
                    onUpdateTask={(id, updates) => runAdminMutation(() => updateAutomationTask(id, updates))}
                    onAppendLog={(payload) => runAdminMutation(() => appendAutomationLog(user.uid, payload))}
                    onNotify={pushToast}
                  />
                )}

                {activeSection === 'tokens' && (
                  <TokenManagementView
                    credentials={mergedCredentials}
                    tokenRevocations={tokenRevocations}
                    tokenUsageLogs={tokenUsageLogs}
                    canEdit={canEdit}
                    integrationsStatus={integrationsStatus}
                    onCreateTokenRecord={(payload) =>
                      runAdminMutation(async () => {
                        await saveIntegrationCredential(user.uid, userEmail, payload);
                      })
                    }
                    onUpdateTokenRecord={(id, updates, actionLabel) =>
                      runAdminMutation(() =>
                        updateIntegrationCredential(id, user.uid, userEmail, updates, actionLabel)
                      )
                    }
                    onRevokeTokenWithRecord={(cred, reason) =>
                      runAdminMutation(async () => {
                        const revokedAt = new Date().toISOString();
                        await updateIntegrationCredential(
                          cred.id,
                          user.uid,
                          userEmail,
                          {
                            status: 'REVOKED',
                            health: 'REVOKED',
                            revokedAt,
                            revocationReason: reason,
                          },
                          'REVOKE_TOKEN'
                        );
                        await recordTokenRevocation(user.uid, {
                          tokenId: cred.id,
                          tokenLabel: cred.label,
                          tokenPrefix: cred.tokenPrefix,
                          revokedByEmail: userEmail,
                          reason,
                          revokedAt,
                        });
                      })
                    }
                    onLogTokenVerification={(cred, res, scopeChecked) =>
                      runAdminMutation(async () => {
                        const now = new Date().toISOString();
                        await recordTokenUsageLog(user.uid, {
                          tokenId: cred.id,
                          tokenLabel: cred.label,
                          action: 'VERIFY_TOKEN',
                          outcome: res.outcome,
                          actorEmail: userEmail,
                          scopeChecked,
                          clientIp: ipContext.clientIp || undefined,
                          details: res.reason,
                          recordedAt: now,
                        });
                        if (res.valid) {
                          await updateIntegrationCredential(
                            cred.id,
                            user.uid,
                            userEmail,
                            {
                              lastUsedAt: now,
                              usageCount: (cred.usageCount || 0) + 1,
                            },
                            'USE_TOKEN'
                          );
                        }
                      })
                    }
                    onNotify={pushToast}
                  />
                )}

                {activeSection === 'logs' && (
                  <ActivityLogsView
                    auditLogs={auditLogs}
                    ipAccessLogs={ipAccessLogs}
                    serverIpLogs={ipContext.logs}
                    notifications={notifications}
                    onMarkNotificationRead={(id) => runAdminMutation(() => markNotificationRead(id))}
                    onNotify={pushToast}
                  />
                )}

                {activeSection === 'reports' && (
                  <ReportsView
                    accounts={scopedAccounts}
                    advertisements={scopedAds}
                    locations={scopedLocations}
                    approvals={scopedApprovals}
                    auditLogs={auditLogs}
                    verifications={scopedVerifications}
                    onNotify={pushToast}
                  />
                )}

                {activeSection === 'settings' && (
                  <SettingsView
                    currentUserProfile={currentUserProfile}
                    userEmail={userEmail}
                    users={isAuthorizedAdmin ? users : currentUserProfile ? [currentUserProfile] : []}
                    isSuperAdmin={isAuthorizedAdmin}
                    theme={theme}
                    clientIp={ipContext.clientIp || undefined}
                    clientCountryCode={ipContext.countryCode || geoStatus.countryCode || 'US'}
                    enforcementMode={ipContext.enforcementMode}
                    vpnSiteGuardEnabled={Boolean(ipContext.vpnSiteGuardEnabled)}
                    togglingVpnGuard={togglingVpnGuard}
                    onToggleVpnSiteGuard={handleToggleVpnSiteGuard}
                    vaultStatus={ipContext.vaultStatus}
                    gmailOAuthConnected={Boolean(googleAccessToken)}
                    lastSignInTime={user?.metadata?.lastSignInTime || null}
                    alertPrefs={alertPrefs}
                    onUpdateAlertPrefs={handleUpdateAlertPrefs}
                    onToggleTheme={() => setTheme((prev) => (prev === 'dark' ? 'light' : 'dark'))}
                    onUpdateUserRole={(targetUid, role, status) =>
                      runAdminMutation(() => updateUserRole(targetUid, user.uid, userEmail, role, status))
                    }
                    onChangeEnforcementMode={handleChangeEnforcementMode}
                    onClearGoogleToken={handleClearGoogleToken}
                    adminUsername={adminAuthStatus.username}
                    adminEnvControlled={adminAuthStatus.envConfigured}
                    pinConfigured={Boolean(adminAuthStatus.pinConfigured)}
                    isGoogleAuthAdmin={Boolean(auth.currentUser && isAuthorizedAdmin)}
                    onAdminAuthStatusUpdated={(next) =>
                      setAdminAuthStatus((prev) => ({
                        ...prev,
                        ...(next.username ? { username: next.username } : {}),
                        ...(next.pinConfigured !== undefined
                          ? { pinConfigured: next.pinConfigured }
                          : {}),
                      }))
                    }
                    onSignOut={() => setLogoutConfirmOpen(true)}
                    onNavigate={setActiveSection}
                    onNotify={pushToast}
                  />
                )}

                {activeSection === 'help' && (
                  <HelpSupportView
                    projectId={firebaseConfig.projectId}
                    vaultConfigured={Boolean(ipContext.vaultStatus?.configured)}
                    onCopyFirestoreRules={handleCopyFirestoreRules}
                    onOpenRulesModal={() => setRulesModalOpen(true)}
                    onNavigate={setActiveSection}
                  />
                )}
              </motion.div>
            </AnimatePresence>
          </main>
        </div>
      </div>

      {rulesModalOpen && (
        <div
          className="fixed inset-0 z-50 bg-slate-950/60 backdrop-blur-xs flex items-center justify-center p-4"
          onClick={(e) => {
            if (e.target === e.currentTarget) setRulesModalOpen(false);
          }}
        >
          <div className="w-full max-w-3xl max-h-[85vh] bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl shadow-2xl flex flex-col overflow-hidden">
            <div className="px-5 py-3.5 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between gap-3">
              <div>
                <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                  Firestore Security Rules ({firebaseConfig.projectId})
                </h3>
                <p className="text-xs text-slate-500 dark:text-slate-400">
                  Copy everything below, sign into Firebase Console as the project owner, paste into Firestore &rarr; Rules, and click Publish.
                </p>
              </div>
              <button
                type="button"
                onClick={() => setRulesModalOpen(false)}
                className="p-1.5 rounded-lg text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
                aria-label="Close rules viewer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="p-4 flex-1 min-h-0 flex flex-col">
              <textarea
                readOnly
                value={firestoreRulesSource}
                onFocus={(e) => e.currentTarget.select()}
                className="w-full flex-1 min-h-[320px] p-3 font-mono text-[11px] leading-relaxed rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-slate-800 dark:text-slate-200 resize-none"
                aria-label="Firestore security rules text"
              />
            </div>
            <div className="px-5 py-3 border-t border-slate-200 dark:border-slate-800 flex flex-wrap items-center justify-between gap-2">
              <a
                href={`https://console.firebase.google.com/project/${firebaseConfig.projectId}/firestore/rules`}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-1.5 text-xs font-medium text-blue-600 dark:text-blue-400 hover:underline"
              >
                Open Firebase Console Rules
                <ExternalLink className="w-3.5 h-3.5" />
              </a>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => void handleCopyFirestoreRules()}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-lg bg-gradient-to-r from-amber-600 to-orange-600 hover:from-amber-700 hover:to-orange-700 text-white cursor-pointer"
                >
                  {rulesCopied ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
                  {rulesCopied ? 'Copied' : 'Copy Rules'}
                </button>
                <button
                  type="button"
                  onClick={() => setRulesModalOpen(false)}
                  className="px-3 py-1.5 text-xs font-medium rounded-lg border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 cursor-pointer"
                >
                  Close
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      <ConfirmDialog
        open={logoutConfirmOpen}
        title="Sign Out of MegaManager?"
        description="You will be signed out of the current session. Unsaved drafts will not be kept."
        confirmLabel="Logout"
        destructive
        onCancel={() => setLogoutConfirmOpen(false)}
        onConfirm={() => {
          setLogoutConfirmOpen(false);
          void signOutUser();
        }}
      />

      <SecurityAlertCenter
        open={securityAlertsOpen}
        alerts={securityAlerts}
        unacknowledgedCount={unacknowledgedAlertCount}
        prefs={alertPrefs}
        onUpdatePrefs={handleUpdateAlertPrefs}
        onClose={() => setSecurityAlertsOpen(false)}
        onAcknowledgeAll={() => {
          setAcknowledgedAlertKeys(new Set(securityAlerts.map((a) => a.key)));
        }}
        onNavigate={(section) => {
          setSecurityAlertsOpen(false);
          setActiveSection(section);
        }}
      />

      <ToastContainer
        toasts={toasts}
        onDismiss={(id) => setToasts((prev) => prev.filter((t) => t.id !== id))}
      />
    </div>
  );
}

export default function App() {
  return (
    <ErrorBoundary>
      <MotionConfig reducedMotion="user">
        <MegaManagerShell />
      </MotionConfig>
    </ErrorBoundary>
  );
}
