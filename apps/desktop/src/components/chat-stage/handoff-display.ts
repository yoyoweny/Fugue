import { isGenericEngineModelAlias } from '@fugue/client-core';
import type {
  AcpAgentDescriptor,
  AgentEngineType,
  MessageOriginEngineType,
  ModelProfile,
  ProviderModelConfigItem
} from '@fugue/protocol';
import { formatEngineLabel, getMessages, type EffectiveLocale } from '../../i18n';
import type { ChatTurnMessage } from '../../state/workbench-types';
import { formatCompactModelLabel } from '../chat/composer/engine-switcher-model';
import { resolveAssistantDisplayName } from './model-selector-helpers';

export interface InlineHandoffDividerMeta {
  kind: 'engine_switch' | 'model_switch';
  label: string;
}

export interface SummaryHandoffNotice {
  id: string;
  text: string;
}

export interface ThreadHandoffDisplay {
  dividerBeforeMsgId: Map<string, InlineHandoffDividerMeta>;
  dividerEngineByMsgId: Map<string, AgentEngineType>;
  showAttributionByMsgId: Map<string, boolean>;
  attributionLabelByMsgId: Map<string, string>;
  originEngineByMsgId: Map<string, AgentEngineType>;
  latestSummaryNotice: SummaryHandoffNotice | null;
}

function normalizeEngine(raw?: MessageOriginEngineType): AgentEngineType {
  if (!raw || raw === 'direct' || raw === 'native') {
    return 'native';
  }
  return raw;
}

function resolveFriendlyEngineName(
  engine: AgentEngineType,
  locale: EffectiveLocale,
  acpAgents?: readonly AcpAgentDescriptor[]
): string {
  if (engine === 'acp:dsh') {
    return 'DSH';
  }
  const match = acpAgents?.find((a) => a.engineType === engine);
  if (match?.displayName && !/harness/i.test(match.displayName)) {
    const clean = match.displayName.trim();
    if (engine === 'acp:gemini' && /^gemini\s+cli$/i.test(clean)) {
      return 'Gemini';
    }
    return clean;
  }
  return formatEngineLabel(engine, locale);
}

function formatDiffAttributionLabel(params: {
  engine: AgentEngineType;
  modelId: string;
  locale: EffectiveLocale;
  enabledModels: readonly ProviderModelConfigItem[];
  models: readonly ModelProfile[];
  acpAgents?: readonly AcpAgentDescriptor[];
}): string {
  const { engine, modelId, locale, enabledModels, models, acpAgents } = params;
  if (engine === 'native') {
    const resolved = resolveAssistantDisplayName(modelId, undefined, enabledModels, models);
    return formatCompactModelLabel(resolved) || resolved;
  }
  const engineName = resolveFriendlyEngineName(engine, locale, acpAgents);
  const cleanModel = modelId.trim();
  const acpDesc = acpAgents?.find((a) => a.engineType === engine);
  const discoveredName = acpDesc?.discoveredModels?.find((m) => m.modelId === cleanModel)?.name;
  const compactModel = discoveredName || formatCompactModelLabel(cleanModel);
  const isRedundant =
    !compactModel ||
    isGenericEngineModelAlias(engine, cleanModel) ||
    cleanModel === acpDesc?.id ||
    compactModel.toLowerCase() === engineName.toLowerCase();
  return isRedundant ? engineName : `${engineName} · ${compactModel}`;
}

function isRegularAssistantMessage(msg: ChatTurnMessage): boolean {
  return (
    msg.role === 'assistant' &&
    (!msg.kind || msg.kind === 'chat') &&
    !msg.fallbackNotice
  );
}

/**
 * Computes deterministic inline handoff dividers, diff-only assistant attribution headers,
 * and the dismissible summary-relay soft strip strictly from persisted message metadata
 * (`originEngineType`, `modelId`, `handoffSummary`) per `desktop-v1-spec` §4.
 */
