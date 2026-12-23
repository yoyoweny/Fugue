import type { ChatImageAttachment } from '@fugue/protocol';
import { decodeBase64FromDataUrl, readFileAsDataUrl } from './constants';

export const MAX_IMAGE_LONGEST_EDGE = 2048;
export const IMAGE_COMPRESS_QUALITY = 0.82;

export interface CompressedImageResult {
  mimeType: ChatImageAttachment['mimeType'];
  dataBase64: string;
  originalBytes: number;
  compressedBytes: number;
  width?: number;
  height?: number;
  compressed: boolean;
}

export function computeScaledDimensions(
  width: number,
  height: number,
  maxEdge = MAX_IMAGE_LONGEST_EDGE
): { width: number; height: number; resized: boolean } {
  const safeW = Math.max(1, Math.round(width));
  const safeH = Math.max(1, Math.round(height));
  const longest = Math.max(safeW, safeH);
  if (longest <= maxEdge) {
    return { width: safeW, height: safeH, resized: false };
  }
  const scale = maxEdge / longest;
  return {
    width: Math.max(1, Math.round(safeW * scale)),
    height: Math.max(1, Math.round(safeH * scale)),
    resized: true
  };
}

function estimateBase64Bytes(base64: string): number {
  const clean = base64.replace(/=+$/, '');
  return Math.floor((clean.length * 3) / 4);
}

async function decodeImageDimensionsAndDraw(
  file: File,
  maxEdge: number,
  quality: number
): Promise<{
  mimeType: 'image/webp' | 'image/jpeg';
  dataBase64: string;
  width: number;
  height: number;
  resized: boolean;
} | null> {
  if (typeof document === 'undefined' || typeof createImageBitmap !== 'function') {
    return null;
  }
  let bitmap: ImageBitmap | null = null;
  try {
    bitmap = await createImageBitmap(file);
    const scaled = computeScaledDimensions(bitmap.width, bitmap.height, maxEdge);
    const canvas = document.createElement('canvas');
    canvas.width = scaled.width;
    canvas.height = scaled.height;
    const ctx = canvas.getContext('2d');
    if (!ctx) {
      return null;
    }
    ctx.drawImage(bitmap, 0, 0, scaled.width, scaled.height);

    // Prefer WebP (smaller + preserves alpha), fall back to 82% JPEG if WebP encoding unsupported.
    const webpUrl = canvas.toDataURL('image/webp', quality);
    if (webpUrl.startsWith('data:image/webp;base64,')) {
      const b64 = decodeBase64FromDataUrl(webpUrl);
      if (b64) {
        return {
          mimeType: 'image/webp',
          dataBase64: b64,
          width: scaled.width,
          height: scaled.height,
          resized: scaled.resized
        };
      }
    }

    const jpegUrl = canvas.toDataURL('image/jpeg', quality);
    if (jpegUrl.startsWith('data:image/jpeg;base64,')) {
      const b64 = decodeBase64FromDataUrl(jpegUrl);
      if (b64) {
        return {
          mimeType: 'image/jpeg',
          dataBase64: b64,
          width: scaled.width,
          height: scaled.height,
          resized: scaled.resized
        };
      }
    }
    return null;
  } catch {
    return null;
  } finally {
    bitmap?.close();
  }
}

/**
 * Auto-compresses an image attachment before upload:
 * - Downscales longest edge to <= 2048px
 * - Encodes to WebP (or 82% JPEG fallback) whenever smaller or resized
 * - Skips animated GIFs and falls back cleanly when Canvas APIs are unavailable
 */
export async function compressImageAttachment(
  file: File,
  fallbackMimeType: ChatImageAttachment['mimeType'],
  options?: { maxEdge?: number; quality?: number }
): Promise<CompressedImageResult | null> {
  const rawDataUrl = await readFileAsDataUrl(file);
  const rawBase64 = decodeBase64FromDataUrl(rawDataUrl);
  if (!rawBase64) {
    return null;
  }
  const originalBytes = file.size > 0 ? file.size : estimateBase64Bytes(rawBase64);

  if (fallbackMimeType === 'image/gif') {
    return {
      mimeType: fallbackMimeType,
      dataBase64: rawBase64,
      originalBytes,
      compressedBytes: originalBytes,
      compressed: false
    };
  }

  const encoded = await decodeImageDimensionsAndDraw(
    file,
    options?.maxEdge ?? MAX_IMAGE_LONGEST_EDGE,
    options?.quality ?? IMAGE_COMPRESS_QUALITY
  );

  if (!encoded) {
    return {
      mimeType: fallbackMimeType,
      dataBase64: rawBase64,
      originalBytes,
      compressedBytes: originalBytes,
      compressed: false
    };
  }

  const encodedBytes = estimateBase64Bytes(encoded.dataBase64);
  if (encoded.resized || encodedBytes < originalBytes) {
    return {
      mimeType: encoded.mimeType,
      dataBase64: encoded.dataBase64,
      originalBytes,
      compressedBytes: encodedBytes,
      width: encoded.width,
      height: encoded.height,
      compressed: true
    };
  }

  return {
    mimeType: fallbackMimeType,
    dataBase64: rawBase64,
    originalBytes,
    compressedBytes: originalBytes,
    width: encoded.width,
    height: encoded.height,
    compressed: false
  };
}

/**
 * Compresses a base64-encoded image returned by the Electron native file picker (`+` button)
 * through the same longest-edge / WebP-or-JPEG pipeline used by drag-and-drop & paste.
 */
export async function compressBase64ImageAttachment(
  dataBase64: string,
  fallbackMimeType: ChatImageAttachment['mimeType'],
  fileName = 'image',
  options?: { maxEdge?: number; quality?: number }
): Promise<CompressedImageResult | null> {
  const clean = dataBase64.trim();
  if (!clean) {
    return null;
  }
  const originalBytes = estimateBase64Bytes(clean);
  if (
    fallbackMimeType === 'image/gif' ||
    typeof File === 'undefined' ||
    typeof atob !== 'function'
  ) {
    return {
      mimeType: fallbackMimeType,
      dataBase64: clean,
      originalBytes,
      compressedBytes: originalBytes,
      compressed: false
    };
  }
  try {
    const binary = atob(clean);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i += 1) {
      bytes[i] = binary.charCodeAt(i);
    }
    const file = new File([bytes], fileName, { type: fallbackMimeType });
    return (
      (await compressImageAttachment(file, fallbackMimeType, options)) ?? {
        mimeType: fallbackMimeType,
        dataBase64: clean,
        originalBytes,
        compressedBytes: originalBytes,
        compressed: false
      }
    );
  } catch {
    return {
      mimeType: fallbackMimeType,
      dataBase64: clean,
      originalBytes,
      compressedBytes: originalBytes,
      compressed: false
    };
  }
}
