import type { ChatImageAttachment } from '@fugue/protocol';
import type { EffectiveLocale } from '../../i18n';
import { buildAnnotationFileName } from './url-helpers';

export interface BrowserAnnotationRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface BrowserAnnotationPayload {
  url: string;
  note: string;
  rect: BrowserAnnotationRect;
  image: ChatImageAttachment;
  formattedText: string;
}

export interface CroppedAnnotationImage {
  dataBase64: string;
  width: number;
  height: number;
}

export const MIN_ANNOTATION_RECT_SIZE = 12;

/**
 * Valid 1x1 light neutral PNG used as a safe fallback when running in SSR / Node
 * or web-preview environments where native WebContentsView capture is unavailable.
 */
export const FALLBACK_ANNOTATION_PNG_BASE64 =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8+fPnfwAJBAO9mF7lJgAAAABJRU5ErkJggg==';

export const FALLBACK_ANNOTATION_PNG_DATA_URL = `data:image/png;base64,${FALLBACK_ANNOTATION_PNG_BASE64}`;

const MAX_CROP_EDGE_PX = 1920;

function clampNumber(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) {
    return min;
  }
  return Math.min(max, Math.max(min, value));
}

export function normalizeAnnotationRect(
  startX: number,
  startY: number,
  endX: number,
  endY: number,
  bounds?: { width: number; height: number }
): BrowserAnnotationRect {
  const maxWidth = bounds && Number.isFinite(bounds.width) ? Math.max(0, bounds.width) : Infinity;
  const maxHeight =
    bounds && Number.isFinite(bounds.height) ? Math.max(0, bounds.height) : Infinity;

  const sx = clampNumber(startX, 0, maxWidth);
  const sy = clampNumber(startY, 0, maxHeight);
  const ex = clampNumber(endX, 0, maxWidth);
  const ey = clampNumber(endY, 0, maxHeight);

  const left = Math.min(sx, ex);
  const top = Math.min(sy, ey);
  const right = Math.max(sx, ex);
  const bottom = Math.max(sy, ey);

  return {
    x: Math.round(left),
    y: Math.round(top),
    width: Math.round(right - left),
    height: Math.round(bottom - top)
  };
}

export function isValidAnnotationRect(
  rect: BrowserAnnotationRect | null | undefined,
  minSize = MIN_ANNOTATION_RECT_SIZE
): rect is BrowserAnnotationRect {
  return Boolean(
    rect &&
      Number.isFinite(rect.x) &&
      Number.isFinite(rect.y) &&
      Number.isFinite(rect.width) &&
      Number.isFinite(rect.height) &&
      rect.width >= minSize &&
      rect.height >= minSize
  );
}

export function extractPngBase64FromDataUrl(dataUrl: string | null | undefined): string | null {
  if (!dataUrl || typeof dataUrl !== 'string') {
    return null;
  }
  const match = /^data:image\/png;base64,([A-Za-z0-9+/=]+)$/i.exec(dataUrl.trim());
  return match?.[1] ?? null;
}

export function formatBrowserAnnotationText(params: {
  url: string;
  note: string;
  rect: BrowserAnnotationRect;
  locale: EffectiveLocale;
}): string {
  const cleanUrl = params.url.trim();
  const cleanNote = params.note.trim();
  const x = Math.max(0, Math.round(params.rect.x));
  const y = Math.max(0, Math.round(params.rect.y));
  const width = Math.max(1, Math.round(params.rect.width));
  const height = Math.max(1, Math.round(params.rect.height));

  if (params.locale === 'zh-CN') {
    const lines = [
      '[页面框选批注]',
      `页面地址: ${cleanUrl}`,
      `选中区域: (${x}, ${y}, ${width}×${height})`
    ];
    lines.push(
      cleanNote ? `批注说明: ${cleanNote}` : '请结合附带的页面框选截图排查或优化该区域。'
    );
    return lines.join('\n');
  }

  const lines = [
    '[Browser Region Annotation]',
    `URL: ${cleanUrl}`,
    `Selection: (${x}, ${y}, ${width}×${height})`
  ];
  lines.push(
    cleanNote
      ? `Note: ${cleanNote}`
      : 'Please inspect or fix the highlighted area shown in the attached screenshot.'
  );
  return lines.join('\n');
}