export function computeThreadHandoffDisplay(params: {
  messages: readonly ChatTurnMessage[];
  locale: EffectiveLocale;
  activeAgentEngineType?: AgentEngineType;
  activeAgentModelId?: string;
  enabledModels: readonly ProviderModelConfigItem[];
  models: readonly ModelProfile[];
  acpAgents?: readonly AcpAgentDescriptor[];
}): ThreadHandoffDisplay {
  const {
    messages,
    locale,
    activeAgentEngineType,
    activeAgentModelId,
    enabledModels,
    models,
    acpAgents
  } = params;
  const m = getMessages(locale);

  const dividerBeforeMsgId = new Map<string, InlineHandoffDividerMeta>();
  const dividerEngineByMsgId = new Map<string, AgentEngineType>();
  const showAttributionByMsgId = new Map<string, boolean>();
  const attributionLabelByMsgId = new Map<string, string>();
  const originEngineByMsgId = new Map<string, AgentEngineType>();
  let latestSummaryNotice: SummaryHandoffNotice | null = null;
  let latestSummaryUserCount: number | undefined;

  let prevEngine: AgentEngineType | undefined;
  let prevModel: string | undefined;
  let userTurnsSeen = 0;

  for (let i = 0; i < messages.length; i += 1) {
    const msg = messages[i];
    if (!msg) continue;

    if (msg.role === 'user') {
      userTurnsSeen += 1;
      continue;
    }

    if (!isRegularAssistantMessage(msg)) {
      continue;
    }

    const inferredEngine: AgentEngineType =
      msg.originEngineType !== undefined
        ? normalizeEngine(msg.originEngineType)
        : msg.modelId && msg.modelId.startsWith('acp:')
          ? (msg.modelId as AgentEngineType)
          : (prevEngine ?? activeAgentEngineType ?? 'native');
    const sameEngineAsPrev = prevEngine !== undefined && prevEngine === inferredEngine;
    const sameEngineAsActive = (activeAgentEngineType ?? 'native') === inferredEngine;
    const resolvedModelId = (
      msg.modelId ??
      (sameEngineAsPrev ? prevModel : undefined) ??
      (sameEngineAsActive ? activeAgentModelId : undefined) ??
      ''
    ).trim();

    const attribution = formatDiffAttributionLabel({
      engine: inferredEngine,
      modelId: resolvedModelId,
      locale,
      enabledModels,
      models,
      acpAgents
    });
    attributionLabelByMsgId.set(msg.id, attribution);
    originEngineByMsgId.set(msg.id, inferredEngine);

    const isFirstAssistant = prevEngine === undefined;
    const engineChanged =
      (msg.handoffSummary?.fromEngineType !== undefined &&
        normalizeEngine(msg.handoffSummary.fromEngineType) !== inferredEngine) ||
      (!isFirstAssistant && prevEngine !== inferredEngine);
    const modelChangedSameEngine =
      !engineChanged &&
      ((!isFirstAssistant &&
        Boolean(resolvedModelId) &&
        Boolean(prevModel) &&
        resolvedModelId !== prevModel) ||
        Boolean(
          msg.handoffSummary?.fromModelId &&
            resolvedModelId &&
            msg.handoffSummary.fromModelId !== resolvedModelId
        ));

    showAttributionByMsgId.set(
      msg.id,
      isFirstAssistant || engineChanged || modelChangedSameEngine
    );

    if (engineChanged || modelChangedSameEngine) {
      const prevMsg = i > 0 ? messages[i - 1] : undefined;
      const anchorId = prevMsg && prevMsg.role === 'user' ? prevMsg.id : msg.id;
      if (!dividerBeforeMsgId.has(anchorId)) {
        if (engineChanged) {
          const syncedTurns =
            msg.handoffSummary?.syncedTurnCount ?? Math.max(0, userTurnsSeen - 1);
          const targetLabel =
            inferredEngine === 'native'
              ? attribution
              : resolveFriendlyEngineName(inferredEngine, locale, acpAgents);
          dividerBeforeMsgId.set(anchorId, {
            kind: 'engine_switch',
            label: m.composer.handoffSwitchedEngine(targetLabel, syncedTurns)
          });
          dividerEngineByMsgId.set(anchorId, inferredEngine);
        } else {
          const modelLabel =
            inferredEngine === 'native'
              ? attribution
              : formatCompactModelLabel(resolvedModelId) || attribution;
          dividerBeforeMsgId.set(anchorId, {
            kind: 'model_switch',
            label: m.composer.handoffSwitchedModel(modelLabel)
          });
          dividerEngineByMsgId.set(anchorId, inferredEngine);
        }
      }
    }

    if (
      msg.handoffSummary?.handoffMode === 'full_projection' &&
      msg.handoffSummary.syncedTurnCount > 0
    ) {
      const targetEngineLabel =
        inferredEngine === 'native'
          ? attribution
          : resolveFriendlyEngineName(inferredEngine, locale, acpAgents);
      latestSummaryNotice = {
        id: msg.id,
        text: m.composer.summaryHandoffStrip(
          msg.handoffSummary.syncedTurnCount,
          targetEngineLabel
        )
      };
      latestSummaryUserCount = userTurnsSeen;
    } else if (engineChanged || !isFirstAssistant) {
      // Preserve same-user-turn multi-bubble summary notice (even when Native multi-step tool calls
      // increment `msg.turn` within the same user turn) until the next user turn or engine switch.
      const sameUserTurn =
        !engineChanged &&
        latestSummaryNotice !== null &&
        latestSummaryUserCount === userTurnsSeen;
      if (!sameUserTurn && msg.handoffSummary?.handoffMode !== 'full_projection') {
        latestSummaryNotice = null;
        latestSummaryUserCount = undefined;
      }
    }

    prevEngine = inferredEngine;
    prevModel = resolvedModelId;
  }

  return {
    dividerBeforeMsgId,
    dividerEngineByMsgId,
    showAttributionByMsgId,
    attributionLabelByMsgId,
    originEngineByMsgId,
    latestSummaryNotice
  };
}
