import React from 'react';
import { AndroidSafeModal } from './AndroidSafeModal';
import type { MobileArtifactItem } from '../core';
import type { MobileStrings } from '../i18n/mobile-i18n';
import type { StudioPalette } from '../theme/monochrome-studio';
import { ArtifactPreviewContent } from './artifact-modal/ArtifactPreviewContent';

export interface MobileArtifactModalProps {
  visible: boolean;
  artifact: MobileArtifactItem | null;
  palette: StudioPalette;
  t: MobileStrings;
  hapticsEnabled: boolean;
  onClose: () => void;
}

export function MobileArtifactModal({
  visible,
  artifact,
  palette,
  t,
  hapticsEnabled,
  onClose
}: MobileArtifactModalProps) {
  if (!artifact) return null;

  return (
    <AndroidSafeModal
      visible={visible}
      statusBarTranslucent={true}
      animationType="slide"
      presentationStyle="fullScreen"
      onRequestClose={onClose}
    >
      <ArtifactPreviewContent
        visible={visible}
        artifact={artifact}
        palette={palette}
        t={t}
        hapticsEnabled={hapticsEnabled}
        onClose={onClose}
      />
    </AndroidSafeModal>
  );
}
