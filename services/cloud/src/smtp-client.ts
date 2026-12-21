import net from 'node:net';
import tls from 'node:tls';
import {
  assertSingleLineHeader,
  buildRfc5322Message,
  dotStuffSmtpBody,
  encodeRfc2047Subject,
  extractDomainFromEmail,
  extractEmailAddress
} from './smtp-mime.js';

export {
  buildRfc5322Message,
  dotStuffSmtpBody,
  encodeRfc2047Subject,
  extractDomainFromEmail,
  extractEmailAddress
};

export interface SmtpTransportConfig {
  host: string;
  port?: number;
  secure?: boolean;
  user?: string;
  pass?: string;
  ehloDomain?: string;
  timeoutMs?: number;
  tlsRejectUnauthorized?: boolean;
}

export interface SmtpEmailPayload {
  from: string;
  to: string;
  subject: string;
  text: string;
  html: string;
}

interface SmtpResponse {
  code: number;
  lines: string[];
}

type ActiveSocket = net.Socket | tls.TLSSocket;

function isLoopbackHost(host: string): boolean {
  const normalized = host.trim().toLowerCase();
  return normalized === '127.0.0.1' || normalized === '::1' || normalized === 'localhost';
}

function createSmtpLineReader() {
  let socket: ActiveSocket | null = null;
  let buffer = '';
  const pendingLines: string[] = [];
  let pendingWaiter:
    | { resolve: (line: string) => void; reject: (err: Error) => void }
    | null = null;
  let terminalError: Error | null = null;

  const failWaiter = (err: Error) => {
    terminalError = terminalError ?? err;
    if (pendingWaiter) {
      const waiter = pendingWaiter;
      pendingWaiter = null;
      waiter.reject(err);
    }
  };

  const onData = (chunk: Buffer | string) => {
    buffer += typeof chunk === 'string' ? chunk : chunk.toString('utf8');
    while (true) {
      const idx = buffer.indexOf('\n');
      if (idx < 0) {
        break;
      }
      const line = buffer.slice(0, idx).replace(/\r$/, '');
      buffer = buffer.slice(idx + 1);
      if (pendingWaiter) {
        const waiter = pendingWaiter;
        pendingWaiter = null;
        waiter.resolve(line);
      } else {
        pendingLines.push(line);
      }
    }
  };

  const onError = (err: Error) => failWaiter(err);
  const onClose = () => failWaiter(new Error('SMTP connection closed unexpectedly'));

  return {
    attach(nextSocket: ActiveSocket) {
      socket = nextSocket;
      terminalError = null;
      nextSocket.on('data', onData);
      nextSocket.on('error', onError);
      nextSocket.on('close', onClose);
    },
    detach() {
      if (!socket) return;
      socket.off('data', onData);
      socket.off('error', onError);
      socket.off('close', onClose);
      socket = null;
      buffer = '';
      pendingLines.length = 0;
    },
    async readResponse(): Promise<SmtpResponse> {
      const lines: string[] = [];
      while (true) {
        const line = await (async (): Promise<string> => {
          const queued = pendingLines.shift();
          if (queued !== undefined) return queued;
          if (terminalError) throw terminalError;
          return new Promise<string>((resolve, reject) => {
            pendingWaiter = { resolve, reject };
          });
        })();
        lines.push(line);
        const match = /^(\d{3})(?:([ -])(.*))?$/.exec(line);
        if (!match) {
          throw new Error(`Malformed SMTP response line: "${line}"`);
        }
        if (match[2] !== '-') {
          return { code: Number.parseInt(match[1]!, 10), lines };
        }
      }
    }
  };
}

function assertSmtpCode(res: SmtpResponse, expected: readonly number[], step: string): void {
  if (!expected.includes(res.code)) {
    throw new Error(`SMTP ${step} rejected with ${res.code}: ${res.lines.join(' | ')}`);
  }
}

function writeSmtp(socket: ActiveSocket, data: string): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    socket.write(data, 'utf8', (err) => (err ? reject(err) : resolve()));
  });
}

function parseCapabilities(ehloLines: readonly string[]): {
  startTls: boolean;
  authMethods: Set<string>;
} {
  let startTls = false;
  const authMethods = new Set<string>();
  for (const line of ehloLines.slice(1)) {
    const clean = line.replace(/^\d{3}[ -]/, '').trim().toUpperCase();
    if (!clean) continue;
    const tokens = clean.split(/[\s=]+/).filter((t) => t.length > 0);
    if (tokens[0] === 'STARTTLS') {
      startTls = true;
    } else if (tokens[0] === 'AUTH') {
      for (const method of tokens.slice(1)) {
        authMethods.add(method);
      }
    }
  }
  return { startTls, authMethods };
}

async function sendCommand(
  socket: ActiveSocket,
  reader: ReturnType<typeof createSmtpLineReader>,
  command: string,
  expected: readonly number[],
  step: string
): Promise<SmtpResponse> {
  await writeSmtp(socket, `${command}\r\n`);
  const res = await reader.readResponse();
  assertSmtpCode(res, expected, step);
  return res;
}

/**
 * Sends a single RFC 5322 email via plain SMTP (port 25 loopback), STARTTLS (587), or SMTPS (465).
 */
