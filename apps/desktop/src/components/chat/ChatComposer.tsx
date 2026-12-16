import {
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type ClipboardEvent,
  type DragEvent,
  type FormEvent,
  type KeyboardEvent,
  type RefObject
} from 'react';
import {
  ArrowRight,
  ArrowUp,
  ArrowUUpLeft,
  FileText,
  FolderSimple,
  GitBranch,
  HandPalm,
  Lightning,
  Paperclip,
  ShieldCheck,
  SlidersHorizontal,
  Sparkle,
  Stop,
  UsersThree,
  WarningCircle,
  X
} from '@phosphor-icons/react';
import type {
  AgentInstanceSummary,
  ChatImageAttachment,
  ExecutionPermissionMode,
  ExecutionPermissionPolicy,
  ImageAttachmentMimeType,
  ProjectInspectGitRpcResult,
  ProjectWorkspace,
  ReasoningEffortLevel,
  WorkspaceIsolationMode,
  WorkspaceTreeEntry
} from '@fugue/protocol';
import { getMessages, type EffectiveLocale } from '../../i18n';
import type { SweetSpotGaugeMetrics } from '../../state/inspector-metrics';
import type {
  NewChatDraftState,
  ResolvedThinkingCapability,
  SendShortcutPreference,
  UpdateAgentConfigPatch
} from '../../state/workbench-store';
import { SelectMenu, type SelectMenuOption } from '../ui/SelectMenu';

export const MAX_IMAGE_ATTACHMENTS = 4;
export const MAX_IMAGE_ATTACHMENT_BYTES = 8 * 1024 * 1024;
export const SUPPORTED_IMAGE_MIME_TYPES: ReadonlySet<ImageAttachmentMimeType> = new Set([
  'image/png',
  'image/jpeg',
  'image/webp',
  'image/gif'
]);

const ADD_PROJECT_SENTINEL = '__fugue_add_project__';

export interface FlattenedWorkspaceEntry {
  path: string;
  name: string;
  dir: string;
  type: 'file' | 'directory';
}

export function flattenWorkspaceTreeEntries(
  entries: readonly WorkspaceTreeEntry[] | undefined,
  maxEntries = 1_200
): FlattenedWorkspaceEntry[] {
  if (!entries || entries.length === 0) {
    return [];
  }
  const out: FlattenedWorkspaceEntry[] = [];
  const walk = (nodes: readonly WorkspaceTreeEntry[]): void => {
    for (const node of nodes) {
      if (out.length >= maxEntries) {
        return;
      }
      const cleanPath = node.path.replace(/^[./\\]+/, '').trim();
      if (cleanPath) {
        const lastSlash = cleanPath.lastIndexOf('/');
        const name = lastSlash >= 0 ? cleanPath.slice(lastSlash + 1) : node.name || cleanPath;
        const dir = lastSlash >= 0 ? cleanPath.slice(0, lastSlash) : '';
        out.push({
          path: cleanPath,
          name,
          dir,
          type: node.type
        });
      }
      if (node.children && node.children.length > 0) {
        walk(node.children);
      }
    }
  };
  walk(entries);
  return out;
}

function fuzzyMatchScore(target: string, query: string): number {
  if (!query) {
    return 1;
  }
  const t = target.toLowerCase();
  const q = query.toLowerCase();
  if (t === q) {
    return 120;
  }
  if (t.startsWith(q)) {
    return 100 - Math.min(20, t.length - q.length);
  }
  const idx = t.indexOf(q);
  if (idx !== -1) {
    return 80 - Math.min(30, idx);
  }
  // Subsequence fuzzy match
  let qi = 0;
  let consecutive = 0;
  let bonus = 0;
  for (let ti = 0; ti < t.length && qi < q.length; ti += 1) {
    if (t[ti] === q[qi]) {
      qi += 1;
      consecutive += 1;
      bonus += consecutive * 2;
    } else {
      consecutive = 0;
    }
  }
  if (qi < q.length) {
    return 0;
  }
  return 20 + Math.min(40, bonus) - Math.min(15, t.length - q.length);
}

export function filterWorkspaceMentionCandidates(
  entries: readonly FlattenedWorkspaceEntry[],
  query: string,
  limit = 12
): FlattenedWorkspaceEntry[] {
  const cleanQuery = query.trim().toLowerCase();
  if (!cleanQuery) {
    return entries.slice(0, limit);
  }
  const scored: Array<{ entry: FlattenedWorkspaceEntry; score: number }> = [];
  for (const entry of entries) {
    const nameScore = fuzzyMatchScore(entry.name, cleanQuery) * 1.4;
    const pathScore = fuzzyMatchScore(entry.path, cleanQuery);
    const best = Math.max(nameScore, pathScore);
    if (best > 0) {
      scored.push({
        entry,
        score: best + (entry.type === 'file' ? 4 : 0)
      });
    }
  }
  scored.sort((a, b) => b.score - a.score || a.entry.path.length - b.entry.path.length);
  return scored.slice(0, limit).map((item) => item.entry);
}

export interface AtMentionContext {
  startIndex: number;
  query: string;
}

