import { describe, expect, it } from 'vitest';
import {
  clampSwarmMaxWorkers,
  compareCloudLwwTimestamps,
  computeDefaultEffectiveContextLimit,
  computeRrfScore,
  computeTriggerThreshold,
  createEventEnvelope,
  DEFAULT_EXECUTION_PERMISSION_POLICY,
  DEFAULT_GENERAL_USER_PREFERENCES,
  DEFAULT_REASONING_EFFORTS,
  DEFAULT_SWARM_MAX_WORKERS,
  inferProviderAccountId,
  isAcpEngineType,
  isExternalEngineType,
  isValidAgentEngineType,
  MAX_SWARM_MAX_WORKERS,
  MIN_SWARM_MAX_WORKERS,
  normalizeExecutionPermissionMode,
  normalizeReasoningEffort,
  resolveAllowedClearanceTiers,
  resolveModelThinkingSupport,
  validateSweetSpotConfig,
  ALL_CLOUD_SYNC_DOMAINS,
  ALL_CLOUD_SYNC_EVENT_TYPES,
  ALL_CLOUD_SYNC_ITEM_KINDS,
  type AcpAgentDescriptor,
  type AcpMcpServerSpec,
  type AcpSessionConfigOption,
  type AcpSessionHandleState,
  type AcpSessionLoadParams,
  type AcpSessionLoadResult,
  type AcpSessionSetConfigOptionParams,
  type AcpSessionSetModeParams,
  type AcpSessionSetModelParams,
  type AcpSessionUpdate,
  type AgentEngineType,
  type AgentInstanceSummary,
  type AgentPlanSnapshot,
  type AgentUpdateConfigRpcParams,
  type AnchoredStateCard,
  type CanonicalMessage,
  type ChatFileAttachment,
  type CloudConnectionStatus,
  type CloudRelayFrame,
  type ContextProjectionTelemetry,
  type CrossEngineContextHandoff,
  type E2eeEncryptedEnvelope,
  type GeneralUserPreferences,
  type McpListServersRpcResult,
  type MemoryUpdateRpcParams,
  type MemoryUpdateRpcResult,
  type ModelProfile,
  type ModelUpdateConfigRpcParams,
  type PersistedChatItem,
  type PersistedHandoffSummary,
  type ProviderFetchedModelItem,
  type ProviderModelConfigItem,
  type ProviderType,
  type SessionAnswerChoiceRpcParams,
  type SessionCompactRpcParams,
  type SessionCompactRpcResult,
  type SessionGetHistoryRpcResult,
  type SessionRewindToMessageRpcParams,
  type SessionRewindToMessageRpcResult,
  type SessionSearchMessagesRpcParams,
  type SessionSearchMessagesRpcResult,
  type SessionSendRpcParams,
  type SessionSideChatRpcParams,
  type SessionSideChatRpcResult,
  type SkillsImportExternalRpcParams,
  type SkillsImportExternalRpcResult,
  type SkillsListRpcResult,
  type SkillsUpsertRpcParams,
  type SwarmSessionSnapshot,
  type SyncedConversationMessagePayload,
  type SyncedConversationMetaPayload,
  type ThinkingMetadataSource,
  type UiOpenUrlAction,
  type UpdateChannel,
  type UserChoiceAnswer,
  type UserChoiceRequest,
  type WorkspaceGitCommitRpcParams,
  type WorkspaceGitCommitRpcResult,
  type WorkspaceGitDiffRpcResult,
  type WorkspaceGitDiscardRpcParams,
  type WorkspaceGitDiscardRpcResult,
  type WorkspaceGitGenerateCommitMessageRpcParams,
  type WorkspaceGitGenerateCommitMessageRpcResult,
  type WorkspaceListTreeRpcResult,
  type WorkspaceReadFileRpcResult,
  type WorkspaceRunCommandRpcResult
} from './index.js';