export async function sendSmtpMail(
  config: SmtpTransportConfig,
  payload: SmtpEmailPayload
): Promise<void> {
  const host = assertSingleLineHeader(config.host, 'SMTP host');
  if (!host) {
    throw new Error('SMTP host must be a non-empty hostname or IP');
  }
  const port = config.port ?? 25;
  const secure = config.secure ?? false;
  const timeoutMs = Math.max(50, config.timeoutMs ?? 15_000);
  const ehloDomain =
    assertSingleLineHeader(config.ehloDomain ?? '', 'SMTP EHLO domain') ||
    extractDomainFromEmail(payload.from);
  const envelopeFrom = extractEmailAddress(payload.from);
  const envelopeTo = extractEmailAddress(payload.to);
  const rejectUnauthorized = config.tlsRejectUnauthorized ?? true;
  const servernameOpt = net.isIP(host) ? {} : { servername: host };

  const reader = createSmtpLineReader();
  const socketHolder: { current: ActiveSocket | null } = { current: null };
  let timer: ReturnType<typeof setTimeout> | null = null;

  const raceTimeout = <T>(promise: Promise<T>): Promise<T> =>
    new Promise<T>((resolve, reject) => {
      timer = setTimeout(() => {
        const err = new Error(`SMTP transport timed out after ${timeoutMs}ms`);
        socketHolder.current?.destroy(err);
        reject(err);
      }, timeoutMs);
      promise.then(
        (v) => {
          if (timer) clearTimeout(timer);
          timer = null;
          resolve(v);
        },
        (err) => {
          if (timer) clearTimeout(timer);
          timer = null;
          reject(err);
        }
      );
    });

  const runSession = async (): Promise<void> => {
    const initialSocket: ActiveSocket = secure
      ? tls.connect({ host, port, ...servernameOpt, rejectUnauthorized })
      : net.createConnection({ host, port });
    socketHolder.current = initialSocket;
    reader.attach(initialSocket);

    await new Promise<void>((resolve, reject) => {
      const eventName = secure ? 'secureConnect' : 'connect';
      const onReady = () => {
        initialSocket.off('error', onErr);
        resolve();
      };
      const onErr = (err: Error) => {
        initialSocket.off(eventName, onReady);
        reject(err);
      };
      initialSocket.once(eventName, onReady);
      initialSocket.once('error', onErr);
    });

    let activeSocket: ActiveSocket = initialSocket;
    assertSmtpCode(await reader.readResponse(), [220], 'greeting');
    let ehloRes = await sendCommand(activeSocket, reader, `EHLO ${ehloDomain}`, [250], 'EHLO');
    let caps = parseCapabilities(ehloRes.lines);

    if (!secure && caps.startTls && (port === 587 || !isLoopbackHost(host))) {
      await sendCommand(activeSocket, reader, 'STARTTLS', [220], 'STARTTLS');
      const rawSocket = activeSocket;
      reader.detach();
      const tlsSocket = tls.connect({
        socket: rawSocket,
        ...servernameOpt,
        rejectUnauthorized
      });
      activeSocket = tlsSocket;
      socketHolder.current = tlsSocket;
      reader.attach(tlsSocket);
      await new Promise<void>((resolve, reject) => {
        tlsSocket.once('secureConnect', resolve);
        tlsSocket.once('error', reject);
      });
      ehloRes = await sendCommand(activeSocket, reader, `EHLO ${ehloDomain}`, [250], 'EHLO after STARTTLS');
      caps = parseCapabilities(ehloRes.lines);
    }

    if (config.user !== undefined && config.pass !== undefined && config.user.length > 0) {
      if (!caps.authMethods.has('PLAIN') && caps.authMethods.has('LOGIN')) {
        await sendCommand(activeSocket, reader, 'AUTH LOGIN', [334], 'AUTH LOGIN');
        await sendCommand(
          activeSocket,
          reader,
          Buffer.from(config.user, 'utf8').toString('base64'),
          [334],
          'AUTH LOGIN username'
        );
        await sendCommand(
          activeSocket,
          reader,
          Buffer.from(config.pass, 'utf8').toString('base64'),
          [235],
          'AUTH LOGIN password'
        );
      } else {
        const token = Buffer.from(`\0${config.user}\0${config.pass}`, 'utf8').toString('base64');
        await sendCommand(activeSocket, reader, `AUTH PLAIN ${token}`, [235], 'AUTH PLAIN');
      }
    }

    await sendCommand(activeSocket, reader, `MAIL FROM:<${envelopeFrom}>`, [250], 'MAIL FROM');
    await sendCommand(activeSocket, reader, `RCPT TO:<${envelopeTo}>`, [250, 251], 'RCPT TO');
    await sendCommand(activeSocket, reader, 'DATA', [354], 'DATA');

    const rfc5322 = buildRfc5322Message({
      from: payload.from,
      to: payload.to,
      subject: payload.subject,
      text: payload.text,
      html: payload.html,
      ehloDomain
    });
    const stuffed = dotStuffSmtpBody(rfc5322);
    const bodyWithTerminator = stuffed.endsWith('\r\n')
      ? `${stuffed}.\r\n`
      : `${stuffed}\r\n.\r\n`;
    await writeSmtp(activeSocket, bodyWithTerminator);
    assertSmtpCode(await reader.readResponse(), [250], 'DATA end');

    try {
      await sendCommand(activeSocket, reader, 'QUIT', [221], 'QUIT');
    } catch {
      // Ignore QUIT failures after server has accepted the message body.
    }
  };

  try {
    await raceTimeout(runSession());
  } finally {
    if (timer) {
      clearTimeout(timer);
      timer = null;
    }
    reader.detach();
    const sock = socketHolder.current;
    if (sock && !sock.destroyed) {
      sock.end();
      sock.destroy();
    }
  }
}
