import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Pressable, ScrollView, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { AndroidSafeModal } from './AndroidSafeModal';
import {
  DiffHunkStateMachine,
  trackDiffHunkAction,
  type DiffHunkStateSnapshot,
  type MobileDiffEntry
} from '../core';
import type { MobileStrings } from '../i18n/mobile-i18n';
import type { StudioPalette, StudioTypographyScale } from '../theme/monochrome-studio';
import { copyTextToClipboard, triggerSelectionHaptic } from '../utils/native-bridge';
import { DiffFileSelector } from './diff-viewer/DiffFileSelector';
import { DiffHeaderBar, DiffUndoToastBar } from './diff-viewer/DiffHeaderBar';
import { DiffHunkBlock } from './diff-viewer/DiffHunkBlock';
import {
  buildSyntheticPostDiffText,
  parseDiffEntryWithMeta,
  resolveDiffLabels,
  type DiffHunkDecisionPayload,
  type DiffLineAnnotationTarget
} from './diff-viewer/diff-parse-helpers';
import { diffViewerStyles as styles } from './diff-viewer/diff-styles';

export type { DiffHunkDecisionPayload, DiffLineAnnotationTarget };

export interface DiffViewerSheetProps {
  visible: boolean;
  diffs: MobileDiffEntry[];
  initialDiffId?: string | null;
  palette: StudioPalette;
  typography?: StudioTypographyScale;
  t: MobileStrings;
  hapticsEnabled: boolean;
  readOnlyOffline?: boolean;
  onClose: () => void;
  /** Optional host file contents keyed by `diff.id` or `diff.filePath` for live hunk mutation. */
  fileContents?: Record<string, string>;
  /** Optional callback fired when a hunk Keep / Revert / Undo decision changes. */
  onHunkDecision?: (payload: DiffHunkDecisionPayload) => void;
  /** Optional callback fired when the user long-presses any diff line to send an annotation. */
  onAnnotateLine?: (target: DiffLineAnnotationTarget) => void;
}

const UNDO_TOAST_DURATION_MS = 4000;

