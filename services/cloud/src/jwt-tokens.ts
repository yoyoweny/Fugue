import {
  createHash,
  createHmac,
  createPublicKey,
  randomBytes,
  randomInt,
  randomUUID,
  scryptSync,
  sign as cryptoSign,
  timingSafeEqual,
  verify as cryptoVerify,
  type JsonWebKey
} from 'node:crypto';

export interface AccessTokenClaims {
  sub: string;
  email: string;
  iat: number;
  exp: number;
  jti: string;
}

export interface JwtHeader {
  alg?: string;
  kid?: string;
  typ?: string;
}

export function toBase64Url(input: Buffer | string): string {
  const buf = typeof input === 'string' ? Buffer.from(input, 'utf8') : input;
  return buf.toString('base64url');
}

export function fromBase64Url(value: string): Buffer {
  return Buffer.from(value, 'base64url');
}

export function sha256Hex(value: string): string {
  return createHash('sha256').update(value, 'utf8').digest('hex');
}

export function generateOpaqueToken(byteLength = 32): string {
  return randomBytes(byteLength).toString('base64url');
}

export function generateSixDigitOtp(): string {
  return String(randomInt(0, 1_000_000)).padStart(6, '0');
}

export function timingSafeEqualStrings(a: string, b: string): boolean {
  const bufA = Buffer.from(a, 'utf8');
  const bufB = Buffer.from(b, 'utf8');
  if (bufA.length !== bufB.length) {
    return false;
  }
  return timingSafeEqual(bufA, bufB);
}

export function hashPassword(password: string): string {
  const salt = randomBytes(16).toString('base64url');
  const derived = scryptSync(password, salt, 64, {
    N: 16_384,
    r: 8,
    p: 1
  }).toString('base64url');
  return `scrypt$16384$8$1$${salt}$${derived}`;
}

export function verifyPassword(password: string, storedHash: string): boolean {
  const parts = storedHash.split('$');
  if (parts.length !== 6 || parts[0] !== 'scrypt') {
    return false;
  }
  const n = Number.parseInt(parts[1] ?? '', 10);
  const r = Number.parseInt(parts[2] ?? '', 10);
  const p = Number.parseInt(parts[3] ?? '', 10);
  const salt = parts[4];
  const expectedBase64 = parts[5];
  if (
    !Number.isFinite(n) ||
    !Number.isFinite(r) ||
    !Number.isFinite(p) ||
    !salt ||
    !expectedBase64
  ) {
    return false;
  }
  try {
    const expected = Buffer.from(expectedBase64, 'base64url');
    const actual = scryptSync(password, salt, expected.length, { N: n, r, p });
    if (actual.length !== expected.length) {
      return false;
    }
    return timingSafeEqual(actual, expected);
  } catch {
    return false;
  }
}

export function signAccessToken(
  payload: { sub: string; email: string },
  signingKey: string,
  ttlSec: number,
  nowMs = Date.now()
): { token: string; expiresAt: number } {
  const iat = Math.floor(nowMs / 1000);
  const exp = iat + Math.max(1, Math.floor(ttlSec));
  const claims: AccessTokenClaims = {
    sub: payload.sub,
    email: payload.email,
    iat,
    exp,
    jti: randomUUID()
  };
  const headerB64 = toBase64Url(JSON.stringify({ alg: 'HS256', typ: 'JWT' }));
  const payloadB64 = toBase64Url(JSON.stringify(claims));
  const signingInput = `${headerB64}.${payloadB64}`;
  const sig = createHmac('sha256', signingKey).update(signingInput).digest();
  return {
    token: `${signingInput}.${toBase64Url(sig)}`,
    expiresAt: exp * 1000
  };
}

export function verifyAccessToken(
  token: string,
  signingKey: string,
  nowMs = Date.now()
): AccessTokenClaims | null {
  const segments = token.split('.');
  if (segments.length !== 3) {
    return null;
  }
  const headerB64 = segments[0];
  const payloadB64 = segments[1];
  const sigB64 = segments[2];
  if (!headerB64 || !payloadB64 || !sigB64) {
    return null;
  }

  let header: JwtHeader;
  try {
    header = JSON.parse(fromBase64Url(headerB64).toString('utf8')) as JwtHeader;
  } catch {
    return null;
  }
  if (header.alg !== 'HS256') {
    return null;
  }

  const signingInput = `${headerB64}.${payloadB64}`;
  const expectedSig = createHmac('sha256', signingKey).update(signingInput).digest();
  let actualSig: Buffer;
  try {
    actualSig = fromBase64Url(sigB64);
  } catch {
    return null;
  }
  if (actualSig.length !== expectedSig.length || !timingSafeEqual(actualSig, expectedSig)) {
    return null;
  }

  let parsed: Partial<AccessTokenClaims>;
  try {
    parsed = JSON.parse(fromBase64Url(payloadB64).toString('utf8')) as Partial<AccessTokenClaims>;
  } catch {
    return null;
  }
  if (
    typeof parsed.sub !== 'string' ||
    parsed.sub.length === 0 ||
    typeof parsed.email !== 'string' ||
    typeof parsed.iat !== 'number' ||
    typeof parsed.exp !== 'number' ||
    typeof parsed.jti !== 'string'
  ) {
    return null;
  }
  const nowSec = Math.floor(nowMs / 1000);
  if (parsed.exp <= nowSec) {
    return null;
  }
  return {
    sub: parsed.sub,
    email: parsed.email,
    iat: parsed.iat,
    exp: parsed.exp,
    jti: parsed.jti
  };
}

