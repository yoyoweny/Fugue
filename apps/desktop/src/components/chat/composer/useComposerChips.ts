import { useCallback, useEffect, useRef, useState } from 'react';
import type { AgentInstanceSummary } from '@fugue/protocol';
import {
  omitRecordKey,
  ownRecordGet,
  withOwnRecordValue
} from '../../../state/helpers/preferences-storage';
import {
  EMPTY_COMPOSER_CHIPS,
  type ComposerChipState,
  type PastedSnippetChipItem,
  type PeerDragPayload,
  type WorkspaceFileDragPayload
} from './composer-chips-types';

export interface UseComposerChipsParams {
  composerKey: string;
  activeAgentId?: string;
  allAgents: readonly AgentInstanceSummary[];
  persistedChipsByKey?: Readonly<Record<string, ComposerChipState>>;
  onPersistChips?: (composerKey: string, next: ComposerChipState | null) => void;
  onExpandSnippetIntoDraft: (text: string) => void;
}

export function useComposerChips({
  composerKey,
  activeAgentId,
  allAgents,
  persistedChipsByKey,
  onPersistChips,
  onExpandSnippetIntoDraft
}: UseComposerChipsParams) {
  const [chipsByKey, setChipsByKey] = useState<Record<string, ComposerChipState>>(() => ({
    ...(persistedChipsByKey ?? {})
  }));
  const [highlightedPeerId, setHighlightedPeerId] = useState<string | null>(null);
  const highlightTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    if (!persistedChipsByKey) return;
    const persisted = ownRecordGet(persistedChipsByKey, composerKey);
    if (persisted && !Object.hasOwn(chipsByKey, composerKey)) {
      setChipsByKey((prev) =>
        Object.hasOwn(prev, composerKey) ? prev : withOwnRecordValue(prev, composerKey, persisted)
      );
    }
  }, [chipsByKey, composerKey, persistedChipsByKey]);

  useEffect(() => {
    return () => {
      if (highlightTimerRef.current !== null) {
        clearTimeout(highlightTimerRef.current);
      }
    };
  }, []);

  const chips = ownRecordGet(chipsByKey, composerKey) ?? EMPTY_COMPOSER_CHIPS;
  const chipsRef = useRef(chips);
  chipsRef.current = chips;

  const updateChipsForKey = useCallback(
    (targetKey: string, updater: (prev: ComposerChipState) => ComposerChipState) => {
      setChipsByKey((prev) => {
        const current = ownRecordGet(prev, targetKey) ?? EMPTY_COMPOSER_CHIPS;
        const next = updater(current);
        if (next === current) return prev;
        const isEmpty =
          next.peers.length === 0 &&
          next.filePaths.length === 0 &&
          next.pastedSnippets.length === 0 &&
          next.quotes.length === 0;
        onPersistChips?.(targetKey, isEmpty ? null : next);
        if (isEmpty) {
          return omitRecordKey(prev, targetKey);
        }
        return withOwnRecordValue(prev, targetKey, next);
      });
    },
    [onPersistChips]
  );

  const pulsePeerHighlight = useCallback((agentId: string) => {
    setHighlightedPeerId(agentId);
    if (highlightTimerRef.current !== null) {
      clearTimeout(highlightTimerRef.current);
    }
    highlightTimerRef.current = setTimeout(() => {
      highlightTimerRef.current = null;
      setHighlightedPeerId(null);
    }, 180);
  }, []);

  const addPeerChip = useCallback(
    (peer: PeerDragPayload, targetKey = composerKey) => {
      const cleanId = peer.agentId.trim();
      if (!cleanId || cleanId === activeAgentId) {
        return;
      }
      const existing = ownRecordGet(chipsByKey, targetKey)?.peers ?? [];
      if (existing.some((p) => p.agentId === cleanId)) {
        pulsePeerHighlight(cleanId);
        return;
      }
      const resolved = allAgents.find((a) => a.agentId === cleanId);
      updateChipsForKey(targetKey, (prev) => {
        if (prev.peers.some((p) => p.agentId === cleanId)) {
          return prev;
        }
        return {
          ...prev,
          peers: [
            ...prev.peers,
            {
              agentId: cleanId,
              displayName: resolved?.displayName ?? peer.displayName,
              engineType: resolved?.engineType ?? peer.engineType,
              lifecycleState: resolved?.lifecycleState ?? peer.lifecycleState,
              peerCollabCapability:
                resolved?.peerCollabCapability ?? peer.peerCollabCapability,
              ...(peer.latestPreview ? { latestPreview: peer.latestPreview } : {})
            }
          ]
        };
      });
    },
    [activeAgentId, allAgents, chipsByKey, composerKey, pulsePeerHighlight, updateChipsForKey]
  );

  const addPeerChipById = useCallback(
    (peerAgentId: string, targetKey = composerKey) => {
      const found = allAgents.find((a) => a.agentId === peerAgentId);
      if (!found) return;
      addPeerChip(
        {
          agentId: found.agentId,
          displayName: found.displayName,
          engineType: found.engineType,
          projectId: found.projectId,
          lifecycleState: found.lifecycleState,
          ...(found.peerCollabCapability !== undefined
            ? { peerCollabCapability: found.peerCollabCapability }
            : {})
        },
        targetKey
      );
    },
    [addPeerChip, allAgents, composerKey]
  );

  const addFilePathChip = useCallback(
    (file: WorkspaceFileDragPayload, targetKey = composerKey) => {
      const cleanPath = file.path.trim().replace(/^@+/, '').replace(/\\/g, '/');
      if (!cleanPath) return;
      updateChipsForKey(targetKey, (prev) => {
        if (prev.filePaths.some((f) => f.path === cleanPath)) {
          return prev;
        }
        return {
          ...prev,
          filePaths: [...prev.filePaths, { path: cleanPath, isDir: file.isDir }]
        };
      });
    },
    [composerKey, updateChipsForKey]
  );

  const addPastedSnippet = useCallback(
    (text: string, lineCount: number, charCount: number, targetKey = composerKey) => {
      if (!text) return;
      const item: PastedSnippetChipItem = {
        id: `paste-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
        text,
        lineCount,
        charCount
      };
      updateChipsForKey(targetKey, (prev) => ({
        ...prev,
        pastedSnippets: [...prev.pastedSnippets, item]
      }));
    },
    [composerKey, updateChipsForKey]
  );

  const addQuoteChip = useCallback(
    (text: string, sourceMessageId?: string, targetKey = composerKey) => {
      const clean = text.trim();
      if (!clean) return;
      updateChipsForKey(targetKey, (prev) => ({
        ...prev,
        quotes: [
          ...prev.quotes,
          {
            id: `quote-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
            text: clean,
            ...(sourceMessageId ? { sourceMessageId } : {})
          }
        ]
      }));
    },
    [composerKey, updateChipsForKey]
  );

  const removePeerChip = useCallback(
    (agentId: string) => {
      updateChipsForKey(composerKey, (prev) => ({
        ...prev,
        peers: prev.peers.filter((p) => p.agentId !== agentId)
      }));
    },
    [composerKey, updateChipsForKey]
  );

  const removeFilePathChip = useCallback(
    (path: string) => {
      updateChipsForKey(composerKey, (prev) => ({
        ...prev,
        filePaths: prev.filePaths.filter((f) => f.path !== path)
      }));
    },
    [composerKey, updateChipsForKey]
  );

  const removeQuoteChip = useCallback(
    (id: string) => {
      updateChipsForKey(composerKey, (prev) => ({
        ...prev,
        quotes: prev.quotes.filter((q) => q.id !== id)
      }));
    },
    [composerKey, updateChipsForKey]
  );

  const removePastedSnippet = useCallback(
    (id: string) => {
      updateChipsForKey(composerKey, (prev) => ({
        ...prev,
        pastedSnippets: prev.pastedSnippets.filter((s) => s.id !== id)
      }));
    },
    [composerKey, updateChipsForKey]
  );

  const expandPastedSnippet = useCallback(
    (snippet: PastedSnippetChipItem) => {
      removePastedSnippet(snippet.id);
      onExpandSnippetIntoDraft(snippet.text);
    },
    [onExpandSnippetIntoDraft, removePastedSnippet]
  );

  const removeLastChip = useCallback(() => {
    const current = chipsRef.current;
    if (current.pastedSnippets.length > 0) {
      removePastedSnippet(current.pastedSnippets[current.pastedSnippets.length - 1]!.id);
    } else if (current.quotes.length > 0) {
      removeQuoteChip(current.quotes[current.quotes.length - 1]!.id);
    } else if (current.filePaths.length > 0) {
      removeFilePathChip(current.filePaths[current.filePaths.length - 1]!.path);
    } else if (current.peers.length > 0) {
      removePeerChip(current.peers[current.peers.length - 1]!.agentId);
    }
  }, [removeFilePathChip, removePastedSnippet, removePeerChip, removeQuoteChip]);

  const clearChipsForKey = useCallback(
    (targetKey: string) => {
      onPersistChips?.(targetKey, null);
      setChipsByKey((prev) => omitRecordKey(prev, targetKey));
    },
    [onPersistChips]
  );

  return {
    chips,
    chipsRef,
    highlightedPeerId,
    addPeerChip,
    addPeerChipById,
    addFilePathChip,
    addPastedSnippet,
    addQuoteChip,
    removePeerChip,
    removeFilePathChip,
    removeQuoteChip,
    removePastedSnippet,
    expandPastedSnippet,
    removeLastChip,
    clearChipsForKey
  };
}
