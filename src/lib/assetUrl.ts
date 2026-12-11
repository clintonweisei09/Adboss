export function resolvePublicAssetUrl(
  assetPath: string,
  baseUrl: string = import.meta.env?.BASE_URL ?? '/'
): string {
  const cleanAsset = assetPath.replace(/^\/+/, '');
  const trimmedBase = (baseUrl || '/').trim();
  const normalizedBase = trimmedBase.endsWith('/') ? trimmedBase : `${trimmedBase}/`;
  return `${normalizedBase}${cleanAsset}`;
}