const sampleModel: ModelProfile = {
  id: 'deepseek-reasoner',
  displayName: 'DeepSeek Reasoner',
  provider: 'openai-compat',
  dialect: 'deepseek-reasoning',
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

describe('@fugue/protocol core invariants', () => {
  it('computes exact sweet-spot TriggerThreshold without arbitrary percentage discounts', () => {
    validateSweetSpotConfig(sampleModel);
    expect(computeTriggerThreshold(sampleModel)).toBe(512_000 - 16_384);
  });

  it('rejects effectiveContextLimit exceeding physical maxContextWindow', () => {
    expect(() =>
      validateSweetSpotConfig({
        ...sampleModel,
        effectiveContextLimit: 1_200_000
      })
    ).toThrow(RangeError);
  });

  it('computes sane default effectiveContextLimit across 128K / 200K / 256K / 512K / 1M+ windows', () => {
    expect(computeDefaultEffectiveContextLimit(32_768, 8_192)).toBe(32_768);
    expect(computeDefaultEffectiveContextLimit(128_000, 8_192)).toBe(128_000);
    expect(computeDefaultEffectiveContextLimit(131_072, 8_192)).toBe(131_072);
    expect(computeDefaultEffectiveContextLimit(200_000, 16_384)).toBe(180_000);
    expect(computeDefaultEffectiveContextLimit(256_000, 16_384)).toBe(230_000);
    expect(computeDefaultEffectiveContextLimit(512_000, 16_384)).toBe(384_000);
    expect(computeDefaultEffectiveContextLimit(1_000_000, 32_768)).toBe(512_000);
    expect(computeDefaultEffectiveContextLimit(1_048_576, 393_216)).toBe(512_000);
    expect(computeDefaultEffectiveContextLimit(2_000_000, 65_536)).toBe(512_000);

    // Every computed default must satisfy validateSweetSpotConfig
    for (const [window, maxOut] of [
      [8_192, 4_096],
      [128_000, 8_192],
      [200_000, 16_384],
      [512_000, 16_384],
      [1_048_576, 393_216]
    ] as const) {
      const effectiveContextLimit = computeDefaultEffectiveContextLimit(window, maxOut);
      expect(() =>
        validateSweetSpotConfig({
          ...sampleModel,
          maxContextWindow: window,
          effectiveContextLimit,
          maxOutputTokens: maxOut
        })
      ).not.toThrow();
    }
  });

  it('infers isolated logical provider account IDs across vendors and legacy aliases', () => {
    expect(inferProviderAccountId({ provider: 'anthropic' })).toBe('anthropic');
    expect(inferProviderAccountId({ provider: 'gemini' })).toBe('gemini');
    expect(
      inferProviderAccountId({ provider: 'openai-compat', providerId: 'deepseek' })
    ).toBe('deepseek');
    expect(
      inferProviderAccountId({
        provider: 'openai-compat',
        providerId: 'openai-compat',
        baseUrl: 'https://api.deepseek.com/v1'
      })
    ).toBe('deepseek');
    expect(
      inferProviderAccountId({
        provider: 'openai-compat',
        dialect: 'deepseek-reasoning',
        modelId: 'deepseek-flash'
      })
    ).toBe('deepseek');
    expect(
      inferProviderAccountId({
        provider: 'openai-compat',
        baseUrl: 'http://127.0.0.1:11434/v1'
      })
    ).toBe('custom');
    expect(
      inferProviderAccountId({
        provider: 'openai-compat',
        baseUrl: 'https://api.openai.com/v1',
        modelId: 'gpt-4.1'
      })
    ).toBe('openai');
  });

  it('normalizes canonical and legacy reasoning effort values safely', () => {
    expect(normalizeReasoningEffort('default')).toBe('default');
    expect(normalizeReasoningEffort('auto')).toBe('default');
    expect(normalizeReasoningEffort(' HIGH ')).toBe('high');
    expect(normalizeReasoningEffort('none')).toBe('none');
    expect(normalizeReasoningEffort('minimal')).toBe('minimal');
    expect(normalizeReasoningEffort('xhigh')).toBe('xhigh');
    expect(normalizeReasoningEffort('max')).toBe('max');
    expect(normalizeReasoningEffort('turbo')).toBeUndefined();
    expect(normalizeReasoningEffort(undefined)).toBeUndefined();
  });

  it('resolves model thinking support across none, always_on, and effort_levels modes', () => {
    expect(resolveModelThinkingSupport(undefined)).toEqual({ mode: 'none', efforts: [] });
    expect(
      resolveModelThinkingSupport({ thinking: false, thinkingSupport: 'none' })
    ).toEqual({ mode: 'none', efforts: [] });
    expect(
      resolveModelThinkingSupport({ thinking: true, thinkingSupport: 'always_on' })
    ).toEqual({ mode: 'always_on', efforts: [] });
    expect(
      resolveModelThinkingSupport({
        thinking: true,
        thinkingSupport: 'effort_levels',
        supportedReasoningEfforts: ['none', 'low', 'high', 'max'],
        defaultReasoningEffort: 'high'
      })
    ).toEqual({
      mode: 'effort_levels',
      efforts: ['none', 'low', 'high', 'max'],
      defaultEffort: 'high'
    });
    expect(resolveModelThinkingSupport({ thinking: true })).toEqual({
      mode: 'effort_levels',
      efforts: DEFAULT_REASONING_EFFORTS
    });
  });

  it('ranks dual lexical+vector hits strictly higher than single-channel hits via RRF', () => {
    const dualHit = computeRrfScore({ lexicalRank: 2, vectorRank: 3 });
    const lexicalOnly = computeRrfScore({ lexicalRank: 1 });
    const vectorOnly = computeRrfScore({ vectorRank: 1 });

    expect(dualHit).toBeGreaterThan(lexicalOnly);
    expect(dualHit).toBeGreaterThan(vectorOnly);
  });

  it('builds scoped multi-dimensional EventEnvelopes including message.user and tool.approval_resolved', () => {
    const env = createEventEnvelope({
      projectId: 'proj_alpha',
      agentId: 'agent_lead',
      groupId: 'grp_revamp',
      runId: 'run_001',
      seq: 7,
      timestamp: 1_700_000_000_000,
      payload: {
        type: 'run.started',
        modelId: sampleModel.id,
        workspaceRoot: '/workspace/alpha'
      }
    });

    expect(env.projectId).toBe('proj_alpha');
    expect(env.agentId).toBe('agent_lead');
    expect(env.groupId).toBe('grp_revamp');
    expect(env.seq).toBe(7);
    expect(env.payload.type).toBe('run.started');

    const userEnv = createEventEnvelope({
      projectId: 'proj_alpha',
      agentId: 'agent_lead',
      runId: 'run_001',
      seq: 8,
      payload: {
        type: 'message.user',
        turn: 1,
        messageId: 'msg_u1',
        text: 'Hello',
        source: 'user'
      }
    });
    expect(userEnv.payload.type).toBe('message.user');

    const resolvedEnv = createEventEnvelope({
      projectId: 'proj_alpha',
      agentId: 'agent_lead',
      runId: 'run_001',
      seq: 9,
      payload: {
        type: 'tool.approval_resolved',
        callId: 'call_1',
        toolName: 'run_shell',
        approved: true
      }
    });
    expect(resolvedEnv.payload.type).toBe('tool.approval_resolved');
  });

  it('resolves KB clearance tiers strictly by model trust domain', () => {
    expect(resolveAllowedClearanceTiers('private_local')).toEqual([
      'public',
      'internal',
      'confidential'
    ]);
    expect(resolveAllowedClearanceTiers('enterprise_lan')).toEqual([
      'public',
      'internal',
      'confidential'
    ]);
    expect(resolveAllowedClearanceTiers('public_cloud')).toEqual(['public', 'internal']);
    expect(resolveAllowedClearanceTiers('external_bridge')).toEqual(['public', 'internal']);
  });

  it('normalizes execution permission modes and exports safe defaults + PersistedToolStep contract', () => {
    expect(DEFAULT_EXECUTION_PERMISSION_POLICY.mode).toBe('auto');
    expect(DEFAULT_EXECUTION_PERMISSION_POLICY.workspaceWritePolicy).toBe('auto');
    expect(DEFAULT_EXECUTION_PERMISSION_POLICY.allowSafeReadOnlyShell).toBe(true);
    expect(DEFAULT_EXECUTION_PERMISSION_POLICY.deniedCommandPatterns).toContain('rm -rf /');
    expect(DEFAULT_EXECUTION_PERMISSION_POLICY.deniedCommandPatterns).toContain('sudo ');

    expect(normalizeExecutionPermissionMode('auto')).toBe('auto');
    expect(normalizeExecutionPermissionMode(' ASK ')).toBe('ask');
    expect(normalizeExecutionPermissionMode('FULL_AUTO')).toBe('full_auto');
    expect(normalizeExecutionPermissionMode('yolo')).toBeUndefined();
    expect(normalizeExecutionPermissionMode(null)).toBeUndefined();

    const item: PersistedChatItem = {
      id: 'msg_1',
      projectId: 'proj_1',
      agentId: 'agent_1',
      runId: 'run_1',
      role: 'assistant',
      turn: 1,
      text: 'Explored repository.',
      toolSteps: [
        {
          callId: 'call_1',
          toolName: 'list_dir',
          args: { path: '.' },
          status: 'completed',
          ok: true,
          outputPreview: 'README.md',
          durationMs: 12,
          startedAt: 1000,
          finishedAt: 1012
        }
      ],
      createdAt: 1000
    };
    expect(item.toolSteps?.[0]?.toolName).toBe('list_dir');
  });

  it('exports v0.2.10 thinking provenance, general preferences, MCP config, workspace inspector, and side-chat contracts', () => {
    expect(DEFAULT_GENERAL_USER_PREFERENCES).toEqual({
      customInstructions: '',
      defaultExpandThinking: false,
      desktopNotifications: true
    });

    const source: ThinkingMetadataSource = 'remote';
    const fetched: ProviderFetchedModelItem = {
      id: 'gemini-2.5-pro',
      displayName: 'Gemini 2.5 Pro',
      provider: 'gemini',
      dialect: 'gemini-native',
      maxContextWindow: 1_048_576,
      effectiveContextLimit: 512_000,
      maxOutputTokens: 65_536,
      thinkingSupport: 'effort_levels',
      supportedReasoningEfforts: ['low', 'medium', 'high'],
      thinkingMetadataSource: source
    };
    const configured: ProviderModelConfigItem = {
      modelId: fetched.id,
      displayName: fetched.displayName,
      provider: fetched.provider,
      dialect: fetched.dialect,
      enabled: true,
      maxContextWindow: fetched.maxContextWindow,
      effectiveContextLimit: fetched.effectiveContextLimit,
      maxOutputTokens: fetched.maxOutputTokens,
      trustDomain: 'public_cloud',
      thinkingSupport: fetched.thinkingSupport,
      supportedReasoningEfforts: fetched.supportedReasoningEfforts,
      thinkingMetadataSource: 'catalog'
    };
    const updatePatch: ModelUpdateConfigRpcParams = {
      modelId: configured.modelId,
      thinkingMetadataSource: 'manual'
    };
    expect([fetched.thinkingMetadataSource, configured.thinkingMetadataSource, updatePatch.thinkingMetadataSource]).toEqual([
      'remote',
      'catalog',
      'manual'
    ]);

    const mcpList: McpListServersRpcResult = {
      servers: [
        {
          id: 'mcp_fs',
          name: 'Local Docs',
          transport: 'stdio',
          enabled: true,
          command: 'npx',
          args: ['-y', '@example/mcp-docs']
        }
      ],
      statuses: [
        {
          id: 'mcp_fs',
          connected: true,
          toolCount: 2,
          toolNames: ['docs_search', 'docs_read']
        }
      ]
    };
    expect(mcpList.statuses[0]?.toolCount).toBe(2);

    const treeRes: WorkspaceListTreeRpcResult = {
      rootPath: '/workspace/demo',
      entries: [{ name: 'src', path: 'src', type: 'directory', children: [{ name: 'index.ts', path: 'src/index.ts', type: 'file', size: 42 }] }]
    };
    const fileRes: WorkspaceReadFileRpcResult = {
      path: 'src/index.ts',
      content: 'export const ok = true;\n',
      lineCount: 2,
      truncated: false,
      binary: false
    };
    const diffRes: WorkspaceGitDiffRpcResult = {
      isGitRepo: true,
      branch: 'main',
      files: [
        {
          path: 'src/index.ts',
          status: 'modified',
          staged: false,
          additions: 1,
          deletions: 0,
          diff: '+export const ok = true;'
        }
      ]
    };
    const cmdRes: WorkspaceRunCommandRpcResult = {
      cwd: '/workspace/demo',
      exitCode: 0,
      stdout: 'ok\n',
      stderr: '',
      durationMs: 14,
      timedOut: false
    };
    const sideParams: SessionSideChatRpcParams = {
      projectId: 'proj_1',
      parentAgentId: 'agent_1',
      prompt: 'Summarize the diff',
      history: [{ role: 'user', text: 'Hi' }]
    };
    const sideResult: SessionSideChatRpcResult = {
      text: 'Summary ready.',
      modelId: 'gemini-2.5-pro'
    };

    expect(treeRes.entries[0]?.children?.[0]?.path).toBe('src/index.ts');
    expect(fileRes.binary).toBe(false);
    expect(diffRes.files[0]?.status).toBe('modified');
    expect(cmdRes.exitCode).toBe(0);
    expect(sideParams.parentAgentId).toBe('agent_1');
    expect(sideResult.text).toBe('Summary ready.');
  });

  it('supports v0.2.11 cross-provider origin metadata, state-card coverage cues, and projection telemetry', () => {
    const providerType: ProviderType = 'gemini';
    const msg: CanonicalMessage = {
      id: 'msg_cross_1',
      role: 'assistant',
      turnIndex: 4,
      originProvider: providerType,
      originModelId: 'gemini-2.5-pro',
      blocks: [
        {
          type: 'thinking',
          thinking: 'Cross-provider reasoning block',
          originProvider: providerType,
          originModelId: 'gemini-2.5-pro',
          providerOpaqueMeta: { thoughtSignature: 'sig_abc' }
        },
        { type: 'text', text: 'Done.' }
      ],
      createdAt: 1000
    };
    const card: AnchoredStateCard = {
      compactionGeneration: 1,
      slot1_goalAndHardConstraintsRef: ['Ship v0.2.11'],
      slot2_architecturalConsensus: [],
      slot3_modifiedFilesLedger: [],
      slot4_ruledOutHypothesesAndFixes: [],
      slot5_keyUserDirectivesVerbatim: [],
      slot6_currentActiveFocus: 'Lossless projection',
      slot7_pendingNextSteps: [],
      coveredThroughTurn: 4,
      topicCue: 'Lossless projection'
    };
    const projection: ContextProjectionTelemetry = {
      canonicalMessageCount: 12,
      projectedMessageCount: 4,
      isCompactedProjection: true,
      coveredThroughTurn: 4
    };
    const reqEnv = createEventEnvelope({
      projectId: 'proj_1',
      agentId: 'agent_1',
      runId: 'run_1',
      seq: 1,
      payload: {
        type: 'turn.llm_request',
        turn: 5,
        estimatedInputTokens: 42_000,
        calibrationFactor: 1.0,
        cacheBreakpoints: [100],
        projection
      }
    });

    expect(msg.originProvider).toBe('gemini');
    expect(msg.originModelId).toBe('gemini-2.5-pro');
    expect(card.coveredThroughTurn).toBe(4);
    expect(card.topicCue).toBe('Lossless projection');
    expect(reqEnv.payload.type === 'turn.llm_request' && reqEnv.payload.projection?.isCompactedProjection).toBe(true);
  });

  it('supports v0.3.0 user-choice, ui.open_url, and native swarm snapshot contracts', () => {
    const choiceReq: UserChoiceRequest = {
      projectId: 'proj_1',
      agentId: 'agent_1',
      runId: 'run_1',
      callId: 'call_choice_1',
      question: 'Which platform should I open?',
      options: [
        { id: 'bilibili', label: 'Bilibili', description: '4K tutorials' },
        { id: 'youtube', label: 'YouTube' }
      ],
      allowMultiple: false,
      allowCustomInput: true
    };
    const choiceAns: UserChoiceAnswer = {
      selectedOptionIds: ['bilibili']
    };
    const answerRpc: SessionAnswerChoiceRpcParams = {
      ...choiceAns,
      projectId: choiceReq.projectId,
      agentId: choiceReq.agentId,
      runId: choiceReq.runId,
      callId: choiceReq.callId
    };
    const openUrlAction: UiOpenUrlAction = {
      url: 'https://example.com',
      target: 'external_browser',
      title: 'Example'
    };
    const swarm: SwarmSessionSnapshot = {
      swarmId: 'swarm_1',
      groupId: 'grp_1',
      projectId: 'proj_1',
      coordinatorAgentId: 'agent_coord',
      title: 'Feature Sprint',
      goal: 'Ship v0.3.0',
      status: 'active',
      maxWorkers: 5,
      workers: [
        {
          agentId: 'agent_w1',
          name: 'researcher',
          roleDirective: 'Gather evidence',
          modelId: 'gemini-2.5-pro',
          state: 'working',
          workspaceMode: 'inherit',
          tokensUsed: 1200,
          turnsCompleted: 1
        }
      ],
      boardMessages: [
        {
          seq: 1,
          authorName: 'coordinator',
          authorAgentId: 'agent_coord',
          content: '@researcher Audit APIs',
          mentions: ['researcher'],
          timestamp: 1000
        }
      ],
      createdAt: 1000,
      updatedAt: 1000
    };

    const choiceEnv = createEventEnvelope({
      projectId: 'proj_1',
      agentId: 'agent_1',
      runId: 'run_1',
      seq: 10,
      payload: {
        type: 'interaction.choice_requested',
        callId: choiceReq.callId,
        question: choiceReq.question,
        options: choiceReq.options,
        allowMultiple: false,
        allowCustomInput: true
      }
    });
    const urlEnv = createEventEnvelope({
      projectId: 'proj_1',
      agentId: 'agent_1',
      runId: 'run_1',
      seq: 11,
      payload: { type: 'ui.open_url', ...openUrlAction }
    });
    const swarmEnv = createEventEnvelope({
      projectId: 'proj_1',
      agentId: 'agent_coord',
      runId: 'run_1',
      seq: 12,
      payload: { type: 'swarm.updated', swarm }
    });

    expect(answerRpc.selectedOptionIds).toEqual(['bilibili']);
    expect(choiceEnv.payload.type).toBe('interaction.choice_requested');
    expect(urlEnv.payload.type).toBe('ui.open_url');
    expect(swarmEnv.payload.type).toBe('swarm.updated');
    expect(MIN_SWARM_MAX_WORKERS).toBe(3);
    expect(DEFAULT_SWARM_MAX_WORKERS).toBe(5);
    expect(MAX_SWARM_MAX_WORKERS).toBe(8);
    expect(clampSwarmMaxWorkers(1)).toBe(3);
    expect(clampSwarmMaxWorkers(6.4)).toBe(6);
    expect(clampSwarmMaxWorkers(19)).toBe(8);
    expect(clampSwarmMaxWorkers(undefined)).toBe(5);
  });

  it('supports v0.6.0 Full Canopy protocol contracts (updateChannel, archive, fileAttachments, checkpoints, plans, search, compact, git, skills/memory)', () => {
    const channel: UpdateChannel = 'beta';
    const prefs: GeneralUserPreferences = {
      ...DEFAULT_GENERAL_USER_PREFERENCES,
      updateChannel: channel
    };
    const archivedAgent: AgentInstanceSummary = {
      agentId: 'agent_arch',
      projectId: 'proj_1',
      displayName: 'Old Thread',
      engineType: 'native',
      modelId: 'deepseek-reasoner',
      isolationMode: 'shared_tree',
      archivedAt: 1_700_000_000_000,
      lifecycleState: 'WAITING',
      createdAt: 1_699_000_000_000
    };
    const updateCfg: AgentUpdateConfigRpcParams = {
      agentId: archivedAgent.agentId,
      archived: true
    };
    const fileAttachment: ChatFileAttachment = {
      id: 'att_1',
      fileName: 'spec.pdf',
      mimeType: 'application/pdf',
      format: 'pdf',
      textContent: 'Architecture Spec Section 1',
      sizeBytes: 4096,
      truncated: false
    };
    const sendParams: SessionSendRpcParams = {
      projectId: 'proj_1',
      agentId: 'agent_1',
      prompt: 'Review this spec',
      fileAttachments: [fileAttachment]
    };
    const persistedItem: PersistedChatItem = {
      id: 'u1',
      projectId: 'proj_1',
      agentId: 'agent_1',
      runId: 'run_1',
      role: 'user',
      turn: 1,
      text: 'Review this spec',
      fileAttachments: [fileAttachment],
      hasCheckpoint: true,
      createdAt: 1_700_000_000_100
    };
    const plan: AgentPlanSnapshot = {
      agentId: 'agent_1',
      title: 'v0.6.0 Rollout',
      steps: [
        { id: 's1', title: 'Extend protocol', status: 'completed' },
        { id: 's2', title: 'Implement tools', status: 'in_progress' }
      ],
      awaitingApproval: true,
      updatedAt: 1_700_000_000_200
    };
    const planEvent = createEventEnvelope({
      projectId: 'proj_1',
      agentId: 'agent_1',
      runId: 'run_1',
      seq: 20,
      payload: { type: 'plan.updated', plan }
    });
    const userMsgEvent = createEventEnvelope({
      projectId: 'proj_1',
      agentId: 'agent_1',
      runId: 'run_1',
      seq: 21,
      payload: {
        type: 'message.user',
        turn: 1,
        messageId: 'u1',
        text: 'Review this spec',
        fileAttachments: [fileAttachment]
      }
    });
    const history: SessionGetHistoryRpcResult = {
      projectId: 'proj_1',
      agentId: 'agent_1',
      latestSeq: 21,
      messages: [persistedItem],
      inspectorTurns: [],
      pendingApprovals: [],
      activePlan: plan
    };
    const rewindParams: SessionRewindToMessageRpcParams = {
      agentId: 'agent_1',
      messageId: 'u1',
      restoreFiles: true
    };
    const rewindResult: SessionRewindToMessageRpcResult = {
      agentId: 'agent_1',
      projectId: 'proj_1',
      removedCount: 2,
      rewoundText: 'Review this spec',
      remainingMessages: [],
      filesRestored: true,
      restoredFileCount: 3
    };
    const compactParams: SessionCompactRpcParams = {
      projectId: 'proj_1',
      agentId: 'agent_1',
      focus: 'Keep API contracts'
    };
    const compactResult: SessionCompactRpcResult = {
      ok: true,
      compacted: true,
      beforeTokens: 12000,
      afterTokens: 3200
    };
    const searchParams: SessionSearchMessagesRpcParams = {
      query: 'Architecture Spec',
      includeArchived: true,
      limit: 20
    };
    const searchResult: SessionSearchMessagesRpcResult = {
      hits: [
        {
          messageId: 'u1',
          projectId: 'proj_1',
          projectName: 'Fugue',
          agentId: 'agent_1',
          agentName: 'Lead',
          role: 'user',
          snippet: 'Architecture Spec Section 1',
          createdAt: 1_700_000_000_100
        }
      ]
    };
    const gitDiscardParams: WorkspaceGitDiscardRpcParams = {
      projectId: 'proj_1',
      filePath: 'src/app.ts'
    };
    const gitDiscardResult: WorkspaceGitDiscardRpcResult = {
      ok: true,
      discardedPaths: ['src/app.ts']
    };
    const gitCommitParams: WorkspaceGitCommitRpcParams = {
      projectId: 'proj_1',
      message: 'feat: v0.6.0'
    };
    const gitCommitResult: WorkspaceGitCommitRpcResult = {
      ok: true,
      commitHash: 'abc1234',
      branch: 'main'
    };
    const gitGenParams: WorkspaceGitGenerateCommitMessageRpcParams = {
      projectId: 'proj_1'
    };
    const gitGenResult: WorkspaceGitGenerateCommitMessageRpcResult = {
      message: 'feat: add interactive git commit bar',
      source: 'llm'
    };
    const skillsList: SkillsListRpcResult = {
      skills: [
        {
          id: 'global:flat-ui',
          slug: 'flat-ui',
          name: 'Flat UI',
          description: 'Avoid nested cards',
          scope: 'global',
          enabled: true,
          source: 'native',
          filePath: '/home/user/.fugue/skills/flat-ui/SKILL.md',
          updatedAt: 1_700_000_000_300
        }
      ],
      globalMemory: '- Keep UI flat.'
    };
    const skillUpsert: SkillsUpsertRpcParams = {
      name: 'Flat UI',
      scope: 'global',
      content: '# Flat UI\nKeep UI flat.'
    };
    const importParams: SkillsImportExternalRpcParams = {
      sources: ['antigravity', 'claude', 'codex', 'cursor'],
      importSkills: true,
      importRules: true,
      importMcp: true
    };
    const importResult: SkillsImportExternalRpcResult = {
      ok: true,
      importedSkills: 2,
      importedRules: 1,
      importedMcpServers: 1,
      skippedCount: 0,
      items: [{ source: 'claude', kind: 'skill', name: 'tdd', status: 'imported' }]
    };
    const memParams: MemoryUpdateRpcParams = {
      scope: 'project',
      projectId: 'proj_1',
      appendRule: 'Never run local builds on macOS.'
    };
    const memResult: MemoryUpdateRpcResult = {
      ok: true,
      scope: 'project',
      projectId: 'proj_1',
      content: '- Never run local builds on macOS.\n',
      filePath: '/workspace/MEMORY.md'
    };

    expect(prefs.updateChannel).toBe('beta');
    expect(updateCfg.archived).toBe(true);
    expect(sendParams.fileAttachments?.[0]?.format).toBe('pdf');
    expect(planEvent.payload.type).toBe('plan.updated');
    expect(userMsgEvent.payload.type).toBe('message.user');
    expect(history.activePlan?.steps).toHaveLength(2);
    expect(rewindParams.restoreFiles).toBe(true);
    expect(rewindResult.restoredFileCount).toBe(3);
    expect(compactParams.focus).toBe('Keep API contracts');
    expect(compactResult.compacted).toBe(true);
    expect(searchParams.includeArchived).toBe(true);
    expect(searchResult.hits).toHaveLength(1);
    expect(gitDiscardParams.filePath).toBe('src/app.ts');
    expect(gitDiscardResult.discardedPaths).toEqual(['src/app.ts']);
    expect(gitCommitParams.message).toBe('feat: v0.6.0');
    expect(gitCommitResult.commitHash).toBe('abc1234');
    expect(gitGenParams.projectId).toBe('proj_1');
    expect(gitGenResult.source).toBe('llm');
    expect(skillsList.skills[0]?.scope).toBe('global');
    expect(skillUpsert.scope).toBe('global');
    expect(importParams.sources).toHaveLength(4);
    expect(importResult.importedSkills).toBe(2);
    expect(memParams.scope).toBe('project');
    expect(memResult.ok).toBe(true);
  });

  it('supports v0.7.0 Universal ACP engine types, descriptors, E2EE envelopes, and Cloud Relay frames', () => {
    const engines: AgentEngineType[] = [
      'native',
      'bridge:opencode',
      'bridge:codex',
      'acp:claude-code',
      'acp:codex',
      'acp:gemini',
      'acp:dsh',
      'acp:opencode',
      'acp:custom:my-agent'
    ];
    expect(engines.every((e) => isValidAgentEngineType(e))).toBe(true);
    expect(isAcpEngineType('acp:claude-code')).toBe(true);
    expect(isAcpEngineType('acp:custom:my-agent')).toBe(true);
    expect(isAcpEngineType('acp:custom:')).toBe(false);
    expect(isAcpEngineType('bridge:codex')).toBe(false);
    expect(isExternalEngineType('native')).toBe(false);
    expect(isExternalEngineType('acp:gemini')).toBe(true);
    expect(isExternalEngineType('bridge:opencode')).toBe(true);
    expect(isValidAgentEngineType('unknown:foo')).toBe(false);

    const descriptor: AcpAgentDescriptor = {
      engineType: 'acp:claude-code',
      presetId: 'claude-code',
      id: 'claude-code',
      displayName: 'Claude Code',
      enabled: true,
      available: true,
      command: 'claude',
      args: ['--acp'],
      capabilities: {
        supportsInteractiveApproval: true,
        supportsSessionHistory: false,
        supportsMidRunModelSwitch: false,
        supportsTokenUsage: true
      }
    };
    const handoff: CrossEngineContextHandoff = {
      fromEngine: 'acp:claude-code',
      toEngine: 'acp:codex',
      handoffMode: 'full_projection',
      summaryMarkdown: 'Summary',
      recentTurnCount: 3
    };
    const envelope: E2eeEncryptedEnvelope = {
      version: 1,
      kdfSaltBase64: 'AAAA',
      ivBase64: 'BBBB',
      ciphertextBase64: 'CCCC',
      authTagBase64: 'DDDD',
      keyFingerprint: 'fp_123',
      revision: 1,
      updatedAt: 1_700_000_000_000,
      updatedByDeviceId: 'dev_mac_1'
    };
    const relayFrame: CloudRelayFrame = {
      type: 'relay.rpc_request',
      requestId: 'req_1',
      sourceDeviceId: 'dev_ios_1',
      targetDeviceId: 'dev_mac_1',
      method: 'session.send',
      encryptedPayload: envelope
    };
    const cloudStatus: CloudConnectionStatus = {
      loggedIn: true,
      serverUrl: 'https://cloud.example.test',
      deviceId: 'dev_mac_1',
      deviceName: 'MacBook Pro',
      hostRelayEnabled: true,
      relayConnected: true,
      e2eeUnlocked: true,
      availableOAuthProviders: ['github', 'google', 'apple'],
      devices: []
    };

    expect(ALL_CLOUD_SYNC_DOMAINS).toHaveLength(4);
    expect(descriptor.presetId).toBe('claude-code');
    expect(handoff.toEngine).toBe('acp:codex');
    expect(relayFrame.type).toBe('relay.rpc_request');
    expect(cloudStatus.hostRelayEnabled).toBe(true);
  });

  it('locks Phase U1A ACP-First, cross-engine handoff, Cloud Sync kinds, and preferences contracts', () => {
    const mcpSpecs: AcpMcpServerSpec[] = [
      { type: 'stdio', name: 'memory-stdio', command: 'node', args: ['daemon.mjs', '--mcp-memory-bridge'] },
      { type: 'http', name: 'memory-http', url: 'http://127.0.0.1:41901/mcp/memory', headers: { Authorization: 'Bearer tok' } },
      { type: 'sse', name: 'memory-sse', url: 'http://127.0.0.1:41901/mcp/sse' }
    ];
    const configOpt: AcpSessionConfigOption = {
      id: 'thought_level',
      name: 'Reasoning',
      category: 'thought_level',
      currentValue: 'high',
      options: [{ value: 'low', name: 'Low' }, { value: 'high', name: 'High' }]
    };
    const loadParams: AcpSessionLoadParams = {
      sessionId: 'sess_1',
      cwd: '/workspace/app',
      mcpServers: mcpSpecs
    };
    const loadResult: AcpSessionLoadResult = {
      sessionId: 'sess_1',
      configOptions: [configOpt]
    };
    const setMode: AcpSessionSetModeParams = { sessionId: 'sess_1', modeId: 'plan' };
    const setModel: AcpSessionSetModelParams = { sessionId: 'sess_1', modelId: 'deepseek-reasoner' };
    const setConfig: AcpSessionSetConfigOptionParams = {
      sessionId: 'sess_1',
      configId: 'thought_level',
      value: 'high'
    };
    const cfgUpdate: AcpSessionUpdate = {
      sessionUpdate: 'config_option_update',
      configOptions: [configOpt]
    };
    const handoff: CrossEngineContextHandoff = {
      fromEngine: 'acp:dsh',
      toEngine: 'acp:claude-code',
      handoffMode: 'delta_catchup',
      summaryMarkdown: 'Delta turns 4..5',
      recentTurnCount: 2,
      fromTurn: 4,
      toTurn: 5,
      estimatedTokens: 420,
      memoryMcpMounted: true,
      stateCardRevision: 2
    };
    const handleState: AcpSessionHandleState = {
      engineType: 'acp:dsh',
      transportKind: 'acp',
      acpSessionId: 'sess_1',
      availableModels: [{ modelId: 'deepseek-reasoner', name: 'DeepSeek Reasoner' }],
      configOptions: [configOpt],
      warm: true,
      lastHandoffMode: 'delta_catchup',
      lastSyncedTurn: 5
    };
    const handoffSummary: PersistedHandoffSummary = {
      syncedTurnCount: 2,
      fromEngineType: 'acp:dsh',
      fromModelId: 'deepseek-reasoner',
      handoffMode: 'delta_catchup'
    };
    const canonical: CanonicalMessage = {
      id: 'm1',
      role: 'assistant',
      turnIndex: 5,
      originEngineType: 'acp:claude-code',
      blocks: [{ type: 'text', text: 'Done' }],
      createdAt: 100
    };
    const persisted: PersistedChatItem = {
      id: 'm1',
      projectId: 'p1',
      agentId: 'a1',
      runId: 'r1',
      role: 'assistant',
      turn: 5,
      text: 'Done',
      originEngineType: 'acp:claude-code',
      handoffSummary,
      createdAt: 100
    };
    const history: SessionGetHistoryRpcResult = {
      projectId: 'p1',
      agentId: 'a1',
      latestSeq: 5,
      messages: [persisted],
      inspectorTurns: [],
      pendingApprovals: [],
      acpHandleState: handleState
    };
    const meta: SyncedConversationMetaPayload = {
      conversationId: 'conv_1',
      title: 'Unified thread',
      modelId: 'deepseek-reasoner',
      createdAtMs: 1,
      updatedAtMs: 2,
      boundHostId: 'host_mac_1',
      boundProjectId: 'p1',
      boundAgentId: 'a1'
    };
    const syncedMsg: SyncedConversationMessagePayload = {
      messageId: 'm1',
      conversationId: 'conv_1',
      role: 'assistant',
      text: 'Done',
      originEngineType: 'acp:dsh',
      originModelId: 'deepseek-reasoner',
      handoffSummary,
      calibratedTsMs: 100,
      sourceDeviceId: 'host_mac_1'
    };
    const prefs: GeneralUserPreferences = {
      ...DEFAULT_GENERAL_USER_PREFERENCES,
      autoProbeLocalAcpOnBoot: false,
      shareCrossEngineMemory: true
    };
    const agentPatch: AgentUpdateConfigRpcParams = {
      agentId: 'a1',
      acpConfigOptions: { thought_level: 'high' }
    };

    expect(ALL_CLOUD_SYNC_ITEM_KINDS).toContain('conversation_state');
    expect(ALL_CLOUD_SYNC_ITEM_KINDS).toContain('conversation_plan');
    expect(ALL_CLOUD_SYNC_EVENT_TYPES).toEqual([
      'message.user',
      'message.assistant_result',
      'conversation.deleted'
    ]);
    expect(loadParams.mcpServers).toHaveLength(3);
    expect(loadResult.configOptions?.[0]?.id).toBe('thought_level');
    expect([setMode.modeId, setModel.modelId, setConfig.value]).toEqual(['plan', 'deepseek-reasoner', 'high']);
    expect(cfgUpdate.sessionUpdate).toBe('config_option_update');
    expect(handoff.handoffMode).toBe('delta_catchup');
    expect(canonical.originEngineType).toBe('acp:claude-code');
    expect(history.acpHandleState?.warm).toBe(true);
    expect(meta.boundAgentId).toBe('a1');
    expect(syncedMsg.originEngineType).toBe('acp:dsh');
    expect(prefs.autoProbeLocalAcpOnBoot).toBe(false);
    expect(prefs.shareCrossEngineMemory).toBe(true);
    expect(agentPatch.acpConfigOptions?.thought_level).toBe('high');

    // Deterministic locale-independent UTF-16 code-unit LWW comparator (P1-5)
    expect(
      compareCloudLwwTimestamps(
        { calibratedTsMs: 200, deviceId: 'dev_a' },
        { calibratedTsMs: 100, deviceId: 'dev_z' }
      )
    ).toBeGreaterThan(0);
    // In UTF-16 code-unit order, 'B' (66) < 'a' (97), unlike localeCompare where 'a' < 'B'
    expect(
      compareCloudLwwTimestamps(
        { calibratedTsMs: 100, deviceId: 'dev_a' },
        { calibratedTsMs: 100, deviceId: 'dev_B' }
      )
    ).toBeGreaterThan(0);
    expect(
      compareCloudLwwTimestamps(
        { calibratedTsMs: 100, deviceId: 'dev_same' },
        { calibratedTsMs: 100, deviceId: 'dev_same' }
      )
    ).toBe(0);
    // R5 P2: Non-finite timestamps (NaN / Infinity) normalize deterministically to 0
    expect(
      compareCloudLwwTimestamps(
        { calibratedTsMs: Number.NaN, deviceId: 'dev_a' },
        { calibratedTsMs: 100, deviceId: 'dev_z' }
      )
    ).toBeLessThan(0);
    expect(
      compareCloudLwwTimestamps(
        { calibratedTsMs: Number.NaN, deviceId: 'dev_a' },
        { calibratedTsMs: Number.POSITIVE_INFINITY, deviceId: 'dev_B' }
      )
    ).toBeGreaterThan(0);
  });
});
