export type GeoProviderName = 'country.is' | 'geojs' | 'ipwho.is';

export interface ClientGeoCheckResult {
  isUsResident: boolean;
  countryCode: string;
  clientIp?: string;
  region?: string;
  city?: string;
  isp?: string;
  provider?: GeoProviderName;
  reason: string;
}

const LOCAL_HOSTNAMES = new Set(['localhost', '127.0.0.1', '[::1]', '::1']);

export function isLocalPreviewHost(hostname: string): boolean {
  const normalized = (hostname || '').trim().toLowerCase();
  return LOCAL_HOSTNAMES.has(normalized);
}

function normalizeCountryCode(raw: unknown): string {
  if (typeof raw !== 'string') return '';
  const code = raw.trim().toUpperCase();
  if (/^[A-Z]{2}$/.test(code) && code !== 'XX' && code !== 'ZZ' && code !== 'T1') {
    return code;
  }
  return '';
}

function cleanField(raw: unknown, maxLen = 100): string | undefined {
  if (typeof raw !== 'string') return undefined;
  const trimmed = raw.trim().slice(0, maxLen);
  return trimmed || undefined;
}

export function buildNonUsRejectionReason(countryCode: string, clientIp?: string): string {
  const ipText = clientIp ? ` (IP ${clientIp})` : '';
  if (countryCode && countryCode !== 'UNKNOWN') {
    return `Access Restricted (US Only): Detected connection from ${countryCode}${ipText}, outside the United States. Connect a VPN routing to the United States (US) and click Re-check IP / VPN.`;
  }
  return `Access Restricted (US Only): Unable to confirm a United States IP address${ipText}. Disable any privacy blocker or connect a VPN routing to the United States (US) and click Re-check IP / VPN.`;
}

export function parseClientGeoProviderPayload(
  provider: GeoProviderName,
  payload: unknown
): ClientGeoCheckResult | null {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    return null;
  }
  const data = payload as Record<string, unknown>;

  if (provider === 'ipwho.is' && data.success === false) {
    return null;
  }

  let rawCountry: unknown;
  let clientIp: string | undefined;
  let region: string | undefined;
  let city: string | undefined;
  let isp: string | undefined;

  if (provider === 'country.is') {
    rawCountry = data.country;
    clientIp = cleanField(data.ip, 64);
  } else if (provider === 'geojs') {
    rawCountry = data.country_code || data.country;
    clientIp = cleanField(data.ip, 64);
    region = cleanField(data.region, 80);
    city = cleanField(data.city, 80);
    isp = cleanField(data.organization_name || data.organization, 120);
  } else {
    rawCountry = data.country_code;
    clientIp = cleanField(data.ip, 64);
    region = cleanField(data.region, 80);
    city = cleanField(data.city, 80);
    const conn =
      data.connection && typeof data.connection === 'object'
        ? (data.connection as Record<string, unknown>)
        : null;
    isp = conn ? cleanField(conn.isp || conn.org, 120) : undefined;
  }

  const countryCode = normalizeCountryCode(rawCountry);
  if (!countryCode) {
    return null;
  }

  const isUsResident = countryCode === 'US';
  return {
    isUsResident,
    countryCode,
    ...(clientIp ? { clientIp } : {}),
    ...(region ? { region } : {}),
    ...(city ? { city } : {}),
    ...(isp ? { isp } : {}),
    provider,
    reason: isUsResident
      ? `Verified United States connection${clientIp ? ` (${clientIp})` : ''}.`
      : buildNonUsRejectionReason(countryCode, clientIp),
  };
}

const CLIENT_GEO_PROVIDERS: Array<{ provider: GeoProviderName; url: string }> = [
  { provider: 'country.is', url: 'https://api.country.is/' },
  { provider: 'geojs', url: 'https://get.geojs.io/v1/ip/geo.json' },
  { provider: 'ipwho.is', url: 'https://ipwho.is/' },
];

export async function verifyClientUsGeoIp(timeoutMs = 5000): Promise<ClientGeoCheckResult> {
  for (const entry of CLIENT_GEO_PROVIDERS) {
    const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
    const timer = controller ? setTimeout(() => controller.abort(), timeoutMs) : null;
    try {
      const resp = await fetch(entry.url, {
        method: 'GET',
        headers: { Accept: 'application/json' },
        ...(controller ? { signal: controller.signal } : {}),
      });
      if (!resp.ok) continue;
      const json: unknown = await resp.json().catch(() => null);
      const parsed = parseClientGeoProviderPayload(entry.provider, json);
      if (parsed) {
        return parsed;
      }
    } catch {
      // Try next fallback provider
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  // Fail closed on public hosts when US residency cannot be verified
  return {
    isUsResident: false,
    countryCode: 'UNKNOWN',
    reason: buildNonUsRejectionReason('UNKNOWN'),
  };
}
