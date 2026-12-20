import {
  isValidAgentEngineType,
  type AgentEngineType,
  type ChatImageAttachment
} from '@fugue/protocol';
import { isUnsafeRecordKey } from '../helpers/preferences-storage';
import type {
  ArtifactPreviewLanguage,
  WorkbenchPaneTab,
  WorkbenchPaneTabKind
} from '../workbench-types';
import type { NewChatDraftState } from '../slices/types';
import {
  MAX_ARTIFACT_CODE_SNAPSHOT_CHARS,
  MAX_FILE_ATTACHMENT_SNAPSHOT_CHARS,
  VALID_ARTIFACT_LANGS,
  VALID_TAB_KINDS,
  type PersistedEngineSelection,
  type PersistedUnsentAttachments,
  type SnapshotFileAttachment,
  type StorageLike
} from './types';

export function sanitizeEngineSelection(raw: unknown): PersistedEngineSelection | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return undefined;
  }
  const rec = raw as Record<string, unknown>;
  if (typeof rec.engineType !== 'string' || !isValidAgentEngineType(rec.engineType)) {
    return undefined;
  }
  const modelId = typeof rec.modelId === 'string' && rec.modelId.trim() ? rec.modelId.trim() : undefined;
  return {
    engineType: rec.engineType,
    ...(modelId !== undefined ? { modelId } : {})
  };
}

export function getDefaultStorage(): StorageLike | undefined {
  if (typeof window === 'undefined') {
    return undefined;
  }
  try {
    return window.localStorage;
  } catch {
    return undefined;
  }
}

export function normalizeStringArray(raw: unknown): string[] {
  if (!Array.isArray(raw)) {
    return [];
  }
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of raw) {
    if (typeof item === 'string') {
      const clean = item.trim();
      if (clean && !seen.has(clean)) {
        seen.add(clean);
        out.push(clean);
      }
    }
  }
  return out;
}

export function normalizeStringMap(raw: unknown): Record<string, string> {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return {};
  }
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    if (typeof k === 'string' && k.length > 0 && !isUnsafeRecordKey(k) && typeof v === 'string') {
      out[k] = v;
    }
  }
  return out;
}

export function normalizeNumberMap(raw: unknown): Record<string, number> {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return {};
  }
  const out: Record<string, number> = {};
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    if (
      typeof k === 'string' &&
      k.length > 0 &&
      !isUnsafeRecordKey(k) &&
      typeof v === 'number' &&
      Number.isFinite(v) &&
      v >= 0
    ) {
      out[k] = Math.round(v);
    }
  }
  return out;
}

function sanitizeWorkbenchTab(raw: unknown): WorkbenchPaneTab | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return null;
  }
  const rec = raw as Record<string, unknown>;
  const id = typeof rec.id === 'string' ? rec.id.trim() : '';
  const kind =
    typeof rec.kind === 'string' && VALID_TAB_KINDS.has(rec.kind)
      ? (rec.kind as WorkbenchPaneTabKind)
      : null;
  const title = typeof rec.title === 'string' ? rec.title.trim() : '';
  if (!id || !kind) {
    return null;
  }
  const tab: WorkbenchPaneTab = {
    id,
    kind,
    title: title || kind,
    createdAt:
      typeof rec.createdAt === 'number' && Number.isFinite(rec.createdAt)
        ? rec.createdAt
        : Date.now()
  };
  if (typeof rec.filePath === 'string' && rec.filePath.trim()) {
    tab.filePath = rec.filePath.trim();
  }
  if (
    typeof rec.scrollLine === 'number' &&
    Number.isFinite(rec.scrollLine) &&
    rec.scrollLine >= 1
  ) {
    tab.scrollLine = Math.trunc(rec.scrollLine);
  }
  if (typeof rec.url === 'string' && rec.url.trim()) {
    tab.url = rec.url.trim();
  }
  if (typeof rec.ptySessionId === 'string' && rec.ptySessionId.trim()) {
    tab.ptySessionId = rec.ptySessionId.trim();
  }
  if (typeof rec.artifactLang === 'string' && VALID_ARTIFACT_LANGS.has(rec.artifactLang)) {
    tab.artifactLang = rec.artifactLang as ArtifactPreviewLanguage;
  }
  if (typeof rec.artifactCode === 'string' && rec.artifactCode.length > 0) {
    tab.artifactCode =
      rec.artifactCode.length > MAX_ARTIFACT_CODE_SNAPSHOT_CHARS
        ? rec.artifactCode.slice(0, MAX_ARTIFACT_CODE_SNAPSHOT_CHARS)
        : rec.artifactCode;
  }
  return tab;
}

export function sanitizeWorkbenchTabsMap(raw: unknown): Record<string, WorkbenchPaneTab[]> {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return {};
  }
  const out: Record<string, WorkbenchPaneTab[]> = {};
  for (const [agentId, list] of Object.entries(raw as Record<string, unknown>)) {
    if (!agentId || isUnsafeRecordKey(agentId) || !Array.isArray(list)) {
      continue;
    }
    const cleanTabs: WorkbenchPaneTab[] = [];
    const seenIds = new Set<string>();
    for (const item of list) {
      const sanitized = sanitizeWorkbenchTab(item);
      if (sanitized && !seenIds.has(sanitized.id)) {
        seenIds.add(sanitized.id);
        cleanTabs.push(sanitized);
      }
    }
    if (cleanTabs.length > 0) {
      out[agentId] = cleanTabs;
    }
  }
  return out;
}

