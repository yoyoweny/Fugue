import { useMemo } from 'react';
import type { SwarmSessionSnapshot, SwarmWorkerStatus } from '@fugue/protocol';
import {
  buildCurvedEdgePath,
  computeHiveViewBox,
  computeSwarmHiveHexPoints,
  shortenLabel
} from './layout-math';
import type { SwarmHiveNode, SwarmHiveStepSnapshot } from './types';

export interface HiveSvgCanvasProps {
  session: SwarmSessionSnapshot;
  snapshot: SwarmHiveStepSnapshot;
  isZh: boolean;
  inspectedWorkerId: string | null;
  onToggleInspectWorker: (workerId: string) => void;
  onSelectWorker: (worker: SwarmWorkerStatus) => void;
}

export function HiveSvgCanvas({
  session,
  snapshot,
  isZh,
  inspectedWorkerId,
  onToggleInspectWorker,
  onSelectWorker
}: HiveSvgCanvasProps) {
  const nodeById = useMemo(
    () => new Map(snapshot.nodes.map((node) => [node.id, node])),
    [snapshot.nodes]
  );

  const viewBox = useMemo(() => computeHiveViewBox(snapshot.nodes), [snapshot.nodes]);

  const getHexStroke = (node: SwarmHiveNode): { stroke: string; strokeWidth: number } => {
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
                aria-label={`${node.label} (${node.subLabel})`}
                onClick={() => {
                  if (node.worker) {
                    onToggleInspectWorker(node.worker.agentId);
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
                    onToggleInspectWorker(node.worker.agentId);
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
  );
}
