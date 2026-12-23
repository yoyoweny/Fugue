import React, { useState } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { DiffViewerSheet } from '../components/DiffViewerSheet';
import { MobileArtifactModal } from '../components/MobileArtifactModal';
import { MobileSwarmSheet } from '../components/MobileSwarmSheet';
import { ToolDetailSheet } from '../components/ToolDetailSheet';
import {
  type DirectVendorSlotId,
  type MobileChatMessage,
  type MobileStore,
  type MobileStoreSnapshot
} from '../core';
import { findPeerAgentLocation } from '../components/composer/peer-mention-model';
import type { MobileStrings, ResolvedMobileLocale } from '../i18n/mobile-i18n';
import {
  STUDIO_METRICS,
  STUDIO_SPACING,
  type StudioPalette,
  type StudioTypographyScale
} from '../theme/monochrome-studio';
import type { WorkbenchOpenTarget } from '../hooks/useAdaptiveWorkbenchState';
import { triggerLightImpactHaptic, triggerSelectionHaptic } from '../utils/native-bridge';
import { ChatAuxiliaryModals } from './chat/ChatAuxiliaryModals';
import { EmptyStage } from './chat/EmptyStage';
import { InlineErrorCard } from './chat/InlineErrorCard';
import { MessageList } from './chat/MessageList';
import { PlanProgressStrip } from './chat/PlanProgressStrip';
import { RetryEngineSheet } from './chat/RetryEngineSheet';
import { useChatStageController } from './chat/useChatStageController';

export type SettingsRouteId =
  | 'home'
  | 'hosts'
  | 'providers'
  | 'provider_detail'
  | 'skills_memory'
  | 'appearance'
  | 'voice_haptics'
  | 'notifications'
  | 'account_sync'
  | 'logged_in_devices'
  | 'diagnostics_about';

export interface MobileChatScreenProps {
  store: MobileStore;
  snapshot: MobileStoreSnapshot;
  palette: StudioPalette;
  typography: StudioTypographyScale;
  t: MobileStrings;
  locale: ResolvedMobileLocale;
  isSplitView?: boolean;
  readingMaxWidth?: number;
  stageHorizontalPadding?: number;
  swarmSheetRequest?: { seq: number; tab: 'swarm' | 'diff' } | null;
  scrollToBottomRequestSeq?: number;
  onScrollElevatedChange?: (elevated: boolean) => void;
  onOpenWorkbenchTarget?: (target: WorkbenchOpenTarget) => void;
  onOpenConnectHost: (initialTab?: 'qr' | 'lan' | 'cloud') => void;
  onOpenModelSheet: () => void;
  onOpenSettings: (route?: SettingsRouteId, providerSlot?: DirectVendorSlotId) => void;
  onOpenQuickProvider?: () => void;
  onQuoteMessage?: (message: MobileChatMessage) => void;
  defaultExpandPeerHandoff?: boolean;
}

/**
 * Main mobile conversation stage hosting message stream, plan strip, deliverables, and auxiliary sheets.
 */
