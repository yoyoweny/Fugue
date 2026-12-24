import path from 'node:path';
import type { RuntimeKernelOptions } from '@fugue/core';
import { createKnowledgeTools, type TemporalKnowledgeEngine } from '@fugue/knowledge';
import type {
  AccessClearanceTier,
  AgentInstanceSummary,
  AgentPlanSnapshot,
  CanonicalMessage,
  GeneralUserPreferences,
  ModelProfile,
  ProjectWorkspace,
  SandboxedTool,
  Tier0AnchorStore,
  TraceRecorder
} from '@fugue/protocol';
import {
  createBrowserTools,
  createMemoryTools,
  createPlanTools,
  type BrowserBridgeDriver
} from '@fugue/tools';
import { createCollaborationTools } from '../collab-tools.js';
import {
  collectSessionArtifactWhitelist,
  resolveAllowedArtifactEntries
} from './artifact-whitelist.js';
import { GENERAL_WORKSPACE_PROJECT_ID, type LocalWorkspaceOrchestrator } from '../orchestrator.js';
import { createPeerTools, type PeerToolsHostBridge } from '../peer-tools.js';
import type { AdaptiveResourceGovernor } from '../resource-governor.js';
import type { SkillsManager } from '../skills-manager.js';
import type { SwarmEngine } from '../swarm-engine.js';
import {
  createClearanceTrackingKnowledgeView,
  detectExceedingClearanceTier,
  refreshKnownDocClearances,
  sanitizeMessagesForModelClearance
} from './clearance-guard.js';
import { mergeSandboxedTools } from './message-helpers.js';
import { createRecallSessionHistoryTool } from './recall-tool.js';
import { resolveEffectiveWorkspaceRoot } from './session-state.js';
import type { AgentSessionState, ToolSetFactory } from './types.js';

export interface ToolAssemblyDeps {
  readonly orchestrator: LocalWorkspaceOrchestrator;
  readonly peerBridge: PeerToolsHostBridge;
  readonly resourceGovernor: AdaptiveResourceGovernor;
  readonly anchors?: Tier0AnchorStore;
  readonly trace: TraceRecorder;
  readonly nowFn: () => number;
  readonly knowledge?: TemporalKnowledgeEngine;
  readonly baseToolsOption?: SandboxedTool[] | ToolSetFactory;
  readonly generalToolsOption?: SandboxedTool[] | ToolSetFactory;
  readonly kernelOptions?: Omit<RuntimeKernelOptions, 'approvalHandler'>;
  readonly getSwarmEngine: () => SwarmEngine | undefined;
  readonly getSkillsManager: () => SkillsManager | undefined;
  readonly getBrowserDriver: () => BrowserBridgeDriver | undefined;
  readonly getExtraTools?: () => SandboxedTool[];
  readonly getGeneralPreferences?: () => GeneralUserPreferences;
  readonly getOrCreateSession: (agentId: string) => AgentSessionState;
}

export function wrapHeavyToolIfNeeded(
  resourceGovernor: AdaptiveResourceGovernor,
  tool: SandboxedTool
): SandboxedTool {
  if (tool.definition.name !== 'run_shell') {
    return tool;
  }
  return {
    definition: tool.definition,
    execute: (args, ctx) =>
      resourceGovernor.withHeavySlot(() => tool.execute(args, ctx), ctx.signal)
  };
}

