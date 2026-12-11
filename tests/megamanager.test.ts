import crypto from 'node:crypto';
import { describe, expect, it } from 'vitest';
import {
  exportAccountsToCsv,
  getTargetEnvironments,
  MAX_CSV_FILE_BYTES,
  parseAccountsCsv,
  parseDashboardImportRows,
} from '../src/lib/csvUtils.ts';
import { MAX_INPUT_FILE_BYTES } from '../src/lib/imageUtils.ts';
import {
  US_CENSUS_REGIONS,
  US_STATE_TILE_GRID,
  buildProxyMapNodes,
  normalizeEmailAddress,
  normalizeManualAccountInput,
  normalizeUsLocation,
  summarizeRegionalResidency,
} from '../src/lib/usResidencyMap.ts';
import {
  BackendUnavailableError,
  isBackendUnavailableError,
  readSafeJsonResponse,
} from '../src/lib/apiClient.ts';
import { resolvePublicAssetUrl } from '../src/lib/assetUrl.ts';
import {
  isLocalPreviewHost,
  parseClientGeoProviderPayload,
} from '../src/lib/clientGeoCheck.ts';
import {
  BROWSER_VAULT_KEY_VERSION,
  generateClientProfileToken,
  isBrowserVaultKeyVersion,
  revealWithBrowserVault,
  sealWithBrowserVault,
} from '../src/lib/clientCredentialVault.ts';
import {
  authenticateAdminPassword,
  claimFirstRunAdminAccount,
  clearAdminAuthStateForTests,
  getAdminAuthStatus,
  resetAdminPasswordWithPin,
  revokeAdminSessionToken,
  rotateAdminPassword,
  setAdminResetPin,
  verifyAdminSessionToken,
} from '../src/server/adminAuthService.ts';
import {
  getStoredAdminAuthRecord,
  relinkCredentialsInCollections,
} from '../src/server/adminWorkspaceStore.ts';
import {
  getIpSecuritySnapshot,
  setIpEnforcementMode,
  setVpnSiteGuardEnabled,
} from '../src/server/ipAuthService.ts';
import {
  clearAdminSession,
  setAdminSession,
} from '../src/lib/adminSession.ts';
import {
  adminWorkspaceAddDoc,
  adminWorkspaceDeleteDoc,
  adminWorkspaceGetDoc,
  adminWorkspaceUpdateDoc,
  clearStaticAdminWorkspaceForTests,
  ensureAdminWorkspaceHydrated,
} from '../src/lib/adminWorkspaceClient.ts';
import {
  BOOTSTRAP_ROOT_HASH,
  BOOTSTRAP_ROOT_SALT,
  BOOTSTRAP_ROOT_USERNAME,
  clearStaticAdminAuthForTests,
  deriveScryptHex,
  getStaticAdminAuthStatus,
  staticAdminChangePassword,
  staticAdminLogin,
  staticAdminResetWithPin,
  staticAdminSetPin,
} from '../src/lib/staticAdminAuth.ts';
import type { AdvertiserAccount, AuthorizedIpRecord } from '../src/types/megamanager.ts';

const TEST_SAMPLE_ACCOUNTS_CSV = [
  'accountCode,advertiserName,businessIdentifier,email,status,primaryState,primaryCity,targetZip,tokenBalance,notes',
  'MP-PROD-201,Aria Vance Studio,BIZ-NY-9021,aria.studio.ops@example.com,PENDING_VERIFICATION,NY,New York City,10019,48,Authorized adult advertiser onboarding',
  'MP-PROD-202,Sienna Luxe Agency,BIZ-FL-4410,sienna.ops@example.com,PENDING_APPROVAL,FL,Miami,33131,100,Awaiting compliance review',
].join('\n');

const TEST_DASHBOARD_SAMPLE_CSV = [
  'gmailEmail,gmailPassword,usMailEmail,usMailPassword,advertiserName,accountCode,assignedIpAddress,proxyReference,primaryState,primaryCity,targetZip,status',
  'amber.lane.ny@gmail.com,VaultPass!2026,amber.lane.ny@usmail.com,UsMailPass!2026,Amber Lane Studio,MP-IMP-101,198.51.100.41,5954,NY,New York City,10019,ACTIVE',
  'chloe.hart.fl@gmail.com,VaultPass!2027,chloe.hart.fl@usmail.com,UsMailPass!2027,Chloe Hart VIP,MP-IMP-102,198.51.100.42,5955,FL,Miami,33131,ACTIVE',
].join('\n');

describe('Account CSV import/export', () => {
  it('parses the bundled sample CSV cleanly', () => {
    const res = parseAccountsCsv(TEST_SAMPLE_ACCOUNTS_CSV);
    expect(res.errors).toEqual([]);
    expect(res.validRows).toHaveLength(2);
    expect(res.validRows[0]).toMatchObject({
      accountCode: 'MP-PROD-201',
      advertiserName: 'Aria Vance Studio',
      businessIdentifier: 'BIZ-NY-9021',
      email: 'aria.studio.ops@example.com',
      primaryState: 'NY',
      primaryCity: 'New York City',
      targetZip: '10019',
      tokenBalance: 48,
    });
  });

  it('round-trips quoted exportAccountsToCsv output without errors', () => {
    const sample: AdvertiserAccount[] = [
      {
        id: 'acct-1',
        ownerId: 'uid-1',
        accountCode: 'MP-RT-001',
        advertiserName: 'Vance, Luxe & Co.',
        businessIdentifier: 'BIZ-CA-8812',
        email: 'vance@example.com',
        mobileNumber: '+1 (310) 555-0199',
        status: 'ACTIVE',
        verificationStatus: 'VERIFIED_MANUAL',
        availabilityStatus: 'AVAILABLE',
        primaryState: 'CA',
        primaryCity: 'Los Angeles',
        targetZip: '90028',
        tokenBalance: 75,
        environment: 'production',
      },
    ];
    const exported = exportAccountsToCsv(sample);
    const parsed = parseAccountsCsv(`\uFEFF${exported}`, { fillMissingDefaults: false });
    expect(parsed.errors).toEqual([]);
    expect(parsed.validRows).toHaveLength(1);
    expect(parsed.validRows[0]).toMatchObject({
      accountCode: 'MP-RT-001',
      advertiserName: 'Vance, Luxe & Co.',
      email: 'vance@example.com',
      mobileNumber: '+1 (310) 555-0199',
      status: 'ACTIVE',
      verificationStatus: 'VERIFIED_MANUAL',
      availabilityStatus: 'AVAILABLE',
      primaryState: 'CA',
      primaryCity: 'Los Angeles',
      targetZip: '90028',
      tokenBalance: 75,
      environment: 'production',
    });
  });

  it('supports header aliases, full US state names, escaped quotes, semicolon delimiters, and 4-digit Northeast ZIPs', () => {
    const csv = [
      'Account ID;Full Name;Company ID;Email Address;Phone;Age;State;City;ZIP;Tokens;Notes',
      'MP-BOS-01;"Elena ""VIP"" Studio";BIZ-MA-10;elena@example.com;617-555-0122;27;Massachusetts;Boston;2116;"1,250";"VIP; verified onboarding"',
    ].join('\n');

    const res = parseAccountsCsv(csv, { fillMissingDefaults: false });
    expect(res.errors).toEqual([]);
    expect(res.detectedDelimiter).toBe(';');
    expect(res.validRows[0]).toMatchObject({
      accountCode: 'MP-BOS-01',
      advertiserName: 'Elena "VIP" Studio',
      businessIdentifier: 'BIZ-MA-10',
      email: 'elena@example.com',
      mobileNumber: '617-555-0122',
      age: 27,
      primaryState: 'MA',
      primaryCity: 'Boston',
      targetZip: '02116',
      tokenBalance: 1250,
      notes: 'VIP; verified onboarding',
    });
  });

  it('supports tab-separated spreadsheet pastes and auto-fills omitted columns when enabled', () => {
    const tsv = ['Name\tEmail\tCity', 'Maya Lin\tmaya.lin@example.com\tMiami'].join('\n');
    const res = parseAccountsCsv(tsv, { fillMissingDefaults: true });
    expect(res.errors).toEqual([]);
    expect(res.warnings?.length).toBeGreaterThan(0);
    expect(res.validRows).toHaveLength(1);
    expect(res.validRows[0].email).toBe('maya.lin@example.com');
    expect(res.validRows[0].advertiserName).toBe('Maya Lin');
    expect(res.validRows[0].primaryState).toBe('FL');
    expect(res.validRows[0].primaryCity).toBe('Miami');
    expect(res.validRows[0].targetZip).toMatch(/^\d{5}$/);
    expect(res.validRows[0].accountCode).toMatch(/^[a-zA-Z0-9_-]{3,40}$/);
  });

  it('rejects omitted required columns in strict mode', () => {
    const csv = 'email\nuser@example.com';
    const res = parseAccountsCsv(csv, { fillMissingDefaults: false });
    expect(res.validRows).toHaveLength(0);
    expect(res.errors.length).toBeGreaterThan(0);
  });

  it('blocks prohibited credential columns even with spaces or underscores', () => {
    const csv = 'accountCode,email,Plaintext_Password\nMP-100,a@example.com,secret123';
    const res = parseAccountsCsv(csv);
    expect(res.validRows).toHaveLength(0);
    expect(res.errors[0]).toMatch(/Prohibited credential column/i);
  });

  it('reports invalid rows while keeping valid rows in the same batch', () => {
    const csv = [
      'email,age,mobileNumber',
      'valid@example.com,25,+14155550101',
      'not-an-email,25,+14155550102',
      'underage@example.com,16,+14155550103',
    ].join('\n');
    const res = parseAccountsCsv(csv);
    expect(res.validRows).toHaveLength(1);
    expect(res.validRows[0].email).toBe('valid@example.com');
    expect(res.errors).toHaveLength(2);
  });

  it('enforces 20 MB upload limits for CSV files and profile images', () => {
    expect(MAX_CSV_FILE_BYTES).toBe(20 * 1024 * 1024);
    expect(MAX_INPUT_FILE_BYTES).toBe(20 * 1024 * 1024);
  });

  it('resolves target environments for dual-environment default imports and single-environment overrides', () => {
    expect(getTargetEnvironments('both')).toEqual(['production', 'demo_sandbox']);
    expect(getTargetEnvironments('both', 'production')).toEqual(['production', 'demo_sandbox']);
    expect(getTargetEnvironments('production')).toEqual(['production']);
    expect(getTargetEnvironments('production', 'demo_sandbox')).toEqual(['demo_sandbox']);
    expect(getTargetEnvironments('demo_sandbox')).toEqual(['demo_sandbox']);
  });

  it('parses headerless email lists and multi-column headerless rows when auto-filling defaults', () => {
    const raw = [
      'alice@example.com',
      'bob@example.com,Bob Smith,212.555.0199,Miami,FL,33131',
    ].join('\n');
    const res = parseAccountsCsv(raw, { fillMissingDefaults: true });
    expect(res.errors).toEqual([]);
    expect(res.validRows).toHaveLength(2);
    expect(res.validRows[0].email).toBe('alice@example.com');
    expect(res.validRows[1]).toMatchObject({
      email: 'bob@example.com',
      advertiserName: 'Bob Smith',
      mobileNumber: '212-555-0199',
      primaryCity: 'Miami',
      primaryState: 'FL',
      targetZip: '33131',
    });
  });

  it('supports pipe-delimited rows, sanitizes messy account codes in default mode, and normalizes dotted phone numbers', () => {
    const pipeCsv = [
      'accountCode|email|mobileNumber|city|state',
      'VIP Studio #04!|studio.four@example.com|212.555.0148|New York City|NY',
    ].join('\n');
    const res = parseAccountsCsv(pipeCsv, { fillMissingDefaults: true });
    expect(res.errors).toEqual([]);
    expect(res.detectedDelimiter).toBe('|');
    expect(res.validRows).toHaveLength(1);
    expect(res.validRows[0].accountCode).toMatch(/^[a-zA-Z0-9_-]{3,40}$/);
    expect(res.validRows[0].mobileNumber).toBe('212-555-0148');

    const strict = parseAccountsCsv(pipeCsv, { fillMissingDefaults: false });
    expect(strict.validRows).toHaveLength(0);
    expect(strict.errors.length).toBeGreaterThan(0);
  });

  it('auto-detects email columns under custom/unrecognized headers, Google Contacts headers, and angle-bracket values', () => {
    const customHeaderCsv = [
      'Login,Full Name,City,State',
      '"Maya <maya.ops@gmail.com>",Maya Ops,Austin,TX',
      'mailto:liam@example.com,Liam Studio,Miami,FL',
    ].join('\n');
    const res1 = parseAccountsCsv(customHeaderCsv, { fillMissingDefaults: true });
    expect(res1.errors).toEqual([]);
    expect(res1.validRows).toHaveLength(2);
    expect(res1.validRows[0]).toMatchObject({ email: 'maya.ops@gmail.com', primaryCity: 'Austin', primaryState: 'TX' });
    expect(res1.validRows[1]).toMatchObject({ email: 'liam@example.com', primaryCity: 'Miami', primaryState: 'FL' });

    const googleContactsCsv = [
      'Name,E-mail 1 - Value,Phone 1 - Value',
      'Chloe Hart,chloe.hart@gmail.com,+1 305 555 0188',
    ].join('\n');
    const res2 = parseAccountsCsv(googleContactsCsv, { fillMissingDefaults: true });
    expect(res2.errors).toEqual([]);
    expect(res2.validRows).toHaveLength(1);
    expect(res2.validRows[0]).toMatchObject({
      advertiserName: 'Chloe Hart',
      email: 'chloe.hart@gmail.com',
      mobileNumber: '+1 305 555 0188',
    });
  });

  it('handles Excel sep= directive lines and report title preamble rows above headers', () => {
    const excelCsv = [
      'sep=;',
      'Advertiser Accounts Export 2026',
      'Account Name;Primary E-mail;City;State',
      'Nova Studio;nova@example.com;Chicago;IL',
    ].join('\r\n');
    const res = parseAccountsCsv(excelCsv, { fillMissingDefaults: true });
    expect(res.errors).toEqual([]);
    expect(res.detectedDelimiter).toBe(';');
    expect(res.validRows).toHaveLength(1);
    expect(res.validRows[0]).toMatchObject({
      advertiserName: 'Nova Studio',
      email: 'nova@example.com',
      primaryCity: 'Chicago',
      primaryState: 'IL',
    });
  });

  it('reports detected headers when no email exists and supports optional placeholder email generation', () => {
    const noEmailCsv = [
      'Advertiser,Phone,City,State',
      'Sienna Luxe,305-555-0192,Miami,FL',
    ].join('\n');
    const missing = parseAccountsCsv(noEmailCsv, { fillMissingDefaults: true });
    expect(missing.validRows).toHaveLength(0);
    expect(missing.missingEmailColumn).toBe(true);
    expect(missing.detectedRawHeaders).toEqual(['Advertiser', 'Phone', 'City', 'State']);
    expect(missing.errors[0]).toContain('"Advertiser"');

    const generated = parseAccountsCsv(noEmailCsv, {
      fillMissingDefaults: true,
      allowGeneratedEmail: true,
    });
    expect(generated.errors).toEqual([]);
    expect(generated.validRows).toHaveLength(1);
    expect(generated.validRows[0].email).toMatch(/@placeholder\.megamanager\.local$/);
    expect(generated.validRows[0].advertiserName).toBe('Sienna Luxe');
  });
});

