import { randomBytes, randomUUID } from 'node:crypto';

const SAFE_DOMAIN_RE = /^[A-Za-z0-9.-]+$/;

/**
 * Ensures SMTP header/host values contain no CR, LF, or NUL injection characters.
 */
export function assertSingleLineHeader(value: string, label: string): string {
  if (/[\r\n\0]/.test(value)) {
    throw new Error(`Invalid SMTP ${label}: line breaks are not allowed`);
  }
  return value.trim();
}

/**
 * Extracts a bare `local@domain` email address from a display header or raw address.
 */
export function extractEmailAddress(headerAddr: string): string {
  const single = assertSingleLineHeader(headerAddr, 'address');
  const angleMatch = /<([^<>]+)>/.exec(single);
  const candidate = (angleMatch ? angleMatch[1] : single)?.trim() ?? '';
  if (!candidate || /[\s<>]/.test(candidate) || !candidate.includes('@')) {
    throw new Error(`Invalid SMTP email address: "${headerAddr}"`);
  }
  return candidate;
}

/**
 * Derives a valid EHLO/Message-ID domain from an email address or falls back to `localhost`.
 */
export function extractDomainFromEmail(headerAddr: string): string {
  try {
    const email = extractEmailAddress(headerAddr);
    const atIndex = email.lastIndexOf('@');
    const domain = atIndex >= 0 ? email.slice(atIndex + 1).trim().toLowerCase() : '';
    if (domain.length > 0 && SAFE_DOMAIN_RE.test(domain) && /[A-Za-z]/.test(domain)) {
      return domain;
    }
  } catch {
    // Fall back to localhost when EMAIL_FROM is empty or malformed.
  }
  return 'localhost';
}

/**
 * Encodes a UTF-8 header value using RFC 2047 Base64 chunks split only on codepoint boundaries.
 */
export function encodeRfc2047Subject(subject: string): string {
  const clean = assertSingleLineHeader(subject, 'subject');
  if (!clean) {
    return '';
  }
  const chunks: string[] = [];
  let current = '';
  let currentBytes = 0;

  for (const ch of clean) {
    const chBytes = Buffer.byteLength(ch, 'utf8');
    if (currentBytes > 0 && currentBytes + chBytes > 45) {
      chunks.push(`=?UTF-8?B?${Buffer.from(current, 'utf8').toString('base64')}?=`);
      current = ch;
      currentBytes = chBytes;
    } else {
      current += ch;
      currentBytes += chBytes;
    }
  }
  if (current.length > 0) {
    chunks.push(`=?UTF-8?B?${Buffer.from(current, 'utf8').toString('base64')}?=`);
  }
  return chunks.join('\r\n ');
}

function formatFromHeader(fromAddr: string): string {
  const clean = assertSingleLineHeader(fromAddr, 'From header');
  const angleMatch = /^(.+?)\s*<([^<>]+)>$/.exec(clean);
  if (!angleMatch) {
    return clean;
  }
  const displayName = angleMatch[1]?.trim().replace(/^"(.*)"$/, '$1') ?? '';
  const email = extractEmailAddress(angleMatch[2] ?? '');
  if (!displayName) {
    return `<${email}>`;
  }
  if (/[^\x20-\x7e]/.test(displayName)) {
    return `${encodeRfc2047Subject(displayName)} <${email}>`;
  }
  return `${displayName} <${email}>`;
}

/**
 * Applies SMTP dot-stuffing and CRLF line-ending normalization to a DATA body.
 */
export function dotStuffSmtpBody(raw: string): string {
  const normalized = raw.replace(/\r\n/g, '\n').replace(/\r/g, '\n');
  return normalized
    .split('\n')
    .map((line) => (line.startsWith('.') ? `.${line}` : line))
    .join('\r\n');
}

/**
 * Builds an RFC 5322 `multipart/alternative` message containing both plain-text and HTML parts.
 */
export function buildRfc5322Message(params: {
  from: string;
  to: string;
  subject: string;
  text: string;
  html: string;
  ehloDomain: string;
  date?: Date;
  messageId?: string;
}): string {
  const ehloDomain = assertSingleLineHeader(params.ehloDomain, 'ehloDomain') || 'localhost';
  const toEmail = extractEmailAddress(params.to);
  const fromHeader = formatFromHeader(params.from);
  const messageId = params.messageId
    ? assertSingleLineHeader(params.messageId, 'Message-ID')
    : `<${randomUUID()}@${ehloDomain}>`;
  const boundary = `----=_FuguePart_${randomBytes(12).toString('hex')}`;
  const dateHeader = (params.date ?? new Date()).toUTCString();

  const headers = [
    `From: ${fromHeader}`,
    `To: ${toEmail}`,
    `Subject: ${encodeRfc2047Subject(params.subject)}`,
    `Date: ${dateHeader}`,
    `Message-ID: ${messageId}`,
    'MIME-Version: 1.0',
    `Content-Type: multipart/alternative; boundary="${boundary}"`
  ];

  const textBody = params.text.replace(/\r\n/g, '\n').replace(/\r/g, '\n').replace(/\n/g, '\r\n');
  const htmlBody = params.html.replace(/\r\n/g, '\n').replace(/\r/g, '\n').replace(/\n/g, '\r\n');

  const parts = [
    `--${boundary}`,
    'Content-Type: text/plain; charset=UTF-8',
    'Content-Transfer-Encoding: 8bit',
    '',
    textBody,
    `--${boundary}`,
    'Content-Type: text/html; charset=UTF-8',
    'Content-Transfer-Encoding: 8bit',
    '',
    htmlBody,
    `--${boundary}--`,
    ''
  ];

  return `${headers.join('\r\n')}\r\n\r\n${parts.join('\r\n')}`;
}
