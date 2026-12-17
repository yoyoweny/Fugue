import {
  isValidAgentEngineType,
  type AgentEngineType,
  type SandboxedTool,
  type SwarmWorkspaceMode,
  type ToolExecutionContext,
  type ToolExecutionResult
} from '@fugue/protocol';
import {
  formatToolError,
  normalizeWorkerName,
  readOptionalString,
  readRequiredString
} from './helpers.js';
import type { SwarmServiceContext } from './types.js';
import { retireSwarmWorker } from './worker-control.js';
import { spawnSwarmWorker } from './worker-lifecycle.js';

export function buildCoordinatorOnlyTools(params: {
  ctx: SwarmServiceContext;
  projectId: string;
  agentId: string;
  initialGoal?: string;
  verifyScope: (toolCtx: ToolExecutionContext) => ToolExecutionResult | undefined;
}): {
  swarmSpawnWorkerTool: SandboxedTool;
  swarmRetireWorkerTool: SandboxedTool;
} {
  const { ctx, projectId, agentId, initialGoal, verifyScope } = params;

  const swarmSpawnWorkerTool: SandboxedTool = {
    definition: {
      name: 'swarm_spawn_worker',
      description:
        'Spawn a specialized Swarm worker agent with its own role, brief, optional cross-provider modelId, and optional Git worktree isolation. Posts the assignment on the board and starts the worker in parallel.',
      inputSchema: {
        type: 'object',
        properties: {
          name: {
            type: 'string',
            description:
              'Unique lowercase worker roster alias (e.g. "researcher", "coder-api", "verifier").'
          },
          roleDirective: {
            type: 'string',
            description: 'Concise role description and file/domain ownership boundary.'
          },
          brief: {
            type: 'string',
            description:
              'Self-contained assignment and definition of done posted publicly on the board as @<name>.'
          },
          modelId: {
            type: 'string',
            description:
              'Optional explicit modelId (may use a different provider/model than the coordinator).'
          },
          engineType: {
            type: 'string',
            description:
              'Optional worker runtime engine (e.g. "native", "acp:claude-code", "acp:codex", "acp:gemini", "acp:dsh", "acp:opencode", or "acp:custom:<id>") enabling cross-vendor Swarm teams.'
          },
          workspaceMode: {
            type: 'string',
            enum: ['inherit', 'worktree'],
            description:
              'Workspace isolation mode: "inherit" (default) or "worktree" (isolated Git worktree for parallel edits).'
          },
          title: {
            type: 'string',
            description: 'Optional short human-readable title for the Swarm session.'
          },
          goal: {
            type: 'string',
            description: 'Optional shared goal for the Swarm session.'
          }
        },
        required: ['name', 'roleDirective', 'brief'],
        additionalProperties: false
      },
      defaultPermission: 'auto_allow',
      readOnly: false
    },
    execute: async (args, toolCtx) => {
      const scopeErr = verifyScope(toolCtx);
      if (scopeErr) return scopeErr;
      try {
        const name = normalizeWorkerName(readRequiredString(args, 'name'));
        const roleDirective = readRequiredString(args, 'roleDirective');
        const brief = readRequiredString(args, 'brief');
        const requestedModelId = readOptionalString(args, 'modelId')?.trim();
        const rawEngineType = readOptionalString(args, 'engineType')?.trim();
        if (
          rawEngineType !== undefined &&
          rawEngineType.length > 0 &&
          !isValidAgentEngineType(rawEngineType)
        ) {
          throw new TypeError(
            `Argument "engineType" must be a valid AgentEngineType (native, acp:claude-code, acp:codex, acp:gemini, acp:dsh, acp:opencode, acp:custom:<id>), got "${rawEngineType}".`
          );
        }
        const requestedEngineType =
          rawEngineType && rawEngineType.length > 0 ? (rawEngineType as AgentEngineType) : undefined;
        const rawWorkspaceMode = readOptionalString(args, 'workspaceMode');
        if (
          rawWorkspaceMode !== undefined &&
          rawWorkspaceMode !== 'inherit' &&
          rawWorkspaceMode !== 'worktree'
        ) {
          throw new TypeError('Argument "workspaceMode" must be "inherit" or "worktree".');
        }
        const workspaceMode: SwarmWorkspaceMode = rawWorkspaceMode ?? 'inherit';
        const title = readOptionalString(args, 'title')?.trim();
        const goal = readOptionalString(args, 'goal')?.trim();

        const spawned = await spawnSwarmWorker(ctx, {
          projectId,
          coordinatorAgentId: agentId,
          name,
          roleDirective,
          brief,
          ...(requestedModelId && requestedModelId.length > 0 ? { modelId: requestedModelId } : {}),
          ...(requestedEngineType !== undefined ? { engineType: requestedEngineType } : {}),
          workspaceMode,
          ...(title && title.length > 0 ? { title } : {}),
          ...(goal && goal.length > 0 ? { goal } : {}),
          fallbackGoal: initialGoal,
          ...(toolCtx.signal ? { signal: toolCtx.signal } : {})
        });
        return { ok: true, output: JSON.stringify(spawned, null, 2) };
      } catch (err) {
        return formatToolError(err);
      }
    }
  };

  const swarmRetireWorkerTool: SandboxedTool = {
    definition: {
      name: 'swarm_retire_worker',
      description:
        'Retire a finished Swarm worker (aborts any active run, clears waits, marks state="done"). Coordinator only.',
      inputSchema: {
        type: 'object',
        properties: {
          name: { type: 'string', description: 'Worker roster alias (or agentId) to retire.' },
          summary: {
            type: 'string',
            description: 'Optional closure summary posted to the Swarm board.'
          }
        },
        required: ['name'],
        additionalProperties: false
      },
      defaultPermission: 'auto_allow',
      readOnly: false
    },
    execute: async (args, toolCtx) => {
      const scopeErr = verifyScope(toolCtx);
      if (scopeErr) return scopeErr;
      try {
        const targetName = readRequiredString(args, 'name');
        const summary = readOptionalString(args, 'summary')?.trim();
        const result = await retireSwarmWorker(ctx, projectId, agentId, targetName, summary);
        return { ok: true, output: JSON.stringify(result, null, 2) };
      } catch (err) {
        return formatToolError(err);
      }
    }
  };

  return { swarmSpawnWorkerTool, swarmRetireWorkerTool };
}
