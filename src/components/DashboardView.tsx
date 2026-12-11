import { useMemo, useState } from 'react';
import { motion, AnimatePresence } from 'motion/react';
import {
  Plus,
  Upload,
  Download,
  RefreshCw,
  Search,
  Eye,
  EyeOff,
  Edit3,
  Trash2,
  Mail,
  MapPin,
  BarChart3,
  Zap,
  ArrowRight,
  ChevronLeft,
  ChevronRight,
  Globe,
  Lock,
  Info,
  X,
  ShieldCheck,
  KeyRound,
  Copy,
  Check,
  Megaphone,
  Sparkles,
  AlertTriangle,
  FileSpreadsheet,
  Shield,
  ShieldAlert,
  UserCheck,
  Wifi,
  Server,
  RotateCcw,
  Link2,
  CheckCircle2,
  AlertCircle,
} from 'lucide-react';
import { ConfirmDialog } from './ConfirmDialog.tsx';
import { US_STATES, getCitiesByState } from '../data/usLocations.ts';
import {
  exportAccountsToCsv,
  parseDashboardImportRows,
  type DashboardImportRow,
} from '../lib/csvUtils.ts';
import { ADMIN_ONLY_ERROR_MESSAGE } from '../lib/accessControl.ts';
import {
  allocateUniqueProxyAssignment,
  validateClientIpAddress,
} from '../lib/ipValidation.ts';
import {
  buildProxyMapNodes,
  normalizeManualAccountInput,
  summarizeRegionalResidency,
} from '../lib/usResidencyMap.ts';
import type {
  AccountStatus,
  Advertisement,
  AdvertiserAccount,
  AuditLog,
  AuthorizedIpRecord,
  EmailConnection,
  EnvironmentMode,
  GmailAccountRecord,
  GoogleLoginRecord,
  IpAccessLogRecord,
  NavSection,
  UsMailAccountRecord,
} from '../types/megamanager.ts';

export interface CompleteAccountCreatedResult {
  accountId: string;
  accountCode: string;
  advertiserName: string;
  tokenPrefix?: string;
  plaintextTokenOnce?: string;
  starterAdId?: string;
}

export interface DashboardImportResult {
  importedCount: number;
  skipped: Array<{ email: string; reason: string }>;
  createdSummaries: CompleteAccountCreatedResult[];
}

interface DashboardViewProps {
  accounts: AdvertiserAccount[];
  gmailAccounts: GmailAccountRecord[];
  usMailAccounts: UsMailAccountRecord[];
  authorizedIps: AuthorizedIpRecord[];
  emailConnections: EmailConnection[];
  advertisements?: Advertisement[];
  ephemeralProfileTokens?: Record<string, string>;
  auditLogs: AuditLog[];
  ipAccessLogs: IpAccessLogRecord[];
  canEdit: boolean;
  clientIp?: string;
  clientCountryCode?: string;
  clientLocationLabel?: string;
  isUsResident?: boolean;
  googleLoginRecords?: GoogleLoginRecord[];
  latestGoogleSessionRecord?: GoogleLoginRecord | null;
  capturingGoogleLogin?: boolean;
  isGoogleAuthSession?: boolean;
  isLocalAdminSession?: boolean;
  currentAuthEmail?: string;
  vpnSiteGuardEnabled?: boolean;
  enforcementMode?: 'MONITOR' | 'ENFORCE';
  togglingVpnGuard?: boolean;
  onToggleVpnSiteGuard?: (enabled: boolean) => Promise<void>;
  pinConfigured?: boolean;
  restoringSavedAccounts?: boolean;
  onRestoreSavedAccounts?: () => Promise<void>;
  onRecheckGoogleIpIntelligence?: () => Promise<void>;
  onNavigate: (section: NavSection) => void;
  onRefreshWorkspace: () => Promise<void>;
  onCreateCompleteAccount: (input: CompleteAccountFormInput) => Promise<CompleteAccountCreatedResult | void>;
  onUpdateCompleteAccount: (account: AdvertiserAccount, input: CompleteAccountFormInput) => Promise<void>;
  onImportDashboardAccounts?: (
    rows: DashboardImportRow[],
    options: { autoAssignUniqueProxies: boolean; sealProvidedPasswords: boolean }
  ) => Promise<DashboardImportResult>;
  onQuickSetAccountPassword?: (
    account: AdvertiserAccount,
    kind: 'GMAIL' | 'US_MAIL' | 'MEGA',
    plaintext: string
  ) => Promise<void>;
  onDeleteAccount: (account: AdvertiserAccount) => Promise<void>;
  onAutoPostStarterAd?: (account: AdvertiserAccount) => Promise<string>;
  onRevealCredential: (credentialId: string) => Promise<string>;
  onInspectInMegaAccounts: (accountId: string) => void;
  onNotify: (title: string, description: string, type: 'success' | 'error' | 'info' | 'warning') => void;
}

export interface CompleteAccountFormInput {
  accountCode: string;
  advertiserName: string;
  businessIdentifier: string;
  megaPassword?: string;
  gmailEmail: string;
  gmailProvider: string;
  gmailPassword?: string;
  usMailEmail: string;
  usMailPassword?: string;
  assignedIpAddress: string;
  proxyReference?: string;
  ipProxyLabel?: string;
  ipRestrictionEnabled: boolean;
  status: AccountStatus;
  primaryState: string;
  primaryCity: string;
  targetZip: string;
  mobileNumber: string;
  age?: number;
  profilePhotoUrl?: string;
  tokenBalance?: number;
  autoPostWomenSeekMen?: boolean;
  environment: EnvironmentMode;
  notes: string;
}

const PAGE_SIZE = 10;

function formatShortTimestamp(val: unknown): string {
  if (!val) return 'Just now';
  if (typeof val === 'string') {
    const parsed = new Date(val);
    if (!Number.isNaN(parsed.getTime())) {
      return parsed.toLocaleString('en-US', {
        month: 'short',
        day: 'numeric',
        year: 'numeric',
        hour: '2-digit',
        minute: '2-digit',
        hour12: false,
      });
    }
    return val;
  }
  if (typeof val === 'object' && 'seconds' in val && typeof (val as { seconds: unknown }).seconds === 'number') {
    const d = new Date((val as { seconds: number }).seconds * 1000);
    return d.toLocaleString('en-US', {
      month: 'short',
      day: 'numeric',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
    });
  }
  return 'Recent';
}

function GoogleProviderLogo() {
  return (
    <span className="w-5 h-5 rounded-full bg-white border border-slate-200 flex items-center justify-center shrink-0">
      <svg viewBox="0 0 24 24" className="w-3.5 h-3.5" aria-hidden="true">
        <path
          fill="#4285F4"
          d="M23.49 12.27c0-.79-.07-1.54-.2-2.27H12v4.3h6.44a5.5 5.5 0 0 1-2.39 3.61v3h3.87c2.26-2.08 3.57-5.15 3.57-8.64Z"
        />
        <path
          fill="#34A853"
          d="M12 24c3.24 0 5.95-1.07 7.93-2.91l-3.87-3c-1.07.72-2.44 1.15-4.06 1.15-3.12 0-5.77-2.11-6.72-4.95H1.28v3.1A12 12 0 0 0 12 24Z"
        />
        <path
          fill="#FBBC05"
          d="M5.28 14.29A7.2 7.2 0 0 1 4.9 12c0-.79.14-1.56.38-2.29v-3.1H1.28A12 12 0 0 0 0 12c0 1.94.46 3.77 1.28 5.39l4-3.1Z"
        />
        <path
          fill="#EA4335"
          d="M12 4.76c1.76 0 3.34.61 4.58 1.8l3.44-3.44C17.95 1.19 15.24 0 12 0A12 12 0 0 0 1.28 6.61l4 3.1c.95-2.84 3.6-4.95 6.72-4.95Z"
        />
      </svg>
    </span>
  );
}

