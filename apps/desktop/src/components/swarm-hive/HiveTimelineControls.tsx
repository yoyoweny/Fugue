import type { ReactNode } from 'react';
import {
  ArrowRight,
  CaretLeft,
  CaretRight,
  Pause,
  Play,
  SkipBack,
  X
} from '@phosphor-icons/react';
import type { SwarmBoardEntry, SwarmWorkerStatus } from '@fugue/protocol';
import { formatEntryTime } from './layout-math';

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

export interface HiveTimelineBarProps {
  isZh: boolean;
  totalSteps: number;
  effectiveStepIndex: number;
  isLive: boolean;
  playing: boolean;
  playbackSpeed: 1 | 2;
  durationLabel: string;
  activeEntrySeq?: number;
  onReset: () => void;
  onPrev: () => void;
  onTogglePlay: () => void;
  onNext: () => void;
  onScrub: (nextStep: number) => void;
  onJumpLive: () => void;
  onToggleSpeed: () => void;
}

export function HiveTimelineBar({
  isZh,
  totalSteps,
  effectiveStepIndex,
  isLive,
  playing,
  playbackSpeed,
  durationLabel,
  activeEntrySeq,
  onReset,
  onPrev,
  onTogglePlay,
  onNext,
  onScrub,
  onJumpLive,
  onToggleSpeed
}: HiveTimelineBarProps) {
  return (
    <div className="shrink-0 border-b border-[var(--edge-whisper)] px-3.5 py-2.5">
      <div className="flex items-center gap-2">
        <div className="flex shrink-0 items-center gap-0.5">
          <button
            type="button"
            disabled={totalSteps <= 1 || effectiveStepIndex === 0}
            onClick={onReset}
            aria-label={isZh ? '跳到第 1 条' : 'First post'}
            className="inline-flex h-6 w-6 items-center justify-center rounded-md text-[var(--ink-muted)] hover:bg-[var(--surface-hover)] hover:text-[var(--ink-primary)] disabled:opacity-35 transition-colors cursor-pointer"
          >
            <SkipBack size={12} weight="fill" aria-hidden="true" />
          </button>
          <button
            type="button"
            disabled={totalSteps <= 1 || effectiveStepIndex === 0}
            onClick={onPrev}
            aria-label={isZh ? '上一条' : 'Previous post'}
            className="inline-flex h-6 w-6 items-center justify-center rounded-md text-[var(--ink-muted)] hover:bg-[var(--surface-hover)] hover:text-[var(--ink-primary)] disabled:opacity-35 transition-colors cursor-pointer"
          >
            <CaretLeft size={12} weight="bold" aria-hidden="true" />
          </button>
          <button
            type="button"
            disabled={totalSteps <= 1}
            onClick={onTogglePlay}
            aria-label={
              playing
                ? isZh
                  ? '暂停回放'
                  : 'Pause playback'
                : isZh
                  ? '播放时间线'
                  : 'Play timeline'
            }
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
            disabled={totalSteps <= 1 || isLive}
            onClick={onNext}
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
          onChange={(e) => onScrub(Number(e.target.value))}
          className="h-1 flex-1 accent-[var(--ink-primary)] cursor-pointer disabled:opacity-35"
        />

        <button
          type="button"
          onClick={onJumpLive}
          className={`inline-flex shrink-0 items-center gap-1.5 rounded-md px-2 py-0.5 font-mono text-[11px] font-medium transition-colors cursor-pointer ${
            isLive
              ? 'text-[var(--tone-emerald)]'
              : 'text-[var(--ink-muted)] hover:bg-[var(--surface-hover)] hover:text-[var(--ink-primary)]'
          }`}
        >
          <span
            className={`h-1.5 w-1.5 rounded-full ${
              isLive ? 'bg-[var(--tone-emerald)]' : 'bg-[var(--ink-muted)] opacity-60'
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
          {activeEntrySeq !== undefined ? ` · #${activeEntrySeq}` : ''}
        </span>
        <button
          type="button"
          disabled={totalSteps <= 1}
          onClick={onToggleSpeed}
          aria-label={isZh ? '切换回放速度' : 'Toggle playback speed'}
          className="rounded px-1.5 py-0.5 text-[10.5px] font-medium text-[var(--ink-secondary)] hover:bg-[var(--surface-hover)] hover:text-[var(--ink-primary)] disabled:opacity-35 transition-colors cursor-pointer"
        >
          {playbackSpeed}×
        </button>
      </div>
    </div>
  );
}

export interface HiveStepInspectorProps {
  isZh: boolean;
  inspectedWorker: SwarmWorkerStatus | null;
  activeEntry?: SwarmBoardEntry;
  onSelectWorker: (worker: SwarmWorkerStatus) => void;
  onCloseInspect: () => void;
}

export function HiveStepInspector({
  isZh,
  inspectedWorker,
  activeEntry,
  onSelectWorker,
  onCloseInspect
}: HiveStepInspectorProps) {
  return (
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
                onClick={onCloseInspect}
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
                {isZh
                  ? `最近发帖 #${inspectedWorker.lastBoardSeq}`
                  : `Last post #${inspectedWorker.lastBoardSeq}`}
              </span>
            )}
          </div>
        </div>
      ) : activeEntry ? (
        <div className="flex flex-col gap-1">
          <div className="flex items-center justify-between gap-2">
            <div className="flex min-w-0 items-center gap-1.5">
              <span className="font-mono text-[11px] tabular-nums text-[var(--ink-muted)]">
                #{activeEntry.seq}
              </span>
              <span className="truncate text-[12px] font-semibold text-[var(--ink-primary)]">
                {activeEntry.authorName}
              </span>
            </div>
            <span className="shrink-0 font-mono text-[10.5px] tabular-nums text-[var(--ink-muted)]">
              {formatEntryTime(activeEntry.timestamp)}
            </span>
          </div>
          <p className="line-clamp-3 whitespace-pre-wrap break-words text-[12px] leading-relaxed text-[var(--ink-secondary)]">
            {renderHighlightedMentions(activeEntry.content)}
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
  );
}
