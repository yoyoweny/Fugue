import { useEffect, useMemo, useState, type ReactNode } from 'react';
import {
  ArrowRight,
  CaretLeft,
  CaretRight,
  Pause,
  Play,
  SkipBack,
  X
} from '@phosphor-icons/react';
import type {
  SwarmBoardEntry,
  SwarmSessionSnapshot,
  SwarmWorkerState,
  SwarmWorkerStatus
} from '@fugue/protocol';
import type { EffectiveLocale } from '../i18n';

export interface SwarmHiveNode {
  id: string;
  kind: 'coordinator' | 'worker';
  label: string;
  subLabel: string;
  state: SwarmWorkerState | 'coordinator';
  x: number;
  y: number;
  radius: number;
  worker?: SwarmWorkerStatus;
}

export interface SwarmHiveEdge {
  id: string;
  fromId: string;
  toId: string;
  kind: 'sent' | 'waiting';
}

export interface SwarmHiveStepSnapshot {
  stepIndex: number;
  totalSteps: number;
  isLive: boolean;
  activeEntry?: SwarmBoardEntry;
  nodes: SwarmHiveNode[];
  edges: SwarmHiveEdge[];
  doneWorkerCount: number;
  activeSenderId?: string;
  activeRecipientIds: string[];
}

export interface SwarmHiveGraphProps {
  session: SwarmSessionSnapshot;
  locale: EffectiveLocale;
  onSelectWorker: (worker: SwarmWorkerStatus) => void;
}

const HEX_RADIUS_STANDARD = 44;
const HEX_RADIUS_DENSE = 38;
const HEX_GAP = 10;
const SQRT3 = Math.sqrt(3);

/**
 * Computes flat-top SVG polygon vertex string for a hexagon centered at `(cx, cy)`.
 */
export function computeSwarmHiveHexPoints(cx: number, cy: number, radius: number): string {
  const points: string[] = [];
  for (let i = 0; i < 6; i += 1) {
    const angleRad = (Math.PI / 180) * (60 * i);
    const x = cx + radius * Math.cos(angleRad);
    const y = cy + radius * Math.sin(angleRad);
    points.push(`${x.toFixed(1)},${y.toFixed(1)}`);
  }
  return points.join(' ');
}

function getWorkerHexOffsets(count: number, radius: number, gap: number): Array<[number, number]> {
  const height = SQRT3 * radius;
  const stepY = height + gap;
  const stepX = 1.5 * radius + gap * 0.866;
  const halfY = stepY * 0.5;

  const N: [number, number] = [0, -stepY];
  const NE: [number, number] = [stepX, -halfY];
  const SE: [number, number] = [stepX, halfY];
  const S: [number, number] = [0, stepY];
  const SW: [number, number] = [-stepX, halfY];
  const NW: [number, number] = [-stepX, -halfY];
  const E_OUTER: [number, number] = [stepX * 2, 0];
  const W_OUTER: [number, number] = [-stepX * 2, 0];

  if (count <= 1) {
    return [N];
  }
  if (count === 2) {
    return [NW, NE];
  }
  if (count === 3) {
    // Classic honeycomb Y-triad around Coordinator (Top + Bottom-Left + Bottom-Right)
    return [N, SW, SE];
  }
  if (count === 4) {
    return [NW, NE, SW, SE];
  }
  if (count === 5) {
    return [N, NE, SE, SW, NW];
  }
  if (count === 6) {
    return [N, NE, SE, S, SW, NW];
  }
  if (count === 7) {
    return [N, NE, SE, S, SW, NW, E_OUTER];
  }
  const base: Array<[number, number]> = [N, NE, SE, S, SW, NW, E_OUTER, W_OUTER];
  for (let i = base.length; i < count; i += 1) {
    const ringAngle = ((i - 8) / Math.max(1, count - 8)) * Math.PI * 2;
    base.push([Math.cos(ringAngle) * stepX * 2.2, Math.sin(ringAngle) * stepY * 1.9]);
  }
  return base.slice(0, count);
}

function extractEntryMentions(entry: SwarmBoardEntry): string[] {
  const found = new Set<string>();
  for (const raw of entry.mentions ?? []) {
    const clean = raw.replace(/^@+/, '').trim().toLowerCase();
    if (clean) {
      found.add(clean);
    }
  }
  const regex = /@([a-zA-Z0-9_-]+)/g;
  let match: RegExpExecArray | null = regex.exec(entry.content);
  while (match !== null) {
    const name = match[1]?.trim().toLowerCase();
    if (name) {
      found.add(name);
    }
    match = regex.exec(entry.content);
  }
  return Array.from(found);
}