export function DashboardView({
  accounts,
  gmailAccounts,
  usMailAccounts,
  authorizedIps,
  emailConnections,
  advertisements = [],
  ephemeralProfileTokens = {},
  auditLogs,
  ipAccessLogs,
  canEdit,
  clientIp,
  clientCountryCode = 'US',
  clientLocationLabel,
  isUsResident = true,
  googleLoginRecords = [],
  latestGoogleSessionRecord = null,
  capturingGoogleLogin = false,
  isGoogleAuthSession = false,
  isLocalAdminSession = false,
  currentAuthEmail = '',
  vpnSiteGuardEnabled = false,
  enforcementMode = 'MONITOR',
  togglingVpnGuard = false,
  onToggleVpnSiteGuard,
  pinConfigured = false,
  restoringSavedAccounts = false,
  onRestoreSavedAccounts,
  onRecheckGoogleIpIntelligence,
  onNavigate,
  onRefreshWorkspace,
  onCreateCompleteAccount,
  onUpdateCompleteAccount,
  onImportDashboardAccounts,
  onQuickSetAccountPassword,
  onDeleteAccount,
  onAutoPostStarterAd,
  onRevealCredential,
  onInspectInMegaAccounts,
  onNotify,
}: DashboardViewProps) {
  const [googleSearch, setGoogleSearch] = useState('');
  const [page, setPage] = useState(1);
  const [refreshing, setRefreshing] = useState(false);
  const [recheckingIpIntel, setRecheckingIpIntel] = useState(false);

  // Authorized credential reveal state (in memory only)
  const [revealedSecrets, setRevealedSecrets] = useState<Record<string, string>>({});
  const [revealingKey, setRevealingKey] = useState<string | null>(null);
  const [revealingPageAll, setRevealingPageAll] = useState(false);
  const [createdSummary, setCreatedSummary] = useState<CompleteAccountCreatedResult | null>(null);
  const [copiedIdTag, setCopiedIdTag] = useState<string | null>(null);
  const [postingStarterAdId, setPostingStarterAdId] = useState(false);

  // Quick Set Password modal
  const [quickSetTarget, setQuickSetTarget] = useState<{
    account: AdvertiserAccount;
    kind: 'GMAIL' | 'US_MAIL' | 'MEGA';
    emailLabel: string;
  } | null>(null);
  const [quickSetValue, setQuickSetValue] = useState('');
  const [savingQuickSet, setSavingQuickSet] = useState(false);

  // Direct Dashboard Import Accounts modal
  const [importModalOpen, setImportModalOpen] = useState(false);
  const [importRawText, setImportRawText] = useState('');
  const [importDefaultEnv, setImportDefaultEnv] = useState<EnvironmentMode>('production');
  const [importAutoProxy, setImportAutoProxy] = useState(true);
  const [importSealPasswords, setImportSealPasswords] = useState(true);
  const [importingAccounts, setImportingAccounts] = useState(false);
  const [lastImportResult, setLastImportResult] = useState<DashboardImportResult | null>(null);

  // Add / Edit Account Modal
  const [formModalOpen, setFormModalOpen] = useState(false);
  const [editingAccount, setEditingAccount] = useState<AdvertiserAccount | null>(null);
  const [savingForm, setSavingForm] = useState(false);

  const [formCode, setFormCode] = useState('');
  const [formName, setFormName] = useState('');
  const [formBiz, setFormBiz] = useState('');
  const [formMegaPassword, setFormMegaPassword] = useState('');
  const [formGmailEmail, setFormGmailEmail] = useState('');
  const [formGmailProvider, setFormGmailProvider] = useState('gmail.com');
  const [formGmailPassword, setFormGmailPassword] = useState('');
  const [formUsMailEmail, setFormUsMailEmail] = useState('');
  const [formUsMailPassword, setFormUsMailPassword] = useState('');
  const [formIpAddress, setFormIpAddress] = useState('');
  const [formProxyRef, setFormProxyRef] = useState('');
  const [formIpLabel, setFormIpLabel] = useState('');
  const [formIpRestrict, setFormIpRestrict] = useState(true);
  const [formStatus, setFormStatus] = useState<AccountStatus>('ACTIVE');
  const [formState, setFormState] = useState('NY');
  const [formCity, setFormCity] = useState('New York City');
  const [formZip, setFormZip] = useState('10019');
  const [formMobile, setFormMobile] = useState('');
  const [formEnv, setFormEnv] = useState<EnvironmentMode>('production');
  const [formNotes, setFormNotes] = useState('');
  const [showFormPasswords, setShowFormPasswords] = useState<{
    mega: boolean;
    gmail: boolean;
    usMail: boolean;
  }>({ mega: false, gmail: false, usMail: false });

  // Quick View Modal & Delete Confirm
  const [viewAccount, setViewAccount] = useState<AdvertiserAccount | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<AdvertiserAccount | null>(null);
  const [deleting, setDeleting] = useState(false);

  const starterAdByAccountId = useMemo(() => {
    const map = new Map<string, Advertisement>();
    for (const ad of advertisements) {
      const existing = map.get(ad.accountId);
      if (!existing || (existing.category !== 'WOMEN SEEK MEN' && ad.category === 'WOMEN SEEK MEN')) {
        map.set(ad.accountId, ad);
      }
    }
    return map;
  }, [advertisements]);

  const handleCopyText = async (value: string, tag: string) => {
    try {
      await navigator.clipboard.writeText(value);
      setCopiedIdTag(tag);
      window.setTimeout(() => setCopiedIdTag((prev) => (prev === tag ? null : prev)), 2000);
    } catch {
      onNotify('Copy Unavailable', 'Clipboard access was blocked by the browser.', 'warning');
    }
  };

  const activeAccounts = useMemo(
    () => accounts.filter((a) => !a.archived),
    [accounts]
  );

  const residencyNodes = useMemo(
    () =>
      buildProxyMapNodes(authorizedIps, accounts, {
        clientCountryCode,
      }),
    [authorizedIps, accounts, clientCountryCode]
  );

  const regionalSummaries = useMemo(
    () => summarizeRegionalResidency(residencyNodes, clientCountryCode),
    [residencyNodes, clientCountryCode]
  );

  // Dynamic Summary Metrics calculated exclusively from database records (never hardcoded)
  const summaryStats = useMemo(() => {
    const gmailMap = new Map<string, { active: boolean }>();
    for (const g of gmailAccounts) {
      gmailMap.set(g.email.trim().toLowerCase(), { active: g.status === 'ACTIVE' });
    }
    for (const ec of emailConnections) {
      const key = ec.email.trim().toLowerCase();
      if (!gmailMap.has(key)) {
        gmailMap.set(key, { active: ec.connectionHealth === 'HEALTHY' });
      }
    }
    for (const acc of activeAccounts) {
      const candidate = (acc.gmailEmail || acc.email || '').trim().toLowerCase();
      if (candidate && candidate.includes('@') && !gmailMap.has(candidate)) {
        gmailMap.set(candidate, { active: acc.status === 'ACTIVE' });
      }
    }
    const totalGmail = gmailMap.size;
    const activeGmail = Array.from(gmailMap.values()).filter((v) => v.active).length;

    const totalMega = activeAccounts.length;
    const activeMega = activeAccounts.filter((a) => a.status === 'ACTIVE').length;

    const usMailMap = new Map<string, { active: boolean }>();
    for (const u of usMailAccounts) {
      usMailMap.set(u.email.trim().toLowerCase(), { active: u.status === 'ACTIVE' });
    }
    for (const acc of activeAccounts) {
      const candidate = (acc.usMailEmail || '').trim().toLowerCase();
      if (candidate && candidate.includes('@') && !usMailMap.has(candidate)) {
        usMailMap.set(candidate, { active: acc.status === 'ACTIVE' });
      }
    }
    const totalUsMail = usMailMap.size;
    const activeUsMail = Array.from(usMailMap.values()).filter((v) => v.active).length;

    const totalIps = authorizedIps.length;
    const onlineIps = authorizedIps.filter((ip) => ip.status === 'ACTIVE').length;

    return {
      totalGmail,
      activeGmail,
      totalMega,
      activeMega,
      totalUsMail,
      activeUsMail,
      totalIps,
      onlineIps,
    };
  }, [activeAccounts, gmailAccounts, usMailAccounts, authorizedIps, emailConnections]);

  const savedGoogleAccounts = useMemo(() => {
    const accountById = new Map(activeAccounts.map((a) => [a.id, a]));
    const usMailById = new Map(usMailAccounts.map((u) => [u.id, u]));
    const ipById = new Map(authorizedIps.map((ip) => [ip.id, ip]));
    const connByEmail = new Map<string, EmailConnection>();
    for (const ec of emailConnections) {
      const k = (ec.email || '').trim().toLowerCase();
      if (k && !connByEmail.has(k)) connByEmail.set(k, ec);
    }
    const loginByEmail = new Map<string, GoogleLoginRecord>();
    for (const rec of googleLoginRecords) {
      const k = (rec.gmailAddress || '').trim().toLowerCase();
      if (k && !loginByEmail.has(k)) loginByEmail.set(k, rec);
    }

    type UnifiedGoogleAccountRow = {
      key: string;
      gmailId?: string;
      email: string;
      provider: string;
      status: 'ACTIVE' | 'PENDING' | 'INACTIVE';
      oauthConnected: boolean;
      connectionHealth: GmailAccountRecord['connectionHealth'] | EmailConnection['connectionHealth'];
      verificationStatus?: string;
      credentialId: string;
      megaCredentialId: string;
      linkedAccount?: AdvertiserAccount;
      usMailEmail: string;
      usMailCredentialId: string;
      ipAddress: string;
      proxyReference: string;
      ipStatus: string;
      latestLogin?: GoogleLoginRecord;
      notes: string;
      lastUpdatedText: string;
      sourceLabel: string;
    };

    const rows: UnifiedGoogleAccountRow[] = [];
    const emailsSeen = new Set<string>();
    const linkedAccountIdsSeen = new Set<string>();

    for (const g of gmailAccounts) {
      const emailClean = (g.email || '').trim();
      const emailKey = emailClean.toLowerCase();
      if (!emailKey || !emailKey.includes('@')) continue;

      const linkedAccount =
        (g.linkedMegaAccountId ? accountById.get(g.linkedMegaAccountId) : undefined) ||
        activeAccounts.find(
          (a) =>
            !linkedAccountIdsSeen.has(a.id) &&
            (a.gmailAccountId === g.id ||
              (a.gmailEmail || '').trim().toLowerCase() === emailKey ||
              (a.email || '').trim().toLowerCase() === emailKey)
        ) ||
        activeAccounts.find(
          (a) =>
            a.gmailAccountId === g.id ||
            (a.gmailEmail || '').trim().toLowerCase() === emailKey ||
            (a.email || '').trim().toLowerCase() === emailKey
        );

      if (linkedAccount) {
        linkedAccountIdsSeen.add(linkedAccount.id);
      }

      const linkedUsMail =
        (g.linkedUsMailId ? usMailById.get(g.linkedUsMailId) : undefined) ||
        (linkedAccount?.usMailAccountId ? usMailById.get(linkedAccount.usMailAccountId) : undefined) ||
        usMailAccounts.find(
          (u) =>
            u.linkedGmailId === g.id ||
            (linkedAccount ? u.linkedMegaAccountId === linkedAccount.id : false)
        );

      const linkedIp =
        (linkedAccount?.assignedIpId ? ipById.get(linkedAccount.assignedIpId) : undefined) ||
        (linkedUsMail?.assignedIpId ? ipById.get(linkedUsMail.assignedIpId) : undefined) ||
        authorizedIps.find(
          (ip) =>
            ip.associatedGmailId === g.id ||
            (ip.associatedGmailEmail || '').trim().toLowerCase() === emailKey ||
            (linkedAccount ? ip.associatedAccountId === linkedAccount.id : false)
        );

      const ec = connByEmail.get(emailKey);
      const latestLogin = loginByEmail.get(emailKey);
      const ipAddress = linkedIp?.ipAddress || linkedAccount?.assignedIpAddress || '';
      const proxyReference = linkedIp?.proxyReference || linkedAccount?.proxyReference || '';

      emailsSeen.add(emailKey);
      rows.push({
        key: g.id,
        gmailId: g.id,
        email: emailClean,
        provider: g.provider || emailClean.split('@')[1] || 'gmail.com',
        status: g.status || 'ACTIVE',
        oauthConnected: Boolean(g.oauthConnected || ec?.connectionHealth === 'HEALTHY'),
        connectionHealth: g.connectionHealth || ec?.connectionHealth || (g.oauthConnected ? 'HEALTHY' : 'NEEDS_REAUTH'),
        verificationStatus: ec?.verificationStatus,
        credentialId: g.credentialId || linkedAccount?.gmailCredentialId || '',
        megaCredentialId: linkedAccount?.megaCredentialId || '',
        linkedAccount,
        usMailEmail: linkedUsMail?.email || linkedAccount?.usMailEmail || '',
        usMailCredentialId: linkedUsMail?.credentialId || linkedAccount?.usMailCredentialId || '',
        ipAddress,
        proxyReference,
        ipStatus: linkedIp?.status || (ipAddress ? 'ACTIVE' : 'UNASSIGNED'),
        latestLogin,
        notes: g.notes || linkedAccount?.notes || '',
        lastUpdatedText: formatShortTimestamp(
          g.lastUpdatedAt || g.updatedAt || ec?.lastCheckedAt || linkedAccount?.updatedAt || latestLogin?.loggedInAt || g.createdAt
        ),
        sourceLabel: g.id.startsWith('signin_') ? 'Google Sign-In' : 'Gmail Directory',
      });
    }

    for (const ec of emailConnections) {
      const emailClean = (ec.email || '').trim();
      const emailKey = emailClean.toLowerCase();
      if (!emailKey || !emailKey.includes('@') || emailsSeen.has(emailKey)) continue;

      const linkedAccount =
        activeAccounts.find(
          (a) =>
            !linkedAccountIdsSeen.has(a.id) &&
            ((a.gmailEmail || '').trim().toLowerCase() === emailKey ||
              (a.email || '').trim().toLowerCase() === emailKey)
        ) ||
        activeAccounts.find(
          (a) =>
            (a.gmailEmail || '').trim().toLowerCase() === emailKey ||
            (a.email || '').trim().toLowerCase() === emailKey
        );
      if (linkedAccount) {
        linkedAccountIdsSeen.add(linkedAccount.id);
      }
      const linkedUsMail = linkedAccount?.usMailAccountId
        ? usMailById.get(linkedAccount.usMailAccountId)
        : linkedAccount
        ? usMailAccounts.find((u) => u.linkedMegaAccountId === linkedAccount.id)
        : undefined;
      const linkedIp =
        (linkedAccount?.assignedIpId ? ipById.get(linkedAccount.assignedIpId) : undefined) ||
        authorizedIps.find(
          (ip) =>
            (ip.associatedGmailEmail || '').trim().toLowerCase() === emailKey ||
            (linkedAccount ? ip.associatedAccountId === linkedAccount.id : false)
        );
      const latestLogin = loginByEmail.get(emailKey);
      const ipAddress = linkedIp?.ipAddress || linkedAccount?.assignedIpAddress || '';

      emailsSeen.add(emailKey);
      rows.push({
        key: `ec-${ec.id}`,
        email: emailClean,
        provider: ec.provider || emailClean.split('@')[1] || 'gmail.com',
        status: ec.connectionHealth === 'HEALTHY' ? 'ACTIVE' : 'PENDING',
        oauthConnected: ec.connectionHealth === 'HEALTHY',
        connectionHealth: ec.connectionHealth,
        verificationStatus: ec.verificationStatus,
        credentialId: linkedAccount?.gmailCredentialId || '',
        megaCredentialId: linkedAccount?.megaCredentialId || '',
        linkedAccount,
        usMailEmail: linkedUsMail?.email || linkedAccount?.usMailEmail || '',
        usMailCredentialId: linkedUsMail?.credentialId || linkedAccount?.usMailCredentialId || '',
        ipAddress,
        proxyReference: linkedIp?.proxyReference || linkedAccount?.proxyReference || '',
        ipStatus: linkedIp?.status || (ipAddress ? 'ACTIVE' : 'UNASSIGNED'),
        latestLogin,
        notes: linkedAccount?.notes || '',
        lastUpdatedText: formatShortTimestamp(ec.lastCheckedAt || ec.updatedAt || ec.createdAt),
        sourceLabel: 'OAuth Connection',
      });
    }

    for (const acc of activeAccounts) {
      if (linkedAccountIdsSeen.has(acc.id)) continue;
      linkedAccountIdsSeen.add(acc.id);

      const emailClean = (acc.gmailEmail || acc.email || acc.accountCode || '').trim();
      if (!emailClean) continue;
      const emailKey = emailClean.toLowerCase();

      const linkedUsMail = acc.usMailAccountId
        ? usMailById.get(acc.usMailAccountId)
        : usMailAccounts.find((u) => u.linkedMegaAccountId === acc.id);
      const linkedIp =
        (acc.assignedIpId ? ipById.get(acc.assignedIpId) : undefined) ||
        authorizedIps.find((ip) => ip.associatedAccountId === acc.id);
      const latestLogin = loginByEmail.get(emailKey);
      const ipAddress = acc.assignedIpAddress || linkedIp?.ipAddress || '';

      rows.push({
        key: `acc-${acc.id}`,
        email: emailClean,
        provider: acc.gmailProvider || (emailClean.includes('@') ? emailClean.split('@')[1] : 'gmail.com'),
        status:
          acc.status === 'ACTIVE'
            ? 'ACTIVE'
            : acc.status.includes('PENDING')
            ? 'PENDING'
            : 'INACTIVE',
        oauthConnected: false,
        connectionHealth: 'NEEDS_REAUTH',
        credentialId: acc.gmailCredentialId || '',
        megaCredentialId: acc.megaCredentialId || '',
        linkedAccount: acc,
        usMailEmail: acc.usMailEmail || linkedUsMail?.email || '',
        usMailCredentialId: acc.usMailCredentialId || linkedUsMail?.credentialId || '',
        ipAddress,
        proxyReference: acc.proxyReference || linkedIp?.proxyReference || '',
        ipStatus: linkedIp?.status || (ipAddress ? 'ACTIVE' : 'UNASSIGNED'),
        latestLogin,
        notes: acc.notes || '',
        lastUpdatedText: formatShortTimestamp(acc.updatedAt || acc.createdAt),
        sourceLabel: acc.environment === 'demo_sandbox' ? 'Demo Account' : 'Advertiser Account',
      });
    }

    return rows;
  }, [activeAccounts, gmailAccounts, usMailAccounts, authorizedIps, emailConnections, googleLoginRecords]);

  const filteredGoogleAccounts = useMemo(() => {
    const q = googleSearch.trim().toLowerCase();
    if (!q) return savedGoogleAccounts;
    return savedGoogleAccounts.filter((item) => {
      return (
        item.email.toLowerCase().includes(q) ||
        item.provider.toLowerCase().includes(q) ||
        (item.linkedAccount?.advertiserName || '').toLowerCase().includes(q) ||
        (item.linkedAccount?.accountCode || '').toLowerCase().includes(q) ||
        (item.linkedAccount?.primaryCity || '').toLowerCase().includes(q) ||
        (item.linkedAccount?.primaryState || '').toLowerCase().includes(q) ||
        (item.linkedAccount?.environment || '').toLowerCase().includes(q) ||
        item.usMailEmail.toLowerCase().includes(q) ||
        item.ipAddress.toLowerCase().includes(q) ||
        item.notes.toLowerCase().includes(q) ||
        (item.latestLogin?.fullName || '').toLowerCase().includes(q) ||
        (item.latestLogin?.publicIp || '').toLowerCase().includes(q)
      );
    });
  }, [savedGoogleAccounts, googleSearch]);

  const totalPages = Math.max(1, Math.ceil(filteredGoogleAccounts.length / PAGE_SIZE));
  const safePage = Math.min(page, totalPages);
  const pageStart = (safePage - 1) * PAGE_SIZE;
  const paginatedGoogleAccounts = filteredGoogleAccounts.slice(pageStart, pageStart + PAGE_SIZE);

  // Merge real recent activity from Firestore auditLogs + server ipAccessLogs
  const recentActivity = useMemo(() => {
    const items: Array<{
      id: string;
      timeText: string;
      sortMs: number;
      summary: string;
      tone: 'green' | 'blue' | 'purple' | 'red';
    }> = [];

    for (const log of auditLogs.slice(0, 12)) {
      let sortMs = 0;
      if (
        log.createdAt &&
        typeof log.createdAt === 'object' &&
        'seconds' in log.createdAt &&
        typeof (log.createdAt as { seconds: unknown }).seconds === 'number'
      ) {
        sortMs = (log.createdAt as { seconds: number }).seconds * 1000;
      }
      const actionUpper = log.action.toUpperCase();
      const tone: 'green' | 'blue' | 'purple' | 'red' =
        actionUpper.includes('DELETE') || actionUpper.includes('REVOKE') || actionUpper.includes('REJECT')
          ? 'red'
          : actionUpper.includes('CREATE') || actionUpper.includes('ADD')
          ? 'purple'
          : actionUpper.includes('ACTIVATE') || actionUpper.includes('VERIF')
          ? 'green'
          : 'blue';

      items.push({
        id: `audit-${log.id}`,
        timeText: formatShortTimestamp(log.createdAt),
        sortMs,
        summary: log.summary,
        tone,
      });
    }

    for (const ipLog of ipAccessLogs.slice(0, 8)) {
      const sortMs = ipLog.recordedAt ? Date.parse(ipLog.recordedAt) || 0 : 0;
      const tone: 'green' | 'blue' | 'purple' | 'red' =
        ipLog.outcome.includes('REJECTED') || ipLog.outcome.includes('BLOCKED') || ipLog.outcome === 'IP_REVOKED'
          ? 'red'
          : ipLog.outcome === 'IP_ADDED'
          ? 'purple'
          : ipLog.outcome === 'LOGIN_ALLOWED'
          ? 'green'
          : 'blue';
      items.push({
        id: `ip-${ipLog.id}`,
        timeText: formatShortTimestamp(ipLog.recordedAt || ipLog.createdAt),
        sortMs,
        summary: ipLog.reason,
        tone,
      });
    }

    return items.sort((a, b) => b.sortMs - a.sortMs).slice(0, 5);
  }, [auditLogs, ipAccessLogs]);

  const parsedImport = useMemo(
    () =>
      importRawText.trim()
        ? parseDashboardImportRows(importRawText, { defaultEnvironment: importDefaultEnv, maxRows: 100 })
        : { validRows: [], errors: [], warnings: [] },
    [importRawText, importDefaultEnv]
  );

  const nextUniqueProxyForForm = useMemo(() => {
    const excludeAcctId = editingAccount?.id;
    return allocateUniqueProxyAssignment({
      existingIps: [
        ...accounts
          .filter((a) => !a.archived && a.id !== excludeAcctId)
          .map((a) => a.assignedIpAddress || ''),
        ...authorizedIps
          .filter((ip) => ip.associatedAccountId !== excludeAcctId)
          .map((ip) => ip.ipAddress),
      ],
      existingProxyRefs: [
        ...accounts
          .filter((a) => !a.archived && a.id !== excludeAcctId)
          .map((a) => a.proxyReference || ''),
        ...authorizedIps
          .filter((ip) => ip.associatedAccountId !== excludeAcctId)
          .map((ip) => ip.proxyReference || ''),
      ],
      seedIndex: accounts.length,
    });
  }, [accounts, authorizedIps, editingAccount]);

  const openAddModal = () => {
    if (!canEdit) {
      onNotify('Read-Only Subscriber', ADMIN_ONLY_ERROR_MESSAGE, 'warning');
      return;
    }
    setEditingAccount(null);
    setFormCode(`MP-${Date.now().toString().slice(-5)}`);
    setFormName('');
    setFormBiz('');
    setFormMegaPassword('');
    setFormGmailEmail('');
    setFormGmailProvider('gmail.com');
    setFormGmailPassword('');
    setFormUsMailEmail('');
    setFormUsMailPassword('');
    setFormIpAddress(nextUniqueProxyForForm.ipAddress);
    setFormProxyRef(nextUniqueProxyForForm.proxyReference);
    setFormIpLabel('Dedicated Account Proxy');
    setFormIpRestrict(true);
    setFormStatus('ACTIVE');
    setFormState('NY');
    setFormCity('New York City');
    setFormZip('10019');
    setFormMobile('');
    setFormEnv('production');
    setFormNotes('');
    setShowFormPasswords({ mega: false, gmail: false, usMail: false });
    setFormModalOpen(true);
  };

  const openEditModal = (acc: AdvertiserAccount) => {
    if (!canEdit) {
      onNotify('Read-Only Subscriber', ADMIN_ONLY_ERROR_MESSAGE, 'warning');
      return;
    }
    setEditingAccount(acc);
    setFormCode(acc.accountCode);
    setFormName(acc.advertiserName);
    setFormBiz(acc.businessIdentifier);
    setFormMegaPassword('');
    setFormGmailEmail(acc.gmailEmail || acc.email || '');
    setFormGmailProvider(acc.gmailProvider || 'gmail.com');
    setFormGmailPassword('');
    setFormUsMailEmail(acc.usMailEmail || '');
    setFormUsMailPassword('');
    setFormIpAddress(acc.assignedIpAddress || '');
    setFormProxyRef(acc.proxyReference || '');
    setFormIpLabel('Assigned Account Proxy');
    setFormIpRestrict(Boolean(acc.ipRestrictionEnabled));
    setFormStatus(acc.status);
    setFormState(acc.primaryState);
    setFormCity(acc.primaryCity);
    setFormZip(acc.targetZip);
    setFormMobile(acc.mobileNumber || '');
    setFormEnv(acc.environment);
    setFormNotes(acc.notes || '');
    setShowFormPasswords({ mega: false, gmail: false, usMail: false });
    setFormModalOpen(true);
  };

  const handleSaveForm = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!canEdit) {
      onNotify('Read-Only Subscriber', ADMIN_ONLY_ERROR_MESSAGE, 'warning');
      return;
    }

    const normalized = normalizeManualAccountInput({
      input: {
        accountCode: editingAccount ? editingAccount.accountCode : formCode,
        advertiserName: formName,
        businessIdentifier: formBiz,
        gmailEmail: formGmailEmail,
        gmailProvider: formGmailProvider,
        usMailEmail: formUsMailEmail,
        assignedIpAddress: formIpAddress,
        proxyReference: formProxyRef,
        primaryState: formState,
        primaryCity: formCity,
        targetZip: formZip,
        mobileNumber: formMobile,
        status: formStatus,
        environment: formEnv,
        notes: formNotes,
        currentAccountId: editingAccount?.id,
      },
      existingAccounts: accounts,
      existingIps: authorizedIps,
    });

    setSavingForm(true);
    try {
      const payload: CompleteAccountFormInput = {
        accountCode: normalized.accountCode,
        advertiserName: normalized.advertiserName,
        businessIdentifier: normalized.businessIdentifier,
        megaPassword: formMegaPassword.trim() || undefined,
        gmailEmail: normalized.gmailEmail,
        gmailProvider: normalized.gmailProvider,
        gmailPassword: formGmailPassword.trim() || undefined,
        usMailEmail: normalized.usMailEmail,
        usMailPassword: formUsMailPassword.trim() || undefined,
        assignedIpAddress: normalized.assignedIpAddress,
        proxyReference: normalized.proxyReference,
        ipProxyLabel: formIpLabel.trim() || `${normalized.advertiserName} (${normalized.usLocation.stateCode}) Proxy`,
        ipRestrictionEnabled: formIpRestrict,
        status: normalized.status,
        primaryState: normalized.usLocation.stateCode,
        primaryCity: normalized.usLocation.city,
        targetZip: normalized.usLocation.zipCode,
        mobileNumber: normalized.mobileNumber,
        environment: normalized.environment,
        notes: normalized.notes,
      };
      if (editingAccount) {
        await onUpdateCompleteAccount(editingAccount, payload);
        onNotify(
          'Account Updated & Synced to US',
          `Saved ${payload.advertiserName} (${payload.primaryCity}, ${payload.primaryState}).`,
          'success'
        );
      } else {
        const result = await onCreateCompleteAccount(payload);
        if (result) {
          setCreatedSummary(result);
        }
        setGoogleSearch('');
        setPage(1);
        onNotify(
          'Account Added & Synced to US',
          result?.starterAdId
            ? `Created ${payload.accountCode} (${payload.primaryCity}, ${payload.primaryState} · ${payload.targetZip}) with Ad ID ${result.starterAdId}.`
            : `Created account ${payload.advertiserName} synced to ${payload.primaryCity}, ${payload.primaryState}.`,
          'success'
        );
      }
      setFormModalOpen(false);
      setFormMegaPassword('');
      setFormGmailPassword('');
      setFormUsMailPassword('');
    } catch (err) {
      onNotify('Save Failed', err instanceof Error ? err.message : 'Unable to save account.', 'error');
    } finally {
      setSavingForm(false);
    }
  };

  const handleToggleRevealSecret = async (cacheKey: string, credentialId: string) => {
    if (revealedSecrets[cacheKey]) {
      setRevealedSecrets((prev) => {
        const next = { ...prev };
        delete next[cacheKey];
        return next;
      });
      return;
    }
    if (!canEdit) {
      onNotify('Read-Only Subscriber', ADMIN_ONLY_ERROR_MESSAGE, 'warning');
      return;
    }
    if (!credentialId) {
      onNotify('No Password Saved', 'Use Set or Edit to encrypt and store a password for this email.', 'info');
      return;
    }
    setRevealingKey(cacheKey);
    try {
      const plaintext = await onRevealCredential(credentialId);
      setRevealedSecrets((prev) => ({ ...prev, [cacheKey]: plaintext }));
    } catch (err) {
      onNotify('Decrypt Failed', err instanceof Error ? err.message : 'Unable to decrypt password.', 'error');
    } finally {
      setRevealingKey(null);
    }
  };

  const pageHasRevealedSecrets = useMemo(
    () =>
      paginatedGoogleAccounts.some((item) => {
        const gmailKey = item.linkedAccount ? `gmail-${item.linkedAccount.id}` : `gdir-${item.key}`;
        const usMailKey = item.linkedAccount ? `usmail-${item.linkedAccount.id}` : `usmaildir-${item.key}`;
        const megaKey = item.linkedAccount ? `mega-${item.linkedAccount.id}` : `megadir-${item.key}`;
        return (
          Boolean(revealedSecrets[gmailKey]) ||
          Boolean(revealedSecrets[usMailKey]) ||
          Boolean(revealedSecrets[megaKey])
        );
      }),
    [paginatedGoogleAccounts, revealedSecrets]
  );

  const handleToggleRevealPagePasswords = async () => {
    if (!canEdit) {
      onNotify('Read-Only Subscriber', ADMIN_ONLY_ERROR_MESSAGE, 'warning');
      return;
    }
    if (pageHasRevealedSecrets) {
      setRevealedSecrets({});
      return;
    }
    setRevealingPageAll(true);
    try {
      const updates: Record<string, string> = {};
      for (const item of paginatedGoogleAccounts) {
        const gmailKey = item.linkedAccount ? `gmail-${item.linkedAccount.id}` : `gdir-${item.key}`;
        const usMailKey = item.linkedAccount ? `usmail-${item.linkedAccount.id}` : `usmaildir-${item.key}`;
        const megaKey = item.linkedAccount ? `mega-${item.linkedAccount.id}` : `megadir-${item.key}`;

        if (item.credentialId && !revealedSecrets[gmailKey]) {
          try {
            updates[gmailKey] = await onRevealCredential(item.credentialId);
          } catch {
            // Skip undecryptable entry
          }
        }
        if (item.usMailCredentialId && !revealedSecrets[usMailKey]) {
          try {
            updates[usMailKey] = await onRevealCredential(item.usMailCredentialId);
          } catch {
            // Skip undecryptable entry
          }
        }
        if (item.megaCredentialId && !revealedSecrets[megaKey]) {
          try {
            updates[megaKey] = await onRevealCredential(item.megaCredentialId);
          } catch {
            // Skip undecryptable entry
          }
        }
      }
      if (Object.keys(updates).length === 0) {
        onNotify(
          'No Saved Passwords on Page',
          'Use "Set" or "Import Accounts" to store AES-256-GCM encrypted password sets first.',
          'info'
        );
      } else {
        setRevealedSecrets((prev) => ({ ...prev, ...updates }));
      }
    } finally {
      setRevealingPageAll(false);
    }
  };

  const handleExportCsv = () => {
    const linkedExport = filteredGoogleAccounts
      .map((item) => item.linkedAccount)
      .filter((a): a is AdvertiserAccount => Boolean(a));
    const exportList =
      linkedExport.length > 0 ? linkedExport : !googleSearch.trim() ? activeAccounts : [];
    const csv = exportAccountsToCsv(exportList);
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = `megamanager-accounts-${new Date().toISOString().slice(0, 10)}.csv`;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    URL.revokeObjectURL(url);
    onNotify(
      'CSV Exported',
      `Exported ${exportList.length} account record(s). Passwords are excluded by security policy.`,
      'success'
    );
  };

  const handleRefresh = async () => {
    setRefreshing(true);
    try {
      await onRefreshWorkspace();
      onNotify('Workspace Refreshed', 'Live database metrics and IP authorization status synchronized.', 'success');
    } catch (err) {
      onNotify('Refresh Failed', err instanceof Error ? err.message : 'Unable to refresh.', 'error');
    } finally {
      setRefreshing(false);
    }
  };

  const availableCities = useMemo(() => getCitiesByState(formState), [formState]);

  if (!canEdit) {
    return (
      <div className="space-y-6">
        <div className="bg-white dark:bg-slate-900 border border-slate-200/90 dark:border-slate-800 rounded-2xl p-6 sm:p-8 shadow-sm max-w-3xl mx-auto space-y-5">
          <div className="flex items-start gap-4">
            <div className="w-12 h-12 rounded-2xl bg-blue-50 dark:bg-blue-950/60 border border-blue-200/80 dark:border-blue-800/70 flex items-center justify-center shrink-0">
              <Lock className="w-6 h-6 text-blue-600 dark:text-blue-400" />
            </div>
            <div className="space-y-1.5 min-w-0">
              <span className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-md bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-300 text-[11px] font-semibold">
                Administrator Access Required
              </span>
              <h2 className="font-display text-lg sm:text-xl font-bold text-slate-900 dark:text-white">
                Users&apos; Account Details Are Restricted to Admin Only
              </h2>
              <p className="text-xs sm:text-sm text-slate-600 dark:text-slate-300 leading-relaxed">
                Signed in as{' '}
                <span className="font-mono font-semibold text-slate-900 dark:text-white">
                  {currentAuthEmail || 'Subscriber'}
                </span>
                . Account directories, emails, saved Google login records, credentials, and proxy IPs are visible exclusively to the workspace administrator.
              </p>
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
            <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-950/60 p-3.5 space-y-1">
              <span className="text-[11px] font-semibold uppercase tracking-wide text-slate-500 dark:text-slate-400">
                Session Residency Status
              </span>
              <p className="font-semibold text-slate-900 dark:text-white">
                {isUsResident
                  ? `US Verified (${clientCountryCode})`
                  : `Restricted Region (${clientCountryCode})`}
              </p>
              <p className="font-mono text-[11px] text-slate-500 dark:text-slate-400">
                {clientLocationLabel || clientIp || 'Verified session connection'}
              </p>
            </div>

            <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-950/60 p-3.5 space-y-1">
              <span className="text-[11px] font-semibold uppercase tracking-wide text-slate-500 dark:text-slate-400">
                Site Protection Status
              </span>
              <p className="font-semibold text-slate-900 dark:text-white">
                {vpnSiteGuardEnabled ? 'VPN Site Blocker ON (Verified)' : 'Standard US Geo-Gate Active'}
              </p>
              <p className="text-[11px] text-slate-500 dark:text-slate-400">
                Contact the Root Administrator if you need allowlist or elevated workspace access.
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2.5 pt-2 border-t border-slate-100 dark:border-slate-800">
            <button
              type="button"
              onClick={() => onNavigate('settings')}
              className="px-4 py-2 rounded-xl bg-blue-600 hover:bg-blue-700 text-white text-xs font-semibold cursor-pointer"
            >
              Open Session Settings
            </button>
            <button
              type="button"
              onClick={() => onNavigate('help')}
              className="px-4 py-2 rounded-xl border border-slate-200 dark:border-slate-700 text-xs font-semibold text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 cursor-pointer"
            >
              Help &amp; Support
            </button>
            <button
              type="button"
              disabled={refreshing}
              onClick={() => void handleRefresh()}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl border border-slate-200 dark:border-slate-700 text-xs font-semibold text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 cursor-pointer disabled:opacity-60"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${refreshing ? 'animate-spin' : ''}`} />
              <span>{refreshing ? 'Refreshing...' : 'Refresh Session'}</span>
            </button>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-6">
      {/* Admin VPN Site Blocker Control Card */}
      <div
        className={`rounded-2xl border p-4 sm:p-5 shadow-sm flex flex-col lg:flex-row lg:items-center justify-between gap-4 transition-colors ${
          vpnSiteGuardEnabled
            ? 'bg-emerald-50/80 border-emerald-300/90 dark:bg-emerald-950/35 dark:border-emerald-800/80'
            : 'bg-white border-slate-200/90 dark:bg-slate-900 dark:border-slate-800'
        }`}
      >
        <div className="flex items-start gap-3.5 min-w-0">
          <div
            className={`w-11 h-11 rounded-2xl flex items-center justify-center shrink-0 border ${
              vpnSiteGuardEnabled
                ? 'bg-emerald-600 text-white border-emerald-500 shadow-sm'
                : 'bg-slate-100 text-slate-700 border-slate-200 dark:bg-slate-800 dark:text-slate-200 dark:border-slate-700'
            }`}
          >
            {vpnSiteGuardEnabled ? <ShieldCheck className="w-5 h-5" /> : <Shield className="w-5 h-5" />}
          </div>
          <div className="min-w-0 space-y-1">
            <div className="flex flex-wrap items-center gap-2">
              <h2 className="font-display text-sm sm:text-base font-bold text-slate-900 dark:text-white leading-tight">
                VPN Site Blocker (Block Non-Users)
              </h2>
              <span
                className={`inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-md text-[11px] font-bold ${
                  vpnSiteGuardEnabled
                    ? 'bg-emerald-600 text-white'
                    : 'bg-slate-200/80 text-slate-700 dark:bg-slate-800 dark:text-slate-300'
                }`}
              >
                {vpnSiteGuardEnabled ? 'VPN BLOCKER ON' : 'VPN BLOCKER OFF'}
              </span>
              <span className="inline-flex items-center px-2 py-0.5 rounded-md bg-blue-50 dark:bg-blue-950/50 text-blue-700 dark:text-blue-300 text-[10px] font-mono font-semibold">
                {enforcementMode === 'ENFORCE' ? 'STRICT ENFORCE' : 'MONITOR'}
              </span>
            </div>
            <p className="text-xs text-slate-600 dark:text-slate-300 leading-relaxed">
              {vpnSiteGuardEnabled
                ? `Active: Non-authorized users and unallowlisted connections are blocked from the site (${clientIp ? `your Admin IP ${clientIp} stays authorized` : 'Admin session authorized'}).`
                : 'Turn ON VPN Site Blocker to lock out unauthorized/non-allowlisted users from accessing the site while keeping your Admin IP authorized.'}
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2.5 shrink-0">
          <button
            type="button"
            onClick={() => onNavigate('settings')}
            className={`inline-flex items-center gap-1.5 px-3 py-2 rounded-xl border text-xs font-semibold cursor-pointer transition-colors ${
              pinConfigured
                ? 'border-emerald-200 bg-white/80 text-emerald-700 hover:bg-emerald-50 dark:border-emerald-800 dark:bg-slate-950/70 dark:text-emerald-300'
                : 'border-amber-300 bg-amber-50 text-amber-800 hover:bg-amber-100 dark:border-amber-800 dark:bg-amber-950/50 dark:text-amber-300'
            }`}
          >
            <KeyRound className="w-3.5 h-3.5" />
            <span>{pinConfigured ? 'Reset PIN Ready' : 'Set Reset PIN'}</span>
          </button>

          {onToggleVpnSiteGuard && (
            <button
              type="button"
              role="switch"
              aria-checked={Boolean(vpnSiteGuardEnabled)}
              aria-label="Toggle VPN Site Blocker"
              disabled={togglingVpnGuard}
              onClick={() => void onToggleVpnSiteGuard(!vpnSiteGuardEnabled)}
              className={`inline-flex items-center gap-3 px-3.5 py-2 rounded-xl border text-xs font-bold shadow-sm transition-colors cursor-pointer disabled:opacity-60 ${
                vpnSiteGuardEnabled
                  ? 'bg-emerald-600 hover:bg-emerald-700 border-emerald-500 text-white'
                  : 'bg-white hover:bg-slate-50 border-slate-300 text-slate-800 dark:bg-slate-900 dark:hover:bg-slate-800 dark:border-slate-700 dark:text-slate-100'
              }`}
            >
              <Wifi className="w-3.5 h-3.5 shrink-0" />
              <span>
                {togglingVpnGuard
                  ? 'Updating VPN Blocker...'
                  : vpnSiteGuardEnabled
                  ? 'VPN Blocker: ON (Non-Users Blocked)'
                  : 'VPN Blocker: OFF · Toggle ON'}
              </span>
              <span
                aria-hidden="true"
                className={`relative inline-flex h-5 w-9 shrink-0 items-center rounded-full transition-colors ${
                  vpnSiteGuardEnabled ? 'bg-white/30' : 'bg-slate-300 dark:bg-slate-700'
                }`}
              >
                <span
                  className={`inline-block h-3.5 w-3.5 transform rounded-full bg-white shadow transition-transform ${
                    vpnSiteGuardEnabled ? 'translate-x-4.5' : 'translate-x-1'
                  }`}
                />
              </span>
            </button>
          )}
        </div>
      </div>

      {/* Row 1: Four Vibrant Summary Panels */}
      <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-3.5">
        <button
          type="button"
          onClick={() => onNavigate('gmail')}
          className="bg-card-gmail text-white rounded-2xl p-4 shadow-md shadow-blue-900/15 hover:shadow-lg hover:-translate-y-0.5 transition-all text-left flex items-center gap-3.5 cursor-pointer"
        >
          <div className="w-12 h-12 rounded-2xl bg-white flex items-center justify-center shrink-0 shadow-sm">
            <svg viewBox="0 0 24 24" className="w-7 h-7" aria-hidden="true">
              <path fill="#EA4335" d="M20 6v12h-3V9.5L12 13.5 7 9.5V18H4V6l8 6 8-6z" />
              <path fill="#4285F4" d="M4 6v12h3V9.5L4 6z" />
              <path fill="#34A853" d="M20 6v12h-3V9.5L20 6z" />
            </svg>
          </div>
          <div className="min-w-0">
            <p className="text-2xl font-bold font-display tabular-nums leading-none">
              {summaryStats.totalGmail}
            </p>
            <p className="text-sm font-semibold text-white/95 mt-1">Gmail Accounts</p>
            <p className="text-xs font-medium text-emerald-200 mt-0.5 tabular-nums">
              ↑ {summaryStats.activeGmail} Active
            </p>
          </div>
        </button>

        <button
          type="button"
          onClick={() => onNavigate('mega')}
          className="bg-card-mega text-white rounded-2xl p-4 shadow-md shadow-rose-900/15 hover:shadow-lg hover:-translate-y-0.5 transition-all text-left flex items-center gap-3.5 cursor-pointer"
        >
          <div className="w-12 h-12 rounded-full bg-white flex items-center justify-center shrink-0 shadow-sm">
            <span className="text-xl font-extrabold text-rose-600 font-display">M</span>
          </div>
          <div className="min-w-0">
            <p className="text-2xl font-bold font-display tabular-nums leading-none">
              {summaryStats.totalMega}
            </p>
            <p className="text-sm font-semibold text-white/95 mt-1">Mega Accounts</p>
            <p className="text-xs font-medium text-emerald-100 mt-0.5 tabular-nums">
              ↑ {summaryStats.activeMega} Active
            </p>
          </div>
        </button>

        <button
          type="button"
          onClick={() => onNavigate('mega')}
          className="bg-card-usmail text-white rounded-2xl p-4 shadow-md shadow-emerald-900/15 hover:shadow-lg hover:-translate-y-0.5 transition-all text-left flex items-center gap-3.5 cursor-pointer"
        >
          <div className="w-12 h-12 rounded-2xl bg-white/15 border border-white/25 flex items-center justify-center shrink-0">
            <Mail className="w-6 h-6 text-white" />
          </div>
          <div className="min-w-0">
            <p className="text-2xl font-bold font-display tabular-nums leading-none">
              {summaryStats.totalUsMail}
            </p>
            <p className="text-sm font-semibold text-white/95 mt-1">US Mail Accounts</p>
            <p className="text-xs font-medium text-emerald-50 mt-0.5 tabular-nums">
              ↑ {summaryStats.activeUsMail} Active
            </p>
          </div>
        </button>

        <button
          type="button"
          onClick={() => onNavigate('proxy_ip')}
          className="bg-card-ip text-white rounded-2xl p-4 shadow-md shadow-purple-900/15 hover:shadow-lg hover:-translate-y-0.5 transition-all text-left flex items-center gap-3.5 cursor-pointer"
        >
          <div className="w-12 h-12 rounded-2xl bg-white/15 border border-white/25 flex items-center justify-center shrink-0">
            <MapPin className="w-6 h-6 text-white" />
          </div>
          <div className="min-w-0">
            <p className="text-2xl font-bold font-display tabular-nums leading-none">
              {summaryStats.totalIps}
            </p>
            <p className="text-sm font-semibold text-white/95 mt-1">IP Addresses</p>
            <p className="text-xs font-medium text-purple-100 mt-0.5 tabular-nums">
              ↑ {summaryStats.onlineIps} Online
            </p>
          </div>
        </button>
      </div>

      {/* Active US Residency & Proxy Region Status Bar */}
      <div className="bg-white dark:bg-slate-900 border border-slate-200/90 dark:border-slate-800 rounded-2xl px-4 py-3 shadow-sm flex flex-col xl:flex-row xl:items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-2.5 min-w-0">
          <span
            className={`inline-flex items-center gap-2 px-3 py-1 rounded-full text-xs font-bold tracking-tight ${
              isUsResident || canEdit
                ? 'bg-emerald-50 text-emerald-700 border border-emerald-200/90 dark:bg-emerald-950/60 dark:text-emerald-300 dark:border-emerald-800/80 residency-pulse-badge'
                : 'bg-rose-50 text-rose-700 border border-rose-200/90 dark:bg-rose-950/60 dark:text-rose-300 dark:border-rose-800/80'
            }`}
          >
            <span
              className={`w-2 h-2 rounded-full shrink-0 ${
                isUsResident || canEdit
                  ? 'residency-pulse-dot bg-emerald-500 text-emerald-500'
                  : 'bg-rose-500'
              }`}
            />
            <span>
              {isUsResident
                ? 'US Citizens Only · US Verified'
                : canEdit
                ? `Admin Unrestricted (${clientCountryCode})`
                : `Non-US Restricted (${clientCountryCode})`}
            </span>
          </span>
          <span className="text-xs text-slate-600 dark:text-slate-300 truncate">
            {clientLocationLabel
              ? `${clientLocationLabel}${clientIp ? ` · ${clientIp}` : ''}`
              : clientIp
              ? `Session IP ${clientIp}`
              : 'US Citizens Only · Targeting the United States'}
          </span>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {regionalSummaries.map((reg) => {
            const isVerifiedActive = reg.residencyStatus === 'US_RESIDENT_VERIFIED';
            const isRestricted = reg.residencyStatus === 'NON_US_RESTRICTED';
            return (
              <button
                key={reg.region}
                type="button"
                onClick={() => onNavigate('proxy_ip')}
                title={`Open US Proxy & Residency Map for ${reg.region} (${reg.activeProxies} active / ${reg.totalProxies} total)`}
                className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full border text-[11px] font-semibold transition-colors cursor-pointer whitespace-nowrap ${
                  isVerifiedActive
                    ? 'residency-pulse-badge bg-emerald-50/90 hover:bg-emerald-100/90 border-emerald-200 text-emerald-800 dark:bg-emerald-950/50 dark:hover:bg-emerald-950/80 dark:border-emerald-800/80 dark:text-emerald-200'
                    : isRestricted
                    ? 'bg-rose-50/90 hover:bg-rose-100/90 border-rose-200 text-rose-700 dark:bg-rose-950/40 dark:border-rose-800/70 dark:text-rose-300'
                    : 'bg-slate-50 hover:bg-slate-100 border-slate-200 text-slate-600 dark:bg-slate-800/70 dark:hover:bg-slate-800 dark:border-slate-700 dark:text-slate-300'
                }`}
              >
                {isVerifiedActive ? (
                  <span className="residency-pulse-dot w-1.5 h-1.5 rounded-full bg-emerald-500 text-emerald-500 shrink-0" />
                ) : (
                  <span
                    className={`w-1.5 h-1.5 rounded-full shrink-0 ${
                      isRestricted ? 'bg-rose-500' : 'bg-slate-400'
                    }`}
                  />
                )}
                <span>{reg.region}</span>
                <span className="font-bold">
                  {isVerifiedActive ? 'US Verified' : isRestricted ? 'Restricted' : 'Standby'}
                </span>
                <span className="font-mono text-[10px] opacity-80 tabular-nums">
                  ({reg.activeProxies}/{reg.totalProxies})
                </span>
              </button>
            );
          })}
        </div>
      </div>

      {/* Authenticated Google Session Identity, Public IP & VPN / Proxy Intelligence */}
      <div className="bg-white dark:bg-slate-900 border border-slate-200/90 dark:border-slate-800 rounded-2xl p-4 sm:p-5 shadow-sm space-y-4">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div className="flex items-center gap-3 min-w-0">
            {latestGoogleSessionRecord?.avatarUrl ? (
              <img
                src={latestGoogleSessionRecord.avatarUrl}
                alt={latestGoogleSessionRecord.fullName}
                referrerPolicy="no-referrer"
                className="w-10 h-10 rounded-xl object-cover border border-slate-200 dark:border-slate-700 shrink-0"
              />
            ) : (
              <div className="w-10 h-10 rounded-xl bg-blue-50 dark:bg-blue-950/60 border border-blue-100 dark:border-blue-900/60 flex items-center justify-center shrink-0">
                <UserCheck className="w-5 h-5 text-blue-600 dark:text-blue-400" />
              </div>
            )}
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-2">
                <h2 className="font-display text-sm sm:text-base font-bold text-slate-900 dark:text-white leading-tight">
                  Google Login &amp; VPN / Proxy Intelligence
                </h2>
                {latestGoogleSessionRecord && (
                  <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-blue-50 dark:bg-blue-950/60 text-blue-700 dark:text-blue-300 border border-blue-200/80 dark:border-blue-800/80 text-[10px] font-semibold">
                    {latestGoogleSessionRecord.identitySource === 'google_oauth_userinfo'
                      ? 'Google OAuth UserInfo'
                      : 'Firebase ID Token'}
                  </span>
                )}
                {latestGoogleSessionRecord && (
                  <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300 text-[10px] font-mono">
                    {latestGoogleSessionRecord.intelligenceSource}
                  </span>
                )}
              </div>
              <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5 truncate">
                {latestGoogleSessionRecord
                  ? `Captured at ${formatShortTimestamp(latestGoogleSessionRecord.loggedInAt)} · ${googleLoginRecords.length} login record${googleLoginRecords.length === 1 ? '' : 's'} saved`
                  : isGoogleAuthSession
                  ? 'Capturing authenticated Google profile, backend public IP, and VPN/proxy status...'
                  : 'Signed in via local administrator credentials — sign in with Google to capture live OAuth identity & VPN/proxy telemetry'}
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            {isGoogleAuthSession && onRecheckGoogleIpIntelligence && (
              <button
                type="button"
                disabled={capturingGoogleLogin || recheckingIpIntel}
                onClick={async () => {
                  setRecheckingIpIntel(true);
                  try {
                    await onRecheckGoogleIpIntelligence();
                    onNotify(
                      'IP & VPN Intelligence Updated',
                      'Google OAuth identity, backend public IP, and VPN/proxy status re-verified and saved.',
                      'success'
                    );
                  } catch (err) {
                    onNotify(
                      'IP Check Failed',
                      err instanceof Error ? err.message : 'Unable to refresh IP intelligence.',
                      'error'
                    );
                  } finally {
                    setRecheckingIpIntel(false);
                  }
                }}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-blue-600 hover:bg-blue-700 text-white text-xs font-semibold shadow-sm transition-colors cursor-pointer disabled:opacity-60"
              >
                <RefreshCw
                  className={`w-3.5 h-3.5 ${capturingGoogleLogin || recheckingIpIntel ? 'animate-spin' : ''}`}
                />
                <span>
                  {capturingGoogleLogin || recheckingIpIntel ? 'Checking IP...' : 'Re-check IP & VPN'}
                </span>
              </button>
            )}
          </div>
        </div>

        {latestGoogleSessionRecord ? (
          <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-4 gap-3 text-xs">
            {/* Full Name & Gmail */}
            <div className="rounded-xl border border-slate-200/80 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-950/60 p-3 space-y-1.5">
              <div className="flex items-center justify-between gap-2">
                <span className="text-[11px] font-semibold uppercase tracking-wide text-slate-500 dark:text-slate-400">
                  Google Identity
                </span>
                <span
                  className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-[10px] font-semibold ${
                    latestGoogleSessionRecord.emailVerified
                      ? 'bg-emerald-50 text-emerald-700 border border-emerald-200 dark:bg-emerald-950/50 dark:text-emerald-300 dark:border-emerald-800/70'
                      : 'bg-amber-50 text-amber-700 border border-amber-200 dark:bg-amber-950/50 dark:text-amber-300 dark:border-amber-800/70'
                  }`}
                >
                  {latestGoogleSessionRecord.emailVerified ? 'Verified Gmail' : 'Unverified'}
                </span>
              </div>
              <p className="text-sm font-bold text-slate-900 dark:text-white truncate">
                {latestGoogleSessionRecord.fullName}
              </p>
              <div className="flex items-center gap-1.5 text-slate-600 dark:text-slate-300 min-w-0">
                <GoogleProviderLogo />
                <span className="font-mono text-[11px] truncate">
                  {latestGoogleSessionRecord.gmailAddress}
                </span>
              </div>
            </div>

            {/* Public IP & Geo Location */}
            <div className="rounded-xl border border-slate-200/80 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-950/60 p-3 space-y-1.5">
              <div className="flex items-center justify-between gap-2">
                <span className="text-[11px] font-semibold uppercase tracking-wide text-slate-500 dark:text-slate-400">
                  Backend Public IP
                </span>
                <span className="px-2 py-0.5 rounded-md bg-slate-200/70 dark:bg-slate-800 text-slate-700 dark:text-slate-300 text-[10px] font-mono">
                  {latestGoogleSessionRecord.ipVersion}
                </span>
              </div>
              <div className="flex items-center gap-1.5">
                <Globe className="w-4 h-4 text-purple-600 dark:text-purple-400 shrink-0" />
                <span className="text-sm font-bold font-mono text-slate-900 dark:text-white tabular-nums truncate">
                  {latestGoogleSessionRecord.publicIp}
                </span>
              </div>
              <p className="text-[11px] text-slate-600 dark:text-slate-300 truncate">
                {[
                  latestGoogleSessionRecord.city,
                  latestGoogleSessionRecord.region,
                  latestGoogleSessionRecord.countryCode,
                ]
                  .filter(Boolean)
                  .join(', ') || latestGoogleSessionRecord.countryCode}
                {latestGoogleSessionRecord.asn ? ` · ${latestGoogleSessionRecord.asn}` : ''}
              </p>
            </div>

            {/* ISP & Organization */}
            <div className="rounded-xl border border-slate-200/80 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-950/60 p-3 space-y-1.5">
              <div className="flex items-center justify-between gap-2">
                <span className="text-[11px] font-semibold uppercase tracking-wide text-slate-500 dark:text-slate-400">
                  Network / Carrier
                </span>
                <span
                  className={`px-2 py-0.5 rounded-md text-[10px] font-semibold ${
                    latestGoogleSessionRecord.accessAllowed
                      ? 'bg-emerald-50 text-emerald-700 dark:bg-emerald-950/50 dark:text-emerald-300'
                      : 'bg-rose-50 text-rose-700 dark:bg-rose-950/50 dark:text-rose-300'
                  }`}
                >
                  {latestGoogleSessionRecord.accessAllowed ? 'Session Allowed' : 'Restricted'}
                </span>
              </div>
              <div className="flex items-center gap-1.5 min-w-0">
                <Server className="w-4 h-4 text-sky-600 dark:text-sky-400 shrink-0" />
                <span className="text-sm font-semibold text-slate-900 dark:text-white truncate">
                  {latestGoogleSessionRecord.isp}
                </span>
              </div>
              <p className="text-[11px] text-slate-600 dark:text-slate-300 truncate">
                {latestGoogleSessionRecord.organization || latestGoogleSessionRecord.isp}
              </p>
            </div>

            {/* VPN / Proxy / Tor / Datacenter Indicators */}
            <div
              className={`rounded-xl border p-3 space-y-2 ${
                latestGoogleSessionRecord.vpnOrProxyDetected
                  ? 'border-amber-300 bg-amber-50/70 dark:border-amber-800/80 dark:bg-amber-950/30'
                  : 'border-emerald-200 bg-emerald-50/60 dark:border-emerald-800/70 dark:bg-emerald-950/25'
              }`}
            >
              <div className="flex items-center justify-between gap-2">
                <span className="text-[11px] font-semibold uppercase tracking-wide text-slate-600 dark:text-slate-300">
                  VPN / Proxy Status
                </span>
                {latestGoogleSessionRecord.vpnOrProxyDetected ? (
                  <ShieldAlert className="w-4 h-4 text-amber-600 dark:text-amber-400 shrink-0" />
                ) : (
                  <Shield className="w-4 h-4 text-emerald-600 dark:text-emerald-400 shrink-0" />
                )}
              </div>
              <p className="text-sm font-bold text-slate-900 dark:text-white truncate">
                {latestGoogleSessionRecord.detectionLabel}
                {latestGoogleSessionRecord.vpnService
                  ? ` (${latestGoogleSessionRecord.vpnService})`
                  : ''}
              </p>
              <div className="grid grid-cols-2 gap-1.5 text-[10px] font-semibold">
                <span
                  className={`inline-flex items-center justify-between px-2 py-0.5 rounded border ${
                    latestGoogleSessionRecord.isVpn
                      ? 'bg-amber-100 text-amber-900 border-amber-300 dark:bg-amber-900/50 dark:text-amber-200 dark:border-amber-700'
                      : 'bg-white/80 text-slate-600 border-slate-200 dark:bg-slate-900/70 dark:text-slate-300 dark:border-slate-700'
                  }`}
                >
                  <span>VPN</span>
                  <span>{latestGoogleSessionRecord.isVpn ? 'YES' : 'NO'}</span>
                </span>
                <span
                  className={`inline-flex items-center justify-between px-2 py-0.5 rounded border ${
                    latestGoogleSessionRecord.isProxy
                      ? 'bg-amber-100 text-amber-900 border-amber-300 dark:bg-amber-900/50 dark:text-amber-200 dark:border-amber-700'
                      : 'bg-white/80 text-slate-600 border-slate-200 dark:bg-slate-900/70 dark:text-slate-300 dark:border-slate-700'
                  }`}
                >
                  <span>Proxy</span>
                  <span>{latestGoogleSessionRecord.isProxy ? 'YES' : 'NO'}</span>
                </span>
                <span
                  className={`inline-flex items-center justify-between px-2 py-0.5 rounded border ${
                    latestGoogleSessionRecord.isTor
                      ? 'bg-rose-100 text-rose-900 border-rose-300 dark:bg-rose-900/50 dark:text-rose-200 dark:border-rose-700'
                      : 'bg-white/80 text-slate-600 border-slate-200 dark:bg-slate-900/70 dark:text-slate-300 dark:border-slate-700'
                  }`}
                >
                  <span>Tor</span>
                  <span>{latestGoogleSessionRecord.isTor ? 'YES' : 'NO'}</span>
                </span>
                <span
                  className={`inline-flex items-center justify-between px-2 py-0.5 rounded border ${
                    latestGoogleSessionRecord.isDatacenter
                      ? 'bg-sky-100 text-sky-900 border-sky-300 dark:bg-sky-900/50 dark:text-sky-200 dark:border-sky-700'
                      : 'bg-white/80 text-slate-600 border-slate-200 dark:bg-slate-900/70 dark:text-slate-300 dark:border-slate-700'
                  }`}
                >
                  <span>Datacenter</span>
                  <span>{latestGoogleSessionRecord.isDatacenter ? 'YES' : 'NO'}</span>
                </span>
              </div>
            </div>
          </div>
        ) : (
          <div className="rounded-xl border border-dashed border-slate-200 dark:border-slate-800 px-4 py-3 text-xs text-slate-500 dark:text-slate-400 flex items-center gap-2.5">
            <Wifi className="w-4 h-4 text-slate-400 shrink-0" />
            <span>
              {capturingGoogleLogin
                ? 'Retrieving Google OAuth user profile, backend IP address, and IP intelligence report...'
                : 'No Google OAuth login captured in this session yet. Sign in with Google to inspect Full Name, Gmail, Public IP, and VPN/Proxy indicators.'}
            </span>
          </div>
        )}
      </div>

      {/* Newly Created Profile Token & Posted WOMEN SEEK MEN Ad ID Summary */}
      {createdSummary && (
        <div className="bg-gradient-to-r from-amber-50 via-white to-indigo-50 dark:from-amber-950/40 dark:via-slate-900 dark:to-indigo-950/40 border border-amber-300 dark:border-amber-800 rounded-2xl p-4 shadow-sm flex flex-col lg:flex-row lg:items-center justify-between gap-4 text-xs">
          <div className="space-y-1.5 min-w-0">
            <div className="flex items-center gap-2">
              <KeyRound className="w-4 h-4 text-amber-600 dark:text-amber-400 shrink-0" />
              <h3 className="font-display text-sm font-bold text-slate-900 dark:text-white">
                Profile Ready: {createdSummary.advertiserName} ({createdSummary.accountCode})
              </h3>
            </div>
            <div className="flex flex-wrap items-center gap-3">
              {(createdSummary.plaintextTokenOnce || createdSummary.tokenPrefix) && (
                <div className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-white dark:bg-slate-950 border border-amber-200 dark:border-amber-800">
                  <span className="font-semibold text-amber-800 dark:text-amber-300">Profile Token:</span>
                  <span className="font-mono text-slate-900 dark:text-slate-100">
                    {createdSummary.plaintextTokenOnce || `${createdSummary.tokenPrefix}...`}
                  </span>
                  {createdSummary.plaintextTokenOnce && (
                    <button
                      type="button"
                      onClick={() =>
                        void handleCopyText(createdSummary.plaintextTokenOnce!, 'banner-token')
                      }
                      className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-amber-600 hover:bg-amber-700 text-white text-[10px] font-semibold cursor-pointer"
                    >
                      {copiedIdTag === 'banner-token' ? <Check className="w-3 h-3" /> : <Copy className="w-3 h-3" />}
                      <span>{copiedIdTag === 'banner-token' ? 'Copied' : 'Copy'}</span>
                    </button>
                  )}
                </div>
              )}
              {createdSummary.starterAdId && (
                <div className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-white dark:bg-slate-950 border border-indigo-200 dark:border-indigo-800">
                  <Megaphone className="w-3.5 h-3.5 text-rose-600" />
                  <span className="font-semibold text-indigo-800 dark:text-indigo-300">
                    WOMEN SEEK MEN Ad ID:
                  </span>
                  <span className="font-mono text-slate-900 dark:text-slate-100">
                    {createdSummary.starterAdId}
                  </span>
                  <button
                    type="button"
                    onClick={() => void handleCopyText(createdSummary.starterAdId!, 'banner-ad')}
                    className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-indigo-600 hover:bg-indigo-700 text-white text-[10px] font-semibold cursor-pointer"
                  >
                    {copiedIdTag === 'banner-ad' ? <Check className="w-3 h-3" /> : <Copy className="w-3 h-3" />}
                    <span>{copiedIdTag === 'banner-ad' ? 'Copied' : 'Copy ID'}</span>
                  </button>
                </div>
              )}
            </div>
          </div>
          <button
            type="button"
            onClick={() => setCreatedSummary(null)}
            className="self-start lg:self-center p-1.5 rounded-lg text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 cursor-pointer"
            aria-label="Dismiss created profile summary"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
      )}

      {/* Saved Google Accounts & Complete Linked Details (Unified Directory) */}
      <div className="bg-white dark:bg-slate-900 border border-slate-200/90 dark:border-slate-800 rounded-2xl shadow-sm overflow-hidden">
        <div className="px-4 py-3 flex flex-col xl:flex-row xl:items-center justify-between gap-2.5 border-b border-slate-100 dark:border-slate-800">
          <div className="flex items-center gap-2.5 min-w-0">
            <span className="w-8 h-8 rounded-xl bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 flex items-center justify-center shrink-0">
              <GoogleProviderLogo />
            </span>
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-2">
                <h2 className="font-display text-base font-bold text-slate-900 dark:text-white leading-tight">
                  Saved Google Accounts &amp; Details
                </h2>
                <span className="px-2 py-0.5 rounded-full bg-blue-50 dark:bg-blue-950/60 text-blue-700 dark:text-blue-300 text-[11px] font-semibold tabular-nums">
                  {savedGoogleAccounts.length} saved
                </span>
              </div>
              <p className="text-[11px] text-slate-500 dark:text-slate-400 truncate">
                Unified permanent directory for Google / Gmail, MegaPersonals, US Mail, encrypted credentials, and proxies across Demo &amp; Production
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <div className="relative flex-1 sm:flex-initial min-w-[180px]">
              <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                value={googleSearch}
                onChange={(e) => {
                  setGoogleSearch(e.target.value);
                  setPage(1);
                }}
                placeholder="Search any account..."
                className="w-full sm:w-48 pl-8 pr-2.5 py-1.5 text-xs rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50/70 dark:bg-slate-950 text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-blue-500/30"
              />
            </div>

            {onRestoreSavedAccounts && (
              <button
                type="button"
                onClick={() => void onRestoreSavedAccounts()}
                disabled={restoringSavedAccounts}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-amber-600 hover:bg-amber-700 text-white text-xs font-semibold shadow-sm transition-colors whitespace-nowrap cursor-pointer disabled:opacity-60"
              >
                <RotateCcw className={`w-3.5 h-3.5 ${restoringSavedAccounts ? 'animate-spin' : ''}`} />
                <span>
                  {restoringSavedAccounts ? 'Restoring...' : 'Restore Saved Accounts'}
                </span>
              </button>
            )}

            {canEdit && (
              <button
                type="button"
                onClick={openAddModal}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-blue-600 hover:bg-blue-700 text-white text-xs font-semibold shadow-sm transition-colors whitespace-nowrap cursor-pointer"
              >
                <Plus className="w-3.5 h-3.5" />
                <span>Add Account</span>
              </button>
            )}

            {canEdit && onImportDashboardAccounts && (
              <button
                type="button"
                onClick={() => {
                  setLastImportResult(null);
                  setImportModalOpen(true);
                }}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-semibold shadow-sm transition-colors whitespace-nowrap cursor-pointer"
              >
                <Upload className="w-3.5 h-3.5" />
                <span>Import Accounts</span>
              </button>
            )}

            {canEdit && paginatedGoogleAccounts.length > 0 && (
              <button
                type="button"
                disabled={revealingPageAll}
                onClick={() => void handleToggleRevealPagePasswords()}
                className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-xl bg-slate-100 hover:bg-slate-200 text-slate-700 dark:bg-slate-800 dark:hover:bg-slate-700 dark:text-slate-200 text-xs font-semibold transition-colors whitespace-nowrap cursor-pointer disabled:opacity-60"
                title="Show or hide encrypted account, Gmail & US Mail passwords on this page"
              >
                {pageHasRevealedSecrets ? <EyeOff className="w-3.5 h-3.5" /> : <Eye className="w-3.5 h-3.5" />}
                <span>
                  {revealingPageAll
                    ? 'Decrypting...'
                    : pageHasRevealedSecrets
                    ? 'Hide Passwords'
                    : 'Show Passwords'}
                </span>
              </button>
            )}

            <button
              type="button"
              onClick={handleExportCsv}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-emerald-100 hover:bg-emerald-200 text-emerald-800 dark:bg-emerald-950/60 dark:hover:bg-emerald-900/70 dark:text-emerald-300 text-xs font-semibold transition-colors whitespace-nowrap cursor-pointer"
            >
              <Download className="w-3.5 h-3.5" />
              <span>Export</span>
            </button>

            <button
              type="button"
              onClick={() => void handleRefresh()}
              disabled={refreshing}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-sky-100 hover:bg-sky-200 text-blue-700 dark:bg-blue-950/60 dark:hover:bg-blue-900/70 dark:text-blue-300 text-xs font-semibold transition-colors whitespace-nowrap cursor-pointer disabled:opacity-60"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${refreshing ? 'animate-spin' : ''}`} />
              <span>Refresh</span>
            </button>

            <button
              type="button"
              onClick={() => onNavigate('gmail')}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-slate-100 hover:bg-slate-200 text-slate-700 dark:bg-slate-800 dark:hover:bg-slate-700 dark:text-slate-200 text-xs font-semibold transition-colors whitespace-nowrap cursor-pointer"
            >
              <span>Manage Gmail</span>
              <ArrowRight className="w-3.5 h-3.5" />
            </button>
          </div>
        </div>

        <div className="overflow-x-auto px-3 pt-2.5 pb-1">
          <table className="w-full text-left border-collapse rounded-xl overflow-hidden">
            <thead>
              <tr className="bg-table-navy text-white text-[11px] font-semibold">
                <th className="py-2.5 px-2.5 rounded-tl-xl whitespace-nowrap">#</th>
                <th className="py-2.5 px-2.5 whitespace-nowrap">Google / Gmail Account</th>
                <th className="py-2.5 px-2.5 whitespace-nowrap">OAuth &amp; Gmail Password</th>
                <th className="py-2.5 px-2.5 whitespace-nowrap">Mega Account &amp; Details</th>
                <th className="py-2.5 px-2.5 whitespace-nowrap">US Mail &amp; Password</th>
                <th className="py-2.5 px-2.5 whitespace-nowrap">Proxy / IP</th>
                <th className="py-2.5 px-2.5 whitespace-nowrap">Notes &amp; Updated</th>
                <th className="py-2.5 px-2.5 whitespace-nowrap">Status</th>
                <th className="py-2.5 px-2.5 rounded-tr-xl text-center whitespace-nowrap">Action</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 dark:divide-slate-800 text-xs">
              {paginatedGoogleAccounts.length === 0 ? (
                <tr>
                  <td colSpan={9} className="py-10 px-4 text-center text-slate-500 dark:text-slate-400">
                    <div className="max-w-lg mx-auto space-y-2.5">
                      <p className="text-sm font-semibold text-slate-800 dark:text-slate-200">
                        {savedGoogleAccounts.length === 0
                          ? 'No saved Google accounts loaded in current view'
                          : 'No saved Google accounts match your search filter'}
                      </p>
                      <p className="text-xs text-slate-500 dark:text-slate-400 leading-relaxed">
                        {savedGoogleAccounts.length === 0
                          ? isLocalAdminSession
                            ? 'Add an account manually above (saved permanently across Demo & Production) or click Restore Saved Accounts to sign in with Google Admin (hpokenya@gmail.com) and restore your Firebase Firestore records.'
                            : !canEdit
                            ? `Signed in as ${currentAuthEmail || 'subscriber'}. Saved admin database records belong to hpokenya@gmail.com — click Restore Saved Accounts to load or switch to the Google Admin account.`
                            : 'Use Add Account / Import Accounts above to create permanently stored Demo or Production accounts, or click Restore Saved Accounts to fetch all saved accounts from Firestore.'
                          : 'Clear the search box above to display all saved Google accounts.'}
                      </p>
                      {savedGoogleAccounts.length === 0 && (
                        <div className="pt-1 flex flex-wrap items-center justify-center gap-2">
                          {canEdit && (
                            <button
                              type="button"
                              onClick={openAddModal}
                              className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-blue-600 hover:bg-blue-700 text-white text-xs font-semibold shadow-sm transition-colors cursor-pointer"
                            >
                              <Plus className="w-3.5 h-3.5" />
                              <span>Add Account</span>
                            </button>
                          )}
                          {onRestoreSavedAccounts && (
                            <button
                              type="button"
                              onClick={() => void onRestoreSavedAccounts()}
                              disabled={restoringSavedAccounts}
                              className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-amber-600 hover:bg-amber-700 text-white text-xs font-semibold shadow-sm transition-colors cursor-pointer disabled:opacity-60"
                            >
                              <RotateCcw className={`w-3.5 h-3.5 ${restoringSavedAccounts ? 'animate-spin' : ''}`} />
                              <span>
                                {restoringSavedAccounts ? 'Restoring Database...' : 'Restore Saved Accounts'}
                              </span>
                            </button>
                          )}
                        </div>
                      )}
                    </div>
                  </td>
                </tr>
              ) : (
                paginatedGoogleAccounts.map((item, idx) => {
                  const rowNum = pageStart + idx + 1;
                  const linkedAcc = item.linkedAccount;
                  const gmailSecretKey = linkedAcc ? `gmail-${linkedAcc.id}` : `gdir-${item.key}`;
                  const usMailSecretKey = linkedAcc ? `usmail-${linkedAcc.id}` : `usmaildir-${item.key}`;
                  const megaSecretKey = linkedAcc ? `mega-${linkedAcc.id}` : `megadir-${item.key}`;
                  const gmailRevealed = revealedSecrets[gmailSecretKey];
                  const usMailRevealed = revealedSecrets[usMailSecretKey];
                  const megaRevealed = revealedSecrets[megaSecretKey];
                  const starterAd = linkedAcc ? starterAdByAccountId.get(linkedAcc.id) : undefined;
                  const copyableToken = linkedAcc
                    ? ephemeralProfileTokens[linkedAcc.id] || linkedAcc.profileTokenPrefix || ''
                    : '';
                  const isHealthy = item.connectionHealth === 'HEALTHY';

                  return (
                    <tr
                      key={item.key}
                      className="hover:bg-blue-50/45 dark:hover:bg-slate-800/40 transition-colors"
                    >
                      <td className="py-2.5 px-2.5 font-mono font-semibold text-slate-500 dark:text-slate-400 tabular-nums whitespace-nowrap">
                        {rowNum}
                      </td>
                      <td className="py-2.5 px-2.5">
                        <div className="flex items-start gap-2 min-w-0">
                          {item.latestLogin?.avatarUrl ? (
                            <img
                              src={item.latestLogin.avatarUrl}
                              alt={item.latestLogin.fullName}
                              referrerPolicy="no-referrer"
                              className="w-6 h-6 rounded-full object-cover border border-slate-200 dark:border-slate-700 shrink-0 mt-0.5"
                            />
                          ) : (
                            <div className="mt-0.5">
                              <GoogleProviderLogo />
                            </div>
                          )}
                          <div className="min-w-0 space-y-0.5">
                            <div className="flex items-center gap-1.5 min-w-0">
                              <span className="font-semibold text-slate-900 dark:text-white truncate max-w-[185px]" title={item.email}>
                                {item.email}
                              </span>
                              <button
                                type="button"
                                onClick={() => void handleCopyText(item.email, `gd-em-${item.key}`)}
                                className="p-0.5 rounded text-slate-400 hover:text-blue-600 cursor-pointer shrink-0"
                                title="Copy email address"
                                aria-label={`Copy ${item.email}`}
                              >
                                {copiedIdTag === `gd-em-${item.key}` ? (
                                  <Check className="w-3 h-3 text-emerald-600" />
                                ) : (
                                  <Copy className="w-3 h-3" />
                                )}
                              </button>
                            </div>
                            <div className="flex flex-wrap items-center gap-1.5 text-[10px] text-slate-500 dark:text-slate-400">
                              <span className="font-mono">{item.provider}</span>
                              <span>·</span>
                              <span>{item.sourceLabel}</span>
                              {linkedAcc && (
                                <span
                                  className={`px-1.5 py-0.5 rounded font-mono font-bold text-[9px] ${
                                    linkedAcc.environment === 'demo_sandbox'
                                      ? 'bg-amber-100 text-amber-800 dark:bg-amber-950/70 dark:text-amber-300'
                                      : 'bg-emerald-100 text-emerald-800 dark:bg-emerald-950/70 dark:text-emerald-300'
                                  }`}
                                >
                                  {linkedAcc.environment === 'demo_sandbox' ? 'DEMO' : 'PROD'}
                                </span>
                              )}
                              {item.latestLogin?.fullName && (
                                <>
                                  <span>·</span>
                                  <span className="font-medium text-slate-700 dark:text-slate-300 truncate max-w-[125px]">
                                    {item.latestLogin.fullName}
                                  </span>
                                </>
                              )}
                            </div>
                          </div>
                        </div>
                      </td>

                      <td className="py-2.5 px-2.5 whitespace-nowrap">
                        <div className="space-y-1">
                          <div className="flex flex-wrap items-center gap-1">
                            <span
                              className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-semibold ${
                                isHealthy
                                  ? 'bg-emerald-50 text-emerald-700 dark:bg-emerald-950/60 dark:text-emerald-300'
                                  : item.connectionHealth === 'DISCONNECTED' || item.connectionHealth === 'TOKEN_EXPIRED'
                                  ? 'bg-rose-50 text-rose-700 dark:bg-rose-950/60 dark:text-rose-300'
                                  : 'bg-amber-50 text-amber-700 dark:bg-amber-950/60 dark:text-amber-300'
                              }`}
                            >
                              {isHealthy ? (
                                <CheckCircle2 className="w-3 h-3" />
                              ) : (
                                <AlertCircle className="w-3 h-3" />
                              )}
                              <span>
                                {item.oauthConnected
                                  ? `OAuth Connected (${item.connectionHealth})`
                                  : item.connectionHealth}
                              </span>
                            </span>
                            {item.verificationStatus && (
                              <span className="px-1.5 py-0.5 rounded bg-slate-100 dark:bg-slate-800 text-[10px] font-mono text-slate-600 dark:text-slate-300">
                                {item.verificationStatus}
                              </span>
                            )}
                          </div>

                          {item.credentialId ? (
                            <div className="inline-flex items-center gap-1 text-[11px]">
                              <Lock className="w-3 h-3 text-slate-400" />
                              <span className="font-mono text-slate-700 dark:text-slate-200 tracking-wider">
                                {gmailRevealed ? gmailRevealed : '••••••'}
                              </span>
                              {canEdit && (
                                <button
                                  type="button"
                                  onClick={() => void handleToggleRevealSecret(gmailSecretKey, item.credentialId)}
                                  disabled={revealingKey === gmailSecretKey}
                                  className="inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded bg-slate-100 hover:bg-blue-100 text-blue-700 dark:bg-slate-800 dark:text-blue-300 text-[10px] font-semibold cursor-pointer disabled:opacity-60"
                                  title={gmailRevealed ? 'Hide Gmail password' : 'Show Gmail password'}
                                >
                                  {gmailRevealed ? <EyeOff className="w-3 h-3" /> : <Eye className="w-3 h-3" />}
                                  <span>{revealingKey === gmailSecretKey ? '...' : gmailRevealed ? 'Hide' : 'Show'}</span>
                                </button>
                              )}
                              {gmailRevealed && (
                                <button
                                  type="button"
                                  onClick={() => void handleCopyText(gmailRevealed, `gd-pwd-${item.key}`)}
                                  className="p-0.5 text-slate-400 hover:text-emerald-600 cursor-pointer"
                                  title="Copy Gmail password"
                                >
                                  {copiedIdTag === `gd-pwd-${item.key}` ? (
                                    <Check className="w-3 h-3 text-emerald-600" />
                                  ) : (
                                    <Copy className="w-3 h-3" />
                                  )}
                                </button>
                              )}
                            </div>
                          ) : (
                            <div className="inline-flex items-center gap-1.5">
                              <span className="text-[10px] font-mono text-slate-400">Not set</span>
                              {canEdit && linkedAcc && onQuickSetAccountPassword && (
                                <button
                                  type="button"
                                  onClick={() => {
                                    setQuickSetTarget({
                                      account: linkedAcc,
                                      kind: 'GMAIL',
                                      emailLabel: item.email,
                                    });
                                    setQuickSetValue('');
                                  }}
                                  className="px-1.5 py-0.5 rounded bg-slate-100 hover:bg-blue-100 text-blue-700 dark:bg-slate-800 dark:text-blue-300 text-[10px] font-semibold cursor-pointer"
                                >
                                  Set
                                </button>
                              )}
                            </div>
                          )}
                        </div>
                      </td>

                      <td className="py-2.5 px-2.5">
                        {linkedAcc ? (
                          <div className="flex items-start gap-1.5">
                            <span className="w-4 h-4 rounded-full bg-rose-500 text-white text-[9px] font-bold inline-flex items-center justify-center shrink-0 mt-0.5">
                              M
                            </span>
                            <div className="min-w-0 space-y-0.5">
                              <button
                                type="button"
                                onClick={() => onInspectInMegaAccounts(linkedAcc.id)}
                                className="inline-flex items-center gap-1 font-semibold text-blue-700 dark:text-blue-400 hover:underline cursor-pointer text-left"
                              >
                                <Link2 className="w-3 h-3 shrink-0" />
                                <span className="truncate max-w-[155px]">{linkedAcc.advertiserName}</span>
                              </button>
                              <p className="font-mono text-[10px] text-slate-500 dark:text-slate-400 truncate max-w-[175px]">
                                {linkedAcc.accountCode} · {linkedAcc.primaryCity}, {linkedAcc.primaryState}{' '}
                                {linkedAcc.targetZip}
                              </p>
                              {linkedAcc.mobileNumber && (
                                <p className="font-mono text-[10px] text-slate-500 dark:text-slate-400">
                                  {linkedAcc.mobileNumber}
                                </p>
                              )}
                              <div className="flex flex-wrap items-center gap-1 pt-0.5">
                                {item.megaCredentialId ? (
                                  <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-slate-100 dark:bg-slate-800 font-mono text-[10px] text-slate-700 dark:text-slate-200">
                                    <span>Pwd: {megaRevealed ? megaRevealed : '••••••'}</span>
                                    {canEdit && (
                                      <button
                                        type="button"
                                        onClick={() => void handleToggleRevealSecret(megaSecretKey, item.megaCredentialId)}
                                        disabled={revealingKey === megaSecretKey}
                                        className="inline-flex items-center gap-0.5 px-1 py-0.5 rounded bg-white hover:bg-blue-50 text-blue-700 dark:bg-slate-900 dark:hover:bg-blue-950/70 dark:text-blue-300 font-sans text-[10px] font-semibold cursor-pointer disabled:opacity-60"
                                        title={megaRevealed ? 'Hide account password' : 'Show account password'}
                                      >
                                        {megaRevealed ? <EyeOff className="w-3 h-3" /> : <Eye className="w-3 h-3" />}
                                        <span>{revealingKey === megaSecretKey ? '...' : megaRevealed ? 'Hide' : 'Show'}</span>
                                      </button>
                                    )}
                                    {megaRevealed && (
                                      <button
                                        type="button"
                                        onClick={() => void handleCopyText(megaRevealed, `mp-${linkedAcc.id}`)}
                                        className="text-slate-400 hover:text-emerald-600 cursor-pointer"
                                        title="Copy account password"
                                      >
                                        {copiedIdTag === `mp-${linkedAcc.id}` ? (
                                          <Check className="w-3 h-3 text-emerald-600" />
                                        ) : (
                                          <Copy className="w-3 h-3" />
                                        )}
                                      </button>
                                    )}
                                  </span>
                                ) : (
                                  canEdit &&
                                  onQuickSetAccountPassword && (
                                    <button
                                      type="button"
                                      onClick={() => {
                                        setQuickSetTarget({
                                          account: linkedAcc,
                                          kind: 'MEGA',
                                          emailLabel: `${linkedAcc.advertiserName} (${linkedAcc.accountCode})`,
                                        });
                                        setQuickSetValue('');
                                      }}
                                      className="px-1.5 py-0.5 rounded bg-rose-50 hover:bg-rose-100 text-rose-700 dark:bg-rose-950/50 dark:text-rose-300 text-[9px] font-semibold cursor-pointer"
                                      title="Set encrypted account password"
                                    >
                                      + Set Pwd
                                    </button>
                                  )
                                )}
                                {linkedAcc.profileTokenPrefix && (
                                  <button
                                    type="button"
                                    onClick={() => void handleCopyText(copyableToken, `tok-${linkedAcc.id}`)}
                                    className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-amber-50 dark:bg-amber-950/60 text-amber-800 dark:text-amber-300 font-mono text-[9px] hover:bg-amber-100 cursor-pointer"
                                    title={
                                      ephemeralProfileTokens[linkedAcc.id]
                                        ? 'Copy full profile SHA-256 token'
                                        : 'Copy profile token prefix'
                                    }
                                  >
                                    <span>Tok:{linkedAcc.profileTokenPrefix}…</span>
                                    {copiedIdTag === `tok-${linkedAcc.id}` ? (
                                      <Check className="w-2.5 h-2.5 text-emerald-600" />
                                    ) : (
                                      <Copy className="w-2.5 h-2.5 opacity-70" />
                                    )}
                                  </button>
                                )}
                                {starterAd && (
                                  <button
                                    type="button"
                                    onClick={() => void handleCopyText(starterAd.id, `ad-${starterAd.id}`)}
                                    className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-indigo-50 dark:bg-indigo-950/60 text-indigo-700 dark:text-indigo-300 font-mono text-[9px] hover:bg-indigo-100 cursor-pointer"
                                    title={`Copy ${starterAd.category} Ad ID: ${starterAd.id}`}
                                  >
                                    <span>Ad:{starterAd.id.slice(0, 8)}…</span>
                                    {copiedIdTag === `ad-${starterAd.id}` ? (
                                      <Check className="w-2.5 h-2.5 text-emerald-600" />
                                    ) : (
                                      <Copy className="w-2.5 h-2.5 opacity-70" />
                                    )}
                                  </button>
                                )}
                              </div>
                            </div>
                          </div>
                        ) : (
                          <span className="text-[11px] text-slate-400">Standalone Google Account</span>
                        )}
                      </td>

                      <td className="py-2.5 px-2.5">
                        <div className="space-y-1">
                          {item.usMailEmail ? (
                            <div className="inline-flex items-center gap-1 min-w-0">
                              <span
                                className="font-medium text-slate-700 dark:text-slate-200 truncate max-w-[155px]"
                                title={item.usMailEmail}
                              >
                                {item.usMailEmail}
                              </span>
                              <button
                                type="button"
                                onClick={() => void handleCopyText(item.usMailEmail, `ue-${item.key}`)}
                                className="p-0.5 rounded text-slate-400 hover:text-emerald-600 cursor-pointer shrink-0"
                                title="Copy US Mail address"
                              >
                                {copiedIdTag === `ue-${item.key}` ? (
                                  <Check className="w-3 h-3 text-emerald-600" />
                                ) : (
                                  <Copy className="w-3 h-3" />
                                )}
                              </button>
                            </div>
                          ) : (
                            <span className="text-[11px] text-slate-400 block">—</span>
                          )}

                          {item.usMailCredentialId ? (
                            <div className="inline-flex items-center gap-1 text-[11px]">
                              <Lock className="w-3 h-3 text-slate-400" />
                              <span className="font-mono text-slate-700 dark:text-slate-200 tracking-wider">
                                {usMailRevealed ? usMailRevealed : '••••••'}
                              </span>
                              {canEdit && (
                                <button
                                  type="button"
                                  onClick={() =>
                                    void handleToggleRevealSecret(usMailSecretKey, item.usMailCredentialId)
                                  }
                                  disabled={revealingKey === usMailSecretKey}
                                  className="inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded bg-slate-100 hover:bg-blue-100 text-blue-700 dark:bg-slate-800 dark:text-blue-300 text-[10px] font-semibold cursor-pointer disabled:opacity-60"
                                  title={usMailRevealed ? 'Hide US Mail password' : 'Show US Mail password'}
                                >
                                  {usMailRevealed ? <EyeOff className="w-3 h-3" /> : <Eye className="w-3 h-3" />}
                                  <span>{revealingKey === usMailSecretKey ? '...' : usMailRevealed ? 'Hide' : 'Show'}</span>
                                </button>
                              )}
                              {usMailRevealed && (
                                <button
                                  type="button"
                                  onClick={() => void handleCopyText(usMailRevealed, `up-${item.key}`)}
                                  className="p-0.5 text-slate-400 hover:text-emerald-600 cursor-pointer"
                                  title="Copy US Mail password"
                                >
                                  {copiedIdTag === `up-${item.key}` ? (
                                    <Check className="w-3 h-3 text-emerald-600" />
                                  ) : (
                                    <Copy className="w-3 h-3" />
                                  )}
                                </button>
                              )}
                            </div>
                          ) : (
                            canEdit &&
                            linkedAcc &&
                            onQuickSetAccountPassword && (
                              <div className="inline-flex items-center gap-1.5">
                                <span className="text-[10px] font-mono text-slate-400">Not set</span>
                                <button
                                  type="button"
                                  onClick={() => {
                                    setQuickSetTarget({
                                      account: linkedAcc,
                                      kind: 'US_MAIL',
                                      emailLabel:
                                        item.usMailEmail || `${item.email.split('@')[0]}@usmail.com`,
                                    });
                                    setQuickSetValue('');
                                  }}
                                  className="px-1.5 py-0.5 rounded bg-slate-100 hover:bg-emerald-100 text-emerald-700 dark:bg-slate-800 dark:text-emerald-300 text-[10px] font-semibold cursor-pointer"
                                >
                                  Set
                                </button>
                              </div>
                            )
                          )}
                        </div>
                      </td>

                      <td className="py-2.5 px-2.5 font-mono text-slate-700 dark:text-slate-200 whitespace-nowrap tabular-nums">
                        {item.ipAddress ? (
                          <div className="flex flex-col">
                            <span className="inline-flex items-center gap-1.5">
                              <span
                                className={`w-2 h-2 rounded-full ${
                                  item.ipStatus === 'ACTIVE'
                                    ? `bg-emerald-500 text-emerald-500 ${isUsResident ? 'residency-pulse-dot' : ''}`
                                    : item.ipStatus === 'REVOKED' || item.ipStatus === 'BLOCKED'
                                    ? 'bg-red-500'
                                    : 'bg-slate-400'
                                }`}
                              />
                              <span>{item.ipAddress}</span>
                            </span>
                            {item.proxyReference && (
                              <span className="text-[10px] text-indigo-600 dark:text-indigo-400 pl-3.5">
                                Proxy #{item.proxyReference}
                              </span>
                            )}
                          </div>
                        ) : item.latestLogin ? (
                          <p className="font-mono text-[10px] text-slate-600 dark:text-slate-300">
                            Login IP: {item.latestLogin.publicIp} ({item.latestLogin.detectionLabel})
                          </p>
                        ) : (
                          <span className="text-[11px] text-slate-400">Unassigned</span>
                        )}
                      </td>

                      <td className="py-2.5 px-2.5 max-w-[190px]">
                        <p className="text-[11px] text-slate-700 dark:text-slate-300 line-clamp-2" title={item.notes || undefined}>
                          {item.notes || '—'}
                        </p>
                        <p className="text-[10px] font-mono text-slate-400 mt-0.5">
                          Updated {item.lastUpdatedText}
                        </p>
                      </td>

                      <td className="py-2.5 px-2.5 whitespace-nowrap">
                        <span
                          className={`inline-flex items-center gap-1.5 px-2 py-0.5 rounded-full text-[11px] font-semibold ${
                            item.status === 'ACTIVE'
                              ? 'bg-emerald-50 text-emerald-700 dark:bg-emerald-950/50 dark:text-emerald-300'
                              : item.status === 'PENDING'
                              ? 'bg-amber-50 text-amber-700 dark:bg-amber-950/50 dark:text-amber-300'
                              : 'bg-rose-50 text-rose-700 dark:bg-rose-950/50 dark:text-rose-300'
                          }`}
                        >
                          <span
                            className={`w-1.5 h-1.5 rounded-full ${
                              item.status === 'ACTIVE'
                                ? 'bg-emerald-500'
                                : item.status === 'PENDING'
                                ? 'bg-amber-500'
                                : 'bg-rose-500'
                            }`}
                          />
                          <span>{item.status}</span>
                        </span>
                      </td>

                      <td className="py-2.5 px-2.5 whitespace-nowrap">
                        {linkedAcc ? (
                          <div className="flex items-center justify-center gap-1">
                            <button
                              type="button"
                              onClick={() => setViewAccount(linkedAcc)}
                              className="p-1.5 rounded-lg bg-blue-50 hover:bg-blue-100 text-blue-600 dark:bg-blue-950/60 dark:hover:bg-blue-900/70 dark:text-blue-400 cursor-pointer transition-colors"
                              title="View account details"
                              aria-label={`View ${linkedAcc.advertiserName || linkedAcc.accountCode}`}
                            >
                              <Eye className="w-3.5 h-3.5" />
                            </button>
                            <button
                              type="button"
                              onClick={() => openEditModal(linkedAcc)}
                              className="p-1.5 rounded-lg bg-sky-50 hover:bg-sky-100 text-blue-600 dark:bg-sky-950/60 dark:hover:bg-sky-900/70 dark:text-sky-400 cursor-pointer transition-colors"
                              title="Edit account"
                              aria-label={`Edit ${linkedAcc.advertiserName || linkedAcc.accountCode}`}
                            >
                              <Edit3 className="w-3.5 h-3.5" />
                            </button>
                            <button
                              type="button"
                              onClick={() => {
                                if (!canEdit) {
                                  onNotify('Read-Only Subscriber', ADMIN_ONLY_ERROR_MESSAGE, 'warning');
                                  return;
                                }
                                setDeleteTarget(linkedAcc);
                              }}
                              className="p-1.5 rounded-lg bg-rose-50 hover:bg-rose-100 text-rose-600 dark:bg-rose-950/60 dark:hover:bg-rose-900/70 dark:text-rose-400 cursor-pointer transition-colors"
                              title="Delete account"
                              aria-label={`Delete ${linkedAcc.advertiserName || linkedAcc.accountCode}`}
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                            </button>
                          </div>
                        ) : (
                          <div className="flex items-center justify-center">
                            <button
                              type="button"
                              onClick={() => onNavigate('gmail')}
                              className="px-2 py-1 rounded-lg bg-slate-100 hover:bg-slate-200 text-slate-700 dark:bg-slate-800 dark:hover:bg-slate-700 dark:text-slate-200 text-[10px] font-semibold cursor-pointer"
                            >
                              Gmail
                            </button>
                          </div>
                        )}
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>

        {/* Pagination Footer */}
        <div className="px-5 py-3.5 border-t border-slate-100 dark:border-slate-800 flex flex-col sm:flex-row sm:items-center justify-between gap-3 text-xs text-slate-500 dark:text-slate-400">
          <span className="tabular-nums">
            Showing {filteredGoogleAccounts.length === 0 ? 0 : pageStart + 1} to{' '}
            {Math.min(pageStart + PAGE_SIZE, filteredGoogleAccounts.length)} of {filteredGoogleAccounts.length} entries
          </span>

          <div className="flex items-center gap-1.5">
            <button
              type="button"
              disabled={safePage <= 1}
              onClick={() => setPage((p) => Math.max(1, p - 1))}
              className="w-8 h-8 rounded-lg border border-slate-200 dark:border-slate-700 flex items-center justify-center text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 disabled:opacity-40 cursor-pointer"
              aria-label="Previous page"
            >
              <ChevronLeft className="w-4 h-4" />
            </button>
            {(() => {
              const windowSize = Math.min(5, totalPages);
              const maxStart = Math.max(1, totalPages - windowSize + 1);
              const startPage = Math.max(1, Math.min(maxStart, safePage - Math.floor(windowSize / 2)));
              return Array.from({ length: windowSize }, (_, i) => {
                const p = startPage + i;
                return (
                  <button
                    key={p}
                    type="button"
                    onClick={() => setPage(p)}
                    className={`w-8 h-8 rounded-lg text-xs font-semibold tabular-nums cursor-pointer transition-colors ${
                      safePage === p
                        ? 'bg-blue-600 text-white shadow-sm'
                        : 'border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800'
                    }`}
                  >
                    {p}
                  </button>
                );
              });
            })()}
            <button
              type="button"
              disabled={safePage >= totalPages}
              onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
              className="w-8 h-8 rounded-lg border border-slate-200 dark:border-slate-700 flex items-center justify-center text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 disabled:opacity-40 cursor-pointer"
              aria-label="Next page"
            >
              <ChevronRight className="w-4 h-4" />
            </button>
          </div>
        </div>
      </div>

      {/* Row 3: Quick Statistics & Recent Activity */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
        {/* Quick Statistics Card */}
        <div className="bg-white dark:bg-slate-900 border border-slate-200/90 dark:border-slate-800 rounded-2xl p-5 shadow-sm space-y-4">
          <div className="flex items-center gap-2.5">
            <BarChart3 className="w-5 h-5 text-blue-600 dark:text-blue-400" />
            <h3 className="font-display text-base font-bold text-slate-900 dark:text-white">
              Quick Statistics
            </h3>
          </div>

          <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
            <div className="rounded-xl bg-sky-50/90 dark:bg-sky-950/35 border border-sky-100 dark:border-sky-900/50 p-3.5 text-center space-y-1.5">
              <div className="w-8 h-8 mx-auto rounded-lg bg-white dark:bg-slate-900 flex items-center justify-center shadow-2xs">
                <svg viewBox="0 0 24 24" className="w-4 h-4" aria-hidden="true">
                  <path fill="#EA4335" d="M20 6v12h-3V9.5L12 13.5 7 9.5V18H4V6l8 6 8-6z" />
                  <path fill="#4285F4" d="M4 6v12h3V9.5L4 6z" />
                  <path fill="#34A853" d="M20 6v12h-3V9.5L20 6z" />
                </svg>
              </div>
              <p className="text-xl font-bold font-display text-slate-900 dark:text-white tabular-nums">
                {summaryStats.totalGmail}
              </p>
              <p className="text-[11px] font-medium text-slate-600 dark:text-slate-300 leading-tight">
                Total Gmail Accounts
              </p>
            </div>

            <div className="rounded-xl bg-rose-50/90 dark:bg-rose-950/35 border border-rose-100 dark:border-rose-900/50 p-3.5 text-center space-y-1.5">
              <div className="w-8 h-8 mx-auto rounded-full bg-rose-600 text-white text-xs font-bold flex items-center justify-center shadow-2xs">
                M
              </div>
              <p className="text-xl font-bold font-display text-slate-900 dark:text-white tabular-nums">
                {summaryStats.totalMega}
              </p>
              <p className="text-[11px] font-medium text-slate-600 dark:text-slate-300 leading-tight">
                Total Mega Accounts
              </p>
            </div>

            <div className="rounded-xl bg-emerald-50/90 dark:bg-emerald-950/35 border border-emerald-100 dark:border-emerald-900/50 p-3.5 text-center space-y-1.5">
              <div className="w-8 h-8 mx-auto rounded-lg bg-emerald-600 text-white flex items-center justify-center shadow-2xs">
                <Mail className="w-4 h-4" />
              </div>
              <p className="text-xl font-bold font-display text-slate-900 dark:text-white tabular-nums">
                {summaryStats.totalUsMail}
              </p>
              <p className="text-[11px] font-medium text-slate-600 dark:text-slate-300 leading-tight">
                Total US Mail Accounts
              </p>
            </div>

            <div className="rounded-xl bg-purple-50/90 dark:bg-purple-950/35 border border-purple-100 dark:border-purple-900/50 p-3.5 text-center space-y-1.5">
              <div className="w-8 h-8 mx-auto rounded-lg bg-purple-600 text-white flex items-center justify-center shadow-2xs">
                <MapPin className="w-4 h-4" />
              </div>
              <p className="text-xl font-bold font-display text-slate-900 dark:text-white tabular-nums">
                {summaryStats.totalIps}
              </p>
              <p className="text-[11px] font-medium text-slate-600 dark:text-slate-300 leading-tight">
                Total IP Addresses
              </p>
            </div>
          </div>
        </div>

        {/* Recent Activity Card */}
        <div className="bg-white dark:bg-slate-900 border border-slate-200/90 dark:border-slate-800 rounded-2xl p-5 shadow-sm space-y-4">
          <div className="flex items-center justify-between gap-3">
            <div className="flex items-center gap-2.5">
              <Zap className="w-5 h-5 text-blue-600 dark:text-blue-400" />
              <h3 className="font-display text-base font-bold text-slate-900 dark:text-white">
                Recent Activity
              </h3>
            </div>
            <button
              type="button"
              onClick={() => onNavigate('logs')}
              className="inline-flex items-center gap-1 text-xs font-semibold text-blue-600 dark:text-blue-400 hover:underline cursor-pointer"
            >
              <span>View All</span>
              <ArrowRight className="w-3.5 h-3.5" />
            </button>
          </div>

          {recentActivity.length === 0 ? (
            <div className="py-8 text-center text-xs text-slate-500 dark:text-slate-400">
              Real activity events will appear here automatically as accounts, emails, and IP rules are managed.
            </div>
          ) : (
            <div className="space-y-3">
              {recentActivity.map((item) => (
                <div key={item.id} className="flex items-start gap-3 text-xs">
                  <span
                    className={`w-2.5 h-2.5 rounded-full mt-1 shrink-0 ${
                      item.tone === 'green'
                        ? 'bg-emerald-500'
                        : item.tone === 'purple'
                        ? 'bg-purple-500'
                        : item.tone === 'red'
                        ? 'bg-rose-500'
                        : 'bg-blue-500'
                    }`}
                  />
                  <span className="font-mono text-slate-500 dark:text-slate-400 whitespace-nowrap tabular-nums">
                    {item.timeText}
                  </span>
                  <span className="text-slate-700 dark:text-slate-200 line-clamp-1">{item.summary}</span>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>

      {/* Row 4: Saved Google Login Records (Database History) */}
      <div className="bg-white dark:bg-slate-900 border border-slate-200/90 dark:border-slate-800 rounded-2xl shadow-sm overflow-hidden">
        <div className="px-4 py-3 flex flex-col sm:flex-row sm:items-center justify-between gap-2.5 border-b border-slate-100 dark:border-slate-800">
          <div className="flex items-center gap-2.5 min-w-0">
            <span className="w-8 h-8 rounded-xl bg-indigo-50 dark:bg-indigo-950/60 text-indigo-600 dark:text-indigo-400 flex items-center justify-center shrink-0">
              <ShieldCheck className="w-4 h-4" />
            </span>
            <div className="min-w-0">
              <h3 className="font-display text-base font-bold text-slate-900 dark:text-white leading-tight">
                Saved Google Login Records
              </h3>
              <p className="text-[11px] text-slate-500 dark:text-slate-400 truncate">
                Persisted Google OAuth identity, backend public IP, and real-time VPN/proxy inspection history
              </p>
            </div>
          </div>
          <span className="text-xs font-semibold text-slate-600 dark:text-slate-300 tabular-nums">
            {googleLoginRecords.length} {googleLoginRecords.length === 1 ? 'record' : 'records'}
          </span>
        </div>

        <div className="overflow-x-auto px-3 pt-2.5 pb-3">
          <table className="w-full text-left border-collapse rounded-xl overflow-hidden">
            <thead>
              <tr className="bg-table-navy text-white text-[11px] font-semibold">
                <th className="py-2.5 px-3 rounded-tl-xl whitespace-nowrap">Full Name &amp; Gmail</th>
                <th className="py-2.5 px-3 whitespace-nowrap">Public IP &amp; Location</th>
                <th className="py-2.5 px-3 whitespace-nowrap">ISP / Organization</th>
                <th className="py-2.5 px-3 whitespace-nowrap">VPN / Proxy Indicators</th>
                <th className="py-2.5 px-3 whitespace-nowrap">Sources</th>
                <th className="py-2.5 px-3 rounded-tr-xl whitespace-nowrap">Login Time</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 dark:divide-slate-800 text-xs">
              {googleLoginRecords.length === 0 ? (
                <tr>
                  <td colSpan={6} className="py-8 px-4 text-center text-slate-500 dark:text-slate-400">
                    No Google login intelligence records saved yet. Sign in with Google to capture and store a login record.
                  </td>
                </tr>
              ) : (
                googleLoginRecords.slice(0, 20).map((rec) => (
                  <tr
                    key={rec.id}
                    className="hover:bg-slate-50/80 dark:hover:bg-slate-800/40 transition-colors"
                  >
                    <td className="py-2.5 px-3">
                      <div className="flex items-center gap-2 min-w-0">
                        {rec.avatarUrl ? (
                          <img
                            src={rec.avatarUrl}
                            alt={rec.fullName}
                            referrerPolicy="no-referrer"
                            className="w-7 h-7 rounded-full object-cover border border-slate-200 dark:border-slate-700 shrink-0"
                          />
                        ) : (
                          <GoogleProviderLogo />
                        )}
                        <div className="min-w-0">
                          <p className="font-semibold text-slate-900 dark:text-white truncate">
                            {rec.fullName}
                          </p>
                          <p className="font-mono text-[11px] text-slate-500 dark:text-slate-400 truncate">
                            {rec.gmailAddress}
                          </p>
                        </div>
                      </div>
                    </td>
                    <td className="py-2.5 px-3 whitespace-nowrap">
                      <p className="font-mono font-semibold text-slate-900 dark:text-slate-100 tabular-nums">
                        {rec.publicIp}
                      </p>
                      <p className="text-[11px] text-slate-500 dark:text-slate-400">
                        {[rec.city, rec.region, rec.countryCode].filter(Boolean).join(', ') || rec.countryCode}
                      </p>
                    </td>
                    <td className="py-2.5 px-3 max-w-[220px]">
                      <p className="font-medium text-slate-800 dark:text-slate-200 truncate">
                        {rec.isp}
                      </p>
                      <p className="text-[11px] text-slate-500 dark:text-slate-400 truncate">
                        {rec.asn ? `${rec.asn} · ` : ''}
                        {rec.organization}
                      </p>
                    </td>
                    <td className="py-2.5 px-3">
                      <div className="space-y-1">
                        <span
                          className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-[11px] font-semibold ${
                            rec.vpnOrProxyDetected
                              ? 'bg-amber-50 text-amber-800 border border-amber-200 dark:bg-amber-950/60 dark:text-amber-300 dark:border-amber-800/70'
                              : 'bg-emerald-50 text-emerald-700 border border-emerald-200 dark:bg-emerald-950/60 dark:text-emerald-300 dark:border-emerald-800/70'
                          }`}
                        >
                          {rec.detectionLabel}
                          {rec.vpnService ? ` (${rec.vpnService})` : ''}
                        </span>
                        <div className="flex flex-wrap gap-1 text-[10px] font-mono">
                          <span
                            className={`px-1.5 py-0.5 rounded ${
                              rec.isVpn
                                ? 'bg-amber-100 text-amber-900 dark:bg-amber-900/50 dark:text-amber-200 font-bold'
                                : 'bg-slate-100 text-slate-500 dark:bg-slate-800 dark:text-slate-400'
                            }`}
                          >
                            VPN:{rec.isVpn ? 'YES' : 'NO'}
                          </span>
                          <span
                            className={`px-1.5 py-0.5 rounded ${
                              rec.isProxy
                                ? 'bg-amber-100 text-amber-900 dark:bg-amber-900/50 dark:text-amber-200 font-bold'
                                : 'bg-slate-100 text-slate-500 dark:bg-slate-800 dark:text-slate-400'
                            }`}
                          >
                            Proxy:{rec.isProxy ? 'YES' : 'NO'}
                          </span>
                          <span
                            className={`px-1.5 py-0.5 rounded ${
                              rec.isTor
                                ? 'bg-rose-100 text-rose-900 dark:bg-rose-900/50 dark:text-rose-200 font-bold'
                                : 'bg-slate-100 text-slate-500 dark:bg-slate-800 dark:text-slate-400'
                            }`}
                          >
                            Tor:{rec.isTor ? 'YES' : 'NO'}
                          </span>
                          <span
                            className={`px-1.5 py-0.5 rounded ${
                              rec.isDatacenter
                                ? 'bg-sky-100 text-sky-900 dark:bg-sky-900/50 dark:text-sky-200 font-bold'
                                : 'bg-slate-100 text-slate-500 dark:bg-slate-800 dark:text-slate-400'
                            }`}
                          >
                            DC:{rec.isDatacenter ? 'YES' : 'NO'}
                          </span>
                        </div>
                      </div>
                    </td>
                    <td className="py-2.5 px-3 whitespace-nowrap text-[11px]">
                      <p className="font-medium text-slate-700 dark:text-slate-300">
                        {rec.identitySource === 'google_oauth_userinfo' ? 'Google OAuth' : 'ID Token'}
                      </p>
                      <p className="font-mono text-slate-500 dark:text-slate-400">
                        {rec.intelligenceSource}
                      </p>
                    </td>
                    <td className="py-2.5 px-3 whitespace-nowrap">
                      <p className="font-mono text-[11px] text-slate-700 dark:text-slate-300 tabular-nums">
                        {formatShortTimestamp(rec.loggedInAt)}
                      </p>
                      <span
                        className={`inline-block mt-0.5 px-1.5 py-0.5 rounded text-[10px] font-semibold ${
                          rec.accessAllowed
                            ? 'bg-emerald-50 text-emerald-700 dark:bg-emerald-950/60 dark:text-emerald-300'
                            : 'bg-rose-50 text-rose-700 dark:bg-rose-950/60 dark:text-rose-300'
                        }`}
                      >
                        {rec.accessAllowed ? 'Allowed' : 'Restricted'}
                      </span>
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </div>

      {/* Add / Edit Complete Account Modal */}
      <AnimatePresence>
        {formModalOpen && (
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            className="fixed inset-0 z-50 bg-slate-950/60 backdrop-blur-xs flex items-center justify-center p-4"
            onClick={(e) => {
              if (e.target === e.currentTarget && !savingForm) setFormModalOpen(false);
            }}
          >
            <motion.div
              initial={{ opacity: 0, scale: 0.97, y: 8 }}
              animate={{ opacity: 1, scale: 1, y: 0 }}
              exit={{ opacity: 0, scale: 0.97, y: 8 }}
              className="w-full max-w-2xl max-h-[90vh] overflow-y-auto bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl shadow-2xl"
            >
              <div className="px-6 py-4 border-b border-slate-100 dark:border-slate-800 flex items-center justify-between">
                <div>
                  <h3 className="font-display text-base font-bold text-slate-900 dark:text-white">
                    {editingAccount ? `Edit Account (${editingAccount.accountCode})` : 'Add Complete Account Record'}
                  </h3>
                  <p className="text-xs text-slate-500 dark:text-slate-400">
                    Passwords are encrypted at rest with AES-256-GCM and never exported in CSV files.
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => setFormModalOpen(false)}
                  className="p-1.5 rounded-lg text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 cursor-pointer"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>

              <form onSubmit={handleSaveForm} noValidate className="p-6 space-y-4 text-xs">
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                  <label className="space-y-1 block">
                    <span className="font-semibold text-slate-700 dark:text-slate-300">Account Code</span>
                    <input
                      disabled={Boolean(editingAccount)}
                      value={formCode}
                      onChange={(e) => setFormCode(e.target.value)}
                      placeholder="MP-PROD-001 (auto-generated if blank)"
                      className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-slate-100 disabled:opacity-60"
                    />
                  </label>
                  <label className="space-y-1 block">
                    <span className="font-semibold text-slate-700 dark:text-slate-300">MegaPersonals Name / ID</span>
                    <input
                      value={formName}
                      onChange={(e) => setFormName(e.target.value)}
                      placeholder="Aria Vance Studio"
                      className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-slate-100"
                    />
                  </label>

                  <label className="space-y-1 block">
                    <span className="font-semibold text-slate-700 dark:text-slate-300">
                      Account / MegaPersonals Password (AES-256-GCM Encrypted)
                    </span>
                    <div className="relative">
                      <input
                        type={showFormPasswords.mega ? 'text' : 'password'}
                        value={formMegaPassword}
                        onChange={(e) => setFormMegaPassword(e.target.value)}
                        placeholder={
                          editingAccount?.megaCredentialId
                            ? 'Leave blank to keep existing'
                            : 'Enter account password (shown via Show)'
                        }
                        className="w-full pl-3 pr-16 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-slate-100"
                      />
                      <button
                        type="button"
                        onClick={() => setShowFormPasswords((prev) => ({ ...prev, mega: !prev.mega }))}
                        className="absolute right-2 top-1/2 -translate-y-1/2 inline-flex items-center gap-1 px-2 py-0.5 rounded bg-slate-100 hover:bg-blue-100 text-slate-700 dark:bg-slate-800 dark:hover:bg-blue-950/60 dark:text-slate-200 text-[10px] font-semibold cursor-pointer"
                      >
                        {showFormPasswords.mega ? <EyeOff className="w-3 h-3" /> : <Eye className="w-3 h-3" />}
                        <span>{showFormPasswords.mega ? 'Hide' : 'Show'}</span>
                      </button>
                    </div>
                  </label>
                  <label className="space-y-1 block">
                    <span className="font-semibold text-slate-700 dark:text-slate-300">
                      Business / Account Reference (Optional)
                    </span>
                    <input
                      value={formBiz}
                      onChange={(e) => setFormBiz(e.target.value)}
                      placeholder="AUTH-NY-9001"
                      className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-slate-100"
                    />
                  </label>

                  <label className="space-y-1 block">
                    <span className="font-semibold text-slate-700 dark:text-slate-300">Gmail Email</span>
                    <input
                      type="text"
                      value={formGmailEmail}
                      onChange={(e) => setFormGmailEmail(e.target.value)}
                      placeholder="account@gmail.com (auto-synced if blank)"
                      className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-slate-100"
                    />
                  </label>
                  <label className="space-y-1 block">
                    <span className="font-semibold text-slate-700 dark:text-slate-300">
                      Gmail Password (AES-256-GCM Encrypted)
                    </span>
                    <div className="relative">
                      <input
                        type={showFormPasswords.gmail ? 'text' : 'password'}
                        value={formGmailPassword}
                        onChange={(e) => setFormGmailPassword(e.target.value)}
                        placeholder={
                          editingAccount?.gmailCredentialId
                            ? 'Leave blank to keep existing'
                            : 'Enter Gmail password (shown via Show)'
                        }
                        className="w-full pl-3 pr-16 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-slate-100"
                      />
                      <button
                        type="button"
                        onClick={() => setShowFormPasswords((prev) => ({ ...prev, gmail: !prev.gmail }))}
                        className="absolute right-2 top-1/2 -translate-y-1/2 inline-flex items-center gap-1 px-2 py-0.5 rounded bg-slate-100 hover:bg-blue-100 text-slate-700 dark:bg-slate-800 dark:hover:bg-blue-950/60 dark:text-slate-200 text-[10px] font-semibold cursor-pointer"
                      >
                        {showFormPasswords.gmail ? <EyeOff className="w-3 h-3" /> : <Eye className="w-3 h-3" />}
                        <span>{showFormPasswords.gmail ? 'Hide' : 'Show'}</span>
                      </button>
                    </div>
                  </label>

                  <label className="space-y-1 block">
                    <span className="font-semibold text-slate-700 dark:text-slate-300">US Mail Email</span>
                    <input
                      type="text"
                      value={formUsMailEmail}
                      onChange={(e) => setFormUsMailEmail(e.target.value)}
                      placeholder="account@usmail.com (auto-synced)"
                      className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-slate-100"
                    />
                  </label>
                  <label className="space-y-1 block">
                    <span className="font-semibold text-slate-700 dark:text-slate-300">
                      US Mail Password (AES-256-GCM Encrypted)
                    </span>
                    <div className="relative">
                      <input
                        type={showFormPasswords.usMail ? 'text' : 'password'}
                        value={formUsMailPassword}
                        onChange={(e) => setFormUsMailPassword(e.target.value)}
                        placeholder={
                          editingAccount?.usMailCredentialId
                            ? 'Leave blank to keep existing'
                            : 'Enter US Mail password (shown via Show)'
                        }
                        className="w-full pl-3 pr-16 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-slate-100"
                      />
                      <button
                        type="button"
                        onClick={() => setShowFormPasswords((prev) => ({ ...prev, usMail: !prev.usMail }))}
                        className="absolute right-2 top-1/2 -translate-y-1/2 inline-flex items-center gap-1 px-2 py-0.5 rounded bg-slate-100 hover:bg-blue-100 text-slate-700 dark:bg-slate-800 dark:hover:bg-blue-950/60 dark:text-slate-200 text-[10px] font-semibold cursor-pointer"
                      >
                        {showFormPasswords.usMail ? <EyeOff className="w-3 h-3" /> : <Eye className="w-3 h-3" />}
                        <span>{showFormPasswords.usMail ? 'Hide' : 'Show'}</span>
                      </button>
                    </div>
                  </label>

                  <div className="grid grid-cols-3 gap-2 sm:col-span-1">
                    <label className="space-y-1 block col-span-2">
                      <span className="font-semibold text-slate-700 dark:text-slate-300 flex items-center justify-between gap-1">
                        <span>Unique Proxy IP *</span>
                        <button
                          type="button"
                          onClick={() => {
                            setFormIpAddress(nextUniqueProxyForForm.ipAddress);
                            setFormProxyRef(nextUniqueProxyForForm.proxyReference);
                          }}
                          className="text-[10px] text-blue-600 dark:text-blue-400 hover:underline font-semibold inline-flex items-center gap-0.5 cursor-pointer"
                        >
                          <Sparkles className="w-3 h-3" />
                          <span>Unique</span>
                        </button>
                      </span>
                      <input
                        value={formIpAddress}
                        onChange={(e) => setFormIpAddress(e.target.value)}
                        placeholder="198.51.100.41"
                        className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-slate-100 font-mono"
                      />
                    </label>
                    <label className="space-y-1 block col-span-1">
                      <span className="font-semibold text-slate-700 dark:text-slate-300">Proxy Ref</span>
                      <input
                        value={formProxyRef}
                        onChange={(e) => setFormProxyRef(e.target.value)}
                        placeholder="5954"
                        className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-slate-100 font-mono"
                      />
                    </label>
                  </div>
                  {(() => {
                    if (!formIpAddress.trim()) return null;
                    const check = validateClientIpAddress(formIpAddress);
                    if (check.valid) return null;
                    return (
                      <div className="sm:col-span-2 p-2.5 rounded-xl bg-amber-50 dark:bg-amber-950/40 border border-amber-200 dark:border-amber-800 text-[11px] text-amber-900 dark:text-amber-100 flex flex-wrap items-center justify-between gap-2">
                        <span>{check.error}</span>
                        {check.suggestedCorrection && (
                          <button
                            type="button"
                            onClick={() => setFormIpAddress(check.suggestedCorrection || '192.168.10.1')}
                            className="px-2.5 py-1 rounded-lg bg-blue-600 hover:bg-blue-700 text-white font-semibold cursor-pointer"
                          >
                            Use {check.suggestedCorrection}
                          </button>
                        )}
                      </div>
                    );
                  })()}
                  <label className="space-y-1 block">
                    <span className="font-semibold text-slate-700 dark:text-slate-300">Status</span>
                    <select
                      value={formStatus}
                      onChange={(e) => setFormStatus(e.target.value as AccountStatus)}
                      className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-slate-100"
                    >
                      <option value="ACTIVE">ACTIVE</option>
                      <option value="PENDING_VERIFICATION">PENDING VERIFICATION</option>
                      <option value="PENDING_APPROVAL">PENDING APPROVAL</option>
                      <option value="SUSPENDED">INACTIVE / SUSPENDED</option>
                      <option value="DISABLED">DISABLED</option>
                    </select>
                  </label>

                  <label className="space-y-1 block">
                    <span className="font-semibold text-slate-700 dark:text-slate-300">US State</span>
                    <select
                      value={formState}
                      onChange={(e) => {
                        const next = e.target.value;
                        setFormState(next);
                        const firstCity = getCitiesByState(next)[0];
                        if (firstCity) {
                          setFormCity(firstCity.name);
                          if (firstCity.zipCodes[0]) setFormZip(firstCity.zipCodes[0]);
                        }
                      }}
                      className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-slate-100"
                    >
                      {US_STATES.map((st) => (
                        <option key={st.code} value={st.code}>
                          {st.name} ({st.code})
                        </option>
                      ))}
                    </select>
                  </label>
                  <label className="space-y-1 block">
                    <span className="font-semibold text-slate-700 dark:text-slate-300">City</span>
                    <select
                      value={formCity}
                      onChange={(e) => {
                        setFormCity(e.target.value);
                        const match = availableCities.find((c) => c.name === e.target.value);
                        if (match?.zipCodes[0]) setFormZip(match.zipCodes[0]);
                      }}
                      className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-slate-100"
                    >
                      {formCity && !availableCities.some((c) => c.name === formCity) && (
                        <option value={formCity}>{formCity}</option>
                      )}
                      {availableCities.map((c) => (
                        <option key={c.name} value={c.name}>
                          {c.name}
                        </option>
                      ))}
                    </select>
                  </label>

                  <label className="space-y-1 block">
                    <span className="font-semibold text-slate-700 dark:text-slate-300">ZIP Code (US)</span>
                    <input
                      value={formZip}
                      onChange={(e) => setFormZip(e.target.value)}
                      placeholder="10019"
                      className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-slate-100 font-mono"
                    />
                  </label>
                  <label className="space-y-1 block">
                    <span className="font-semibold text-slate-700 dark:text-slate-300">Mobile Phone (Optional)</span>
                    <input
                      value={formMobile}
                      onChange={(e) => setFormMobile(e.target.value)}
                      placeholder="+1 (305) 555-0199"
                      className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-slate-100"
                    />
                  </label>
                  <label className="space-y-1 block">
                    <span className="font-semibold text-slate-700 dark:text-slate-300">Account Environment (Saved Permanently)</span>
                    <select
                      value={formEnv}
                      onChange={(e) => setFormEnv(e.target.value as EnvironmentMode)}
                      className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-slate-100"
                    >
                      <option value="production">Production (Real)</option>
                      <option value="demo_sandbox">Demo Sandbox</option>
                    </select>
                  </label>
                </div>

                <label className="flex items-center gap-2 pt-1 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={formIpRestrict}
                    onChange={(e) => setFormIpRestrict(e.target.checked)}
                    className="rounded border-slate-300 text-blue-600 focus:ring-blue-500"
                  />
                  <span className="text-slate-700 dark:text-slate-300 font-medium">
                    Authorize assigned IP on application login allowlist
                  </span>
                </label>

                <div className="flex items-center justify-end gap-3 pt-3 border-t border-slate-100 dark:border-slate-800">
                  <button
                    type="button"
                    disabled={savingForm}
                    onClick={() => setFormModalOpen(false)}
                    className="px-4 py-2 rounded-xl border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-300 font-semibold cursor-pointer"
                  >
                    Cancel
                  </button>
                  <button
                    type="submit"
                    disabled={savingForm}
                    className="px-5 py-2 rounded-xl bg-blue-600 hover:bg-blue-700 text-white font-semibold shadow-sm disabled:opacity-60 cursor-pointer"
                  >
                    {savingForm ? 'Encrypting & Saving...' : editingAccount ? 'Save Changes' : 'Create Account'}
                  </button>
                </div>
              </form>
            </motion.div>
          </motion.div>
        )}
      </AnimatePresence>

      {/* View Account Summary Modal */}
      <AnimatePresence>
        {viewAccount && (
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            className="fixed inset-0 z-50 bg-slate-950/60 backdrop-blur-xs flex items-center justify-center p-4"
            onClick={(e) => {
              if (e.target === e.currentTarget) setViewAccount(null);
            }}
          >
            <motion.div
              initial={{ opacity: 0, scale: 0.97, y: 8 }}
              animate={{ opacity: 1, scale: 1, y: 0 }}
              exit={{ opacity: 0, scale: 0.97, y: 8 }}
              className="w-full max-w-lg bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl shadow-2xl overflow-hidden"
            >
              <div className="px-6 py-4 bg-table-navy text-white flex items-center justify-between">
                <div className="flex items-center gap-3">
                  <ShieldCheck className="w-5 h-5 text-sky-300" />
                  <div>
                    <h3 className="font-display text-sm font-bold">{viewAccount.advertiserName}</h3>
                    <p className="text-[11px] font-mono text-blue-200">{viewAccount.accountCode}</p>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => setViewAccount(null)}
                  className="p-1 rounded text-blue-200 hover:text-white cursor-pointer"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
              <div className="p-6 space-y-3 text-xs">
                <div className="grid grid-cols-2 gap-3">
                  <div>
                    <span className="text-slate-500 dark:text-slate-400">Gmail Email</span>
                    <p className="font-semibold text-slate-900 dark:text-white">{viewAccount.gmailEmail || viewAccount.email}</p>
                  </div>
                  <div>
                    <span className="text-slate-500 dark:text-slate-400">US Mail</span>
                    <p className="font-semibold text-slate-900 dark:text-white">{viewAccount.usMailEmail || 'Unlinked'}</p>
                  </div>
                  <div>
                    <span className="text-slate-500 dark:text-slate-400">Assigned IP</span>
                    <p className="font-mono font-semibold text-slate-900 dark:text-white">{viewAccount.assignedIpAddress || 'Unassigned'}</p>
                  </div>
                  <div>
                    <span className="text-slate-500 dark:text-slate-400">Location</span>
                    <p className="font-semibold text-slate-900 dark:text-white">
                      {viewAccount.primaryCity}, {viewAccount.primaryState} {viewAccount.targetZip}
                    </p>
                  </div>
                  <div>
                    <span className="text-slate-500 dark:text-slate-400">Account Password</span>
                    {viewAccount.megaCredentialId ? (
                      <div className="flex items-center gap-1.5 mt-0.5">
                        <span className="font-mono font-semibold text-slate-900 dark:text-white">
                          {revealedSecrets[`mega-${viewAccount.id}`] || '••••••••'}
                        </span>
                        {canEdit && (
                          <button
                            type="button"
                            onClick={() =>
                              void handleToggleRevealSecret(
                                `mega-${viewAccount.id}`,
                                viewAccount.megaCredentialId || ''
                              )
                            }
                            disabled={revealingKey === `mega-${viewAccount.id}`}
                            className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-slate-100 hover:bg-blue-100 text-blue-700 dark:bg-slate-800 dark:text-blue-300 text-[10px] font-semibold cursor-pointer"
                            title="Show or hide account password"
                          >
                            {revealedSecrets[`mega-${viewAccount.id}`] ? (
                              <EyeOff className="w-3 h-3" />
                            ) : (
                              <Eye className="w-3 h-3" />
                            )}
                            <span>{revealedSecrets[`mega-${viewAccount.id}`] ? 'Hide' : 'Show'}</span>
                          </button>
                        )}
                      </div>
                    ) : (
                      <p className="font-mono text-slate-400">Not set</p>
                    )}
                  </div>
                  <div>
                    <span className="text-slate-500 dark:text-slate-400">Gmail Password</span>
                    {viewAccount.gmailCredentialId ? (
                      <div className="flex items-center gap-1.5 mt-0.5">
                        <span className="font-mono font-semibold text-slate-900 dark:text-white">
                          {revealedSecrets[`gmail-${viewAccount.id}`] || '••••••••'}
                        </span>
                        {canEdit && (
                          <button
                            type="button"
                            onClick={() =>
                              void handleToggleRevealSecret(
                                `gmail-${viewAccount.id}`,
                                viewAccount.gmailCredentialId || ''
                              )
                            }
                            disabled={revealingKey === `gmail-${viewAccount.id}`}
                            className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-slate-100 hover:bg-blue-100 text-blue-700 dark:bg-slate-800 dark:text-blue-300 text-[10px] font-semibold cursor-pointer"
                            title="Show or hide Gmail password"
                          >
                            {revealedSecrets[`gmail-${viewAccount.id}`] ? (
                              <EyeOff className="w-3 h-3" />
                            ) : (
                              <Eye className="w-3 h-3" />
                            )}
                            <span>{revealedSecrets[`gmail-${viewAccount.id}`] ? 'Hide' : 'Show'}</span>
                          </button>
                        )}
                      </div>
                    ) : (
                      <p className="font-mono text-slate-400">Not set</p>
                    )}
                  </div>
                  <div>
                    <span className="text-slate-500 dark:text-slate-400">US Mail Password</span>
                    {viewAccount.usMailCredentialId ? (
                      <div className="flex items-center gap-1.5 mt-0.5">
                        <span className="font-mono font-semibold text-slate-900 dark:text-white">
                          {revealedSecrets[`usmail-${viewAccount.id}`] || '••••••••'}
                        </span>
                        {canEdit && (
                          <button
                            type="button"
                            onClick={() =>
                              void handleToggleRevealSecret(
                                `usmail-${viewAccount.id}`,
                                viewAccount.usMailCredentialId || ''
                              )
                            }
                            disabled={revealingKey === `usmail-${viewAccount.id}`}
                            className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-slate-100 hover:bg-blue-100 text-blue-700 dark:bg-slate-800 dark:text-blue-300 text-[10px] font-semibold cursor-pointer"
                            title="Show or hide US Mail password"
                          >
                            {revealedSecrets[`usmail-${viewAccount.id}`] ? (
                              <EyeOff className="w-3 h-3" />
                            ) : (
                              <Eye className="w-3 h-3" />
                            )}
                            <span>{revealedSecrets[`usmail-${viewAccount.id}`] ? 'Hide' : 'Show'}</span>
                          </button>
                        )}
                      </div>
                    ) : (
                      <p className="font-mono text-slate-400">Not set</p>
                    )}
                  </div>
                  <div>
                    <span className="text-slate-500 dark:text-slate-400">Phone</span>
                    <p className="font-semibold text-slate-900 dark:text-white">{viewAccount.mobileNumber || '—'}</p>
                  </div>
                  <div>
                    <span className="text-slate-500 dark:text-slate-400">Environment</span>
                    <p className="font-mono font-semibold text-blue-600 dark:text-blue-400">{viewAccount.environment}</p>
                  </div>
                </div>

                {/* Generated Profile Token & Posted WOMEN SEEK MEN Ad ID */}
                <div className="p-3.5 rounded-xl bg-slate-50 dark:bg-slate-950/70 border border-slate-200 dark:border-slate-800 space-y-2.5">
                  <div className="flex items-center justify-between gap-2">
                    <div className="min-w-0">
                      <span className="text-[11px] font-semibold text-slate-500 dark:text-slate-400 block">
                        Generated Profile Token
                      </span>
                      <p className="font-mono text-xs text-slate-900 dark:text-slate-100 truncate">
                        {ephemeralProfileTokens[viewAccount.id]
                          ? ephemeralProfileTokens[viewAccount.id]
                          : viewAccount.profileTokenPrefix
                          ? `${viewAccount.profileTokenPrefix}... (SHA-256 stored)`
                          : 'No token generated yet'}
                      </p>
                    </div>
                    {ephemeralProfileTokens[viewAccount.id] && (
                      <button
                        type="button"
                        onClick={() =>
                          void handleCopyText(ephemeralProfileTokens[viewAccount.id], `modal-tok-${viewAccount.id}`)
                        }
                        className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md bg-amber-600 hover:bg-amber-700 text-white text-[11px] font-semibold cursor-pointer shrink-0"
                      >
                        {copiedIdTag === `modal-tok-${viewAccount.id}` ? (
                          <Check className="w-3 h-3" />
                        ) : (
                          <Copy className="w-3 h-3" />
                        )}
                        <span>{copiedIdTag === `modal-tok-${viewAccount.id}` ? 'Copied' : 'Copy Token'}</span>
                      </button>
                    )}
                  </div>

                  {(() => {
                    const starterAd = starterAdByAccountId.get(viewAccount.id);
                    return (
                      <div className="flex items-center justify-between gap-2 pt-2 border-t border-slate-200/80 dark:border-slate-800">
                        <div className="min-w-0">
                          <span className="text-[11px] font-semibold text-slate-500 dark:text-slate-400 block">
                            Posted Ad ID ({starterAd?.category || 'WOMEN SEEK MEN'})
                          </span>
                          <p className="font-mono text-xs text-indigo-700 dark:text-indigo-300 truncate">
                            {starterAd ? `${starterAd.id} · ${starterAd.status}` : 'No WOMEN SEEK MEN ad posted yet'}
                          </p>
                        </div>
                        {starterAd ? (
                          <button
                            type="button"
                            onClick={() => void handleCopyText(starterAd.id, `modal-ad-${starterAd.id}`)}
                            className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md bg-indigo-600 hover:bg-indigo-700 text-white text-[11px] font-semibold cursor-pointer shrink-0"
                          >
                            {copiedIdTag === `modal-ad-${starterAd.id}` ? (
                              <Check className="w-3 h-3" />
                            ) : (
                              <Copy className="w-3 h-3" />
                            )}
                            <span>{copiedIdTag === `modal-ad-${starterAd.id}` ? 'Copied' : 'Copy Ad ID'}</span>
                          </button>
                        ) : (
                          canEdit &&
                          onAutoPostStarterAd && (
                            <button
                              type="button"
                              disabled={postingStarterAdId}
                              onClick={async () => {
                                setPostingStarterAdId(true);
                                try {
                                  const newAdId = await onAutoPostStarterAd(viewAccount);
                                  onNotify(
                                    'WOMEN SEEK MEN Ad Posted',
                                    `Created Ad ID ${newAdId} for ${viewAccount.accountCode}.`,
                                    'success'
                                  );
                                } catch (err) {
                                  onNotify(
                                    'Ad Creation Failed',
                                    err instanceof Error ? err.message : 'Unable to create ad.',
                                    'error'
                                  );
                                } finally {
                                  setPostingStarterAdId(false);
                                }
                              }}
                              className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md bg-rose-600 hover:bg-rose-700 text-white text-[11px] font-semibold cursor-pointer shrink-0 disabled:opacity-60"
                            >
                              {postingStarterAdId ? 'Posting...' : "+ Auto-Post 'WOMEN SEEK MEN'"}
                            </button>
                          )
                        )}
                      </div>
                    );
                  })()}
                </div>

                <div className="pt-3 border-t border-slate-100 dark:border-slate-800 flex justify-end gap-2.5">
                  <button
                    type="button"
                    onClick={() => {
                      const id = viewAccount.id;
                      setViewAccount(null);
                      onInspectInMegaAccounts(id);
                    }}
                    className="px-4 py-2 rounded-xl bg-blue-600 hover:bg-blue-700 text-white font-semibold cursor-pointer"
                  >
                    Open Full Profile in Mega Accounts
                  </button>
                </div>
              </div>
            </motion.div>
          </motion.div>
        )}
      </AnimatePresence>

      {/* Quick Set Encrypted Password Modal */}
      <AnimatePresence>
        {quickSetTarget && onQuickSetAccountPassword && (
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            className="fixed inset-0 z-50 bg-slate-950/60 backdrop-blur-xs flex items-center justify-center p-4"
            onClick={(e) => {
              if (e.target === e.currentTarget && !savingQuickSet) setQuickSetTarget(null);
            }}
          >
            <motion.div
              initial={{ opacity: 0, scale: 0.97, y: 8 }}
              animate={{ opacity: 1, scale: 1, y: 0 }}
              exit={{ opacity: 0, scale: 0.97, y: 8 }}
              className="w-full max-w-md bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl shadow-2xl overflow-hidden"
            >
              <div className="px-5 py-3.5 border-b border-slate-100 dark:border-slate-800 flex items-center justify-between">
                <div>
                  <h3 className="font-display text-sm font-bold text-slate-900 dark:text-white">
                    Set Encrypted{' '}
                    {quickSetTarget.kind === 'MEGA'
                      ? 'Account / MegaPersonals'
                      : quickSetTarget.kind === 'GMAIL'
                      ? 'Gmail'
                      : 'US Mail'}{' '}
                    Password
                  </h3>
                  <p className="text-[11px] font-mono text-slate-500 dark:text-slate-400">
                    {quickSetTarget.emailLabel}
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => setQuickSetTarget(null)}
                  className="p-1 rounded-lg text-slate-400 hover:text-slate-700 cursor-pointer"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
              <form
                onSubmit={async (e) => {
                  e.preventDefault();
                  setSavingQuickSet(true);
                  try {
                    await onQuickSetAccountPassword(
                      quickSetTarget.account,
                      quickSetTarget.kind,
                      quickSetValue
                    );
                    onNotify(
                      'Password Encrypted',
                      `Saved AES-256-GCM credential for ${quickSetTarget.emailLabel}.`,
                      'success'
                    );
                    setQuickSetTarget(null);
                    setQuickSetValue('');
                  } catch (err) {
                    onNotify(
                      'Save Failed',
                      err instanceof Error ? err.message : 'Unable to encrypt password.',
                      'error'
                    );
                  } finally {
                    setSavingQuickSet(false);
                  }
                }}
                className="p-5 space-y-4 text-xs"
              >
                <label className="block space-y-1">
                  <span className="font-semibold text-slate-700 dark:text-slate-300">
                    New Password (Sealed with AES-256-GCM)
                  </span>
                  <input
                    required
                    minLength={4}
                    type="password"
                    autoFocus
                    value={quickSetValue}
                    onChange={(e) => setQuickSetValue(e.target.value)}
                    placeholder="Enter password to encrypt & store"
                    className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-slate-100"
                  />
                </label>
                <div className="flex justify-end gap-2">
                  <button
                    type="button"
                    disabled={savingQuickSet}
                    onClick={() => setQuickSetTarget(null)}
                    className="px-3.5 py-2 rounded-xl border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800 font-semibold cursor-pointer"
                  >
                    Cancel
                  </button>
                  <button
                    type="submit"
                    disabled={savingQuickSet}
                    className="px-4 py-2 rounded-xl bg-blue-600 hover:bg-blue-700 text-white font-semibold disabled:opacity-60 cursor-pointer"
                  >
                    {savingQuickSet ? 'Encrypting...' : 'Encrypt & Save'}
                  </button>
                </div>
              </form>
            </motion.div>
          </motion.div>
        )}
      </AnimatePresence>

      {/* Direct Dashboard Import Accounts Modal */}
      <AnimatePresence>
        {importModalOpen && onImportDashboardAccounts && (
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            className="fixed inset-0 z-50 bg-slate-950/60 backdrop-blur-xs flex items-center justify-center p-4"
            onClick={(e) => {
              if (e.target === e.currentTarget && !importingAccounts) setImportModalOpen(false);
            }}
          >
            <motion.div
              initial={{ opacity: 0, scale: 0.97, y: 8 }}
              animate={{ opacity: 1, scale: 1, y: 0 }}
              exit={{ opacity: 0, scale: 0.97, y: 8 }}
              className="w-full max-w-3xl max-h-[90vh] overflow-y-auto bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl shadow-2xl"
            >
              <div className="px-6 py-4 border-b border-slate-100 dark:border-slate-800 flex items-center justify-between gap-3">
                <div className="flex items-center gap-2.5">
                  <FileSpreadsheet className="w-5 h-5 text-indigo-600 dark:text-indigo-400" />
                  <div>
                    <h3 className="font-display text-base font-bold text-slate-900 dark:text-white">
                      Import Accounts to Dashboard
                    </h3>
                    <p className="text-xs text-slate-500 dark:text-slate-400">
                      Upload CSV/TSV/TXT or paste email &amp; password sets. Every account gets a unique Proxy IP, Profile Token, and WOMEN SEEK MEN Ad ID.
                    </p>
                  </div>
                </div>
                <button
                  type="button"
                  disabled={importingAccounts}
                  onClick={() => setImportModalOpen(false)}
                  className="p-1.5 rounded-lg text-slate-400 hover:text-slate-700 cursor-pointer"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>

              <div className="p-6 space-y-4 text-xs">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <label className="inline-flex items-center gap-2 px-3.5 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 hover:bg-slate-100 dark:hover:bg-slate-800 font-semibold text-slate-700 dark:text-slate-200 cursor-pointer">
                    <Upload className="w-3.5 h-3.5 text-indigo-600" />
                    <span>Upload CSV / TSV / TXT File</span>
                    <input
                      type="file"
                      accept=".csv,.tsv,.txt,text/csv,text/plain"
                      className="sr-only"
                      onChange={(e) => {
                        const file = e.target.files?.[0];
                        if (!file) return;
                        const reader = new FileReader();
                        reader.onload = () => {
                          setImportRawText(typeof reader.result === 'string' ? reader.result : '');
                          setLastImportResult(null);
                        };
                        reader.readAsText(file);
                        e.target.value = '';
                      }}
                    />
                  </label>
                </div>

                <textarea
                  rows={5}
                  value={importRawText}
                  onChange={(e) => {
                    setImportRawText(e.target.value);
                    setLastImportResult(null);
                  }}
                  placeholder={
                    'Paste CSV/TSV rows with columns:\ngmailEmail,gmailPassword,usMailEmail,usMailPassword,advertiserName,assignedIpAddress,proxyReference'
                  }
                  className="w-full px-3 py-2.5 font-mono text-[11px] rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-slate-900 dark:text-slate-100"
                />

                <div className="flex flex-wrap items-center gap-5">
                  <label className="inline-flex items-center gap-2">
                    <span className="font-semibold text-slate-700 dark:text-slate-200">Save To:</span>
                    <select
                      value={importDefaultEnv}
                      onChange={(e) => setImportDefaultEnv(e.target.value as EnvironmentMode)}
                      className="px-2.5 py-1 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-slate-100 font-medium"
                    >
                      <option value="production">Production (Real)</option>
                      <option value="demo_sandbox">Demo Sandbox</option>
                    </select>
                  </label>
                  <label className="inline-flex items-center gap-2 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={importAutoProxy}
                      onChange={(e) => setImportAutoProxy(e.target.checked)}
                      className="rounded border-slate-300 text-indigo-600"
                    />
                    <span className="font-medium text-slate-700 dark:text-slate-200">
                      Auto-assign unique Proxy IP &amp; Proxy # per email/account
                    </span>
                  </label>
                  <label className="inline-flex items-center gap-2 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={importSealPasswords}
                      onChange={(e) => setImportSealPasswords(e.target.checked)}
                      className="rounded border-slate-300 text-indigo-600"
                    />
                    <span className="font-medium text-slate-700 dark:text-slate-200">
                      Encrypt Gmail &amp; US Mail password sets (AES-256-GCM)
                    </span>
                  </label>
                </div>

                {parsedImport.errors.length > 0 && (
                  <div className="p-3 rounded-xl bg-rose-50 dark:bg-rose-950/40 border border-rose-200 dark:border-rose-800 text-rose-700 dark:text-rose-200 space-y-1">
                    <div className="flex items-center gap-1.5 font-semibold">
                      <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
                      <span>Import Validation Notes</span>
                    </div>
                    {parsedImport.errors.slice(0, 4).map((err, i) => (
                      <p key={i}>{err}</p>
                    ))}
                  </div>
                )}

                {parsedImport.validRows.length > 0 && (
                  <div className="border border-slate-200 dark:border-slate-800 rounded-xl overflow-hidden">
                    <div className="px-3 py-2 bg-slate-50 dark:bg-slate-950 font-semibold text-slate-700 dark:text-slate-200 flex items-center justify-between">
                      <span>Ready to Import: {parsedImport.validRows.length} Account(s)</span>
                      <span className="text-[11px] font-normal text-slate-500">
                        Unique proxy per account enforced
                      </span>
                    </div>
                    <div className="overflow-x-auto max-h-48">
                      <table className="w-full text-left border-collapse text-[11px]">
                        <thead>
                          <tr className="border-b border-slate-200 dark:border-slate-800 text-slate-500">
                            <th className="py-1.5 px-2.5">Gmail Email</th>
                            <th className="py-1.5 px-2.5">Gmail Pass</th>
                            <th className="py-1.5 px-2.5">US Mail</th>
                            <th className="py-1.5 px-2.5">US Mail Pass</th>
                            <th className="py-1.5 px-2.5">Mega Name</th>
                            <th className="py-1.5 px-2.5">Proxy / IP</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                          {parsedImport.validRows.slice(0, 8).map((r, i) => (
                            <tr key={`${r.gmailEmail}-${i}`}>
                              <td className="py-1.5 px-2.5 font-medium">{r.gmailEmail}</td>
                              <td className="py-1.5 px-2.5 font-mono">
                                {r.gmailPassword ? '•••••••• (AES)' : 'Not set'}
                              </td>
                              <td className="py-1.5 px-2.5">{r.usMailEmail}</td>
                              <td className="py-1.5 px-2.5 font-mono">
                                {r.usMailPassword ? '•••••••• (AES)' : 'Not set'}
                              </td>
                              <td className="py-1.5 px-2.5">{r.advertiserName}</td>
                              <td className="py-1.5 px-2.5 font-mono text-indigo-600 dark:text-indigo-400">
                                {r.assignedIpAddress || 'Auto-Unique'}
                                {r.proxyReference ? ` (#${r.proxyReference})` : ''}
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  </div>
                )}

                {lastImportResult && (
                  <div className="p-3 rounded-xl bg-emerald-50 dark:bg-emerald-950/40 border border-emerald-200 dark:border-emerald-800 text-emerald-800 dark:text-emerald-200 space-y-1">
                    <p className="font-semibold">
                      Imported {lastImportResult.importedCount} account(s) onto Dashboard
                      {lastImportResult.skipped.length > 0
                        ? ` (${lastImportResult.skipped.length} skipped)`
                        : '.'}
                    </p>
                    {lastImportResult.skipped.slice(0, 3).map((s, idx) => (
                      <p key={idx} className="text-[11px]">
                        Skipped {s.email}: {s.reason}
                      </p>
                    ))}
                  </div>
                )}

                <div className="flex justify-end gap-2.5 pt-2 border-t border-slate-100 dark:border-slate-800">
                  <button
                    type="button"
                    disabled={importingAccounts}
                    onClick={() => setImportModalOpen(false)}
                    className="px-4 py-2 rounded-xl border border-slate-200 dark:border-slate-700 font-semibold cursor-pointer"
                  >
                    Close
                  </button>
                  <button
                    type="button"
                    disabled={importingAccounts || parsedImport.validRows.length === 0}
                    onClick={async () => {
                      setImportingAccounts(true);
                      try {
                        const res = await onImportDashboardAccounts(parsedImport.validRows, {
                          autoAssignUniqueProxies: importAutoProxy,
                          sealProvidedPasswords: importSealPasswords,
                        });
                        setLastImportResult(res);
                        if (res.createdSummaries.length > 0) {
                          setCreatedSummary(res.createdSummaries[0]);
                        }
                        onNotify(
                          'Accounts Imported',
                          `Added ${res.importedCount} account(s) with unique proxies to Dashboard.`,
                          res.importedCount > 0 ? 'success' : 'warning'
                        );
                        if (res.importedCount > 0 && res.skipped.length === 0) {
                          setImportModalOpen(false);
                          setImportRawText('');
                        }
                      } catch (err) {
                        onNotify(
                          'Import Failed',
                          err instanceof Error ? err.message : 'Unable to import accounts.',
                          'error'
                        );
                      } finally {
                        setImportingAccounts(false);
                      }
                    }}
                    className="inline-flex items-center gap-1.5 px-5 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white font-semibold disabled:opacity-50 cursor-pointer"
                  >
                    <Upload className="w-3.5 h-3.5" />
                    <span>
                      {importingAccounts
                        ? 'Importing & Encrypting...'
                        : `Import ${parsedImport.validRows.length} Account(s)`}
                    </span>
                  </button>
                </div>
              </div>
            </motion.div>
          </motion.div>
        )}
      </AnimatePresence>

      {/* Delete Confirmation */}
      <ConfirmDialog
        open={Boolean(deleteTarget)}
        title="Delete Account Record?"
        description={`Remove "${deleteTarget?.advertiserName || deleteTarget?.accountCode}" from MegaManager? This action is logged and cannot be undone.`}
        confirmLabel="Delete Account"
        destructive
        busy={deleting}
        onCancel={() => setDeleteTarget(null)}
        onConfirm={async () => {
          if (!deleteTarget) return;
          setDeleting(true);
          try {
            await onDeleteAccount(deleteTarget);
            setDeleteTarget(null);
            onNotify('Account Deleted', `Removed ${deleteTarget.accountCode}.`, 'info');
          } catch (err) {
            onNotify('Delete Failed', err instanceof Error ? err.message : 'Unable to delete account.', 'error');
          } finally {
            setDeleting(false);
          }
        }}
      />
    </div>
  );
}
