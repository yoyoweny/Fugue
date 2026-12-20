import {
  isValidAgentEngineType,
  type AgentInstanceSummary,
  type CanonicalMessage,
  type CloudSyncDomain,
  type EmbeddingProviderConfig,
  type ExecutionPermissionPolicy,
  type GeneralUserPreferences,
  type ProviderModelConfigItem
} from '@fugue/protocol';
import {
  GENERAL_WORKSPACE_PROJECT_ID,
  type LocalWorkspaceOrchestrator
} from '../orchestrator.js';
import type { LocalProviderVault } from '../provider-vault.js';
import type { RuntimeSettingsStore } from '../runtime-config.js';
import type { SkillsManager } from '../skills-manager.js';
import { isTurnAdvancingUserMessage } from './delta-apply-events.js';
import { auditConversationForCloudSync } from './delta-clearance.js';
import { isSafeCloudPathSegment, loadCloudClearanceMaps } from './delta-state-plan-validation.js';
import { stripCanonicalMessagesForSync } from './e2ee-helpers.js';
import {
  isRecord,
  type CloudKnowledgeClearanceReader,
  type StandaloneSyncedAgentRecord
} from './types.js';

export interface LegacyDomainSnapshotContext {
  orchestrator: LocalWorkspaceOrchestrator;
  providerVault: LocalProviderVault;
  runtimeSettings?: RuntimeSettingsStore;
  skillsManager?: SkillsManager;
  knowledge?: CloudKnowledgeClearanceReader;
  activeStandaloneRunText?: ReadonlyMap<string, { agentId: string; text: string }>;
  onStandaloneSessionSynced?: (agentId: string, messages: CanonicalMessage[]) => void;
  onModelConfigSynced?: (item: ProviderModelConfigItem, deleted: boolean) => void;
}

export async function captureDomainSnapshot(
  ctx: LegacyDomainSnapshotContext,
  domain: CloudSyncDomain
): Promise<unknown> {
  if (domain === 'providers_and_models') {
    return {
      credentials: ctx.providerVault.exportSyncCredentials(),
      configuredModels: ctx.runtimeSettings?.listConfiguredModels() ?? [],
      ...(ctx.runtimeSettings
        ? { embeddingConfig: ctx.runtimeSettings.getEmbeddingConfig() }
        : {})
    };
  }

  if (domain === 'skills_and_memory') {
    if (!ctx.skillsManager) {
      return { skills: [], globalMemory: '' };
    }
    const listed = await ctx.skillsManager.listSkills({ scope: 'global' });
    const detailedSkills = [];
    for (const summary of listed.skills) {
      const detail = await ctx.skillsManager
        .getSkill({ id: summary.id })
        .then((r) => r.skill)
        .catch(() => undefined);
      if (detail) {
        detailedSkills.push({
          slug: detail.slug,
          name: detail.name,
          description: detail.description,
          enabled: detail.enabled,
          content: detail.content
        });
      }
    }
    return {
      skills: detailedSkills,
      globalMemory: listed.globalMemory
    };
  }

  if (domain === 'preferences') {
    return {
      generalPreferences: ctx.runtimeSettings?.getGeneralPreferences(),
      permissionPolicy: ctx.runtimeSettings?.getPermissionPolicy()
    };
  }

  // domain === 'standalone_sessions'
  const clearance = await loadCloudClearanceMaps(ctx.knowledge, GENERAL_WORKSPACE_PROJECT_ID);
  const standaloneAgents = ctx.orchestrator.store.listProjectAgents(GENERAL_WORKSPACE_PROJECT_ID);
  const sessions: StandaloneSyncedAgentRecord[] = [];
  for (const agent of standaloneAgents) {
    const hasActiveRun =
      agent.lifecycleState === 'WORKING' ||
      (ctx.activeStandaloneRunText !== undefined &&
        [...ctx.activeStandaloneRunText.values()].some((entry) => entry.agentId === agent.agentId));
    if (hasActiveRun) {
      continue;
    }
    const audit = auditConversationForCloudSync(
      ctx.orchestrator.store.listAgentMessages(agent.agentId),
      clearance
    );
    const stripped = stripCanonicalMessagesForSync(audit.sanitizedMessages);
    let turnCursor = 0;
    const cleanMessages: CanonicalMessage[] = stripped.map((entry) => {
      if (entry.role === 'user') {
        turnCursor += 1;
      } else if (turnCursor === 0) {
        turnCursor = 1;
      }
      return {
        id: entry.messageId,
        role: entry.role,
        turnIndex: turnCursor,
        blocks: [{ type: 'text', text: entry.text }],
        createdAt: entry.createdAtMs,
        ...(entry.originEngineType !== undefined
          ? { originEngineType: entry.originEngineType }
          : {}),
        ...(entry.originModelId !== undefined ? { originModelId: entry.originModelId } : {})
      };
    });
    sessions.push({
      agent,
      messages: cleanMessages
    });
  }
  return { sessions };
}