function shortenModelId(modelId: string): string {
  const trimmed = modelId.trim();
  if (trimmed.length <= 12) {
    return trimmed;
  }
  const slashIdx = trimmed.lastIndexOf('/');
  const leaf = slashIdx >= 0 ? trimmed.slice(slashIdx + 1) : trimmed;
  return leaf.length <= 12 ? leaf : `${leaf.slice(0, 11)}…`;
}

function shortenLabel(label: string, maxChars = 14): string {
  const trimmed = label.trim();
  return trimmed.length <= maxChars ? trimmed : `${trimmed.slice(0, maxChars - 1)}…`;
}

function resolveAuthorNodeId(entry: SwarmBoardEntry, session: SwarmSessionSnapshot): string {
  if (
    entry.authorAgentId === session.coordinatorAgentId ||
    entry.authorName.trim().toLowerCase() === 'coordinator'
  ) {
    return 'coordinator';
  }
  const byId = session.workers.find((w) => w.agentId === entry.authorAgentId);
  if (byId) {
    return byId.agentId;
  }
  const byName = session.workers.find(
    (w) => w.name.trim().toLowerCase() === entry.authorName.trim().toLowerCase()
  );
  return byName ? byName.agentId : 'coordinator';
}

function resolveMentionRecipientIds(
  mentions: readonly string[],
  senderId: string,
  session: SwarmSessionSnapshot
): string[] {
  const targets = new Set<string>();
  for (const mention of mentions) {
    if (mention === 'all') {
      for (const worker of session.workers) {
        if (worker.agentId !== senderId) {
          targets.add(worker.agentId);
        }
      }
      if (senderId !== 'coordinator') {
        targets.add('coordinator');
      }
      continue;
    }
    if (mention === 'coordinator') {
      if (senderId !== 'coordinator') {
        targets.add('coordinator');
      }
      continue;
    }
    const exact = session.workers.find((w) => w.name.trim().toLowerCase() === mention);
    if (exact && exact.agentId !== senderId) {
      targets.add(exact.agentId);
      continue;
    }
    // Prefix group match (e.g. @worker matches worker-1, worker-2)
    for (const w of session.workers) {
      if (w.agentId !== senderId && w.name.trim().toLowerCase().startsWith(`${mention}-`)) {
        targets.add(w.agentId);
      }
    }
  }

  // Unaddressed worker post reports back toward the coordinator hub
  if (targets.size === 0 && senderId !== 'coordinator') {
    targets.add('coordinator');
  }

  return Array.from(targets);
}

/**
 * Pure deterministic snapshot builder for the Swarm Hive SVG graph at any timeline step.
 */
