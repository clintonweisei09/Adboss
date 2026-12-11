import type { IncomingHttpHeaders } from 'node:http';
import net from 'node:net';
import geoip from 'geoip-lite';
import { isPrivateOrLinkLocalIp } from '../lib/ipValidation.ts';
import { evaluateUsResidencyFromIp, normalizeIpAddress } from './ipAuthService.ts';

export type IpIntelligenceSource = 'ipapi.is' | 'proxycheck.io' | 'geoip-lite';

export interface IpIntelligenceReport {
  publicIp: string;
  ipVersion: 'IPv4' | 'IPv6' | 'UNKNOWN';
  countryCode: string;
  region: string;
  city: string;
  isp: string;
  organization: string;
  asn: string;
  isVpn: boolean;
  isProxy: boolean;
  isTor: boolean;
  isDatacenter: boolean;
  vpnOrProxyDetected: boolean;
  detectionLabel: string;
  vpnService?: string;
  intelligenceSource: IpIntelligenceSource;
  isUsResident: boolean;
  reason: string;
  checkedAt: string;
}

export interface GoogleOAuthUserInfo {
  fullName: string;
  gmailAddress: string;
  emailVerified: boolean;
  sub?: string;
  picture?: string;
}

interface CacheEntry {
  report: IpIntelligenceReport;
  expiresAt: number;
}

const CACHE_TTL_MS = 5 * 60 * 1000;
const intelligenceCache = new Map<string, CacheEntry>();

function cleanText(val: unknown, maxLen = 160): string {
  if (typeof val !== 'string') return '';
  return val.trim().replace(/\s+/g, ' ').slice(0, maxLen);
}

function resolveIpVersion(ip: string): 'IPv4' | 'IPv6' | 'UNKNOWN' {
  const kind = net.isIP(ip);
  if (kind === 4) return 'IPv4';
  if (kind === 6) return 'IPv6';
  return 'UNKNOWN';
}

export function buildDetectionLabel(flags: {
  isVpn: boolean;
  isProxy: boolean;
  isTor: boolean;
  isDatacenter: boolean;
  source: IpIntelligenceSource;
}): string {
  if (flags.isTor) return 'Tor Exit Node';
  if (flags.isVpn && flags.isProxy) return 'VPN & Proxy Detected';
  if (flags.isVpn) return 'VPN Detected';
  if (flags.isProxy) return 'Proxy Detected';
  if (flags.isDatacenter) return 'Datacenter / Hosting';
  if (flags.source === 'geoip-lite') return 'Direct / GeoIP Fallback';
  return 'Residential / Direct';
}

