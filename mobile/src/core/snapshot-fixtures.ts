import type {
  HostNodeSummary,
  MobileArtifactItem,
  MobileChatMessage,
  MobileDiffEntry
} from './mobile-types';

export const SNAPSHOT_HOST_ID = 'snapshot-host-macbook';
export const SNAPSHOT_PROJECT_ID = 'snapshot-proj-workbench';
export const SNAPSHOT_AGENT_ID = 'snapshot-agent-claude';

export function buildSnapshotHostSummary(now: number): HostNodeSummary {
  return {
    deviceId: SNAPSHOT_HOST_ID,
    name: 'MacBook Pro',
    platform: 'macos',
    isHostNode: true,
    online: true,
    lastSeenAt: now,
    activeRunCount: 0,
    transport: 'cloud',
    latencyMs: 14,
    engines: [
      {
        engineType: 'native',
        displayName: 'Fugue Native',
        modelId: 'deepseek-reasoner',
        available: true
      },
      {
        engineType: 'acp:claude-code',
        displayName: 'Claude Code',
        modelId: 'claude-sonnet-4-5',
        available: true
      },
      {
        engineType: 'acp:codex',
        displayName: 'Codex',
        modelId: 'gpt-5-codex',
        available: true
      },
      {
        engineType: 'acp:gemini',
        displayName: 'Gemini',
        modelId: 'gemini-2.5-pro',
        available: true
      }
    ]
  };
}