export function buildSwarmHiveStepSnapshot(
  session: SwarmSessionSnapshot,
  requestedStepIndex: number
): SwarmHiveStepSnapshot {
  const totalSteps = session.boardMessages.length;
  const maxIdx = Math.max(0, totalSteps - 1);
  const stepIndex = Math.max(0, Math.min(maxIdx, Math.floor(requestedStepIndex)));
  const isLive = totalSteps === 0 || stepIndex === maxIdx;
  const activeEntry = totalSteps > 0 ? session.boardMessages[stepIndex] : undefined;

  const activeSenderId = activeEntry ? resolveAuthorNodeId(activeEntry, session) : undefined;
  const activeRecipientIds =
    activeEntry && activeSenderId
      ? resolveMentionRecipientIds(extractEntryMentions(activeEntry), activeSenderId, session)
      : [];

  // Derive point-in-time worker states (and promote finished `waiting` workers with `[done]` in Live mode)
  const workerStateById = new Map<string, SwarmWorkerState>();
  const doneAtStep = new Set<string>();
  const activeAtStep = new Set<string>();
  const scanEnd = totalSteps > 0 ? (isLive ? totalSteps - 1 : stepIndex) : -1;
  for (let i = 0; i <= scanEnd; i += 1) {
    const entry = session.boardMessages[i];
    if (!entry) {
      continue;
    }
    const authorId = resolveAuthorNodeId(entry, session);
    const mentions = extractEntryMentions(entry);
    const recipients = resolveMentionRecipientIds(mentions, authorId, session);
    if (authorId !== 'coordinator') {
      if (/\[done\]/i.test(entry.content)) {
        doneAtStep.add(authorId);
        activeAtStep.delete(authorId);
      } else {
        activeAtStep.add(authorId);
      }
    }
    for (const recipientId of recipients) {
      if (recipientId !== 'coordinator') {
        doneAtStep.delete(recipientId);
        activeAtStep.add(recipientId);
      }
    }
  }

  if (isLive) {
    for (const worker of session.workers) {
      const promotedState: SwarmWorkerState =
        worker.state === 'waiting' && doneAtStep.has(worker.agentId) ? 'done' : worker.state;
      workerStateById.set(worker.agentId, promotedState);
    }
  } else {
    for (const worker of session.workers) {
      if (doneAtStep.has(worker.agentId)) {
        workerStateById.set(worker.agentId, 'done');
      } else if (
        worker.agentId === activeSenderId ||
        activeRecipientIds.includes(worker.agentId) ||
        activeAtStep.has(worker.agentId)
      ) {
        workerStateById.set(worker.agentId, 'working');
      } else {
        workerStateById.set(worker.agentId, 'waiting');
      }
    }
  }

  let doneWorkerCount = 0;
  for (const worker of session.workers) {
    if (workerStateById.get(worker.agentId) === 'done') {
      doneWorkerCount += 1;
    }
  }

  const hexRadius = session.workers.length > 6 ? HEX_RADIUS_DENSE : HEX_RADIUS_STANDARD;
  const offsets = getWorkerHexOffsets(session.workers.length, hexRadius, HEX_GAP);
  const nodes: SwarmHiveNode[] = [
    {
      id: 'coordinator',
      kind: 'coordinator',
      label: 'Coordinator',
      subLabel:
        session.workers.length > 0 ? `${doneWorkerCount}/${session.workers.length} done` : 'Lead',
      state: 'coordinator',
      x: 0,
      y: 0,
      radius: hexRadius
    }
  ];

  session.workers.forEach((worker, idx) => {
    const [x, y] = offsets[idx] ?? [0, -(SQRT3 * hexRadius + HEX_GAP)];
    nodes.push({
      id: worker.agentId,
      kind: 'worker',
      label: worker.name,
      subLabel: shortenModelId(worker.modelId),
      state: workerStateById.get(worker.agentId) ?? worker.state,
      x,
      y,
      radius: hexRadius,
      worker
    });
  });

  const edges: SwarmHiveEdge[] = [];
  const edgeKeys = new Set<string>();

  if (activeSenderId) {
    for (const toId of activeRecipientIds) {
      if (toId === activeSenderId) {
        continue;
      }
      const key = `sent:${activeSenderId}->${toId}`;
      if (!edgeKeys.has(key)) {
        edgeKeys.add(key);
        edges.push({
          id: key,
          fromId: activeSenderId,
          toId,
          kind: 'sent'
        });
      }
    }
  }

  // Identify pending waiting-on links: a waiting worker whose last post mentioned an active peer
  if (totalSteps > 0) {
    const lastEntryByAuthor = new Map<string, SwarmBoardEntry>();
    for (let i = 0; i <= stepIndex; i += 1) {
      const entry = session.boardMessages[i];
      if (entry) {
        lastEntryByAuthor.set(resolveAuthorNodeId(entry, session), entry);
      }
    }
    for (const worker of session.workers) {
      if (workerStateById.get(worker.agentId) !== 'waiting') {
        continue;
      }
      const lastPost = lastEntryByAuthor.get(worker.agentId);
      if (!lastPost || /\[done\]/i.test(lastPost.content)) {
        continue;
      }
      const recipients = resolveMentionRecipientIds(
        extractEntryMentions(lastPost),
        worker.agentId,
        session
      );
      for (const toId of recipients) {
        if (toId === worker.agentId) {
          continue;
        }
        const alreadySent = edgeKeys.has(`sent:${worker.agentId}->${toId}`);
        const waitKey = `waiting:${worker.agentId}->${toId}`;
        if (!alreadySent && !edgeKeys.has(waitKey)) {
          edgeKeys.add(waitKey);
          edges.push({
            id: waitKey,
            fromId: worker.agentId,
            toId,
            kind: 'waiting'
          });
        }
      }
    }
  }

  return {
    stepIndex,
    totalSteps,
    isLive,
    ...(activeEntry ? { activeEntry } : {}),
    nodes,
    edges,
    doneWorkerCount,
    ...(activeSenderId ? { activeSenderId } : {}),
    activeRecipientIds
  };
}

function formatDurationCompact(startMs: number, endMs: number, isZh: boolean): string {
  const diffSec = Math.max(0, Math.floor((endMs - startMs) / 1000));
  if (diffSec < 60) {
    return isZh ? `${diffSec} 秒` : `${diffSec}s`;
  }
  const mins = Math.floor(diffSec / 60);
  if (mins < 60) {
    const secs = diffSec % 60;
    return isZh ? `${mins} 分 ${secs} 秒` : `${mins}m ${secs}s`;
  }
  const hours = Math.floor(mins / 60);
  const remMins = mins % 60;
  return isZh ? `${hours} 小时 ${remMins} 分` : `${hours}h ${remMins}m`;
}