export async function applyDomainSnapshot(
  ctx: LegacyDomainSnapshotContext,
  domain: CloudSyncDomain,
  rawPayload: unknown
): Promise<void> {
  if (!isRecord(rawPayload)) {
    return;
  }

  if (domain === 'providers_and_models') {
    if (isRecord(rawPayload.credentials)) {
      await ctx.providerVault.importSyncCredentials(
        rawPayload.credentials as { accounts?: Record<string, unknown> }
      );
    }
    if (ctx.runtimeSettings && Array.isArray(rawPayload.configuredModels)) {
      for (const item of rawPayload.configuredModels) {
        if (isRecord(item) && typeof item.modelId === 'string') {
          const saved = await ctx.runtimeSettings
            .upsertConfiguredModel(item as unknown as ProviderModelConfigItem)
            .catch(() => undefined);
          if (saved) {
            ctx.onModelConfigSynced?.(saved, false);
          }
        }
      }
    }
    if (ctx.runtimeSettings && isRecord(rawPayload.embeddingConfig)) {
      const emb = rawPayload.embeddingConfig as unknown as EmbeddingProviderConfig;
      if (typeof emb.mode === 'string') {
        await ctx.runtimeSettings
          .updateEmbeddingConfig({
            mode: emb.mode,
            ...(emb.baseUrl !== undefined ? { baseUrl: emb.baseUrl } : {}),
            ...(emb.model !== undefined ? { model: emb.model } : {}),
            ...(emb.credentialProviderId !== undefined
              ? { credentialProviderId: emb.credentialProviderId }
              : {}),
            ...(emb.dimensions !== undefined ? { dimensions: emb.dimensions } : {})
          })
          .catch(() => undefined);
      }
    }
    return;
  }

  if (domain === 'skills_and_memory') {
    if (!ctx.skillsManager) {
      return;
    }
    if (Array.isArray(rawPayload.skills)) {
      for (const sk of rawPayload.skills) {
        if (isRecord(sk) && typeof sk.name === 'string' && typeof sk.content === 'string') {
          await ctx.skillsManager
            .upsertSkill({
              ...(typeof sk.slug === 'string' ? { slug: sk.slug } : {}),
              name: sk.name,
              ...(typeof sk.description === 'string' ? { description: sk.description } : {}),
              scope: 'global',
              ...(typeof sk.enabled === 'boolean' ? { enabled: sk.enabled } : {}),
              content: sk.content
            })
            .catch(() => undefined);
        }
      }
    }
    if (typeof rawPayload.globalMemory === 'string' && rawPayload.globalMemory.trim().length > 0) {
      const localMem = await ctx.skillsManager.readMemory('global');
      if (localMem.trim().length === 0 || localMem !== rawPayload.globalMemory) {
        await ctx.skillsManager
          .updateMemory({
            scope: 'global',
            content: rawPayload.globalMemory
          })
          .catch(() => undefined);
      }
    }
    return;
  }

  if (domain === 'preferences') {
    if (ctx.runtimeSettings && isRecord(rawPayload.generalPreferences)) {
      await ctx.runtimeSettings
        .updateGeneralPreferences(
          rawPayload.generalPreferences as Partial<GeneralUserPreferences>
        )
        .catch(() => undefined);
    }
    if (ctx.runtimeSettings && isRecord(rawPayload.permissionPolicy)) {
      await ctx.runtimeSettings
        .updatePermissionPolicy(
          rawPayload.permissionPolicy as Partial<ExecutionPermissionPolicy>
        )
        .catch(() => undefined);
    }
    return;
  }

  // domain === 'standalone_sessions'
  if (
    Array.isArray(rawPayload.sessions) &&
    ctx.orchestrator.store.getProject(GENERAL_WORKSPACE_PROJECT_ID)
  ) {
    for (const entry of rawPayload.sessions) {
      if (!isRecord(entry) || !isRecord(entry.agent) || !Array.isArray(entry.messages)) {
        continue;
      }
      const remoteAgent = entry.agent as unknown as AgentInstanceSummary;
      const remoteMessages = entry.messages as CanonicalMessage[];
      const cleanAgentId = typeof remoteAgent.agentId === 'string' ? remoteAgent.agentId.trim() : '';
      const rawEngineType =
        typeof remoteAgent.engineType === 'string' ? remoteAgent.engineType.trim() : 'native';
      if (
        !isSafeCloudPathSegment(cleanAgentId) ||
        !isValidAgentEngineType(rawEngineType) ||
        typeof remoteAgent.displayName !== 'string' ||
        typeof remoteAgent.modelId !== 'string'
      ) {
        continue;
      }
      const existing = ctx.orchestrator.store.getAgent(cleanAgentId);
      if (!existing) {
        await ctx.orchestrator
          .createAgent({
            agentId: cleanAgentId,
            projectId: GENERAL_WORKSPACE_PROJECT_ID,
            displayName: remoteAgent.displayName,
            engineType: rawEngineType,
            modelId: remoteAgent.modelId,
            isolationMode: 'shared_tree',
            lifecycleState: 'WAITING',
            ...(remoteAgent.reasoningEffort !== undefined
              ? { reasoningEffort: remoteAgent.reasoningEffort }
              : {}),
            ...(remoteAgent.permissionMode !== undefined
              ? { permissionMode: remoteAgent.permissionMode }
              : {})
          })
          .catch(() => undefined);
        if (remoteAgent.archivedAt !== undefined) {
          ctx.orchestrator.store.updateAgentConfig(
            { agentId: cleanAgentId, archived: true },
            remoteAgent.archivedAt
          );
        }
      }
      const localMessages = ctx.orchestrator.store.listAgentMessages(cleanAgentId);
      if (
        ctx.orchestrator.store.getAgent(cleanAgentId) &&
        remoteMessages.length > localMessages.length
      ) {
        const normalizedRemote: CanonicalMessage[] = remoteMessages.some(
          (m) => !Number.isFinite(m.turnIndex) || m.turnIndex <= 0
        )
          ? (() => {
              let turnCursor = 0;
              return remoteMessages.map((m) => {
                if (isTurnAdvancingUserMessage(m)) {
                  turnCursor += 1;
                } else if (turnCursor === 0) {
                  turnCursor = 1;
                }
                return { ...m, turnIndex: turnCursor };
              });
            })()
          : remoteMessages;
        ctx.orchestrator.store.replaceAgentMessages({
          projectId: GENERAL_WORKSPACE_PROJECT_ID,
          agentId: cleanAgentId,
          messages: normalizedRemote,
          modelId: remoteAgent.modelId
        });
        ctx.orchestrator.store.invalidateEngineHandlesAfterTurn(cleanAgentId, 0, Date.now());
        ctx.onStandaloneSessionSynced?.(cleanAgentId, normalizedRemote);
      }
    }
  }
}