import {
  allocateUniqueProxyAssignment,
  findProxyOrIpConflict,
  validateClientIpAddress,
} from '../src/lib/ipValidation.ts';
import { revealSecret, sealSecret } from '../src/server/credentialVault.ts';
import {
  evaluateIpAccess,
  evaluateUsResidencyFromIp,
  getTrustedClientIp,
  normalizeIpAddress,
  revokeServerIpEntry,
  syncAllowlistEntriesFromClient,
  upsertServerIpEntry,
  validateIpAddress,
} from '../src/server/ipAuthService.ts';
import {
  checkAndConsumeTokenRateLimit,
  clearTokenSecurityStateForTests,
  generateInternalToken,
  isServerTokenHashRevoked,
  revokeServerTokenHash,
  verifyInternalTokenWithPolicy,
} from '../src/server/services.ts';

describe('AES-256-GCM Credential Vault & Server IP Authorization', () => {
  it('seals and reveals passwords with aes-256-gcm and rejects tampered auth tags', () => {
    const sealed = sealSecret('MegaSecret#2026!');
    expect(sealed.algorithm).toBe('aes-256-gcm');
    expect(sealed.ciphertext).not.toContain('MegaSecret');
    expect(revealSecret(sealed)).toBe('MegaSecret#2026!');

    expect(() =>
      revealSecret({
        ...sealed,
        authTag: Buffer.alloc(16, 0).toString('base64'),
      })
    ).toThrow(/Unable to decrypt/i);
  });

  it('validates IPv4 and IPv6 strictly, strips ::ffff:, and flags 192.100.10.1 for correction', () => {
    expect(normalizeIpAddress('::ffff:203.0.113.45')).toBe('203.0.113.45');
    expect(validateIpAddress('198.51.100.10')).toMatchObject({
      valid: true,
      normalized: '198.51.100.10',
      version: 'IPv4',
    });
    expect(validateIpAddress('2001:db8::1')).toMatchObject({
      valid: true,
      normalized: '2001:db8::1',
      version: 'IPv6',
    });

    // Reject invalid, broadcast, unspecified, and multicast addresses
    expect(validateIpAddress('999.999.1.1').valid).toBe(false);
    expect(validateIpAddress('0.0.0.0').valid).toBe(false);
    expect(validateIpAddress('255.255.255.255').valid).toBe(false);
    expect(validateIpAddress('224.0.0.1').valid).toBe(false);
    expect(validateIpAddress('::').valid).toBe(false);

    // Client-supplied invalid example 192.100.10.1 must be flagged unless confirmed
    const serverSuspect = validateIpAddress('192.100.10.1');
    expect(serverSuspect.valid).toBe(false);
    expect(serverSuspect.warning).toContain('192.168.10.1');

    const clientSuspect = validateClientIpAddress('192.100.10.1');
    expect(clientSuspect.valid).toBe(false);
    expect(clientSuspect.isSuspectMistypedExample).toBe(true);
    expect(clientSuspect.suggestedCorrection).toBe('192.168.10.1');

    expect(validateClientIpAddress('192.168.10.1')).toMatchObject({
      valid: true,
      normalized: '192.168.10.1',
      version: 'IPv4',
    });
    expect(validateClientIpAddress('192.100.10.1', { allowSuspectOverride: true }).valid).toBe(true);
    expect(validateClientIpAddress('2001:db8:85a3::8a2e:370:7334')).toMatchObject({
      valid: true,
      version: 'IPv6',
    });
  });

  it('tracks proxy references, Gmail/Mega associations, allowlisted logins, and revocation', () => {
    syncAllowlistEntriesFromClient([]);
    expect(() =>
      upsertServerIpEntry(
        {
          ipAddress: '192.100.10.1',
          proxyLabel: 'Flagged Proxy',
          proxyReference: '5954',
        },
        'hpokenya@gmail.com'
      )
    ).toThrow(/192\.168\.10\.1/);

    const added = upsertServerIpEntry(
      {
        ipAddress: '192.168.10.1',
        proxyLabel: 'Test Office Static IP',
        proxyReference: '5954',
        associatedGmailId: 'gmail-1',
        associatedGmailEmail: 'ops@gmail.com',
        associatedAccountId: 'acct-1',
        associatedAccountLabel: 'MP-PROD-201',
        connectionStatus: 'ONLINE',
        status: 'ACTIVE',
        enforceLoginRestriction: true,
      },
      'hpokenya@gmail.com'
    );
    expect(added.ipVersion).toBe('IPv4');
    expect(added.proxyReference).toBe('5954');
    expect(added.associatedGmailEmail).toBe('ops@gmail.com');
    expect(added.connectionStatus).toBe('ONLINE');

    const allowed = evaluateIpAccess({
      ipAddress: '192.168.10.1',
      ipVersion: 'IPv4',
      actorEmail: 'hpokenya@gmail.com',
      kind: 'LOGIN',
    });
    expect(allowed.allowed).toBe(true);
    expect(allowed.logEntry?.outcome).toBe('LOGIN_ALLOWED');
    expect(allowed.matchedEntry?.lastConnectionStatus).toBe('ALLOWED');

    const revoked = revokeServerIpEntry(added.id, 'hpokenya@gmail.com');
    expect(revoked?.status).toBe('REVOKED');

    const blocked = evaluateIpAccess({
      ipAddress: '192.168.10.1',
      ipVersion: 'IPv4',
      actorEmail: 'subscriber@gmail.com',
      kind: 'LOGIN',
    });
    expect(blocked.allowed).toBe(false);
    expect(blocked.logEntry?.outcome).toBe('LOGIN_REJECTED');

    syncAllowlistEntriesFromClient([]);
  });
});

