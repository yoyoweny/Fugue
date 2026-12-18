import React from 'react';
import { useWindowDimensions } from 'react-native';
import type { PendingToolApproval, UserChoiceRequest } from '../core';
import type { MobileStrings } from '../i18n/mobile-i18n';
import type { StudioPalette } from '../theme/monochrome-studio';
import { ApprovalDockCard } from './action-sheet/ApprovalDockCard';
import { ChoiceDockCard } from './action-sheet/ChoiceDockCard';

export interface MobileActionSheetProps {
  palette: StudioPalette;
  t: MobileStrings;
  hapticsEnabled: boolean;
  pendingApprovals: PendingToolApproval[];
  pendingChoices: UserChoiceRequest[];
  onRespondApproval: (params: {
    approval: PendingToolApproval;
    approved: boolean;
    rememberForSession?: boolean;
    feedback?: string;
  }) => void;
  onRespondChoice: (params: {
    choice: UserChoiceRequest;
    selectedOptionIds: string[];
    customText?: string;
  }) => void;
}

/**
 * Layer C (`ApprovalDock` / `ChoiceDock`, `mobile-v1-spec.zh-CN.md` §5):
 * Docked directly above `MobileComposer`, single flat hairline surface, comfortable
 * one-hand >= 44pt/48dp buttons (`允许一次` / `本会话放行此目录` / `拒绝`), NEVER locks Composer.
 */
export function MobileActionSheet({
  palette,
  t,
  hapticsEnabled,
  pendingApprovals,
  pendingChoices,
  onRespondApproval,
  onRespondChoice
}: MobileActionSheetProps) {
  const { height: screenHeight } = useWindowDimensions();
  const activeApproval = pendingApprovals[0];
  const activeChoice = !activeApproval ? pendingChoices[0] : undefined;

  if (!activeApproval && !activeChoice) {
    return null;
  }

  const totalQueued = pendingApprovals.length + pendingChoices.length;
  const maxTrayHeight = Math.min(Math.round(screenHeight * 0.44), 340);

  if (activeApproval) {
    return (
      <ApprovalDockCard
        approval={activeApproval}
        totalQueued={totalQueued}
        maxTrayHeight={maxTrayHeight}
        palette={palette}
        t={t}
        hapticsEnabled={hapticsEnabled}
        onRespondApproval={onRespondApproval}
      />
    );
  }

  return (
    <ChoiceDockCard
      choice={activeChoice!}
      totalQueued={totalQueued}
      maxTrayHeight={maxTrayHeight}
      palette={palette}
      t={t}
      hapticsEnabled={hapticsEnabled}
      onRespondChoice={onRespondChoice}
    />
  );
}