export function buildRichWorkbenchFixtures(now: number) {
  // Exact unified hunks: 14 + 22 = +36 additions, 3 + 0 = -3 deletions (matches summary badge 1:1).
  const diffs: MobileDiffEntry[] = [
    {
      id: 'diff-adaptive-layout',
      projectId: SNAPSHOT_PROJECT_ID,
      agentId: SNAPSHOT_AGENT_ID,
      filePath: 'mobile/src/theme/adaptive-layout.ts',
      toolName: 'edit_file',
      additions: 14,
      deletions: 3,
      diffPreview: [
        '@@ -68,9 +68,20 @@ export function resolveAdaptiveLayout(',
        '   if (safeW < 1080) {',
        '-    leftRailWidth = 260;',
        '-    rightWorkbenchWidth = 380;',
        '-    return buildLegacySplit(safeW, safeH);',
        '+    leftRailWidth = leftOpen && rightOpen ? 236 : 244;',
        '+    rightWorkbenchWidth = 340;',
        '+  } else if (safeW < 1180) {',
        '+    leftRailWidth = 244;',
        '+    rightWorkbenchWidth = 340;',
        '+  } else if (safeW < 1320) {',
        '+    leftRailWidth = 260;',
        '+    rightWorkbenchWidth = 380;',
        '   }',
        '+  const occupiedLeft = leftOpen ? leftRailWidth : 0;',
        '+  const occupiedRight = rightOpen ? rightWorkbenchWidth : 0;',
        '+  const centerStageWidth = Math.max(320, safeW - occupiedLeft - occupiedRight);',
        '+  return {',
        '+    leftRailWidth, rightWorkbenchWidth, centerStageWidth',
        '+  };'
      ].join('\n'),
      updatedAt: now - 40_000
    },
    {
      id: 'diff-wide-composer',
      projectId: SNAPSHOT_PROJECT_ID,
      agentId: SNAPSHOT_AGENT_ID,
      filePath: 'mobile/src/components/composer/WideComposerBar.tsx',
      toolName: 'write_file',
      additions: 22,
      deletions: 0,
      diffPreview: [
        '@@ -0,0 +1,22 @@',
        '+export function WideComposerBar({',
        '+  toolbarModel,',
        '+  palette,',
        '+  draftText,',
        '+  onChangeDraft,',
        '+  onPressSendOrAction',
        '+}: WideComposerBarProps) {',
        '+  return (',
        '+    <View style={styles.container}>',
        '+      <TextInput',
        '+        value={draftText}',
        '+        onChangeText={onChangeDraft}',
        '+        multiline',
        '+        placeholderTextColor={palette.inkMuted}',
        '+        style={styles.input}',
        '+      />',
        '+      <WideComposerToolbar',
        '+        toolbarModel={toolbarModel}',
        '+        onPressSendOrAction={onPressSendOrAction}',
        '+      />',
        '+    </View>',
        '+  );'
      ].join('\n'),
      updatedAt: now - 25_000
    }
  ];

  const artifacts: MobileArtifactItem[] = [
    {
      id: 'art-workbench-spec',
      messageId: 'msg-assist-1',
      title: 'Adaptive 3-Column Allocation',
      language: 'html',
      createdAt: now - 30_000,
      code: [
        '<!doctype html><html><head><meta name="viewport" content="width=device-width,initial-scale=1">',
        '<style>',
        'body{margin:0;padding:20px;font-family:-apple-system,system-ui,sans-serif;background:#1A1B1E;color:#F3F1ED;}',
        '.card{background:#232428;border:1px solid rgba(255,255,255,0.08);border-radius:14px;padding:16px;}',
        '.bar{display:flex;gap:8px;margin-top:14px;height:40px;}',
        '.col{border-radius:8px;display:flex;align-items:center;justify-content:center;font-size:12px;font-weight:600;}',
        '.left{width:20%;background:#2E3036;color:#B8B4AC;}',
        '.mid{flex:1;background:rgba(196,112,75,0.22);border:1px solid #C4704B;color:#F3F1ED;}',
        '.right{width:30%;background:#2E3036;color:#47D19A;}',
        'h3{margin:0 0 6px;font-size:15px;} p{margin:0;font-size:12.5px;color:#A8A49D;}',
        '</style></head><body><div class="card">',
        '<h3>iPad & Mac 3-Column Proportion</h3>',
        '<p>1376pt Landscape · 260 + 696 + 420</p>',
        '<div class="bar"><div class="col left">260pt</div><div class="col mid">696pt Stage</div><div class="col right">420pt</div></div>',
        '</div></body></html>'
      ].join('')
    }
  ];

  const messages: MobileChatMessage[] = [
    {
      id: 'msg-user-1',
      projectId: SNAPSHOT_PROJECT_ID,
      agentId: SNAPSHOT_AGENT_ID,
      runId: 'run-snap-1',
      role: 'user',
      turn: 1,
      text: 'Audit the 3-column adaptive workbench proportions and prepare the Canvas preview for 11-inch and 13-inch iPad.',
      createdAt: now - 90_000,
      calibratedTsMs: now - 90_000
    },
    {
      id: 'msg-assist-1',
      projectId: SNAPSHOT_PROJECT_ID,
      agentId: SNAPSHOT_AGENT_ID,
      runId: 'run-snap-1',
      role: 'assistant',
      turn: 1,
      originEngineType: 'acp:claude-code',
      originModelId: 'claude-sonnet-4-5',
      durationMs: 4200,
      thinkingDurationMs: 1400,
      usage: {
        inputTokens: 1840,
        outputTokens: 640,
        cacheReadTokens: 0,
        cacheWriteTokens: 0
      },
      diffIds: diffs.map((d) => d.id),
      thinking: 'Checked 1024-1079pt narrow 3-col budget so center reading width remains crisp.',
      text: [
        'Updated the adaptive layout resolver and wired the workbench inspector.',
        '',
        '- **1024–1079pt guard**: clamps side rails to `236pt` + `340pt` when both are open.',
        '- **11" / 13" Landscape**: opens the Changes, Canvas, and Activity tabs inline alongside the `688pt` reading column.',
        '',
        '```ts',
        'const layout = resolveAdaptiveLayout(width, height, { leftSidebarOpen, rightWorkbenchOpen });',
        '```'
      ].join('\n'),
      toolSteps: [
        {
          callId: 'tool-read-layout',
          toolName: 'read_file',
          filePath: 'mobile/src/theme/tokens.ts',
          args: { Path: 'mobile/src/theme/tokens.ts', StartLine: 60, EndLine: 90 },
          status: 'completed',
          ok: true,
          durationMs: 42,
          outputPreview: 'splitBreakpoint: 768\ndesktopWorkbenchBreakpoint: 1024\nipadMaxReadingWidth: 688',
          startedAt: now - 82_000,
          finishedAt: now - 81_958
        },
        {
          callId: 'tool-edit-layout',
          toolName: 'edit_file',
          filePath: 'mobile/src/theme/adaptive-layout.ts',
          args: { Path: 'mobile/src/theme/adaptive-layout.ts' },
          status: 'completed',
          ok: true,
          durationMs: 180,
          diffPreview: diffs[0]?.diffPreview ?? '',
          startedAt: now - 76_000,
          finishedAt: now - 75_820
        }
      ],
      createdAt: now - 75_000,
      calibratedTsMs: now - 75_000
    }
  ];

  const activePlan = {
    agentId: SNAPSHOT_AGENT_ID,
    title: 'iPad Workbench Rollout',
    updatedAt: now - 20_000,
    steps: [
      { id: 'step-1', title: 'Lock 3-tier responsive breakpoints & narrow guard', status: 'completed' as const },
      { id: 'step-2', title: 'Deduplicate TopBar & add centered dialogs', status: 'completed' as const },
      { id: 'step-3', title: 'Verify Dark & Light iPad simulator captures', status: 'in_progress' as const }
    ]
  };

  return { messages, diffs, artifacts, activePlan };
}
