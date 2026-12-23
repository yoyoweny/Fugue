import type { ChatImageAttachment } from '@fugue/protocol';

export const MAX_IMAGE_LONG_SIDE_PX = 2048;
export const TARGET_JPEG_QUALITY = 0.78;
export const COMPRESS_SIZE_THRESHOLD_BYTES = 450_000;
export const MAX_SAFE_IMAGE_PAYLOAD_BYTES = 4_500_000;

export interface ImageManipulatorLike {
  manipulateAsync: (
    uri: string,
    actions: Array<{ resize?: { width?: number; height?: number } }>,
    options: { compress?: number; format?: string; base64?: boolean }
  ) => Promise<{ uri: string; width: number; height: number; base64?: string }>;
}

/**
 * Computes aspect-preserving dimensions capped at `maxLongSide` pixels on the longer edge.
 */
export function computeImageResizeDimensions(
  width: number | undefined,
  height: number | undefined,
  maxLongSide: number = MAX_IMAGE_LONG_SIDE_PX
): { width: number; height: number; resized: boolean } {
  if (!width || !height || width <= 0 || height <= 0) {
    return { width: 0, height: 0, resized: false };
  }
  const longSide = Math.max(width, height);
  if (longSide <= maxLongSide) {
    return { width: Math.round(width), height: Math.round(height), resized: false };
  }
  const scale = maxLongSide / longSide;
  return {
    width: Math.max(1, Math.round(width * scale)),
    height: Math.max(1, Math.round(height * scale)),
    resized: true
  };
}

/**
 * Estimates raw binary size in bytes from a base64 payload without decoding it.
 */
export function estimateBase64ByteLength(base64: string): number {
  const cleaned = base64.trim();
  if (!cleaned) return 0;
  let padding = 0;
  if (cleaned.endsWith('==')) padding = 2;
  else if (cleaned.endsWith('=')) padding = 1;
  return Math.max(0, Math.floor((cleaned.length * 3) / 4) - padding);
}

/**
 * Returns `true` when an image exceeds the `2048px` long-edge cap or byte budget.
 */
export function shouldCompressImageAttachment(
  attachment: Pick<ChatImageAttachment, 'width' | 'height' | 'dataBase64' | 'mimeType'>,
  maxLongSide: number = MAX_IMAGE_LONG_SIDE_PX,
  sizeThresholdBytes: number = COMPRESS_SIZE_THRESHOLD_BYTES
): boolean {
  const { resized } = computeImageResizeDimensions(attachment.width, attachment.height, maxLongSide);
  if (resized) return true;
  if (estimateBase64ByteLength(attachment.dataBase64) > sizeThresholdBytes) return true;
  return false;
}

let registeredManipulator: ImageManipulatorLike | null = null;

/**
 * Registers an optional runtime image manipulator without dynamic `require()` (Metro-safe).
 */
export function registerImageManipulator(manipulator: ImageManipulatorLike | null): void {
  registeredManipulator = manipulator;
}

function resolveRuntimeManipulator(): ImageManipulatorLike | null {
  if (registeredManipulator && typeof registeredManipulator.manipulateAsync === 'function') {
    return registeredManipulator;
  }
  const hostGlobal = (globalThis as { __fugueImageManipulator?: ImageManipulatorLike }).__fugueImageManipulator;
  if (hostGlobal && typeof hostGlobal.manipulateAsync === 'function') {
    return hostGlobal;
  }
  return null;
}

export function isImagePayloadWithinBudget(
  attachment: Pick<ChatImageAttachment, 'dataBase64'>,
  maxBytes: number = MAX_SAFE_IMAGE_PAYLOAD_BYTES
): boolean {
  return estimateBase64ByteLength(attachment.dataBase64) <= maxBytes;
}

/**
 * Resizes & JPEG-compresses oversized images (`<= 2048px`, `quality: 0.78`) when a manipulator
 * runtime is registered. Never falsifies `width`/`height` when pixel resizing did not run.
 */
export async function compressImageAttachmentIfNeeded(
  attachment: ChatImageAttachment,
  options?: {
    uri?: string;
    maxLongSide?: number;
    quality?: number;
    sizeThresholdBytes?: number;
    manipulator?: ImageManipulatorLike | null;
  }
): Promise<ChatImageAttachment> {
  const maxLongSide = options?.maxLongSide ?? MAX_IMAGE_LONG_SIDE_PX;
  const quality = options?.quality ?? TARGET_JPEG_QUALITY;
  const sizeThresholdBytes = options?.sizeThresholdBytes ?? COMPRESS_SIZE_THRESHOLD_BYTES;

  if (!shouldCompressImageAttachment(attachment, maxLongSide, sizeThresholdBytes)) {
    return attachment;
  }

  const targetDims = computeImageResizeDimensions(attachment.width, attachment.height, maxLongSide);
  const manipulator =
    options?.manipulator !== undefined ? options.manipulator : resolveRuntimeManipulator();
  const sourceUri = options?.uri ?? `data:${attachment.mimeType};base64,${attachment.dataBase64}`;

  if (manipulator) {
    try {
      const actions = targetDims.resized
        ? [{ resize: { width: targetDims.width, height: targetDims.height } }]
        : [];
      const result = await manipulator.manipulateAsync(sourceUri, actions, {
        compress: quality,
        format: 'jpeg',
        base64: true
      });
      if (result.base64) {
        return {
          ...attachment,
          mimeType: 'image/jpeg',
          dataBase64: result.base64,
          width: result.width || targetDims.width || attachment.width,
          height: result.height || targetDims.height || attachment.height,
          fileName: attachment.fileName
            ? attachment.fileName.replace(/\.[^.]+$/, '.jpg')
            : 'photo.jpg'
        };
      }
    } catch {
      // Fall through cleanly without mutating width/height when resize did not happen.
    }
  }

  return attachment;
}
