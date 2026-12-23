import type { IncomingMessage, ServerResponse } from 'node:http';
import { createGunzip, gzipSync } from 'node:zlib';
import { CloudHttpError } from './types.js';

export const HTTP_GZIP_THRESHOLD_BYTES = 1024;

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
  return new Promise<string>((resolve, reject) => {
    const chunks: Buffer[] = [];
    let totalBytes = 0;
    let settled = false;

    const cleanup = () => {
      req.off('data', onData);
      req.off('end', onEnd);
      req.off('error', onError);
    };

    const fail = (err: unknown) => {
      if (settled) return;
      settled = true;
      cleanup();
      req.pause();
      reject(err);
    };

    const onData = (chunk: Buffer | string) => {
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      totalBytes += buf.length;
      if (totalBytes > maxBytes) {
        fail(
          new CloudHttpError(
            413,
            'payload_too_large',
            'Request body exceeds maximum allowed size'
          )
        );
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

    req.on('data', onData);
    req.on('end', onEnd);
    req.on('error', onError);
  });
}

function readGzipBodyWithLimit(req: IncomingMessage, maxBytes: number): Promise<string> {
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
      gunzip.off('data', onGunzipData);
      gunzip.off('end', onGunzipEnd);
      gunzip.off('error', onGunzipError);
    };

    const fail = (err: unknown) => {
      if (settled) return;
      settled = true;
      cleanup();
      req.pause();
      if (!gunzip.destroyed) {
        gunzip.destroy();
      }
      reject(err);
    };

    const onReqData = (chunk: Buffer | string) => {
      if (settled) return;
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      compressedBytes += buf.length;
      if (compressedBytes > maxBytes) {
        fail(
          new CloudHttpError(
            413,
            'payload_too_large',
            'Compressed request body exceeds maximum allowed size'
          )
        );
        return;
      }
      if (!gunzip.write(buf)) {
        req.pause();
        gunzip.once('drain', () => {
          if (!settled) {
            req.resume();
          }
        });
      }
    };

    const onReqEnd = () => {
      if (!settled) {
        gunzip.end();
      }
    };

    const onReqError = (err: Error) => fail(err);

    const onGunzipData = (chunk: Buffer) => {
      if (settled) return;
      decompressedBytes += chunk.length;
      if (decompressedBytes > maxBytes) {
        fail(
          new CloudHttpError(
            413,
            'payload_too_large',
            'Decompressed request body exceeds maximum allowed size'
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
