import type { SandboxedTool } from '@fugue/protocol';
import type { TemporalKnowledgeEngine } from '../engine.js';
import { createKbHistoryTool, createKbReadSectionTool } from './history-section-tools.js';
import {
  createKbSearchTool,
  resolveEffectiveClearanceTiers,
  type KnowledgeToolBindingOptions,
  type TrustDomainKnowledgeToolOptions
} from './search-tool.js';

export {
  createKbHistoryTool,
  createKbReadSectionTool,
  createKbSearchTool,
  resolveEffectiveClearanceTiers,
  type KnowledgeToolBindingOptions,
  type TrustDomainKnowledgeToolOptions
};

/**
 * Creates the 3 orthogonal read-only Agent knowledge tools (`kb_search`, `kb_read_section`, `kb_history`)
 * with Layer-2-locked `projectId` and `allowedTiers` enforcement.
 */
export function createKnowledgeTools(
  engine: TemporalKnowledgeEngine,
  options: KnowledgeToolBindingOptions
): SandboxedTool[] {
  return [
    createKbSearchTool(engine, options),
    createKbReadSectionTool(engine, options),
    createKbHistoryTool(engine, options)
  ];
}

/**
 * Creates the 3 orthogonal read-only Agent knowledge tools securely bound to a `ModelTrustDomain`
 * via `@fugue/protocol`'s `resolveAllowedClearanceTiers`.
 * Clearance tiers are captured in the tool closure and cannot be escalated by LLM tool arguments.
 */
export function createKnowledgeToolsForTrustDomain(
  engine: TemporalKnowledgeEngine,
  options: TrustDomainKnowledgeToolOptions
): SandboxedTool[] {
  const effectiveTiers = resolveEffectiveClearanceTiers(
    options.trustDomain,
    options.allowedTiersOverride
  );
  return createKnowledgeTools(engine, {
    projectId: options.projectId,
    allowedTiers: effectiveTiers
  });
}
