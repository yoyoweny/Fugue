import type { ChatFileAttachment, ChatImageAttachment, MessageOriginEngineType } from '@fugue/protocol';
import type {
  ExtendedSyncedConversationMessagePayload,
  MobileChatMessage,
  MobileMessageResponseVersion,
  MobileReferencedPeerSnapshot,
  MobileSyncedResponseVersion
} from '../core/mobile-types';

export function buildMessageAttachmentsMeta(msg: {
  attachments?: readonly ChatImageAttachment[];
  fileAttachments?: readonly ChatFileAttachment[];
}): Array<{ id: string; fileName?: string; mimeType?: string }> {
  return [
    ...(msg.attachments ?? []).map((img, i) => ({
      id: img.id ?? `img_${i}`,
      ...(img.fileName ? { fileName: img.fileName } : {}),
      mimeType: img.mimeType
    })),
    ...(msg.fileAttachments ?? []).map((f) => ({
      id: f.id,
      fileName: f.fileName,
      ...(f.mimeType ? { mimeType: f.mimeType } : {})
    }))
  ];
}

function toSyncedResponseVersion(v: MobileMessageResponseVersion): MobileSyncedResponseVersion {
  const engineType =
    v.originEngineType && v.originEngineType !== 'direct' ? v.originEngineType : undefined;
  return {
    id: v.id,
    text: v.text,
    ...(v.thinking ? { thinking: v.thinking } : {}),
    ...(engineType ? { engineType } : {}),
    ...(v.originModelId || v.modelId ? { modelId: v.originModelId || v.modelId } : {}),
    createdAt: v.createdAt
  };
}

/**
 * Serializes a mobile message for Cloud E2EE sync preserving peer metadata, attachments meta,
 * and alternate engine versions cleanly.
 */
export function serializeMobileMessageForSync(params: {
  msg: MobileChatMessage;
  conversationId: string;
  deviceId: string;
  originEngineTypeFallback?: MessageOriginEngineType;
}): ExtendedSyncedConversationMessagePayload {
  const { msg, conversationId, deviceId, originEngineTypeFallback } = params;
  const msgTs = msg.calibratedTsMs ?? msg.createdAt;
  const originEngineType = msg.originEngineType ?? originEngineTypeFallback;
  const originModelId = msg.originModelId ?? msg.modelId;
  const attachmentsMeta = buildMessageAttachmentsMeta(msg);
  const responseVersions =
    msg.responseVersions && msg.responseVersions.length > 0
      ? msg.responseVersions.map(toSyncedResponseVersion)
      : undefined;

  return {
    messageId: msg.id,
    conversationId,
    role: msg.role === 'user' ? 'user' : 'assistant',
    text: msg.text,
    ...(msg.modelId ? { modelId: msg.modelId } : {}),
    ...(originEngineType ? { originEngineType } : {}),
    ...(originModelId ? { originModelId } : {}),
    ...(msg.handoffSummary ? { handoffSummary: msg.handoffSummary } : {}),
    ...(attachmentsMeta.length > 0 ? { attachmentsMeta } : {}),
    ...(msg.referencedPeers && msg.referencedPeers.length > 0
      ? { referencedPeers: msg.referencedPeers }
      : {}),
    ...(msg.peerOrigin ? { peerOrigin: msg.peerOrigin } : {}),
    ...(msg.peerHandoff ? { peerHandoff: msg.peerHandoff } : {}),
    ...(responseVersions ? { responseVersions } : {}),
    calibratedTsMs: msgTs,
    sourceDeviceId: msg.sourceDeviceId ?? deviceId
  };
}

/**
 * Restores rich peer metadata, attachment placeholders, and response versions onto a hydrated `MobileChatMessage`.
 */
export function extractRichSyncFields(
  payload: Partial<ExtendedSyncedConversationMessagePayload>
): {
  fileAttachments?: ChatFileAttachment[];
  referencedPeers?: MobileReferencedPeerSnapshot[];
  peerOrigin?: MobileChatMessage['peerOrigin'];
  peerHandoff?: MobileChatMessage['peerHandoff'];
  responseVersions?: MobileMessageResponseVersion[];
  activeVersionIndex?: number;
} {
  const metaDocs: ChatFileAttachment[] = (payload.attachmentsMeta ?? [])
    .filter((m) => !m.mimeType?.startsWith('image/'))
    .map((m) => ({
      id: m.id,
      fileName: m.fileName ?? 'attachment.txt',
      ...(m.mimeType ? { mimeType: m.mimeType } : {}),
      format: m.fileName?.endsWith('.md') ? ('markdown' as const) : ('text' as const),
      textContent: '',
      truncated: false
    }));

  const responseVersions: MobileMessageResponseVersion[] | undefined =
    payload.responseVersions && payload.responseVersions.length > 0
      ? payload.responseVersions.map((v) => ({
          id: v.id,
          text: v.text,
          ...(v.thinking ? { thinking: v.thinking } : {}),
          ...(v.engineType ? { originEngineType: v.engineType } : {}),
          ...(v.modelId ? { modelId: v.modelId, originModelId: v.modelId } : {}),
          createdAt: v.createdAt
        }))
      : undefined;

  return {
    ...(metaDocs.length > 0 ? { fileAttachments: metaDocs } : {}),
    ...(payload.referencedPeers && payload.referencedPeers.length > 0
      ? { referencedPeers: payload.referencedPeers }
      : {}),
    ...(payload.peerOrigin ? { peerOrigin: payload.peerOrigin } : {}),
    ...(payload.peerHandoff ? { peerHandoff: payload.peerHandoff } : {}),
    ...(responseVersions
      ? { responseVersions, activeVersionIndex: responseVersions.length - 1 }
      : {})
  };
}