describe('Token Management — Unlimited Validity, Scopes, Revocation, and Rate Limiting', () => {
  it('defaults to Never Expires tokens while supporting explicit day limits and custom future dates without breaking verification', () => {
    clearTokenSecurityStateForTests();

    const defaultToken = generateInternalToken();
    expect(defaultToken.expirationType).toBe('NEVER_EXPIRES');
    expect(defaultToken.neverExpires).toBe(true);
    expect(defaultToken.validityDays).toBeNull();
    expect(defaultToken.expiresAt).toBe('NEVER_EXPIRES');
    expect(defaultToken.plaintextTokenOnce).toMatch(/^mm_int_[0-9a-f]{48}$/);

    const explicitNinetyDays = generateInternalToken(90);
    expect(explicitNinetyDays.expirationType).toBe('DAYS');
    expect(explicitNinetyDays.neverExpires).toBe(false);
    expect(explicitNinetyDays.validityDays).toBe(90);

    const unlimited = generateInternalToken({
      expirationType: 'NEVER_EXPIRES',
      neverExpires: true,
      scopes: ['accounts:read', 'workflows:run'],
      rateLimitPerMin: 5,
    });
    expect(unlimited.expirationType).toBe('NEVER_EXPIRES');
    expect(unlimited.neverExpires).toBe(true);
    expect(unlimited.validityDays).toBeNull();
    expect(unlimited.expiresAt).toBe('NEVER_EXPIRES');
    expect(unlimited.rateLimitPerMin).toBe(5);

    const verified = verifyInternalTokenWithPolicy({
      candidate: unlimited.plaintextTokenOnce,
      expectedHash: unlimited.tokenHash,
      status: 'ACTIVE',
      expiresAt: unlimited.expiresAt,
      neverExpires: unlimited.neverExpires,
      scopes: unlimited.scopes,
      requiredScope: 'workflows:run',
      rateLimitPerMin: unlimited.rateLimitPerMin,
      bucketKey: 'test-unlimited-ok',
    });
    expect(verified.valid).toBe(true);
    expect(verified.outcome).toBe('ALLOWED');
    expect(verified.neverExpires).toBe(true);
    expect(verified.scopeAuthorized).toBe(true);

    // Reject missing scope even on valid Never Expires token
    const missingScope = verifyInternalTokenWithPolicy({
      candidate: unlimited.plaintextTokenOnce,
      expectedHash: unlimited.tokenHash,
      status: 'ACTIVE',
      expiresAt: unlimited.expiresAt,
      neverExpires: unlimited.neverExpires,
      scopes: unlimited.scopes,
      requiredScope: 'ip:audit',
      rateLimitPerMin: unlimited.rateLimitPerMin,
      bucketKey: 'test-unlimited-scope',
    });
    expect(missingScope.valid).toBe(false);
    expect(missingScope.outcome).toBe('REJECTED');
    expect(missingScope.scopeAuthorized).toBe(false);

    // Reject past custom expiration dates
    expect(() =>
      generateInternalToken({
        expirationType: 'CUSTOM_DATE',
        customExpiresAt: '2020-01-01',
      })
    ).toThrow(/in the future/i);

    clearTokenSecurityStateForTests();
  });

  it('enforces immediate server revocation and sliding-window API rate limits on Never Expires tokens', () => {
    clearTokenSecurityStateForTests();
    const unlimited = generateInternalToken({
      neverExpires: true,
      expirationType: 'NEVER_EXPIRES',
      scopes: ['accounts:read'],
      rateLimitPerMin: 2,
    });

    // Consume rate limit quota (limit = 2)
    expect(checkAndConsumeTokenRateLimit('bucket-rl', 2, 100000).allowed).toBe(true);
    expect(checkAndConsumeTokenRateLimit('bucket-rl', 2, 100500).allowed).toBe(true);
    const throttled = checkAndConsumeTokenRateLimit('bucket-rl', 2, 101000);
    expect(throttled.allowed).toBe(false);
    expect(throttled.retryAfterSeconds).toBeGreaterThan(0);

    // Verify policy throttling on token verification
    const first = verifyInternalTokenWithPolicy({
      candidate: unlimited.plaintextTokenOnce,
      expectedHash: unlimited.tokenHash,
      status: 'ACTIVE',
      expiresAt: 'NEVER_EXPIRES',
      neverExpires: true,
      scopes: unlimited.scopes,
      rateLimitPerMin: 1,
      bucketKey: 'verify-rl-bucket',
    });
    expect(first.valid).toBe(true);

    const second = verifyInternalTokenWithPolicy({
      candidate: unlimited.plaintextTokenOnce,
      expectedHash: unlimited.tokenHash,
      status: 'ACTIVE',
      expiresAt: 'NEVER_EXPIRES',
      neverExpires: true,
      scopes: unlimited.scopes,
      rateLimitPerMin: 1,
      bucketKey: 'verify-rl-bucket',
    });
    expect(second.valid).toBe(false);
    expect(second.outcome).toBe('RATE_LIMITED');

    // Immediate revocation blocks further use
    revokeServerTokenHash(unlimited.tokenHash);
    expect(isServerTokenHashRevoked(unlimited.tokenHash)).toBe(true);

    const afterRevoke = verifyInternalTokenWithPolicy({
      candidate: unlimited.plaintextTokenOnce,
      expectedHash: unlimited.tokenHash,
      status: 'ACTIVE',
      expiresAt: 'NEVER_EXPIRES',
      neverExpires: true,
      scopes: unlimited.scopes,
      rateLimitPerMin: 50,
      bucketKey: 'verify-revoke-bucket',
    });
    expect(afterRevoke.valid).toBe(false);
    expect(afterRevoke.outcome).toBe('REVOKED');

    clearTokenSecurityStateForTests();
  });
});

import { buildStarterWomenSeekMenAd } from '../src/lib/csvUtils.ts';
import {
  collectSecurityAlerts,
  isUrgentIpOutcome,
  isUrgentTokenOutcome,
} from '../src/lib/alertAudio.ts';
import {
  BULK_ONBOARDING_DAILY_LIMIT,
  clearBulkOnboardingQuotaForTests,
  consumeBulkOnboardingQuota,
  getBulkOnboardingQuotaStatus,
  prepareBulkOnboardingBatch,
} from '../src/server/services.ts';

describe('Bulk Authorized Onboarding (100/24h Quota) & WOMEN SEEK MEN Starter Ads', () => {
  it('enforces rolling 100 accounts per 24h limit and resets after 24 hours', () => {
    clearBulkOnboardingQuotaForTests();
    const baseMs = 1_780_000_000_000;
    expect(BULK_ONBOARDING_DAILY_LIMIT).toBe(100);

    const first = consumeBulkOnboardingQuota(60, baseMs);
    expect(first.allowed).toBe(true);
    expect(first.quota.usedLast24h).toBe(60);
    expect(first.quota.remainingToday).toBe(40);

    const overLimit = consumeBulkOnboardingQuota(41, baseMs + 1000);
    expect(overLimit.allowed).toBe(false);
    expect(overLimit.error).toMatch(/100 accounts per 24h/i);

    const exactRemaining = consumeBulkOnboardingQuota(40, baseMs + 2000);
    expect(exactRemaining.allowed).toBe(true);
    expect(exactRemaining.quota.remainingToday).toBe(0);

    // 24h + 1ms later, quota is replenished
    const afterDay = getBulkOnboardingQuotaStatus(baseMs + 24 * 60 * 60 * 1000 + 5000);
    expect(afterDay.usedLast24h).toBe(0);
    expect(afterDay.remainingToday).toBe(100);

    clearBulkOnboardingQuotaForTests();
  });

  it('prepares bulk onboarding items with NEVER_EXPIRES SHA-256 profile tokens and WOMEN SEEK MEN ads while rejecting invalid IPs', () => {
    clearBulkOnboardingQuotaForTests();
    const nowMs = 1_780_000_000_000;

    const result = prepareBulkOnboardingBatch(
      [
        {
          accountCode: 'MP-BULK-001',
          advertiserName: 'Aria Studio',
          email: 'aria.bulk@gmail.com',
          primaryState: 'NY',
          primaryCity: 'New York City',
          targetZip: '10019',
          ipAddress: '198.51.100.14',
          proxyReference: '5954',
        },
        {
          accountCode: 'MP-BULK-BADIP',
          advertiserName: 'Invalid IP Studio',
          email: 'badip@gmail.com',
          primaryState: 'FL',
          primaryCity: 'Miami',
          targetZip: '33131',
          ipAddress: '192.100.10.1',
          proxyReference: '5954',
        },
      ],
      { nowMs }
    );

    expect(result.ok).toBe(true);
    expect(result.accepted).toHaveLength(1);
    expect(result.rejected).toHaveLength(1);
    expect(result.rejected[0].reason).toMatch(/192\.168\.10\.1/);

    const item = result.accepted[0];
    expect(item.profileToken.expirationType).toBe('NEVER_EXPIRES');
    expect(item.profileToken.neverExpires).toBe(true);
    expect(item.profileToken.plaintextTokenOnce).toMatch(/^mm_int_/);
    expect(item.starterAdDraft.category).toBe('WOMEN SEEK MEN');
    expect(result.quota.usedLast24h).toBe(1);

    const starter = buildStarterWomenSeekMenAd({
      accountId: 'acct-xyz',
      accountCode: 'MP-BULK-001',
      advertiserName: 'Aria Studio',
      primaryCity: 'New York City',
      primaryState: 'NY',
      targetZip: '10019',
      environment: 'production',
    });
    expect(starter.category).toBe('WOMEN SEEK MEN');
    expect(starter.accountId).toBe('acct-xyz');
    expect(starter.status).toBe('MANUAL_PUBLISH_REQUIRED');

    clearBulkOnboardingQuotaForTests();
  });
});

describe('Security & IP Enforcement Alert Collector', () => {
  it('identifies urgent IP/token outcomes and collects deduplicated alerts', () => {
    expect(isUrgentIpOutcome('LOGIN_REJECTED')).toBe(true);
    expect(isUrgentIpOutcome('RESOURCE_BLOCKED')).toBe(true);
    expect(isUrgentIpOutcome('IP_REVOKED')).toBe(true);
    expect(isUrgentIpOutcome('LOGIN_ALLOWED')).toBe(false);

    expect(isUrgentTokenOutcome('REVOKED')).toBe(true);
    expect(isUrgentTokenOutcome('RATE_LIMITED')).toBe(true);
    expect(isUrgentTokenOutcome('ALLOWED')).toBe(false);

    const alerts = collectSecurityAlerts({
      ipLogs: [
        {
          id: '1',
          ownerId: 'u1',
          ipAddress: '203.0.113.99',
          ipVersion: 'IPv4',
          actorEmail: 'unknown@example.com',
          outcome: 'LOGIN_REJECTED',
          reason: 'IP not on allowlist',
          recordedAt: '2026-12-09T01:00:00.000Z',
        },
        {
          id: '2',
          ownerId: 'u1',
          ipAddress: '198.51.100.14',
          ipVersion: 'IPv4',
          actorEmail: 'hpokenya@gmail.com',
          outcome: 'LOGIN_ALLOWED',
          reason: 'Allowed session',
          recordedAt: '2026-12-09T01:01:00.000Z',
        },
      ],
      tokenUsageLogs: [
        {
          id: 't1',
          ownerId: 'u1',
          tokenId: 'tok-1',
          tokenLabel: 'API Token 1',
          action: 'VERIFY_TOKEN',
          outcome: 'RATE_LIMITED',
          actorEmail: 'hpokenya@gmail.com',
          details: 'Exceeded 60 req/min',
          recordedAt: '2026-12-09T01:02:00.000Z',
        },
      ],
      notifications: [
        {
          id: 'n1',
          ownerId: 'u1',
          title: 'Urgent Block',
          message: 'Blocked unauthorized probe',
          severity: 'error',
          read: false,
          createdAt: '2026-12-09T01:03:00.000Z',
        },
      ],
      urgentOnly: true,
    });

    expect(alerts).toHaveLength(3);
    expect(alerts.map((a) => a.outcome)).toEqual(['ERROR', 'RATE_LIMITED', 'LOGIN_REJECTED']);
  });
});

