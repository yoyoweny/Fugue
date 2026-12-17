import { promises as dns } from 'node:dns';
import type { LookupAddress } from 'node:dns';
import type {
  DnsLookupFn,
  ResolvedPublicHostResult,
  UrlValidationResult
} from './types.js';

function parseIpv4Octets(host: string): [number, number, number, number] | null {
  const parts = host.split('.');
  if (parts.length !== 4) {
    return null;
  }
  const octets: number[] = [];
  for (const part of parts) {
    if (!/^\d{1,3}$/.test(part)) {
      return null;
    }
    const n = Number.parseInt(part, 10);
    if (!Number.isInteger(n) || n < 0 || n > 255) {
      return null;
    }
    octets.push(n);
  }
  return [octets[0]!, octets[1]!, octets[2]!, octets[3]!];
}

function isBlockedIpv4(octets: readonly [number, number, number, number]): string | null {
  const [a, b] = octets;
  if (a === 0) {
    return 'IPv4 0.0.0.0/8 (unspecified/local network)';
  }
  if (a === 127) {
    return 'IPv4 loopback (127.0.0.0/8)';
  }
  if (a === 10) {
    return 'IPv4 private network (10.0.0.0/8)';
  }
  if (a === 172 && b >= 16 && b <= 31) {
    return 'IPv4 private network (172.16.0.0/12)';
  }
  if (a === 192 && b === 168) {
    return 'IPv4 private network (RFC1918 class C /16)';
  }
  if (a === 169 && b === 254) {
    return 'IPv4 link-local / metadata range (169.254.0.0/16)';
  }
  if (a === 100 && b >= 64 && b <= 127) {
    return 'IPv4 carrier-grade NAT range (100.64.0.0/10)';
  }
  return null;
}

function parseIpv6Hextets(rawHost: string): number[] | null {
  const zoneIdx = rawHost.indexOf('%');
  const addr = (zoneIdx === -1 ? rawHost : rawHost.slice(0, zoneIdx)).toLowerCase();
  if (!addr.includes(':')) {
    return null;
  }

  const doubleColonParts = addr.split('::');
  if (doubleColonParts.length > 2) {
    return null;
  }

  const parseSegment = (segment: string): number[] | null => {
    if (segment.length === 0) {
      return [];
    }
    const tokens = segment.split(':');
    const out: number[] = [];
    for (let i = 0; i < tokens.length; i += 1) {
      const token = tokens[i]!;
      if (token.includes('.')) {
        if (i !== tokens.length - 1) {
          return null;
        }
        const ipv4 = parseIpv4Octets(token);
        if (!ipv4) {
          return null;
        }
        out.push((ipv4[0] << 8) | ipv4[1], (ipv4[2] << 8) | ipv4[3]);
      } else {
        if (!/^[0-9a-f]{1,4}$/.test(token)) {
          return null;
        }
        out.push(Number.parseInt(token, 16));
      }
    }
    return out;
  };

  const left = parseSegment(doubleColonParts[0] ?? '');
  if (!left) {
    return null;
  }

  if (doubleColonParts.length === 1) {
    return left.length === 8 ? left : null;
  }

  const right = parseSegment(doubleColonParts[1] ?? '');
  if (!right) {
    return null;
  }

  const missing = 8 - (left.length + right.length);
  if (missing < 1) {
    return null;
  }

  return [...left, ...new Array<number>(missing).fill(0), ...right];
}