export function DiffViewerSheet({
  visible,
  diffs,
  initialDiffId,
  palette,
  typography,
  t,
  hapticsEnabled,
  readOnlyOffline = false,
  onClose,
  fileContents,
  onHunkDecision,
  onAnnotateLine
}: DiffViewerSheetProps) {
  const insets = useSafeAreaInsets();
  const safeBottomPadding = Math.max(20, insets.bottom + 12);

  const [selectedDiffId, setSelectedDiffId] = useState<string | null>(initialDiffId ?? null);
  const [metaExpanded, setMetaExpanded] = useState(false);
  const [activeHunkIndex, setActiveHunkIndex] = useState(0);
  const [copiedPatch, setCopiedPatch] = useState(false);
  const [snapshotsByDiffId, setSnapshotsByDiffId] = useState<
    Record<string, DiffHunkStateSnapshot>
  >({});
  const [undoToast, setUndoToast] = useState<{
    diffId: string;
    hunkId: string;
    hunkIndexOneBased: number;
  } | null>(null);

  const machinesRef = useRef<Map<string, DiffHunkStateMachine>>(new Map());
  const hunkOffsetsRef = useRef<number[]>([]);
  const verticalScrollRef = useRef<ScrollView | null>(null);
  const copyTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const undoTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const clearUndoTimer = useCallback(() => {
    if (undoTimerRef.current) {
      clearTimeout(undoTimerRef.current);
      undoTimerRef.current = null;
    }
  }, []);

  useEffect(() => {
    if (visible) {
      setSelectedDiffId(initialDiffId ?? diffs[0]?.id ?? null);
      setMetaExpanded(false);
      setActiveHunkIndex(0);
      setCopiedPatch(false);
      setUndoToast(null);
      clearUndoTimer();
    } else {
      machinesRef.current.clear();
      setSnapshotsByDiffId({});
      setUndoToast(null);
      clearUndoTimer();
    }
  }, [visible, initialDiffId, diffs, clearUndoTimer]);

  useEffect(() => {
    return () => {
      if (copyTimerRef.current) {
        clearTimeout(copyTimerRef.current);
      }
      clearUndoTimer();
    };
  }, [clearUndoTimer]);

  const labels = useMemo(() => resolveDiffLabels(t), [t]);

  const activeDiff = useMemo(() => {
    if (diffs.length === 0) return null;
    return diffs.find((d) => d.id === selectedDiffId) ?? diffs[0] ?? null;
  }, [diffs, selectedDiffId]);

  const { fileDiff, metaLines } = useMemo(() => {
    if (!activeDiff) {
      return { fileDiff: null, metaLines: [] as string[] };
    }
    return parseDiffEntryWithMeta(activeDiff);
  }, [activeDiff]);

  const getOrCreateMachine = useCallback(
    (diff: MobileDiffEntry, parsed: NonNullable<typeof fileDiff>): DiffHunkStateMachine => {
      const existing = machinesRef.current.get(diff.id);
      if (existing) return existing;
      const providedText = fileContents?.[diff.id] ?? fileContents?.[diff.filePath];
      const initialBuffer = providedText ?? buildSyntheticPostDiffText(parsed);
      const machine = new DiffHunkStateMachine(parsed, initialBuffer);
      machinesRef.current.set(diff.id, machine);
      return machine;
    },
    [fileContents]
  );

  const activeSnapshot = useMemo(() => {
    if (!activeDiff || !fileDiff) return null;
    return snapshotsByDiffId[activeDiff.id] ?? getOrCreateMachine(activeDiff, fileDiff).getSnapshot();
  }, [activeDiff, fileDiff, snapshotsByDiffId, getOrCreateMachine]);

  const totalAdditions = useMemo(
    () => diffs.reduce((sum, d) => sum + d.additions, 0),
    [diffs]
  );
  const totalDeletions = useMemo(
    () => diffs.reduce((sum, d) => sum + d.deletions, 0),
    [diffs]
  );

  const codeFontSize = typography?.codeSize ?? 12.5;
  const codeLineHeight = typography?.codeLineHeight ?? 19;

  const handleSelectDiff = (diffId: string) => {
    setSelectedDiffId(diffId);
    setMetaExpanded(false);
    setActiveHunkIndex(0);
    setCopiedPatch(false);
    hunkOffsetsRef.current = [];
    verticalScrollRef.current?.scrollTo({ y: 0, animated: false });
  };

  const handleJumpHunk = (direction: 'prev' | 'next') => {
    if (!fileDiff || fileDiff.hunks.length === 0) return;
    const nextIdx =
      direction === 'prev'
        ? Math.max(0, activeHunkIndex - 1)
        : Math.min(fileDiff.hunks.length - 1, activeHunkIndex + 1);
    setActiveHunkIndex(nextIdx);
    const targetY = hunkOffsetsRef.current[nextIdx] ?? 0;
    verticalScrollRef.current?.scrollTo({ y: Math.max(0, targetY), animated: true });
  };

  const handleKeepHunk = (hunkId: string) => {
    if (!activeDiff || !fileDiff) return;
    const machine = getOrCreateMachine(activeDiff, fileDiff);
    const snapshot = machine.keepHunk(hunkId);
    setSnapshotsByDiffId((prev) => ({ ...prev, [activeDiff.id]: snapshot }));
    if (undoToast?.diffId === activeDiff.id && undoToast.hunkId === hunkId) {
      setUndoToast(null);
      clearUndoTimer();
    }
    onHunkDecision?.({
      diffId: activeDiff.id,
      filePath: activeDiff.filePath,
      hunkId,
      decision: 'kept',
      snapshot
    });
    trackDiffHunkAction('kept');
  };

  const handleRevertHunk = (hunkId: string, hunkIndexOneBased: number) => {
    if (!activeDiff || !fileDiff) return;
    const machine = getOrCreateMachine(activeDiff, fileDiff);
    const { snapshot } = machine.revertHunk(hunkId);
    setSnapshotsByDiffId((prev) => ({ ...prev, [activeDiff.id]: snapshot }));

    clearUndoTimer();
    setUndoToast({
      diffId: activeDiff.id,
      hunkId,
      hunkIndexOneBased
    });
    undoTimerRef.current = setTimeout(() => {
      setUndoToast(null);
      undoTimerRef.current = null;
    }, UNDO_TOAST_DURATION_MS);

    onHunkDecision?.({
      diffId: activeDiff.id,
      filePath: activeDiff.filePath,
      hunkId,
      decision: 'reverted',
      snapshot
    });
    trackDiffHunkAction('reverted');
  };

  const handleUndoRevert = () => {
    if (!undoToast) return;
    const machine = machinesRef.current.get(undoToast.diffId);
    if (!machine) {
      setUndoToast(null);
      clearUndoTimer();
      return;
    }
    triggerSelectionHaptic(hapticsEnabled);
    const restored = machine.undoLast();
    if (restored) {
      setSnapshotsByDiffId((prev) => ({ ...prev, [undoToast.diffId]: restored }));
      const decision = restored.decisions[undoToast.hunkId] ?? 'pending';
      onHunkDecision?.({
        diffId: undoToast.diffId,
        filePath: restored.filePath,
        hunkId: undoToast.hunkId,
        decision,
        snapshot: restored
      });
      trackDiffHunkAction(decision);
    }
    setUndoToast(null);
    clearUndoTimer();
  };

  const handleCopyPatch = () => {
    if (!activeDiff) return;
    triggerSelectionHaptic(hapticsEnabled);
    const patchHeader = activeDiff.diffPreview.startsWith('diff --git')
      ? activeDiff.diffPreview
      : `--- a/${activeDiff.filePath}\n+++ b/${activeDiff.filePath}\n${activeDiff.diffPreview}`;
    void copyTextToClipboard(patchHeader).then((ok) => {
      if (!ok) return;
      setCopiedPatch(true);
      if (copyTimerRef.current) {
        clearTimeout(copyTimerRef.current);
      }
      copyTimerRef.current = setTimeout(() => {
        setCopiedPatch(false);
      }, 1500);
    });
  };

  return (
    <AndroidSafeModal
      visible={visible}
      transparent
      statusBarTranslucent={true}
      animationType="slide"
      onRequestClose={onClose}
    >
      <View style={styles.modalRoot}>
        <Pressable
          style={[styles.backdrop, { backgroundColor: palette.scrim }]}
          onPress={onClose}
        />

        <View
          style={[
            styles.sheet,
            {
              backgroundColor: palette.rail,
              borderTopColor: palette.hairline
            }
          ]}
        >
          <View style={[styles.grabber, { backgroundColor: palette.hairlineStrong }]} />

          <DiffHeaderBar
            diffCount={diffs.length}
            totalAdditions={totalAdditions}
            totalDeletions={totalDeletions}
            hasActiveDiff={Boolean(activeDiff)}
            copiedPatch={copiedPatch}
            readOnlyOffline={readOnlyOffline}
            palette={palette}
            t={t}
            onCopyPatch={handleCopyPatch}
            onClose={onClose}
          />

          {diffs.length === 0 || !activeDiff || !fileDiff ? (
            <View style={[styles.emptyBox, { paddingBottom: safeBottomPadding }]}>
              <Text style={[styles.emptyText, { color: palette.inkSecondary }]}>
                {t.noDiffsYet}
              </Text>
            </View>
          ) : (
            <>
              <DiffFileSelector
                diffs={diffs}
                activeDiff={activeDiff}
                metaLines={metaLines}
                metaExpanded={metaExpanded}
                activeHunkIndex={activeHunkIndex}
                totalHunks={fileDiff.hunks.length}
                palette={palette}
                labels={labels}
                hapticsEnabled={hapticsEnabled}
                onSelectDiff={handleSelectDiff}
                onToggleMeta={() => setMetaExpanded((prev) => !prev)}
                onJumpHunk={handleJumpHunk}
              />

              <ScrollView
                ref={verticalScrollRef}
                style={[styles.diffVerticalScroll, { backgroundColor: palette.codeSurface }]}
                contentContainerStyle={[
                  styles.diffVerticalContent,
                  { paddingBottom: safeBottomPadding + (undoToast ? 56 : 0) }
                ]}
              >
                {fileDiff.hunks.map((hunk, idx) => (
                  <DiffHunkBlock
                    key={hunk.id}
                    diffId={activeDiff.id}
                    filePath={activeDiff.filePath}
                    language={fileDiff.language}
                    hunk={hunk}
                    decision={activeSnapshot?.decisions[hunk.id] ?? hunk.decision}
                    palette={palette}
                    labels={labels}
                    codeFontSize={codeFontSize}
                    codeLineHeight={codeLineHeight}
                    hapticsEnabled={hapticsEnabled}
                    readOnlyOffline={readOnlyOffline}
                    onKeepHunk={handleKeepHunk}
                    onRevertHunk={handleRevertHunk}
                    onAnnotateLine={onAnnotateLine}
                    onLayoutY={(y) => {
                      hunkOffsetsRef.current[idx] = y;
                    }}
                  />
                ))}
              </ScrollView>

              {undoToast ? (
                <DiffUndoToastBar
                  hunkIndexOneBased={undoToast.hunkIndexOneBased}
                  bottomOffset={Math.max(16, insets.bottom + 8)}
                  palette={palette}
                  labels={labels}
                  onUndo={handleUndoRevert}
                />
              ) : null}
            </>
          )}
        </View>
      </View>
    </AndroidSafeModal>
  );
}