export function sanitizeDraftState(raw: unknown): NewChatDraftState | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return null;
  }
  const rec = raw as Record<string, unknown>;
  const modelId = typeof rec.modelId === 'string' ? rec.modelId : '';
  const engineType: AgentEngineType =
    typeof rec.engineType === 'string' && isValidAgentEngineType(rec.engineType)
      ? rec.engineType
      : 'native';
  const isolationMode =
    rec.isolationMode === 'git_worktree' ? 'git_worktree' : 'shared_tree';
  const reasoningEffort =
    rec.reasoningEffort === 'none' ||
    rec.reasoningEffort === 'minimal' ||
    rec.reasoningEffort === 'low' ||
    rec.reasoningEffort === 'medium' ||
    rec.reasoningEffort === 'high' ||
    rec.reasoningEffort === 'xhigh' ||
    rec.reasoningEffort === 'max'
      ? rec.reasoningEffort
      : 'default';
  const permissionMode =
    rec.permissionMode === 'ask' ||
    rec.permissionMode === 'auto' ||
    rec.permissionMode === 'full_auto'
      ? rec.permissionMode
      : undefined;

  let acpConfigOptions: Record<string, string> | undefined;
  if (rec.acpConfigOptions && typeof rec.acpConfigOptions === 'object' && !Array.isArray(rec.acpConfigOptions)) {
    const cleanOpts: Record<string, string> = {};
    for (const [k, v] of Object.entries(rec.acpConfigOptions as Record<string, unknown>)) {
      const cleanK = k.trim();
      if (cleanK && !isUnsafeRecordKey(cleanK) && typeof v === 'string' && v.trim()) {
        cleanOpts[cleanK] = v.trim();
      }
    }
    if (Object.keys(cleanOpts).length > 0) {
      acpConfigOptions = cleanOpts;
    }
  }

  return {
    projectId: typeof rec.projectId === 'string' && rec.projectId.trim() ? rec.projectId.trim() : null,
    baseBranch:
      typeof rec.baseBranch === 'string' && rec.baseBranch.trim() ? rec.baseBranch.trim() : null,
    isolationMode,
    engineType,
    modelId,
    reasoningEffort,
    ...(permissionMode ? { permissionMode } : {}),
    ...(acpConfigOptions ? { acpConfigOptions } : {}),
    ...(typeof rec.swarmMode === 'boolean' ? { swarmMode: rec.swarmMode } : {})
  };
}

export function sanitizeUnsentAttachmentsMap(
  raw: unknown,
  includeImages = true
): Record<string, PersistedUnsentAttachments> {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return {};
  }
  const out: Record<string, PersistedUnsentAttachments> = {};
  for (const [key, value] of Object.entries(raw as Record<string, unknown>)) {
    if (!key || isUnsafeRecordKey(key) || !value || typeof value !== 'object' || Array.isArray(value)) {
      continue;
    }
    const rec = value as Record<string, unknown>;
    const images: ChatImageAttachment[] = [];
    if (includeImages && Array.isArray(rec.images)) {
      for (const img of rec.images) {
        if (!img || typeof img !== 'object') {
          continue;
        }
        const imgRec = img as Record<string, unknown>;
        if (
          typeof imgRec.mimeType === 'string' &&
          typeof imgRec.dataBase64 === 'string' &&
          imgRec.dataBase64.length > 0
        ) {
          images.push({
            ...(typeof imgRec.id === 'string' ? { id: imgRec.id } : {}),
            ...(typeof imgRec.fileName === 'string' ? { fileName: imgRec.fileName } : {}),
            mimeType: imgRec.mimeType as ChatImageAttachment['mimeType'],
            dataBase64: imgRec.dataBase64,
            ...(typeof imgRec.width === 'number' ? { width: imgRec.width } : {}),
            ...(typeof imgRec.height === 'number' ? { height: imgRec.height } : {})
          });
        }
      }
    }

    const files: SnapshotFileAttachment[] = [];
    if (Array.isArray(rec.files)) {
      for (const file of rec.files) {
        if (!file || typeof file !== 'object') {
          continue;
        }
        const fileRec = file as Record<string, unknown>;
        if (
          typeof fileRec.id === 'string' &&
          typeof fileRec.fileName === 'string' &&
          typeof fileRec.textContent === 'string'
        ) {
          const textContent =
            fileRec.textContent.length > MAX_FILE_ATTACHMENT_SNAPSHOT_CHARS
              ? fileRec.textContent.slice(0, MAX_FILE_ATTACHMENT_SNAPSHOT_CHARS)
              : fileRec.textContent;
          const format =
            fileRec.format === 'pdf' ||
            fileRec.format === 'docx' ||
            fileRec.format === 'html' ||
            fileRec.format === 'markdown'
              ? fileRec.format
              : 'text';
          files.push({
            id: fileRec.id,
            fileName: fileRec.fileName,
            ...(typeof fileRec.mimeType === 'string' ? { mimeType: fileRec.mimeType } : {}),
            format,
            textContent,
            ...(typeof fileRec.sizeBytes === 'number' ? { sizeBytes: fileRec.sizeBytes } : {}),
            ...(fileRec.truncated === true ||
            fileRec.textContent.length > MAX_FILE_ATTACHMENT_SNAPSHOT_CHARS
              ? { truncated: true }
              : {})
          });
        }
      }
    }

    if (images.length > 0 || files.length > 0) {
      out[key] = {
        ...(images.length > 0 ? { images } : {}),
        ...(files.length > 0 ? { files } : {})
      };
    }
  }
  return out;
}
