import { randomUUID } from 'node:crypto';
import { readFile, realpath, stat } from 'node:fs/promises';
import path from 'node:path';
import { extractDocumentTextFromBuffer } from '@fugue/knowledge';
import type {
  ChatFileAttachment,
  ChatImageAttachment,
  ExtractedDocumentFormat,
  ImageAttachmentMimeType,
  SessionExtractFileAttachmentRpcResult
} from '@fugue/protocol';
import { assertPathInSandbox } from '@fugue/tools';
import {
  GENERAL_WORKSPACE_PROJECT_ID,
  OrchestratorNotFoundError,
  OrchestratorValidationError,
  type LocalWorkspaceOrchestrator
} from '../orchestrator.js';
import { isBlockedSensitiveKbPath } from '../rpc/kb-rpc.js';
import { isRecord, readRpcOptionalString, readRpcRequiredString } from '../rpc/rpc-utils.js';

const VALID_IMAGE_MIME_TYPES = new Set<ImageAttachmentMimeType>([
  'image/png',
  'image/jpeg',
  'image/webp',
  'image/gif'
]);

const VALID_EXTRACTED_DOC_FORMATS = new Set<ExtractedDocumentFormat>([
  'markdown',
  'text',
  'docx',
  'pdf',
  'html'
]);

const MAX_ATTACHMENT_EXTRACT_FILE_BYTES = 20 * 1024 * 1024; // 20 MiB
const MAX_ATTACHMENT_TEXT_CHARS = 120_000;

export function parseRpcImageAttachments(
  params: Record<string, unknown>
): ChatImageAttachment[] | undefined {
  const raw = params.attachments;
  if (raw === undefined || raw === null) {
    return undefined;
  }
  if (!Array.isArray(raw)) {
    throw new OrchestratorValidationError('RPC parameter "attachments" must be an array.');
  }
  const out: ChatImageAttachment[] = [];
  for (let idx = 0; idx < raw.length; idx += 1) {
    const entry = raw[idx];
    if (!isRecord(entry)) {
      throw new OrchestratorValidationError(
        `RPC parameter "attachments[${idx}]" must be an object.`
      );
    }
    const id =
      typeof entry.id === 'string' && entry.id.trim().length > 0
        ? entry.id.trim()
        : `att_${idx + 1}`;
    const mimeType = typeof entry.mimeType === 'string' ? entry.mimeType.trim() : '';
    if (!VALID_IMAGE_MIME_TYPES.has(mimeType as ImageAttachmentMimeType)) {
      throw new OrchestratorValidationError(
        `RPC parameter "attachments[${idx}].mimeType" must be image/png|image/jpeg|image/webp|image/gif.`
      );
    }
    const dataBase64 = typeof entry.dataBase64 === 'string' ? entry.dataBase64.trim() : '';
    if (dataBase64.length === 0) {
      throw new OrchestratorValidationError(
        `RPC parameter "attachments[${idx}].dataBase64" must be a non-empty base64 string.`
      );
    }
    const fileName =
      typeof entry.fileName === 'string' && entry.fileName.trim().length > 0
        ? entry.fileName.trim()
        : undefined;
    const sizeBytes =
      typeof entry.sizeBytes === 'number' &&
      Number.isFinite(entry.sizeBytes) &&
      entry.sizeBytes >= 0
        ? Math.floor(entry.sizeBytes)
        : undefined;
    const width =
      typeof entry.width === 'number' && Number.isFinite(entry.width) && entry.width > 0
        ? Math.floor(entry.width)
        : undefined;
    const height =
      typeof entry.height === 'number' && Number.isFinite(entry.height) && entry.height > 0
        ? Math.floor(entry.height)
        : undefined;
    out.push({
      id,
      mimeType: mimeType as ImageAttachmentMimeType,
      dataBase64,
      ...(fileName !== undefined ? { fileName } : {}),
      ...(sizeBytes !== undefined ? { sizeBytes } : {}),
      ...(width !== undefined ? { width } : {}),
      ...(height !== undefined ? { height } : {})
    });
  }
  return out;
}

export function parseRpcFileAttachments(
  params: Record<string, unknown>
): ChatFileAttachment[] | undefined {
  const raw = params.fileAttachments;
  if (raw === undefined || raw === null) {
    return undefined;
  }
  if (!Array.isArray(raw)) {
    throw new OrchestratorValidationError('RPC parameter "fileAttachments" must be an array.');
  }
  const out: ChatFileAttachment[] = [];
  for (let idx = 0; idx < raw.length; idx += 1) {
    const entry = raw[idx];
    if (!isRecord(entry)) {
      throw new OrchestratorValidationError(
        `RPC parameter "fileAttachments[${idx}]" must be an object.`
      );
    }
    const id =
      typeof entry.id === 'string' && entry.id.trim().length > 0
        ? entry.id.trim()
        : `file_att_${idx + 1}`;
    const fileName =
      typeof entry.fileName === 'string' && entry.fileName.trim().length > 0
        ? entry.fileName.trim()
        : '';
    if (!fileName) {
      throw new OrchestratorValidationError(
        `RPC parameter "fileAttachments[${idx}].fileName" must be a non-empty string.`
      );
    }
    const rawFormat = typeof entry.format === 'string' ? entry.format.trim() : 'text';
    const format: ExtractedDocumentFormat = VALID_EXTRACTED_DOC_FORMATS.has(
      rawFormat as ExtractedDocumentFormat
    )
      ? (rawFormat as ExtractedDocumentFormat)
      : 'text';
    if (typeof entry.textContent !== 'string') {
      throw new OrchestratorValidationError(
        `RPC parameter "fileAttachments[${idx}].textContent" must be a string.`
      );
    }
    const wasTruncated =
      entry.truncated === true || entry.textContent.length > MAX_ATTACHMENT_TEXT_CHARS;
    const textContent =
      entry.textContent.length > MAX_ATTACHMENT_TEXT_CHARS
        ? entry.textContent.slice(0, MAX_ATTACHMENT_TEXT_CHARS)
        : entry.textContent;
    const mimeType =
      typeof entry.mimeType === 'string' && entry.mimeType.trim().length > 0
        ? entry.mimeType.trim()
        : undefined;
    const sizeBytes =
      typeof entry.sizeBytes === 'number' &&
      Number.isFinite(entry.sizeBytes) &&
      entry.sizeBytes >= 0
        ? Math.floor(entry.sizeBytes)
        : undefined;
    out.push({
      id,
      fileName,
      ...(mimeType !== undefined ? { mimeType } : {}),
      format,
      textContent,
      ...(sizeBytes !== undefined ? { sizeBytes } : {}),
      ...(wasTruncated ? { truncated: true } : {})
    });
  }
  return out;
}