describe('US Residents Only Geo-IP, Cloud Proxy Hop Detection, Unique Proxies & Dashboard Import', () => {
  it('blocks non-US IPs/edge headers and permits US IPs and local preview hosts', () => {
    const ukRes = evaluateUsResidencyFromIp('212.58.244.22');
    expect(ukRes.isUsResident).toBe(false);
    expect(ukRes.countryCode).toBe('GB');

    const deRes = evaluateUsResidencyFromIp('88.198.24.108');
    expect(deRes.isUsResident).toBe(false);
    expect(deRes.countryCode).toBe('DE');

    const headerBlocked = evaluateUsResidencyFromIp('8.8.8.8', { 'cf-ipcountry': 'CA' });
    expect(headerBlocked.isUsResident).toBe(false);
    expect(headerBlocked.countryCode).toBe('CA');

    const usRes = evaluateUsResidencyFromIp('8.8.8.8');
    expect(usRes.isUsResident).toBe(true);
    expect(usRes.countryCode).toBe('US');

    // Localhost & container link-local hops remain permitted when no non-US header exists
    const linkLocal = evaluateUsResidencyFromIp('169.254.169.126');
    expect(linkLocal.isUsResident).toBe(true);

    const linkLocalNonUsHeader = evaluateUsResidencyFromIp('169.254.169.126', {
      'x-appengine-country': 'FR',
    });
    expect(linkLocalNonUsHeader.isUsResident).toBe(false);
    expect(linkLocalNonUsHeader.countryCode).toBe('FR');

    // Authorized Admin & Developer bypasses non-US Geo-IP and allowlist restrictions
    const adminBypass = evaluateIpAccess({
      ipAddress: '212.58.244.22',
      ipVersion: 'IPv4',
      actorEmail: 'hpokenya@gmail.com',
      kind: 'LOGIN',
      isAdmin: true,
    });
    expect(adminBypass.allowed).toBe(true);
  });

  it('extracts public client IP ahead of 169.254.169.126 container proxy hops', () => {
    const reqLike = {
      headers: {
        'x-forwarded-for': '8.8.8.8, 169.254.169.126',
      },
      ip: '169.254.169.126',
      socket: { remoteAddress: '169.254.169.126' },
    } as unknown as Parameters<typeof getTrustedClientIp>[0];

    const resolved = getTrustedClientIp(reqLike);
    expect(resolved.ipAddress).toBe('8.8.8.8');
    expect(resolved.ipVersion).toBe('IPv4');
    expect(resolved.isContainerProxyFallback).toBe(false);
  });

  it('enforces unique proxy IP and proxy reference per email/account', () => {
    syncAllowlistEntriesFromClient([]);
    upsertServerIpEntry(
      {
        ipAddress: '198.51.100.70',
        proxyLabel: 'Account A Proxy',
        proxyReference: '7001',
        associatedAccountId: 'acct-a',
        associatedGmailEmail: 'alpha@gmail.com',
      },
      'hpokenya@gmail.com'
    );

    // Reject assigning the same IP to a different email/account
    expect(() =>
      upsertServerIpEntry(
        {
          ipAddress: '198.51.100.70',
          proxyLabel: 'Account B Proxy',
          proxyReference: '7002',
          associatedAccountId: 'acct-b',
          associatedGmailEmail: 'beta@gmail.com',
        },
        'hpokenya@gmail.com'
      )
    ).toThrow(/already assigned.*unique proxy/i);

    // Reject reusing the same proxyReference for a different email/account
    expect(() =>
      upsertServerIpEntry(
        {
          ipAddress: '198.51.100.71',
          proxyLabel: 'Account B Proxy',
          proxyReference: '7001',
          associatedAccountId: 'acct-b',
          associatedGmailEmail: 'beta@gmail.com',
        },
        'hpokenya@gmail.com'
      )
    ).toThrow(/Proxy #7001/i);

    const auto = allocateUniqueProxyAssignment({
      existingIps: ['198.51.100.10'],
      existingProxyRefs: ['5954'],
      seedIndex: 0,
    });
    expect(auto.ipAddress).not.toBe('198.51.100.10');
    expect(auto.proxyReference).not.toBe('5954');

    const conflict = findProxyOrIpConflict({
      ipAddress: '198.51.100.70',
      proxyReference: '7005',
      currentAccountId: 'acct-b',
      currentEmail: 'beta@gmail.com',
      existingAccounts: [
        {
          id: 'acct-a',
          accountCode: 'MP-A',
          advertiserName: 'Alpha',
          email: 'alpha@gmail.com',
          assignedIpAddress: '198.51.100.70',
          proxyReference: '7001',
        },
      ],
      existingIps: [],
    });
    expect(conflict.conflict).toBe(true);
    syncAllowlistEntriesFromClient([]);
  });

  it('parses Dashboard import accounts including email & password sets and unique proxy fields', () => {
    const parsed = parseDashboardImportRows(TEST_DASHBOARD_SAMPLE_CSV);
    expect(parsed.errors).toEqual([]);
    expect(parsed.validRows).toHaveLength(2);
    expect(parsed.validRows[0]).toMatchObject({
      gmailEmail: 'amber.lane.ny@gmail.com',
      gmailPassword: 'VaultPass!2026',
      usMailEmail: 'amber.lane.ny@usmail.com',
      usMailPassword: 'UsMailPass!2026',
      assignedIpAddress: '198.51.100.41',
      proxyReference: '5954',
    });
    expect(parsed.validRows[1].assignedIpAddress).not.toBe(parsed.validRows[0].assignedIpAddress);
    expect(parsed.validRows[1].proxyReference).not.toBe(parsed.validRows[0].proxyReference);
  });

  it('captures optional Account / MegaPersonals password on Dashboard CSV import', () => {
    const csv = [
      'accountCode,advertiserName,gmailEmail,gmailPassword,megaPassword,usMailEmail,usMailPassword,assignedIpAddress,proxyReference,primaryState,primaryCity,targetZip',
      'MP-PWD-01,Nova Studio,nova.ny@gmail.com,GmPass!1,MegaVault!99,nova.ny@usmail.com,UsPass!2,198.51.100.88,5988,NY,New York City,10019',
    ].join('\n');
    const parsed = parseDashboardImportRows(csv);
    expect(parsed.errors).toEqual([]);
    expect(parsed.validRows).toHaveLength(1);
    expect(parsed.validRows[0].megaPassword).toBe('MegaVault!99');
  });
});

describe('US Proxy Location & Regional Residency Map', () => {
  it('covers all 50 US states + DC with unique cartogram tile coordinates across all 4 Census regions', () => {
    expect(US_STATE_TILE_GRID).toHaveLength(51);
    const coords = new Set(US_STATE_TILE_GRID.map((t) => `${t.row}:${t.col}`));
    expect(coords.size).toBe(51);
    const regionsPresent = new Set(US_STATE_TILE_GRID.map((t) => t.region));
    for (const region of US_CENSUS_REGIONS) {
      expect(regionsPresent.has(region)).toBe(true);
    }
  });

  it('maps proxy IPs to US regions/states via linked accounts & labels and summarizes regional residency', () => {
    const accounts: AdvertiserAccount[] = [
      {
        id: 'acct-fl',
        ownerId: 'uid-1',
        accountCode: 'MP-FL-1',
        advertiserName: 'Miami Studio',
        businessIdentifier: 'BIZ-FL-1',
        email: 'miami@gmail.com',
        status: 'ACTIVE',
        verificationStatus: 'VERIFIED_MANUAL',
        availabilityStatus: 'AVAILABLE',
        primaryState: 'FL',
        primaryCity: 'Miami',
        targetZip: '33131',
        environment: 'production',
        notes: '',
        createdAt: '',
        updatedAt: '',
      },
      {
        id: 'acct-wa',
        ownerId: 'uid-1',
        accountCode: 'MP-WA-1',
        advertiserName: 'Seattle Studio',
        businessIdentifier: 'BIZ-WA-1',
        email: 'seattle@gmail.com',
        status: 'ACTIVE',
        verificationStatus: 'VERIFIED_MANUAL',
        availabilityStatus: 'AVAILABLE',
        primaryState: 'WA',
        primaryCity: 'Seattle',
        targetZip: '98101',
        environment: 'production',
        notes: '',
        createdAt: '',
        updatedAt: '',
      },
    ];

    const ips: AuthorizedIpRecord[] = [
      {
        id: 'ip-1',
        ownerId: 'uid-1',
        ipAddress: '198.51.100.11',
        ipVersion: 'IPv4',
        proxyLabel: 'Florida Dedicated',
        proxyReference: '6001',
        associatedAccountId: 'acct-fl',
        status: 'ACTIVE',
        enforceLoginRestriction: true,
        createdAt: '',
        updatedAt: '',
      },
      {
        id: 'ip-2',
        ownerId: 'uid-1',
        ipAddress: '198.51.100.12',
        ipVersion: 'IPv4',
        proxyLabel: 'Chicago IL Proxy',
        proxyReference: '6002',
        status: 'REVOKED',
        enforceLoginRestriction: true,
        createdAt: '',
        updatedAt: '',
      },
      {
        id: 'ip-3',
        ownerId: 'uid-1',
        ipAddress: '198.51.100.13',
        ipVersion: 'IPv4',
        proxyLabel: 'Northwest Hub',
        proxyReference: '6003',
        associatedAccountId: 'acct-wa',
        status: 'ACTIVE',
        enforceLoginRestriction: true,
        createdAt: '',
        updatedAt: '',
      },
    ];

    const nodes = buildProxyMapNodes(ips, accounts, { clientCountryCode: 'US' });
    expect(nodes).toHaveLength(3);
    expect(nodes[0]).toMatchObject({ stateCode: 'FL', city: 'Miami', region: 'South', residencyStatus: 'US_RESIDENT_VERIFIED' });
    expect(nodes[1]).toMatchObject({ stateCode: 'IL', city: 'Chicago', region: 'Midwest' });
    expect(nodes[2]).toMatchObject({ stateCode: 'WA', city: 'Seattle', region: 'West' });

    const regions = summarizeRegionalResidency(nodes, 'US');
    const south = regions.find((r) => r.region === 'South')!;
    const midwest = regions.find((r) => r.region === 'Midwest')!;
    const northeast = regions.find((r) => r.region === 'Northeast')!;
    expect(south.activeProxies).toBe(1);
    expect(south.residencyStatus).toBe('US_RESIDENT_VERIFIED');
    expect(midwest.revokedOrBlocked).toBe(1);
    expect(northeast.residencyStatus).toBe('NO_PROXIES');

    const nonUsNodes = buildProxyMapNodes(ips, accounts, { clientCountryCode: 'GB' });
    const nonUsRegions = summarizeRegionalResidency(nonUsNodes, 'GB');
    expect(nonUsRegions.find((r) => r.region === 'South')?.residencyStatus).toBe('NON_US_RESTRICTED');
  });

  it('strips ports and brackets from forwarded IPv4/IPv6 headers in normalizeIpAddress and getTrustedClientIp', () => {
    expect(normalizeIpAddress('203.0.113.10:54321')).toBe('203.0.113.10');
    expect(normalizeIpAddress('"198.51.100.77:443"')).toBe('198.51.100.77');
    expect(normalizeIpAddress('[2001:db8::42]:8443')).toBe('2001:db8::42');
    expect(normalizeIpAddress('[2001:db8::42]')).toBe('2001:db8::42');
    expect(normalizeIpAddress('::ffff:198.51.100.9:9000')).toBe('198.51.100.9');

    const reqWithPort = {
      headers: {
        'x-forwarded-for': '8.8.4.4:61234, 169.254.169.126',
      },
      ip: '169.254.169.126',
      socket: { remoteAddress: '169.254.169.126' },
    } as unknown as Parameters<typeof getTrustedClientIp>[0];

    const resolved = getTrustedClientIp(reqWithPort);
    expect(resolved.ipAddress).toBe('8.8.4.4');
    expect(resolved.ipVersion).toBe('IPv4');
    expect(resolved.isContainerProxyFallback).toBe(false);
  });
});

describe('API Backend Unavailable Fallback & WebCrypto Credential Vault', () => {
  it('classifies HTTP 403 HTML and GitHub Pages API errors as BackendUnavailableError without masking JSON errors', () => {
    const html403 = new BackendUnavailableError('The Express API endpoint returned an HTML page instead of JSON (HTTP 403).', {
      status: 403,
      isHtmlResponse: true,
    });
    expect(isBackendUnavailableError(html403)).toBe(true);
    expect(
      isBackendUnavailableError(
        new Error(
          'The API returned an HTML page instead of JSON (HTTP 403). The Express API is not configured for this GitHub Pages site.'
        )
      )
    ).toBe(true);
    expect(isBackendUnavailableError(new Error('Failed to fetch'))).toBe(true);
    expect(isBackendUnavailableError(new Error('IP address is blocked by allowlist policy.'))).toBe(false);
    expect(isBackendUnavailableError(new Error('Invalid IPv4 octet "999".'))).toBe(false);
  });

  it('seals and reveals passwords via WebCrypto AES-256-GCM fallback and generates NEVER_EXPIRES SHA-256 tokens', async () => {
    const sealed = await sealWithBrowserVault('test-admin-uid', 'VaultSecret!2026');
    expect(sealed.algorithm).toBe('aes-256-gcm');
    expect(sealed.keyVersion).toBe(BROWSER_VAULT_KEY_VERSION);
    expect(isBrowserVaultKeyVersion(sealed.keyVersion)).toBe(true);
    expect(sealed.ciphertext.length).toBeGreaterThanOrEqual(8);
    expect(sealed.iv.length).toBeGreaterThanOrEqual(12);
    expect(sealed.authTag.length).toBeGreaterThanOrEqual(12);
    expect(sealed.ciphertext).not.toContain('VaultSecret!2026');

    const revealed = await revealWithBrowserVault('test-admin-uid', sealed);
    expect(revealed).toBe('VaultSecret!2026');

    const tok = await generateClientProfileToken();
    expect(tok.plaintextTokenOnce).toMatch(/^mm_live_/);
    expect(tok.tokenPrefix).toBe(tok.plaintextTokenOnce.slice(0, 14));
    expect(tok.tokenHash).toMatch(/^[0-9a-f]{64}$/);
    expect(tok.expirationType).toBe('NEVER_EXPIRES');
    expect(tok.neverExpires).toBe(true);
    expect(tok.validityDays).toBeNull();
  });
});

describe('Admin Username / Password Authentication & First-Run Setup', () => {
  it('supports atomic first-run claim, scrypt verification, token revocation, and env override', () => {
    const prevEnvPass = process.env.ADMIN_PASSWORD;
    const prevEnvUser = process.env.ADMIN_USERNAME;
    delete process.env.ADMIN_PASSWORD;
    delete process.env.ADMIN_USERNAME;
    clearAdminAuthStateForTests();

    try {
      expect(getAdminAuthStatus()).toMatchObject({
        configured: false,
        needsSetup: true,
        envConfigured: false,
        username: 'admin',
      });

      const claimed = claimFirstRunAdminAccount({
        username: ' admin ',
        password: 'TestSetupPass!2026',
      });
      expect(claimed.claims.username).toBe('admin');
      expect(claimed.claims.role).toBe('super_admin');
      expect(claimed.status.needsSetup).toBe(false);
      expect(verifyAdminSessionToken(claimed.token)?.username).toBe('admin');

      expect(() =>
        claimFirstRunAdminAccount({ username: 'admin', password: 'AnotherPass!2026' })
      ).toThrow(/already been configured/i);

      const loginOk = authenticateAdminPassword({
        username: ' admin ',
        password: 'TestSetupPass!2026',
      });
      expect(verifyAdminSessionToken(loginOk.token)?.role).toBe('super_admin');

      expect(() =>
        authenticateAdminPassword({ username: 'admin', password: 'WrongPassword!' })
      ).toThrow(/Invalid admin username or password/i);

      expect(revokeAdminSessionToken(loginOk.token)).toBe(true);
      expect(verifyAdminSessionToken(loginOk.token)).toBeNull();

      const rotated = rotateAdminPassword({
        currentPassword: 'TestSetupPass!2026',
        newUsername: 'admin',
        newPassword: 'RotatedPass!2026',
      });
      expect(rotated.username).toBe('admin');
      expect(() =>
        authenticateAdminPassword({ username: 'admin', password: 'TestSetupPass!2026' })
      ).toThrow();
      expect(
        verifyAdminSessionToken(
          authenticateAdminPassword({ username: 'admin', password: 'RotatedPass!2026' }).token
        )?.username
      ).toBe('admin');

      process.env.ADMIN_USERNAME = 'admin';
      process.env.ADMIN_PASSWORD = 'EnvOverridePass!2026';
      expect(getAdminAuthStatus()).toMatchObject({
        configured: true,
        needsSetup: false,
        envConfigured: true,
      });
      expect(() =>
        authenticateAdminPassword({ username: 'admin', password: 'RotatedPass!2026' })
      ).toThrow();
      const envSession = authenticateAdminPassword({
        username: 'admin',
        password: 'EnvOverridePass!2026',
      });
      expect(verifyAdminSessionToken(envSession.token)?.email).toBe('hpokenya@gmail.com');
    } finally {
      if (prevEnvPass === undefined) delete process.env.ADMIN_PASSWORD;
      else process.env.ADMIN_PASSWORD = prevEnvPass;
      if (prevEnvUser === undefined) delete process.env.ADMIN_USERNAME;
      else process.env.ADMIN_USERNAME = prevEnvUser;
      clearAdminAuthStateForTests();
    }
  });
});

describe('Manual Account US Sync & Non-US Google VPN Enforcement', () => {
  it('normalizeUsLocation maps omitted or non-US locations to valid US state/city/zip without throwing', () => {
    expect(normalizeUsLocation({ primaryState: '', primaryCity: '', targetZip: '' })).toMatchObject({
      stateCode: 'NY',
      city: 'New York City',
      zipCode: '10001',
      wasAutoNormalized: true,
    });

    expect(
      normalizeUsLocation({
        primaryState: 'UK',
        primaryCity: 'London',
        targetZip: 'SW1A 1AA',
        notes: 'United Kingdom',
      })
    ).toMatchObject({
      stateCode: 'NY',
      city: 'New York City',
      zipCode: '10001',
      wasAutoNormalized: true,
    });

    expect(
      normalizeUsLocation({
        primaryState: 'CA',
        primaryCity: 'Los Angeles',
        targetZip: '90028',
      })
    ).toMatchObject({
      stateCode: 'CA',
      city: 'Los Angeles',
      zipCode: '90028',
      wasAutoNormalized: false,
    });
  });

  it('normalizeManualAccountInput never rejects incomplete, mistyped, or colliding manual account inputs and syncs to US', () => {
    const existingAccount: AdvertiserAccount = {
      id: 'acct-existing',
      ownerId: 'admin-uid',
      accountCode: 'MP-USED-01',
      advertiserName: 'Existing Advertiser',
      businessIdentifier: 'BIZ-USED-01',
      email: 'existing.ops@gmail.com',
      gmailEmail: 'existing.ops@gmail.com',
      usMailEmail: 'existing.ops@usmail.com',
      primaryState: 'NY',
      primaryCity: 'New York City',
      targetZip: '10019',
      assignedIpAddress: '198.51.100.25',
      proxyReference: '7001',
      status: 'ACTIVE',
      verificationStatus: 'VERIFIED_MANUAL',
      availabilityStatus: 'AVAILABLE',
      tokenBalance: 40,
      environment: 'production',
    };

    const normalized = normalizeManualAccountInput({
      input: {
        advertiserName: 'A',
        gmailEmail: 'bad-email-without-domain',
        primaryState: 'KE',
        primaryCity: 'Nairobi',
        targetZip: '00100',
        assignedIpAddress: '192.100.10.1', // Mistyped IP should auto-repair cleanly without rejecting
        proxyReference: '7001', // Collides with existingAccount; should auto-allocate unique ref
        mobileNumber: 'abc',
        age: '15', // Invalid underage value should sanitize cleanly
      },
      existingAccounts: [existingAccount],
    });

    expect(normalized.accountCode).toMatch(/^[a-zA-Z0-9_-]{3,40}$/);
    expect(normalized.advertiserName.length).toBeGreaterThanOrEqual(2);
    expect(normalized.gmailEmail).toMatch(/@gmail\.com$/);
    expect(normalized.usMailEmail).toMatch(/@usmail\.com$/);
    expect(normalized.usLocation.stateCode).toBe('NY');
    expect(normalized.usLocation.city).toBe('New York City');
    expect(normalized.usLocation.zipCode).toMatch(/^\d{5}$/);
    expect(normalized.assignedIpAddress).not.toBe('192.100.10.1');
    expect(normalized.assignedIpAddress).not.toBe('198.51.100.25');
    expect(normalized.proxyReference).not.toBe('7001');
    expect(normalized.mobileNumber).toBe('');
    expect(normalized.age).toBeUndefined();
    expect(normalizeEmailAddress('raw handle!', 'usmail.com', 'acct')).toBe('rawhandle@usmail.com');
  });

  it('rejects non-US Google Sign-In unless on a US VPN while keeping Admin & Developer unrestricted', () => {
    syncAllowlistEntriesFromClient([]);

    // Non-US IP via edge header or GeoIP -> rejected with US VPN guidance
    const nonUsHeader = evaluateIpAccess({
      ipAddress: '212.58.244.22',
      ipVersion: 'IPv4',
      actorEmail: 'visitor@gmail.com',
      kind: 'LOGIN',
      headers: { 'cf-ipcountry': 'KE' },
      isAdmin: false,
    });
    expect(nonUsHeader.allowed).toBe(false);
    expect(nonUsHeader.code).toBe('US_RESIDENTS_ONLY');
    expect(nonUsHeader.reason).toMatch(/VPN/i);

    const nonUsGeoIp = evaluateUsResidencyFromIp('212.58.244.22');
    expect(nonUsGeoIp.isUsResident).toBe(false);
    expect(nonUsGeoIp.reason).toMatch(/VPN/i);

    // Non-admin user connected through a US VPN IP -> allowed
    const usVpnLogin = evaluateIpAccess({
      ipAddress: '8.8.8.8',
      ipVersion: 'IPv4',
      actorEmail: 'visitor@gmail.com',
      kind: 'LOGIN',
      headers: { 'cf-ipcountry': 'US' },
      isAdmin: false,
    });
    expect(usVpnLogin.allowed).toBe(true);
    expect(usVpnLogin.isUsResident).toBe(true);

    // Admin & Developer from non-US IP -> unrestricted
    const adminNonUsLogin = evaluateIpAccess({
      ipAddress: '212.58.244.22',
      ipVersion: 'IPv4',
      actorEmail: 'hpokenya@gmail.com',
      kind: 'LOGIN',
      headers: { 'cf-ipcountry': 'KE' },
      isAdmin: true,
      usCitizenConfirmed: false,
    });
    expect(adminNonUsLogin.allowed).toBe(true);

    // US Citizens Only gate rejects non-admin Google login when US citizenship is unconfirmed
    const unconfirmedCitizen = evaluateIpAccess({
      ipAddress: '8.8.8.8',
      ipVersion: 'IPv4',
      actorEmail: 'visitor@gmail.com',
      kind: 'LOGIN',
      headers: { 'cf-ipcountry': 'US' },
      isAdmin: false,
      usCitizenConfirmed: false,
    });
    expect(unconfirmedCitizen.allowed).toBe(false);
    expect(unconfirmedCitizen.code).toBe('US_RESIDENTS_ONLY');
    expect(unconfirmedCitizen.reason).toMatch(/US Citizens Only/i);
  });
});

import {
  buildDetectionLabel,
  clearIpIntelligenceCacheForTests,
  evaluateClientUsResidency,
  fetchGoogleOAuthUserInfo,
  parseIpApiIsResponse,
  parseProxyCheckResponse,
} from '../src/server/ipIntelligenceService.ts';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  addWorkspaceDoc,
  deleteWorkspaceDoc,
  getSavedAccountsSnapshot,
  getWorkspaceDoc,
  getWorkspaceSnapshot,
  mirrorSnapshotToWorkspace,
  purgeDemoRecordsInWorkspace,
} from '../src/server/adminWorkspaceStore.ts';

