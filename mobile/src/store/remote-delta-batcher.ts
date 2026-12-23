import type { EventEnvelope } from '@fugue/protocol';
import { extractArtifactsFromMarkdown } from '../core/mobile-helpers';
import type { MobileChatMessage } from '../core/mobile-types';
import { getHostRetryBinding } from './host-retry-registry';
import { createEmptyHostCache } from './selectors';
import { StreamingDeltaBatcher } from './stream-batcher';
import type { MobileStoreInternals } from './types';

interface DeltaSegmentAccum {
  runId: string;
  turn: number;
  textDelta: string;
  thinkingDelta: string;
  firstTimestamp: number;
  latestTimestamp: number;
}

interface BufferedRemoteAgentDelta {
  sourceDeviceId: string;
  projectId: string;
  agentId: string;
  segments: Map<string, DeltaSegmentAccum>;
}

const batchersByStore = new WeakMap<
  MobileStoreInternals,
  StreamingDeltaBatcher<BufferedRemoteAgentDelta>
>();

function makeAgentKey(sourceDeviceId: string, agentId: string): string {
  return `${sourceDeviceId}\0${agentId}`;
}

function getOrCreateBatcher(
  store: MobileStoreInternals
): StreamingDeltaBatcher<BufferedRemoteAgentDelta> {
  let existing = batchersByStore.get(store);
  if (!existing) {
    existing = new StreamingDeltaBatcher<BufferedRemoteAgentDelta>((_key, batch) => {
      applyBufferedRemoteDeltaBatch(store, batch);
    });
    batchersByStore.set(store, existing);
  }
  return existing;
}

function applyBufferedRemoteDeltaBatch(
  store: MobileStoreInternals,
  batch: BufferedRemoteAgentDelta
): void {
  const { sourceDeviceId, projectId, agentId, segments } = batch;
  if (segments.size === 0) return;

  const cache =
    store.snapshot.hostWorkspaces[sourceDeviceId] ?? createEmptyHostCache(sourceDeviceId);
  const messages = [...(cache.messagesByAgent[agentId] ?? [])];
  let artifacts = [...(cache.artifactsByAgent[agentId] ?? [])];
  const agentsForProject = (cache.agentsByProject[projectId] ?? []).map((a) =>
    a.agentId === agentId ? { ...a, lifecycleState: 'WORKING' as const } : a
  );

  const retryBinding = getHostRetryBinding(store, sourceDeviceId, agentId);

  for (const seg of segments.values()) {
    const boundToRetry =
      Boolean(retryBinding) &&
      (!retryBinding?.activeRunId || retryBinding.activeRunId === seg.runId);
    if (boundToRetry && retryBinding && !retryBinding.activeRunId) {
      retryBinding.activeRunId = seg.runId;
    }
    const streamId = boundToRetry && retryBinding ? retryBinding.targetMsgId : `stream-${agentId}-${seg.runId}-${seg.turn}`;
    const existingIdx = messages.findIndex((m) => m.id === streamId);
    if (existingIdx >= 0) {
      const prev = messages[existingIdx]!;
      const nextText = seg.textDelta ? prev.text + seg.textDelta : prev.text;
      const nextThinking = seg.thinkingDelta
        ? (prev.thinking ?? '') + seg.thinkingDelta
        : prev.thinking;
      const thinkingDurationMs =
        seg.textDelta &&
        prev.thinking &&
        prev.thinkingDurationMs === undefined &&
        prev.startedAt !== undefined
          ? Math.max(0, seg.latestTimestamp - prev.startedAt)
          : prev.thinkingDurationMs;
      messages[existingIdx] = {
        ...prev,
        ...(boundToRetry ? { runId: seg.runId } : {}),
        text: nextText,
        ...(nextThinking !== undefined ? { thinking: nextThinking } : {}),
        ...(thinkingDurationMs !== undefined ? { thinkingDurationMs } : {}),
        streaming: true
      };
      if (seg.textDelta) {
        const extracted = extractArtifactsFromMarkdown(nextText, streamId, seg.latestTimestamp);
        artifacts = [...artifacts.filter((a) => a.messageId !== streamId), ...extracted];
      }
    } else {
      const created: MobileChatMessage = {
        id: streamId,
        projectId,
        agentId,
        runId: seg.runId,
        role: 'assistant',
        turn: seg.turn,
        text: seg.textDelta,
        ...(seg.thinkingDelta ? { thinking: seg.thinkingDelta } : {}),
        streaming: true,
        startedAt: seg.firstTimestamp,
        createdAt: seg.firstTimestamp
      };
      messages.push(created);
      if (seg.textDelta) {
        const extracted = extractArtifactsFromMarkdown(seg.textDelta, streamId, seg.latestTimestamp);
        artifacts = [...artifacts, ...extracted];
      }
    }
  }

  store.updateSnapshot({
    hostWorkspaces: {
      ...store.snapshot.hostWorkspaces,
      [sourceDeviceId]: {
        ...cache,
        agentsByProject: {
          ...cache.agentsByProject,
          ...(agentsForProject.length > 0 ? { [projectId]: agentsForProject } : {})
        },
        messagesByAgent: { ...cache.messagesByAgent, [agentId]: messages },
        artifactsByAgent: { ...cache.artifactsByAgent, [agentId]: artifacts }
      }
    }
  });
}

/**
 * Coalesces high-frequency remote `message.delta` frames into `32ms` batches per agent.
 */
export function enqueueRemoteMessageDelta(
  store: MobileStoreInternals,
  sourceDeviceId: string,
  envelope: EventEnvelope
): void {
  if (envelope.payload.type !== 'message.delta') return;
  const { projectId, agentId, runId, payload, timestamp } = envelope;
  const key = makeAgentKey(sourceDeviceId, agentId);
  const segKey = `${runId}\0${payload.turn}`;
  const incomingSeg: DeltaSegmentAccum = {
    runId,
    turn: payload.turn,
    textDelta: payload.channel === 'text' ? payload.delta : '',
    thinkingDelta: payload.channel === 'thinking' ? payload.delta : '',
    firstTimestamp: timestamp,
    latestTimestamp: timestamp
  };

  getOrCreateBatcher(store).enqueue(
    key,
    {
      sourceDeviceId,
      projectId,
      agentId,
      segments: new Map([[segKey, incomingSeg]])
    },
    (prev, next) => {
      const existing = prev.segments.get(segKey);
      if (existing) {
        existing.textDelta += incomingSeg.textDelta;
        existing.thinkingDelta += incomingSeg.thinkingDelta;
        existing.latestTimestamp = Math.max(existing.latestTimestamp, incomingSeg.latestTimestamp);
      } else {
        prev.segments.set(segKey, incomingSeg);
      }
      prev.projectId = next.projectId;
      return prev;
    }
  );
}

/**
 * Synchronously flushes any buffered deltas for an agent before applying subsequent non-delta events.
 */
export function flushRemoteDeltasForAgent(
  store: MobileStoreInternals,
  sourceDeviceId: string,
  agentId: string
): void {
  batchersByStore.get(store)?.flushKey(makeAgentKey(sourceDeviceId, agentId));
}

export function flushAllRemoteDeltas(store: MobileStoreInternals): void {
  batchersByStore.get(store)?.flushAll();
}

export function cancelAllRemoteDeltas(store: MobileStoreInternals): void {
  batchersByStore.get(store)?.cancelAll();
}
