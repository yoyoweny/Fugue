import {
  isValidAgentEngineType,
  type AgentEngineType,
  type AgentInstanceSummary,
  type ChatImageAttachment,
  type ExtractedDocumentFormat,
  type ProjectWorkspace
} from '@fugue/protocol';
import type {
  ArtifactPreviewLanguage,
  RightPanelTabId,
  WorkbenchPaneTab,
  WorkbenchPaneTabKind
} from './demo-data';
import type { ActiveMainView, NewChatDraftState } from './workbench-store';

export const WORKSPACE_SNAPSHOT_STORAGE_KEY = 'fugue.workspace.snapshot.v1';
const MAX_SNAPSHOT_BYTES = 2 * 1024 * 1024;
const MAX_ARTIFACT_CODE_SNAPSHOT_CHARS = 256 * 1024;
const MAX_FILE_ATTACHMENT_SNAPSHOT_CHARS = 64 * 1024;

export interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem?(key: string): void;
}

export interface SnapshotFileAttachment {
  id: string;
  fileName: string;
  mimeType?: string;
  format: ExtractedDocumentFormat;
  textContent: string;
  sizeBytes?: number;
  truncated?: boolean;
}

export interface PersistedUnsentAttachments {
  images?: ChatImageAttachment[];
  files?: SnapshotFileAttachment[];
}

export interface WorkspaceSnapshotV1 {
  version: 1;
  savedAt: number;
  activeProjectId: string;
  activeAgentId: string;
  activeMainView: ActiveMainView;
  newChatDraft: NewChatDraftState | null;
  sidebarOpen: boolean;
  collapsedProjects: string[];
  pinnedProjectIds: string[];
  unreadAgentIds: string[];
  inspectorOpen: boolean;
  rightPanelTab: RightPanelTabId;
  workbenchTabsByAgent: Record<string, WorkbenchPaneTab[]>;
  activeWorkbenchTabIdByAgent: Record<string, string>;
  draftsByKey: Record<string, string>;
  unsentAttachmentsByKey: Record<string, PersistedUnsentAttachments>;
  scrollTopByAgent: Record<string, number>;
}

const VALID_MAIN_VIEWS: ReadonlySet<string> = new Set<ActiveMainView>([
  'chat',
  'collab',
  'knowledge'
]);

const VALID_RIGHT_TABS: ReadonlySet<string> = new Set<RightPanelTabId>([
  'diff',
  'files',
  'terminal',
  'side-chat',
  'preview',
  'artifact',
  'inspector',
  'swarm'
]);

const VALID_TAB_KINDS: ReadonlySet<string> = new Set<WorkbenchPaneTabKind>([
  'new-tab',
  'files',
  'terminal',
  'diff',
  'browser',
  'artifact',
  'subchat',
  'swarm',
  'inspector'
]);

const VALID_ARTIFACT_LANGS: ReadonlySet<string> = new Set<ArtifactPreviewLanguage>([
  'html',
  'svg',
  'mermaid'
]);

function getDefaultStorage(): StorageLike | undefined {
  if (typeof window === 'undefined') {
    return undefined;
  }
  try {
    return window.localStorage;
  } catch {
    return undefined;
  }
}

function normalizeStringArray(raw: unknown): string[] {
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

function normalizeStringMap(raw: unknown): Record<string, string> {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return {};
  }
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    if (typeof k === 'string' && k.length > 0 && typeof v === 'string') {
      out[k] = v;
    }
  }
  return out;
}