export function parseIpApiIsResponse(
  raw: unknown,
  fallbackIp: string,
  checkedAt = new Date().toISOString()
): IpIntelligenceReport | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const obj = raw as Record<string, unknown>;
  if (typeof obj.error === 'string' && obj.error) return null;

  const rawIp = normalizeIpAddress(cleanText(obj.ip, 64)) || normalizeIpAddress(fallbackIp);
  const ipVersion = resolveIpVersion(rawIp);
  if (ipVersion === 'UNKNOWN') return null;

  const loc = obj.location && typeof obj.location === 'object' ? (obj.location as Record<string, unknown>) : {};
  const asnObj = obj.asn && typeof obj.asn === 'object' ? (obj.asn as Record<string, unknown>) : {};
  const companyObj = obj.company && typeof obj.company === 'object' ? (obj.company as Record<string, unknown>) : {};
  const vpnObj = obj.vpn && typeof obj.vpn === 'object' ? (obj.vpn as Record<string, unknown>) : {};

  const isVpn = Boolean(obj.is_vpn);
  const isProxy = Boolean(obj.is_proxy);
  const isTor = Boolean(obj.is_tor);
  const isDatacenter = Boolean(obj.is_datacenter);
  const vpnOrProxyDetected = isVpn || isProxy || isTor || isDatacenter;

  const flatCountryName = cleanText(obj.country, 100);
  const rawCountryCode = cleanText(loc.country_code || obj.country_code, 8).toUpperCase();
  let countryCode = rawCountryCode;
  if (!countryCode || countryCode === 'UNKNOWN') {
    const normalizedCountry = flatCountryName.toLowerCase();
    if (normalizedCountry === 'united states' || normalizedCountry === 'united states of america' || normalizedCountry === 'usa') {
      countryCode = 'US';
    } else if (normalizedCountry) {
      const geoFallback = geoip.lookup(rawIp);
      countryCode = geoFallback?.country || 'UNKNOWN';
    } else {
      countryCode = 'UNKNOWN';
    }
  }

  const region = cleanText(loc.state || obj.region, 80);
  const city = cleanText(loc.city || obj.city, 80);
  const flatAsnStr = typeof obj.asn === 'string' ? cleanText(obj.asn, 140) : '';
  const flatAsnCode = flatAsnStr ? cleanText(flatAsnStr.split(/\s+/)[0], 32) : '';
  const flatAsnOrg = flatAsnStr ? cleanText(flatAsnStr.replace(/^AS\d+\s*/i, ''), 140) : '';
  const asnNumber =
    asnObj.asn !== undefined && asnObj.asn !== null
      ? `AS${String(asnObj.asn).replace(/^AS/i, '')}`
      : flatAsnCode;
  const flatCompanyStr = typeof obj.company === 'string' ? cleanText(obj.company, 140) : '';
  const asnOrg = cleanText(asnObj.org || companyObj.name || flatCompanyStr || flatAsnOrg, 140);
  const isp = cleanText(companyObj.name || flatCompanyStr || asnObj.org || asnObj.descr || flatAsnOrg, 140) || 'Unknown ISP';
  const organization = asnOrg || isp;
  const vpnService = cleanText(vpnObj.service, 100) || undefined;
  const detectionLabel = buildDetectionLabel({
    isVpn,
    isProxy,
    isTor,
    isDatacenter,
    source: 'ipapi.is',
  });

  const isUsResident = countryCode === 'US';
  const locText = city ? ` (${city}${region ? `, ${region}` : ''})` : '';
  const reason = isUsResident
    ? vpnOrProxyDetected
      ? `Verified United States VPN / Proxy connection (${rawIp}${locText}) · ${detectionLabel}. Login and registration allowed.`
      : `Verified United States IP ${rawIp}${locText} · ${detectionLabel}. Login and registration allowed.`
    : `Access Rejected (US Citizens Only): IP ${rawIp} resolves to ${countryCode}${city ? ` (${city})` : ''}, outside the United States. Connect a VPN reading to the United States (US) to log in or register.`;

  return {
    publicIp: rawIp,
    ipVersion,
    countryCode,
    region,
    city,
    isp,
    organization,
    asn: asnNumber,
    isVpn,
    isProxy,
    isTor,
    isDatacenter,
    vpnOrProxyDetected,
    detectionLabel,
    ...(vpnService ? { vpnService } : {}),
    intelligenceSource: 'ipapi.is',
    isUsResident,
    reason,
    checkedAt,
  };
}

