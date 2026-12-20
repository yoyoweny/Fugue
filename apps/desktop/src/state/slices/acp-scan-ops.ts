import { pickDefaultReadyEngine } from '@fugue/client-core';
import {
  inferProviderAccountId,
  type AcpAgentDescriptor,
  type AcpProbeAgentsRpcParams
} from '@fugue/protocol';
import { deriveAcpAgentHealth, deriveAcpHealthMap } from './acp-slice';
import type { WorkbenchStoreContext } from './context';
import { GENERAL_PROJECT_ID, type AcpScanSummary } from './types';

export async function convergeStandaloneAgentsAfterCloudSync(
  ctx: WorkbenchStoreContext
): Promise<void> {
  const client = ctx.getClient();
  if (!client || ctx.isDisposed() || ctx.getState().connectionMode !== 'live') {
    return;
  }
  const standaloneAgents = await client.listAgents(GENERAL_PROJECT_ID).catch(() => null);
  if (ctx.isDisposed() || !Array.isArray(standaloneAgents)) {
    return;
  }
  ctx.setState((prev) => {
    const projectAgents = prev.agents.filter((a) => a.projectId !== GENERAL_PROJECT_ID);
    const mergedAgents = [...standaloneAgents, ...projectAgents];
    const activeStillExists =
      !prev.activeAgentId || mergedAgents.some((a) => a.agentId === prev.activeAgentId);
    return {
      ...prev,
      agents: mergedAgents,
      activeAgentId: activeStillExists ? prev.activeAgentId : (mergedAgents[0]?.agentId ?? '')
    };
  });
  const latest = ctx.getState();
  const activeAgent = latest.agents.find((a) => a.agentId === latest.activeAgentId);
  if (activeAgent) {
    await ctx.hydrateAgentHistory(activeAgent.projectId, activeAgent.agentId).catch(() => undefined);
  }
}

export function runPostBootstrapConvergence(
  ctx: WorkbenchStoreContext,
  opts: { autoProbeLocalAcpOnBoot: boolean; cloudAutoSync: boolean; syncNow: () => Promise<unknown> }
): void {
  const client = ctx.getClient();
  if (!client || ctx.isDisposed()) {
    return;
  }
  if (opts.autoProbeLocalAcpOnBoot) {
    void client
      .listAcpAgents({ probeNow: true })
      .then((refreshed) => {
        if (ctx.isDisposed() || !Array.isArray(refreshed?.agents) || refreshed.agents.length === 0) {
          return;
        }
        ctx.setState((prev) => ({
          ...prev,
          acpAgents: refreshed.agents,
          acpHealthById: deriveAcpHealthMap(refreshed.agents)
        }));
      })
      .catch(() => undefined);
  }
  if (opts.cloudAutoSync) {
    void opts.syncNow().catch(() => undefined);
  }
}

/**
 * Explicitly user-authorized scan of local CLI agents (`一键扫描本机智能体` / Settings Scan).
 * 1. Invokes `acp.probeAgents` (enables ready CLIs & persists `autoProbeLocalAcpOnBoot: true`).
 * 2. Runs `@fugue/client-core` `pickDefaultReadyEngine()` (`DSH -> Claude Code -> Codex -> Gemini -> OpenCode -> Direct API`).
 * 3. Transitions Cold Empty smoothly into Ready Draft with the picked engine when ready,
 *    or populates a calm inline scan summary guiding login / API key setup when 0 ready CLIs exist.
 */
