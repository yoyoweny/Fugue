import { useEffect, useState, type FormEvent } from 'react';
import {
  normalizeReasoningEffort,
  type AcpAgentDescriptor,
  type AcpConfigureAgentRpcParams,
  type AcpConfigureAgentRpcResult,
  type AcpInstallAgentRpcParams,
  type AcpPresetId,
  type AcpRegistryMirrorId,
  type AcpUninstallAgentRpcParams,
  type AcpUpdateAgentRpcParams,
  type BridgeConfigureRpcParams,
  type BridgeStatusSummary,
  type ReasoningEffortLevel
} from '@fugue/protocol';
import { ownRecordGet, withOwnRecordValue } from '../../../state/helpers/preferences-storage';
import {
  BUILT_IN_ACP_PRESETS,
  splitCommandArgs,
  type NativeAgentPreset,
  type ProviderSelectionId
} from '../shared';
import { buildAcpConfigureParams } from './model-helpers';

export interface UseAcpEnginesControllerOptions {
  resetNonce: number;
  normalizedSelected: ProviderSelectionId;
  acpAgents?: readonly AcpAgentDescriptor[];
  activeAcpPreset?: NativeAgentPreset;
  activeAcpDescriptor?: AcpAgentDescriptor;
  activeBridgeType: 'bridge:codex' | 'bridge:opencode' | null;
  activeBridge?: BridgeStatusSummary;
  onConfigureAcpAgent?: (
    params: AcpConfigureAgentRpcParams
  ) => Promise<AcpAgentDescriptor | AcpConfigureAgentRpcResult | void>;
  onRemoveCustomAcpAgent?: (id: string) => Promise<boolean | void>;
  onInstallAcpAgent?: (params: AcpInstallAgentRpcParams) => Promise<unknown>;
  onUpdateAcpAgent?: (params: AcpUpdateAgentRpcParams) => Promise<unknown>;
  onUninstallAcpAgent?: (params: AcpUninstallAgentRpcParams) => Promise<unknown>;
  onCancelAcpAgentTask?: (id: string) => Promise<unknown>;
  onSetAcpRegistryMirror?: (mirror: AcpRegistryMirrorId) => Promise<unknown>;
  onConfigureBridge: (params: BridgeConfigureRpcParams) => Promise<BridgeStatusSummary>;
  onSelectProviderTab: (nextId: ProviderSelectionId) => void;
  onError: (message: string | null) => void;
}