export function MobileChatScreen({
  store,
  snapshot,
  palette,
  typography,
  t,
  locale,
  isSplitView = false,
  readingMaxWidth = STUDIO_METRICS.maxReadingWidth,
  stageHorizontalPadding = STUDIO_SPACING.xl,
  swarmSheetRequest,
  scrollToBottomRequestSeq,
  onScrollElevatedChange,
  onOpenWorkbenchTarget,
  onOpenConnectHost,
  onOpenModelSheet,
  onOpenSettings,
  onOpenQuickProvider,
  onQuoteMessage,
  defaultExpandPeerHandoff = false
}: MobileChatScreenProps) {
  const [retryTargetMessage, setRetryTargetMessage] = useState<MobileChatMessage | null>(null);
  const ctrl = useChatStageController({
    store,
    snapshot,
    swarmSheetRequest,
    scrollToBottomRequestSeq,
    onScrollElevatedChange
  });

  const errorNode = snapshot.lastUiError ? (
    <InlineErrorCard
      uiError={snapshot.lastUiError}
      store={store}
      snapshot={snapshot}
      isPocket={ctrl.isPocket}
      hasAnyDirectKey={ctrl.hasAnyDirectKey}
      palette={palette}
      t={t}
      onOpenConnectHost={onOpenConnectHost}
      onOpenModelSheet={onOpenModelSheet}
      onOpenSettings={onOpenSettings}
      onOpenQuickProvider={onOpenQuickProvider}
      onRetryAfterError={ctrl.handleRetryAfterError}
    />
  ) : null;

  const activeHostDevice = !ctrl.isPocket
    ? snapshot.hostDevices.find((d) => d.deviceId === snapshot.selectedNodeId)
    : undefined;
  const hostE2eeLockReason: 'locked' | 'decrypt_failed' | undefined = !ctrl.isPocket
    ? !snapshot.e2eeUnlocked
      ? (snapshot.hostE2eeLockedByDeviceId[snapshot.selectedNodeId] ??
        (activeHostDevice?.e2eeEnabled ? 'locked' : undefined))
      : snapshot.hostE2eeLockedByDeviceId[snapshot.selectedNodeId] === 'decrypt_failed'
        ? 'decrypt_failed'
        : undefined
    : undefined;

  return (
    <View style={styles.screen}>
      {!ctrl.isHostOfflineOrReconnecting && hostE2eeLockReason ? (
        <Pressable
          onPress={() => {
            triggerSelectionHaptic(snapshot.hapticsEnabled);
            onOpenSettings('account_sync');
          }}
          accessibilityRole="button"
          style={({ pressed }) => [
            styles.offlineBarOuter,
            {
              backgroundColor: pressed ? palette.field : palette.amberSoft,
              borderBottomColor: palette.hairline
            }
          ]}
        >
          <View style={styles.offlineBarInner}>
            <View style={styles.offlineLeftGroup}>
              <View style={[styles.offlineDot, { backgroundColor: palette.amber }]} />
              <Text
                numberOfLines={1}
                maxFontSizeMultiplier={STUDIO_METRICS.maxChromeFontMultiplier}
                style={[styles.offlineText, { color: palette.amber }]}
              >
                {hostE2eeLockReason === 'decrypt_failed'
                  ? t.hostE2eeMismatchBanner
                  : t.hostE2eeLockedBanner}
              </Text>
            </View>
            <View
              style={[
                styles.offlineSwitchBtn,
                { backgroundColor: palette.elevated, borderColor: palette.hairline }
              ]}
            >
              <Text
                maxFontSizeMultiplier={STUDIO_METRICS.maxChromeFontMultiplier}
                style={[styles.offlineSwitchText, { color: palette.inkPrimary }]}
              >
                {t.hostE2eeUnlockAction}
              </Text>
            </View>
          </View>
        </Pressable>
      ) : null}

      <PlanProgressStrip
        plan={ctrl.activePlan}
        isRunning={ctrl.isRunning}
        palette={palette}
        locale={locale}
        hapticsEnabled={snapshot.hapticsEnabled}
        onInspectInWorkbench={
          isSplitView && onOpenWorkbenchTarget
            ? () => onOpenWorkbenchTarget({ tab: 'activity' })
            : undefined
        }
        onConfirmExecutePlan={() => {
          void store
            .sendPrompt(
              locale === 'zh-CN'
                ? '确认当前方案，请开始执行。'
                : 'Approve this plan and proceed to build.'
            )
            .catch(() => undefined);
        }}
        onAdjustPlanInComposer={() => {
          store.setDraftForActiveTarget(
            locale === 'zh-CN' ? '请调整当前方案：' : 'Adjust the plan: '
          );
        }}
      />

      {ctrl.messages.length === 0 ? (
        <EmptyStage
          palette={palette}
          t={t}
          hapticsEnabled={snapshot.hapticsEnabled}
          isPocket={ctrl.isPocket}
          isUnconfiguredEmpty={ctrl.isUnconfiguredEmpty}
          hostDisplayName={ctrl.hostDisplayName}
          activeProjectName={ctrl.activeHostProjectName}
          onlineHosts={ctrl.onlineHosts}
          onConnectComputer={() => onOpenConnectHost('qr')}
          onAddModel={() =>
            onOpenQuickProvider ? onOpenQuickProvider() : onOpenSettings('providers')
          }
          onSelectOnlineHost={(deviceId) => {
            void store.selectNode(deviceId);
          }}
          errorNode={errorNode}
        />
      ) : (
        <MessageList
          listRef={ctrl.listRef}
          activeThreadKey={store.getActiveTargetKey()}
          messages={ctrl.messages}
          defaultEngineType={ctrl.defaultEngineType}
          artifactsByMessage={ctrl.artifactsByMessage}
          activeSwarm={ctrl.activeSwarm}
          swarmOwnerMessageId={ctrl.swarmOwnerMessageId}
          latestAssistantId={ctrl.latestAssistantId}
          isRunning={ctrl.isRunning}
          isOtherDeviceGenerating={ctrl.isOtherDeviceGenerating}
          liveNowMs={ctrl.liveNowMs}
          frozenThinkingMsMap={ctrl.frozenThinkingMsMap}
          showScrollToBottomPill={ctrl.showScrollToBottomPill}
          readingMaxWidth={readingMaxWidth}
          stageHorizontalPadding={stageHorizontalPadding}
          palette={palette}
          typography={typography}
          t={t}
          locale={locale}
          hapticsEnabled={snapshot.hapticsEnabled}
          nearBottomRef={ctrl.nearBottomRef}
          resolveTurnDiffs={ctrl.resolveTurnDiffs}
          resolveTurnModelShortLabel={ctrl.resolveTurnModelShortLabel}
          hasPrecedingUserPrompt={(idx) => ctrl.findPrecedingUserPrompt(idx) !== null}
          onScroll={ctrl.handleFlatListScroll}
          onScrollBeginDrag={ctrl.handleScrollBeginDrag}
          onScrollEnd={ctrl.handleScrollEnd}
          onPreviewImage={ctrl.setFullscreenImage}
          onSelectToolStep={(step) => {
            if (isSplitView && onOpenWorkbenchTarget) {
              onOpenWorkbenchTarget({ tab: 'activity', toolCallId: step.callId });
            } else {
              ctrl.setSelectedToolStep(step);
            }
          }}
          onOpenDiffs={(diffs, initialDiffId) => {
            if (isSplitView && onOpenWorkbenchTarget) {
              onOpenWorkbenchTarget({
                tab: 'changes',
                diffId: initialDiffId ?? diffs[0]?.id ?? null
              });
            } else {
              ctrl.setDiffSheetState({ open: true, diffs, initialDiffId });
            }
          }}
          onOpenArtifact={(artifact) => {
            if (isSplitView && onOpenWorkbenchTarget) {
              onOpenWorkbenchTarget({ tab: 'canvas', artifactId: artifact.id });
            } else {
              ctrl.setActiveArtifact(artifact);
            }
          }}
          onOpenSwarm={() => {
            if (isSplitView && onOpenWorkbenchTarget) {
              onOpenWorkbenchTarget({ tab: 'activity' });
            } else {
              ctrl.setSwarmSheetOpen(true);
            }
          }}
          onOpenShareSheet={(msg) => {
            triggerSelectionHaptic(snapshot.hapticsEnabled);
            ctrl.setShareCopiedKind(null);
            ctrl.setShareSheetMessage(msg);
          }}
          onRegenerateAtIndex={(idx) => {
            const prevUser = ctrl.findPrecedingUserPrompt(idx);
            if (!prevUser) return;
            triggerLightImpactHaptic(snapshot.hapticsEnabled);
            void store
              .sendPrompt(prevUser.text, {
                ...(prevUser.attachments ? { attachments: prevUser.attachments } : {}),
                ...(prevUser.fileAttachments
                  ? { fileAttachments: prevUser.fileAttachments }
                  : {}),
                ...(prevUser.referencedPeers?.length
                  ? {
                      referencedPeers: prevUser.referencedPeers,
                      referencedPeerAgentIds: prevUser.referencedPeers.map((p) => p.agentId)
                    }
                  : {})
              })
              .catch(() => undefined);
          }}
          onQuoteMessage={(msg) => onQuoteMessage?.(msg)}
          onForkFromMessage={(msg) => {
            triggerLightImpactHaptic(snapshot.hapticsEnabled);
            store.forkSessionFromMessage(msg.id);
          }}
          onRetryWithEngine={(msg) => {
            triggerSelectionHaptic(snapshot.hapticsEnabled);
            setRetryTargetMessage(msg);
          }}
          onSelectVersion={(messageId, versionIndex) => {
            store.selectAssistantMessageVersion(messageId, versionIndex);
          }}
          onOpenPeerAgent={(peerAgentId, projectId) => {
            triggerLightImpactHaptic(snapshot.hapticsEnabled);
            const loc = findPeerAgentLocation(snapshot, peerAgentId, projectId);
            if (!loc) return;
            if (loc.type === 'host_agent') {
              void store.selectRemoteAgent(loc.deviceId, loc.projectId, loc.agentId).catch(() => undefined);
            } else {
              store.selectStandaloneSession(loc.sessionId);
            }
          }}
          canResolvePeer={(peerAgentId, projectId) =>
            findPeerAgentLocation(snapshot, peerAgentId, projectId) !== null
          }
          defaultExpandPeerHandoff={defaultExpandPeerHandoff}
          errorNode={errorNode}
        />
      )}

      <DiffViewerSheet
        visible={ctrl.diffSheetState.open}
        diffs={ctrl.diffSheetState.diffs}
        initialDiffId={ctrl.diffSheetState.initialDiffId}
        palette={palette}
        typography={typography}
        t={t}
        hapticsEnabled={snapshot.hapticsEnabled}
        readOnlyOffline={ctrl.isOfflinePocketFallback || ctrl.isHostOfflineOrReconnecting}
        onClose={() => ctrl.setDiffSheetState((prev) => ({ ...prev, open: false }))}
      />

      <ToolDetailSheet
        visible={ctrl.selectedToolStep !== null}
        step={ctrl.selectedToolStep}
        palette={palette}
        typography={typography}
        t={t}
        hapticsEnabled={snapshot.hapticsEnabled}
        onClose={() => ctrl.setSelectedToolStep(null)}
      />

      <MobileArtifactModal
        visible={ctrl.activeArtifact !== null}
        artifact={ctrl.activeArtifact}
        palette={palette}
        t={t}
        hapticsEnabled={snapshot.hapticsEnabled}
        onClose={() => ctrl.setActiveArtifact(null)}
      />

      <MobileSwarmSheet
        visible={ctrl.swarmSheetOpen}
        palette={palette}
        t={t}
        hapticsEnabled={snapshot.hapticsEnabled}
        swarm={ctrl.activeSwarm}
        onStopAllSwarm={() => {
          void store.stopAllSwarmOnHost().catch(() => undefined);
        }}
        onClose={() => ctrl.setSwarmSheetOpen(false)}
      />

      <RetryEngineSheet
        visible={retryTargetMessage !== null}
        snapshot={snapshot}
        palette={palette}
        t={t}
        onClose={() => setRetryTargetMessage(null)}
        onSelectChoice={(choice) => {
          const msg = retryTargetMessage;
          setRetryTargetMessage(null);
          if (!msg) return;
          void store
            .retryAssistantTurnWithEngine({
              messageId: msg.id,
              targetType: choice.targetType,
              modelId: choice.modelId,
              deviceId: choice.deviceId,
              engineType: choice.engineType,
              engineLabel: choice.engineLabel
            })
            .catch(() => undefined);
        }}
      />

      <ChatAuxiliaryModals
        shareSheetMessage={ctrl.shareSheetMessage}
        shareCopiedKind={ctrl.shareCopiedKind}
        fullscreenImage={ctrl.fullscreenImage}
        palette={palette}
        t={t}
        onCloseShareSheet={() => ctrl.setShareSheetMessage(null)}
        onShareSheetAction={ctrl.handleShareSheetAction}
        onCloseFullscreenImage={() => ctrl.setFullscreenImage(null)}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1 },
  offlineBarOuter: { borderBottomWidth: STUDIO_METRICS.hairlineWidth },
  offlineBarInner: {
    width: '100%',
    maxWidth: STUDIO_METRICS.maxReadingWidth,
    alignSelf: 'center',
    paddingHorizontal: STUDIO_SPACING.xl,
    paddingVertical: STUDIO_SPACING.md,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: STUDIO_SPACING.lg
  },
  offlineLeftGroup: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    gap: STUDIO_SPACING.md,
    minWidth: 0
  },
  offlineDot: { width: 6, height: 6, borderRadius: 3 },
  offlineText: { fontSize: 12.5, fontWeight: '600', flexShrink: 1 },
  offlineSwitchBtn: {
    minHeight: 36,
    paddingHorizontal: STUDIO_SPACING.lg,
    borderRadius: STUDIO_METRICS.radiusPill,
    borderWidth: STUDIO_METRICS.hairlineWidth,
    alignItems: 'center',
    justifyContent: 'center'
  },
  offlineSwitchText: { fontSize: 12, fontWeight: '600' }
});