export function decodeJwtHeader(token: string): JwtHeader | null {
  const firstDot = token.indexOf('.');
  if (firstDot <= 0) {
    return null;
  }
  try {
    return JSON.parse(
      fromBase64Url(token.slice(0, firstDot)).toString('utf8')
    ) as JwtHeader;
  } catch {
    return null;
  }
}

/**
 * Signs an ES256 (ECDSA P-256 + SHA-256) JWT using RFC 7515 IEEE-P1363 raw `(r || s)`
 * signature encoding, compatible with Apple Sign-In client assertions and APNs HTTP/2.
 */
export function signEs256Jwt(params: {
  header: { kid: string; typ?: string };
  payload: Record<string, unknown>;
  privateKeyPem: string;
}): string {
  const headerObj: Record<string, string> = {
    alg: 'ES256',
    kid: params.header.kid
  };
  if (params.header.typ) {
    headerObj.typ = params.header.typ;
  }
  const headerB64 = toBase64Url(JSON.stringify(headerObj));
  const payloadB64 = toBase64Url(JSON.stringify(params.payload));
  const signingInput = `${headerB64}.${payloadB64}`;
  const signature = cryptoSign('sha256', Buffer.from(signingInput, 'utf8'), {
    key: params.privateKeyPem,
    dsaEncoding: 'ieee-p1363'
  });
  return `${signingInput}.${toBase64Url(signature)}`;
}

/**
 * Signs an RS256 (RSA PKCS#1 v1.5 + SHA-256) JWT (used for Google FCM Service Account assertions).
 */
export function signRs256Jwt(params: {
  header?: { kid?: string; typ?: string };
  payload: Record<string, unknown>;
  privateKeyPem: string;
}): string {
  const headerObj: Record<string, string> = {
    alg: 'RS256',
    typ: params.header?.typ ?? 'JWT'
  };
  if (params.header?.kid) {
    headerObj.kid = params.header.kid;
  }
  const headerB64 = toBase64Url(JSON.stringify(headerObj));
  const payloadB64 = toBase64Url(JSON.stringify(params.payload));
  const signingInput = `${headerB64}.${payloadB64}`;
  const signature = cryptoSign('RSA-SHA256', Buffer.from(signingInput, 'utf8'), params.privateKeyPem);
  return `${signingInput}.${toBase64Url(signature)}`;
}

function matchesExpectedClaim(
  actual: unknown,
  expected: string | readonly string[]
): boolean {
  const allowed = typeof expected === 'string' ? [expected] : expected;
  if (typeof actual === 'string') {
    return allowed.includes(actual);
  }
  if (Array.isArray(actual)) {
    return actual.some((item) => typeof item === 'string' && allowed.includes(item));
  }
  return false;
}

export function verifyJwtWithJwk<
  TPayload extends Record<string, unknown> = Record<string, unknown>
>(
  token: string,
  jwk: JsonWebKey,
  options: {
    expectedIss?: string | readonly string[];
    expectedAud?: string | readonly string[];
    nowMs?: number;
    clockSkewSec?: number;
    requireExp?: boolean;
  } = {}
): TPayload {
  const segments = token.split('.');
  if (segments.length !== 3) {
    throw new Error('Malformed JWT token');
  }
  const headerB64 = segments[0];
  const payloadB64 = segments[1];
  const sigB64 = segments[2];
  if (!headerB64 || !payloadB64 || !sigB64) {
    throw new Error('Malformed JWT segments');
  }

  const header = JSON.parse(fromBase64Url(headerB64).toString('utf8')) as JwtHeader;
  const alg = header.alg;
  if (alg !== 'RS256' && alg !== 'ES256') {
    throw new Error(`Unsupported JWT signing algorithm: ${String(alg)}`);
  }

  const publicKey = createPublicKey({ key: jwk, format: 'jwk' });
  const signingInput = Buffer.from(`${headerB64}.${payloadB64}`, 'utf8');
  const signature = fromBase64Url(sigB64);

  const verified =
    alg === 'ES256'
      ? cryptoVerify('sha256', signingInput, { key: publicKey, dsaEncoding: 'ieee-p1363' }, signature)
      : cryptoVerify('RSA-SHA256', signingInput, publicKey, signature);

  if (!verified) {
    throw new Error('Invalid JWT signature');
  }

  const payload = JSON.parse(fromBase64Url(payloadB64).toString('utf8')) as TPayload;
  const nowSec = Math.floor((options.nowMs ?? Date.now()) / 1000);
  const skew = options.clockSkewSec ?? 60;

  const requireExp = options.requireExp ?? true;
  if (requireExp) {
    if (typeof payload.exp !== 'number' || payload.exp + skew <= nowSec) {
      throw new Error('JWT token has expired');
    }
  } else if (typeof payload.exp === 'number' && payload.exp + skew <= nowSec) {
    throw new Error('JWT token has expired');
  } else if (typeof payload.iat !== 'number') {
    throw new Error('JWT token missing iat claim');
  }
  if (typeof payload.nbf === 'number' && payload.nbf - skew > nowSec) {
    throw new Error('JWT token is not yet valid');
  }
  if (
    options.expectedIss !== undefined &&
    !matchesExpectedClaim(payload.iss, options.expectedIss)
  ) {
    throw new Error('JWT issuer mismatch');
  }
  if (
    options.expectedAud !== undefined &&
    !matchesExpectedClaim(payload.aud, options.expectedAud)
  ) {
    throw new Error('JWT audience mismatch');
  }

  return payload;
}
