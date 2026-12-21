import {
  formatEngineAttribution,
  getEngineDisplayName,
  isGenericEngineModelAlias
} from '@fugue/client-core';
import type { MessageOriginEngineType } from '@fugue/protocol';
import type { MobileChatMessage } from '../../core/mobile-types';
import { formatCompactModelShortName, type ResolvedMobileLocale } from '../../i18n/mobile-i18n';

export interface MobileHandoffDividerInfo {
  kind: 'engine_switch' | 'model_switch';
  label: string;
}

export interface MobileHandoffDisplayModel {
  dividerBeforeMsgId: ReadonlyMap<string, MobileHandoffDividerInfo>;
  showAttributionByMsgId: ReadonlyMap<string, boolean>;
  attributionLabelByMsgId: ReadonlyMap<string, string>;
  latestSummaryNotice: { id: string; text: string } | null;
}

function formatReadableModel(modelId?: string): string {
  const clean = modelId?.trim();
  if (!clean) return '';
  return formatCompactModelShortName(clean);
}

function resolveMessageOrigin(
  msg: MobileChatMessage,
  fallbackEngineType?: MessageOriginEngineType
): { engineType?: MessageOriginEngineType; modelId?: string } {
  const engineType = msg.originEngineType ?? fallbackEngineType;
  const rawModel = msg.originModelId?.trim() || msg.modelId?.trim();
  const specificModel =
    rawModel && (!engineType || !isGenericEngineModelAlias(engineType, rawModel))
      ? rawModel
      : undefined;
  return {
    ...(engineType ? { engineType } : {}),
    ...(specificModel ? { modelId: specificModel } : {})
  };
}

function formatLocalizedEngineName(engineType: MessageOriginEngineType, zh: boolean): string {
  if (engineType === 'direct') return zh ? '随身直连' : 'Pocket Direct';
  if (engineType === 'native') return zh ? '电脑直连' : 'Fugue Native';
  if (engineType === 'acp:gemini') return 'Gemini';
  return getEngineDisplayName(engineType).replace(/\s+CLI$/i, '');
}

/**
 * Quiet inline handoff divider & differential assistant attribution (`mobile-v1-spec` §5).
 * Mirrors `apps/desktop/src/components/chat-stage/handoff-display.ts`.
 */
export function computeMobileHandoffDisplay(
  messages: readonly MobileChatMessage[],
  locale: ResolvedMobileLocale,
  defaultEngineType?: MessageOriginEngineType
): MobileHandoffDisplayModel {
  const dividerBeforeMsgId = new Map<string, MobileHandoffDividerInfo>();
  const showAttributionByMsgId = new Map<string, boolean>();
  const attributionLabelByMsgId = new Map<string, string>();
  let latestSummaryNotice: { id: string; text: string } | null = null;
  const zh = locale === 'zh-CN';

  let lastAssistantOrigin: { engineType?: MessageOriginEngineType; modelId?: string } | null = null;
  let precedingUserTurnCount = 0;

  for (let i = 0; i < messages.length; i += 1) {
    const msg = messages[i]!;
    if (msg.role === 'user') {
      precedingUserTurnCount += 1;
      continue;
    }
    if (msg.role !== 'assistant') continue;

    const origin = resolveMessageOrigin(msg, defaultEngineType);
    const engineType = origin.engineType;
    const modelId = origin.modelId;
    const compactModel = formatReadableModel(modelId);
    const attributionModel = compactModel || modelId;
    const attributionLabel =
      engineType === 'direct' || engineType === 'native' || engineType === 'acp:gemini'
        ? attributionModel
          ? `${formatLocalizedEngineName(engineType, zh)} · ${attributionModel}`
          : formatLocalizedEngineName(engineType, zh)
        : engineType
          ? formatEngineAttribution(engineType, attributionModel)
          : (compactModel || '');

    if (attributionLabel) {
      attributionLabelByMsgId.set(msg.id, attributionLabel);
    }

    const isFirstAssistant = lastAssistantOrigin === null;
    const engineChanged = Boolean(
      !isFirstAssistant &&
        engineType &&
        lastAssistantOrigin?.engineType &&
        engineType !== lastAssistantOrigin.engineType
    );
    const modelChanged = Boolean(
      !isFirstAssistant &&
        !engineChanged &&
        modelId &&
        lastAssistantOrigin?.modelId &&
        modelId !== lastAssistantOrigin.modelId
    );

    if (isFirstAssistant || engineChanged || modelChanged) {
      showAttributionByMsgId.set(msg.id, true);
    }

    if (engineChanged && engineType) {
      latestSummaryNotice = null;
      const anchorId = messages[i - 1]?.role === 'user' ? messages[i - 1]!.id : msg.id;
      const engineName = formatLocalizedEngineName(engineType, zh);
      const label = zh
        ? `已切换至 ${engineName} · 已接续 ${Math.max(1, precedingUserTurnCount - 1)} 轮对话`
        : `Switched to ${engineName} · ${Math.max(1, precedingUserTurnCount - 1)} turns continued`;
      dividerBeforeMsgId.set(anchorId, { kind: 'engine_switch', label });
    } else if (modelChanged && compactModel) {
      const anchorId = messages[i - 1]?.role === 'user' ? messages[i - 1]!.id : msg.id;
      const label = zh ? `已切换模型至 ${compactModel}` : `Switched model to ${compactModel}`;
      dividerBeforeMsgId.set(anchorId, { kind: 'model_switch', label });
    }

    const summary = msg.handoffSummary;
    if (summary && summary.syncedTurnCount > 0 && summary.handoffMode === 'full_projection' && engineType) {
      const engineName = formatLocalizedEngineName(engineType, zh);
      latestSummaryNotice = {
        id: `${msg.id}:${summary.syncedTurnCount}:${engineType}`,
        text: zh
          ? `已整理前 ${summary.syncedTurnCount} 轮要点接续给 ${engineName}（完整记录保留）`
          : `Summarized earlier ${summary.syncedTurnCount} turns for ${engineName} (full history kept)`
      };
    }

    if (engineType || modelId) {
      lastAssistantOrigin = { engineType, modelId };
    }
  }

  return {
    dividerBeforeMsgId,
    showAttributionByMsgId,
    attributionLabelByMsgId,
    latestSummaryNotice
  };
}
