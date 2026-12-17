import path from 'node:path';
import type {
  AccessClearanceTier,
  AnchoredStateCard,
  ExecutionMode,
  SessionGoalAnchor
} from '@fugue/protocol';
import {
  assembleContextSegments,
  computeSegmentCacheBreakpoints,
  flattenContextSegments
} from '../context/prefix-assembler.js';
import {
  dedupeConstraints,
  type AssembledSystemContext
} from '../context-projector.js';
import type { DynamicTokenEstimator } from '../token-estimator.js';
import type {
  AgentRunInput,
  RuntimeKernelDependencies,
  RuntimeKernelOptions
} from './types.js';

export const PLAN_MODE_DYNAMIC_TAIL_NOTE = [
  '## Active Execution Mode: Plan (Read-Only)',
  'Mutating file edits/writes and non-read-only shell commands are blocked while in Plan mode.',
  'Use read-only inspection tools and verified read-only shell commands to research, maintain your structured plan via `update_plan` (setting awaitingApproval=true when ready), and let the user confirm switching to Build mode before applying changes.'
].join('\n');

export type BuildSystemContextFn = (
  stateCard?: AnchoredStateCard,
  tailSections?: readonly string[]
) => AssembledSystemContext;

export async function loadProjectRulesChain(
  deps: RuntimeKernelDependencies,
  workspaceRoot: string,
  activeSubPath?: string
): Promise<string[]> {
  if (deps.anchors.loadHierarchicalProjectRules !== undefined) {
    const rules = await deps.anchors.loadHierarchicalProjectRules(workspaceRoot, activeSubPath);
    return rules.map((r) => r.trim()).filter((r) => r.length > 0);
  }

  const singleRule = await deps.anchors.loadProjectRules?.(workspaceRoot);
  if (singleRule !== undefined && singleRule.trim().length > 0) {
    return [singleRule.trim()];
  }
  return [];
}

