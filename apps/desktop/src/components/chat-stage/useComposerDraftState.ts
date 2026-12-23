import { useCallback, useEffect, useRef, useState, type RefObject } from 'react';
import type {
  AgentInstanceSummary,
  ChatFileAttachment,
  ChatImageAttachment,
  SessionExtractFileAttachmentRpcParams,
  SessionExtractFileAttachmentRpcResult
} from '@fugue/protocol';
import { pickChatAttachments } from '../../services/desktop-bridge';
import { omitRecordKey, ownRecordGet, setOwnRecordValue, withOwnRecordValue } from '../../state/helpers/preferences-storage';
import { inferFormatFromFileName } from '../../state/store-helpers';
import type { NewChatDraftState, PersistedUnsentAttachments } from '../../state/workbench-store';
import {
  MAX_FILE_ATTACHMENTS,
  MAX_IMAGE_ATTACHMENTS,
  MAX_IMAGE_ATTACHMENT_BYTES,
  MAX_TEXT_FILE_EXTRACT_CHARS,
  SUPPORTED_IMAGE_MIME_TYPES
} from '../chat/ChatComposer';
import { compressBase64ImageAttachment } from '../chat/composer/image-compress';

export interface UseComposerDraftStateParams {
  composerKey: string;
  composerRef: RefObject<HTMLTextAreaElement | null>;
  activeAgent: AgentInstanceSummary | null;
  newChatDraft: NewChatDraftState | null;
  isDraftMode: boolean;
  persistedDraftsByKey?: Readonly<Record<string, string>>;
  persistedAttachmentsByKey?: Readonly<Record<string, PersistedUnsentAttachments>>;
  onPersistDraft?: (composerKey: string, text: string) => void;
  onPersistAttachments?: (composerKey: string, next: PersistedUnsentAttachments) => void;
  pendingComposerInsert?: {
    agentId: string;
    text: string;
    nonce: number;
    mode?: 'append' | 'replace' | 'chip';
    images?: ChatImageAttachment[];
    fileAttachments?: ChatFileAttachment[];
    referencedPeerAgentIds?: string[];
    peerAgentId?: string;
    workspaceFilePath?: string;
    quoteText?: string;
  } | null;
  onInsertChip?: (chip: {
    peerAgentId?: string;
    workspaceFilePath?: string;
    quoteText?: string;
  }) => void;
  onConsumeComposerInsert?: () => void;
  composerFocusNonce: number;
  onExtractFileAttachment?: (
    params: SessionExtractFileAttachmentRpcParams
  ) => Promise<SessionExtractFileAttachmentRpcResult | null>;
  setSubmitError: (next: string | null) => void;
}

