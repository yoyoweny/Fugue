import { useCallback, useEffect, useRef, useState, type RefObject } from 'react';
import {
  findInPage,
  isNativeFindInPageSupported,
  listenFoundInPage,
  stopFindInPage
} from '../services/native-workbench-client';
import type { WorkbenchStore } from '../state/workbench-store';

export function collectDomFindMatches(
  container: HTMLElement | null,
  query: string
): HTMLElement[] {
  const needle = query.trim().toLowerCase();
  if (!container || !needle || typeof document === 'undefined') {
    return [];
  }
  const matches: HTMLElement[] = [];
  const walker = document.createTreeWalker(container, NodeFilter.SHOW_TEXT);
  let node = walker.nextNode();
  while (node) {
    const parent = node.parentElement;
    if (parent && !parent.closest('[data-find-bar="true"]')) {
      const text = (node.textContent ?? '').toLowerCase();
      if (text.length > 0) {
        let pos = text.indexOf(needle);
        while (pos !== -1) {
          matches.push(parent);
          pos = text.indexOf(needle, pos + needle.length);
        }
      }
    }
    node = walker.nextNode();
  }
  return matches;
}

export interface UseAppKeyboardShortcutsParams {
  store: WorkbenchStore;
  activeAgentId: string;
  hasActiveAgent: boolean;
  isDaemonError: boolean;
  anyDialogOpen: boolean;
  settingsDialogOpen: boolean;
  projectDialogOpen: boolean;
  accountSyncDialogOpen?: boolean;
  hasSettingsProject: boolean;
  hasActiveCitation: boolean;
  mainRef: RefObject<HTMLElement | null>;
  onToggleCommandPalette: () => void;
  onToggleSettings: () => void;
  onNewStandaloneChat: () => void;
}

export function useAppKeyboardShortcuts({
  store,
  activeAgentId,
  hasActiveAgent,
  isDaemonError,
  anyDialogOpen,
  settingsDialogOpen,
  projectDialogOpen,
  accountSyncDialogOpen = false,
  hasSettingsProject,
  hasActiveCitation,
  mainRef,
  onToggleCommandPalette,
  onToggleSettings,
  onNewStandaloneChat
}: UseAppKeyboardShortcutsParams) {
  const [findBarOpen, setFindBarOpen] = useState(false);
  const [findQuery, setFindQuery] = useState('');
  const [findMatches, setFindMatches] = useState<{ active: number; total: number }>({
    active: 0,
    total: 0
  });
  const findInputRef = useRef<HTMLInputElement | null>(null);
  const domMatchIndexRef = useRef(0);

  const closeFindBar = useCallback(() => {
    setFindBarOpen(false);
    setFindMatches({ active: 0, total: 0 });
    domMatchIndexRef.current = 0;
    if (isNativeFindInPageSupported()) {
      void stopFindInPage('clearSelection').catch(() => undefined);
    }
  }, []);

  const runFindQuery = useCallback(
    (query: string, opts?: { forward?: boolean; findNext?: boolean }) => {
      const trimmed = query.trim();
      if (!trimmed) {
        setFindMatches({ active: 0, total: 0 });
        domMatchIndexRef.current = 0;
        if (isNativeFindInPageSupported()) {
          void stopFindInPage('clearSelection').catch(() => undefined);
        }
        return;
      }
      if (isNativeFindInPageSupported()) {
        void findInPage(trimmed, {
          forward: opts?.forward ?? true,
          findNext: opts?.findNext ?? false
        }).catch(() => undefined);
        return;
      }
      const domMatches = collectDomFindMatches(mainRef.current, trimmed);
      if (domMatches.length === 0) {
        domMatchIndexRef.current = 0;
        setFindMatches({ active: 0, total: 0 });
        return;
      }
      let nextIdx = 0;
      if (opts?.findNext) {
        const step = opts.forward === false ? -1 : 1;
        nextIdx = (domMatchIndexRef.current + step + domMatches.length) % domMatches.length;
      }
      domMatchIndexRef.current = nextIdx;
      setFindMatches({ active: nextIdx + 1, total: domMatches.length });
      domMatches[nextIdx]?.scrollIntoView?.({ block: 'center', behavior: 'smooth' });
    },
    [mainRef]
  );

  useEffect(() => {
    if (!findBarOpen || !isNativeFindInPageSupported()) {
      return;
    }
    const unlisten = listenFoundInPage((ev) => {
      setFindMatches({
        active: ev.activeMatchOrdinal,
        total: ev.matches
      });
    });
    return () => {
      unlisten();
    };
  }, [findBarOpen]);

  useEffect(() => {
    if (findBarOpen && anyDialogOpen) {
      closeFindBar();
    }
  }, [anyDialogOpen, closeFindBar, findBarOpen]);

  useEffect(() => {
    if (findBarOpen) {
      setFindMatches({ active: 0, total: 0 });
      domMatchIndexRef.current = 0;
      if (findQuery.trim()) {
        runFindQuery(findQuery, { forward: true, findNext: false });
      }
    }
  }, [activeAgentId]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    const handleGlobalKey = (event: KeyboardEvent) => {
      if (!(event.metaKey || event.ctrlKey) || event.altKey || event.shiftKey) {
        return;
      }
      if (isDaemonError) {
        return;
      }
      const key = event.key.toLowerCase();
      if (key === 'k') {
        if (
          settingsDialogOpen ||
          projectDialogOpen ||
          accountSyncDialogOpen ||
          hasSettingsProject ||
          hasActiveCitation
        ) {
          return;
        }
        event.preventDefault();
        onToggleCommandPalette();
        return;
      }
      if (event.key === ',') {
        if (
          projectDialogOpen ||
          accountSyncDialogOpen ||
          hasSettingsProject ||
          hasActiveCitation
        ) {
          return;
        }
        event.preventDefault();
        onToggleSettings();
        return;
      }
      if (anyDialogOpen) {
        return;
      }
      if (key === 'f') {
        event.preventDefault();
        setFindBarOpen(true);
        window.requestAnimationFrame(() => {
          const el = findInputRef.current;
          if (el) {
            el.focus();
            el.select();
          }
        });
      } else if (key === 'b') {
        event.preventDefault();
        store.toggleSidebar();
      } else if (key === 'n') {
        event.preventDefault();
        onNewStandaloneChat();
      } else if (key === 'i') {
        if (hasActiveAgent) {
          event.preventDefault();
          store.toggleInspector();
        }
      }
    };
    window.addEventListener('keydown', handleGlobalKey);
    return () => {
      window.removeEventListener('keydown', handleGlobalKey);
    };
  }, [
    store,
    hasActiveAgent,
    isDaemonError,
    anyDialogOpen,
    settingsDialogOpen,
    projectDialogOpen,
    accountSyncDialogOpen,
    hasSettingsProject,
    hasActiveCitation,
    onToggleCommandPalette,
    onToggleSettings,
    onNewStandaloneChat
  ]);

  return {
    findBarOpen,
    findQuery,
    setFindQuery,
    findMatches,
    findInputRef,
    closeFindBar,
    runFindQuery
  };
}
