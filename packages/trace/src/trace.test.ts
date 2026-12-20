import { mkdir, mkdtemp, readdir, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  createEventEnvelope,
  type AnchoredStateCard,
  type EventEnvelope,
  type SessionGoalAnchor
} from '@fugue/protocol';
import {
  FileTier0AnchorStore,
  JsonlTraceRecorder,
  REDACTED_VALUE,
  redactSensitiveData
} from './index.js';

const createdTempDirs: string[] = [];

async function makeTempDir(prefix: string): Promise<string> {
  const dir = await mkdtemp(path.join(os.tmpdir(), prefix));
  createdTempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  while (createdTempDirs.length > 0) {
    const dir = createdTempDirs.pop();
    if (dir) {
      await rm(dir, { recursive: true, force: true });
    }
  }
});

describe('@fugue/trace redactSensitiveData', () => {
  it('recursively redacts sensitive fields while preserving telemetry token metrics and input immutability', () => {
    const original = {
      headers: {
        Authorization: 'Bearer demo-auth-cred-001',
        'api-key': 'demo-api-key-002',
        'x-api-key': 'demo-x-api-key-003',
        'Content-Type': 'application/json'
      },
      nested: {
        token: 'demo-session-token-004',
        accessToken: 'demo-access-token-005',
        clientSecret: 'demo-secret-006',
        list: [{ secret: 'demo-nested-secret-007', label: 'visible' }]
      },
      usage: {
        inputTokens: 4096,
        cacheReadTokens: 2048,
        cacheWriteTokens: 128,
        outputTokens: 512,
        reasoningTokens: 256
      }
    };

    const redacted = redactSensitiveData(original);

    // Input must remain untouched
    expect(original.headers.Authorization).toBe('Bearer demo-auth-cred-001');
    expect(original.nested.token).toBe('demo-session-token-004');

    // Sensitive fields redacted
    expect(redacted.headers.Authorization).toBe(REDACTED_VALUE);
    expect(redacted.headers['api-key']).toBe(REDACTED_VALUE);
    expect(redacted.headers['x-api-key']).toBe(REDACTED_VALUE);
    expect(redacted.headers['Content-Type']).toBe('application/json');
    expect(redacted.nested.token).toBe(REDACTED_VALUE);
    expect(redacted.nested.accessToken).toBe(REDACTED_VALUE);
    expect(redacted.nested.clientSecret).toBe(REDACTED_VALUE);
    expect(redacted.nested.list[0]?.secret).toBe(REDACTED_VALUE);
    expect(redacted.nested.list[0]?.label).toBe('visible');

    // Numeric token usage fields preserved intact
    expect(redacted.usage).toEqual({
      inputTokens: 4096,
      cacheReadTokens: 2048,
      cacheWriteTokens: 128,
      outputTokens: 512,
      reasoningTokens: 256
    });
  });

  it('handles circular references safely without throwing', () => {
    const cyclic: Record<string, unknown> = {
      secret: 'demo-cycle-secret',
      name: 'root'
    };
    cyclic.self = cyclic;

    const redacted = redactSensitiveData(cyclic);
    expect(redacted.secret).toBe(REDACTED_VALUE);
    expect(redacted.name).toBe('root');
    expect(redacted.self).toBe('[Circular]');
  });
});

