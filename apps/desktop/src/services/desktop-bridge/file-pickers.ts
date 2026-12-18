import {
  getDesktopBridge,
  hasLegacyTestIpcBridge,
  invokeLegacyTestIpc
} from './bridge-core';
import type {
  DesktopBridgeTestOptions,
  PickedChatAttachmentFile,
  PickedKbFileResult
} from './types';

function normalizePickedKbFile(raw: unknown): PickedKbFileResult | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return null;
  }
  const record = raw as Record<string, unknown>;
  const filePath = typeof record.path === 'string' ? record.path.trim() : '';
  const rawName = typeof record.fileName === 'string' ? record.fileName.trim() : '';
  const fileName =
    rawName.length > 0
      ? rawName
      : filePath.split(/[\\/]/).pop() ?? 'document.txt';
  const sizeBytes =
    typeof record.sizeBytes === 'number' && Number.isFinite(record.sizeBytes) && record.sizeBytes >= 0
      ? Math.floor(record.sizeBytes)
      : 0;
  const content = typeof record.content === 'string' ? record.content : undefined;
  const contentBase64 =
    typeof record.contentBase64 === 'string' && record.contentBase64.length > 0
      ? record.contentBase64
      : undefined;
  const isBinary = Boolean(record.isBinary);

  return {
    path: filePath,
    fileName,
    sizeBytes,
    ...(content !== undefined ? { content } : {}),
    ...(contentBase64 !== undefined ? { contentBase64 } : {}),
    isBinary
  };
}

/**
 * Opens the native OS document picker supporting `.md`, `.txt`, `.pdf`, `.docx`, `.html`, `.json`,
 * `.csv`, `.yaml` (up to 20 MiB) via Electron preload (`window.fugueDesktop.pickKbFile`).
 * Returns `null` when running outside the desktop shell or when the user cancels the dialog.
 */
export async function pickKbFile(
  options: DesktopBridgeTestOptions = {}
): Promise<PickedKbFileResult | null> {
  const bridge = getDesktopBridge(options);
  if (bridge && typeof bridge.pickKbFile === 'function') {
    const raw = await bridge.pickKbFile();
    return normalizePickedKbFile(raw);
  }

  if (options.invokeTauri) {
    const raw = await options.invokeTauri<PickedKbFileResult | null>('pick_and_read_text_file');
    return normalizePickedKbFile(raw);
  }

  if (hasLegacyTestIpcBridge()) {
    const raw = await invokeLegacyTestIpc<PickedKbFileResult | null>('pick_and_read_text_file');
    return normalizePickedKbFile(raw);
  }

  return null;
}

function normalizePickedChatAttachment(raw: unknown): PickedChatAttachmentFile | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return null;
  }
  const rec = raw as Record<string, unknown>;
  const filePath = typeof rec.path === 'string' ? rec.path.trim() : '';
  const rawName = typeof rec.fileName === 'string' ? rec.fileName.trim() : '';
  const fileName = rawName || filePath.split(/[\\/]/).pop() || 'attachment';
  const mimeType =
    typeof rec.mimeType === 'string' && rec.mimeType.trim() ? rec.mimeType.trim() : 'text/plain';
  const sizeBytes =
    typeof rec.sizeBytes === 'number' && Number.isFinite(rec.sizeBytes) && rec.sizeBytes >= 0
      ? Math.floor(rec.sizeBytes)
      : 0;
  const kind = rec.kind === 'image' ? 'image' : 'file';
  const content = typeof rec.content === 'string' ? rec.content : undefined;
  const contentBase64 =
    typeof rec.contentBase64 === 'string' && rec.contentBase64.length > 0
      ? rec.contentBase64
      : undefined;
  return {
    path: filePath,
    fileName,
    mimeType,
    sizeBytes,
    kind,
    ...(content !== undefined ? { content } : {}),
    ...(contentBase64 !== undefined ? { contentBase64 } : {}),
    isBinary: Boolean(rec.isBinary)
  };
}

/**
 * Opens the native multi-select chat attachment picker accepting images, code/text files,
 * `.pdf`, and `.docx` (up to 20 MiB per file) inside the trusted Electron main process.
 */
export async function pickChatAttachments(
  options: DesktopBridgeTestOptions = {}
): Promise<PickedChatAttachmentFile[]> {
  const bridge = getDesktopBridge(options);
  if (bridge && typeof bridge.pickChatAttachments === 'function') {
    const raw = await bridge.pickChatAttachments();
    if (!Array.isArray(raw)) {
      return [];
    }
    return raw
      .map((item) => normalizePickedChatAttachment(item))
      .filter((item): item is PickedChatAttachmentFile => item !== null);
  }
  return [];
}