function isBlockedIpv6(hextets: readonly number[]): string | null {
  if (hextets.length !== 8) {
    return 'Invalid IPv6 address';
  }
  const h0 = hextets[0]!;
  const h1 = hextets[1]!;
  const h2 = hextets[2]!;
  const h3 = hextets[3]!;
  const h4 = hextets[4]!;
  const h5 = hextets[5]!;
  const h6 = hextets[6]!;
  const h7 = hextets[7]!;

  // :: (unspecified) and ::1 (loopback)
  if (h0 === 0 && h1 === 0 && h2 === 0 && h3 === 0 && h4 === 0 && h5 === 0 && h6 === 0) {
    if (h7 === 0) {
      return 'IPv6 unspecified address (::)';
    }
    if (h7 === 1) {
      return 'IPv6 loopback address (::1)';
    }
  }

  // fc00::/7 (Unique Local Addresses: fc00:: - fdff::)
  if ((h0 & 0xfe00) === 0xfc00) {
    return 'IPv6 unique local private range (fc00::/7)';
  }

  // fe80::/10 (Link-local)
  if ((h0 & 0xffc0) === 0xfe80) {
    return 'IPv6 link-local range (fe80::/10)';
  }

  // ::ffff:0:0/96 (IPv4-mapped IPv6)
  if (h0 === 0 && h1 === 0 && h2 === 0 && h3 === 0 && h4 === 0 && h5 === 0xffff) {
    const mapped: [number, number, number, number] = [
      (h6 >> 8) & 0xff,
      h6 & 0xff,
      (h7 >> 8) & 0xff,
      h7 & 0xff
    ];
    const v4Blocked = isBlockedIpv4(mapped);
    if (v4Blocked) {
      return `IPv4-mapped IPv6 (${v4Blocked})`;
    }
  }

  // 64:ff9b::/96 (NAT64 well-known prefix)
  if (h0 === 0x0064 && h1 === 0xff9b && h2 === 0 && h3 === 0 && h4 === 0 && h5 === 0) {
    const mapped: [number, number, number, number] = [
      (h6 >> 8) & 0xff,
      h6 & 0xff,
      (h7 >> 8) & 0xff,
      h7 & 0xff
    ];
    const v4Blocked = isBlockedIpv4(mapped);
    if (v4Blocked) {
      return `NAT64 IPv6 (${v4Blocked})`;
    }
  }

  return null;
}

/**
 * Checks whether an IPv4 or IPv6 literal belongs to any private, loopback, link-local,
 * carrier-grade NAT, unspecified, or metadata-service address block (`SEC-02`).
 * Returns a human-readable block reason, or `null` if the IP is publicly routable.
 */
export function isPrivateOrReservedIp(rawIp: string): string | null {
  const unwrapped =
    rawIp.startsWith('[') && rawIp.endsWith(']') ? rawIp.slice(1, -1) : rawIp;
  const trimmed = unwrapped.trim();
  if (!trimmed) {
    return 'Empty IP address';
  }
  if (trimmed.includes(':')) {
    const hextets = parseIpv6Hextets(trimmed);
    if (!hextets) {
      return `Unparseable IPv6 address "${trimmed}"`;
    }
    return isBlockedIpv6(hextets);
  }
  const ipv4 = parseIpv4Octets(trimmed);
  if (!ipv4) {
    return `Unparseable IP address "${trimmed}"`;
  }
  return isBlockedIpv4(ipv4);
}

/**
 * Resolves a public URL's hostname via DNS (`all: true`) and enforces that EVERY
 * returned IPv4/IPv6 record passes `!isPrivateOrReservedIp(ip)` to block DNS Rebinding.
 */
