import crypto from 'node:crypto';

const GOOGLE_JWKS_URL = 'https://www.googleapis.com/oauth2/v3/certs';
const VALID_GOOGLE_ISSUERS = new Set(['https://accounts.google.com', 'accounts.google.com']);
const DEFAULT_JWKS_TTL_MS = 3600 * 1000;

export interface VerifiedGoogleProfile {
  sub: string;
  email: string;
  fullName: string;
  picture: string | null;
  nonce?: string | null;
}

export class GoogleTokenError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'GoogleTokenError';
  }
}

interface GoogleJwk extends crypto.JsonWebKey {
  kid?: string;
  alg?: string;
  use?: string;
}

interface JwksCacheEntry {
  keys: GoogleJwk[];
  expiresAtMs: number;
}

let jwksCache: JwksCacheEntry | null = null;

export function clearGoogleJwksCache(): void {
  jwksCache = null;
}

function parseJsonBase64Url<T>(segment: string, label: string): T {
  try {
    const decoded = Buffer.from(segment, 'base64url').toString('utf8');
    const parsed: unknown = JSON.parse(decoded);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw new Error('Not a JSON object');
    }
    return parsed as T;
  } catch {
    throw new GoogleTokenError(`Malformed Google ID token ${label}`);
  }
}

function parseMaxAgeMs(cacheControlHeader: string | null): number {
  if (!cacheControlHeader) return DEFAULT_JWKS_TTL_MS;
  const match = /max-age=(\d+)/i.exec(cacheControlHeader);
  if (!match?.[1]) return DEFAULT_JWKS_TTL_MS;
  const seconds = Number(match[1]);
  if (!Number.isFinite(seconds) || seconds <= 0) return DEFAULT_JWKS_TTL_MS;
  return seconds * 1000;
}

async function fetchGoogleJwks(
  fetchImpl: typeof fetch,
  nowMs: number,
  forceRefresh = false,
): Promise<GoogleJwk[]> {
  if (!forceRefresh && jwksCache && jwksCache.expiresAtMs > nowMs) {
    return jwksCache.keys;
  }

  let response: Response;
  try {
    response = await fetchImpl(GOOGLE_JWKS_URL);
  } catch {
    throw new GoogleTokenError('Unable to reach Google certificate service');
  }

  if (!response.ok) {
    throw new GoogleTokenError('Failed to fetch Google signing certificates');
  }

  let body: unknown;
  try {
    body = await response.json();
  } catch {
    throw new GoogleTokenError('Invalid Google certificate response');
  }

  const keys =
    body && typeof body === 'object' && Array.isArray((body as { keys?: unknown }).keys)
      ? ((body as { keys: unknown[] }).keys.filter(
          (k): k is GoogleJwk => Boolean(k && typeof k === 'object'),
        ) as GoogleJwk[])
      : [];

  if (keys.length === 0) {
    throw new GoogleTokenError('No signing keys returned by Google');
  }

  const ttlMs = parseMaxAgeMs(response.headers?.get?.('cache-control') ?? null);
  jwksCache = { keys, expiresAtMs: nowMs + ttlMs };
  return keys;
}