export function resolveCollabStaticTopology(
  explicitTopology?: string,
  defaultTopology?: string
): string | undefined {
  const candidate = explicitTopology ?? defaultTopology;
  if (candidate === undefined) {
    return undefined;
  }
  const trimmed = candidate.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

export async function resolveCollabGroupSnapshot(
  deps: RuntimeKernelDependencies,
  projectId: string,
  agentId: string,
  groupId?: string,
  explicitSnapshot?: string
): Promise<string | undefined> {
  if (explicitSnapshot !== undefined) {
    const trimmed = explicitSnapshot.trim();
    return trimmed.length > 0 ? trimmed : undefined;
  }

  if (groupId !== undefined && groupId.trim().length > 0) {
    const loaded = await deps.anchors.loadCollabGroupSnapshot?.(projectId, agentId);
    if (loaded !== undefined && loaded.trim().length > 0) {
      return loaded.trim();
    }
  }

  return undefined;
}

export async function resolveKnowledgeCatalogSummary(
  deps: RuntimeKernelDependencies,
  projectId: string,
  allowedTiers?: readonly AccessClearanceTier[]
): Promise<string | undefined> {
  const explicit = deps.knowledgeCatalogSummary?.trim();
  if (explicit !== undefined && explicit.length > 0) {
    return explicit;
  }

  if (
    deps.knowledge?.buildCatalogMap !== undefined &&
    allowedTiers !== undefined &&
    allowedTiers.length > 0
  ) {
    const built = await deps.knowledge.buildCatalogMap(projectId, allowedTiers);
    const trimmed = built.trim();
    return trimmed.length > 0 ? trimmed : undefined;
  }

  return undefined;
}

export function resolveArtifactDir(
  options: RuntimeKernelOptions,
  input: Pick<AgentRunInput, 'projectId' | 'agentId' | 'runId' | 'workspaceRoot'>
): string {
  if (options.resolveArtifactDir) {
    return options.resolveArtifactDir(input);
  }
  if (options.artifactDir) {
    return options.artifactDir;
  }
  return path.join(input.workspaceRoot, '.trace', 'artifacts');
}

export function resolveSnapshotDir(
  options: RuntimeKernelOptions,
  input: Pick<AgentRunInput, 'projectId' | 'agentId' | 'runId' | 'workspaceRoot'>
): string {
  if (options.resolveSnapshotDir) {
    return options.resolveSnapshotDir(input);
  }
  if (options.snapshotDir) {
    return options.snapshotDir;
  }
  return path.join(input.workspaceRoot, '.trace', 'snapshots', input.runId);
}

export async function loadOrUpdateGoalAnchor(
  deps: RuntimeKernelDependencies,
  input: Pick<AgentRunInput, 'projectId' | 'userPrompt' | 'hardConstraints'>,
  sessionId: string,
  isGeneralChat: boolean
): Promise<SessionGoalAnchor | undefined> {
  let goalAnchor = await deps.anchors.loadGoalAnchor(input.projectId, sessionId);
  const requestedConstraints = dedupeConstraints(input.hardConstraints ?? []);

  if (isGeneralChat) {
    if (requestedConstraints.length > 0) {
      if (!goalAnchor) {
        goalAnchor = {
          sessionId,
          initialObjectiveVerbatim: input.userPrompt,
          hardConstraintsVerbatim: requestedConstraints,
          updatedAt: Date.now()
        };
        await deps.anchors.saveGoalAnchor(input.projectId, goalAnchor);
      } else {
        const mergedConstraints = dedupeConstraints([
          ...goalAnchor.hardConstraintsVerbatim,
          ...requestedConstraints
        ]);
        if (mergedConstraints.length !== goalAnchor.hardConstraintsVerbatim.length) {
          goalAnchor = {
            ...goalAnchor,
            hardConstraintsVerbatim: mergedConstraints,
            updatedAt: Date.now()
          };
          await deps.anchors.saveGoalAnchor(input.projectId, goalAnchor);
        }
      }
    } else if (goalAnchor && goalAnchor.hardConstraintsVerbatim.length === 0) {
      goalAnchor = undefined;
    }
    return goalAnchor;
  }

  if (!goalAnchor) {
    goalAnchor = {
      sessionId,
      initialObjectiveVerbatim: input.userPrompt,
      hardConstraintsVerbatim: requestedConstraints,
      updatedAt: Date.now()
    };
    await deps.anchors.saveGoalAnchor(input.projectId, goalAnchor);
  } else if (requestedConstraints.length > 0) {
    const mergedConstraints = dedupeConstraints([
      ...goalAnchor.hardConstraintsVerbatim,
      ...requestedConstraints
    ]);
    if (mergedConstraints.length !== goalAnchor.hardConstraintsVerbatim.length) {
      goalAnchor = {
        ...goalAnchor,
        hardConstraintsVerbatim: mergedConstraints,
        updatedAt: Date.now()
      };
      await deps.anchors.saveGoalAnchor(input.projectId, goalAnchor);
    }
  }

  return goalAnchor;
}

export function createSystemContextBuilder(params: {
  globalStaticPrompt: string;
  projectRules: readonly string[];
  goalAnchor?: SessionGoalAnchor;
  knowledgeCatalogSummary?: string;
  collabStaticTopology?: string;
  collabGroupSnapshot?: string;
  executionMode?: ExecutionMode;
  tokenEstimator: DynamicTokenEstimator;
}): BuildSystemContextFn {
  return (
    stateCard?: AnchoredStateCard,
    tailSections: readonly string[] = []
  ): AssembledSystemContext => {
    const dynamicTailSections =
      params.executionMode === 'plan'
        ? [PLAN_MODE_DYNAMIC_TAIL_NOTE, ...tailSections]
        : tailSections;

    const segments = assembleContextSegments({
      globalStaticPrompt: params.globalStaticPrompt,
      projectRules: params.projectRules,
      goalAnchor: params.goalAnchor,
      knowledgeCatalogSummary: params.knowledgeCatalogSummary,
      collabStaticTopology: params.collabStaticTopology,
      collabGroupSnapshot: params.collabGroupSnapshot,
      ...(stateCard !== undefined ? { stateCard } : {}),
      dynamicTailSections
    });
    return {
      segments,
      flatPrompt: flattenContextSegments(segments),
      breakpoints: computeSegmentCacheBreakpoints(segments, params.tokenEstimator)
    };
  };
}
