import type {
  EventEnvelope,
  InferenceRequest,
  ModelProfile,
  ModelProviderAdapter,
  ProviderStreamChunk,
  SandboxedTool,
  SessionGoalAnchor,
  Tier0AnchorStore,
  ToolExecutionResult,
  TraceRecorder
} from '@consumagent/protocol';
import type { RuntimeKernelDependencies } from '@consumagent/core';

export const DEFAULT_MOCK_MODEL: ModelProfile = {
  id: 'consumagent-mock-reasoner',
  displayName: 'ConsumAgent Offline Mock Reasoner',
  provider: 'anthropic',
  dialect: 'anthropic-messages',
  maxContextWindow: 1_000_000,
  effectiveContextLimit: 512_000,
  maxOutputTokens: 16_384,
  capabilities: {
    tools: true,
    thinking: true,
    vision: false,
    promptCaching: true
  }
};

export interface MockRuntimeBundle {
  deps: RuntimeKernelDependencies;
  model: ModelProfile;
  recordedEvents: EventEnvelope[];
}

class OfflineMockProvider implements ModelProviderAdapter {
  readonly family: ModelProfile['provider'] = 'anthropic';
  private turnCount = 0;

  constructor(private readonly workspaceRoot: string) {}

  async *streamInference(request: InferenceRequest): AsyncIterable<ProviderStreamChunk> {
    this.turnCount += 1;
    const currentTurn = this.turnCount;

    yield {
      type: 'request_snapshot',
      url: 'mock://consumagent/v1/messages',
      headers: { 'x-consumagent-mode': 'offline-mock' },
      body: {
        model: request.model.id,
        messageCount: request.messages.length,
        toolCount: request.tools.length
      }
    };

    if (currentTurn === 1) {
      yield {
        type: 'thinking_delta',
        delta: 'Step 1: Inspect workspace layout and package manifest in parallel (both read-only).',
        providerOpaqueMeta: {
          signature: 'mock_sig_turn_1'
        }
      };
      yield {
        type: 'text_delta',
        delta: 'Inspecting workspace files and manifest in parallel...'
      };
      yield {
        type: 'tool_call_start',
        index: 0,
        callId: 'mock_call_list_1',
        toolName: 'mock_list_files'
      };
      yield {
        type: 'tool_call_args_delta',
        index: 0,
        argsDelta: '{"dir":'
      };
      yield {
        type: 'tool_call_args_delta',
        index: 0,
        argsDelta: '"."}'
      };
      yield { type: 'tool_call_end', index: 0 };

      yield {
        type: 'tool_call_start',
        index: 1,
        callId: 'mock_call_manifest_2',
        toolName: 'mock_read_manifest'
      };
      yield {
        type: 'tool_call_args_delta',
        index: 1,
        argsDelta: '{"path":"package.json"}'
      };
      yield { type: 'tool_call_end', index: 1 };

      yield {
        type: 'usage',
        usage: {
          inputTokens: 320,
          cacheReadTokens: 0,
          cacheWriteTokens: 180,
          outputTokens: 75,
          reasoningTokens: 28
        }
      };
      yield { type: 'done', stopReason: 'tool_calls' };
      return;
    }

    if (currentTurn === 2) {
      yield {
        type: 'thinking_delta',
        delta: 'Step 2: Generate a mock inspection summary artifact via ask_user mutating tool.',
        providerOpaqueMeta: {
          signature: 'mock_sig_turn_2'
        }
      };
      yield {
        type: 'text_delta',
        delta: 'Recording inspection summary...'
      };
      yield {
        type: 'tool_call_start',
        index: 0,
        callId: 'mock_call_write_3',
        toolName: 'mock_write_summary'
      };
      yield {
        type: 'tool_call_args_delta',
        index: 0,
        argsDelta: JSON.stringify({
          target: 'summary.md',
          workspace: this.workspaceRoot
        })
      };
      yield { type: 'tool_call_end', index: 0 };

      yield {
        type: 'usage',
        usage: {
          inputTokens: 480,
          cacheReadTokens: 290,
          cacheWriteTokens: 0,
          outputTokens: 64,
          reasoningTokens: 22
        }
      };
      yield { type: 'done', stopReason: 'tool_calls' };
      return;
    }

    const firstUserMsg = request.messages[0];
    const firstBlock = firstUserMsg?.blocks[0];
    const promptExcerpt =
      firstBlock?.type === 'text' ? firstBlock.text.slice(0, 120) : 'offline demo task';

    yield {
      type: 'text_delta',
      delta: `Offline mock run completed for workspace "${this.workspaceRoot}". `
    };
    yield {
      type: 'text_delta',
      delta: `Verified parallel read-only inspection, serial write approval, and multi-turn token calibration for prompt: "${promptExcerpt}".`
    };
    yield {
      type: 'usage',
      usage: {
        inputTokens: 590,
        cacheReadTokens: 430,
        cacheWriteTokens: 0,
        outputTokens: 52
      }
    };
    yield { type: 'done', stopReason: 'end_turn' };
  }
}

