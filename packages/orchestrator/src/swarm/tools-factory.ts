import type {
  SandboxedTool,
  ToolExecutionContext,
  ToolExecutionResult
} from '@fugue/protocol';
import { postBoardMessage, readBoardEntries, registerBoardWaiter } from './board-service.js';
import { buildCoordinatorOnlyTools } from './coordinator-tools.js';
import {
  cloneSnapshot,
  formatToolError,
  readOptionalInt,
  readOptionalStringArray,
  readRequiredString
} from './helpers.js';
import { requireOrInitSessionForPost } from './session-init.js';
import { ensureSessionHydratedByAgent } from './session-recovery.js';
import type { SwarmServiceContext } from './types.js';

/**
 * Returns the bound native `swarm_*` SandboxedTools for an agent.
 * - Coordinator (when `isSwarmMode` or owning an active swarm): all 6 tools.
 * - Spawned worker: the 4 worker-safe tools (`swarm_post_board`, `swarm_read_board`, `swarm_wait_board`, `swarm_status`).
 * - Non-swarm solo agent: empty array `[]`.
 */
export function buildSwarmTools(
  ctx: SwarmServiceContext,
  projectId: string,
  agentId: string,
  options?: { isSwarmMode?: boolean; initialGoal?: string }
): SandboxedTool[] {
  const existing = ensureSessionHydratedByAgent(ctx, agentId);
  const isWorker =
    existing !== undefined &&
    existing.projectId === projectId &&
    existing.coordinatorAgentId !== agentId;
  const isActiveCoordinator =
    existing !== undefined &&
    existing.projectId === projectId &&
    existing.coordinatorAgentId === agentId &&
    existing.status === 'active';

  if (!isWorker && !isActiveCoordinator && !options?.isSwarmMode) {
    return [];
  }

  const verifyScope = (toolCtx: ToolExecutionContext): ToolExecutionResult | undefined => {
    if (toolCtx.projectId !== projectId) {
      return {
        ok: false,
        output: `CrossProjectIsolationError: Execution context project "${toolCtx.projectId}" does not match bound swarm scope "${projectId}".`
      };
    }
    if (toolCtx.agentId !== agentId) {
      return {
        ok: false,
        output: `ValidationError: Execution context agent "${toolCtx.agentId}" does not match bound swarm scope "${agentId}".`
      };
    }
    return undefined;
  };

  const swarmPostBoardTool: SandboxedTool = {
    definition: {
      name: 'swarm_post_board',
      description:
        'Post a message to the shared Swarm board (#seq). Mention @<worker>, @coordinator, or @all to immediately wake sleeping teammates.',
      inputSchema: {
        type: 'object',
        properties: {
          content: { type: 'string', description: 'Message body to post on the Swarm board.' },
          mentions: {
            type: 'array',
            items: { type: 'string' },
            description:
              'Optional explicit list of roster names (e.g. ["coordinator", "researcher", "all"]) to wake.'
          }
        },
        required: ['content'],
        additionalProperties: false
      },
      defaultPermission: 'auto_allow',
      readOnly: false
    },
    execute: async (args, toolCtx) => {
      const scopeErr = verifyScope(toolCtx);
      if (scopeErr) return scopeErr;
      try {
        const content = readRequiredString(args, 'content');
        const mentions = readOptionalStringArray(args, 'mentions');
        const session = await requireOrInitSessionForPost(
          ctx,
          projectId,
          agentId,
          options?.initialGoal
        );
        if (session.status === 'stopped') {
          return {
            ok: false,
            output: `Swarm "${session.swarmId}" has been stopped and cannot accept new board posts.`
          };
        }
        const result = await postBoardMessage(ctx, session, agentId, content, mentions);
        return { ok: true, output: JSON.stringify(result, null, 2) };
      } catch (err) {
        return formatToolError(err);
      }
    }
  };

  const swarmReadBoardTool: SandboxedTool = {
    definition: {
      name: 'swarm_read_board',
      description:
        'Read messages from the shared Swarm board in chronological order (#seq). Pass sinceSeq to fetch only newer entries.',
      inputSchema: {
        type: 'object',
        properties: {
          sinceSeq: {
            type: 'integer',
            minimum: 0,
            description: 'Return entries strictly after this sequence number (default: 0).'
          },
          limit: {
            type: 'integer',
            minimum: 1,
            maximum: 100,
            description: 'Maximum number of entries to return (default: 30).'
          }
        },
        additionalProperties: false
      },
      defaultPermission: 'auto_allow',
      readOnly: true
    },
    execute: async (args, toolCtx) => {
      const scopeErr = verifyScope(toolCtx);
      if (scopeErr) return scopeErr;
      try {
        const sinceSeq = Math.max(0, readOptionalInt(args, 'sinceSeq') ?? 0);
        const limit = Math.min(100, Math.max(1, readOptionalInt(args, 'limit') ?? 30));
        const session = ensureSessionHydratedByAgent(ctx, agentId);
        if (!session || session.projectId !== projectId) {
          return {
            ok: true,
            output: JSON.stringify({ active: false, latestSeq: 0, entries: [] }, null, 2)
          };
        }
        return {
          ok: true,
          output: JSON.stringify(readBoardEntries(session, sinceSeq, limit), null, 2)
        };
      } catch (err) {
        return formatToolError(err);
      }
    }
  };

  const swarmWaitBoardTool: SandboxedTool = {
    definition: {
      name: 'swarm_wait_board',
      description:
        'Park and sleep at zero token cost until a matching Swarm board message arrives after sinceSeq. If unseen matching messages already exist, returns them immediately; otherwise registers a reactive wakeup and you should end your turn.',
      inputSchema: {
        type: 'object',
        properties: {
          sinceSeq: {
            type: 'integer',
            minimum: 0,
            description: 'Highest board sequence number you have already read.'
          },
          mentionsOnly: {
            type: 'boolean',
            description:
              'When true (default), wake only on @<your-name> or @all; when false, wake on any peer post.'
          }
        },
        required: ['sinceSeq'],
        additionalProperties: false
      },
      defaultPermission: 'auto_allow',
      readOnly: true
    },
    execute: async (args, toolCtx) => {
      const scopeErr = verifyScope(toolCtx);
      if (scopeErr) return scopeErr;
      try {
        const sinceSeq = readOptionalInt(args, 'sinceSeq');
        if (sinceSeq === undefined || sinceSeq < 0) {
          throw new TypeError('Argument "sinceSeq" must be a non-negative integer.');
        }
        const mentionsOnly = typeof args['mentionsOnly'] === 'boolean' ? args['mentionsOnly'] : true;
        const session = ensureSessionHydratedByAgent(ctx, agentId);
        if (!session || session.projectId !== projectId) {
          return {
            ok: false,
            output:
              'No active Swarm session found for this agent. Spawn workers first before waiting.'
          };
        }
        const outcome = registerBoardWaiter(ctx, session, agentId, sinceSeq, mentionsOnly);
        return { ok: true, output: JSON.stringify(outcome, null, 2) };
      } catch (err) {
        return formatToolError(err);
      }
    }
  };

  const swarmStatusTool: SandboxedTool = {
    definition: {
      name: 'swarm_status',
      description:
        'Inspect the live Swarm roster, worker states, model assignments, token usage, and recent board sequence.',
      inputSchema: {
        type: 'object',
        properties: {},
        additionalProperties: false
      },
      defaultPermission: 'auto_allow',
      readOnly: true
    },
    execute: async (_args, toolCtx) => {
      const scopeErr = verifyScope(toolCtx);
      if (scopeErr) return scopeErr;
      const session = ensureSessionHydratedByAgent(ctx, agentId);
      if (!session || session.projectId !== projectId) {
        return {
          ok: true,
          output: JSON.stringify(
            {
              active: false,
              maxWorkers: ctx.resolveMaxWorkers(),
              message: 'No Swarm session initialized yet. Call swarm_spawn_worker to start.'
            },
            null,
            2
          )
        };
      }
      return { ok: true, output: JSON.stringify(cloneSnapshot(session), null, 2) };
    }
  };

  if (isWorker) {
    return [swarmPostBoardTool, swarmReadBoardTool, swarmWaitBoardTool, swarmStatusTool];
  }

  const { swarmSpawnWorkerTool, swarmRetireWorkerTool } = buildCoordinatorOnlyTools({
    ctx,
    projectId,
    agentId,
    initialGoal: options?.initialGoal,
    verifyScope
  });

  return [
    swarmSpawnWorkerTool,
    swarmPostBoardTool,
    swarmReadBoardTool,
    swarmWaitBoardTool,
    swarmStatusTool,
    swarmRetireWorkerTool
  ];
}