export function buildBrowserAnnotationPayload(params: {
  url: string;
  note: string;
  rect: BrowserAnnotationRect;
  locale: EffectiveLocale;
  croppedImage: CroppedAnnotationImage;
  attachmentId?: string;
}): BrowserAnnotationPayload {
  const cleanUrl = params.url.trim();
  const cleanNote = params.note.trim();
  const safeRect: BrowserAnnotationRect = {
    x: Math.max(0, Math.round(params.rect.x)),
    y: Math.max(0, Math.round(params.rect.y)),
    width: Math.max(1, Math.round(params.rect.width)),
    height: Math.max(1, Math.round(params.rect.height))
  };
  const dataBase64 = params.croppedImage.dataBase64.trim() || FALLBACK_ANNOTATION_PNG_BASE64;
  const width = Math.max(1, Math.round(params.croppedImage.width || safeRect.width));
  const height = Math.max(1, Math.round(params.croppedImage.height || safeRect.height));

  const image: ChatImageAttachment = {
    id:
      params.attachmentId ??
      `browser-ann-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
    mimeType: 'image/png',
    dataBase64,
    fileName: buildAnnotationFileName(cleanUrl),
    width,
    height
  };

  return {
    url: cleanUrl,
    note: cleanNote,
    rect: safeRect,
    image,
    formattedText: formatBrowserAnnotationText({
      url: cleanUrl,
      note: cleanNote,
      rect: safeRect,
      locale: params.locale
    })
  };
}

function buildFallbackCrop(
  sourceDataUrl: string | null | undefined,
  rect: BrowserAnnotationRect
): CroppedAnnotationImage {
  return {
    dataBase64: extractPngBase64FromDataUrl(sourceDataUrl) ?? FALLBACK_ANNOTATION_PNG_BASE64,
    width: Math.max(1, Math.round(rect.width)),
    height: Math.max(1, Math.round(rect.height))
  };
}

function loadHtmlImage(src: string): Promise<HTMLImageElement | null> {
  if (typeof Image === 'undefined') {
    return Promise.resolve(null);
  }
  return new Promise((resolve) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => resolve(null);
    img.src = src;
  });
}

/**
 * Crops the selected region out of the frozen browser PNG data URL using an
 * offscreen HTMLCanvasElement. Falls back cleanly in Node/SSR or zero-size viewports.
 */
export async function cropImageDataUrlToPng(
  sourceDataUrl: string | null | undefined,
  rect: BrowserAnnotationRect,
  viewport: { width: number; height: number }
): Promise<CroppedAnnotationImage> {
  if (
    !sourceDataUrl ||
    typeof document === 'undefined' ||
    typeof Image === 'undefined' ||
    viewport.width <= 0 ||
    viewport.height <= 0 ||
    rect.width <= 0 ||
    rect.height <= 0
  ) {
    return buildFallbackCrop(sourceDataUrl, rect);
  }

  const img = await loadHtmlImage(sourceDataUrl);
  if (!img || img.naturalWidth <= 0 || img.naturalHeight <= 0) {
    return buildFallbackCrop(sourceDataUrl, rect);
  }

  // Match `object-contain object-top` projection used by the freeze-frame viewport.
  const containScale = Math.min(
    viewport.width / img.naturalWidth,
    viewport.height / img.naturalHeight
  );
  const renderedWidth = img.naturalWidth * containScale;
  const horizontalInset = Math.max(0, (viewport.width - renderedWidth) / 2);

  const srcX = clampNumber((rect.x - horizontalInset) / containScale, 0, img.naturalWidth - 1);
  const srcY = clampNumber(rect.y / containScale, 0, img.naturalHeight - 1);
  const srcW = clampNumber(rect.width / containScale, 1, img.naturalWidth - srcX);
  const srcH = clampNumber(rect.height / containScale, 1, img.naturalHeight - srcY);

  const downscale = Math.min(1, MAX_CROP_EDGE_PX / Math.max(srcW, srcH));
  const outWidth = Math.max(1, Math.round(srcW * downscale));
  const outHeight = Math.max(1, Math.round(srcH * downscale));

  const canvas = document.createElement('canvas');
  canvas.width = outWidth;
  canvas.height = outHeight;
  const ctx = canvas.getContext('2d');
  if (!ctx) {
    return buildFallbackCrop(sourceDataUrl, rect);
  }

  ctx.drawImage(img, srcX, srcY, srcW, srcH, 0, 0, outWidth, outHeight);
  try {
    const croppedDataUrl = canvas.toDataURL('image/png');
    const base64 = extractPngBase64FromDataUrl(croppedDataUrl);
    if (!base64) {
      return buildFallbackCrop(sourceDataUrl, rect);
    }
    return { dataBase64: base64, width: outWidth, height: outHeight };
  } catch {
    return buildFallbackCrop(sourceDataUrl, rect);
  }
}