describe('@fugue/trace JsonlTraceRecorder', () => {
  it('appends redacted events and raw records to <baseDir>/<projectId>/<agentId>/<runId>.jsonl and replays them with readAll()', async () => {
    const baseDir = await makeTempDir('fugue-trace-jsonl-');
    const recorder = new JsonlTraceRecorder({
      baseDir,
      projectId: 'proj_alpha',
      agentId: 'agent_01',
      runId: 'run_001'
    });

    // Empty run returns empty replay list cleanly
    await expect(recorder.readAll()).resolves.toEqual([]);

    const startEvent = createEventEnvelope({
      projectId: 'proj_alpha',
      agentId: 'agent_01',
      runId: 'run_001',
      seq: 1,
      timestamp: 1_700_000_000_001,
      payload: {
        type: 'run.started',
        modelId: 'deepseek-reasoner',
        workspaceRoot: '/workspace/demo'
      }
    });

    const responseEvent = createEventEnvelope({
      projectId: 'proj_alpha',
      agentId: 'agent_01',
      runId: 'run_001',
      seq: 2,
      timestamp: 1_700_000_000_500,
      payload: {
        type: 'turn.llm_response',
        turn: 1,
        stopReason: 'end_turn',
        ttftMs: 120,
        totalLatencyMs: 640,
        usage: {
          inputTokens: 1500,
          cacheReadTokens: 900,
          cacheWriteTokens: 0,
          outputTokens: 210
        }
      }
    });

    await Promise.all([
      recorder.appendEvent(startEvent),
      recorder.appendRawRecord({
        type: 'request_snapshot',
        headers: {
          Authorization: 'Bearer demo-secret-never-on-disk',
          'x-api-key': 'demo-x-key-never-on-disk'
        },
        meta: {
          refreshToken: 'demo-refresh-token-never-on-disk'
        }
      }),
      recorder.appendEvent(responseEvent)
    ]);

    const expectedPath = path.join(baseDir, 'proj_alpha', 'agent_01', 'run_001.jsonl');
    expect(recorder.getTraceFilePath()).toBe(expectedPath);

    // Raw file on disk must contain zero secret literals
    const rawDiskText = await readFile(expectedPath, 'utf8');
    expect(rawDiskText).not.toContain('demo-secret-never-on-disk');
    expect(rawDiskText).not.toContain('demo-x-key-never-on-disk');
    expect(rawDiskText).not.toContain('demo-refresh-token-never-on-disk');

    const lines = rawDiskText.trim().split('\n');
    expect(lines).toHaveLength(3);

    const replayed = await recorder.readAll();
    expect(replayed).toHaveLength(3);

    const first = replayed[0] as unknown as EventEnvelope;
    expect(first.seq).toBe(1);
    expect(first.payload.type).toBe('run.started');

    const second = replayed[1] as unknown as {
      type: string;
      headers: Record<string, string>;
      meta: Record<string, string>;
    };
    expect(second.type).toBe('request_snapshot');
    expect(second.headers.Authorization).toBe(REDACTED_VALUE);
    expect(second.headers['x-api-key']).toBe(REDACTED_VALUE);
    expect(second.meta.refreshToken).toBe(REDACTED_VALUE);

    const third = replayed[2] as unknown as EventEnvelope;
    expect(third.seq).toBe(2);
    if (third.payload.type === 'turn.llm_response') {
      expect(third.payload.usage.inputTokens).toBe(1500);
      expect(third.payload.usage.cacheReadTokens).toBe(900);
    }
  });

  it('rejects path-traversal identifiers in trace locators', async () => {
    const baseDir = await makeTempDir('fugue-trace-guard-');
    const recorder = new JsonlTraceRecorder({ baseDir });

    expect(() =>
      recorder.getTraceFilePath({
        projectId: '../escape',
        agentId: 'agent_01',
        runId: 'run_001'
      })
    ).toThrow(Error);
  });

  it('batches high-frequency message.delta frames asynchronously while preserving strict ordering and explicit flush (P2-23)', async () => {
    const baseDir = await makeTempDir('fugue-trace-batch-');
    const recorder = new JsonlTraceRecorder({
      baseDir,
      projectId: 'proj_stream',
      agentId: 'agent_01',
      runId: 'run_batch',
      flushIntervalMs: 120,
      batchMaxLines: 128
    });

    // Queue 25 streaming delta frames without blocking on individual disk appends
    for (let i = 1; i <= 25; i += 1) {
      await recorder.appendEvent(
        createEventEnvelope({
          projectId: 'proj_stream',
          agentId: 'agent_01',
          runId: 'run_batch',
          seq: i,
          timestamp: 1_700_000_000_000 + i,
          payload: {
            type: 'message.delta',
            turn: 1,
            channel: 'text',
            delta: `tok_${i} `
          }
        })
      );
    }

    // Explicit flush commits all buffered delta lines durably in strict sequence order
    await recorder.flush();
    const replayed = await recorder.readAll<EventEnvelope>();
    expect(replayed).toHaveLength(25);
    expect(replayed.map((e) => e.seq)).toEqual(Array.from({ length: 25 }, (_, idx) => idx + 1));

    // Durable event following buffered deltas automatically flushes preceding deltas in exact order
    await recorder.appendEvent(
      createEventEnvelope({
        projectId: 'proj_stream',
        agentId: 'agent_01',
        runId: 'run_batch',
        seq: 26,
        payload: { type: 'message.delta', turn: 1, channel: 'text', delta: 'final' }
      })
    );
    await recorder.appendEvent(
      createEventEnvelope({
        projectId: 'proj_stream',
        agentId: 'agent_01',
        runId: 'run_batch',
        seq: 27,
        payload: {
          type: 'run.finished',
          status: 'completed',
          totalUsage: { inputTokens: 10, cacheReadTokens: 0, cacheWriteTokens: 0, outputTokens: 5 }
        }
      })
    );

    const afterDurable = await recorder.readAll<EventEnvelope>();
    expect(afterDurable).toHaveLength(27);
    expect(afterDurable[25]?.seq).toBe(26);
    expect(afterDurable[26]?.seq).toBe(27);
    expect(afterDurable[26]?.payload.type).toBe('run.finished');
  });

  it('prunes oldest .jsonl trace files once maxFiles or maxTotalBytes disk quotas are exceeded (P2-23)', async () => {
    const baseDir = await makeTempDir('fugue-trace-quota-');
    const recorder = new JsonlTraceRecorder({
      baseDir,
      maxFiles: 3,
      maxTotalBytes: 2_048
    });

    for (let i = 1; i <= 5; i += 1) {
      await recorder.appendEvent(
        createEventEnvelope({
          projectId: 'proj_quota',
          agentId: 'agent_q',
          runId: `run_${i}`,
          seq: 1,
          timestamp: 1_700_000_000_000 + i * 1_000,
          payload: {
            type: 'run.started',
            modelId: 'gpt-4o',
            workspaceRoot: `/workspace/run_${i}_${'x'.repeat(250)}`
          }
        })
      );
      await new Promise((r) => setTimeout(r, 15));
    }

    await recorder.flush();
    await recorder.pruneExpiredTraces();

    const agentDir = path.join(baseDir, 'proj_quota', 'agent_q');
    const remainingFiles = (await readdir(agentDir)).filter((f) => f.endsWith('.jsonl')).sort();
    expect(remainingFiles.length).toBeLessThanOrEqual(3);
    // Newest run must survive pruning
    expect(remainingFiles).toContain('run_5.jsonl');
  });
});

