import {
  isValidAgentEngineType, type AgentInstanceSummary, type CanonicalMessage, type CloudSyncDomain,
  type ContentBlock, type MessageOriginEngineType, type ProviderModelConfigItem
} from '@fugue/protocol';
import { GENERAL_WORKSPACE_PROJECT_ID, type LocalWorkspaceOrchestrator } from '../orchestrator.js';
import type { LocalProviderVault } from '../provider-vault.js';
import type { RuntimeSettingsStore } from '../runtime-config.js';
import type { SkillsManager } from '../skills-manager.js';
import { isTurnAdvancingUserMessage } from './delta-apply-events.js';
import { extractStrictPreferencePatch, validateStrictRemoteModelConfig } from './delta-apply-items-validation.js';
import { auditConversationForCloudSync, sanitizeRemoteHandoffSummary } from './delta-clearance.js';
import { isSafeCloudPathSegment, loadCloudClearanceMaps } from './delta-state-plan-validation.js';
import { stripCanonicalMessagesForSync } from './e2ee-helpers.js';
import { isRecord, type CloudKnowledgeClearanceReader, type StandaloneSyncedAgentRecord } from './types.js';

export interface LegacyDomainSnapshotContext {
  orchestrator: LocalWorkspaceOrchestrator;
  providerVault: LocalProviderVault;
  runtimeSettings?: RuntimeSettingsStore;
  skillsManager?: SkillsManager;
  knowledge?: CloudKnowledgeClearanceReader;
  activeStandaloneRunText?: ReadonlyMap<string, { agentId: string; text: string }>;
  isAgentRunActive?: (agentId: string) => boolean;
  assertActive?: () => void;
  onStandaloneSessionSynced?: (agentId: string, messages: CanonicalMessage[]) => void;
  onModelConfigSynced?: (item: ProviderModelConfigItem, deleted: boolean) => Promise<void> | void;
  onProviderCredentialSynced?: (accountId: string, deleted: boolean) => void;
}

const VALID_MESSAGE_ROLES = new Set<CanonicalMessage['role']>(['system', 'user', 'assistant', 'tool']);

function sanitizeRemoteLegacyMessages(rawMessages: readonly unknown[]): CanonicalMessage[] {
  const out: CanonicalMessage[] = [];
  for (const item of rawMessages) {
    if (!isRecord(item)) continue;
    const id = typeof item.id === 'string' ? item.id.trim() : '';
    const role = typeof item.role === 'string' ? (item.role as CanonicalMessage['role']) : undefined;
    if (!id || !role || !VALID_MESSAGE_ROLES.has(role) || !Array.isArray(item.blocks)) continue;
    const blocks: ContentBlock[] = [];
    for (const b of item.blocks) {
      if (!isRecord(b) || typeof b.type !== 'string') continue;
      if (b.type === 'text' && typeof b.text === 'string') {
        blocks.push({ type: 'text', text: b.text });
      } else if (b.type === 'thinking' && typeof b.thinking === 'string') {
        blocks.push({ type: 'thinking', thinking: b.thinking });
      } else if (
        b.type === 'tool_call' &&
        typeof b.callId === 'string' &&
        typeof b.toolName === 'string' &&
        isRecord(b.args)
      ) {
        blocks.push({
          type: 'tool_call',
          callId: b.callId,
          toolName: b.toolName,
          args: b.args,
          ...(typeof b.rawArgumentsJson === 'string' ? { rawArgumentsJson: b.rawArgumentsJson } : {})
        });
      } else if (
        b.type === 'tool_result' &&
        typeof b.callId === 'string' &&
        typeof b.toolName === 'string' &&
        typeof b.content === 'string'
      ) {
        blocks.push({
          type: 'tool_result',
          callId: b.callId,
          toolName: b.toolName,
          content: b.content,
          isError: Boolean(b.isError)
        });
      }
    }
    if (blocks.length === 0) continue;
    const rawOrigin = typeof item.originEngineType === 'string' ? item.originEngineType.trim() : undefined;
    const originEngineType: MessageOriginEngineType | undefined =
      rawOrigin === 'direct' || (rawOrigin !== undefined && isValidAgentEngineType(rawOrigin))
        ? (rawOrigin as MessageOriginEngineType)
        : undefined;
    const originModelId =
      typeof item.originModelId === 'string' && item.originModelId.trim().length > 0
        ? item.originModelId.trim().slice(0, 160)
        : undefined;
    const handoffSummary = sanitizeRemoteHandoffSummary(item.handoffSummary);
    const turnIndex =
      typeof item.turnIndex === 'number' && Number.isFinite(item.turnIndex) && item.turnIndex > 0
        ? Math.floor(item.turnIndex)
        : 0;
    const createdAt =
      typeof item.createdAt === 'number' && Number.isFinite(item.createdAt) ? item.createdAt : Date.now();
    out.push({
      id,
      role,
      turnIndex,
      blocks,
      createdAt,
      ...(originEngineType !== undefined ? { originEngineType } : {}),
      ...(originModelId !== undefined ? { originModelId } : {}),
      ...(handoffSummary !== undefined ? { handoffSummary } : {})
    });
  }
  return out;
}