describe('Google OAuth Identity, IP Intelligence & Login Record Persistence', () => {
  it('parses ipapi.is and proxycheck.io VPN/proxy intelligence responses accurately', () => {
    const ipApiVpn = parseIpApiIsResponse(
      {
        ip: '198.51.100.44',
        is_vpn: true,
        is_proxy: false,
        is_tor: false,
        is_datacenter: true,
        location: {
          country_code: 'US',
          state: 'Virginia',
          city: 'Ashburn',
        },
        asn: {
          asn: 9009,
          org: 'M247 Europe SRL',
        },
        company: {
          name: 'M247 Cloud Services',
        },
        vpn: {
          service: 'NordVPN',
        },
      },
      '127.0.0.1'
    );

    expect(ipApiVpn).not.toBeNull();
    expect(ipApiVpn).toMatchObject({
      publicIp: '198.51.100.44',
      ipVersion: 'IPv4',
      countryCode: 'US',
      region: 'Virginia',
      city: 'Ashburn',
      asn: 'AS9009',
      isVpn: true,
      isProxy: false,
      isTor: false,
      isDatacenter: true,
      vpnOrProxyDetected: true,
      detectionLabel: 'VPN Detected',
      vpnService: 'NordVPN',
      intelligenceSource: 'ipapi.is',
      isUsResident: true,
    });

    const proxyCheckNonUs = parseProxyCheckResponse(
      {
        status: 'ok',
        '203.0.113.88': {
          proxy: 'yes',
          type: 'HTTP Proxy',
          isocode: 'GB',
          region: 'England',
          city: 'London',
          provider: 'Example Proxy Network',
          organisation: 'Example Hosting Ltd',
          asn: 'AS64512',
        },
      },
      '203.0.113.88'
    );

    expect(proxyCheckNonUs).not.toBeNull();
    expect(proxyCheckNonUs).toMatchObject({
      publicIp: '203.0.113.88',
      countryCode: 'GB',
      city: 'London',
      isVpn: false,
      isProxy: true,
      isTor: false,
      vpnOrProxyDetected: true,
      detectionLabel: 'Proxy Detected',
      intelligenceSource: 'proxycheck.io',
      isUsResident: false,
    });

    expect(
      buildDetectionLabel({
        isVpn: true,
        isProxy: true,
        isTor: false,
        isDatacenter: false,
        source: 'ipapi.is',
      })
    ).toBe('VPN & Proxy Detected');
    expect(
      buildDetectionLabel({
        isVpn: false,
        isProxy: false,
        isTor: true,
        isDatacenter: false,
        source: 'ipapi.is',
      })
    ).toBe('Tor Exit Node');
    expect(
      buildDetectionLabel({
        isVpn: false,
        isProxy: false,
        isTor: false,
        isDatacenter: false,
        source: 'ipapi.is',
      })
    ).toBe('Residential / Direct');
  });

  it('retrieves authenticated full name and Gmail address from Google OAuth UserInfo', async () => {
    const originalFetch = globalThis.fetch;
    globalThis.fetch = (async () =>
      new Response(
        JSON.stringify({
          sub: 'google-sub-123',
          name: 'Elena Vance',
          email: 'Elena.Vance@gmail.com',
          email_verified: true,
          picture: 'https://lh3.googleusercontent.com/a/example',
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      )) as typeof fetch;

    try {
      const info = await fetchGoogleOAuthUserInfo('ya29.mock-valid-oauth-access-token');
      expect(info).toEqual({
        sub: 'google-sub-123',
        fullName: 'Elena Vance',
        gmailAddress: 'elena.vance@gmail.com',
        emailVerified: true,
        picture: 'https://lh3.googleusercontent.com/a/example',
      });
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  it('rejects non-US IPs and permits US VPN IPs via evaluateClientUsResidency & resolvedGeo', async () => {
    const originalFetch = globalThis.fetch;
    const prevFlag = process.env.MEGAMANAGER_ENABLE_TEST_IP_FETCH;
    process.env.MEGAMANAGER_ENABLE_TEST_IP_FETCH = 'true';
    clearIpIntelligenceCacheForTests();

    try {
      // 1) Kenya public IP -> rejected even if absent from static geoip-lite or detected via ipapi.is
      globalThis.fetch = (async () =>
        new Response(
          JSON.stringify({
            ip: '41.90.42.10',
            is_vpn: false,
            is_proxy: false,
            is_tor: false,
            is_datacenter: false,
            location: { country_code: 'KE', state: 'Nairobi Area', city: 'Nairobi' },
            company: { name: 'Safaricom Limited' },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        )) as typeof fetch;

      const keResidency = await evaluateClientUsResidency('41.90.42.10');
      expect(keResidency.isUsResident).toBe(false);
      expect(keResidency.countryCode).toBe('KE');
      expect(keResidency.reason).toMatch(/outside the United States/i);

      // 2) US VPN exit IP (flagged is_vpn: true, missing from bundled geoip-lite) -> permitted for login & registration
      clearIpIntelligenceCacheForTests();
      globalThis.fetch = (async () =>
        new Response(
          JSON.stringify({
            ip: '198.51.100.99',
            is_vpn: true,
            is_proxy: false,
            is_tor: false,
            is_datacenter: true,
            location: { country_code: 'US', state: 'New York', city: 'New York' },
            company: { name: 'NordVPN US Server' },
            vpn: { service: 'NordVPN' },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        )) as typeof fetch;

      const usVpnResidency = await evaluateClientUsResidency('198.51.100.99');
      expect(usVpnResidency.isUsResident).toBe(true);
      expect(usVpnResidency.countryCode).toBe('US');
      expect(usVpnResidency.isVpn).toBe(true);
      expect(usVpnResidency.vpnOrProxyDetected).toBe(true);
      expect(usVpnResidency.reason).toMatch(/VPN/i);

      const accessCheck = evaluateIpAccess({
        ipAddress: usVpnResidency.clientIp,
        ipVersion: 'IPv4',
        actorEmail: 'us.vpn.user@gmail.com',
        kind: 'LOGIN',
        isAdmin: false,
        resolvedGeo: {
          isUsResident: usVpnResidency.isUsResident,
          countryCode: usVpnResidency.countryCode,
          region: usVpnResidency.region,
          city: usVpnResidency.city,
          source: 'GEOIP_DB',
          reason: usVpnResidency.reason,
        },
      });
      expect(accessCheck.allowed).toBe(true);
      expect(accessCheck.isUsResident).toBe(true);
    } finally {
      globalThis.fetch = originalFetch;
      if (prevFlag === undefined) {
        delete process.env.MEGAMANAGER_ENABLE_TEST_IP_FETCH;
      } else {
        process.env.MEGAMANAGER_ENABLE_TEST_IP_FETCH = prevFlag;
      }
      clearIpIntelligenceCacheForTests();
    }
  });

  it('persists and retrieves google_login_records in the backend database store', () => {
    const created = addWorkspaceDoc('google_login_records', {
      ownerId: 'uid-test-login-1',
      uid: 'uid-test-login-1',
      fullName: 'Marcus Reed',
      gmailAddress: 'marcus.reed@gmail.com',
      emailVerified: true,
      identitySource: 'google_oauth_userinfo',
      publicIp: '198.51.100.77',
      ipVersion: 'IPv4',
      countryCode: 'US',
      region: 'New York',
      city: 'New York',
      isp: 'Verizon Fios',
      organization: 'MCI Communications Services',
      asn: 'AS701',
      isVpn: false,
      isProxy: false,
      isTor: false,
      isDatacenter: false,
      vpnOrProxyDetected: false,
      detectionLabel: 'Residential / Direct',
      intelligenceSource: 'ipapi.is',
      isUsResident: true,
      accessAllowed: true,
      loggedInAt: '2026-12-10T10:00:00.000Z',
    });

    try {
      const direct = getWorkspaceDoc('google_login_records', created.id);
      expect(direct).not.toBeNull();
      const snapshot = getWorkspaceSnapshot();
      const records = snapshot.google_login_records || [];
      const found = records.find((doc) => doc.id === created.id);
      expect(found).toBeDefined();
      expect(found).toMatchObject({
        fullName: 'Marcus Reed',
        gmailAddress: 'marcus.reed@gmail.com',
        publicIp: '198.51.100.77',
        detectionLabel: 'Residential / Direct',
        vpnOrProxyDetected: false,
      });
    } finally {
      deleteWorkspaceDoc('google_login_records', created.id);
    }
  });

  it('restores saved Google & advertiser accounts via mirrorSnapshotToWorkspace and does not wipe them on empty arrays', () => {
    const localUnsynced = addWorkspaceDoc('gmail_accounts', {
      ownerId: 'admin_local_root',
      email: 'local.unsynced.test@gmail.com',
      provider: 'gmail.com',
      status: 'ACTIVE',
      oauthConnected: false,
      connectionHealth: 'NEEDS_REAUTH',
    });

    try {
      const restoreRes = mirrorSnapshotToWorkspace({
        gmail_accounts: [
          {
            id: 'restored_gmail_test_1',
            ownerId: 'uid_admin',
            email: 'restored.test.acct@gmail.com',
            provider: 'gmail.com',
            status: 'ACTIVE',
            oauthConnected: true,
            connectionHealth: 'HEALTHY',
            linkedMegaAccountId: 'restored_acct_test_1',
          },
        ],
        advertiser_accounts: [
          {
            id: 'restored_acct_test_1',
            ownerId: 'uid_admin',
            accountCode: 'MP-RESTORE-1',
            advertiserName: 'Restored Studio',
            businessIdentifier: 'BIZ-RESTORE',
            email: 'restored.test.acct@gmail.com',
            gmailEmail: 'restored.test.acct@gmail.com',
            gmailAccountId: 'restored_gmail_test_1',
            status: 'ACTIVE',
            verificationStatus: 'VERIFIED_MANUAL',
            availabilityStatus: 'AVAILABLE',
            primaryState: 'NY',
            primaryCity: 'New York City',
            targetZip: '10019',
            environment: 'production',
          },
        ],
      });

      expect(restoreRes.mirroredCollections).toBe(2);
      expect(restoreRes.totalMirroredDocs).toBe(2);
      expect(restoreRes.restoredCounts).toEqual({
        gmail_accounts: 1,
        advertiser_accounts: 1,
      });

      // Transient empty snapshot must NOT wipe previously restored or unsynced records
      const emptyMirrorRes = mirrorSnapshotToWorkspace({
        gmail_accounts: [],
        advertiser_accounts: [],
      });
      expect(emptyMirrorRes.mirroredCollections).toBe(0);

      expect(getWorkspaceDoc('gmail_accounts', 'restored_gmail_test_1')).not.toBeNull();
      expect(getWorkspaceDoc('gmail_accounts', localUnsynced.id)).not.toBeNull();
      expect(getWorkspaceDoc('advertiser_accounts', 'restored_acct_test_1')).not.toBeNull();
    } finally {
      deleteWorkspaceDoc('gmail_accounts', localUnsynced.id);
      deleteWorkspaceDoc('gmail_accounts', 'restored_gmail_test_1');
      deleteWorkspaceDoc('advertiser_accounts', 'restored_acct_test_1');
    }
  });

  it('permanently preserves manually added accounts in both demo_sandbox and production across purge and mirror', () => {
    const manualDemo = addWorkspaceDoc('advertiser_accounts', {
      ownerId: 'admin_local_root',
      accountCode: 'MP-MANUAL-DEMO-01',
      advertiserName: 'Manual Demo Account',
      businessIdentifier: 'BIZ-MAN-DEMO',
      email: 'manual.demo.user@gmail.com',
      gmailEmail: 'manual.demo.user@gmail.com',
      status: 'ACTIVE',
      verificationStatus: 'VERIFIED_MANUAL',
      availabilityStatus: 'AVAILABLE',
      primaryState: 'NY',
      primaryCity: 'New York City',
      targetZip: '10019',
      environment: 'demo_sandbox',
    });

    const manualProd = addWorkspaceDoc('advertiser_accounts', {
      ownerId: 'admin_local_root',
      accountCode: 'MP-MANUAL-PROD-01',
      advertiserName: 'Manual Prod Account',
      businessIdentifier: 'BIZ-MAN-PROD',
      email: 'manual.prod.user@gmail.com',
      gmailEmail: 'manual.prod.user@gmail.com',
      status: 'ACTIVE',
      verificationStatus: 'VERIFIED_MANUAL',
      availabilityStatus: 'AVAILABLE',
      primaryState: 'FL',
      primaryCity: 'Miami',
      targetZip: '33131',
      environment: 'production',
    });

    const legacyStub = addWorkspaceDoc('advertiser_accounts', {
      ownerId: 'admin_local_root',
      accountCode: 'MP-DEMO-STUB-999',
      advertiserName: 'Legacy Template Stub',
      businessIdentifier: 'BIZ-STUB',
      email: 'stub.template@example.com',
      status: 'ACTIVE',
      verificationStatus: 'VERIFIED_MANUAL',
      availabilityStatus: 'AVAILABLE',
      primaryState: 'NY',
      primaryCity: 'New York City',
      targetZip: '10001',
      environment: 'demo_sandbox',
    });

    try {
      purgeDemoRecordsInWorkspace();

      // Legacy stub must be stripped, while manual demo_sandbox and production accounts remain stored permanently
      expect(getWorkspaceDoc('advertiser_accounts', legacyStub.id)).toBeNull();
      expect(getWorkspaceDoc('advertiser_accounts', manualDemo.id)).toMatchObject({
        accountCode: 'MP-MANUAL-DEMO-01',
        environment: 'demo_sandbox',
      });
      expect(getWorkspaceDoc('advertiser_accounts', manualProd.id)).toMatchObject({
        accountCode: 'MP-MANUAL-PROD-01',
        environment: 'production',
      });

      const mirrorRes = mirrorSnapshotToWorkspace({
        advertiser_accounts: [
          {
            id: manualDemo.id,
            ownerId: 'uid_admin',
            accountCode: 'MP-MANUAL-DEMO-01',
            advertiserName: 'Manual Demo Account',
            email: 'manual.demo.user@gmail.com',
            environment: 'demo_sandbox',
          },
          {
            id: manualProd.id,
            ownerId: 'uid_admin',
            accountCode: 'MP-MANUAL-PROD-01',
            advertiserName: 'Manual Prod Account',
            email: 'manual.prod.user@gmail.com',
            environment: 'production',
          },
        ],
      });
      expect(mirrorRes.restoredCounts.advertiser_accounts).toBe(2);

      const snapshot = getWorkspaceSnapshot();
      expect(snapshot.advertiser_accounts.some((d) => d.id === manualDemo.id)).toBe(true);
      expect(snapshot.advertiser_accounts.some((d) => d.id === manualProd.id)).toBe(true);
    } finally {
      deleteWorkspaceDoc('advertiser_accounts', manualDemo.id);
      deleteWorkspaceDoc('advertiser_accounts', manualProd.id);
      deleteWorkspaceDoc('advertiser_accounts', legacyStub.id);
    }
  });

  it('persists added accounts to the portable snapshot without credential secrets and respects deletions across transfers', () => {
    const tempSnapshotPath = path.join(
      os.tmpdir(),
      `mm-saved-accounts-${Date.now()}-${Math.random().toString(36).slice(2)}.json`
    );
    const prevOverride = process.env.MEGAMANAGER_SAVED_ACCOUNTS_PATH;
    process.env.MEGAMANAGER_SAVED_ACCOUNTS_PATH = tempSnapshotPath;

    let prodDocId = '';
    let demoDocId = '';
    try {
      const prodDoc = addWorkspaceDoc('advertiser_accounts', {
        ownerId: 'uid_original_owner',
        accountCode: 'MP-PORTABLE-PROD',
        advertiserName: 'Portable Prod Account',
        businessIdentifier: 'BIZ-PORTABLE-1',
        email: 'portable.prod@gmail.com',
        gmailEmail: 'portable.prod@gmail.com',
        megaCredentialId: 'secret_vault_pointer_must_strip',
        gmailCredentialId: 'secret_gmail_pointer_must_strip',
        status: 'ACTIVE',
        primaryState: 'TX',
        primaryCity: 'Austin',
        targetZip: '78701',
        environment: 'production',
      });
      prodDocId = prodDoc.id;

      const demoDoc = addWorkspaceDoc('advertiser_accounts', {
        ownerId: 'uid_original_owner',
        accountCode: 'MP-PORTABLE-DEMO',
        advertiserName: 'Portable Demo Account',
        businessIdentifier: 'BIZ-PORTABLE-2',
        email: 'portable.demo@gmail.com',
        gmailEmail: 'portable.demo@gmail.com',
        status: 'ACTIVE',
        primaryState: 'CA',
        primaryCity: 'Los Angeles',
        targetZip: '90001',
        environment: 'demo_sandbox',
      });
      demoDocId = demoDoc.id;

      const rawPortable = JSON.parse(fs.readFileSync(tempSnapshotPath, 'utf-8')) as {
        collections: Record<string, Array<Record<string, unknown>>>;
        deletedIds: Record<string, string[]>;
      };
      const savedProd = rawPortable.collections.advertiser_accounts.find((d) => d.id === prodDocId);
      const savedDemo = rawPortable.collections.advertiser_accounts.find((d) => d.id === demoDocId);
      expect(savedProd).toBeDefined();
      expect(savedProd?.ownerId).toBe('admin_local_root');
      expect(savedProd?.megaCredentialId).toBeUndefined();
      expect(savedProd?.gmailCredentialId).toBeUndefined();
      expect(savedDemo?.environment).toBe('demo_sandbox');

      const apiSnapshot = getSavedAccountsSnapshot();
      expect(apiSnapshot.advertiser_accounts.some((d) => d.id === prodDocId)).toBe(true);
      expect(apiSnapshot.advertiser_accounts.some((d) => d.id === demoDocId)).toBe(true);

      // Deleting demoDoc removes it from portable snapshot and records deletion tombstones
      deleteWorkspaceDoc('advertiser_accounts', demoDocId);
      const afterDeletePortable = JSON.parse(fs.readFileSync(tempSnapshotPath, 'utf-8')) as {
        collections: Record<string, Array<Record<string, unknown>>>;
        deletedIds: Record<string, string[]>;
      };
      expect(afterDeletePortable.collections.advertiser_accounts.some((d) => d.id === demoDocId)).toBe(false);
      expect(afterDeletePortable.deletedIds.advertiser_accounts).toContain(demoDocId);
      expect(afterDeletePortable.collections.advertiser_accounts.some((d) => d.id === prodDocId)).toBe(true);
    } finally {
      if (prodDocId) deleteWorkspaceDoc('advertiser_accounts', prodDocId);
      if (demoDocId) deleteWorkspaceDoc('advertiser_accounts', demoDocId);
      if (prevOverride === undefined) {
        delete process.env.MEGAMANAGER_SAVED_ACCOUNTS_PATH;
      } else {
        process.env.MEGAMANAGER_SAVED_ACCOUNTS_PATH = prevOverride;
      }
      if (fs.existsSync(tempSnapshotPath)) {
        fs.unlinkSync(tempSnapshotPath);
      }
    }
  });

  it('auto-seeds Root / Root@123 permanently in DB without leaking admins in snapshots, and supports Reset PIN recovery', () => {
    const prevEnvPass = process.env.ADMIN_PASSWORD;
    const prevEnvUser = process.env.ADMIN_USERNAME;
    const prevSeed = process.env.MEGAMANAGER_ENABLE_ROOT_SEED;
    delete process.env.ADMIN_PASSWORD;
    delete process.env.ADMIN_USERNAME;
    process.env.MEGAMANAGER_ENABLE_ROOT_SEED = 'true';
    clearAdminAuthStateForTests();

    try {
      const status = getAdminAuthStatus();
      expect(status).toMatchObject({
        configured: true,
        needsSetup: false,
        pinConfigured: false,
        username: 'Root',
      });

      const rootSession = authenticateAdminPassword({
        username: 'Root',
        password: 'Root@123',
      });
      expect(verifyAdminSessionToken(rootSession.token)?.username).toBe('Root');

      // Credential hashes must be persisted in admins/root_admin DB record, never exposed in snapshots
      const storedAdmin = getStoredAdminAuthRecord();
      expect(storedAdmin?.username).toBe('Root');
      expect(typeof storedAdmin?.passwordHash).toBe('string');
      expect(String(storedAdmin?.passwordHash || '').length).toBeGreaterThan(32);

      const wsSnapshot = getWorkspaceSnapshot() as Record<string, unknown>;
      expect(wsSnapshot.admins).toBeUndefined();
      const savedSnap = getSavedAccountsSnapshot() as Record<string, unknown>;
      expect(savedSnap.admins).toBeUndefined();

      // Configure Reset PIN permanently in DB and verify pre-reset token revocation on PIN reset
      const pinRes = setAdminResetPin({
        currentPassword: 'Root@123',
        pin: '2026PIN',
      });
      expect(pinRes.pinConfigured).toBe(true);
      expect(getAdminAuthStatus().pinConfigured).toBe(true);
      expect(getStoredAdminAuthRecord()?.pinHash).toBeTruthy();

      const resetSession = resetAdminPasswordWithPin({
        username: 'Root',
        pin: '2026PIN',
        newPassword: 'RecoveredPass!99',
      });
      expect(verifyAdminSessionToken(rootSession.token)).toBeNull();
      expect(verifyAdminSessionToken(resetSession.token)?.username).toBe('Root');
      expect(() =>
        authenticateAdminPassword({ username: 'Root', password: 'Root@123' })
      ).toThrow();
      expect(
        verifyAdminSessionToken(
          authenticateAdminPassword({ username: 'Root', password: 'RecoveredPass!99' }).token
        )?.username
      ).toBe('Root');
    } finally {
      if (prevEnvPass === undefined) delete process.env.ADMIN_PASSWORD;
      else process.env.ADMIN_PASSWORD = prevEnvPass;
      if (prevEnvUser === undefined) delete process.env.ADMIN_USERNAME;
      else process.env.ADMIN_USERNAME = prevEnvUser;
      if (prevSeed === undefined) delete process.env.MEGAMANAGER_ENABLE_ROOT_SEED;
      else process.env.MEGAMANAGER_ENABLE_ROOT_SEED = prevSeed;
      clearAdminAuthStateForTests();
    }
  });

  it('VPN Site Blocker blocks non-admin unauthorized visitors while allowing Super Admin access', () => {
    const prevSnapshot = getIpSecuritySnapshot();
    const prevMode = prevSnapshot.enforcementMode;
    const prevGuard = prevSnapshot.vpnSiteGuardEnabled;

    try {
      const enabled = setVpnSiteGuardEnabled(true, 'hpokenya@gmail.com', '127.0.0.1', 'IPv4');
      expect(enabled).toBe(true);
      expect(getIpSecuritySnapshot().vpnSiteGuardEnabled).toBe(true);

      const usSubscriberBlocked = evaluateIpAccess({
        ipAddress: '198.51.100.199',
        ipVersion: 'IPv4',
        actorEmail: 'random.visitor@gmail.com',
        kind: 'LOGIN',
        isAdmin: false,
        resolvedGeo: {
          isUsResident: true,
          countryCode: 'US',
          region: 'NY',
          city: 'New York',
          source: 'GEOIP_DB',
          reason: 'Verified United States IP',
        },
      });
      expect(usSubscriberBlocked.allowed).toBe(false);
      expect(usSubscriberBlocked.code).toBe('VPN_SITE_BLOCKED');
      expect(usSubscriberBlocked.reason).toMatch(/VPN Site Blocker is ON/i);

      // Even if a non-admin visitor shares the auto-registered "Current Admin Session IP" (e.g. shared NAT/localhost),
      // VPN Site Blocker must still block non-admin visitors while keeping Admin allowed.
      const sharedIpNonAdminBlocked = evaluateIpAccess({
        ipAddress: '127.0.0.1',
        ipVersion: 'IPv4',
        actorEmail: 'random.visitor@gmail.com',
        kind: 'LOGIN',
        isAdmin: false,
        resolvedGeo: {
          isUsResident: true,
          countryCode: 'US',
          region: 'NY',
          city: 'New York',
          source: 'GEOIP_DB',
          reason: 'Verified United States IP',
        },
      });
      expect(sharedIpNonAdminBlocked.allowed).toBe(false);
      expect(sharedIpNonAdminBlocked.code).toBe('VPN_SITE_BLOCKED');

      const adminAllowed = evaluateIpAccess({
        ipAddress: '198.51.100.199',
        ipVersion: 'IPv4',
        actorEmail: 'hpokenya@gmail.com',
        kind: 'LOGIN',
        isAdmin: true,
        resolvedGeo: {
          isUsResident: true,
          countryCode: 'US',
          region: 'NY',
          city: 'New York',
          source: 'GEOIP_DB',
          reason: 'Verified United States IP',
        },
      });
      expect(adminAllowed.allowed).toBe(true);

      setVpnSiteGuardEnabled(false, 'hpokenya@gmail.com', '127.0.0.1', 'IPv4');
      setIpEnforcementMode('MONITOR', 'hpokenya@gmail.com', '127.0.0.1', 'IPv4');
      const unlockedUsSubscriber = evaluateIpAccess({
        ipAddress: '127.0.0.1',
        ipVersion: 'IPv4',
        actorEmail: 'random.visitor@gmail.com',
        kind: 'LOGIN',
        isAdmin: false,
        resolvedGeo: {
          isUsResident: true,
          countryCode: 'US',
          region: 'NY',
          city: 'New York',
          source: 'GEOIP_DB',
          reason: 'Verified United States IP',
        },
      });
      expect(unlockedUsSubscriber.allowed).toBe(true);
    } finally {
      setVpnSiteGuardEnabled(prevGuard, 'hpokenya@gmail.com', '127.0.0.1', 'IPv4');
      setIpEnforcementMode(prevMode, 'hpokenya@gmail.com', '127.0.0.1', 'IPv4');
    }
  });

  it('relinks orphaned encrypted credentials onto Gmail, US Mail, and Mega accounts without losing pointers', () => {
    const mockCollections: Record<string, Record<string, Record<string, unknown> & { id: string }>> = {
      account_credentials: {
        cred_gmail_old: {
          id: 'cred_gmail_old',
          credentialType: 'GMAIL',
          accountLabel: 'alice.ops@gmail.com',
          ciphertext: 'abc',
          iv: '123',
          authTag: 'tag',
          createdAt: { seconds: 1000, nanoseconds: 0 },
        },
        cred_gmail_new: {
          id: 'cred_gmail_new',
          credentialType: 'GMAIL',
          accountLabel: 'alice.ops@gmail.com',
          ciphertext: 'def',
          iv: '456',
          authTag: 'tag2',
          createdAt: { seconds: 2000, nanoseconds: 0 },
        },
        cred_usmail_1: {
          id: 'cred_usmail_1',
          credentialType: 'US_MAIL',
          accountLabel: 'alice.ops@usmail.com',
          ciphertext: 'ghi',
          iv: '789',
          authTag: 'tag3',
          createdAt: { seconds: 2100, nanoseconds: 0 },
        },
        cred_mega_1: {
          id: 'cred_mega_1',
          credentialType: 'MEGA',
          accountLabel: 'Alice Studio (MP-901)',
          ciphertext: 'jkl',
          iv: '012',
          authTag: 'tag4',
          createdAt: { seconds: 2200, nanoseconds: 0 },
        },
      },
      gmail_accounts: {
        g_1: {
          id: 'g_1',
          email: 'alice.ops@gmail.com',
        },
      },
      us_mail_accounts: {
        u_1: {
          id: 'u_1',
          email: 'alice.ops@usmail.com',
        },
      },
      advertiser_accounts: {
        a_1: {
          id: 'a_1',
          accountCode: 'MP-901',
          advertiserName: 'Alice Studio',
          email: 'alice.ops@gmail.com',
          gmailEmail: 'alice.ops@gmail.com',
          usMailEmail: 'alice.ops@usmail.com',
          gmailAccountId: 'g_1',
          usMailAccountId: 'u_1',
        },
      },
    };

    const relinked = relinkCredentialsInCollections(mockCollections);
    expect(relinked).toBeGreaterThanOrEqual(4);
    expect(mockCollections.gmail_accounts.g_1.credentialId).toBe('cred_gmail_new');
    expect(mockCollections.us_mail_accounts.u_1.credentialId).toBe('cred_usmail_1');
    expect(mockCollections.advertiser_accounts.a_1.megaCredentialId).toBe('cred_mega_1');
    expect(mockCollections.advertiser_accounts.a_1.gmailCredentialId).toBe('cred_gmail_new');
    expect(mockCollections.advertiser_accounts.a_1.usMailCredentialId).toBe('cred_usmail_1');
  });
});

describe('Public asset URL resolution for subpath deployments', () => {
  it('resolves public assets relative to root and GitHub Pages subpath base paths', () => {
    expect(resolvePublicAssetUrl('assets/aistudio/megaman_24e967b9.png', '/')).toBe(
      '/assets/aistudio/megaman_24e967b9.png'
    );
    expect(resolvePublicAssetUrl('/assets/aistudio/megaman_24e967b9.png', '/')).toBe(
      '/assets/aistudio/megaman_24e967b9.png'
    );
    expect(resolvePublicAssetUrl('assets/aistudio/megaman_24e967b9.png', '/Adboss/')).toBe(
      '/Adboss/assets/aistudio/megaman_24e967b9.png'
    );
    expect(resolvePublicAssetUrl('/assets/aistudio/megaman_24e967b9.png', '/Adboss')).toBe(
      '/Adboss/assets/aistudio/megaman_24e967b9.png'
    );
  });
});

describe('Static-host US-only Geo-IP check and safe JSON response parsing', () => {
  it('distinguishes local preview hosts from public GitHub Pages hosts', () => {
    expect(isLocalPreviewHost('localhost')).toBe(true);
    expect(isLocalPreviewHost('127.0.0.1')).toBe(true);
    expect(isLocalPreviewHost('clintonweisei09.github.io')).toBe(false);
    expect(isLocalPreviewHost('')).toBe(false);
  });

  it('allows US payloads and strictly blocks non-US or invalid payloads', () => {
    const usRes = parseClientGeoProviderPayload('country.is', { ip: '8.8.8.8', country: 'US' });
    expect(usRes?.isUsResident).toBe(true);
    expect(usRes?.countryCode).toBe('US');

    const keRes = parseClientGeoProviderPayload('geojs', {
      ip: '102.68.10.2',
      country_code: 'KE',
      city: 'Nairobi',
    });
    expect(keRes?.isUsResident).toBe(false);
    expect(keRes?.countryCode).toBe('KE');
    expect(keRes?.reason).toContain('Access Restricted (US Only)');

    expect(parseClientGeoProviderPayload('ipwho.is', { success: false })).toBeNull();
    expect(parseClientGeoProviderPayload('country.is', { country: 'XX' })).toBeNull();
  });

  it('rejects HTML 404/502 error pages cleanly instead of throwing Unexpected token <', async () => {
    const htmlResp = new Response('<html><head><title>404</title></head><body>Not Found</body></html>', {
      status: 404,
      headers: { 'Content-Type': 'text/html; charset=utf-8' },
    });
    await expect(readSafeJsonResponse(htmlResp)).rejects.toThrow(BackendUnavailableError);

    const okJsonResp = new Response(JSON.stringify({ ok: true, token: 'abc' }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    });
    await expect(readSafeJsonResponse(okJsonResp)).resolves.toEqual({ ok: true, token: 'abc' });
  });
});

function installMockWindowStorage(): () => void {
  const store = new Map<string, string>();
  const prevWindow = (globalThis as { window?: unknown }).window;
  const mockLocalStorage: Storage = {
    get length() {
      return store.size;
    },
    clear() {
      store.clear();
    },
    getItem(key: string) {
      return store.get(key) ?? null;
    },
    key(index: number) {
      return Array.from(store.keys())[index] ?? null;
    },
    removeItem(key: string) {
      store.delete(key);
    },
    setItem(key: string, value: string) {
      store.set(key, value);
    },
  };
  (globalThis as { window?: unknown }).window = {
    location: { hostname: 'clintonweisei09.github.io' },
    localStorage: mockLocalStorage,
  };
  return () => {
    if (prevWindow === undefined) {
      delete (globalThis as { window?: unknown }).window;
    } else {
      (globalThis as { window?: unknown }).window = prevWindow;
    }
  };
}

describe('Static Super Admin scrypt auth and offline workspace CRUD', () => {
  it('matches Node scryptSync output byte-for-byte with deriveScryptHex', async () => {
    const sampleSalt = 'f0e1d2c3b4a5968778695a4b3c2d1e0f';
    const expected = crypto.scryptSync('SampleStaticPass!2026', sampleSalt, 64).toString('hex');
    const actual = await deriveScryptHex('SampleStaticPass!2026', sampleSalt);
    expect(actual).toBe(expected);

    const bootstrapActual = await deriveScryptHex('Root@123', BOOTSTRAP_ROOT_SALT);
    expect(bootstrapActual).toBe(BOOTSTRAP_ROOT_HASH);
  });

  it('authenticates Root on static hosts, supports password rotation, PIN setup, and PIN reset', async () => {
    const restoreWindow = installMockWindowStorage();
    clearStaticAdminAuthForTests();

    try {
      expect(getStaticAdminAuthStatus()).toMatchObject({
        configured: true,
        needsSetup: false,
        pinConfigured: false,
        username: BOOTSTRAP_ROOT_USERNAME,
      });

      const session = await staticAdminLogin('Root', 'Root@123');
      expect(session.token).toMatch(/^mm_static_admin_/);
      expect(session.admin).toMatchObject({
        uid: 'admin_local_root',
        username: 'Root',
        role: 'super_admin',
        emailVerified: true,
        authMethod: 'admin_password',
      });

      await expect(staticAdminLogin('Root', 'WrongPass!')).rejects.toThrow(
        /Invalid admin username or password/i
      );

      await staticAdminSetPin({
        currentPassword: 'Root@123',
        pin: '2026PIN',
      });
      expect(getStaticAdminAuthStatus().pinConfigured).toBe(true);

      await staticAdminChangePassword({
        currentPassword: 'Root@123',
        newUsername: 'Root',
        newPassword: 'UpdatedStatic!2026',
      });
      await expect(staticAdminLogin('Root', 'Root@123')).rejects.toThrow();
      const updatedSession = await staticAdminLogin('Root', 'UpdatedStatic!2026');
      expect(updatedSession.admin.username).toBe('Root');

      const resetSession = await staticAdminResetWithPin({
        username: 'Root',
        pin: '2026PIN',
        newPassword: 'PinRecovered!2026',
      });
      expect(resetSession.token).toMatch(/^mm_static_admin_/);
      await expect(staticAdminLogin('Root', 'UpdatedStatic!2026')).rejects.toThrow();
      const postReset = await staticAdminLogin('Root', 'PinRecovered!2026');
      expect(postReset.admin.role).toBe('super_admin');
    } finally {
      clearStaticAdminAuthForTests();
      restoreWindow();
    }
  });

  it('hydrates static admin workspace from snapshot and persists CRUD mutations in localStorage', async () => {
    const restoreWindow = installMockWindowStorage();
    clearStaticAdminWorkspaceForTests();
    clearAdminSession();

    try {
      setAdminSession('mm_static_admin_test_token', {
        uid: 'admin_local_root',
        username: 'Root',
        email: 'hpokenya@gmail.com',
        displayName: 'Root (Super Admin)',
        role: 'super_admin',
        emailVerified: true,
        authMethod: 'admin_password',
      });

      await ensureAdminWorkspaceHydrated(true);
      const created = await adminWorkspaceAddDoc('advertiser_accounts', {
        ownerId: 'admin_local_root',
        accountCode: 'MP-STATIC-01',
        advertiserName: 'Static Test Studio',
        email: 'static.studio@gmail.com',
        status: 'ACTIVE',
        environment: 'production',
        createdAt: { __serverTimestamp: true },
      });

      const fetched = await adminWorkspaceGetDoc('advertiser_accounts', created.id);
      expect(fetched.exists()).toBe(true);
      expect(fetched.data()?.advertiserName).toBe('Static Test Studio');
      expect((fetched.data()?.createdAt as { seconds?: number })?.seconds).toBeTypeOf('number');

      await adminWorkspaceUpdateDoc('advertiser_accounts', created.id, {
        status: 'PAUSED',
      });
      const afterUpdate = await adminWorkspaceGetDoc('advertiser_accounts', created.id);
      expect(afterUpdate.data()?.status).toBe('PAUSED');

      await adminWorkspaceDeleteDoc('advertiser_accounts', created.id);
      const afterDelete = await adminWorkspaceGetDoc('advertiser_accounts', created.id);
      expect(afterDelete.exists()).toBe(false);
    } finally {
      clearAdminSession();
      clearStaticAdminWorkspaceForTests();
      restoreWindow();
    }
  });
});