export function parseProxyCheckResponse(
  raw: unknown,
  targetIp: string,
  checkedAt = new Date().toISOString()
): IpIntelligenceReport | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const root = raw as Record<string, unknown>;
  const normalizedTarget = normalizeIpAddress(targetIp);
  const entryRaw = root[normalizedTarget];
  if (!entryRaw || typeof entryRaw !== 'object') return null;

  const entry = entryRaw as Record<string, unknown>;
  const proxyFlag = String(entry.proxy || '').toLowerCase() === 'yes';
  const typeText = cleanText(entry.type, 80).toLowerCase();
  const operatorObj =
    entry.operator && typeof entry.operator === 'object' ? (entry.operator as Record<string, unknown>) : {};

  const isVpn = proxyFlag && (typeText.includes('vpn') || Boolean(operatorObj.name));
  const isTor = proxyFlag && typeText.includes('tor');
  const isDatacenter = typeText.includes('hosting') || typeText.includes('datacenter') || typeText.includes('cloud');
  const isProxy = proxyFlag && !isVpn && !isTor;
  const vpnOrProxyDetected = isVpn || isProxy || isTor || isDatacenter;

  const countryCode = cleanText(entry.isocode, 8).toUpperCase() || 'UNKNOWN';
  const region = cleanText(entry.region, 80);
  const city = cleanText(entry.city, 80);
  const isp = cleanText(entry.provider || entry.organisation, 140) || 'Unknown ISP';
  const organization = cleanText(entry.organisation || entry.provider, 140) || isp;
  const asn = cleanText(entry.asn, 32);
  const vpnService = cleanText(operatorObj.name, 100) || undefined;

  const detectionLabel = buildDetectionLabel({
    isVpn,
    isProxy,
    isTor,
    isDatacenter,
    source: 'proxycheck.io',
  });
  const ipVersion = resolveIpVersion(normalizedTarget);
  const isUsResident = countryCode === 'US';
  const locText = city ? ` (${city}${region ? `, ${region}` : ''})` : '';
  const reason = isUsResident
    ? vpnOrProxyDetected
      ? `Verified United States VPN / Proxy connection (${normalizedTarget}${locText}) · ${detectionLabel}. Login and registration allowed.`
      : `Verified United States IP ${normalizedTarget}${locText} · ${detectionLabel}. Login and registration allowed.`
    : `Access Rejected (US Citizens Only): IP ${normalizedTarget} resolves to ${countryCode}${city ? ` (${city})` : ''}, outside the United States. Connect a VPN reading to the United States (US) to log in or register.`;

  return {
    publicIp: normalizedTarget,
    ipVersion,
    countryCode,
    region,
    city,
    isp,
    organization,
    asn,
    isVpn,
    isProxy,
    isTor,
    isDatacenter,
    vpnOrProxyDetected,
    detectionLabel,
    ...(vpnService ? { vpnService } : {}),
    intelligenceSource: 'proxycheck.io',
    isUsResident,
    reason,
    checkedAt,
  };
}

function buildOfflineFallbackReport(ipAddress: string, headers?: IncomingHttpHeaders): IpIntelligenceReport {
  const normalized = normalizeIpAddress(ipAddress) || '127.0.0.1';
  const geoCheck = evaluateUsResidencyFromIp(normalized, headers);
  const lookup = !isPrivateOrLinkLocalIp(normalized) ? geoip.lookup(normalized) : null;
  const countryCode = geoCheck.countryCode || lookup?.country || 'US';
  const region = geoCheck.region || lookup?.region || '';
  const city = geoCheck.city || lookup?.city || '';
  return {
    publicIp: normalized,
    ipVersion: resolveIpVersion(normalized),
    countryCode,
    region,
    city,
    isp: geoCheck.source === 'LOCAL_DEV' ? 'Local / Preview Network' : 'GeoIP Database',
    organization: geoCheck.source === 'LOCAL_DEV' ? 'Development Preview' : 'GeoIP Database',
    asn: '',
    isVpn: false,
    isProxy: false,
    isTor: false,
    isDatacenter: false,
    vpnOrProxyDetected: false,
    detectionLabel: 'Direct / GeoIP Fallback',
    intelligenceSource: 'geoip-lite',
    isUsResident: geoCheck.isUsResident,
    reason: geoCheck.reason,
    checkedAt: new Date().toISOString(),
  };
}

async function fetchJsonWithTimeout(url: string, timeoutMs = 3500): Promise<unknown | null> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const resp = await fetch(url, {
      method: 'GET',
      headers: { Accept: 'application/json' },
      signal: controller.signal,
    });
    if (!resp.ok) return null;
    return await resp.json();
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