export async function captureDomainSnapshot(
  ctx: LegacyDomainSnapshotContext,
  domain: CloudSyncDomain
): Promise<unknown> {
  if (domain === 'providers_and_models') {
    const vaultReady = ctx.providerVault.getVaultState() === 'ready';
    return {
      ...(vaultReady ? { credentials: ctx.providerVault.exportSyncCredentials() } : {}),
      configuredModels: ctx.runtimeSettings?.listConfiguredModels() ?? [],
      ...(ctx.runtimeSettings ? { embeddingConfig: ctx.runtimeSettings.getEmbeddingConfig() } : {})
    };
  }

  if (domain === 'skills_and_memory') {
    if (!ctx.skillsManager) {
      return { skills: [], globalMemory: '' };
    }
    const listed = await ctx.skillsManager.listSkills({ scope: 'global' });
    ctx.assertActive?.();
    const detailedSkills = [];
    for (const summary of listed.skills) {
      ctx.assertActive?.();
      const detail = await ctx.skillsManager.getSkill({ id: summary.id }).then((r) => r.skill).catch(() => undefined);
      ctx.assertActive?.();
      if (detail) {
        detailedSkills.push({
          slug: detail.slug, name: detail.name, description: detail.description,
          enabled: detail.enabled, content: detail.content
        });
      }
    }
    return { skills: detailedSkills, globalMemory: listed.globalMemory };
  }

  if (domain === 'preferences') {
    return {
      generalPreferences: ctx.runtimeSettings?.getGeneralPreferences(),
      permissionPolicy: ctx.runtimeSettings?.getPermissionPolicy()
    };
  }

  // domain === 'standalone_sessions'
  const clearance = await loadCloudClearanceMaps(ctx.knowledge, GENERAL_WORKSPACE_PROJECT_ID);
  ctx.assertActive?.();
  const standaloneAgents = ctx.orchestrator.store.listProjectAgents(GENERAL_WORKSPACE_PROJECT_ID);
  const sessions: StandaloneSyncedAgentRecord[] = [];
  for (const agent of standaloneAgents) {
    const hasActiveRun =
      agent.lifecycleState === 'WORKING' ||
      agent.lifecycleState === 'AWAITING_APPROVAL' ||
      ctx.isAgentRunActive?.(agent.agentId) === true ||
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
        ...(entry.originModelId !== undefined ? { originModelId: entry.originModelId } : {}),
        ...(entry.handoffSummary !== undefined ? { handoffSummary: entry.handoffSummary } : {})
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
  ctx.assertActive?.();
  if (!isRecord(rawPayload)) return;

  if (domain === 'providers_and_models') {
    if (isRecord(rawPayload.credentials)) {
      ctx.assertActive?.();
      const vaultWriteOptions = ctx.assertActive
        ? {
            shouldProceed: () => {
              try {
                ctx.assertActive!();
                return true;
              } catch {
                return false;
              }
            }
          }
        : undefined;
      await ctx.providerVault.importSyncCredentials(
        rawPayload.credentials as { accounts?: Record<string, unknown> },
        vaultWriteOptions
      );
      ctx.assertActive?.();
      ctx.onProviderCredentialSynced?.('*', false);
    }
    if (ctx.runtimeSettings && Array.isArray(rawPayload.configuredModels)) {
      for (const item of rawPayload.configuredModels) {
        ctx.assertActive?.();
        const normalizedModel = validateStrictRemoteModelConfig(item);
        if (normalizedModel) {
          const saved = await ctx.runtimeSettings.upsertConfiguredModel(normalizedModel).catch(() => undefined);
          ctx.assertActive?.();
          if (saved) {
            await ctx.onModelConfigSynced?.(saved, false);
            ctx.assertActive?.();
          }
        }
      }
    }
    if (ctx.runtimeSettings && isRecord(rawPayload.embeddingConfig)) {
      ctx.assertActive?.();
      const strictEmb = extractStrictPreferencePatch('embedding', { embeddingConfig: rawPayload.embeddingConfig });
      if (strictEmb?.embeddingPatch) {
        const emb = strictEmb.embeddingPatch;
        await ctx.runtimeSettings
          .updateEmbeddingConfig({
            mode: emb.mode, baseUrl: emb.baseUrl ?? null, model: emb.model ?? null,
            credentialProviderId: emb.credentialProviderId ?? null, dimensions: emb.dimensions ?? null
          })
          .catch(() => undefined);
        ctx.assertActive?.();
      }
    }
    return;
  }

  if (domain === 'skills_and_memory') {
    if (!ctx.skillsManager) return;
    if (Array.isArray(rawPayload.skills)) {
      for (const sk of rawPayload.skills) {
        ctx.assertActive?.();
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
          ctx.assertActive?.();
        }
      }
    }
    if (typeof rawPayload.globalMemory === 'string' && rawPayload.globalMemory.trim().length > 0) {
      ctx.assertActive?.();
      const localMem = await ctx.skillsManager.readMemory('global');
      ctx.assertActive?.();
      if (localMem.trim().length === 0 || localMem !== rawPayload.globalMemory) {
        await ctx.skillsManager.updateMemory({ scope: 'global', content: rawPayload.globalMemory }).catch(() => undefined);
        ctx.assertActive?.();
      }
    }
    return;
  }

  if (domain === 'preferences') {
    const generalValid =
      ctx.runtimeSettings && isRecord(rawPayload.generalPreferences)
        ? extractStrictPreferencePatch('general', rawPayload.generalPreferences)
        : null;
    if (ctx.runtimeSettings && generalValid?.generalPatch) {
      ctx.assertActive?.();
      await ctx.runtimeSettings.updateGeneralPreferences(generalValid.generalPatch).catch(() => undefined);
      ctx.assertActive?.();
    }
    const permValid =
      ctx.runtimeSettings && isRecord(rawPayload.permissionPolicy)
        ? extractStrictPreferencePatch('permissions', rawPayload.permissionPolicy)
        : null;
    if (ctx.runtimeSettings && permValid?.permissionPatch) {
      ctx.assertActive?.();
      await ctx.runtimeSettings.updatePermissionPolicy(permValid.permissionPatch).catch(() => undefined);
      ctx.assertActive?.();
    }
    return;
  }

  // domain === 'standalone_sessions'
  if (Array.isArray(rawPayload.sessions) && ctx.orchestrator.store.getProject(GENERAL_WORKSPACE_PROJECT_ID)) {
    for (const entry of rawPayload.sessions) {
      ctx.assertActive?.();
      if (!isRecord(entry) || !isRecord(entry.agent) || !Array.isArray(entry.messages)) continue;
      const remoteAgent = entry.agent as unknown as AgentInstanceSummary;
      const remoteMessages = entry.messages as CanonicalMessage[];
      const cleanAgentId = typeof remoteAgent.agentId === 'string' ? remoteAgent.agentId.trim() : '';
      const rawEngineType = typeof remoteAgent.engineType === 'string' ? remoteAgent.engineType.trim() : 'native';
      if (
        !isSafeCloudPathSegment(cleanAgentId) ||
        !isValidAgentEngineType(rawEngineType) ||
        typeof remoteAgent.displayName !== 'string' ||
        typeof remoteAgent.modelId !== 'string'
      ) continue;
      const existing = ctx.orchestrator.store.getAgent(cleanAgentId);
      if (existing && existing.projectId !== GENERAL_WORKSPACE_PROJECT_ID) continue;
      if (!existing) {
        await ctx.orchestrator
          .createAgent({
            agentId: cleanAgentId, projectId: GENERAL_WORKSPACE_PROJECT_ID,
            displayName: remoteAgent.displayName, engineType: rawEngineType, modelId: remoteAgent.modelId,
            isolationMode: 'shared_tree', lifecycleState: 'WAITING',
            ...(remoteAgent.reasoningEffort !== undefined ? { reasoningEffort: remoteAgent.reasoningEffort } : {}),
            ...(remoteAgent.permissionMode !== undefined ? { permissionMode: remoteAgent.permissionMode } : {})
          })
          .catch(() => undefined);
        ctx.assertActive?.();
        if (typeof remoteAgent.archivedAt === 'number' && Number.isFinite(remoteAgent.archivedAt)) {
          try {
            ctx.orchestrator.store.updateAgentConfig({ agentId: cleanAgentId, archived: true }, remoteAgent.archivedAt);
          } catch { /* Ignore invalid archivedAt update from malformed legacy snapshot. */ }
        }
      }
      ctx.assertActive?.();
      const sanitizedRemote = sanitizeRemoteLegacyMessages(remoteMessages);
      const localMessages = ctx.orchestrator.store.listAgentMessages(cleanAgentId);
      if (
        ctx.orchestrator.store.getAgent(cleanAgentId)?.projectId === GENERAL_WORKSPACE_PROJECT_ID &&
        sanitizedRemote.length > localMessages.length
      ) {
        const normalizedRemote: CanonicalMessage[] = sanitizedRemote.some(
          (m) => !Number.isFinite(m.turnIndex) || m.turnIndex <= 0
        )
          ? (() => {
              let turnCursor = 0;
              return sanitizedRemote.map((m) => {
                if (isTurnAdvancingUserMessage(m)) turnCursor += 1;
                else if (turnCursor === 0) turnCursor = 1;
                return { ...m, turnIndex: turnCursor };
              });
            })()
          : sanitizedRemote;
        ctx.orchestrator.store.replaceAgentMessages({
          projectId: GENERAL_WORKSPACE_PROJECT_ID, agentId: cleanAgentId,
          messages: normalizedRemote, modelId: remoteAgent.modelId
        });
        ctx.orchestrator.store.invalidateEngineHandlesAfterTurn(cleanAgentId, 0, Date.now());
        ctx.onStandaloneSessionSynced?.(cleanAgentId, normalizedRemote);
      }
    }
  }
}