describe('@fugue/trace FileTier0AnchorStore', () => {
  it('persists and reloads session-goal-anchor.json per project/session and reads workspace AGENTS.md', async () => {
    const baseDir = await makeTempDir('fugue-anchors-');
    const workspaceRoot = await makeTempDir('fugue-workspace-');

    const store = new FileTier0AnchorStore(baseDir);

    // Missing anchor returns undefined
    await expect(store.loadGoalAnchor('proj_alpha', 'sess_01')).resolves.toBeUndefined();

    const initialAnchor: SessionGoalAnchor = {
      sessionId: 'sess_01',
      initialObjectiveVerbatim: 'Build Layer 3A providers and Layer 3C trace engines.',
      hardConstraintsVerbatim: ['Zero local build artifacts', 'Node 22 native APIs only'],
      updatedAt: 1_700_000_001_000
    };

    await store.saveGoalAnchor('proj_alpha', initialAnchor);

    const anchorPath = store.getGoalAnchorPath('proj_alpha', 'sess_01');
    expect(path.basename(anchorPath)).toBe('session-goal-anchor.json');

    const loaded = await store.loadGoalAnchor('proj_alpha', 'sess_01');
    expect(loaded).toEqual(initialAnchor);

    // Different project remains completely isolated
    await expect(store.loadGoalAnchor('proj_beta', 'sess_01')).resolves.toBeUndefined();

    // Update appends new hard constraint atomically
    const updatedAnchor: SessionGoalAnchor = {
      ...initialAnchor,
      hardConstraintsVerbatim: [
        ...initialAnchor.hardConstraintsVerbatim,
        'Strict TypeScript with noUncheckedIndexedAccess'
      ],
      updatedAt: 1_700_000_002_000
    };
    await store.saveGoalAnchor('proj_alpha', updatedAnchor);
    await expect(store.loadGoalAnchor('proj_alpha', 'sess_01')).resolves.toEqual(updatedAnchor);

    // Missing AGENTS.md returns undefined
    await expect(store.loadProjectRules(workspaceRoot)).resolves.toBeUndefined();

    // Present AGENTS.md is read verbatim
    const rulesContent = '# AGENTS.md\n\n- Keep workspace source-only.\n';
    await writeFile(path.join(workspaceRoot, 'AGENTS.md'), rulesContent, 'utf8');
    await expect(store.loadProjectRules(workspaceRoot)).resolves.toBe(rulesContent);
  });

  it('loads hierarchical AGENTS.md top-down with relative path headers, deduplicates symlinks, and blocks escapes', async () => {
    const baseDir = await makeTempDir('fugue-hier-anchors-');
    const workspaceRoot = await makeTempDir('fugue-hier-ws-');
    const outsideDir = await makeTempDir('fugue-hier-out-');
    const store = new FileTier0AnchorStore(baseDir);

    // Build nested monorepo structure:
    // workspaceRoot/AGENTS.md
    // workspaceRoot/packages/AGENTS.md
    // workspaceRoot/packages/tools/src/ (no AGENTS.md at tools or src)
    // workspaceRoot/packages/tools/src/deep/AGENTS.md
    await mkdir(path.join(workspaceRoot, 'packages', 'tools', 'src', 'deep'), {
      recursive: true
    });
    await writeFile(path.join(workspaceRoot, 'AGENTS.md'), 'Root workspace rule.', 'utf8');
    await writeFile(
      path.join(workspaceRoot, 'packages', 'AGENTS.md'),
      'Packages layer rule.',
      'utf8'
    );
    await writeFile(
      path.join(workspaceRoot, 'packages', 'tools', 'src', 'deep', 'AGENTS.md'),
      'Deep module rule.',
      'utf8'
    );
    const activeFile = path.join(
      workspaceRoot,
      'packages',
      'tools',
      'src',
      'deep',
      'handler.ts'
    );
    await writeFile(activeFile, 'export const ok = true;\n', 'utf8');

    // Without activeSubPath, loads only root AGENTS.md
    const rootOnly = await store.loadHierarchicalProjectRules(workspaceRoot);
    expect(rootOnly).toHaveLength(1);
    expect(rootOnly[0]).toContain('AGENTS.md');
    expect(rootOnly[0]).toContain('Root workspace rule.');

    // With activeSubPath pointing to a nested file, loads top-down in strict hierarchy order
    const hierarchical = await store.loadHierarchicalProjectRules(
      workspaceRoot,
      'packages/tools/src/deep/handler.ts'
    );
    expect(hierarchical).toHaveLength(3);
    expect(hierarchical[0]).toBe('## AGENTS.md\n\nRoot workspace rule.');
    expect(hierarchical[1]).toBe('## packages/AGENTS.md\n\nPackages layer rule.');
    expect(hierarchical[2]).toBe('## packages/tools/src/deep/AGENTS.md\n\nDeep module rule.');

    // Internal symlinked AGENTS.md pointing to root AGENTS.md is deduplicated cleanly
    await symlink(
      path.join(workspaceRoot, 'AGENTS.md'),
      path.join(workspaceRoot, 'packages', 'tools', 'AGENTS.md')
    );
    const deduped = await store.loadHierarchicalProjectRules(
      workspaceRoot,
      'packages/tools/src/deep'
    );
    expect(deduped).toHaveLength(3);

    // Blocks traversal outside workspaceRoot
    await expect(
      store.loadHierarchicalProjectRules(workspaceRoot, '../outside')
    ).rejects.toThrow(/outside workspaceRoot/i);

    await expect(
      store.loadHierarchicalProjectRules(workspaceRoot, outsideDir)
    ).rejects.toThrow(/outside workspaceRoot/i);

    // Blocks symlinked subdirectory escaping workspaceRoot
    await writeFile(path.join(outsideDir, 'AGENTS.md'), 'Leaked outside rule.', 'utf8');
    await symlink(outsideDir, path.join(workspaceRoot, 'escape-link'));
    await expect(
      store.loadHierarchicalProjectRules(workspaceRoot, 'escape-link/sub')
    ).rejects.toThrow(/outside workspaceRoot/i);

    // Blocks dangling symlink escaping workspaceRoot
    await symlink(
      path.join(outsideDir, 'nonexistent-sub'),
      path.join(workspaceRoot, 'dangling-link')
    );
    await expect(
      store.loadHierarchicalProjectRules(workspaceRoot, 'dangling-link/file.ts')
    ).rejects.toThrow(/outside workspaceRoot/i);

    // Blocks an AGENTS.md file symlinked to outside workspaceRoot
    const evilSub = path.join(workspaceRoot, 'evil-sub');
    await mkdir(evilSub, { recursive: true });
    await symlink(path.join(outsideDir, 'AGENTS.md'), path.join(evilSub, 'AGENTS.md'));
    await expect(
      store.loadHierarchicalProjectRules(workspaceRoot, 'evil-sub')
    ).rejects.toThrow(/outside workspaceRoot/i);
  });

  it('atomically persists and reloads Tier-2 AnchoredStateCard (state-card.json) per project/session', async () => {
    const baseDir = await makeTempDir('fugue-state-cards-');
    const store = new FileTier0AnchorStore(baseDir);

    // Missing state card returns undefined
    await expect(store.loadStateCard('proj_alpha', 'sess_01')).resolves.toBeUndefined();

    const cardGen1: AnchoredStateCard = {
      compactionGeneration: 1,
      slot1_goalAndHardConstraintsRef: ['Zero local build artifacts', 'Node 22 native APIs only'],
      slot2_architecturalConsensus: ['Layer 3C stays decoupled from Layer 3B'],
      slot3_modifiedFilesLedger: [
        {
          path: 'packages/trace/src/tier0-anchor-store.ts',
          symbolsChanged: ['loadHierarchicalProjectRules', 'saveStateCard', 'loadStateCard'],
          changeSummary: 'Added hierarchical AGENTS.md loader and atomic state card persistence.'
        }
      ],
      slot4_ruledOutHypothesesAndFixes: [
        {
          issue: 'Path prefix collision check',
          failedAttempt: 'String startsWith on workspaceRoot',
          rootCauseOrResolution: 'Use path.relative and check .. prefix or isAbsolute.'
        }
      ],
      slot5_keyUserDirectivesVerbatim: ['Keep workspace source-only.'],
      slot6_currentActiveFocus: 'Completing Stage 2 unit tests.',
      slot7_pendingNextSteps: ['Run remote VPS verification', 'Prepare Stage 3']
    };

    await store.saveStateCard('proj_alpha', 'sess_01', cardGen1);

    const cardPath = store.getStateCardPath('proj_alpha', 'sess_01');
    expect(path.basename(cardPath)).toBe('state-card.json');

    // No stray temporary files left behind after atomic rename
    const anchorDirEntries = await readdir(path.dirname(cardPath));
    expect(anchorDirEntries).toEqual(['state-card.json']);

    // Reload matches exactly and remains isolated across projects/sessions
    await expect(store.loadStateCard('proj_alpha', 'sess_01')).resolves.toEqual(cardGen1);
    await expect(store.loadStateCard('proj_beta', 'sess_01')).resolves.toBeUndefined();
    await expect(store.loadStateCard('proj_alpha', 'sess_02')).resolves.toBeUndefined();

    // Incremental update atomically replaces generation 1 -> 2 and preserves coveredThroughTurn + topicCue
    const cardGen2: AnchoredStateCard = {
      ...cardGen1,
      compactionGeneration: 2,
      slot6_currentActiveFocus: 'Ready for Stage 2 remote acceptance.',
      coveredThroughTurn: 7,
      topicCue: 'Prompt cache stability'
    };
    await store.saveStateCard('proj_alpha', 'sess_01', cardGen2);
    const reloadedGen2 = await store.loadStateCard('proj_alpha', 'sess_01');
    expect(reloadedGen2).toEqual(cardGen2);
    expect(reloadedGen2?.coveredThroughTurn).toBe(7);
    expect(reloadedGen2?.topicCue).toBe('Prompt cache stability');

    // Rejects path-traversal projectId / sessionId
    expect(() => store.getStateCardPath('../escape', 'sess_01')).toThrow(Error);
    expect(() => store.getStateCardPath('proj_alpha', '../escape')).toThrow(Error);

    // Rejects invalid optional coveredThroughTurn / topicCue types on disk
    await writeFile(cardPath, JSON.stringify({ ...cardGen2, coveredThroughTurn: -1 }), 'utf8');
    await expect(store.loadStateCard('proj_alpha', 'sess_01')).rejects.toThrow(
      /invalid coveredThroughTurn/i
    );
    await writeFile(cardPath, JSON.stringify({ ...cardGen2, coveredThroughTurn: 1.5 }), 'utf8');
    await expect(store.loadStateCard('proj_alpha', 'sess_01')).rejects.toThrow(
      /invalid coveredThroughTurn/i
    );
    await writeFile(cardPath, JSON.stringify({ ...cardGen2, topicCue: 42 }), 'utf8');
    await expect(store.loadStateCard('proj_alpha', 'sess_01')).rejects.toThrow(
      /invalid topicCue/i
    );

    // Rejects corrupted schema on disk
    await writeFile(cardPath, '{"compactionGeneration": "bad"}\n', 'utf8');
    await expect(store.loadStateCard('proj_alpha', 'sess_01')).rejects.toThrow(
      /invalid AnchoredStateCard schema/i
    );
  });

  it('persists, isolates, and idempotently clears Tier-0 collab-group-snapshot.md per (projectId, agentId)', async () => {
    const baseDir = await makeTempDir('fugue-collab-anchors-');
    const store = new FileTier0AnchorStore(baseDir);

    // Standalone agent not in any CollabGroup MUST load as undefined
    await expect(
      store.loadCollabGroupSnapshot('proj_alpha', 'agent_solo_9')
    ).resolves.toBeUndefined();

    // Idempotent clear on a non-existent standalone snapshot does not throw
    await expect(
      store.clearCollabGroupSnapshot('proj_alpha', 'agent_solo_9')
    ).resolves.toBeUndefined();

    const snapshotV1 = [
      '# CollabGroup Snapshot: Checkout Revamp Squad',
      '- Your alias: `be-order`',
      '- Role directive: Own the order service APIs and coordinate with `@fe-1`.'
    ].join('\n');

    await store.saveCollabGroupSnapshot('proj_alpha', 'agent_be_order', snapshotV1);

    const snapshotPath = store.getCollabGroupSnapshotPath('proj_alpha', 'agent_be_order');
    expect(path.basename(snapshotPath)).toBe('collab-group-snapshot.md');

    // No leftover temp files after atomic rename
    const dirEntries = await readdir(path.dirname(snapshotPath));
    expect(dirEntries).toEqual(['collab-group-snapshot.md']);

    // Reloads exact Markdown verbatim
    await expect(
      store.loadCollabGroupSnapshot('proj_alpha', 'agent_be_order')
    ).resolves.toBe(snapshotV1);

    // Strictly isolated from standalone peers in the same project and same agentId in other projects
    await expect(
      store.loadCollabGroupSnapshot('proj_alpha', 'agent_solo_9')
    ).resolves.toBeUndefined();
    await expect(
      store.loadCollabGroupSnapshot('proj_beta', 'agent_be_order')
    ).resolves.toBeUndefined();

    // Atomic overwrite updates snapshot cleanly
    const snapshotV2 = `${snapshotV1}\n- Updated focus: Coordinate checkout webhook with \`@fe-2\`.\n`;
    await store.saveCollabGroupSnapshot('proj_alpha', 'agent_be_order', snapshotV2);
    await expect(
      store.loadCollabGroupSnapshot('proj_alpha', 'agent_be_order')
    ).resolves.toBe(snapshotV2);

    // Clearing unmounts the third Tier-0 anchor and stays idempotent
    await store.clearCollabGroupSnapshot('proj_alpha', 'agent_be_order');
    await expect(
      store.loadCollabGroupSnapshot('proj_alpha', 'agent_be_order')
    ).resolves.toBeUndefined();
    await expect(
      store.clearCollabGroupSnapshot('proj_alpha', 'agent_be_order')
    ).resolves.toBeUndefined();

    // Rejects path-traversal projectId / agentId
    expect(() => store.getCollabGroupSnapshotPath('../escape', 'agent_be_order')).toThrow(Error);
    expect(() => store.getCollabGroupSnapshotPath('proj_alpha', '../escape')).toThrow(Error);
  });
});