export async function inspectIpIntelligence(
  clientIp: string,
  headers?: IncomingHttpHeaders
): Promise<IpIntelligenceReport> {
  const normalized = normalizeIpAddress(clientIp) || '127.0.0.1';
  const isPrivate = isPrivateOrLinkLocalIp(normalized);
  const edgeGeo = evaluateUsResidencyFromIp(normalized, headers);

  if (process.env.VITEST === 'true' && process.env.MEGAMANAGER_ENABLE_TEST_IP_FETCH !== 'true') {
    return buildOfflineFallbackReport(normalized, headers);
  }

  // Only strictly check trusted edge headers if caller presented a non-US edge country header
  const cacheKey = isPrivate ? '__egress__' : normalized;
  const cached = intelligenceCache.get(cacheKey);
  if (cached && cached.expiresAt > Date.now()) {
    if (edgeGeo.source === 'EDGE_HEADER' && !edgeGeo.isUsResident) {
      return {
        ...cached.report,
        countryCode: edgeGeo.countryCode,
        isUsResident: false,
        reason: edgeGeo.reason,
      };
    }
    return cached.report;
  }

  const nowIso = new Date().toISOString();

  // Primary: api.ipapi.is (returns egress IP if queried with no q param; or inspects explicit public IP)
  const ipApiKey = process.env.IP_INTELLIGENCE_API_KEY?.trim();
  const ipApiUrl = new URL('https://api.ipapi.is/');
  if (!isPrivate && net.isIP(normalized) > 0) {
    ipApiUrl.searchParams.set('q', normalized);
  }
  if (ipApiKey) {
    ipApiUrl.searchParams.set('key', ipApiKey);
  }

  const ipApiJson = await fetchJsonWithTimeout(ipApiUrl.toString(), 3500);
  const ipApiReport = parseIpApiIsResponse(ipApiJson, normalized, nowIso);
  const hasRichIpApiFields = Boolean(
    ipApiReport &&
      ipApiReport.countryCode !== 'UNKNOWN' &&
      (ipApiKey || ipApiReport.vpnOrProxyDetected)
  );
  if (ipApiReport && hasRichIpApiFields) {
    const finalized: IpIntelligenceReport =
      edgeGeo.source === 'EDGE_HEADER' && !edgeGeo.isUsResident
        ? {
            ...ipApiReport,
            countryCode: edgeGeo.countryCode,
            isUsResident: false,
            reason: edgeGeo.reason,
          }
        : ipApiReport;
    intelligenceCache.set(cacheKey, {
      report: finalized,
      expiresAt: Date.now() + CACHE_TTL_MS,
    });
    return finalized;
  }

  // Fallback / VPN enrichment: proxycheck.io (discovers country, proxy, and VPN metadata on free tier)
  let targetPublicIp = !isPrivate && net.isIP(normalized) > 0 ? normalized : '';
  if (!targetPublicIp && ipApiReport && net.isIP(ipApiReport.publicIp) > 0 && !isPrivateOrLinkLocalIp(ipApiReport.publicIp)) {
    targetPublicIp = ipApiReport.publicIp;
  }
  if (!targetPublicIp) {
    const ipifyJson = (await fetchJsonWithTimeout('https://api.ipify.org?format=json', 2500)) as {
      ip?: string;
    } | null;
    const candidate = normalizeIpAddress(cleanText(ipifyJson?.ip, 64));
    if (candidate && net.isIP(candidate) > 0 && !isPrivateOrLinkLocalIp(candidate)) {
      targetPublicIp = candidate;
    }
  }

  if (targetPublicIp) {
    const proxyCheckKey = process.env.PROXYCHECK_API_KEY?.trim();
    const proxyCheckUrl = new URL(`https://proxycheck.io/v2/${encodeURIComponent(targetPublicIp)}`);
    proxyCheckUrl.searchParams.set('vpn', '1');
    proxyCheckUrl.searchParams.set('asn', '1');
    if (proxyCheckKey) {
      proxyCheckUrl.searchParams.set('key', proxyCheckKey);
    }
    const proxyJson = await fetchJsonWithTimeout(proxyCheckUrl.toString(), 3500);
    const proxyReport = parseProxyCheckResponse(proxyJson, targetPublicIp, nowIso);
    if (proxyReport && proxyReport.countryCode !== 'UNKNOWN') {
      const finalized: IpIntelligenceReport =
        edgeGeo.source === 'EDGE_HEADER' && !edgeGeo.isUsResident
          ? {
              ...proxyReport,
              countryCode: edgeGeo.countryCode,
              isUsResident: false,
              reason: edgeGeo.reason,
            }
          : proxyReport;
      intelligenceCache.set(cacheKey, {
        report: finalized,
        expiresAt: Date.now() + CACHE_TTL_MS,
      });
      return finalized;
    }
  }

  if (ipApiReport && ipApiReport.countryCode !== 'UNKNOWN') {
    const finalized: IpIntelligenceReport =
      edgeGeo.source === 'EDGE_HEADER' && !edgeGeo.isUsResident
        ? {
            ...ipApiReport,
            countryCode: edgeGeo.countryCode,
            isUsResident: false,
            reason: edgeGeo.reason,
          }
        : ipApiReport;
    intelligenceCache.set(cacheKey, {
      report: finalized,
      expiresAt: Date.now() + CACHE_TTL_MS,
    });
    return finalized;
  }

  return buildOfflineFallbackReport(targetPublicIp || normalized, headers);
}