export function extractAtMentionContext(
  text: string,
  caretIndex: number
): AtMentionContext | null {
  if (caretIndex <= 0 || caretIndex > text.length) {
    return null;
  }
  const beforeCaret = text.slice(0, caretIndex);
  const atIndex = beforeCaret.lastIndexOf('@');
  if (atIndex === -1) {
    return null;
  }
  // Require start-of-input or whitespace/punctuation before `@` (avoid emails like `foo@bar.com`)
  if (atIndex > 0) {
    const prevChar = beforeCaret[atIndex - 1] ?? '';
    if (!/[\s([{,;:!?]/.test(prevChar)) {
      return null;
    }
  }
  const query = beforeCaret.slice(atIndex + 1);
  if (/[\s\r\n]/.test(query)) {
    return null;
  }
  return { startIndex: atIndex, query };
}

export function applyAtMentionSelection(
  text: string,
  startIndex: number,
  caretIndex: number,
  selectedPath: string
): { nextText: string; nextCaret: number } {
  const trailing = text.slice(caretIndex);
  const needsSpace = trailing.length === 0 || !/^\s/.test(trailing);
  const insertion = needsSpace ? `@${selectedPath} ` : `@${selectedPath}`;
  const nextText = `${text.slice(0, startIndex)}${insertion}${trailing}`;
  return {
    nextText,
    nextCaret: startIndex + insertion.length + (needsSpace ? 0 : 1)
  };
}

export function validateImageFile(file: {
  type: string;
  size: number;
  name?: string;
}):
  | { ok: true; mimeType: ImageAttachmentMimeType }
  | { ok: false; reason: 'unsupported_type' | 'too_large' } {
  const normalizedType = file.type.trim().toLowerCase() as ImageAttachmentMimeType;
  if (!SUPPORTED_IMAGE_MIME_TYPES.has(normalizedType)) {
    return { ok: false, reason: 'unsupported_type' };
  }
  if (file.size > MAX_IMAGE_ATTACHMENT_BYTES) {
    return { ok: false, reason: 'too_large' };
  }
  return { ok: true, mimeType: normalizedType };
}

function readFileAsDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === 'string') {
        resolve(reader.result);
      } else {
        reject(new Error('Failed to decode image file.'));
      }
    };
    reader.onerror = () => {
      reject(reader.error ?? new Error('Failed to read image file.'));
    };
    reader.readAsDataURL(file);
  });
}

function decodeBase64FromDataUrl(dataUrl: string): string {
  const commaIdx = dataUrl.indexOf(',');
  return commaIdx >= 0 ? dataUrl.slice(commaIdx + 1) : dataUrl;
}

export interface ChatComposerProps {
  locale: EffectiveLocale;
  composerRef: RefObject<HTMLTextAreaElement | null>;
  draft: string;
  onDraftChange: (next: string) => void;
  attachments: readonly ChatImageAttachment[];
  onAttachmentsChange: (
    next:
      | ChatImageAttachment[]
      | ((prev: ChatImageAttachment[]) => ChatImageAttachment[])
  ) => void;
  previousDraft?: string;
  onRestorePreviousDraft?: () => void;
  onDismissPreviousDraft?: () => void;
  activeAgent: AgentInstanceSummary | null;
  newChatDraft: NewChatDraftState | null;
  isDraftMode: boolean;
  isInProject: boolean;
  hasAnyActiveModel: boolean;
  activeModelVisionSupported?: boolean;
  projects: readonly ProjectWorkspace[];
  draftProjectGit?: ProjectInspectGitRpcResult;
  draftProjectGitLoading: boolean;
  workspaceTree?: readonly WorkspaceTreeEntry[];
  onRequestWorkspaceTree?: () => void;
  messagesCount: number;
  sendShortcut: SendShortcutPreference;
  isWorking: boolean;
  isAwaitingApproval: boolean;
  activeAgentPendingApprovalsCount: number;
  pendingChoicesCount: number;
  isSendBlocked: boolean;
  showProjectionHint: boolean;
  submitError: string | null;
  onSubmitErrorChange: (next: string | null) => void;
  latestGauge?: SweetSpotGaugeMetrics;
  currentSelectorValue: string;
  modelSelectorOptions: readonly SelectMenuOption<string>[];
  thinkingCapability: ResolvedThinkingCapability;
  validEffortValue: ReasoningEffortLevel;
  availableEffortOptions: readonly ReasoningEffortLevel[];
  effortSelectorOptions: readonly SelectMenuOption<ReasoningEffortLevel>[];
  resolvedPolicy: ExecutionPermissionPolicy;
  effectivePermissionMode: ExecutionPermissionMode;
  swarmMode: boolean;
  onToggleSwarmMode?: () => void;
  onSubmit: () => void;
  onAbortRun?: (agentId: string) => void;
  onOpenSettings: () => void;
  onOpenPermissionSettings?: () => void;
  onOpenInspector: () => void;
  onNewStandaloneChat: () => void;
  onModelSelectionChange: (encoded: string) => void;
  onEffortChange: (effort: ReasoningEffortLevel) => void;
  onPermissionModeChange: (mode: ExecutionPermissionMode) => void;
  onUpdateAgentConfig: (agentId: string, patch: UpdateAgentConfigPatch) => Promise<void>;
  onDraftProjectChange?: (projectId: string | null) => void;
  onDraftAddProject?: () => void;
  onDraftBranchChange?: (branch: string | null) => void;
  onDraftIsolationChange?: (mode: WorkspaceIsolationMode) => void;
}