export async function resolveAndValidatePublicHost(
  url: URL,
  dnsLookupImpl?: DnsLookupFn
): Promise<ResolvedPublicHostResult> {
  const rawHost = url.hostname.toLowerCase();
  const unwrapped =
    rawHost.startsWith('[') && rawHost.endsWith(']') ? rawHost.slice(1, -1) : rawHost;
  const normalizedHost = unwrapped.replace(/\.+$/, '');

  if (!normalizedHost) {
    return { ok: false, reason: 'URL is missing a valid hostname.' };
  }

  if (normalizedHost.includes(':')) {
    const v6Reason = isPrivateOrReservedIp(normalizedHost);
    if (v6Reason) {
      return { ok: false, reason: `Blocked ${v6Reason}.` };
    }
    return { ok: true, addresses: [{ address: normalizedHost, family: 6 }] };
  }
  const literalV4 = parseIpv4Octets(normalizedHost);
  if (literalV4) {
    const v4Reason = isBlockedIpv4(literalV4);
    if (v4Reason) {
      return { ok: false, reason: `Blocked ${v4Reason}.` };
    }
    return { ok: true, addresses: [{ address: normalizedHost, family: 4 }] };
  }

  const lookupFn: DnsLookupFn =
    dnsLookupImpl ?? ((host) => dns.lookup(host, { all: true }));

  let addresses: LookupAddress[];
  try {
    addresses = await lookupFn(normalizedHost);
  } catch (err) {
    const detail = err instanceof Error ? err.message : String(err);
    return { ok: false, reason: `DNS resolution failed for "${normalizedHost}": ${detail}` };
  }

  if (!Array.isArray(addresses) || addresses.length === 0) {
    return { ok: false, reason: `DNS lookup returned no addresses for "${normalizedHost}".` };
  }

  for (const entry of addresses) {
    const blockedReason = isPrivateOrReservedIp(entry.address);
    if (blockedReason) {
      return {
        ok: false,
        reason: `DNS resolved "${normalizedHost}" to blocked address ${entry.address} (${blockedReason}).`
      };
    }
  }

  return { ok: true, addresses };
}

/**
 * Validates that a URL is a well-formed `http:` or `https:` URL with a non-empty host.
 * Allows `localhost` for user-facing UI actions such as `open_url` into the Preview panel.
 */
export function validateOpenableHttpUrl(rawUrl: string): UrlValidationResult {
  const trimmed = rawUrl.trim();
  if (!trimmed) {
    return { ok: false, reason: 'URL must not be empty.' };
  }
  if (/[\u0000-\u001f\u007f\s]/.test(trimmed)) {
    return { ok: false, reason: 'URL contains whitespace or control characters.' };
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return { ok: false, reason: `Malformed URL: "${trimmed}".` };
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return {
      ok: false,
      reason: `Unsupported URL scheme "${parsed.protocol}" — only http:// and https:// are permitted.`
    };
  }

  if (!parsed.hostname) {
    return { ok: false, reason: 'URL is missing a hostname.' };
  }

  return { ok: true, url: parsed };
}

/**
 * Strict SSRF guard for `web_fetch`: allows ONLY public `http://` and `https://` targets and
 * rejects localhost, loopback, RFC1918 private networks, link-local / cloud metadata ranges,
 * unspecified addresses, and private IPv6 / IPv4-mapped IPv6 targets.
 */
export function validatePublicHttpUrl(rawUrl: string): UrlValidationResult {
  const base = validateOpenableHttpUrl(rawUrl);
  if (!base.ok) {
    return base;
  }

  const parsed = base.url;
  const rawHost = parsed.hostname.toLowerCase();
  const unwrapped =
    rawHost.startsWith('[') && rawHost.endsWith(']') ? rawHost.slice(1, -1) : rawHost;
  const normalizedHost = unwrapped.replace(/\.+$/, '');

  if (!normalizedHost) {
    return { ok: false, reason: 'URL is missing a valid hostname.' };
  }

  if (normalizedHost === 'localhost' || normalizedHost.endsWith('.localhost')) {
    return { ok: false, reason: `Blocked local hostname "${normalizedHost}".` };
  }

  if (normalizedHost.includes(':')) {
    const hextets = parseIpv6Hextets(normalizedHost);
    if (!hextets) {
      return { ok: false, reason: `Blocked unparseable IPv6 host "${normalizedHost}".` };
    }
    const v6Reason = isBlockedIpv6(hextets);
    if (v6Reason) {
      return { ok: false, reason: `Blocked ${v6Reason}.` };
    }
    return { ok: true, url: parsed };
  }

  const ipv4 = parseIpv4Octets(normalizedHost);
  if (ipv4) {
    const v4Reason = isBlockedIpv4(ipv4);
    if (v4Reason) {
      return { ok: false, reason: `Blocked ${v4Reason}.` };
    }
  }

  return { ok: true, url: parsed };
}