export async function fetchGoogleOAuthUserInfo(accessToken: string): Promise<GoogleOAuthUserInfo | null> {
  const token = accessToken.trim();
  if (!token || token.length < 16 || token.length > 4096) return null;

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 3500);
  try {
    const resp = await fetch('https://www.googleapis.com/oauth2/v3/userinfo', {
      method: 'GET',
      headers: {
        Authorization: `Bearer ${token}`,
        Accept: 'application/json',
      },
      signal: controller.signal,
    });
    if (!resp.ok) return null;
    const data = (await resp.json()) as {
      sub?: unknown;
      name?: unknown;
      given_name?: unknown;
      family_name?: unknown;
      email?: unknown;
      email_verified?: unknown;
      picture?: unknown;
    };
    const email = cleanText(data.email, 160).toLowerCase();
    if (!email || !email.includes('@')) return null;
    const composedName = cleanText(
      [cleanText(data.given_name, 60), cleanText(data.family_name, 60)].filter(Boolean).join(' '),
      120
    );
    const fullName = cleanText(data.name, 120) || composedName || email.split('@')[0] || 'Google User';
    return {
      fullName,
      gmailAddress: email,
      emailVerified: Boolean(data.email_verified),
      sub: cleanText(data.sub, 120) || undefined,
      picture: cleanText(data.picture, 400) || undefined,
    };
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

export interface UsResidencyIntelligenceResult {
  clientIp: string;
  ipVersion: 'IPv4' | 'IPv6' | 'UNKNOWN';
  isUsResident: boolean;
  countryCode: string;
  region: string;
  city: string;
  isp: string;
  organization: string;
  isVpn: boolean;
  isProxy: boolean;
  isTor: boolean;
  isDatacenter: boolean;
  vpnOrProxyDetected: boolean;
  detectionLabel: string;
  vpnService?: string;
  source: 'EDGE_HEADER' | 'GEOIP_DB' | 'LOCAL_DEV' | 'UNKNOWN_PUBLIC' | IpIntelligenceSource;
  reason: string;
}

export async function evaluateClientUsResidency(
  clientIp: string,
  headers?: IncomingHttpHeaders
): Promise<UsResidencyIntelligenceResult> {
  const normalized = normalizeIpAddress(clientIp) || '127.0.0.1';
  const ipVersion = resolveIpVersion(normalized);
  const isPrivate = isPrivateOrLinkLocalIp(normalized);
  const edgeGeo = evaluateUsResidencyFromIp(normalized, headers);

  if (edgeGeo.source === 'EDGE_HEADER' && !edgeGeo.isUsResident) {
    return {
      clientIp: normalized,
      ipVersion,
      isUsResident: false,
      countryCode: edgeGeo.countryCode,
      region: edgeGeo.region,
      city: edgeGeo.city,
      isp: 'Edge Network',
      organization: 'Edge Network',
      isVpn: false,
      isProxy: false,
      isTor: false,
      isDatacenter: false,
      vpnOrProxyDetected: false,
      detectionLabel: 'Outside United States',
      source: 'EDGE_HEADER',
      reason: `Access Rejected (US Citizens Only): Detected IP ${normalized} (${edgeGeo.countryCode}) is outside the United States. Connect a VPN reading to the United States (US) to log in or register.`,
    };
  }

  if (isPrivate) {
    return {
      clientIp: normalized,
      ipVersion,
      isUsResident: edgeGeo.isUsResident,
      countryCode: edgeGeo.countryCode,
      region: edgeGeo.region,
      city: edgeGeo.city,
      isp: 'Local / Preview Network',
      organization: 'Development Preview',
      isVpn: false,
      isProxy: false,
      isTor: false,
      isDatacenter: false,
      vpnOrProxyDetected: false,
      detectionLabel: edgeGeo.source === 'EDGE_HEADER' ? 'US Edge Verified' : 'Local Preview',
      source: edgeGeo.source,
      reason: edgeGeo.reason,
    };
  }

  // Public IP address: run live IP + VPN intelligence (ipapi.is / proxycheck.io -> geoip-lite fallback)
  const intel = await inspectIpIntelligence(normalized, headers);
  const isUsResident = intel.countryCode === 'US' || (edgeGeo.source === 'EDGE_HEADER' && edgeGeo.isUsResident);
  const countryCode = isUsResident && intel.countryCode === 'UNKNOWN' ? 'US' : intel.countryCode;
  const resolvedIp = intel.publicIp || normalized;
  const resolvedRegion = intel.region || edgeGeo.region;
  const resolvedCity = intel.city || edgeGeo.city;
  const locText = resolvedCity ? ` (${resolvedCity}${resolvedRegion ? `, ${resolvedRegion}` : ''})` : '';

  return {
    clientIp: resolvedIp,
    ipVersion: intel.ipVersion !== 'UNKNOWN' ? intel.ipVersion : ipVersion,
    isUsResident,
    countryCode,
    region: resolvedRegion,
    city: resolvedCity,
    isp: intel.isp,
    organization: intel.organization,
    isVpn: intel.isVpn,
    isProxy: intel.isProxy,
    isTor: intel.isTor,
    isDatacenter: intel.isDatacenter,
    vpnOrProxyDetected: intel.vpnOrProxyDetected,
    detectionLabel: intel.detectionLabel,
    ...(intel.vpnService ? { vpnService: intel.vpnService } : {}),
    source: intel.intelligenceSource,
    reason: isUsResident
      ? intel.vpnOrProxyDetected
        ? `Verified United States VPN / Proxy connection (${resolvedIp}${locText}) — Login and registration allowed.`
        : `Verified United States IP ${resolvedIp}${locText} · ${intel.detectionLabel}. Login and registration allowed.`
      : `Access Rejected (US Citizens Only): Detected IP ${resolvedIp} resolves to ${countryCode}${resolvedCity ? ` (${resolvedCity})` : ''}, outside the United States. Connect a VPN reading to the United States (US) to log in or register.`,
  };
}

export function clearIpIntelligenceCacheForTests(): void {
  intelligenceCache.clear();
}