export function useComposerDraftState({
  composerKey,
  composerRef,
  activeAgent,
  newChatDraft,
  isDraftMode,
  persistedDraftsByKey,
  persistedAttachmentsByKey,
  onPersistDraft,
  onPersistAttachments,
  pendingComposerInsert,
  onInsertChip,
  onConsumeComposerInsert,
  composerFocusNonce,
  onExtractFileAttachment,
  setSubmitError
}: UseComposerDraftStateParams) {
  const [draftsByKey, setDraftsByKey] = useState<Record<string, string>>(() => ({
    ...(persistedDraftsByKey ?? {})
  }));
  const [attachmentsByKey, setAttachmentsByKey] = useState<Record<string, ChatImageAttachment[]>>(
    () => {
      const seed: Record<string, ChatImageAttachment[]> = {};
      if (persistedAttachmentsByKey) {
        for (const [k, v] of Object.entries(persistedAttachmentsByKey)) {
          if (v.images && v.images.length > 0) {
            setOwnRecordValue(seed, k, v.images);
          }
        }
      }
      return seed;
    }
  );
  const [fileAttachmentsByKey, setFileAttachmentsByKey] = useState<
    Record<string, ChatFileAttachment[]>
  >(() => {
    const seed: Record<string, ChatFileAttachment[]> = {};
    if (persistedAttachmentsByKey) {
      for (const [k, v] of Object.entries(persistedAttachmentsByKey)) {
        if (v.files && v.files.length > 0) {
          setOwnRecordValue(seed, k, v.files);
        }
      }
    }
    return seed;
  });

  const draft = ownRecordGet(draftsByKey, composerKey) ?? '';
  const attachments = ownRecordGet(attachmentsByKey, composerKey) ?? [];
  const fileAttachments = ownRecordGet(fileAttachmentsByKey, composerKey) ?? [];

  const draftRef = useRef(draft);
  draftRef.current = draft;
  const attachmentsByKeyRef = useRef(attachmentsByKey);
  attachmentsByKeyRef.current = attachmentsByKey;
  const fileAttachmentsByKeyRef = useRef(fileAttachmentsByKey);
  fileAttachmentsByKeyRef.current = fileAttachmentsByKey;

  useEffect(() => {
    if (!persistedDraftsByKey) {
      return;
    }
    const persisted = ownRecordGet(persistedDraftsByKey, composerKey);
    if (persisted && !Object.hasOwn(draftsByKey, composerKey)) {
      setDraftsByKey((prev) =>
        Object.hasOwn(prev, composerKey) ? prev : { ...prev, [composerKey]: persisted }
      );
    }
  }, [composerKey, draftsByKey, persistedDraftsByKey]);

  useEffect(() => {
    if (!persistedAttachmentsByKey) {
      return;
    }
    const persisted = ownRecordGet(persistedAttachmentsByKey, composerKey);
    if (!persisted) {
      return;
    }
    if (persisted.images && persisted.images.length > 0 && !Object.hasOwn(attachmentsByKey, composerKey)) {
      setAttachmentsByKey((prev) =>
        Object.hasOwn(prev, composerKey) ? prev : { ...prev, [composerKey]: persisted.images! }
      );
    }
    if (persisted.files && persisted.files.length > 0 && !Object.hasOwn(fileAttachmentsByKey, composerKey)) {
      setFileAttachmentsByKey((prev) =>
        Object.hasOwn(prev, composerKey) ? prev : { ...prev, [composerKey]: persisted.files! }
      );
    }
  }, [attachmentsByKey, composerKey, fileAttachmentsByKey, persistedAttachmentsByKey]);

  const setDraftForKey = useCallback(
    (targetKey: string, next: string | ((prev: string) => string)) => {
      setDraftsByKey((prev) => {
        const current = ownRecordGet(prev, targetKey) ?? '';
        const resolved = typeof next === 'function' ? next(current) : next;
        if (resolved === current) {
          return prev;
        }
        onPersistDraft?.(targetKey, resolved);
        if (resolved.length === 0) {
          return omitRecordKey(prev, targetKey);
        }
        return withOwnRecordValue(prev, targetKey, resolved);
      });
    },
    [onPersistDraft]
  );

  const setDraft = useCallback(
    (next: string | ((prev: string) => string)) => setDraftForKey(composerKey, next),
    [composerKey, setDraftForKey]
  );

  const setAttachmentsForKey = useCallback(
    (
      targetKey: string,
      next: ChatImageAttachment[] | ((prev: ChatImageAttachment[]) => ChatImageAttachment[])
    ) => {
      setAttachmentsByKey((prev) => {
        const current = ownRecordGet(prev, targetKey) ?? [];
        const resolved = typeof next === 'function' ? next(current) : next;
        const currentFiles = ownRecordGet(fileAttachmentsByKeyRef.current, targetKey);
        onPersistAttachments?.(targetKey, {
          ...(resolved.length > 0 ? { images: resolved } : {}),
          ...(currentFiles && currentFiles.length > 0 ? { files: currentFiles } : {})
        });
        if (resolved.length === 0) {
          return omitRecordKey(prev, targetKey);
        }
        return withOwnRecordValue(prev, targetKey, resolved);
      });
    },
    [onPersistAttachments]
  );

  const setAttachments = useCallback(
    (next: ChatImageAttachment[] | ((prev: ChatImageAttachment[]) => ChatImageAttachment[])) =>
      setAttachmentsForKey(composerKey, next),
    [composerKey, setAttachmentsForKey]
  );

  const setFileAttachmentsForKey = useCallback(
    (
      targetKey: string,
      next: ChatFileAttachment[] | ((prev: ChatFileAttachment[]) => ChatFileAttachment[])
    ) => {
      setFileAttachmentsByKey((prev) => {
        const current = ownRecordGet(prev, targetKey) ?? [];
        const resolved = typeof next === 'function' ? next(current) : next;
        const currentImages = ownRecordGet(attachmentsByKeyRef.current, targetKey);
        onPersistAttachments?.(targetKey, {
          ...(currentImages && currentImages.length > 0 ? { images: currentImages } : {}),
          ...(resolved.length > 0 ? { files: resolved } : {})
        });
        if (resolved.length === 0) {
          return omitRecordKey(prev, targetKey);
        }
        return withOwnRecordValue(prev, targetKey, resolved);
      });
    },
    [onPersistAttachments]
  );

  const setFileAttachments = useCallback(
    (next: ChatFileAttachment[] | ((prev: ChatFileAttachment[]) => ChatFileAttachment[])) =>
      setFileAttachmentsForKey(composerKey, next),
    [composerKey, setFileAttachmentsForKey]
  );

  const handlePickNativeAttachments = useCallback(async (): Promise<boolean> => {
    const picked = await pickChatAttachments();
    if (picked.length === 0) {
      return (
        typeof window !== 'undefined' &&
        Boolean(
          (window as { fugueDesktop?: { pickChatAttachments?: unknown } }).fugueDesktop
            ?.pickChatAttachments
        )
      );
    }

    const acceptedImages: ChatImageAttachment[] = [];
    const acceptedFiles: ChatFileAttachment[] = [];
    let imageError: string | null = null;
    for (const item of picked) {
      if (
        item.kind === 'image' &&
        item.contentBase64 &&
        SUPPORTED_IMAGE_MIME_TYPES.has(item.mimeType as ChatImageAttachment['mimeType'])
      ) {
        const compressed = await compressBase64ImageAttachment(
          item.contentBase64,
          item.mimeType as ChatImageAttachment['mimeType'],
          item.fileName
        );
        if (compressed && compressed.compressedBytes > MAX_IMAGE_ATTACHMENT_BYTES) {
          imageError = `Image still exceeds 8 MB after compression: ${item.fileName}`;
          continue;
        }
        if (compressed?.dataBase64) {
          acceptedImages.push({
            id: `img-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`,
            mimeType: compressed.mimeType,
            dataBase64: compressed.dataBase64,
            fileName: item.fileName
          });
        }
        continue;
      }
      if (item.content !== undefined && !item.isBinary) {
        const truncated = item.content.length > MAX_TEXT_FILE_EXTRACT_CHARS;
        acceptedFiles.push({
          id: `file-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`,
          fileName: item.fileName,
          mimeType: item.mimeType,
          format: inferFormatFromFileName(item.fileName),
          textContent: truncated ? item.content.slice(0, MAX_TEXT_FILE_EXTRACT_CHARS) : item.content,
          sizeBytes: item.sizeBytes,
          ...(truncated ? { truncated: true } : {})
        });
      } else if (onExtractFileAttachment) {
        try {
          const extracted = await onExtractFileAttachment({
            fileName: item.fileName,
            mimeType: item.mimeType,
            ...(item.path ? { filePath: item.path } : {}),
            ...(item.contentBase64 ? { contentBase64: item.contentBase64 } : {})
          });
          if (extracted?.attachment) {
            acceptedFiles.push(extracted.attachment);
          }
        } catch (err) {
          setSubmitError(err instanceof Error ? err.message : String(err));
        }
      }
    }

    if (acceptedImages.length > 0) {
      setAttachments((prev) => [...prev, ...acceptedImages].slice(0, MAX_IMAGE_ATTACHMENTS));
    }
    if (acceptedFiles.length > 0) {
      setFileAttachments((prev) => [...prev, ...acceptedFiles].slice(0, MAX_FILE_ATTACHMENTS));
    }
    if (imageError) {
      setSubmitError(imageError);
    } else if (acceptedImages.length > 0 || acceptedFiles.length > 0) {
      setSubmitError(null);
    }
    return true;
  }, [onExtractFileAttachment, setAttachments, setFileAttachments, setSubmitError]);

  useEffect(() => {
    const el = composerRef.current;
    if (!el) {
      return;
    }
    el.style.height = 'auto';
    el.style.height = `${Math.min(180, Math.max(44, el.scrollHeight))}px`;
  }, [draft, composerKey, composerRef]);

  useEffect(() => {
    if (isDraftMode) {
      composerRef.current?.focus();
    }
  }, [isDraftMode, newChatDraft?.projectId, composerRef]);

  const consumedInsertNonceRef = useRef<number | null>(null);
  useEffect(() => {
    if (!pendingComposerInsert) {
      return;
    }
    const matchesTarget =
      pendingComposerInsert.agentId === '__draft__'
        ? isDraftMode || !activeAgent
        : Boolean(activeAgent && pendingComposerInsert.agentId === activeAgent.agentId);
    if (!matchesTarget) {
      return;
    }
    if (consumedInsertNonceRef.current === pendingComposerInsert.nonce) {
      return;
    }
    consumedInsertNonceRef.current = pendingComposerInsert.nonce;
    if (pendingComposerInsert.mode === 'chip') {
      onInsertChip?.({
        ...(pendingComposerInsert.peerAgentId
          ? { peerAgentId: pendingComposerInsert.peerAgentId }
          : {}),
        ...(pendingComposerInsert.workspaceFilePath
          ? { workspaceFilePath: pendingComposerInsert.workspaceFilePath }
          : {}),
        ...(pendingComposerInsert.quoteText ? { quoteText: pendingComposerInsert.quoteText } : {})
      });
      setSubmitError(null);
      window.requestAnimationFrame(() => composerRef.current?.focus());
      onConsumeComposerInsert?.();
      return;
    }
    if (!activeAgent) {
      return;
    }
    const isReplace = pendingComposerInsert.mode === 'replace';
    const snippet = isReplace ? pendingComposerInsert.text : pendingComposerInsert.text.trim();
    const insertedImages = pendingComposerInsert.images ?? [];
    const insertedFiles = pendingComposerInsert.fileAttachments ?? [];
    const insertedPeerIds = pendingComposerInsert.referencedPeerAgentIds ?? [];
    const targetKey = `agent:${pendingComposerInsert.agentId}`;
    if (insertedImages.length > 0) {
      setAttachmentsForKey(targetKey, (prev) =>
        [...prev, ...insertedImages].slice(0, MAX_IMAGE_ATTACHMENTS)
      );
    }
    if (insertedFiles.length > 0) {
      setFileAttachmentsForKey(targetKey, (prev) =>
        [...prev, ...insertedFiles].slice(0, MAX_FILE_ATTACHMENTS)
      );
    }
    for (const peerAgentId of insertedPeerIds) {
      onInsertChip?.({ peerAgentId });
    }
    if (
      isReplace ||
      snippet ||
      insertedImages.length > 0 ||
      insertedFiles.length > 0 ||
      insertedPeerIds.length > 0
    ) {
      if (isReplace || snippet) {
        setDraftForKey(targetKey, (prev) => {
          if (isReplace) {
            return snippet;
          }
          const existing = prev.trim();
          return existing ? `${prev.trimEnd()}\n\n${snippet}` : snippet;
        });
      }
      setSubmitError(null);
      window.requestAnimationFrame(() => {
        const el = composerRef.current;
        if (el) {
          el.focus();
          const len = el.value.length;
          el.setSelectionRange(len, len);
        }
      });
    }
    onConsumeComposerInsert?.();
  }, [pendingComposerInsert, activeAgent, isDraftMode, composerRef, onInsertChip, onConsumeComposerInsert, setAttachmentsForKey, setFileAttachmentsForKey, setDraftForKey, setSubmitError]);

  const lastHandledFocusNonceRef = useRef(composerFocusNonce);
  useEffect(() => {
    if (composerFocusNonce <= 0 || composerFocusNonce === lastHandledFocusNonceRef.current) {
      return;
    }
    lastHandledFocusNonceRef.current = composerFocusNonce;
    window.requestAnimationFrame(() => {
      const el = composerRef.current;
      if (el) {
        el.focus();
        const len = el.value.length;
        el.setSelectionRange(len, len);
      }
    });
  }, [composerFocusNonce, composerRef]);

  return {
    draft,
    draftRef,
    attachments,
    fileAttachments,
    setDraft,
    setDraftForKey,
    setAttachments,
    setAttachmentsForKey,
    setFileAttachments,
    setFileAttachmentsForKey,
    handlePickNativeAttachments
  };
}