export async function extractSessionFileAttachment(
  orchestrator: LocalWorkspaceOrchestrator,
  params: Record<string, unknown>
): Promise<SessionExtractFileAttachmentRpcResult> {
  const fileName = readRpcRequiredString(params, 'fileName').trim();
  const mimeType = readRpcOptionalString(params, 'mimeType')?.trim() || undefined;
  const rawContentBase64 = readRpcOptionalString(params, 'contentBase64');
  const rawContentText = readRpcOptionalString(params, 'contentText');
  const rawFilePath = readRpcOptionalString(params, 'filePath');

  if (
    isBlockedSensitiveKbPath(fileName) ||
    (rawFilePath && isBlockedSensitiveKbPath(rawFilePath))
  ) {
    throw new OrchestratorValidationError(
      `Blocked sensitive file "${fileName}" cannot be attached.`
    );
  }

  let bytes: Uint8Array;
  if (rawContentBase64 !== undefined && rawContentBase64.length > 0) {
    const buf = Buffer.from(rawContentBase64, 'base64');
    if (buf.byteLength > MAX_ATTACHMENT_EXTRACT_FILE_BYTES) {
      throw new OrchestratorValidationError(
        `File "${fileName}" exceeds the 20 MiB chat attachment limit.`
      );
    }
    bytes = new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength);
  } else if (rawContentText !== undefined) {
    const buf = Buffer.from(rawContentText, 'utf8');
    if (buf.byteLength > MAX_ATTACHMENT_EXTRACT_FILE_BYTES) {
      throw new OrchestratorValidationError(
        `File "${fileName}" exceeds the 20 MiB chat attachment limit.`
      );
    }
    bytes = new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength);
  } else if (rawFilePath && rawFilePath.trim().length > 0) {
    const allowedRoots: string[] = [];
    for (const proj of orchestrator.store.listProjects()) {
      if (proj.workspaceRoot && proj.projectId !== GENERAL_WORKSPACE_PROJECT_ID) {
        allowedRoots.push(proj.workspaceRoot);
        for (const ag of orchestrator.store.listProjectAgents(proj.projectId)) {
          if (ag.worktreePath) {
            allowedRoots.push(ag.worktreePath);
          }
        }
      }
    }
    let resolved: string | undefined;
    for (const root of allowedRoots) {
      try {
        const canonRoot = await realpath(path.resolve(root));
        resolved = await assertPathInSandbox(canonRoot, rawFilePath.trim(), 'read');
        break;
      } catch {
        // Check next registered workspace root
      }
    }
    if (!resolved) {
      throw new OrchestratorValidationError(
        `File path "${fileName}" is outside registered workspaces; pass contentBase64 from the desktop file picker.`
      );
    }
    if (isBlockedSensitiveKbPath(resolved)) {
      throw new OrchestratorValidationError(
        `Blocked sensitive file "${fileName}" cannot be attached.`
      );
    }
    const st = await stat(resolved).catch(() => undefined);
    if (!st || !st.isFile()) {
      throw new OrchestratorNotFoundError(`File not found: ${fileName}`);
    }
    if (st.size > MAX_ATTACHMENT_EXTRACT_FILE_BYTES) {
      throw new OrchestratorValidationError(
        `File "${fileName}" exceeds the 20 MiB chat attachment limit.`
      );
    }
    const buf = await readFile(resolved);
    bytes = new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength);
  } else {
    throw new OrchestratorValidationError(
      'RPC method "session.extractFileAttachment" requires contentBase64, contentText, or a sandboxed filePath.'
    );
  }

  let extracted: ReturnType<typeof extractDocumentTextFromBuffer>;
  try {
    extracted = extractDocumentTextFromBuffer(bytes, fileName);
  } catch (err) {
    const detail = err instanceof Error ? err.message : String(err);
    throw new OrchestratorValidationError(`Failed to extract "${fileName}": ${detail}`);
  }

  const truncated = extracted.text.length > MAX_ATTACHMENT_TEXT_CHARS;
  const textContent = truncated
    ? extracted.text.slice(0, MAX_ATTACHMENT_TEXT_CHARS)
    : extracted.text;

  return {
    attachment: {
      id: `file_${randomUUID().replace(/-/g, '').slice(0, 12)}`,
      fileName,
      ...(mimeType !== undefined ? { mimeType } : {}),
      format: extracted.format,
      textContent,
      sizeBytes: bytes.byteLength,
      ...(truncated ? { truncated: true } : {})
    },
    ...(extracted.pageCount !== undefined ? { pageCount: extracted.pageCount } : {}),
    ...(extracted.warning !== undefined ? { warning: extracted.warning } : {})
  };
}