function formatEntryTime(ts: number): string {
  return new Date(ts).toLocaleTimeString([], {
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false
  });
}

function renderHighlightedMentions(text: string): ReactNode {
  const parts = text.split(/(@[a-zA-Z0-9_-]+)/g);
  return parts.map((part, idx) =>
    part.startsWith('@') && part.length > 1 ? (
      <span key={idx} className="font-medium text-[var(--accent-ink)]">
        {part}
      </span>
    ) : (
      <span key={idx}>{part}</span>
    )
  );
}

function buildCurvedEdgePath(from: SwarmHiveNode, to: SwarmHiveNode): string {
  const dx = to.x - from.x;
  const dy = to.y - from.y;
  const dist = Math.hypot(dx, dy) || 1;
  const ux = dx / dist;
  const uy = dy / dist;

  // Anchor start & end cleanly on hex perimeters so arrowheads never overlap inner labels
  const startOffset = from.radius * 0.84;
  const endOffset = to.radius * 0.84;
  const x1 = from.x + ux * startOffset;
  const y1 = from.y + uy * startOffset;
  const x2 = to.x - ux * endOffset;
  const y2 = to.y - uy * endOffset;

  // Gentle perpendicular arc offset
  const mx = (x1 + x2) / 2;
  const my = (y1 + y2) / 2;
  const curveOffset = Math.min(18, dist * 0.14);
  const cx = mx - uy * curveOffset;
  const cy = my + ux * curveOffset;

  return `M ${x1.toFixed(1)} ${y1.toFixed(1)} Q ${cx.toFixed(1)} ${cy.toFixed(1)} ${x2.toFixed(1)} ${y2.toFixed(1)}`;
}

