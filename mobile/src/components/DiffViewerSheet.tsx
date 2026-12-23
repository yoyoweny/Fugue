import React from 'react';
import { Pressable, View } from 'react-native';
import { AndroidSafeModal } from './AndroidSafeModal';
import type { MobileDiffEntry } from '../core';
import type { MobileStrings } from '../i18n/mobile-i18n';
import type { StudioPalette, StudioTypographyScale } from '../theme/monochrome-studio';
import { DiffViewerContent } from './diff-viewer/DiffViewerContent';
import type {
  DiffHunkDecisionPayload,
  DiffLineAnnotationTarget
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
  fileContents?: Record<string, string>;
  onHunkDecision?: (payload: DiffHunkDecisionPayload) => void;
  onAnnotateLine?: (target: DiffLineAnnotationTarget) => void;
}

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
            { backgroundColor: palette.rail, borderTopColor: palette.hairline }
          ]}
        >
          <View style={[styles.grabber, { backgroundColor: palette.hairlineStrong }]} />
          <DiffViewerContent
            visible={visible}
            diffs={diffs}
            initialDiffId={initialDiffId}
            palette={palette}
            typography={typography}
            t={t}
            hapticsEnabled={hapticsEnabled}
            readOnlyOffline={readOnlyOffline}
            fileContents={fileContents}
            onHunkDecision={onHunkDecision}
            onAnnotateLine={onAnnotateLine}
            onClose={onClose}
          />
        </View>
      </View>
    </AndroidSafeModal>
  );
}