export async function scanLocalAcpAgents(
  ctx: WorkbenchStoreContext,
  params?: AcpProbeAgentsRpcParams
): Promise<AcpScanSummary> {
  const prevState = ctx.getState();
  if (prevState.acpScanning) {
    return (
      prevState.acpScanSummary ?? {
        probedAt: Date.now(),
        readyCount: 0,
        authRequiredAgents: []
      }
    );
  }

  ctx.setState((prev) => ({
    ...prev,
    acpScanning: true
  }));

  try {
    const client = ctx.getClient();
    const enableReady = params?.enableReady !== false;
    const persistAutoProbe = params?.persistAutoProbe !== false;
    let nextAgents: AcpAgentDescriptor[];
    let probedAt = Date.now();

    if (prevState.connectionMode === 'live' && client) {
      const res = await client.probeAcpAgents({
        ...(params?.presetIds ? { presetIds: params.presetIds } : {}),
        enableReady,
        persistAutoProbe
      });
      nextAgents = Array.isArray(res?.agents) ? res.agents : prevState.acpAgents;
      probedAt = typeof res?.probedAt === 'number' ? res.probedAt : Date.now();
    } else {
      nextAgents = prevState.acpAgents;
    }

    const healthMap = deriveAcpHealthMap(nextAgents);
    const authRequiredAgents = nextAgents
      .filter((a) => deriveAcpAgentHealth(a).status === 'auth_required')
      .map((a) => ({ id: a.id, displayName: a.displayName, command: a.command }));

    const current = ctx.getState();
    const readyAcpCount = nextAgents.filter((a) => a.enabled && a.available).length;
    const directCandidates = current.configuredModels
      .filter((m) => m.enabled)
      .map((item) => {
        const accountId = inferProviderAccountId({
          providerId: item.providerId,
          provider: item.provider,
          dialect: item.dialect,
          baseUrl: item.baseUrl
        });
        const acct = current.providerAccounts.find((a) => a.providerId === accountId);
        const cred = current.providerCredentials.find((c) => c.provider === item.provider);
        return {
          modelId: item.modelId,
          displayName: item.displayName,
          enabled: item.enabled,
          providerConfigured: Boolean(acct?.configured || cred?.configured)
        };
      });

    const picked = pickDefaultReadyEngine({
      acpAgents: nextAgents.map((agent) => ({
        engineType: agent.engineType,
        displayName: agent.displayName,
        enabled: agent.enabled,
        available: agent.available,
        quotaExhausted: agent.quotaExhausted,
        ...(agent.defaultModel !== undefined ? { defaultModel: agent.defaultModel } : {})
      })),
      directModels: directCandidates
    });

    const summary: AcpScanSummary = {
      probedAt,
      readyCount: readyAcpCount,
      authRequiredAgents,
      ...(picked
        ? {
            selectedEngineType: picked.engineType,
            selectedDisplayName: picked.displayName
          }
        : {})
    };

    ctx.setState((prev) => {
      const nextGeneralPrefs = persistAutoProbe
        ? { ...prev.generalPreferences, autoProbeLocalAcpOnBoot: true }
        : prev.generalPreferences;
      const shouldEnterDraft =
        Boolean(picked) && !prev.activeAgentId && prev.activeMainView === 'chat';
      const pickedModelId = picked ? picked.modelId?.trim() || picked.engineType : undefined;
      const nextDraft = shouldEnterDraft && picked && pickedModelId
        ? {
            projectId: prev.newChatDraft?.projectId ?? null,
            baseBranch: prev.newChatDraft?.baseBranch ?? null,
            isolationMode: prev.newChatDraft?.isolationMode ?? ('shared_tree' as const),
            engineType: picked.engineType,
            modelId: pickedModelId,
            reasoningEffort: prev.newChatDraft?.reasoningEffort ?? ('default' as const)
          }
        : prev.newChatDraft && picked && pickedModelId
          ? {
              ...prev.newChatDraft,
              engineType: picked.engineType,
              modelId: pickedModelId
            }
          : prev.newChatDraft;

      return {
        ...prev,
        acpAgents: nextAgents,
        acpHealthById: healthMap,
        acpScanning: false,
        acpScanSummary: summary,
        generalPreferences: nextGeneralPrefs,
        ...(picked && pickedModelId
          ? { lastSelectedEngine: { engineType: picked.engineType, modelId: pickedModelId } }
          : {}),
        newChatDraft: nextDraft
      };
    });

    ctx.scheduleWorkspaceSnapshotPersist();
    return summary;
  } catch (err) {
    ctx.setState((prev) => ({
      ...prev,
      acpScanning: false,
      statusBanner: err instanceof Error ? err.message : String(err)
    }));
    throw err;
  }
}