function createMockTools(): SandboxedTool[] {
  const listFilesTool: SandboxedTool = {
    definition: {
      name: 'mock_list_files',
      description: 'Lists mock workspace entries (read-only).',
      inputSchema: {
        type: 'object',
        properties: { dir: { type: 'string' } },
        required: ['dir']
      },
      defaultPermission: 'auto_allow',
      readOnly: true
    },
    async execute(args, ctx): Promise<ToolExecutionResult> {
      const dir = String(args['dir'] ?? '.');
      return {
        ok: true,
        output: `[mock] ${ctx.workspaceRoot}/${dir}: packages/protocol, packages/core, packages/cli`
      };
    }
  };

  const readManifestTool: SandboxedTool = {
    definition: {
      name: 'mock_read_manifest',
      description: 'Reads mock project manifest metadata (read-only).',
      inputSchema: {
        type: 'object',
        properties: { path: { type: 'string' } },
        required: ['path']
      },
      defaultPermission: 'auto_allow',
      readOnly: true
    },
    async execute(args): Promise<ToolExecutionResult> {
      const target = String(args['path'] ?? 'package.json');
      return {
        ok: true,
        output: `[mock] ${target}: { "name": "consumagent-monorepo", "type": "module", "node": ">=22" }`
      };
    }
  };

  const writeSummaryTool: SandboxedTool = {
    definition: {
      name: 'mock_write_summary',
      description: 'Simulates a mutating write requiring user approval.',
      inputSchema: {
        type: 'object',
        properties: {
          target: { type: 'string' },
          workspace: { type: 'string' }
        },
        required: ['target']
      },
      defaultPermission: 'ask_user',
      readOnly: false
    },
    async execute(args): Promise<ToolExecutionResult> {
      const target = String(args['target'] ?? 'summary.md');
      return {
        ok: true,
        output: `[mock] Simulated write to ${target} (zero local disk side effects).`
      };
    }
  };

  return [listFilesTool, readManifestTool, writeSummaryTool];
}

/**
 * Factory creating fully in-memory offline mock dependencies implementing `@consumagent/protocol`
 * contracts for `--mock` end-to-end CLI demonstrations without disk or network side effects.
 */
export function createMockRuntimeDependencies(options?: {
  modelId?: string;
  workspaceRoot?: string;
}): MockRuntimeBundle {
  const workspaceRoot = options?.workspaceRoot ?? '/workspace/mock';
  const model: ModelProfile = options?.modelId
    ? { ...DEFAULT_MOCK_MODEL, id: options.modelId }
    : { ...DEFAULT_MOCK_MODEL };

  const recordedEvents: EventEnvelope[] = [];
  const goals = new Map<string, SessionGoalAnchor>();

  const trace: TraceRecorder = {
    async appendEvent(envelope: EventEnvelope): Promise<void> {
      recordedEvents.push(envelope);
    },
    async appendRawRecord(): Promise<void> {
      // Captured silently in offline mock mode
    }
  };

  const anchors: Tier0AnchorStore = {
    async loadGoalAnchor(projectId: string, sessionId: string): Promise<SessionGoalAnchor | undefined> {
      return goals.get(`${projectId}:${sessionId}`);
    },
    async saveGoalAnchor(projectId: string, anchor: SessionGoalAnchor): Promise<void> {
      goals.set(`${projectId}:${anchor.sessionId}`, anchor);
    },
    async loadProjectRules(): Promise<string> {
      return 'Zero local build artifacts; respect 3-layer core boundaries.';
    }
  };

  return {
    deps: {
      provider: new OfflineMockProvider(workspaceRoot),
      tools: createMockTools(),
      trace,
      anchors
    },
    model,
    recordedEvents
  };
}