export function ChatComposer({
  locale,
  composerRef,
  draft,
  onDraftChange,
  attachments,
  onAttachmentsChange,
  previousDraft,
  onRestorePreviousDraft,
  onDismissPreviousDraft,
  activeAgent,
  newChatDraft,
  isDraftMode,
  isInProject,
  hasAnyActiveModel,
  activeModelVisionSupported,
  projects,
  draftProjectGit,
  draftProjectGitLoading,
  workspaceTree,
  onRequestWorkspaceTree,
  messagesCount,
  sendShortcut,
  isWorking,
  isAwaitingApproval,
  activeAgentPendingApprovalsCount,
  pendingChoicesCount,
  isSendBlocked,
  showProjectionHint,
  submitError,
  onSubmitErrorChange,
  latestGauge,
  currentSelectorValue,
  modelSelectorOptions,
  thinkingCapability,
  validEffortValue,
  availableEffortOptions,
  effortSelectorOptions,
  resolvedPolicy,
  effectivePermissionMode,
  swarmMode,
  onToggleSwarmMode,
  onSubmit,
  onAbortRun,
  onOpenSettings,
  onOpenPermissionSettings,
  onOpenInspector,
  onNewStandaloneChat,
  onModelSelectionChange,
  onEffortChange,
  onPermissionModeChange,
  onUpdateAgentConfig,
  onDraftProjectChange,
  onDraftAddProject,
  onDraftBranchChange,
  onDraftIsolationChange
}: ChatComposerProps) {
  const m = getMessages(locale);
  const composerId = useId();
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const isComposingRef = useRef(false);
  const [isDraggingImage, setIsDraggingImage] = useState(false);
  const [mentionCtx, setMentionCtx] = useState<AtMentionContext | null>(null);
  const [mentionCaret, setMentionCaret] = useState(0);
  const [mentionActiveIdx, setMentionActiveIdx] = useState(0);
  const [mentionDismissedAt, setMentionDismissedAt] = useState<number | null>(null);

  const canUseFileMentions = Boolean(
    isInProject || (isDraftMode && Boolean(newChatDraft?.projectId))
  );

  const flattenedTree = useMemo(
    () => flattenWorkspaceTreeEntries(workspaceTree),
    [workspaceTree]
  );

  const mentionCandidates = useMemo(() => {
    if (!mentionCtx || !canUseFileMentions) {
      return [];
    }
    return filterWorkspaceMentionCandidates(flattenedTree, mentionCtx.query, 12);
  }, [canUseFileMentions, flattenedTree, mentionCtx]);

  const showMentionPopover = Boolean(
    canUseFileMentions &&
      mentionCtx &&
      mentionDismissedAt !== mentionCtx.startIndex
  );

  useEffect(() => {
    if (showMentionPopover && (!workspaceTree || workspaceTree.length === 0)) {
      onRequestWorkspaceTree?.();
    }
  }, [onRequestWorkspaceTree, showMentionPopover, workspaceTree]);

  useEffect(() => {
    setMentionActiveIdx(0);
  }, [mentionCtx?.query, mentionCtx?.startIndex]);

  const syncMentionState = useCallback(
    (nextText: string, caret: number) => {
      if (!canUseFileMentions) {
        setMentionCtx(null);
        return;
      }
      const ctx = extractAtMentionContext(nextText, caret);
      setMentionCtx(ctx);
      setMentionCaret(caret);
      if (!ctx || ctx.startIndex !== mentionDismissedAt) {
        setMentionDismissedAt(null);
      }
    },
    [canUseFileMentions, mentionDismissedAt]
  );

  const handleSelectMention = useCallback(
    (entry: FlattenedWorkspaceEntry) => {
      if (!mentionCtx) {
        return;
      }
      const { nextText, nextCaret } = applyAtMentionSelection(
        draft,
        mentionCtx.startIndex,
        mentionCaret,
        entry.path
      );
      onDraftChange(nextText);
      setMentionCtx(null);
      setMentionDismissedAt(null);
      window.requestAnimationFrame(() => {
        const el = composerRef.current;
        if (el) {
          el.focus();
          el.setSelectionRange(nextCaret, nextCaret);
        }
      });
    },
    [composerRef, draft, mentionCaret, mentionCtx, onDraftChange]
  );

  const addImageFiles = useCallback(
    async (files: readonly File[]) => {
      if (files.length === 0) {
        return;
      }
      const remainingSlots = MAX_IMAGE_ATTACHMENTS - attachments.length;
      if (remainingSlots <= 0) {
        onSubmitErrorChange(m.composer.maxAttachmentsHint(MAX_IMAGE_ATTACHMENTS));
        return;
      }

      const accepted: ChatImageAttachment[] = [];
      let errorMsg: string | null = null;

      for (const file of files) {
        if (accepted.length >= remainingSlots) {
          errorMsg = m.composer.maxAttachmentsHint(MAX_IMAGE_ATTACHMENTS);
          break;
        }
        const validation = validateImageFile(file);
        if (!validation.ok) {
          errorMsg =
            validation.reason === 'too_large'
              ? locale === 'zh-CN'
                ? '单张图片大小不能超过 8 MB。'
                : 'Each image attachment must be 8 MB or smaller.'
              : locale === 'zh-CN'
                ? '仅支持 PNG、JPEG、WebP 或 GIF 图片格式。'
                : 'Only PNG, JPEG, WebP, and GIF images are supported.';
          continue;
        }
        try {
          const dataUrl = await readFileAsDataUrl(file);
          const dataBase64 = decodeBase64FromDataUrl(dataUrl);
          if (!dataBase64) {
            continue;
          }
          accepted.push({
            id: `img-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`,
            mimeType: validation.mimeType,
            dataBase64,
            ...(file.name ? { fileName: file.name } : {})
          });
        } catch {
          errorMsg =
            locale === 'zh-CN'
              ? '无法读取粘贴或选择的图片文件。'
              : 'Failed to read image attachment.';
        }
      }

      if (accepted.length > 0) {
        onAttachmentsChange((prev) => [...prev, ...accepted].slice(0, MAX_IMAGE_ATTACHMENTS));
      }
      if (errorMsg) {
        onSubmitErrorChange(errorMsg);
      } else if (accepted.length > 0) {
        onSubmitErrorChange(null);
      }
    },
    [attachments.length, locale, m.composer, onAttachmentsChange, onSubmitErrorChange]
  );

  const handlePaste = (event: ClipboardEvent<HTMLTextAreaElement>) => {
    const clipboardData = event.clipboardData;
    if (!clipboardData) {
      return;
    }
    const imageFiles: File[] = [];
    if (clipboardData.items && clipboardData.items.length > 0) {
      for (const item of Array.from(clipboardData.items)) {
        if (item.kind === 'file' && item.type.startsWith('image/')) {
          const file = item.getAsFile();
          if (file) {
            imageFiles.push(file);
          }
        }
      }
    } else if (clipboardData.files && clipboardData.files.length > 0) {
      for (const file of Array.from(clipboardData.files)) {
        if (file.type.startsWith('image/')) {
          imageFiles.push(file);
        }
      }
    }
    if (imageFiles.length === 0) {
      return;
    }
    const plainText = clipboardData.getData('text/plain');
    if (!plainText) {
      event.preventDefault();
    }
    void addImageFiles(imageFiles);
  };

  const handleDragOver = (event: DragEvent<HTMLFormElement>) => {
    if (Array.from(event.dataTransfer?.types ?? []).includes('Files')) {
      event.preventDefault();
      if (!isDraggingImage) {
        setIsDraggingImage(true);
      }
    }
  };

  const handleDragLeave = (event: DragEvent<HTMLFormElement>) => {
    if (event.currentTarget.contains(event.relatedTarget as Node | null)) {
      return;
    }
    setIsDraggingImage(false);
  };

  const handleDrop = (event: DragEvent<HTMLFormElement>) => {
    setIsDraggingImage(false);
    const files = Array.from(event.dataTransfer?.files ?? []).filter((f) =>
      f.type.startsWith('image/')
    );
    if (files.length === 0) {
      return;
    }
    event.preventDefault();
    void addImageFiles(files);
  };

  const handleSubmit = (event: FormEvent) => {
    event.preventDefault();
    onSubmit();
  };

  const handleKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    const native = event.nativeEvent as unknown as { isComposing?: boolean; keyCode?: number };
    if (isComposingRef.current || native.isComposing || native.keyCode === 229) {
      return;
    }

    if (showMentionPopover) {
      if (event.key === 'ArrowDown') {
        event.preventDefault();
        if (mentionCandidates.length > 0) {
          setMentionActiveIdx((prev) => (prev + 1) % mentionCandidates.length);
        }
        return;
      }
      if (event.key === 'ArrowUp') {
        event.preventDefault();
        if (mentionCandidates.length > 0) {
          setMentionActiveIdx(
            (prev) => (prev - 1 + mentionCandidates.length) % mentionCandidates.length
          );
        }
        return;
      }
      if (event.key === 'Escape') {
        event.preventDefault();
        if (mentionCtx) {
          setMentionDismissedAt(mentionCtx.startIndex);
        }
        setMentionCtx(null);
        return;
      }
      if ((event.key === 'Enter' || event.key === 'Tab') && mentionCandidates.length > 0) {
        event.preventDefault();
        const chosen = mentionCandidates[mentionActiveIdx] ?? mentionCandidates[0];
        if (chosen) {
          handleSelectMention(chosen);
        }
        return;
      }
    }

    if (event.key !== 'Enter') {
      return;
    }
    if (sendShortcut === 'enter') {
      if (!event.shiftKey && !event.metaKey && !event.ctrlKey && !event.altKey) {
        event.preventDefault();
        if (!isSendBlocked) {
          onSubmit();
        }
      }
    } else if ((event.metaKey || event.ctrlKey) && !event.shiftKey) {
      event.preventDefault();
      if (!isSendBlocked) {
        onSubmit();
      }
    }
  };

  const draftBranches = draftProjectGit?.isGitRepo ? draftProjectGit.branches : [];
  const canUseDraftWorktree = Boolean(
    draftProjectGit?.isGitRepo && draftProjectGit.worktreeSupported !== false
  );

  const draftProjectOptions = useMemo<SelectMenuOption<string>[]>(() => {
    const colon = locale === 'zh-CN' ? '：' : ': ';
    return [
      { value: '', label: `${m.composer.projectLabel}${colon}${m.composer.noProjectOption}` },
      ...projects.map((proj) => ({ value: proj.projectId, label: proj.name })),
      { value: ADD_PROJECT_SENTINEL, label: m.composer.addProjectOption }
    ];
  }, [locale, m.composer.addProjectOption, m.composer.noProjectOption, m.composer.projectLabel, projects]);

  const draftBranchOptions = useMemo<SelectMenuOption<string>[]>(
    () => draftBranches.map((branch) => ({ value: branch, label: branch })),
    [draftBranches]
  );

  const permissionSelectorOptions = useMemo<SelectMenuOption<ExecutionPermissionMode>[]>(
    () => [
      {
        value: 'auto',
        label: m.permissions.modes.auto.shortLabel,
        description: m.permissions.modes.auto.description,
        icon: (
          <ShieldCheck
            size={14}
            weight="regular"
            className="text-[var(--ink-secondary)]"
            aria-hidden="true"
          />
        ),
        badge: resolvedPolicy.mode === 'auto' ? m.permissions.defaultTag : undefined
      },
      {
        value: 'ask',
        label: m.permissions.modes.ask.shortLabel,
        description: m.permissions.modes.ask.description,
        icon: (
          <HandPalm
            size={14}
            weight="regular"
            className="text-[var(--tone-amber)]"
            aria-hidden="true"
          />
        ),
        badge: resolvedPolicy.mode === 'ask' ? m.permissions.defaultTag : undefined
      },
      {
        value: 'full_auto',
        label: m.permissions.modes.full_auto.shortLabel,
        description: m.permissions.modes.full_auto.description,
        icon: (
          <Lightning
            size={14}
            weight="fill"
            className="text-[var(--tone-amber)]"
            aria-hidden="true"
          />
        ),
        badge: resolvedPolicy.mode === 'full_auto' ? m.permissions.defaultTag : undefined
      }
    ],
    [m.permissions.defaultTag, m.permissions.modes, resolvedPolicy.mode]
  );

  const permissionLeadingIcon =
    effectivePermissionMode === 'full_auto' ? (
      <Lightning size={13} weight="fill" aria-hidden="true" />
    ) : effectivePermissionMode === 'ask' ? (
      <HandPalm size={13} weight="regular" className="text-[var(--tone-amber)]" aria-hidden="true" />
    ) : (
      <ShieldCheck
        size={13}
        weight="regular"
        className="text-[var(--ink-secondary)]"
        aria-hidden="true"
      />
    );

  const fillPct = latestGauge ? Math.min(100, Math.round(latestGauge.fillPercent)) : 0;
  const horizonColor =
    latestGauge?.status === 'compacting'
      ? 'var(--tone-rose)'
      : latestGauge?.status === 'approaching'
        ? 'var(--tone-amber)'
        : 'var(--accent-ink)';

  const showSlashMenu = draft.startsWith('/') && !draft.includes(' ') && !draft.includes('\n');
  const canSendPayload = draft.trim().length > 0 || attachments.length > 0;
  const isAttachmentLimitReached = attachments.length >= MAX_IMAGE_ATTACHMENTS;
  const showVisionWarning =
    attachments.length > 0 && activeModelVisionSupported === false;

  return (
    <div className="shrink-0 px-6 pt-2 pb-5">
      <div className="mx-auto max-w-[740px]">
        {/* Rewind Draft Recovery Strip (P1-09) */}
        {!isDraftMode && previousDraft && previousDraft.trim().length > 0 && (
          <div
            role="status"
            data-testid="rewind-draft-recovery"
            className="mb-2 flex items-center justify-between gap-2 px-1 text-[12px] text-[var(--ink-muted)]"
          >
            <div className="flex min-w-0 items-center gap-2">
              <ArrowUUpLeft size={12.5} weight="regular" className="shrink-0" aria-hidden="true" />
              <span className="truncate">
                {locale === 'zh-CN'
                  ? '已暂存之前的未发送草稿'
                  : 'Previous unsent draft saved'}
              </span>
              {onRestorePreviousDraft && (
                <button
                  type="button"
                  onClick={onRestorePreviousDraft}
                  className="shrink-0 font-medium text-[var(--accent-ink)] hover:underline cursor-pointer"
                >
                  {m.composer.restorePreviousDraft}
                </button>
              )}
            </div>
            {onDismissPreviousDraft && (
              <button
                type="button"
                aria-label={m.composer.dismissPreviousDraft}
                onClick={onDismissPreviousDraft}
                className="inline-flex h-5 w-5 shrink-0 items-center justify-center rounded text-[var(--ink-muted)] hover:bg-[var(--surface-hover)] hover:text-[var(--ink-primary)] transition-colors cursor-pointer"
              >
                <X size={11} weight="bold" aria-hidden="true" />
              </button>
            )}
          </div>
        )}

        {/* New-Chat Draft Context Bar: Project Binding + Conditional Git Branch & Worktree */}
        {isDraftMode && newChatDraft && hasAnyActiveModel && (
          <div
            role="region"
            aria-label={m.composer.projectLabel}
            className="mb-2 flex flex-wrap items-center gap-1.5 px-1"
          >
            <div className="max-w-[240px]">
              <SelectMenu
                compact
                variant="ghost"
                ariaLabel={m.composer.projectLabel}
                value={newChatDraft.projectId ?? ''}
                options={draftProjectOptions}
                onChange={(val) => {
                  if (val === ADD_PROJECT_SENTINEL) {
                    onDraftAddProject?.();
                    return;
                  }
                  onDraftProjectChange?.(val || null);
                }}
              />
            </div>

            {newChatDraft.projectId && draftProjectGitLoading && (
              <span className="px-2 py-1 text-[11.5px] text-[var(--ink-muted)]">
                {m.composer.checkingGit}
              </span>
            )}

            {newChatDraft.projectId && !draftProjectGitLoading && draftProjectGit?.isGitRepo && (
              <>
                {draftBranches.length > 0 && (
                  <div className="max-w-[200px]">
                    <SelectMenu
                      compact
                      variant="ghost"
                      ariaLabel={m.composer.branchLabel}
                      value={newChatDraft.baseBranch ?? draftBranches[0] ?? ''}
                      options={draftBranchOptions}
                      onChange={(val) => onDraftBranchChange?.(val || null)}
                    />
                  </div>
                )}

                {canUseDraftWorktree && (
                  <button
                    type="button"
                    aria-pressed={newChatDraft.isolationMode === 'git_worktree'}
                    title={
                      newChatDraft.isolationMode === 'git_worktree'
                        ? m.composer.worktreeActive
                        : m.composer.worktreeDraftTooltip
                    }
                    onClick={() =>
                      onDraftIsolationChange?.(
                        newChatDraft.isolationMode === 'git_worktree'
                          ? 'shared_tree'
                          : 'git_worktree'
                      )
                    }
                    className={`inline-flex items-center gap-1 rounded-md px-2 py-1 text-[12px] transition-colors cursor-pointer ${
                      newChatDraft.isolationMode === 'git_worktree'
                        ? 'bg-[var(--surface-hover)] text-[var(--accent-ink)] font-medium'
                        : 'text-[var(--ink-secondary)] hover:bg-[var(--surface-hover)] hover:text-[var(--ink-primary)]'
                    }`}
                  >
                    <GitBranch size={13} weight="regular" aria-hidden="true" />
                    <span>{m.composer.worktreeToggle}</span>
                  </button>
                )}
              </>
            )}
          </div>
        )}

        {showProjectionHint && !isDraftMode && hasAnyActiveModel && (
          <div
            role="status"
            className="mb-2 flex items-center gap-2 rounded-xl bg-[var(--surface-rail)] px-3 py-1.5 text-[12px] text-[var(--ink-secondary)]"
          >
            <Sparkle
              size={13}
              weight="regular"
              className="shrink-0 text-[var(--accent-ink)]"
              aria-hidden="true"
            />
            <span>{m.composer.projectionHint}</span>
          </div>
        )}

        {submitError && (
          <div
            role="alert"
            className="mb-2 flex items-center gap-2 rounded-xl bg-[var(--tone-rose-soft)] px-3 py-2 text-[12px] text-[var(--tone-rose)]"
          >
            <WarningCircle size={14} weight="fill" className="shrink-0" aria-hidden="true" />
            <span className="min-w-0 flex-1 break-words">{submitError}</span>
          </div>
        )}

        {!hasAnyActiveModel ? (
          <div className="flex items-center justify-between gap-4 rounded-2xl bg-[var(--surface-elevated)] px-4 py-3.5 shadow-[var(--shadow-composer)]">
            <span className="text-[13px] text-[var(--ink-secondary)]">
              {m.composer.noModelsHint}
            </span>
            <button
              type="button"
              onClick={onOpenSettings}
              className="inline-flex shrink-0 items-center gap-1.5 rounded-lg bg-[var(--accent)] px-3 py-1.5 text-[12.5px] font-medium text-[var(--accent-contrast)] hover:bg-[var(--accent-hover)] transition-colors cursor-pointer"
            >
              <span>{m.composer.goToSettings}</span>
              <ArrowRight size={13} weight="regular" aria-hidden="true" />
            </button>
          </div>
        ) : (
          <div className="relative">
            {/* @file Workspace Fuzzy Autocomplete Popover (UX-03) */}
            {showMentionPopover && (
              <div
                role="listbox"
                data-testid="at-file-popover"
                aria-label={locale === 'zh-CN' ? '引用工作区文件' : 'Mention workspace file'}
                className="fg-popover-menu absolute bottom-[calc(100%+8px)] left-0 z-30 flex max-h-[240px] w-[320px] flex-col overflow-hidden ring-1 ring-inset ring-[var(--edge-subtle)]"
              >
                <div className="flex-1 overflow-y-auto p-1">
                  {mentionCandidates.length === 0 ? (
                    <div className="px-2.5 py-3 text-center text-[12px] text-[var(--ink-muted)]">
                      {m.composer.fileMentionEmpty}
                    </div>
                  ) : (
                    mentionCandidates.map((entry, idx) => {
                      const isActive = idx === mentionActiveIdx;
                      return (
                        <button
                          key={entry.path}
                          type="button"
                          role="option"
                          aria-selected={isActive}
                          onMouseEnter={() => setMentionActiveIdx(idx)}
                          onMouseDown={(e) => {
                            e.preventDefault();
                            handleSelectMention(entry);
                          }}
                          className={`flex h-[34px] w-full items-center gap-2 rounded-[7px] px-2 text-left transition-colors cursor-pointer ${
                            isActive
                              ? 'bg-[var(--surface-active)] text-[var(--ink-primary)]'
                              : 'text-[var(--ink-secondary)] hover:bg-[var(--surface-hover)] hover:text-[var(--ink-primary)]'
                          }`}
                        >
                          {entry.type === 'directory' ? (
                            <FolderSimple
                              size={14}
                              weight="regular"
                              className="shrink-0 text-[var(--ink-muted)]"
                              aria-hidden="true"
                            />
                          ) : (
                            <FileText
                              size={14}
                              weight="regular"
                              className="shrink-0 text-[var(--ink-muted)]"
                              aria-hidden="true"
                            />
                          )}
                          <span className="shrink-0 text-[12.5px] font-medium text-[var(--ink-primary)]">
                            {entry.name}
                          </span>
                          {entry.dir && (
                            <span className="min-w-0 flex-1 truncate font-mono text-[11px] text-[var(--ink-muted)]">
                              {entry.dir}
                            </span>
                          )}
                        </button>
                      );
                    })
                  )}
                </div>
                <div className="border-t border-[var(--edge-whisper)] px-2.5 py-1 text-[10.5px] text-[var(--ink-muted)] select-none">
                  {locale === 'zh-CN'
                    ? '↑↓ 选择 · Enter / Tab 插入 · Esc 关闭'
                    : '↑↓ Select · Enter / Tab Insert · Esc Close'}
                </div>
              </div>
            )}

            <form
              onSubmit={handleSubmit}
              onDragOver={handleDragOver}
              onDragLeave={handleDragLeave}
              onDrop={handleDrop}
              className={`relative overflow-hidden rounded-2xl bg-[var(--surface-elevated)] pb-2.5 ring-1 ring-inset shadow-[var(--shadow-composer)] transition-shadow ${
                isDraggingImage
                  ? 'ring-[var(--accent-focus-ring)]'
                  : 'ring-[var(--edge-whisper)] focus-within:ring-[var(--edge-subtle)]'
              }`}
            >
              {/* Flush 2px sweet-spot context horizon */}
              {latestGauge && (
                <div
                  aria-hidden="true"
                  className="pointer-events-none absolute inset-x-0 top-0 h-[2px] bg-[var(--surface-hover)]"
                >
                  <div
                    className="h-full transition-[width] duration-200"
                    style={{ width: `${fillPct}%`, backgroundColor: horizonColor }}
                  />
                </div>
              )}

              {/* Attached Image Thumbnail Strip (UX-03, ZERO outer box) */}
              {attachments.length > 0 && (
                <div
                  data-testid="composer-image-strip"
                  className="flex flex-wrap gap-2 px-3.5 pt-3 pb-1"
                >
                  {attachments.map((att, index) => {
                    const key = att.id ?? `${att.fileName ?? 'img'}-${index}`;
                    const dataUrl = `data:${att.mimeType};base64,${att.dataBase64}`;
                    return (
                      <div
                        key={key}
                        className="group relative h-12 w-12 overflow-hidden rounded-lg bg-[var(--surface-field)] ring-1 ring-inset ring-[var(--edge-whisper)]"
                      >
                        <img
                          src={dataUrl}
                          alt={att.fileName ?? `Image ${index + 1}`}
                          className="h-full w-full object-cover"
                        />
                        <button
                          type="button"
                          aria-label={m.composer.removeAttachment}
                          title={m.composer.removeAttachment}
                          onClick={() =>
                            onAttachmentsChange((prev) =>
                              prev.filter((_, idx) => idx !== index)
                            )
                          }
                          className="absolute top-0.5 right-0.5 inline-flex h-4 w-4 items-center justify-center rounded-full bg-[var(--ink-primary)] text-[var(--surface-canvas)] opacity-0 group-hover:opacity-100 focus:opacity-100 transition-opacity cursor-pointer"
                        >
                          <X size={10} weight="bold" aria-hidden="true" />
                        </button>
                      </div>
                    );
                  })}
                </div>
              )}

              {showVisionWarning && (
                <p
                  role="status"
                  className="px-3.5 pb-1 text-[11.5px] text-[var(--tone-amber)]"
                >
                  {m.composer.visionUnsupportedHint}
                </p>
              )}

              <div className={attachments.length > 0 ? 'px-4 pt-1' : 'px-4 pt-3.5'}>
                {showSlashMenu && (
                  <div
                    role="listbox"
                    aria-label={m.composer.quickCommandsLabel}
                    className="mb-2 flex flex-col gap-0.5 rounded-xl bg-[var(--surface-field)] p-1.5"
                  >
                    {isInProject && (
                      <button
                        type="button"
                        onClick={() => {
                          onDraftChange(
                            locale === 'zh-CN'
                              ? '请拉上项目内的伙伴组成协作组，分工完成：'
                              : 'Team up with peers in this workspace to: '
                          );
                          composerRef.current?.focus();
                        }}
                        className="rounded-lg px-2.5 py-1.5 text-left text-[12.5px] text-[var(--ink-secondary)] hover:bg-[var(--surface-hover)] hover:text-[var(--ink-primary)] cursor-pointer"
                      >
                        {m.composer.slashTeamHint}
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => {
                        onDraftChange('/swarm ');
                        composerRef.current?.focus();
                      }}
                      className="rounded-lg px-2.5 py-1.5 text-left text-[12.5px] text-[var(--ink-secondary)] hover:bg-[var(--surface-hover)] hover:text-[var(--ink-primary)] cursor-pointer"
                    >
                      {m.composer.slashSwarmHint}
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        onDraftChange('');
                        onSubmitErrorChange(null);
                        onNewStandaloneChat();
                      }}
                      className="rounded-lg px-2.5 py-1.5 text-left text-[12.5px] text-[var(--ink-secondary)] hover:bg-[var(--surface-hover)] hover:text-[var(--ink-primary)] cursor-pointer"
                    >
                      {m.composer.slashNewHint}
                    </button>
                  </div>
                )}

                <input
                  ref={fileInputRef}
                  type="file"
                  accept="image/png,image/jpeg,image/webp,image/gif"
                  multiple
                  tabIndex={-1}
                  aria-hidden="true"
                  className="hidden"
                  onChange={(e) => {
                    const picked = Array.from(e.target.files ?? []);
                    e.target.value = '';
                    if (picked.length > 0) {
                      void addImageFiles(picked);
                    }
                  }}
                />

                <label htmlFor={composerId} className="sr-only">
                  {m.composer.placeholderEnter}
                </label>
                <textarea
                  ref={composerRef}
                  id={composerId}
                  rows={1}
                  value={draft}
                  onChange={(e) => {
                    const nextVal = e.target.value;
                    const caret = e.target.selectionStart ?? nextVal.length;
                    onDraftChange(nextVal);
                    syncMentionState(nextVal, caret);
                    if (submitError) {
                      onSubmitErrorChange(null);
                    }
                  }}
                  onClick={(e) => {
                    const el = e.currentTarget;
                    syncMentionState(el.value, el.selectionStart ?? el.value.length);
                  }}
                  onKeyUp={(e) => {
                    if (
                      e.key === 'ArrowLeft' ||
                      e.key === 'ArrowRight' ||
                      e.key === 'Home' ||
                      e.key === 'End'
                    ) {
                      const el = e.currentTarget;
                      syncMentionState(el.value, el.selectionStart ?? el.value.length);
                    }
                  }}
                  onPaste={handlePaste}
                  onCompositionStart={() => {
                    isComposingRef.current = true;
                  }}
                  onCompositionEnd={() => {
                    isComposingRef.current = false;
                  }}
                  onKeyDown={handleKeyDown}
                  placeholder={
                    pendingChoicesCount > 0
                      ? m.composer.choiceBlockedPlaceholder
                      : isAwaitingApproval || activeAgentPendingApprovalsCount > 0
                        ? m.approval.composerBlockedPlaceholder
                        : isWorking && activeAgent
                          ? m.composer.workingSteerPlaceholder
                          : isDraftMode
                            ? sendShortcut === 'enter'
                              ? m.composer.draftPlaceholderEnter
                              : m.composer.draftPlaceholderModEnter
                            : sendShortcut === 'enter'
                              ? m.composer.placeholderEnter
                              : m.composer.placeholderModEnter
                  }
                  className="w-full max-h-[180px] min-h-[44px] resize-none overflow-y-auto bg-transparent text-[14px] leading-relaxed text-[var(--ink-primary)] placeholder:text-[var(--ink-muted)] focus:outline-none"
                />

                <div className="mt-1.5 flex flex-wrap items-center justify-between gap-2">
                  <div className="flex flex-wrap items-center gap-1 min-w-0">
                    <button
                      type="button"
                      disabled={isAttachmentLimitReached}
                      aria-label={m.composer.attachImages}
                      title={
                        isAttachmentLimitReached
                          ? m.composer.maxAttachmentsHint(MAX_IMAGE_ATTACHMENTS)
                          : m.composer.attachImages
                      }
                      onClick={() => fileInputRef.current?.click()}
                      className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-md text-[var(--ink-secondary)] hover:bg-[var(--surface-hover)] hover:text-[var(--ink-primary)] disabled:opacity-35 disabled:cursor-not-allowed transition-colors cursor-pointer"
                    >
                      <Paperclip size={15} weight="regular" aria-hidden="true" />
                    </button>

                    <div className="max-w-[230px]">
                      <SelectMenu
                        compact
                        variant="ghost"
                        ariaLabel={m.composer.modelAndEffort}
                        value={currentSelectorValue}
                        options={modelSelectorOptions as SelectMenuOption<string>[]}
                        onChange={onModelSelectionChange}
                      />
                    </div>

                    {thinkingCapability.mode === 'always_on' && (
                      <span
                        title={m.composer.alwaysThinkingTooltip}
                        className="inline-flex items-center gap-1 rounded-lg px-2 py-1 text-[12px] text-[var(--ink-muted)] select-none"
                      >
                        <Sparkle size={12} weight="fill" aria-hidden="true" />
                        <span>{m.composer.alwaysThinkingBadge}</span>
                      </span>
                    )}

                    {thinkingCapability.mode === 'effort_levels' &&
                      availableEffortOptions.length > 0 && (
                        <div className="max-w-[190px]">
                          <SelectMenu
                            compact
                            variant="ghost"
                            ariaLabel={m.composer.effortPrefix}
                            value={validEffortValue}
                            options={effortSelectorOptions as SelectMenuOption<ReasoningEffortLevel>[]}
                            onChange={(next) => onEffortChange(next as ReasoningEffortLevel)}
                          />
                        </div>
                      )}

                    <div className="max-w-[160px]">
                      <SelectMenu
                        compact
                        variant="ghost"
                        tone={effectivePermissionMode === 'full_auto' ? 'amber' : 'default'}
                        leadingIcon={permissionLeadingIcon}
                        ariaLabel={m.permissions.selectorAriaLabel}
                        value={effectivePermissionMode}
                        options={permissionSelectorOptions}
                        onChange={(next) =>
                          onPermissionModeChange(next as ExecutionPermissionMode)
                        }
                        footerAction={
                          onOpenPermissionSettings
                            ? {
                                label: m.permissions.openPermissionSettings,
                                icon: <SlidersHorizontal size={13} aria-hidden="true" />,
                                onClick: onOpenPermissionSettings
                              }
                            : undefined
                        }
                      />
                    </div>

                    {onToggleSwarmMode && (
                      <button
                        type="button"
                        aria-pressed={Boolean(
                          swarmMode || draft.trimStart().startsWith('/swarm ')
                        )}
                        title={m.composer.swarmTooltip}
                        onClick={onToggleSwarmMode}
                        className={`inline-flex items-center gap-1.5 rounded-md px-2 py-1 text-[12px] transition-colors cursor-pointer ${
                          swarmMode || draft.trimStart().startsWith('/swarm ')
                            ? 'bg-[var(--surface-hover)] font-medium text-[var(--ink-primary)]'
                            : 'text-[var(--ink-secondary)] hover:bg-[var(--surface-hover)] hover:text-[var(--ink-primary)]'
                        }`}
                      >
                        <UsersThree
                          size={13}
                          weight={
                            swarmMode || draft.trimStart().startsWith('/swarm ')
                              ? 'fill'
                              : 'regular'
                          }
                          aria-hidden="true"
                        />
                        <span>{m.composer.swarmToggle}</span>
                        {(swarmMode || draft.trimStart().startsWith('/swarm ')) && (
                          <span
                            aria-hidden="true"
                            className="inline-block h-[5px] w-[5px] rounded-full bg-[var(--tone-emerald)]"
                          />
                        )}
                      </button>
                    )}

                    {!isDraftMode && activeAgent && isInProject && messagesCount === 0 && (
                      <button
                        type="button"
                        aria-pressed={activeAgent.isolationMode === 'git_worktree'}
                        title={
                          activeAgent.isolationMode === 'git_worktree'
                            ? m.composer.worktreeActive
                            : m.composer.worktreeToggle
                        }
                        onClick={() => {
                          const nextMode: WorkspaceIsolationMode =
                            activeAgent.isolationMode === 'git_worktree'
                              ? 'shared_tree'
                              : 'git_worktree';
                          void onUpdateAgentConfig(activeAgent.agentId, {
                            isolationMode: nextMode
                          });
                        }}
                        className={`inline-flex items-center gap-1 rounded-md px-2 py-1 text-[12px] transition-colors cursor-pointer ${
                          activeAgent.isolationMode === 'git_worktree'
                            ? 'bg-[var(--surface-hover)] text-[var(--accent-ink)] font-medium'
                            : 'text-[var(--ink-secondary)] hover:bg-[var(--surface-hover)] hover:text-[var(--ink-primary)]'
                        }`}
                      >
                        <GitBranch size={13} weight="regular" aria-hidden="true" />
                        <span>{m.composer.worktreeToggle}</span>
                      </button>
                    )}
                  </div>

                  <div className="flex items-center gap-2.5">
                    {latestGauge && (
                      <button
                        type="button"
                        title={m.composer.contextRingTitle(
                          fillPct,
                          latestGauge.estimatedInputTokens.toLocaleString(),
                          latestGauge.triggerThreshold.toLocaleString()
                        )}
                        onClick={onOpenInspector}
                        className="inline-flex items-center gap-1.5 rounded-md px-2 py-1 font-mono text-[11.5px] text-[var(--ink-muted)] hover:bg-[var(--surface-hover)] hover:text-[var(--ink-primary)] transition-colors cursor-pointer"
                      >
                        <span
                          className="inline-block h-1.5 w-1.5 rounded-full"
                          style={{ backgroundColor: horizonColor }}
                          aria-hidden="true"
                        />
                        <span>{fillPct}%</span>
                      </button>
                    )}

                    {isWorking && activeAgent ? (
                      <div className="flex items-center gap-1.5">
                        {canSendPayload && !isSendBlocked && (
                          <button
                            type="submit"
                            aria-label={m.composer.steer}
                            title={m.composer.steer}
                            className="inline-flex h-8 w-8 items-center justify-center rounded-lg bg-[var(--accent)] text-[var(--accent-contrast)] hover:bg-[var(--accent-hover)] transition-colors cursor-pointer"
                          >
                            <ArrowUp size={15} weight="bold" aria-hidden="true" />
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={() => onAbortRun?.(activeAgent.agentId)}
                          aria-label={m.composer.stop}
                          title={m.composer.stop}
                          className="inline-flex h-8 w-8 items-center justify-center rounded-lg bg-[var(--surface-active)] text-[var(--ink-primary)] ring-1 ring-inset ring-[var(--edge-subtle)] hover:bg-[var(--tone-rose-soft)] hover:text-[var(--tone-rose)] transition-colors cursor-pointer"
                        >
                          <Stop size={14} weight="fill" aria-hidden="true" />
                        </button>
                      </div>
                    ) : (
                      <button
                        type="submit"
                        disabled={!canSendPayload || isSendBlocked}
                        aria-label={m.composer.send}
                        title={m.composer.send}
                        className="inline-flex h-8 w-8 items-center justify-center rounded-lg bg-[var(--accent)] text-[var(--accent-contrast)] hover:bg-[var(--accent-hover)] disabled:opacity-30 disabled:cursor-not-allowed transition-colors cursor-pointer"
                      >
                        <ArrowUp size={15} weight="bold" aria-hidden="true" />
                      </button>
                    )}
                  </div>
                </div>
              </div>
            </form>
          </div>
        )}
      </div>
    </div>
  );
}
