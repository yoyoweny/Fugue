import type {
  AgentEngineType,
  MessageOriginEngineType,
  MobileStore,
  MobileStoreSnapshot,
  ReasoningEffortLevel
} from '../../core';
import { POCKET_DIRECT_NODE_ID } from '../../core';
import type { ResolvedMobileLocale } from '../../i18n/mobile-i18n';
import { formatTopBarEngineModelTitle } from '../top-bar-model';

export interface WideComposerHostChip {
  deviceId: string;
  name: string;
  online: boolean;
}

export interface WideComposerToolbarModel {
  engineType: MessageOriginEngineType | AgentEngineType;
  engineModelLabel: string;
  supportsThinking: boolean;
  currentEffort: ReasoningEffortLevel;
  pairedHostChip: WideComposerHostChip | null;
  showShortcutHint: boolean;
}

/**
 * Pure toolbar model for desktop-class `WideComposerBar` (`width >= 768pt`):
 * - Strictly gates `supportsThinking` so models without thinking support hide the effort picker.
 * - Exposes `pairedHostChip` only when at least one host is paired.
 * - Shows `⌘⏎ Send` shortcut hint only when `viewportWidth >= 1024`.
 */
export function resolveWideComposerToolbarModel(params: {
  store: Pick<MobileStore, 'getActiveStandaloneSession' | 'isHostReachable'>;
  snapshot: MobileStoreSnapshot;
  locale: ResolvedMobileLocale;
  viewportWidth: number;
  isOfflinePocketFallback?: boolean;
}): WideComposerToolbarModel {
  const { store, snapshot, locale, viewportWidth, isOfflinePocketFallback = false } = params;
  const isPocket = snapshot.selectedNodeId === POCKET_DIRECT_NODE_ID;
  const activeStandalone = store.getActiveStandaloneSession();

  const activeDirectModel =
    snapshot.directModels.find((m) => m.modelId === activeStandalone?.modelId) ??
    snapshot.directModels.find((m) => Boolean(snapshot.directCredentials[m.slotId]?.apiKey?.trim())) ??
    snapshot.directModels[0];

  const hostCache = !isPocket ? snapshot.hostWorkspaces[snapshot.selectedNodeId] : undefined;
  const activeProjectId = hostCache?.selectedProjectId;
  const activeAgentId = hostCache?.selectedAgentId;
  const activeRemoteAgent =
    activeProjectId && activeAgentId
      ? (hostCache?.agentsByProject[activeProjectId] ?? []).find((a) => a.agentId === activeAgentId)
      : undefined;

  const isSelectedHostOnline = !isPocket && store.isHostReachable(snapshot.selectedNodeId);

  let engineType: MessageOriginEngineType | AgentEngineType = 'direct';
  let rawModelId: string | undefined = activeDirectModel?.modelId;
  let fallbackName: string | undefined = activeDirectModel?.displayName;
  let supportsThinking = Boolean(activeDirectModel?.supportsThinking);
  let currentEffort: ReasoningEffortLevel = activeStandalone?.reasoningEffort ?? 'medium';

  if (!isPocket && isSelectedHostOnline && !isOfflinePocketFallback) {
    engineType = activeRemoteAgent?.engineType ?? 'native';
    rawModelId = activeRemoteAgent?.modelId;
    if (engineType === 'native') {
      const matchedDirect = snapshot.directModels.find((m) => m.modelId === rawModelId);
      fallbackName = matchedDirect?.displayName;
      supportsThinking = matchedDirect ? Boolean(matchedDirect.supportsThinking) : true;
    } else {
      fallbackName = undefined;
      supportsThinking = true;
    }
    currentEffort = activeRemoteAgent?.reasoningEffort ?? 'medium';
  }

  const engineModelLabel = formatTopBarEngineModelTitle(
    engineType,
    rawModelId,
    locale,
    fallbackName
  );

  // Paired host status chip (strictly omitted if user has paired zero computers)
  const targetHostId = !isPocket
    ? snapshot.selectedNodeId
    : activeStandalone?.boundHostId ??
      snapshot.lanHosts.find((h) => h.online)?.deviceId ??
      snapshot.hostDevices.find((h) => h.online)?.deviceId ??
      snapshot.lanHosts[0]?.deviceId ??
      snapshot.hostDevices[0]?.deviceId;

  let pairedHostChip: WideComposerHostChip | null = null;
  if (targetHostId) {
    const lanHost = snapshot.lanHosts.find((h) => h.deviceId === targetHostId);
    const cloudHost = snapshot.hostDevices.find((d) => d.deviceId === targetHostId);
    const hostName = lanHost?.name ?? cloudHost?.name;
    if (hostName) {
      pairedHostChip = {
        deviceId: targetHostId,
        name: hostName,
        online: store.isHostReachable(targetHostId)
      };
    }
  }

  return {
    engineType,
    engineModelLabel,
    supportsThinking,
    currentEffort,
    pairedHostChip,
    showShortcutHint: viewportWidth >= 1024
  };
}