function constantTimeEqualUtf8(a: string, b: string): boolean {
  const bufA = Buffer.from(a, 'utf8');
  const bufB = Buffer.from(b, 'utf8');
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

export async function verifyGoogleIdToken(
  idToken: string,
  expectedClientId: string,
  options?: { fetchImpl?: typeof fetch; nowMs?: number; expectedNonce?: string },
): Promise<VerifiedGoogleProfile> {
  if (!idToken || typeof idToken !== 'string') {
    throw new GoogleTokenError('Missing Google ID token');
  }
  if (!expectedClientId) {
    throw new GoogleTokenError('Missing expected Google Client ID');
  }

  const segments = idToken.split('.');
  if (segments.length !== 3 || segments.some((s) => s.length === 0)) {
    throw new GoogleTokenError('Invalid JWT format');
  }

  const [headerB64, payloadB64, sigB64] = segments as [string, string, string];
  const header = parseJsonBase64Url<{ alg?: unknown; kid?: unknown }>(headerB64, 'header');
  const payload = parseJsonBase64Url<{
    aud?: unknown;
    iss?: unknown;
    exp?: unknown;
    sub?: unknown;
    email?: unknown;
    email_verified?: unknown;
    name?: unknown;
    picture?: unknown;
    nonce?: unknown;
  }>(payloadB64, 'payload');

  if (header.alg !== 'RS256') {
    throw new GoogleTokenError('Unsupported Google token algorithm');
  }
  if (typeof header.kid !== 'string' || header.kid.trim() === '') {
    throw new GoogleTokenError('Missing Google key identifier');
  }

  const fetchImpl = options?.fetchImpl ?? fetch;
  const nowMs = options?.nowMs ?? Date.now();

  let keys = await fetchGoogleJwks(fetchImpl, nowMs, false);
  let jwk = keys.find((k) => k.kid === header.kid);
  if (!jwk) {
    keys = await fetchGoogleJwks(fetchImpl, nowMs, true);
    jwk = keys.find((k) => k.kid === header.kid);
  }
  if (!jwk) {
    throw new GoogleTokenError('Unknown Google signing key');
  }

  let signatureValid = false;
  try {
    const publicKey = crypto.createPublicKey({ key: jwk, format: 'jwk' });
    signatureValid = crypto.verify(
      'RSA-SHA256',
      Buffer.from(`${headerB64}.${payloadB64}`, 'utf8'),
      publicKey,
      Buffer.from(sigB64, 'base64url'),
    );
  } catch {
    throw new GoogleTokenError('Failed to verify Google ID token signature');
  }

  if (!signatureValid) {
    throw new GoogleTokenError('Invalid Google ID token signature');
  }

  const audMatches =
    typeof payload.aud === 'string'
      ? payload.aud === expectedClientId
      : Array.isArray(payload.aud)
        ? payload.aud.includes(expectedClientId)
        : false;
  if (!audMatches) {
    throw new GoogleTokenError('Google token audience mismatch');
  }

  if (typeof payload.iss !== 'string' || !VALID_GOOGLE_ISSUERS.has(payload.iss)) {
    throw new GoogleTokenError('Invalid Google token issuer');
  }

  if (typeof payload.exp !== 'number' || !Number.isFinite(payload.exp) || payload.exp * 1000 <= nowMs) {
    throw new GoogleTokenError('Google ID token has expired');
  }

  if (typeof payload.sub !== 'string' || payload.sub.trim() === '') {
    throw new GoogleTokenError('Missing Google subject identifier');
  }

  if (
    typeof payload.email !== 'string' ||
    payload.email.trim() === '' ||
    payload.email_verified !== true
  ) {
    throw new GoogleTokenError('Google account email is missing or unverified');
  }

  const normalizedEmail = payload.email.trim().toLowerCase();
  if (options?.expectedNonce) {
    const tokenNonce = typeof payload.nonce === 'string' ? payload.nonce : '';
    const hashedExpected = crypto
      .createHash('sha256')
      .update(options.expectedNonce, 'utf8')
      .digest('hex');
    const nonceMatches =
      tokenNonce.length > 0 &&
      (constantTimeEqualUtf8(tokenNonce, options.expectedNonce) ||
        constantTimeEqualUtf8(tokenNonce.toLowerCase(), hashedExpected.toLowerCase()));
    if (!nonceMatches) {
      throw new GoogleTokenError('Google ID token nonce mismatch');
    }
  }

  const fullName =
    typeof payload.name === 'string' && payload.name.trim() !== ''
      ? payload.name.trim()
      : normalizedEmail.split('@')[0]!;
  const picture = typeof payload.picture === 'string' && payload.picture.trim() !== ''
    ? payload.picture
    : null;

  return {
    sub: payload.sub,
    email: normalizedEmail,
    fullName,
    picture,
    ...(typeof payload.nonce === 'string' ? { nonce: payload.nonce } : {}),
  };
}