export async function buildToolsForAgent(
  deps: ToolAssemblyDeps,
  project: ProjectWorkspace,
  agent: AgentInstanceSummary,
  model: ModelProfile,
  allowedTiers: AccessClearanceTier[],
  swarmContext?: { swarmMode: boolean; initialGoal?: string }
): Promise<SandboxedTool[]> {
  const isGeneralChat = project.projectId === GENERAL_WORKSPACE_PROJECT_ID;

  const baseTools = isGeneralChat
    ? []
    : (typeof deps.baseToolsOption === 'function'
        ? await deps.baseToolsOption({ project, agent, model, allowedTiers })
        : [...(deps.baseToolsOption ?? [])]
      ).map((tool) => wrapHeavyToolIfNeeded(deps.resourceGovernor, tool));

  const generalTools =
    typeof deps.generalToolsOption === 'function'
      ? await deps.generalToolsOption({ project, agent, model, allowedTiers })
      : [...(deps.generalToolsOption ?? [])];

  const collabTools = isGeneralChat
    ? []
    : createCollaborationTools(deps.orchestrator, {
        projectId: project.projectId,
        agentId: agent.agentId
      });

  let includeKbTools = false;
  const session = deps.getOrCreateSession(agent.agentId);
  if (deps.knowledge) {
    if (deps.knowledge.buildCatalogMap) {
      try {
        const catalogMap = await deps.knowledge.buildCatalogMap(project.projectId, allowedTiers);
        includeKbTools = catalogMap.trim().length > 0;
      } catch {
        includeKbTools = false;
      }
    } else {
      includeKbTools = true;
    }
  }

  await refreshKnownDocClearances(deps.knowledge, project.projectId, session);
  const trackingKnowledge = deps.knowledge
    ? createClearanceTrackingKnowledgeView(deps.knowledge, session, allowedTiers)
    : undefined;

  const kbTools =
    trackingKnowledge && includeKbTools
      ? createKnowledgeTools(trackingKnowledge, {
          projectId: project.projectId,
          allowedTiers
        })
      : [];

  const effectiveWorkspaceRoot = resolveEffectiveWorkspaceRoot(project, agent);
  const allowedClearanceSet = new Set<AccessClearanceTier>(allowedTiers);
  const collectForeignTurnIndices = (): Set<number> => {
    const foreignTurns = new Set<number>();
    if (deps.getGeneralPreferences?.().shareCrossEngineMemory !== false) return foreignTurns;
    for (const msg of session.messages) {
      const origin = msg.originEngineType;
      if (origin && origin !== 'native' && origin !== 'direct') {
        foreignTurns.add(msg.turnIndex);
      }
    }
    return foreignTurns;
  };
  const getVisibleRecallMessages = (): CanonicalMessage[] => {
    const sanitizedAll = sanitizeMessagesForModelClearance({
      messages: session.messages,
      allowedTiers,
      activeModelId: model.id,
      docClearances: session.observedDocClearance,
      lineageClearances: session.observedLineageClearance
    }).messages;
    const foreignTurns = collectForeignTurnIndices();
    return foreignTurns.size > 0
      ? sanitizedAll.filter((msg) => !foreignTurns.has(msg.turnIndex))
      : sanitizedAll;
  };
  const isForeignEngineArtifact = (artifactId: string): boolean => {
    const foreignTurns = collectForeignTurnIndices();
    if (foreignTurns.size === 0) return false;
    const stem = artifactId.replace(/\.(txt|log)$/i, '');
    return session.messages.some(
      (msg) =>
        foreignTurns.has(msg.turnIndex) &&
        msg.blocks.some((b) => {
          if (b.type !== 'tool_result') return false;
          if (b.archivedArtifactPath !== undefined) {
            const base = path.basename(b.archivedArtifactPath);
            const baseStem = base.replace(/\.(txt|log)$/i, '');
            if (base === artifactId || baseStem === stem) return true;
          }
          return b.content.includes(`artifact=${artifactId}`) || b.content.includes(`artifact=${stem}`);
        })
    );
  };
  const resolveSessionAllowedArtifacts = (artifactId: string) =>
    resolveAllowedArtifactEntries(
      collectSessionArtifactWhitelist(getVisibleRecallMessages()),
      artifactId
    );
  const includeRecallTool =
    !isGeneralChat ||
    session.messages.length >= 6 ||
    session.projectionCache.hasAny(agent.agentId) ||
    session.isolatedProjectionCache?.hasAny(agent.agentId) === true;
  const recallTools: SandboxedTool[] = includeRecallTool
    ? [
        createRecallSessionHistoryTool({
          getMessages: getVisibleRecallMessages,
          isArtifactIsolated: isForeignEngineArtifact,
          resolveAllowedArtifactEntries: (artifactId) => resolveSessionAllowedArtifacts(artifactId),
          isArtifactBlocked: (artifactId) => {
            const stem = artifactId.replace(/\.(txt|log)$/i, '');
            const blocked = sanitizeMessagesForModelClearance({
              messages: session.messages,
              allowedTiers,
              activeModelId: model.id,
              docClearances: session.observedDocClearance,
              lineageClearances: session.observedLineageClearance
            }).blockedArtifactIds;
            return blocked.get(artifactId) ?? blocked.get(stem);
          },
          checkArtifactContentClearance: (fullContent) =>
            detectExceedingClearanceTier(
              fullContent,
              allowedClearanceSet,
              session.observedDocClearance,
              session.observedLineageClearance
            ),
          getArtifactDirs: () => {
            const dirs: string[] = [path.join(effectiveWorkspaceRoot, '.trace', 'artifacts')];
            if (deps.kernelOptions?.artifactDir) {
              dirs.unshift(deps.kernelOptions.artifactDir);
            }
            return dirs;
          }
        })
      ]
    : [];

  const peerTools = createPeerTools(deps.orchestrator, deps.peerBridge, {
    projectId: project.projectId,
    agentId: agent.agentId,
    displayName: agent.displayName,
    engineType: agent.engineType,
    workspaceRoot: effectiveWorkspaceRoot,
    allowedClearanceTiers: allowedTiers,
    getObservedClearances: () => ({
      docClearances: session.observedDocClearance,
      lineageClearances: session.observedLineageClearance
    }),
    ...(deps.anchors?.loadStateCard
      ? { loadStateCard: (pId, aId) => deps.anchors!.loadStateCard!(pId, aId) }
      : {}),
    allowSendPeerMessage: () =>
      deps.getGeneralPreferences?.().allowPeerAgentCollaboration !== false,
    getExplicitReadPeerIds: (runId) => {
      const activeRun = session.activeRun;
      if (!activeRun || (activeRun.runId !== runId && activeRun.nativeRunId !== runId)) {
        return undefined;
      }
      return activeRun.explicitReadPeerIds;
    }
  });

  const swarmEngine = deps.getSwarmEngine();
  const swarmTools =
    swarmEngine?.buildSwarmToolsForAgent(project.projectId, agent.agentId, {
      isSwarmMode: Boolean(swarmContext?.swarmMode),
      ...(swarmContext?.initialGoal ? { initialGoal: swarmContext.initialGoal } : {})
    }) ?? [];

  const planTools = createPlanTools(
    async (plan, ctx) => {
      const normalizedPlan: AgentPlanSnapshot = {
        ...plan,
        agentId: agent.agentId,
        updatedAt: deps.nowFn()
      };
      try {
        deps.orchestrator.store.upsertAgentPlan(project.projectId, normalizedPlan);
        const planEv = deps.orchestrator.recordEvent({
          projectId: project.projectId,
          agentId: agent.agentId,
          runId: ctx.runId,
          timestamp: normalizedPlan.updatedAt,
          payload: {
            type: 'plan.updated',
            plan: normalizedPlan
          }
        });
        await deps.trace.appendEvent(planEv).catch(() => {});
      } catch {
        // Best-effort plan persistence & broadcast
      }
    },
    { now: deps.nowFn }
  );

  const skillsManager = deps.getSkillsManager();
  const memoryTools: SandboxedTool[] = skillsManager
    ? createMemoryTools(async (input) => {
        const effectiveScope =
          input.scope === 'project' && project.projectId === GENERAL_WORKSPACE_PROJECT_ID
            ? 'global'
            : input.scope;
        const formattedRule = input.category
          ? `[${input.category.trim()}] ${input.rule}`
          : input.rule;
        const updated = await skillsManager.updateMemory({
          scope: effectiveScope,
          ...(effectiveScope === 'project' ? { projectId: project.projectId } : {}),
          appendRule: formattedRule
        });
        return {
          ok: true,
          filePath: updated.filePath
        };
      })
    : [];

  const browserDriver = deps.getBrowserDriver();
  const browserTools: SandboxedTool[] = browserDriver ? createBrowserTools(browserDriver) : [];

  const extraTools = deps.getExtraTools?.() ?? [];
  const mergedCoreAndLayer2 = mergeSandboxedTools([...baseTools, ...generalTools], [
    ...peerTools,
    ...collabTools,
    ...kbTools,
    ...recallTools,
    ...swarmTools,
    ...planTools,
    ...memoryTools,
    ...browserTools
  ]);
  if (extraTools.length === 0) {
    return mergedCoreAndLayer2;
  }

  const existingNames = new Set(mergedCoreAndLayer2.map((tool) => tool.definition.name));
  const uniqueExtras: SandboxedTool[] = [];
  for (const tool of extraTools) {
    if (!existingNames.has(tool.definition.name)) {
      existingNames.add(tool.definition.name);
      uniqueExtras.push(tool);
    }
  }
  return [...mergedCoreAndLayer2, ...uniqueExtras];
}
