import { useEffect, useState, type FormEvent } from 'react';
import { motion, AnimatePresence } from 'motion/react';
import {
  ShieldCheck,
  Sun,
  Moon,
  ArrowRight,
  Loader2,
  AlertCircle,
  Globe,
  KeyRound,
  User,
  Lock,
  Eye,
  EyeOff,
} from 'lucide-react';
import { WebsiteTrafficEye } from './WebsiteTrafficEye.tsx';
import type { SiteMetrics } from '../types/megamanager.ts';
import loginArchitecturalCanvas from '../assets/images/login_architectural_canvas_1796377328725.jpg';
import { resolvePublicAssetUrl } from '../lib/assetUrl.ts';

export interface AuthGeoStatus {
  loading: boolean;
  clientIp?: string;
  countryCode?: string;
  region?: string;
  city?: string;
  isUsResident: boolean;
  isVpn?: boolean;
  isProxy?: boolean;
  vpnOrProxyDetected?: boolean;
  detectionLabel?: string;
  vpnService?: string;
  reason?: string;
}

export interface AdminAuthStatus {
  loading: boolean;
  backendAvailable?: boolean;
  configured: boolean;
  needsSetup: boolean;
  envConfigured: boolean;
  pinConfigured?: boolean;
  username: string;
}

interface GoogleSignInButtonProps {
  onClick: () => void;
  loading?: boolean;
  disabled?: boolean;
  label?: string;
  fullWidth?: boolean;
}

export function GoogleSignInButton({
  onClick,
  loading = false,
  disabled = false,
  label = 'Continue with Google',
  fullWidth = false,
}: GoogleSignInButtonProps) {
  const isDisabled = loading || disabled;
  return (
    <motion.button
      type="button"
      onClick={onClick}
      disabled={isDisabled}
      whileHover={isDisabled ? undefined : { y: -1 }}
      whileTap={isDisabled ? undefined : { scale: 0.985 }}
      transition={{ duration: 0.14, ease: [0.16, 1, 0.3, 1] }}
      className={`group inline-flex items-center ${
        fullWidth ? 'w-full justify-between px-5 py-3 rounded-xl' : 'justify-center gap-3 px-5 py-2.5 rounded-lg'
      } border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 text-sm font-medium hover:border-indigo-500/70 dark:hover:border-indigo-400/70 hover:bg-slate-50 dark:hover:bg-slate-800/90 transition-all duration-150 shadow-xs disabled:opacity-50 disabled:cursor-not-allowed whitespace-nowrap shrink-0 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500 focus-visible:ring-offset-2 focus-visible:ring-offset-slate-50 dark:focus-visible:ring-offset-slate-950`}
    >
      <span className="inline-flex items-center gap-3 min-w-0">
        {loading ? (
          <Loader2 className="w-4 h-4 animate-spin text-indigo-600 dark:text-indigo-400 shrink-0" />
        ) : (
          <svg
            version="1.1"
            xmlns="http://www.w3.org/2000/svg"
            viewBox="0 0 48 48"
            className="w-4 h-4 shrink-0"
            aria-hidden="true"
          >
            <path
              fill="#EA4335"
              d="M24 9.5c3.54 0 6.71 1.22 9.21 3.6l6.85-6.85C35.9 2.38 30.47 0 24 0 14.62 0 6.51 5.38 2.56 13.22l7.98 6.19C12.43 13.72 17.74 9.5 24 9.5z"
            />
            <path
              fill="#4285F4"
              d="M46.98 24.55c0-1.57-.15-3.09-.38-4.55H24v9.02h12.94c-.58 2.96-2.26 5.48-4.78 7.18l7.73 6c4.51-4.18 7.09-10.36 7.09-17.65z"
            />
            <path
              fill="#FBBC05"
              d="M10.53 28.59c-.48-1.45-.76-2.99-.76-4.59s.27-3.14.76-4.59l-7.98-6.19C.92 16.46 0 20.12 0 24c0 3.88.92 7.54 2.56 10.78l7.97-6.19z"
            />
            <path
              fill="#34A853"
              d="M24 48c6.48 0 11.93-2.13 15.89-5.81l-7.73-6c-2.15 1.45-4.92 2.3-8.16 2.3-6.26 0-11.57-4.22-13.47-9.91l-7.98 6.19C6.51 42.62 14.62 48 24 48z"
            />
          </svg>
        )}
        <span>{loading ? 'Connecting...' : label}</span>
      </span>
      {fullWidth && (
        <ArrowRight className="w-4 h-4 text-slate-400 dark:text-slate-500 group-hover:text-indigo-600 dark:group-hover:text-indigo-400 group-hover:translate-x-0.5 transition-all duration-150 shrink-0" />
      )}
    </motion.button>
  );
}

