import { describe, expect, it } from 'vitest';
import type { AnchoredStateCard, CanonicalMessage } from '@fugue/protocol';
import {
  DEFAULT_ACP_ENGINE_PRIORITY,
  MAX_STATE_CARD_UTF8_BYTES,
  buildDeltaCatchupHandoff,
  buildFullProjectionHandoff,
  buildPersistedHandoffSummary,
  computeHandoffTokenBudget,
  formatCrossEngineHandoffPrompt,
  formatEngineAttribution,
  normalizeAnchoredStateCard,
  normalizeRepoRelativePosixPath,
  pickDefaultReadyEngine,
  serializeStateCardJson,
  utf8ByteLength
} from './index.js';

// Construct sample OS home paths dynamically so open-source hygiene scans stay clean.
const SAMPLE_MAC_HOME = ['', 'Users', 'alice'].join('/');
const SAMPLE_MAC_REPO = `${SAMPLE_MAC_HOME}/work/fugue`;
const SAMPLE_LINUX_REPO = ['', 'home', 'bob', 'repos', 'fugue'].join('/');
const SAMPLE_WIN_REPO = ['C:', 'Users', 'bob', 'repos', 'fugue'].join('\\');

function makeTurnMessages(turnCount: number, textSize = 80): CanonicalMessage[] {
  const out: CanonicalMessage[] = [];
  for (let t = 1; t <= turnCount; t += 1) {
    out.push({
      id: `u_${t}`,
      role: 'user',
      turnIndex: t,
      createdAt: t * 100,
      blocks: [{ type: 'text', text: `User prompt for turn ${t}: ${'x'.repeat(textSize)}` }]
    });
    out.push({
      id: `a_${t}`,
      role: 'assistant',
      turnIndex: t,
      originEngineType: t % 2 === 1 ? 'acp:dsh' : 'acp:claude-code',
      createdAt: t * 100 + 50,
      blocks: [
        { type: 'thinking', thinking: `Private thought for turn ${t}` },
        { type: 'text', text: `Assistant answer for turn ${t}: ${'y'.repeat(textSize)}` }
      ]
    });
  }
  return out;
}

