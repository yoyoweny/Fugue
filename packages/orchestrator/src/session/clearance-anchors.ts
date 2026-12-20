import { scrubPersonalPathsInText } from '@fugue/client-core';
import type {
  AccessClearanceTier,
  AgentEngineType,
  AnchoredStateCard,
  CanonicalMessage,
  SessionGoalAnchor,
  Tier0AnchorStore
} from '@fugue/protocol';
import { sanitizeStateCardForClearance } from '../mcp-memory/session-extractors.js';
import { detectExceedingClearanceTier } from './clearance-guard.js';

/**
 * Filters canonical session messages to only turns matching `targetEngineType` when
 * `shareCrossEngineMemory` is disabled (`false`).
 */
export function filterMessagesByEngineOrigin(
  messages: readonly CanonicalMessage[],
  targetEngineType: AgentEngineType
): CanonicalMessage[] {
  if (messages.length === 0) return [];
  const foreignTurnIndices = new Set<number>();
  if (targetEngineType === 'native') {
    for (const msg of messages) {
      const origin = msg.originEngineType;
      if (origin && origin !== 'native' && origin !== 'direct') {
        foreignTurnIndices.add(msg.turnIndex);
      }
    }
    if (foreignTurnIndices.size === 0) return [...messages];
    return messages.filter((msg) => !foreignTurnIndices.has(msg.turnIndex));
  }
  const ownTurnIndices = new Set<number>();
  for (const msg of messages) {
    if (msg.originEngineType === targetEngineType) {
      ownTurnIndices.add(msg.turnIndex);
    }
  }
  return messages.filter((msg) => ownTurnIndices.has(msg.turnIndex));
}

/**
 * Returns true if any message in the session references a document, lineage, or clearance marker
 * above `allowedTiers`, meaning any previously generated free-text `AnchoredStateCard` may contain
 * paraphrased restricted details and must NOT be handed verbatim to a lower-clearance model.
 */
export function sessionHasExceedingClearanceTaint(params: {
  messages: readonly CanonicalMessage[];
  allowedTiers: readonly AccessClearanceTier[];
  docClearances: ReadonlyMap<string, AccessClearanceTier>;
  lineageClearances: ReadonlyMap<string, AccessClearanceTier>;
}): boolean {
  const allowedSet = new Set<AccessClearanceTier>(params.allowedTiers);
  if (allowedSet.has('public') && allowedSet.has('internal') && allowedSet.has('confidential')) {
    return false;
  }
  for (const msg of params.messages) {
    for (const block of msg.blocks) {
      if (block.type === 'tool_result') {
        if (
          detectExceedingClearanceTier(
            block.content,
            allowedSet,
            params.docClearances,
            params.lineageClearances
          )
        ) {
          return true;
        }
      } else if (block.type === 'tool_call') {
        if (
          detectExceedingClearanceTier(
            JSON.stringify(block.args),
            allowedSet,
            params.docClearances,
            params.lineageClearances
          )
        ) {
          return true;
        }
      } else if (block.type === 'text') {
        if (
          detectExceedingClearanceTier(
            block.text,
            allowedSet,
            params.docClearances,
            params.lineageClearances
          )
        ) {
          return true;
        }
      } else if (block.type === 'thinking') {
        if (
          detectExceedingClearanceTier(
            block.thinking,
            allowedSet,
            params.docClearances,
            params.lineageClearances
          )
        ) {
          return true;
        }
      }
    }
  }
  return false;
}

type ExtendedTier0AnchorStore = Tier0AnchorStore & {
  deleteStateCard?: (projectId: string, sessionId: string) => Promise<void>;
};

function forwardOptionalAnchorMethods(base?: Tier0AnchorStore): Partial<ExtendedTier0AnchorStore> {
  if (!base) return {};
  const ext = base as ExtendedTier0AnchorStore;
  return {
    ...(ext.loadProjectRules ? { loadProjectRules: (root) => ext.loadProjectRules!(root) } : {}),
    ...(ext.loadHierarchicalProjectRules
      ? {
          loadHierarchicalProjectRules: (root, subPath) =>
            ext.loadHierarchicalProjectRules!(root, subPath)
        }
      : {}),
    ...(ext.loadCollabGroupSnapshot
      ? { loadCollabGroupSnapshot: (p, a) => ext.loadCollabGroupSnapshot!(p, a) }
      : {}),
    ...(ext.saveCollabGroupSnapshot
      ? { saveCollabGroupSnapshot: (p, a, md) => ext.saveCollabGroupSnapshot!(p, a, md) }
      : {}),
    ...(ext.clearCollabGroupSnapshot
      ? { clearCollabGroupSnapshot: (p, a) => ext.clearCollabGroupSnapshot!(p, a) }
      : {}),
    ...(ext.deleteStateCard ? { deleteStateCard: (p, s) => ext.deleteStateCard!(p, s) } : {})
  };
}