interface AuthGateScreenProps {
  onSignIn: (usCitizenConfirmed?: boolean) => void;
  loading: boolean;
  error: string | null;
  geoStatus?: AuthGeoStatus;
  onRecheckGeo?: () => void;
  adminAuthStatus?: AdminAuthStatus;
  onAdminLogin?: (username: string, password: string) => Promise<void>;
  onAdminSetup?: (username: string, password: string) => Promise<void>;
  onAdminResetWithPin?: (username: string, pin: string, newPassword: string) => Promise<void>;
  adminAuthLoading?: boolean;
  adminAuthError?: string | null;
  theme?: 'light' | 'dark';
  onToggleTheme?: () => void;
  siteMetrics?: SiteMetrics;
}

export function AuthGateScreen({
  onSignIn,
  loading,
  error,
  geoStatus = { loading: false, isUsResident: true },
  onRecheckGeo,
  adminAuthStatus = {
    loading: false,
    configured: true,
    needsSetup: false,
    envConfigured: false,
    pinConfigured: false,
    username: 'Root',
  },
  onAdminLogin,
  onAdminSetup,
  onAdminResetWithPin,
  adminAuthLoading = false,
  adminAuthError = null,
  theme = 'light',
  onToggleTheme,
  siteMetrics = { totalVisitors: 0, totalViews: 0 },
}: AuthGateScreenProps) {
  const [imgFailed, setImgFailed] = useState(false);
  const [username, setUsername] = useState(adminAuthStatus.username || 'Root');
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [resetMode, setResetMode] = useState(false);
  const [resetPin, setResetPin] = useState('');
  const [showPin, setShowPin] = useState(false);
  const [showPassword, setShowPassword] = useState(false);
  const [usCitizenConfirmed, setUsCitizenConfirmed] = useState(() => {
    if (typeof window === 'undefined') return false;
    return window.localStorage.getItem('mm_us_citizen_confirmed') === '1';
  });
  const [localError, setLocalError] = useState<string | null>(null);

  useEffect(() => {
    if (adminAuthStatus.username && !username) {
      setUsername(adminAuthStatus.username);
    }
  }, [adminAuthStatus.username, username]);

  const nonUsBlocked = !geoStatus.loading && !geoStatus.isUsResident;
  const usVpnVerified =
    !geoStatus.loading &&
    geoStatus.isUsResident &&
    Boolean(geoStatus.isVpn || geoStatus.isProxy || geoStatus.vpnOrProxyDetected);
  const needsSetup = !adminAuthStatus.loading && adminAuthStatus.needsSetup;
  const activeError = localError || adminAuthError || error;

  const nonUsRejectionMessage =
    geoStatus.reason ||
    `Access Rejected (US Citizens Only): Detected IP${
      geoStatus.clientIp ? ` (${geoStatus.clientIp}` : ''
    }${geoStatus.countryCode ? `, ${geoStatus.countryCode}` : ''}${
      geoStatus.clientIp ? ')' : ''
    } is outside the United States. Connect a VPN reading to the United States (US) to log in or register.`;

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setLocalError(null);
    if (nonUsBlocked) {
      setLocalError(nonUsRejectionMessage);
      return;
    }
    const cleanUser = username.trim();
    if (cleanUser.length < 2) {
      setLocalError('Enter a valid admin username (at least 2 characters).');
      return;
    }

    if (resetMode && !needsSetup) {
      const cleanPin = resetPin.trim();
      if (!/^[a-zA-Z0-9]{4,16}$/.test(cleanPin)) {
        setLocalError('Enter your 4-16 character Reset PIN.');
        return;
      }
      if (password.length < 6) {
        setLocalError('New password must be at least 6 characters.');
        return;
      }
      if (password !== confirmPassword) {
        setLocalError('New passwords do not match. Confirm your new password.');
        return;
      }
      if (onAdminResetWithPin) {
        await onAdminResetWithPin(cleanUser, cleanPin, password);
      }
      return;
    }

    if (password.length < 6) {
      setLocalError('Password must be at least 6 characters.');
      return;
    }

    if (needsSetup) {
      if (password !== confirmPassword) {
        setLocalError('Passwords do not match. Confirm your admin password to continue.');
        return;
      }
      if (onAdminSetup) {
        await onAdminSetup(cleanUser, password);
      }
      return;
    }

    if (onAdminLogin) {
      await onAdminLogin(cleanUser, password);
    }
  };

  return (
    <div className="min-h-screen bg-auth-canvas text-slate-900 dark:text-slate-100 flex flex-col transition-colors duration-200">
      {/* Minimal Single-Row Header */}
      <header className="h-16 px-6 lg:px-10 bg-white/75 dark:bg-slate-950/70 backdrop-blur-md border-b border-slate-200/80 dark:border-slate-800/80 flex items-center justify-between gap-8 shrink-0">
        <div className="flex items-center gap-2.5 shrink-0">
          <span className="w-8 h-8 rounded-lg overflow-hidden border border-emerald-500/40 bg-slate-950 shrink-0 shadow-xs">
            <img
              src={resolvePublicAssetUrl('assets/aistudio/megaman_24e967b9.png')}
              alt="MegaManager logo"
              className="w-full h-full object-cover"
            />
          </span>
          <span className="font-display text-lg font-bold tracking-tight bg-gradient-to-r from-emerald-600 to-green-500 dark:from-emerald-400 dark:to-lime-300 bg-clip-text text-transparent whitespace-nowrap shrink-0">
            MegaManager
          </span>
        </div>

        <div className="flex items-center gap-3 shrink-0">
          <WebsiteTrafficEye
            totalVisitors={siteMetrics.totalVisitors}
            totalViews={siteMetrics.totalViews}
          />
          {onToggleTheme && (
            <motion.button
              type="button"
              onClick={onToggleTheme}
              whileTap={{ scale: 0.94 }}
              className="min-w-[40px] min-h-[40px] inline-flex items-center justify-center rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500"
              aria-label={`Switch to ${theme === 'dark' ? 'light' : 'dark'} theme`}
              title={`Switch to ${theme === 'dark' ? 'light' : 'dark'} theme`}
            >
              {theme === 'dark' ? <Sun className="w-4 h-4" /> : <Moon className="w-4 h-4" />}
            </motion.button>
          )}
        </div>
      </header>

      {/* Main Split Stage */}
      <main className="flex-1 max-w-[1440px] w-full mx-auto px-6 lg:px-10 py-8 lg:py-10 grid grid-cols-1 lg:grid-cols-12 gap-8 lg:gap-12 items-stretch">
        {/* Left: Calm, Focused Sign-In Anchor */}
        <section className="lg:col-span-5 flex items-center justify-center py-4 lg:py-0">
          <motion.div
            initial={{ opacity: 0, y: 12 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ duration: 0.22, ease: [0.16, 1, 0.3, 1] }}
            className="w-full max-w-sm space-y-5"
          >
            <div className="space-y-3">
              <motion.div
                initial={{ opacity: 0, scale: 0.92 }}
                animate={{ opacity: 1, scale: 1 }}
                transition={{ duration: 0.2, delay: 0.04, ease: [0.16, 1, 0.3, 1] }}
                className="w-11 h-11 rounded-xl overflow-hidden border border-emerald-500/40 bg-slate-950 flex items-center justify-center shadow-sm"
              >
                <img
                  src={resolvePublicAssetUrl('assets/aistudio/megaman_24e967b9.png')}
                  alt="MegaManager"
                  className="w-full h-full object-cover"
                />
              </motion.div>

              <div className="space-y-1.5">
                <h1 className="font-display text-3xl font-bold tracking-tight text-red-700 dark:text-red-400 text-balance">
                  Sign in to MegaManager
                </h1>
                <p className="text-sm text-slate-600 dark:text-slate-400 leading-relaxed">
                  Sign in with your Admin credentials or Google account to manage operations.
                </p>
              </div>
            </div>

            <div className="space-y-4">
              {nonUsBlocked ? (
                <div className="px-3.5 py-2.5 rounded-xl border border-rose-200 dark:border-rose-900/70 bg-rose-50/90 dark:bg-rose-950/40 text-xs text-rose-900 dark:text-rose-200 space-y-1.5">
                  <div className="flex items-center justify-between gap-2 font-semibold">
                    <span className="inline-flex items-center gap-2">
                      <Globe className="w-3.5 h-3.5 shrink-0 text-rose-600 dark:text-rose-400" />
                      <span>
                        Access Rejected · Non-US IP ({geoStatus.countryCode || 'External'})
                      </span>
                    </span>
                    {onRecheckGeo && (
                      <button
                        type="button"
                        onClick={onRecheckGeo}
                        className="text-[11px] font-semibold underline text-rose-800 dark:text-rose-300 hover:text-rose-950 shrink-0 cursor-pointer"
                      >
                        Re-check VPN / IP
                      </button>
                    )}
                  </div>
                  <p className="text-[11px] text-rose-800/95 dark:text-rose-200/85 leading-relaxed">
                    <strong>US Citizens Only:</strong> Login and registration are rejected outside the United States
                    {geoStatus.clientIp ? ` (IP ${geoStatus.clientIp})` : ''}. Connect a{' '}
                    <strong>VPN reading to the United States (US)</strong> and click <strong>Re-check VPN / IP</strong>.
                  </p>
                </div>
              ) : (
                <div
                  className={`px-3.5 py-2 rounded-xl border border-emerald-200/80 dark:border-emerald-900/60 bg-emerald-50/70 dark:bg-emerald-950/30 flex items-center justify-between gap-2 text-xs text-emerald-800 dark:text-emerald-200 ${
                    !geoStatus.loading ? 'residency-pulse-badge' : ''
                  }`}
                >
                  <span className="flex items-center gap-2 min-w-0">
                    {!geoStatus.loading ? (
                      <span className="residency-pulse-dot w-2 h-2 rounded-full bg-emerald-500 text-emerald-500 shrink-0" />
                    ) : (
                      <Globe className="w-3.5 h-3.5 shrink-0 text-emerald-600 dark:text-emerald-400" />
                    )}
                    <span className="truncate">
                      {geoStatus.loading
                        ? 'Checking United States IP & VPN...'
                        : `${usVpnVerified ? 'US VPN Verified' : 'US IP Verified'}${
                            geoStatus.city || geoStatus.region
                              ? ` · ${[geoStatus.city, geoStatus.region].filter(Boolean).join(', ')}`
                              : ' · United States'
                          }${geoStatus.clientIp ? ` (${geoStatus.clientIp})` : ''}`}
                    </span>
                  </span>
                  {onRecheckGeo && !geoStatus.loading && (
                    <button
                      type="button"
                      onClick={onRecheckGeo}
                      className="text-[11px] underline text-emerald-700 dark:text-emerald-300 hover:text-emerald-950 shrink-0 cursor-pointer"
                    >
                      Refresh IP
                    </button>
                  )}
                </div>
              )}

              {/* Admin Username & Password Form (or First-Run Claim / PIN Reset) */}
              {(onAdminLogin || onAdminSetup || onAdminResetWithPin) && (
                adminAuthStatus.backendAvailable === false ? (
                  <div className="p-4 rounded-2xl border border-slate-200 dark:border-slate-800 bg-white/90 dark:bg-slate-900/90 shadow-xs space-y-2">
                    <div className="flex items-center justify-between gap-2">
                      <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-slate-800 dark:text-slate-100">
                        <KeyRound className="w-3.5 h-3.5 text-slate-500 dark:text-slate-400" />
                        Admin Account Login
                      </span>
                      <span className="text-[10px] font-semibold uppercase tracking-wide px-2 py-0.5 rounded-md bg-amber-50 text-amber-700 border border-amber-200 dark:bg-amber-950/50 dark:text-amber-300 dark:border-amber-800/70">
                        Static Host
                      </span>
                    </div>
                    <p className="text-[11px] text-slate-600 dark:text-slate-300 leading-relaxed">
                      Admin username/password login requires the Express backend (<span className="font-mono">VITE_API_BASE_URL</span> is not configured for this GitHub Pages site). Use <strong>Continue with Google</strong> below to sign in.
                    </p>
                  </div>
                ) : (
                <form
                  onSubmit={(e) => void handleSubmit(e)}
                  className="p-4 rounded-2xl border border-slate-200 dark:border-slate-800 bg-white/90 dark:bg-slate-900/90 shadow-xs space-y-3"
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-slate-800 dark:text-slate-100">
                      <KeyRound className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400" />
                      {needsSetup
                        ? 'First-Run Admin Account Setup'
                        : resetMode
                        ? 'Reset Admin Password with PIN'
                        : 'Admin Account Login'}
                    </span>
                    {needsSetup ? (
                      <span className="text-[10px] font-semibold uppercase tracking-wide px-2 py-0.5 rounded-md bg-emerald-50 text-emerald-700 border border-emerald-200 dark:bg-emerald-950/50 dark:text-emerald-300 dark:border-emerald-800/70">
                        Setup
                      </span>
                    ) : (
                      onAdminResetWithPin &&
                      !adminAuthStatus.envConfigured && (
                        <button
                          type="button"
                          onClick={() => {
                            setLocalError(null);
                            setPassword('');
                            setConfirmPassword('');
                            setResetPin('');
                            setResetMode((prev) => !prev);
                          }}
                          className="text-[11px] font-semibold text-indigo-600 dark:text-indigo-400 hover:underline cursor-pointer"
                        >
                          {resetMode ? 'Back to Login' : 'Forgot Password? Reset PIN'}
                        </button>
                      )
                    )}
                  </div>

                  {needsSetup && (
                    <p className="text-[11px] text-slate-500 dark:text-slate-400 leading-relaxed">
                      Claim the <span className="font-mono font-semibold text-slate-700 dark:text-slate-200">Root</span>{' '}
                      account by choosing your password below (stored hashed with scrypt in the database).
                    </p>
                  )}

                  {resetMode && !needsSetup && (
                    <p className="text-[11px] text-slate-500 dark:text-slate-400 leading-relaxed">
                      {adminAuthStatus.pinConfigured
                        ? 'Enter your configured Admin Reset PIN and choose a new password to store permanently in the database.'
                        : 'Enter your configured Recovery PIN (or sign in via Google Super Admin to set a PIN in Settings first).'}
                    </p>
                  )}

                  <label className="block space-y-1">
                    <span className="text-[11px] font-medium text-slate-600 dark:text-slate-300">
                      Username
                    </span>
                    <div className="relative">
                      <User className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                      <input
                        type="text"
                        value={username}
                        onChange={(e) => setUsername(e.target.value)}
                        autoComplete="username"
                        placeholder="Root"
                        className="w-full pl-8 pr-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-emerald-500/40 focus:border-emerald-500"
                      />
                    </div>
                  </label>

                  {resetMode && !needsSetup && (
                    <label className="block space-y-1">
                      <span className="text-[11px] font-medium text-slate-600 dark:text-slate-300">
                        Reset PIN
                      </span>
                      <div className="relative">
                        <KeyRound className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                        <input
                          type={showPin ? 'text' : 'password'}
                          value={resetPin}
                          onChange={(e) => setResetPin(e.target.value)}
                          autoComplete="one-time-code"
                          placeholder="Enter 4-16 character Reset PIN"
                          className="w-full pl-8 pr-9 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-indigo-500/40 focus:border-indigo-500"
                        />
                        <button
                          type="button"
                          onClick={() => setShowPin((prev) => !prev)}
                          className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-600 dark:hover:text-slate-200 p-0.5 cursor-pointer"
                          aria-label={showPin ? 'Hide PIN' : 'Show PIN'}
                        >
                          {showPin ? <EyeOff className="w-3.5 h-3.5" /> : <Eye className="w-3.5 h-3.5" />}
                        </button>
                      </div>
                    </label>
                  )}

                  <label className="block space-y-1">
                    <span className="text-[11px] font-medium text-slate-600 dark:text-slate-300">
                      {needsSetup
                        ? 'Set Admin Password'
                        : resetMode
                        ? 'New Password'
                        : 'Password'}
                    </span>
                    <div className="relative">
                      <Lock className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                      <input
                        type={showPassword ? 'text' : 'password'}
                        value={password}
                        onChange={(e) => setPassword(e.target.value)}
                        autoComplete={needsSetup || resetMode ? 'new-password' : 'current-password'}
                        placeholder={
                          needsSetup
                            ? 'Choose admin password'
                            : resetMode
                            ? 'Choose new password (6+ chars)'
                            : 'Enter admin password'
                        }
                        className="w-full pl-8 pr-9 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-emerald-500/40 focus:border-emerald-500"
                      />
                      <button
                        type="button"
                        onClick={() => setShowPassword((prev) => !prev)}
                        className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-600 dark:hover:text-slate-200 p-0.5 cursor-pointer"
                        aria-label={showPassword ? 'Hide password' : 'Show password'}
                      >
                        {showPassword ? <EyeOff className="w-3.5 h-3.5" /> : <Eye className="w-3.5 h-3.5" />}
                      </button>
                    </div>
                  </label>

                  {(needsSetup || resetMode) && (
                    <label className="block space-y-1">
                      <span className="text-[11px] font-medium text-slate-600 dark:text-slate-300">
                        {resetMode ? 'Confirm New Password' : 'Confirm Password'}
                      </span>
                      <div className="relative">
                        <Lock className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                        <input
                          type={showPassword ? 'text' : 'password'}
                          value={confirmPassword}
                          onChange={(e) => setConfirmPassword(e.target.value)}
                          autoComplete="new-password"
                          placeholder={resetMode ? 'Confirm new password' : 'Confirm admin password'}
                          className="w-full pl-8 pr-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-emerald-500/40 focus:border-emerald-500"
                        />
                      </div>
                    </label>
                  )}

                  <button
                    type="submit"
                    disabled={adminAuthLoading || loading || adminAuthStatus.loading || nonUsBlocked}
                    className={`w-full py-2.5 px-4 rounded-xl text-white text-xs font-semibold flex items-center justify-center gap-2 transition-colors disabled:opacity-50 disabled:cursor-not-allowed cursor-pointer ${
                      resetMode && !needsSetup
                        ? 'bg-indigo-600 hover:bg-indigo-700'
                        : 'bg-emerald-600 hover:bg-emerald-700'
                    }`}
                  >
                    {adminAuthLoading ? (
                      <>
                        <Loader2 className="w-3.5 h-3.5 animate-spin" />
                        <span>
                          {needsSetup
                            ? 'Creating Admin Account...'
                            : resetMode
                            ? 'Resetting Password...'
                            : 'Signing In...'}
                        </span>
                      </>
                    ) : nonUsBlocked ? (
                      <span>{needsSetup ? 'Connect US VPN to Register' : 'Connect US VPN to Sign In'}</span>
                    ) : (
                      <span>
                        {needsSetup
                          ? 'Create Admin Account & Sign In'
                          : resetMode
                          ? 'Reset Password & Sign In'
                          : 'Sign In as Admin'}
                      </span>
                    )}
                  </button>
                </form>
                )
              )}

              <div className="flex items-center gap-3 text-[11px] uppercase tracking-wider text-slate-400 dark:text-slate-500">
                <span className="flex-1 h-px bg-slate-200 dark:bg-slate-800" />
                <span>or</span>
                <span className="flex-1 h-px bg-slate-200 dark:bg-slate-800" />
              </div>

              <label className="flex items-start gap-2.5 px-3.5 py-2.5 rounded-xl border border-slate-200 dark:border-slate-800 bg-white/85 dark:bg-slate-900/85 text-xs text-slate-700 dark:text-slate-300 cursor-pointer select-none">
                <input
                  type="checkbox"
                  checked={usCitizenConfirmed}
                  onChange={(e) => {
                    const checked = e.target.checked;
                    setUsCitizenConfirmed(checked);
                    try {
                      window.localStorage.setItem('mm_us_citizen_confirmed', checked ? '1' : '0');
                    } catch {
                      // Ignore storage errors
                    }
                    if (checked) {
                      setLocalError(null);
                    }
                  }}
                  className="mt-0.5 rounded border-slate-300 dark:border-slate-700 text-emerald-600 focus:ring-emerald-500 cursor-pointer"
                />
                <span className="leading-snug">
                  <strong className="font-semibold text-slate-900 dark:text-white">US Citizens Only:</strong> I confirm
                  I am a US Citizen accessing this United States platform.
                </span>
              </label>

              <GoogleSignInButton
                onClick={() => {
                  if (nonUsBlocked) {
                    setLocalError(nonUsRejectionMessage);
                    return;
                  }
                  if (!usCitizenConfirmed) {
                    setLocalError(
                      'US Citizens Only: Confirm that you are a US Citizen accessing this United States platform to continue with Google.'
                    );
                    return;
                  }
                  setLocalError(null);
                  onSignIn(true);
                }}
                loading={loading}
                disabled={adminAuthLoading || nonUsBlocked}
                label={nonUsBlocked ? 'Connect US VPN to Continue with Google' : 'Continue with Google'}
                fullWidth
              />

              <AnimatePresence initial={false}>
                {activeError && (
                  <motion.div
                    initial={{ opacity: 0, y: -4 }}
                    animate={{ opacity: 1, y: 0 }}
                    exit={{ opacity: 0, y: -4 }}
                    transition={{ duration: 0.16 }}
                    role="alert"
                    className="p-3.5 rounded-xl border border-red-200 dark:border-red-900/60 bg-red-50/90 dark:bg-red-950/40 text-xs text-red-700 dark:text-red-300 leading-relaxed flex items-start gap-2.5"
                  >
                    <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
                    <span>{activeError}</span>
                  </motion.div>
                )}
              </AnimatePresence>
            </div>

            <div className="pt-4 border-t border-slate-200 dark:border-slate-800 flex items-center gap-2 text-xs text-slate-500 dark:text-slate-400">
              <span>Server-verified US IP &amp; US VPN check</span>
              <span aria-hidden="true">·</span>
              <span>US Citizens Only</span>
            </div>
          </motion.div>
        </section>

        {/* Right: Serene Architectural Canvas (Zero Text Clutter) */}
        <section className="hidden lg:flex lg:col-span-7 items-stretch">
          <motion.div
            initial={{ opacity: 0, scale: 0.985 }}
            animate={{ opacity: 1, scale: 1 }}
            transition={{ duration: 0.28, delay: 0.05, ease: [0.16, 1, 0.3, 1] }}
            className="w-full min-h-[520px] max-h-[calc(100vh-9rem)] rounded-2xl overflow-hidden border border-slate-200 dark:border-slate-800 relative bg-slate-900 shadow-xs"
          >
            {!imgFailed ? (
              <img
                src={loginArchitecturalCanvas}
                alt="MegaManager workspace architecture"
                referrerPolicy="no-referrer"
                onError={() => setImgFailed(true)}
                className="w-full h-full object-cover transition-transform duration-700 ease-out hover:scale-[1.015]"
              />
            ) : (
              <div className="w-full h-full bg-gradient-to-br from-slate-900 via-indigo-950 to-slate-950 flex items-center justify-center p-12">
                <div className="w-24 h-24 rounded-2xl border border-indigo-400/20 bg-indigo-500/10 flex items-center justify-center">
                  <ShieldCheck className="w-10 h-10 text-indigo-300" />
                </div>
              </div>
            )}

            <div
              className="pointer-events-none absolute inset-0 bg-gradient-to-t from-slate-950/65 via-slate-950/10 to-transparent"
              aria-hidden="true"
            />
            <div className="absolute bottom-6 left-7 right-7 flex items-center gap-2 text-xs text-white/90">
              <span className="font-display font-medium">MegaManager</span>
              <span aria-hidden="true" className="text-white/50">·</span>
              <span className="text-white/75">Account &amp; Campaign Operations</span>
            </div>
          </motion.div>
        </section>
      </main>
    </div>
  );
}