export function useAcpEnginesController({
  resetNonce,
  normalizedSelected,
  acpAgents,
  activeAcpPreset,
  activeAcpDescriptor,
  activeBridgeType,
  activeBridge,
  onConfigureAcpAgent,
  onRemoveCustomAcpAgent,
  onInstallAcpAgent,
  onUpdateAcpAgent,
  onUninstallAcpAgent,
  onCancelAcpAgentTask,
  onSetAcpRegistryMirror,
  onConfigureBridge,
  onSelectProviderTab,
  onError
}: UseAcpEnginesControllerOptions) {
  const [acpNameDrafts, setAcpNameDrafts] = useState<Record<string, string>>({});
  const [acpCommandDrafts, setAcpCommandDrafts] = useState<Record<string, string>>({});
  const [acpArgsDrafts, setAcpArgsDrafts] = useState<Record<string, string>>({});
  const [acpModelDrafts, setAcpModelDrafts] = useState<Record<string, string>>({});
  const [acpFallbackDrafts, setAcpFallbackDrafts] = useState<Record<string, string>>({});
  const [acpAdvancedOpen, setAcpAdvancedOpen] = useState<Record<string, boolean>>({});
  const [busyAcpId, setBusyAcpId] = useState<string | null>(null);
  const [removingAcpId, setRemovingAcpId] = useState<string | null>(null);
  const [newAcpName, setNewAcpName] = useState('');
  const [newAcpCommand, setNewAcpCommand] = useState('');
  const [newAcpArgs, setNewAcpArgs] = useState('--acp');
  const [newAcpModel, setNewAcpModel] = useState('');
  const [newAcpFallback, setNewAcpFallback] = useState('');

  const [bridgeBinaryPathDrafts, setBridgeBinaryPathDrafts] = useState<Record<string, string>>({});
  const [bridgeEndpointDrafts, setBridgeEndpointDrafts] = useState<Record<string, string>>({});
  const [bridgeModelDrafts, setBridgeModelDrafts] = useState<Record<string, string>>({});
  const [bridgeEffortDrafts, setBridgeEffortDrafts] = useState<
    Record<string, ReasoningEffortLevel>
  >({});
  const [bridgeFallbackDrafts, setBridgeFallbackDrafts] = useState<Record<string, string>>({});
  const [busyBridge, setBusyBridge] = useState(false);

  useEffect(() => {
    setNewAcpName('');
    setNewAcpCommand('');
    setNewAcpArgs('--acp');
    setNewAcpModel('');
    setNewAcpFallback('');
  }, [resetNonce]);

  const handleConfigureAcp = async (
    nextEnabled: boolean,
    probeNow: boolean,
    extra?: { defaultModelOverride?: string; fallbackModelOverride?: string; resetCommandDefaults?: boolean }
  ) => {
    if (!onConfigureAcpAgent) return;
    const engineKey = normalizedSelected;
    const agentId = activeAcpDescriptor?.id ?? activeAcpPreset?.id ?? '';
    const presetId: AcpPresetId | 'custom' = activeAcpPreset?.id ?? 'custom';
    onError(null);
    setBusyAcpId(engineKey);
    try {
      await onConfigureAcpAgent(
        buildAcpConfigureParams({
          id: agentId,
          presetId,
          fallbackDisplayName:
            activeAcpDescriptor?.displayName ?? activeAcpPreset?.displayName ?? agentId,
          defaultCommand: activeAcpPreset?.defaultCommand ?? activeAcpDescriptor?.command ?? '',
          defaultArgs: activeAcpPreset?.defaultArgs ?? activeAcpDescriptor?.args ?? [],
          descriptor: activeAcpDescriptor,
          drafts: {
            nameDraft: ownRecordGet(acpNameDrafts, engineKey),
            commandDraft: ownRecordGet(acpCommandDrafts, engineKey),
            argsDraft: ownRecordGet(acpArgsDrafts, engineKey),
            modelDraft: ownRecordGet(acpModelDrafts, engineKey),
            fallbackDraft: ownRecordGet(acpFallbackDrafts, engineKey)
          },
          enabled: nextEnabled,
          probeNow,
          ...extra
        })
      );
      if (extra?.resetCommandDefaults) {
        setAcpCommandDrafts((prev) => {
          const next = { ...prev };
          delete next[engineKey];
          return next;
        });
        setAcpArgsDrafts((prev) => {
          const next = { ...prev };
          delete next[engineKey];
          return next;
        });
      }
    } catch (err) {
      onError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyAcpId(null);
    }
  };

  const handleCreateCustomAcpSubmit = async (event: FormEvent) => {
    event.preventDefault();
    if (!onConfigureAcpAgent) return;
    const cleanName = newAcpName.trim();
    const cleanCommand = newAcpCommand.trim();
    if (!cleanName || !cleanCommand) return;
    onError(null);
    setBusyAcpId('acp:new');
    try {
      const existingIds = new Set((acpAgents ?? []).map((a) => a.id));
      const baseSlug = cleanName
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '-')
        .replace(/^-+|-+$/g, '');
      let candidateId = baseSlug || `agent-${Date.now().toString(36)}`;
      if (existingIds.has(candidateId) || BUILT_IN_ACP_PRESETS.some((p) => p.id === candidateId)) {
        candidateId = `${candidateId}-${Date.now().toString(36).slice(-4)}`;
      }
      const result = await onConfigureAcpAgent({
        id: candidateId,
        presetId: 'custom',
        displayName: cleanName,
        enabled: true,
        command: cleanCommand,
        args: splitCommandArgs(newAcpArgs),
        ...(newAcpModel.trim() ? { defaultModel: newAcpModel.trim() } : {}),
        fallbackModelId: newAcpFallback.trim() ? newAcpFallback.trim() : null,
        probeNow: true
      });
      const resolvedEngineType =
        result && typeof result === 'object' && 'agent' in result && result.agent?.engineType
          ? result.agent.engineType
          : result && typeof result === 'object' && 'engineType' in result && result.engineType
            ? result.engineType
            : (`acp:custom:${candidateId}` as const);
      setNewAcpName('');
      setNewAcpCommand('');
      setNewAcpArgs('--acp');
      setNewAcpModel('');
      setNewAcpFallback('');
      onSelectProviderTab(resolvedEngineType);
    } catch (err) {
      onError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyAcpId(null);
    }
  };

  const handleRemoveCustomAcp = async () => {
    if (!activeAcpDescriptor || !onRemoveCustomAcpAgent || removingAcpId) return;
    onError(null);
    setRemovingAcpId(activeAcpDescriptor.id);
    try {
      await onRemoveCustomAcpAgent(activeAcpDescriptor.id);
      onSelectProviderTab('acp:claude-code');
    } catch (err) {
      onError(err instanceof Error ? err.message : String(err));
    } finally {
      setRemovingAcpId(null);
    }
  };

  const activeManagedId = activeAcpDescriptor?.id ?? activeAcpPreset?.id ?? '';

  const handleInstallAcp = async (overrideMirror?: AcpRegistryMirrorId) => {
    if (!onInstallAcpAgent || !activeManagedId) return;
    onError(null);
    try {
      await onInstallAcpAgent({
        id: activeManagedId,
        ...(overrideMirror ? { registryMirror: overrideMirror } : {}),
        enableOnComplete: true
      });
    } catch {
      // Inline failure strip inside AcpEngineDetail displays error & retry controls.
    }
  };

  const handleUpdateAcp = async (overrideMirror?: AcpRegistryMirrorId) => {
    if (!onUpdateAcpAgent || !activeManagedId) return;
    onError(null);
    try {
      await onUpdateAcpAgent({
        id: activeManagedId,
        ...(overrideMirror ? { registryMirror: overrideMirror } : {})
      });
    } catch {
      // Inline failure strip inside AcpEngineDetail displays error & retry controls.
    }
  };

  const handleUninstallAcp = async (purgeOfficialConfig: boolean) => {
    if (!onUninstallAcpAgent || !activeManagedId) return;
    onError(null);
    try {
      await onUninstallAcpAgent({ id: activeManagedId, purgeOfficialConfig });
    } catch (err) {
      onError(err instanceof Error ? err.message : String(err));
      throw err;
    }
  };

  const handleCancelAcpTask = async () => {
    if (!onCancelAcpAgentTask || !activeManagedId) return;
    onError(null);
    await onCancelAcpAgentTask(activeManagedId).catch((err) =>
      onError(err instanceof Error ? err.message : String(err))
    );
  };

  const handleChangeRegistryMirror = async (mirror: AcpRegistryMirrorId) => {
    if (!onSetAcpRegistryMirror) return;
    onError(null);
    await onSetAcpRegistryMirror(mirror).catch((err) =>
      onError(err instanceof Error ? err.message : String(err))
    );
  };

  const handleConfigureBridge = async (enabled: boolean, probeNow: boolean) => {
    if (!activeBridgeType) return;
    onError(null);
    setBusyBridge(true);
    try {
      const hasModelDraft = ownRecordGet(bridgeModelDrafts, activeBridgeType) !== undefined;
      const modelDraft = hasModelDraft
        ? ownRecordGet(bridgeModelDrafts, activeBridgeType)
        : activeBridge?.model;
      const effortDraft =
        ownRecordGet(bridgeEffortDrafts, activeBridgeType) ??
        normalizeReasoningEffort(activeBridge?.reasoningEffort) ??
        'default';
      const fallbackDraft =
        ownRecordGet(bridgeFallbackDrafts, activeBridgeType) ?? activeBridge?.fallbackModelId ?? '';
      const binaryPath =
        activeBridgeType === 'bridge:codex'
          ? (ownRecordGet(bridgeBinaryPathDrafts, activeBridgeType) ?? activeBridge?.binaryOrEndpoint)
          : undefined;
      const endpointUrl =
        activeBridgeType === 'bridge:opencode'
          ? (ownRecordGet(bridgeEndpointDrafts, activeBridgeType) ?? activeBridge?.binaryOrEndpoint)
          : undefined;

      await onConfigureBridge({
        engineType: activeBridgeType,
        enabled,
        probeNow,
        ...(binaryPath?.trim() ? { binaryPath: binaryPath.trim() } : {}),
        ...(endpointUrl?.trim() ? { endpointUrl: endpointUrl.trim() } : {}),
        ...(modelDraft?.trim()
          ? { model: modelDraft.trim() }
          : hasModelDraft
            ? { model: null }
            : {}),
        reasoningEffort: effortDraft,
        fallbackModelId: fallbackDraft.trim() ? fallbackDraft.trim() : null
      });
    } catch (err) {
      onError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyBridge(false);
    }
  };

  return {
    acpNameDrafts,
    acpCommandDrafts,
    acpArgsDrafts,
    acpModelDrafts,
    acpFallbackDrafts,
    acpAdvancedOpen,
    busyAcpId,
    removingAcpId,
    newAcpName,
    newAcpCommand,
    newAcpArgs,
    newAcpModel,
    newAcpFallback,
    bridgeBinaryPathDrafts,
    bridgeEndpointDrafts,
    bridgeModelDrafts,
    bridgeEffortDrafts,
    bridgeFallbackDrafts,
    busyBridge,
    setAcpNameDraft: (key: string, val: string) =>
      setAcpNameDrafts((prev) => ({ ...prev, [key]: val })),
    setAcpCommandDraft: (key: string, val: string) =>
      setAcpCommandDrafts((prev) => ({ ...prev, [key]: val })),
    setAcpArgsDraft: (key: string, val: string) =>
      setAcpArgsDrafts((prev) => ({ ...prev, [key]: val })),
    setAcpModelDraft: (key: string, val: string) =>
      setAcpModelDrafts((prev) => ({ ...prev, [key]: val })),
    setAcpFallbackDraft: (key: string, val: string) =>
      setAcpFallbackDrafts((prev) => ({ ...prev, [key]: val })),
    setAcpAdvancedOpenState: (key: string, open: boolean) =>
      setAcpAdvancedOpen((prev) =>
        ownRecordGet(prev, key) === open ? prev : withOwnRecordValue(prev, key, open)
      ),
    setNewAcpName,
    setNewAcpCommand,
    setNewAcpArgs,
    setNewAcpModel,
    setNewAcpFallback,
    setBridgeBinaryPathDraft: (key: string, val: string) =>
      setBridgeBinaryPathDrafts((prev) => ({ ...prev, [key]: val })),
    setBridgeEndpointDraft: (key: string, val: string) =>
      setBridgeEndpointDrafts((prev) => ({ ...prev, [key]: val })),
    setBridgeModelDraft: (key: string, val: string) =>
      setBridgeModelDrafts((prev) => ({ ...prev, [key]: val })),
    setBridgeEffortDraft: (key: string, val: ReasoningEffortLevel) =>
      setBridgeEffortDrafts((prev) => ({ ...prev, [key]: val })),
    setBridgeFallbackDraft: (key: string, val: string) =>
      setBridgeFallbackDrafts((prev) => ({ ...prev, [key]: val })),
    handleConfigureAcp,
    handleCreateCustomAcpSubmit,
    handleRemoveCustomAcp,
    handleInstallAcp,
    handleUpdateAcp,
    handleUninstallAcp,
    handleCancelAcpTask,
    handleChangeRegistryMirror,
    handleConfigureBridge
  };
}
