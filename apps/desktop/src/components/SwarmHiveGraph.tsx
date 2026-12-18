import { useEffect, useMemo, useState } from 'react';
import { HiveSvgCanvas } from './swarm-hive/HiveSvgCanvas';
import { HiveStepInspector, HiveTimelineBar } from './swarm-hive/HiveTimelineControls';
import { computeSwarmHiveHexPoints, formatDurationCompact } from './swarm-hive/layout-math';
import { buildSwarmHiveStepSnapshot } from './swarm-hive/step-snapshot';
import type {
  SwarmHiveEdge,
  SwarmHiveGraphProps,
  SwarmHiveNode,
  SwarmHiveStepSnapshot
} from './swarm-hive/types';

export { buildSwarmHiveStepSnapshot, computeSwarmHiveHexPoints };
export type { SwarmHiveEdge, SwarmHiveGraphProps, SwarmHiveNode, SwarmHiveStepSnapshot };

export function SwarmHiveGraph({ session, locale, onSelectWorker }: SwarmHiveGraphProps) {
  const isZh = locale === 'zh-CN';
  const totalSteps = session.boardMessages.length;

  // null = pinned to Live tail; number = scrubbed historical step index
  const [pinnedStep, setPinnedStep] = useState<number | null>(null);
  const [playing, setPlaying] = useState(false);
  const [playbackSpeed, setPlaybackSpeed] = useState<1 | 2>(1);
  const [inspectedWorkerId, setInspectedWorkerId] = useState<string | null>(null);

  useEffect(() => {
    setPinnedStep(null);
    setPlaying(false);
    setInspectedWorkerId(null);
  }, [session.swarmId]);

  const effectiveStepIndex =
    pinnedStep === null
      ? Math.max(0, totalSteps - 1)
      : Math.min(pinnedStep, Math.max(0, totalSteps - 1));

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

  return (
    <div
      data-testid="swarm-hive-graph"
      className="flex min-h-0 flex-1 flex-col overflow-hidden"
    >
      <HiveTimelineBar
        isZh={isZh}
        totalSteps={totalSteps}
        effectiveStepIndex={effectiveStepIndex}
        isLive={snapshot.isLive}
        playing={playing}
        playbackSpeed={playbackSpeed}
        durationLabel={durationLabel}
        activeEntrySeq={snapshot.activeEntry?.seq}
        onReset={() => {
          setPlaying(false);
          if (totalSteps > 0) {
            setPinnedStep(0);
          }
        }}
        onPrev={() => {
          setPlaying(false);
          if (totalSteps > 1) {
            setPinnedStep(Math.max(0, effectiveStepIndex - 1));
          }
        }}
        onTogglePlay={handleTogglePlay}
        onNext={() => {
          setPlaying(false);
          if (totalSteps > 1) {
            const next = effectiveStepIndex + 1;
            setPinnedStep(next >= totalSteps - 1 ? null : next);
          }
        }}
        onScrub={(next) => {
          setPlaying(false);
          setPinnedStep(next >= totalSteps - 1 ? null : next);
        }}
        onJumpLive={() => {
          setPlaying(false);
          setPinnedStep(null);
        }}
        onToggleSpeed={() => setPlaybackSpeed((s) => (s === 1 ? 2 : 1))}
      />

      <HiveSvgCanvas
        session={session}
        snapshot={snapshot}
        isZh={isZh}
        inspectedWorkerId={inspectedWorkerId}
        onToggleInspectWorker={(workerId) =>
          setInspectedWorkerId((prev) => (prev === workerId ? null : workerId))
        }
        onSelectWorker={onSelectWorker}
      />

      <HiveStepInspector
        isZh={isZh}
        inspectedWorker={inspectedWorker}
        activeEntry={snapshot.activeEntry}
        onSelectWorker={onSelectWorker}
        onCloseInspect={() => setInspectedWorkerId(null)}
      />
    </div>
  );
}
