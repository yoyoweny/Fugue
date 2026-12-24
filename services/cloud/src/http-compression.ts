import type { IncomingMessage, ServerResponse } from 'node:http';
import { createGunzip, gzipSync } from 'node:zlib';
import { CloudHttpError } from './types.js';

export const HTTP_GZIP_THRESHOLD_BYTES = 1024;

function createPayloadTooLargeError(message: string, maxBytes: number): CloudHttpError {
  return new CloudHttpError(413, 'payload_too_large', message, {
    code: 'PAYLOAD_TOO_LARGE',
    maxBytes
  });
}

function parseContentLengthHeader(req: IncomingMessage): number | null {
  const raw = req.headers['content-length'];
  const value = Array.isArray(raw) ? raw[0] : raw;
  if (typeof value !== 'string') {
    return null;
  }
  const trimmed = value.trim();
  if (!/^\d+$/.test(trimmed)) {
    return null;
  }
  const parsed = Number.parseInt(trimmed, 10);
  return Number.isSafeInteger(parsed) ? parsed : null;
}

/**
 * Checks whether the request's `Accept-Encoding` header permits `gzip` responses.
 */
export function acceptsGzipEncoding(acceptEncoding: string | string[] | undefined): boolean {
  if (!acceptEncoding) {
    return false;
  }
  const raw = Array.isArray(acceptEncoding) ? acceptEncoding.join(',') : acceptEncoding;
  for (const part of raw.split(',')) {
    const segments = part.trim().toLowerCase().split(';');
    const token = segments[0]?.trim();
    if (token !== 'gzip' && token !== 'x-gzip') {
      continue;
    }
    let disabled = false;
    for (const param of segments.slice(1)) {
      const [k, v] = param.split('=');
      if (k?.trim() === 'q' && v !== undefined) {
        const qVal = Number.parseFloat(v.trim());
        if (Number.isFinite(qVal) && qVal <= 0) {
          disabled = true;
        }
      }
    }
    if (!disabled) {
      return true;
    }
  }
  return false;
}

/**
 * Appends a header name to HTTP `Vary` without duplicating existing entries.
 */
export function appendVaryHeader(res: ServerResponse, headerName: string): void {
  const existing = res.getHeader('Vary');
  const tokens: string[] = [];
  if (typeof existing === 'string') {
    for (const part of existing.split(',')) {
      const trimmed = part.trim();
      if (trimmed) tokens.push(trimmed);
    }
  } else if (Array.isArray(existing)) {
    for (const entry of existing) {
      for (const part of String(entry).split(',')) {
        const trimmed = part.trim();
        if (trimmed) tokens.push(trimmed);
      }
    }
  }
  if (!tokens.some((t) => t.toLowerCase() === headerName.toLowerCase())) {
    tokens.push(headerName);
  }
  res.setHeader('Vary', tokens.join(', '));
}

/**
 * Compresses large JSON response payloads with gzip when accepted by the client.
 */
export function maybeCompressJsonResponse(
  req: IncomingMessage,
  res: ServerResponse,
  jsonBuffer: Buffer
): Buffer {
  if (jsonBuffer.length > HTTP_GZIP_THRESHOLD_BYTES) {
    appendVaryHeader(res, 'Accept-Encoding');
    if (acceptsGzipEncoding(req.headers['accept-encoding'])) {
      const compressed = gzipSync(jsonBuffer);
      if (compressed.length < jsonBuffer.length) {
        res.setHeader('Content-Encoding', 'gzip');
        res.setHeader('Content-Length', String(compressed.length));
        return compressed;
      }
    }
  }
  res.setHeader('Content-Length', String(jsonBuffer.length));
  return jsonBuffer;
}

function readPlainBodyWithLimit(req: IncomingMessage, maxBytes: number): Promise<string> {
  const declaredLength = parseContentLengthHeader(req);
  if (declaredLength !== null && declaredLength > maxBytes) {
    req.pause();
    return Promise.reject(
      createPayloadTooLargeError('Request body exceeds maximum allowed size', maxBytes)
    );
  }
  return new Promise<string>((resolve, reject) => {
    const chunks: Buffer[] = [];
    let totalBytes = 0;
    let settled = false;

    const cleanup = () => {
      req.off('data', onData);
      req.off('end', onEnd);
      req.off('error', onError);
      req.off('aborted', onAborted);
      req.off('close', onClose);
    };

    const fail = (err: unknown) => {
      if (settled) return;
      settled = true;
      cleanup();
      chunks.length = 0;
      req.pause();
      reject(err);
    };

    const onData = (chunk: Buffer | string) => {
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      totalBytes += buf.length;
      if (totalBytes > maxBytes) {
        fail(createPayloadTooLargeError('Request body exceeds maximum allowed size', maxBytes));
        return;
      }
      chunks.push(buf);
    };

    const onEnd = () => {
      if (settled) return;
      settled = true;
      cleanup();
      resolve(Buffer.concat(chunks).toString('utf8'));
    };

    const onError = (err: Error) => fail(err);
    const onAborted = () => {
      fail(new CloudHttpError(400, 'request_aborted', 'Request body stream aborted'));
    };
    const onClose = () => {
      if (!req.complete) {
        fail(
          new CloudHttpError(
            400,
            'request_aborted',
            'Request body stream closed before completion'
          )
        );
      }
    };

    req.on('data', onData);
    req.on('end', onEnd);
    req.on('error', onError);
    req.on('aborted', onAborted);
    req.on('close', onClose);
  });
}