export function SwarmHiveGraph({ session, locale, onSelectWorker }: SwarmHiveGraphProps) {
  const isZh = locale === 'zh-CN';
  const totalSteps = session.boardMessages.length;

  // null = pinned to Live tail; number = scrubbed historical step index
  const [pinnedStep, setPinnedStep] = useState<number | null>(null);
  const [playing, setPlaying] = useState(false);
  const [playbackSpeed, setPlaybackSpeed] = useState<1 | 2>(1);
  const [inspectedWorkerId, setInspectedWorkerId] = useState<string | null>(null);

  // Reset scrubbing & selection when switching to a different Swarm session
  useEffect(() => {
    setPinnedStep(null);
    setPlaying(false);
    setInspectedWorkerId(null);
  }, [session.swarmId]);

  const effectiveStepIndex =
    pinnedStep === null ? Math.max(0, totalSteps - 1) : Math.min(pinnedStep, Math.max(0, totalSteps - 1));

  // Playback timer stepping through board messages (950ms at 1×, 475ms at 2×)
  useEffect(() => {
    if (!playing || totalSteps <= 1) {
      return;
    }
    const stepMs = playbackSpeed === 2 ? 475 : 950;
    const timer = setInterval(() => {
      setPinnedStep((prev) => {
        const current = prev === null ? 0 : prev;
        const next = current + 1;
        if (next >= totalSteps - 1) {
          setPlaying(false);
          return null;
        }
        return next;
      });
    }, stepMs);
    return () => clearInterval(timer);
  }, [playing, playbackSpeed, totalSteps]);

  const snapshot = useMemo(
    () => buildSwarmHiveStepSnapshot(session, effectiveStepIndex),
    [session, effectiveStepIndex]
  );

  const nodeById = useMemo(
    () => new Map(snapshot.nodes.map((node) => [node.id, node])),
    [snapshot.nodes]
  );

  const viewBox = useMemo(() => {
    let minX = -HEX_RADIUS_STANDARD;
    let maxX = HEX_RADIUS_STANDARD;
    let minY = -HEX_RADIUS_STANDARD;
    let maxY = HEX_RADIUS_STANDARD;
    for (const node of snapshot.nodes) {
      minX = Math.min(minX, node.x - node.radius);
      maxX = Math.max(maxX, node.x + node.radius);
      minY = Math.min(minY, node.y - node.radius * 0.92);
      maxY = Math.max(maxY, node.y + node.radius * 0.92);
    }
    const padX = 24;
    const padY = 20;
    const width = Math.max(260, maxX - minX + padX * 2);
    const height = Math.max(220, maxY - minY + padY * 2);
    return `${(minX - padX).toFixed(1)} ${(minY - padY).toFixed(1)} ${width.toFixed(1)} ${height.toFixed(1)}`;
  }, [snapshot.nodes]);

  const inspectedWorker = useMemo(
    () =>
      inspectedWorkerId
        ? (session.workers.find((w) => w.agentId === inspectedWorkerId) ?? null)
        : null,
    [session.workers, inspectedWorkerId]
  );

  const firstTs = session.boardMessages[0]?.timestamp ?? session.createdAt;
  const lastTs =
    session.boardMessages[totalSteps - 1]?.timestamp ?? session.updatedAt ?? session.createdAt;
  const durationLabel = formatDurationCompact(firstTs, lastTs, isZh);

  const handleTogglePlay = () => {
    if (totalSteps <= 1) {
      return;
    }
    if (playing) {
      setPlaying(false);
      return;
    }
    if (snapshot.isLive) {
      setPinnedStep(0);
    }
    setPlaying(true);
  };

  const handleStepReset = () => {
    setPlaying(false);
    if (totalSteps > 0) {
      setPinnedStep(0);
    }
  };

  const handleStepPrev = () => {
    setPlaying(false);
    if (totalSteps <= 1) {
      return;
    }
    setPinnedStep(Math.max(0, effectiveStepIndex - 1));
  };

  const handleStepNext = () => {
    setPlaying(false);
    if (totalSteps <= 1) {
      return;
    }
    const next = effectiveStepIndex + 1;
    setPinnedStep(next >= totalSteps - 1 ? null : next);
  };

  const handleJumpLive = () => {
    setPlaying(false);
    setPinnedStep(null);
  };

  const getHexStroke = (node: SwarmHiveNode): { stroke: string; strokeWidth: number; dash?: string } => {
    const isSelected =
      (node.kind === 'worker' && node.id === inspectedWorkerId) ||
      node.id === snapshot.activeSenderId;
    const isRecipient = snapshot.activeRecipientIds.includes(node.id);

    if (node.kind === 'coordinator') {
      if (isSelected || isRecipient) {
        return { stroke: 'var(--accent-ink)', strokeWidth: 2 };
      }
      if (snapshot.doneWorkerCount > 0 && snapshot.doneWorkerCount === session.workers.length) {
        return { stroke: 'var(--tone-emerald)', strokeWidth: 1.75 };
      }
      return { stroke: 'var(--edge-subtle)', strokeWidth: 1.5 };
    }

    if (isSelected || isRecipient) {
      return { stroke: 'var(--accent-ink)', strokeWidth: 2 };
    }
    if (node.state === 'done' || node.state === 'working') {
      return { stroke: 'var(--tone-emerald)', strokeWidth: 1.75 };
    }
    if (node.state === 'stopped' || node.state === 'error') {
      return { stroke: 'var(--tone-rose)', strokeWidth: 1.6 };
    }
    return { stroke: 'var(--edge-subtle)', strokeWidth: 1.25 };
  };

  const getStatusDotColor = (state: SwarmHiveNode['state']): string => {
    if (state === 'coordinator') {
      return session.status === 'active' ? 'var(--tone-emerald)' : 'var(--ink-muted)';
    }
    if (state === 'working' || state === 'done') {
      return 'var(--tone-emerald)';
    }
    if (state === 'stopped' || state === 'error') {
      return 'var(--tone-rose)';
    }
    return 'var(--ink-muted)';
  };

  return (
    <div
      data-testid="swarm-hive-graph"
      className="flex min-h-0 flex-1 flex-col overflow-hidden"
    >
      {/* Compact Timeline Scrubber Bar */}
      <div className="shrink-0 border-b border-[var(--edge-whisper)] px-3.5 py-2.5">
        <div className="flex items-center gap-2">
          <div className="flex shrink-0 items-center gap-0.5">
            <button
              type="button"
              disabled={totalSteps <= 1 || effectiveStepIndex === 0}
              onClick={handleStepReset}
              aria-label={isZh ? '跳到第 1 条' : 'First post'}
              className="inline-flex h-6 w-6 items-center justify-center rounded-md text-[var(--ink-muted)] hover:bg-[var(--surface-hover)] hover:text-[var(--ink-primary)] disabled:opacity-35 transition-colors cursor-pointer"
            >
              <SkipBack size={12} weight="fill" aria-hidden="true" />
            </button>
            <button
              type="button"
              disabled={totalSteps <= 1 || effectiveStepIndex === 0}
              onClick={handleStepPrev}
              aria-label={isZh ? '上一条' : 'Previous post'}
              className="inline-flex h-6 w-6 items-center justify-center rounded-md text-[var(--ink-muted)] hover:bg-[var(--surface-hover)] hover:text-[var(--ink-primary)] disabled:opacity-35 transition-colors cursor-pointer"
            >
              <CaretLeft size={12} weight="bold" aria-hidden="true" />
            </button>
            <button
              type="button"
              disabled={totalSteps <= 1}
              onClick={handleTogglePlay}
              aria-label={playing ? (isZh ? '暂停回放' : 'Pause playback') : isZh ? '播放时间线' : 'Play timeline'}
              className="inline-flex h-6 w-6 items-center justify-center rounded-md bg-[var(--surface-field)] text-[var(--ink-primary)] hover:bg-[var(--surface-active)] disabled:opacity-35 transition-colors cursor-pointer"
            >
              {playing ? (
                <Pause size={11} weight="fill" aria-hidden="true" />
              ) : (
                <Play size={11} weight="fill" aria-hidden="true" />
              )}
            </button>
            <button
              type="button"
              disabled={totalSteps <= 1 || snapshot.isLive}
              onClick={handleStepNext}
              aria-label={isZh ? '下一条' : 'Next post'}
              className="inline-flex h-6 w-6 items-center justify-center rounded-md text-[var(--ink-muted)] hover:bg-[var(--surface-hover)] hover:text-[var(--ink-primary)] disabled:opacity-35 transition-colors cursor-pointer"
            >
              <CaretRight size={12} weight="bold" aria-hidden="true" />
            </button>
          </div>

          <input
            type="range"
            aria-label={isZh ? '协作时间线进度' : 'Swarm timeline scrubber'}
            min={0}
            max={Math.max(0, totalSteps - 1)}
            value={effectiveStepIndex}
            disabled={totalSteps <= 1}
            onChange={(e) => {
              const next = Number(e.target.value);
              setPlaying(false);
              setPinnedStep(next >= totalSteps - 1 ? null : next);
            }}
            className="h-1 flex-1 accent-[var(--ink-primary)] cursor-pointer disabled:opacity-35"
          />

          <button
            type="button"
            onClick={handleJumpLive}
            className={`inline-flex shrink-0 items-center gap-1.5 rounded-md px-2 py-0.5 font-mono text-[11px] font-medium transition-colors cursor-pointer ${
              snapshot.isLive
                ? 'text-[var(--tone-emerald)]'
                : 'text-[var(--ink-muted)] hover:bg-[var(--surface-hover)] hover:text-[var(--ink-primary)]'
            }`}
          >
            <span
              className={`h-1.5 w-1.5 rounded-full ${
                snapshot.isLive ? 'bg-[var(--tone-emerald)]' : 'bg-[var(--ink-muted)] opacity-60'
              }`}
              aria-hidden="true"
            />
            <span>{isZh ? '实时' : 'Live'}</span>
          </button>
        </div>

        <div className="mt-1.5 flex items-center justify-between gap-2 font-mono text-[11px] tabular-nums text-[var(--ink-muted)]">
          <span>
            {isZh
              ? `${totalSteps} 条动态 · 历时 ${durationLabel}`
              : `${totalSteps} ${totalSteps === 1 ? 'post' : 'posts'} · over ${durationLabel}`}
            {snapshot.activeEntry ? ` · #${snapshot.activeEntry.seq}` : ''}
          </span>
          <button
            type="button"
            disabled={totalSteps <= 1}
            onClick={() => setPlaybackSpeed((s) => (s === 1 ? 2 : 1))}
            aria-label={isZh ? '切换回放速度' : 'Toggle playback speed'}
            className="rounded px-1.5 py-0.5 text-[10.5px] font-medium text-[var(--ink-secondary)] hover:bg-[var(--surface-hover)] hover:text-[var(--ink-primary)] disabled:opacity-35 transition-colors cursor-pointer"
          >
            {playbackSpeed}×
          </button>
        </div>
      </div>

      {/* Responsive Hexagonal Hive SVG */}
      <div className="fg-scroll-contain flex min-h-0 flex-1 flex-col items-center justify-between overflow-y-auto px-4 py-3">
        <div className="flex w-full flex-1 items-center justify-center py-1">
          <svg
            viewBox={viewBox}
            role="img"
            aria-label={isZh ? '蜂巢协作拓扑图' : 'Swarm Hive Topology Graph'}
            className="h-auto max-h-[340px] w-full max-w-[440px] select-none overflow-visible"
          >
            <defs>
              <marker
                id="fg-hive-arrow-sent"
                viewBox="0 0 10 10"
                refX="8"
                refY="5"
                markerWidth="5.5"
                markerHeight="5.5"
                orient="auto-start-reverse"
              >
                <path d="M 1 2 L 8 5 L 1 8 z" fill="var(--accent-ink)" />
              </marker>
              <marker
                id="fg-hive-arrow-wait"
                viewBox="0 0 10 10"
                refX="8"
                refY="5"
                markerWidth="5.5"
                markerHeight="5.5"
                orient="auto-start-reverse"
              >
                <path d="M 1 2 L 8 5 L 1 8 z" fill="var(--tone-amber)" />
              </marker>
            </defs>

            {/* Hexagonal Nodes */}
            {snapshot.nodes.map((node) => {
              const points = computeSwarmHiveHexPoints(node.x, node.y, node.radius);
              const strokeStyle = getHexStroke(node);
              const dotColor = getStatusDotColor(node.state);
              const isClickable = node.kind === 'worker' && Boolean(node.worker);
              const isHighlighted =
                node.id === inspectedWorkerId ||
                node.id === snapshot.activeSenderId ||
                snapshot.activeRecipientIds.includes(node.id);

              return (
                <g
                  key={node.id}
                  data-hive-node={node.id}
                  role={isClickable ? 'button' : undefined}
                  tabIndex={isClickable ? 0 : undefined}
                  aria-label={
                    isClickable
                      ? `${node.label} (${node.subLabel})`
                      : `${node.label} (${node.subLabel})`
                  }
                  onClick={() => {
                    if (node.worker) {
                      setInspectedWorkerId((prev) =>
                        prev === node.worker?.agentId ? null : node.worker!.agentId
                      );
                    }
                  }}
                  onDoubleClick={() => {
                    if (node.worker) {
                      onSelectWorker(node.worker);
                    }
                  }}
                  onKeyDown={(e) => {
                    if (node.worker && (e.key === 'Enter' || e.key === ' ')) {
                      e.preventDefault();
                      setInspectedWorkerId(node.worker.agentId);
                    }
                  }}
                  className={isClickable ? 'cursor-pointer focus:outline-none' : ''}
                >
                  <polygon
                    points={points}
                    fill={
                      isHighlighted
                        ? 'var(--surface-active)'
                        : node.kind === 'coordinator'
                          ? 'var(--surface-elevated)'
                          : 'var(--surface-rail)'
                    }
                    stroke={strokeStyle.stroke}
                    strokeWidth={strokeStyle.strokeWidth}
                    strokeLinejoin="round"
                  />

                  {/* Status Dot */}
                  <circle
                    cx={node.x}
                    cy={node.y - 16}
                    r={node.state === 'working' ? 3.5 : 3}
                    fill={dotColor}
                  />
                  {node.state === 'working' && (
                    <circle
                      cx={node.x}
                      cy={node.y - 16}
                      r={6.8}
                      fill="none"
                      stroke="var(--tone-emerald)"
                      strokeWidth="1.2"
                      opacity="0.45"
                    />
                  )}

                  {/* Node Primary Name */}
                  <text
                    x={node.x}
                    y={node.y + 1}
                    textAnchor="middle"
                    dominantBaseline="central"
                    fill="var(--ink-primary)"
                    fontSize="11"
                    fontWeight="600"
                  >
                    {shortenLabel(node.label, 11)}
                  </text>

                  {/* Node Micro Sub-label (Model or Progress) */}
                  <text
                    x={node.x}
                    y={node.y + 15}
                    textAnchor="middle"
                    dominantBaseline="central"
                    fill="var(--ink-muted)"
                    fontSize="8.5"
                    fontFamily="ui-monospace, SFMono-Regular, Menlo, monospace"
                  >
                    {node.kind === 'coordinator' && session.workers.length > 0
                      ? isZh
                        ? `${snapshot.doneWorkerCount}/${session.workers.length} 完成`
                        : `${snapshot.doneWorkerCount}/${session.workers.length} done`
                      : shortenLabel(node.subLabel, 12)}
                  </text>
                </g>
              );
            })}

            {/* Directed Curved Edges */}
            {snapshot.edges.map((edge) => {
              const from = nodeById.get(edge.fromId);
              const to = nodeById.get(edge.toId);
              if (!from || !to) {
                return null;
              }
              const d = buildCurvedEdgePath(from, to);
              const isSent = edge.kind === 'sent';
              return (
                <path
                  key={edge.id}
                  data-hive-edge={edge.kind}
                  d={d}
                  fill="none"
                  stroke={isSent ? 'var(--accent-ink)' : 'var(--tone-amber)'}
                  strokeWidth={isSent ? 1.65 : 1.25}
                  strokeDasharray={isSent ? undefined : '4 3'}
                  strokeLinecap="round"
                  opacity={isSent ? 0.9 : 0.75}
                  markerEnd={isSent ? 'url(#fg-hive-arrow-sent)' : 'url(#fg-hive-arrow-wait)'}
                  pointerEvents="none"
                />
              );
            })}
          </svg>
        </div>

        {/* Compact 3-Item Legend */}
        <div className="mt-2 flex w-full flex-wrap items-center justify-center gap-x-4 gap-y-1 text-[11px] text-[var(--ink-muted)]">
          <span className="inline-flex items-center gap-1.5">
            <span className="h-[2px] w-3.5 rounded-full bg-[var(--tone-emerald)]" aria-hidden="true" />
            <span>{isZh ? '已完成' : 'Tasks done'}</span>
          </span>
          <span className="inline-flex items-center gap-1.5">
            <span className="h-[2px] w-3.5 rounded-full bg-[var(--accent-ink)]" aria-hidden="true" />
            <span>{isZh ? '刚发送' : 'Message just sent'}</span>
          </span>
          <span className="inline-flex items-center gap-1.5">
            <span
              className="h-0 w-3.5 border-t-[1.5px] border-dashed border-[var(--tone-amber)]"
              aria-hidden="true"
            />
            <span>{isZh ? '等待中' : 'Waiting on'}</span>
          </span>
        </div>
      </div>

      {/* Single Flat Bottom Detail Strip (Zero Nested Boxes) */}
      <div className="w-full shrink-0 border-t border-[var(--edge-whisper)] bg-[var(--surface-rail)] px-4 py-3">
        {inspectedWorker ? (
          <div className="flex flex-col gap-1.5">
            <div className="flex items-center justify-between gap-2">
              <div className="flex min-w-0 items-center gap-2">
                <span className="truncate text-[12.5px] font-semibold text-[var(--ink-primary)]">
                  {inspectedWorker.name}
                </span>
                <span className="truncate font-mono text-[10.5px] text-[var(--ink-muted)]">
                  {inspectedWorker.modelId}
                </span>
              </div>
              <div className="flex shrink-0 items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => onSelectWorker(inspectedWorker)}
                  className="inline-flex items-center gap-1 rounded-md px-2 py-0.5 text-[11.5px] font-medium text-[var(--accent-ink)] hover:bg-[var(--accent-soft)] transition-colors cursor-pointer"
                >
                  <span>{isZh ? '查看对话' : 'Transcript'}</span>
                  <ArrowRight size={11} weight="bold" aria-hidden="true" />
                </button>
                <button
                  type="button"
                  aria-label={isZh ? '关闭详情' : 'Close details'}
                  onClick={() => setInspectedWorkerId(null)}
                  className="inline-flex h-5 w-5 items-center justify-center rounded text-[var(--ink-muted)] hover:bg-[var(--surface-hover)] hover:text-[var(--ink-primary)] cursor-pointer"
                >
                  <X size={12} weight="regular" aria-hidden="true" />
                </button>
              </div>
            </div>
            {inspectedWorker.roleDirective && (
              <p className="line-clamp-2 text-[12px] leading-relaxed text-[var(--ink-secondary)]">
                {inspectedWorker.roleDirective}
              </p>
            )}
            <div className="flex items-center gap-3 font-mono text-[10.5px] tabular-nums text-[var(--ink-muted)]">
              <span>
                {isZh
                  ? `${inspectedWorker.turnsCompleted} 轮 · ${inspectedWorker.tokensUsed.toLocaleString()} tokens`
                  : `${inspectedWorker.turnsCompleted} turns · ${inspectedWorker.tokensUsed.toLocaleString()} tokens`}
              </span>
              {inspectedWorker.lastBoardSeq !== undefined && (
                <span>
                  {isZh ? `最近发帖 #${inspectedWorker.lastBoardSeq}` : `Last post #${inspectedWorker.lastBoardSeq}`}
                </span>
              )}
            </div>
          </div>
        ) : snapshot.activeEntry ? (
          <div className="flex flex-col gap-1">
            <div className="flex items-center justify-between gap-2">
              <div className="flex min-w-0 items-center gap-1.5">
                <span className="font-mono text-[11px] tabular-nums text-[var(--ink-muted)]">
                  #{snapshot.activeEntry.seq}
                </span>
                <span className="truncate text-[12px] font-semibold text-[var(--ink-primary)]">
                  {snapshot.activeEntry.authorName}
                </span>
              </div>
              <span className="shrink-0 font-mono text-[10.5px] tabular-nums text-[var(--ink-muted)]">
                {formatEntryTime(snapshot.activeEntry.timestamp)}
              </span>
            </div>
            <p className="line-clamp-3 whitespace-pre-wrap break-words text-[12px] leading-relaxed text-[var(--ink-secondary)]">
              {renderHighlightedMentions(snapshot.activeEntry.content)}
            </p>
          </div>
        ) : (
          <p className="text-[12px] text-[var(--ink-muted)]">
            {isZh
              ? '点击任意成员六边形查看详情，或等待公告板产生协作消息。'
              : 'Click any worker hexagon to inspect, or wait for board messages.'}
          </p>
        )}
      </div>
    </div>
  );
}