function normalizeNumberMap(raw: unknown): Record<string, number> {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return {};
  }
  const out: Record<string, number> = {};
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    if (typeof k === 'string' && k.length > 0 && typeof v === 'number' && Number.isFinite(v) && v >= 0) {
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
  const kind = typeof rec.kind === 'string' && VALID_TAB_KINDS.has(rec.kind)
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

export function sanitizeWorkbenchTabsMap(
  raw: unknown
): Record<string, WorkbenchPaneTab[]> {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return {};
  }
  const out: Record<string, WorkbenchPaneTab[]> = {};
  for (const [agentId, list] of Object.entries(raw as Record<string, unknown>)) {
    if (!agentId || !Array.isArray(list)) {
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

function sanitizeDraftState(raw: unknown): NewChatDraftState | null {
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
    rec.reasoningEffort === 'low' ||
    rec.reasoningEffort === 'medium' ||
    rec.reasoningEffort === 'high' ||
    rec.reasoningEffort === 'max'
      ? rec.reasoningEffort
      : 'default';
  const permissionMode =
    rec.permissionMode === 'ask' ||
    rec.permissionMode === 'auto' ||
    rec.permissionMode === 'full_auto'
      ? rec.permissionMode
      : undefined;

  return {
    projectId: typeof rec.projectId === 'string' && rec.projectId.trim() ? rec.projectId.trim() : null,
    baseBranch:
      typeof rec.baseBranch === 'string' && rec.baseBranch.trim() ? rec.baseBranch.trim() : null,
    isolationMode,
    engineType,
    modelId,
    reasoningEffort,
    ...(permissionMode ? { permissionMode } : {}),
    ...(typeof rec.swarmMode === 'boolean' ? { swarmMode: rec.swarmMode } : {})
  };
}

function sanitizeUnsentAttachmentsMap(
  raw: unknown,
  includeImages = true
): Record<string, PersistedUnsentAttachments> {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return {};
  }
  const out: Record<string, PersistedUnsentAttachments> = {};
  for (const [key, value] of Object.entries(raw as Record<string, unknown>)) {
    if (!key || !value || typeof value !== 'object' || Array.isArray(value)) {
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

export function readWorkspaceSnapshot(
  storage: StorageLike | undefined = getDefaultStorage()
): WorkspaceSnapshotV1 | null {
  if (!storage) {
    return null;
  }
  try {
    const rawText = storage.getItem(WORKSPACE_SNAPSHOT_STORAGE_KEY);
    if (!rawText) {
      return null;
    }
    const parsed = JSON.parse(rawText) as Record<string, unknown>;
    if (!parsed || typeof parsed !== 'object' || parsed.version !== 1) {
      return null;
    }
    const activeMainView =
      typeof parsed.activeMainView === 'string' && VALID_MAIN_VIEWS.has(parsed.activeMainView)
        ? (parsed.activeMainView as ActiveMainView)
        : 'chat';
    const rightPanelTab =
      typeof parsed.rightPanelTab === 'string' && VALID_RIGHT_TABS.has(parsed.rightPanelTab)
        ? (parsed.rightPanelTab as RightPanelTabId)
        : 'diff';

    return {
      version: 1,
      savedAt: typeof parsed.savedAt === 'number' && Number.isFinite(parsed.savedAt) ? parsed.savedAt : 0,
      activeProjectId: typeof parsed.activeProjectId === 'string' ? parsed.activeProjectId : '',
      activeAgentId: typeof parsed.activeAgentId === 'string' ? parsed.activeAgentId : '',
      activeMainView,
      newChatDraft: sanitizeDraftState(parsed.newChatDraft),
      sidebarOpen: typeof parsed.sidebarOpen === 'boolean' ? parsed.sidebarOpen : true,
      collapsedProjects: normalizeStringArray(parsed.collapsedProjects),
      pinnedProjectIds: normalizeStringArray(parsed.pinnedProjectIds),
      unreadAgentIds: normalizeStringArray(parsed.unreadAgentIds),
      inspectorOpen: typeof parsed.inspectorOpen === 'boolean' ? parsed.inspectorOpen : false,
      rightPanelTab,
      workbenchTabsByAgent: sanitizeWorkbenchTabsMap(parsed.workbenchTabsByAgent),
      activeWorkbenchTabIdByAgent: normalizeStringMap(parsed.activeWorkbenchTabIdByAgent),
      draftsByKey: normalizeStringMap(parsed.draftsByKey),
      unsentAttachmentsByKey: sanitizeUnsentAttachmentsMap(parsed.unsentAttachmentsByKey, true),
      scrollTopByAgent: normalizeNumberMap(parsed.scrollTopByAgent)
    };
  } catch {
    return null;
  }
}

export function writeWorkspaceSnapshot(
  snapshot: WorkspaceSnapshotV1,
  storage: StorageLike | undefined = getDefaultStorage()
): boolean {
  if (!storage) {
    return false;
  }
  const normalized: WorkspaceSnapshotV1 = {
    ...snapshot,
    version: 1,
    savedAt: snapshot.savedAt || Date.now(),
    workbenchTabsByAgent: sanitizeWorkbenchTabsMap(snapshot.workbenchTabsByAgent),
    unsentAttachmentsByKey: sanitizeUnsentAttachmentsMap(snapshot.unsentAttachmentsByKey, true)
  };

  let serialized = JSON.stringify(normalized);
  if (serialized.length > MAX_SNAPSHOT_BYTES) {
    // Drop heavy base64 images first so drafts, tabs, scroll positions, and text files always persist.
    const compact: WorkspaceSnapshotV1 = {
      ...normalized,
      unsentAttachmentsByKey: sanitizeUnsentAttachmentsMap(snapshot.unsentAttachmentsByKey, false)
    };
    serialized = JSON.stringify(compact);
  }

  try {
    storage.setItem(WORKSPACE_SNAPSHOT_STORAGE_KEY, serialized);
    return true;
  } catch {
    try {
      const minimal: WorkspaceSnapshotV1 = {
        ...normalized,
        unsentAttachmentsByKey: {}
      };
      storage.setItem(WORKSPACE_SNAPSHOT_STORAGE_KEY, JSON.stringify(minimal));
      return true;
    } catch {
      return false;
    }
  }
}

export interface RestoredSessionTarget {
  activeProjectId: string;
  activeAgentId: string;
  activeMainView: ActiveMainView;
  newChatDraft: NewChatDraftState | null;
  sidebarOpen: boolean;
  collapsedProjects: string[];
  pinnedProjectIds: string[];
  unreadAgentIds: string[];
  inspectorOpen: boolean;
  rightPanelTab: RightPanelTabId;
  workbenchTabsByAgent: Record<string, WorkbenchPaneTab[]>;
  activeWorkbenchTabIdByAgent: Record<string, string>;
  draftsByKey: Record<string, string>;
  unsentAttachmentsByKey: Record<string, PersistedUnsentAttachments>;
  scrollTopByAgent: Record<string, number>;
}

/**
 * Reconciles a persisted Layer-1/2/3/4 workspace snapshot against the live projects & agents
 * fetched from the daemon so app restarts and updates resume the exact open view without
 * ever pointing at deleted projects or agents.
 */
export function resolveRestoredSessionTarget(
  snapshot: WorkspaceSnapshotV1 | null,
  liveProjects: readonly ProjectWorkspace[],
  liveAgents: readonly AgentInstanceSummary[],
  generalProjectId: string
): RestoredSessionTarget {
  const projectIds = new Set(liveProjects.map((p) => p.projectId));
  const agentById = new Map(liveAgents.map((a) => [a.agentId, a]));

  const isArchived = (agent: AgentInstanceSummary): boolean =>
    typeof (agent as AgentInstanceSummary & { archivedAt?: number }).archivedAt === 'number';
  const unarchivedAgents = liveAgents.filter((a) => !isArchived(a));
  const preferredPool = unarchivedAgents.length > 0 ? unarchivedAgents : liveAgents;

  const fallbackFirstProject = liveProjects[0];
  const fallbackFirstAgent =
    (fallbackFirstProject
      ? preferredPool.find((a) => a.projectId === fallbackFirstProject.projectId)
      : undefined) ?? preferredPool[0];
  const fallbackProjectId =
    fallbackFirstAgent?.projectId === generalProjectId
      ? ''
      : (fallbackFirstAgent?.projectId ?? fallbackFirstProject?.projectId ?? '');
  const fallbackAgentId = fallbackFirstAgent?.agentId ?? '';

  if (!snapshot) {
    return {
      activeProjectId: fallbackProjectId,
      activeAgentId: fallbackAgentId,
      activeMainView: 'chat',
      newChatDraft: null,
      sidebarOpen: true,
      collapsedProjects: [],
      pinnedProjectIds: [],
      unreadAgentIds: [],
      inspectorOpen: false,
      rightPanelTab: fallbackFirstAgent?.projectId === generalProjectId ? 'inspector' : 'diff',
      workbenchTabsByAgent: {},
      activeWorkbenchTabIdByAgent: {},
      draftsByKey: {},
      unsentAttachmentsByKey: {},
      scrollTopByAgent: {}
    };
  }

  const collapsedProjects = snapshot.collapsedProjects.filter((id) => projectIds.has(id));
  const pinnedProjectIds = snapshot.pinnedProjectIds.filter((id) => projectIds.has(id));
  const unreadAgentIds = snapshot.unreadAgentIds.filter((id) => agentById.has(id));

  const workbenchTabsByAgent: Record<string, WorkbenchPaneTab[]> = {};
  const activeWorkbenchTabIdByAgent: Record<string, string> = {};
  for (const [agentId, tabs] of Object.entries(snapshot.workbenchTabsByAgent)) {
    if (!agentById.has(agentId) || tabs.length === 0) {
      continue;
    }
    workbenchTabsByAgent[agentId] = tabs;
    const savedActiveTabId = snapshot.activeWorkbenchTabIdByAgent[agentId];
    const matched = savedActiveTabId && tabs.some((t) => t.id === savedActiveTabId);
    activeWorkbenchTabIdByAgent[agentId] = matched ? savedActiveTabId : tabs[0]!.id;
  }

  const scrollTopByAgent: Record<string, number> = {};
  for (const [agentId, top] of Object.entries(snapshot.scrollTopByAgent)) {
    if (agentById.has(agentId) && Number.isFinite(top) && top >= 0) {
      scrollTopByAgent[agentId] = Math.round(top);
    }
  }

  const draftsByKey: Record<string, string> = {};
  for (const [key, value] of Object.entries(snapshot.draftsByKey)) {
    if (!value) {
      continue;
    }
    if (key.startsWith('draft:')) {
      draftsByKey[key] = value;
    } else if (key.startsWith('agent:')) {
      const agentId = key.slice('agent:'.length);
      if (agentById.has(agentId)) {
        draftsByKey[key] = value;
      }
    }
  }

  const unsentAttachmentsByKey: Record<string, PersistedUnsentAttachments> = {};
  for (const [key, value] of Object.entries(snapshot.unsentAttachmentsByKey)) {
    if (key.startsWith('draft:')) {
      unsentAttachmentsByKey[key] = value;
    } else if (key.startsWith('agent:')) {
      const agentId = key.slice('agent:'.length);
      if (agentById.has(agentId)) {
        unsentAttachmentsByKey[key] = value;
      }
    }
  }

  // Case 1: Restore active New-Chat Draft
  if (snapshot.newChatDraft) {
    const draftProjId =
      snapshot.newChatDraft.projectId && projectIds.has(snapshot.newChatDraft.projectId)
        ? snapshot.newChatDraft.projectId
        : null;
    return {
      activeProjectId: draftProjId ?? '',
      activeAgentId: '',
      activeMainView: 'chat',
      newChatDraft: {
        ...snapshot.newChatDraft,
        projectId: draftProjId,
        baseBranch: draftProjId ? snapshot.newChatDraft.baseBranch : null
      },
      sidebarOpen: snapshot.sidebarOpen,
      collapsedProjects,
      pinnedProjectIds,
      unreadAgentIds,
      inspectorOpen: false,
      rightPanelTab: snapshot.rightPanelTab,
      workbenchTabsByAgent,
      activeWorkbenchTabIdByAgent,
      draftsByKey,
      unsentAttachmentsByKey,
      scrollTopByAgent
    };
  }

  // Case 2: Restore exact previously focused agent (even across standalone or secondary projects)
  const savedAgent = snapshot.activeAgentId ? agentById.get(snapshot.activeAgentId) : undefined;
  if (savedAgent) {
    const resolvedProjectId =
      savedAgent.projectId === generalProjectId ? '' : savedAgent.projectId;
    const isStandalone = savedAgent.projectId === generalProjectId;
    const resolvedRightTab: RightPanelTabId =
      isStandalone &&
      (snapshot.rightPanelTab === 'diff' ||
        snapshot.rightPanelTab === 'files' ||
        snapshot.rightPanelTab === 'terminal')
        ? 'inspector'
        : snapshot.rightPanelTab;
    return {
      activeProjectId: resolvedProjectId,
      activeAgentId: savedAgent.agentId,
      activeMainView: snapshot.activeMainView,
      newChatDraft: null,
      sidebarOpen: snapshot.sidebarOpen,
      collapsedProjects,
      pinnedProjectIds,
      unreadAgentIds: unreadAgentIds.filter((id) => id !== savedAgent.agentId),
      inspectorOpen: snapshot.inspectorOpen,
      rightPanelTab: resolvedRightTab,
      workbenchTabsByAgent,
      activeWorkbenchTabIdByAgent,
      draftsByKey,
      unsentAttachmentsByKey,
      scrollTopByAgent
    };
  }

  // Case 3: Restore saved project if its previous agent was deleted
  if (snapshot.activeProjectId && projectIds.has(snapshot.activeProjectId)) {
    const projectAgent = preferredPool.find((a) => a.projectId === snapshot.activeProjectId);
    return {
      activeProjectId: snapshot.activeProjectId,
      activeAgentId: projectAgent?.agentId ?? '',
      activeMainView: 'chat',
      newChatDraft: null,
      sidebarOpen: snapshot.sidebarOpen,
      collapsedProjects,
      pinnedProjectIds,
      unreadAgentIds,
      inspectorOpen: false,
      rightPanelTab: snapshot.rightPanelTab,
      workbenchTabsByAgent,
      activeWorkbenchTabIdByAgent,
      draftsByKey,
      unsentAttachmentsByKey,
      scrollTopByAgent
    };
  }

  // Case 4: Fallback to first live project/agent while preserving sidebar/pins/drafts/tabs
  return {
    activeProjectId: fallbackProjectId,
    activeAgentId: fallbackAgentId,
    activeMainView: 'chat',
    newChatDraft: null,
    sidebarOpen: snapshot.sidebarOpen,
    collapsedProjects,
    pinnedProjectIds,
    unreadAgentIds,
    inspectorOpen: false,
    rightPanelTab: fallbackFirstAgent?.projectId === generalProjectId ? 'inspector' : 'diff',
    workbenchTabsByAgent,
    activeWorkbenchTabIdByAgent,
    draftsByKey,
    unsentAttachmentsByKey,
    scrollTopByAgent
  };
}