export function createNoOpAnchorStore(base?: Tier0AnchorStore): Tier0AnchorStore {
  return {
    ...forwardOptionalAnchorMethods(base),
    loadGoalAnchor: async () => undefined,
    saveGoalAnchor: async () => {},
    loadStateCard: async () => undefined,
    saveStateCard: async () => {}
  };
}

/**
 * Wraps a `Tier0AnchorStore` with fail-closed clearance enforcement for Native runs & `/compact`:
 * - When the session has tainted turns above `allowedTiers`, `loadStateCard` returns `undefined`
 *   so paraphrased confidential facts written under `private_local` can never leak into a
 *   downgraded `public_cloud` model via `AnchoredStateCard`.
 * - Otherwise `loadStateCard` and `loadGoalAnchor` sanitize all fields via `sanitizeStateCardForClearance`.
 * - When `disableWrite` is true, `saveGoalAnchor` / `saveStateCard` become no-ops.
 */
export function createClearanceFilteredAnchorStore(params: {
  base: Tier0AnchorStore;
  workspaceRoot: string;
  allowedTiers: readonly AccessClearanceTier[];
  getMessages: () => readonly CanonicalMessage[];
  docClearances: ReadonlyMap<string, AccessClearanceTier>;
  lineageClearances: ReadonlyMap<string, AccessClearanceTier>;
  disableRead?: boolean;
  disableWrite?: boolean;
}): Tier0AnchorStore {
  const allowedSet = new Set<AccessClearanceTier>(params.allowedTiers);
  const fullClearance =
    allowedSet.has('public') && allowedSet.has('internal') && allowedSet.has('confidential');

  const isTainted = (): boolean =>
    !fullClearance &&
    sessionHasExceedingClearanceTaint({
      messages: params.getMessages(),
      allowedTiers: params.allowedTiers,
      docClearances: params.docClearances,
      lineageClearances: params.lineageClearances
    });

  const redactGoalText = (text: string): string => {
    const scrubbed = scrubPersonalPathsInText(text, params.workspaceRoot);
    if (fullClearance) return scrubbed;
    const tier = detectExceedingClearanceTier(
      scrubbed,
      allowedSet,
      params.docClearances,
      params.lineageClearances
    );
    return tier ? `[REDACTED: requires "${tier}" clearance]` : scrubbed;
  };

  return {
    ...forwardOptionalAnchorMethods(params.base),
    loadGoalAnchor: async (projectId: string, sessionId: string): Promise<SessionGoalAnchor | undefined> => {
      if (params.disableRead) return undefined;
      const goal = await params.base.loadGoalAnchor(projectId, sessionId);
      if (!goal || fullClearance) return goal;
      return {
        ...goal,
        initialObjectiveVerbatim: redactGoalText(goal.initialObjectiveVerbatim),
        hardConstraintsVerbatim: goal.hardConstraintsVerbatim.map(redactGoalText)
      };
    },
    saveGoalAnchor: async (projectId: string, anchor: SessionGoalAnchor): Promise<void> => {
      if (params.disableWrite) return;
      await params.base.saveGoalAnchor(projectId, anchor);
    },
    loadStateCard: async (projectId: string, sessionId: string): Promise<AnchoredStateCard | undefined> => {
      if (params.disableRead || !params.base.loadStateCard) return undefined;
      if (isTainted()) return undefined;
      const card = await params.base.loadStateCard(projectId, sessionId);
      if (!card || fullClearance) return card;
      return sanitizeStateCardForClearance(
        card,
        params.workspaceRoot,
        params.allowedTiers,
        params.docClearances,
        params.lineageClearances
      );
    },
    saveStateCard: async (projectId: string, sessionId: string, card: AnchoredStateCard): Promise<void> => {
      if (params.disableWrite || !params.base.saveStateCard) return;
      await params.base.saveStateCard(projectId, sessionId, card);
    }
  };
}
