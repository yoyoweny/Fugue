import { describe, expect, it } from 'vitest';
import {
  computeRrfScore,
  computeTriggerThreshold,
  createEventEnvelope,
  resolveAllowedClearanceTiers,
  validateSweetSpotConfig,
  type ModelProfile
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

describe('@consumagent/protocol core invariants', () => {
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

  it('ranks dual lexical+vector hits strictly higher than single-channel hits via RRF', () => {
    const dualHit = computeRrfScore({ lexicalRank: 2, vectorRank: 3 });
    const lexicalOnly = computeRrfScore({ lexicalRank: 1 });
    const vectorOnly = computeRrfScore({ vectorRank: 1 });

    expect(dualHit).toBeGreaterThan(lexicalOnly);
    expect(dualHit).toBeGreaterThan(vectorOnly);
  });

  it('builds scoped multi-dimensional EventEnvelopes preserving projectId and agentId', () => {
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
});