function readGzipBodyWithLimit(req: IncomingMessage, maxBytes: number): Promise<string> {
  const declaredLength = parseContentLengthHeader(req);
  if (declaredLength !== null && declaredLength > maxBytes) {
    req.pause();
    return Promise.reject(
      createPayloadTooLargeError('Compressed request body exceeds maximum allowed size', maxBytes)
    );
  }
  return new Promise<string>((resolve, reject) => {
    const gunzip = createGunzip({ chunkSize: 16 * 1024 });
    const outChunks: Buffer[] = [];
    let compressedBytes = 0;
    let decompressedBytes = 0;
    let settled = false;

    const cleanup = () => {
      req.off('data', onReqData);
      req.off('end', onReqEnd);
      req.off('error', onReqError);
      req.off('aborted', onReqAborted);
      req.off('close', onReqClose);
      gunzip.off('data', onGunzipData);
      gunzip.off('end', onGunzipEnd);
      gunzip.off('error', onGunzipError);
      gunzip.off('drain', onGunzipDrain);
    };

    const fail = (err: unknown) => {
      if (settled) return;
      settled = true;
      cleanup();
      outChunks.length = 0;
      req.pause();
      if (!gunzip.destroyed) {
        gunzip.destroy();
      }
      reject(err);
    };

    const onGunzipDrain = () => {
      if (!settled) {
        req.resume();
      }
    };

    const onReqData = (chunk: Buffer | string) => {
      if (settled) return;
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      compressedBytes += buf.length;
      if (compressedBytes > maxBytes) {
        fail(
          createPayloadTooLargeError(
            'Compressed request body exceeds maximum allowed size',
            maxBytes
          )
        );
        return;
      }
      if (!gunzip.write(buf)) {
        req.pause();
        gunzip.once('drain', onGunzipDrain);
      }
    };

    const onReqEnd = () => {
      if (!settled) {
        gunzip.end();
      }
    };

    const onReqError = (err: Error) => fail(err);
    const onReqAborted = () => {
      fail(new CloudHttpError(400, 'request_aborted', 'Compressed request body stream aborted'));
    };
    const onReqClose = () => {
      if (!req.complete) {
        fail(
          new CloudHttpError(
            400,
            'request_aborted',
            'Compressed request body stream closed before completion'
          )
        );
      }
    };

    const onGunzipData = (chunk: Buffer) => {
      if (settled) return;
      decompressedBytes += chunk.length;
      if (decompressedBytes > maxBytes) {
        fail(
          createPayloadTooLargeError(
            'Decompressed request body exceeds maximum allowed size',
            maxBytes
          )
        );
        return;
      }
      outChunks.push(chunk);
    };

    const onGunzipEnd = () => {
      if (settled) return;
      settled = true;
      cleanup();
      resolve(Buffer.concat(outChunks).toString('utf8'));
    };

    const onGunzipError = () => {
      fail(new CloudHttpError(400, 'invalid_gzip', 'Malformed gzip request body'));
    };

    req.on('data', onReqData);
    req.on('end', onReqEnd);
    req.on('error', onReqError);
    req.on('aborted', onReqAborted);
    req.on('close', onReqClose);
    gunzip.on('data', onGunzipData);
    gunzip.on('end', onGunzipEnd);
    gunzip.on('error', onGunzipError);
  });
}

/**
 * Reads an HTTP request body, transparently decompressing `gzip` payloads while enforcing a strict bomb ceiling.
 */
export async function readHttpBodyWithCompression(
  req: IncomingMessage,
  maxBytes: number
): Promise<string> {
  const rawEncoding = req.headers['content-encoding'];
  const encodingStr = Array.isArray(rawEncoding)
    ? (rawEncoding[0] ?? '')
    : (rawEncoding ?? '');
  const normalized = encodingStr.trim().toLowerCase();

  if (!normalized || normalized === 'identity') {
    return readPlainBodyWithLimit(req, maxBytes);
  }
  if (normalized === 'gzip' || normalized === 'x-gzip') {
    return readGzipBodyWithLimit(req, maxBytes);
  }
  throw new CloudHttpError(
    415,
    'unsupported_encoding',
    `Unsupported Content-Encoding: ${normalized}`
  );
}