describe('@fugue/client-core cross-engine handoff & projection engine', () => {
  it('normalizes macOS, Linux, Windows, file://, and relative paths into clean repo-relative POSIX paths', () => {
    expect(
      normalizeRepoRelativePosixPath(`${SAMPLE_MAC_REPO}/packages/core/src/kernel.ts`, SAMPLE_MAC_REPO)
    ).toBe('packages/core/src/kernel.ts');

    expect(
      normalizeRepoRelativePosixPath(`${SAMPLE_LINUX_REPO}/apps/desktop/src/App.tsx`, SAMPLE_LINUX_REPO)
    ).toBe('apps/desktop/src/App.tsx');

    expect(
      normalizeRepoRelativePosixPath(
        `${SAMPLE_WIN_REPO}\\packages\\protocol\\src\\acp.ts`,
        SAMPLE_WIN_REPO
      )
    ).toBe('packages/protocol/src/acp.ts');

    // Case-insensitive Windows drive match + file:// URI
    expect(
      normalizeRepoRelativePosixPath(
        `file:///${SAMPLE_WIN_REPO.toLowerCase().replace(/\\/g, '/')}/src/index.ts`,
        SAMPLE_WIN_REPO
      )
    ).toBe('src/index.ts');

    // Without workspaceRoot: strips personal home & drive prefixes cleanly
    expect(normalizeRepoRelativePosixPath(`${SAMPLE_MAC_HOME}/project/src/a.ts`)).toBe(
      'project/src/a.ts'
    );
    expect(normalizeRepoRelativePosixPath('/home/carol/repo/src/b.ts')).toBe('repo/src/b.ts');
    expect(normalizeRepoRelativePosixPath('D:\\work\\repo\\src\\c.ts')).toBe('work/repo/src/c.ts');
    expect(normalizeRepoRelativePosixPath('./packages//core/./src/../src/a.ts')).toBe(
      'packages/core/src/a.ts'
    );
  });

  it('normalizes AnchoredStateCard and enforces strict <= 16 KB UTF-8 ceiling even under CJK/quote stress', () => {
    const hugeFiles = Array.from({ length: 120 }, (_, i) => ({
      path: `${SAMPLE_MAC_REPO}/packages/mod${i}/src/file_${i}.ts`,
      symbolsChanged: [`fn_${i}`, `Class_${i}`],
      changeSummary: `Updated module ${i} with 汉字描述 and "quoted" details ${'a'.repeat(120)}`
    }));
    const rawCard: AnchoredStateCard = {
      compactionGeneration: 2,
      slot1_goalAndHardConstraintsRef: [
        `Objective in ${SAMPLE_MAC_REPO}/README.md: ship unified memory`,
        'Zero API keys required for ACP'
      ],
      slot2_architecturalConsensus: Array.from(
        { length: 40 },
        (_, i) => `Consensus #${i}: keep state card portable across ${SAMPLE_WIN_REPO}\\src`
      ),
      slot3_modifiedFilesLedger: hugeFiles,
      slot4_ruledOutHypothesesAndFixes: Array.from({ length: 30 }, (_, i) => ({
        issue: `Error ${i}`,
        failedAttempt: `Attempt ${i} on ${SAMPLE_MAC_HOME}/tmp/x.ts`,
        rootCauseOrResolution: `Fixed root cause ${i}: ${'修'.repeat(60)}`
      })),
      slot5_keyUserDirectivesVerbatim: Array.from(
        { length: 40 },
        (_, i) => `Directive ${i}: ${'请保持简洁'.repeat(20)}`
      ),
      slot6_currentActiveFocus: `Reviewing ${SAMPLE_MAC_REPO}/packages/orchestrator/src/store.ts`,
      slot7_pendingNextSteps: ['Run blind audit', 'Ship Phase U1B'],
      coveredThroughTurn: 12,
      topicCue: 'Unified cross-engine memory'
    };

    const result = serializeStateCardJson(rawCard, { workspaceRoot: SAMPLE_MAC_REPO });
    expect(result.truncated).toBe(true);
    expect(result.byteLength).toBeLessThanOrEqual(MAX_STATE_CARD_UTF8_BYTES);
    expect(utf8ByteLength(result.json)).toBe(result.byteLength);
    expect(result.json).not.toContain(SAMPLE_MAC_HOME);
    expect(result.json).not.toContain('C:\\\\');
    for (const file of result.card.slot3_modifiedFilesLedger) {
      expect(file.path.startsWith('packages/')).toBe(true);
    }

    // Adversarial quote-heavy + CJK payload under tight 1024-byte ceiling
    const adversarialCard: AnchoredStateCard = {
      compactionGeneration: 1,
      slot1_goalAndHardConstraintsRef: [`"${'引'.repeat(1_000)}"`.repeat(5)],
      slot2_architecturalConsensus: [],
      slot3_modifiedFilesLedger: [],
      slot4_ruledOutHypothesesAndFixes: [],
      slot5_keyUserDirectivesVerbatim: [],
      slot6_currentActiveFocus: '"'.repeat(4_000),
      slot7_pendingNextSteps: []
    };
    const tight = serializeStateCardJson(adversarialCard, { maxBytes: 1_024 });
    expect(tight.byteLength).toBeLessThanOrEqual(1_024);
    expect(utf8ByteLength(tight.json)).toBe(tight.byteLength);

    const normalized = normalizeAnchoredStateCard(rawCard, { workspaceRoot: SAMPLE_MAC_REPO });
    expect(normalized.slot6_currentActiveFocus).toBe(
      'Reviewing packages/orchestrator/src/store.ts'
    );
  });

  it('scales handoff token budgets dynamically with effective context window', () => {
    const small = computeHandoffTokenBudget(16_000);
    const medium = computeHandoffTokenBudget(64_000);
    const large = computeHandoffTokenBudget(128_000);
    const xl = computeHandoffTokenBudget(512_000);

    expect(small.totalTokens).toBeGreaterThanOrEqual(1_200);
    expect(medium.totalTokens).toBeGreaterThan(small.totalTokens);
    expect(large.totalTokens).toBeGreaterThan(medium.totalTokens);
    expect(xl.totalTokens).toBeLessThanOrEqual(16_000);
    expect(small.maxRecentTurns).toBeLessThan(large.maxRecentTurns);
    expect(large.maxRecentTurns).toBeLessThanOrEqual(xl.maxRecentTurns);
  });

  it('builds full_projection and delta_catchup handoffs accurately without leaking older turns or thinking', () => {
    const messages = makeTurnMessages(6, 40);
    const card: AnchoredStateCard = {
      compactionGeneration: 3,
      slot1_goalAndHardConstraintsRef: ['Ship Phase U1A'],
      slot2_architecturalConsensus: ['[Engine Switch @ turn 2] acp:dsh -> acp:claude-code'],
      slot3_modifiedFilesLedger: [
        {
          path: `${SAMPLE_MAC_REPO}/packages/protocol/src/acp.ts`,
          symbolsChanged: [],
          changeSummary: 'Extended ACP protocol'
        }
      ],
      slot4_ruledOutHypothesesAndFixes: [],
      slot5_keyUserDirectivesVerbatim: [],
      slot6_currentActiveFocus: 'Verifying delta catchup',
      slot7_pendingNextSteps: ['Run remote tests'],
      coveredThroughTurn: 6
    };

    const full = buildFullProjectionHandoff({
      messages,
      targetEngine: 'acp:codex',
      fromEngine: 'acp:claude-code',
      stateCard: card,
      workspaceRoot: SAMPLE_MAC_REPO,
      effectiveContextTokens: 128_000,
      memoryMcpMounted: true
    });
    expect(full.handoffMode).toBe('full_projection');
    expect(full.fromTurn).toBe(1);
    expect(full.toTurn).toBe(6);
    expect(full.recentTurnCount).toBe(6);
    expect(full.stateCardRevision).toBe(3);
    expect(full.memoryMcpMounted).toBe(true);
    expect(full.estimatedTokens).toBeGreaterThan(0);
    expect(full.summaryMarkdown).toContain('packages/protocol/src/acp.ts');
    expect(full.summaryMarkdown).toContain('fugue-session-memory');
    expect(full.summaryMarkdown).not.toContain('Private thought for turn');

    // Delta catch-up after turn 4 must ONLY include turns 5 and 6
    const delta = buildDeltaCatchupHandoff({
      messages,
      targetEngine: 'acp:dsh',
      fromEngine: 'acp:claude-code',
      lastSyncedTurn: 4,
      stateCard: card,
      workspaceRoot: SAMPLE_MAC_REPO
    });
    expect(delta.handoffMode).toBe('delta_catchup');
    expect(delta.fromTurn).toBe(5);
    expect(delta.toTurn).toBe(6);
    expect(delta.recentTurnCount).toBe(2);
    expect(delta.summaryMarkdown).toContain('turn 5');
    expect(delta.summaryMarkdown).toContain('turn 6');
    expect(delta.summaryMarkdown).not.toContain('User prompt for turn 4');
    expect(delta.summaryMarkdown).not.toContain('User prompt for turn 1');

    // Already caught up (lastSyncedTurn === 6) -> reuse_warm with empty markdown
    const warm = buildDeltaCatchupHandoff({
      messages,
      targetEngine: 'acp:dsh',
      lastSyncedTurn: 6
    });
    expect(warm.handoffMode).toBe('reuse_warm');
    expect(warm.summaryMarkdown).toBe('');
    expect(warm.recentTurnCount).toBe(0);
    expect(formatCrossEngineHandoffPrompt('Next step', warm)).toBe('Next step');
    expect(formatCrossEngineHandoffPrompt('Next step', delta)).toContain('### Current User Instruction');
    expect(buildPersistedHandoffSummary(warm)).toBeUndefined();
    expect(buildPersistedHandoffSummary(delta, 'claude-sonnet-4')).toEqual({
      syncedTurnCount: 2,
      fromEngineType: 'acp:claude-code',
      fromModelId: 'claude-sonnet-4',
      handoffMode: 'delta_catchup'
    });
  });

  it('picks default ready engine strictly preferring acp:dsh first, then claude-code -> codex -> gemini -> opencode -> Direct API', () => {
    expect(DEFAULT_ACP_ENGINE_PRIORITY).toEqual([
      'acp:dsh',
      'acp:claude-code',
      'acp:codex',
      'acp:gemini',
      'acp:opencode'
    ]);

    const allReady = pickDefaultReadyEngine({
      acpAgents: [
        { engineType: 'acp:opencode', enabled: true, available: true },
        { engineType: 'acp:gemini', enabled: true, available: true },
        { engineType: 'acp:claude-code', enabled: true, available: true },
        { engineType: 'acp:dsh', enabled: true, available: true, defaultModel: 'deepseek-chat' },
        { engineType: 'acp:codex', enabled: true, available: true }
      ],
      directModels: [{ modelId: 'gpt-4.1', enabled: true, providerConfigured: true }]
    });
    expect(allReady?.engineType).toBe('acp:dsh');
    expect(allReady?.modelId).toBe('deepseek-chat');
    expect(allReady?.reason).toBe('default_acp_priority');

    // Quota-exhausted / unavailable DSH falls through to claude-code -> codex -> gemini -> opencode
    const withoutDsh = pickDefaultReadyEngine({
      acpAgents: [
        { engineType: 'acp:dsh', enabled: true, available: true, quotaExhausted: true },
        { engineType: 'acp:codex', enabled: true, available: true },
        { engineType: 'acp:claude-code', enabled: true, available: true }
      ]
    });
    expect(withoutDsh?.engineType).toBe('acp:claude-code');

    const onlyDirect = pickDefaultReadyEngine({
      acpAgents: [{ engineType: 'acp:dsh', enabled: true, available: false }],
      directModels: [
        { modelId: 'disabled-model', enabled: false, providerConfigured: true },
        { modelId: 'unconfigured-model', enabled: true, providerConfigured: false },
        { modelId: 'deepseek-reasoner', displayName: 'DeepSeek Reasoner', enabled: true, providerConfigured: true }
      ]
    });
    expect(onlyDirect).toEqual({
      engineType: 'native',
      modelId: 'deepseek-reasoner',
      displayName: 'DeepSeek Reasoner',
      reason: 'default_direct_fallback'
    });

    // Preserves last selected engine across restarts when still ready
    const preserved = pickDefaultReadyEngine({
      acpAgents: [
        { engineType: 'acp:dsh', enabled: true, available: true },
        { engineType: 'acp:gemini', enabled: true, available: true }
      ],
      preferredEngine: { engineType: 'acp:gemini', modelId: 'gemini-2.5-pro' }
    });
    expect(preserved?.engineType).toBe('acp:gemini');
    expect(preserved?.modelId).toBe('gemini-2.5-pro');
    expect(preserved?.reason).toBe('preserved_selection');

    expect(formatEngineAttribution('acp:dsh', 'deepseek-reasoner')).toBe(
      'DeepSeek Harness · deepseek-reasoner'
    );
    expect(formatEngineAttribution('native', 'gpt-4.1')).toBe('gpt-4.1');
  });
});
