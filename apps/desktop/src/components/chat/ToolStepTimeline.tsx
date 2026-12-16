import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import {
  CaretDown,
  CaretRight,
  Check,
  CircleNotch,
  FileCode,
  FileText,
  FolderOpen,
  Globe,
  ListChecks,
  MagnifyingGlass,
  PencilSimple,
  Terminal,
  UsersThree,
  Wrench,
  XCircle
} from '@phosphor-icons/react';
import type { PersistedToolStep } from '@fugue/protocol';
import { getMessages, type EffectiveLocale, type Messages } from '../../i18n';

export interface ThinkingBlockProps {
  thinking: string;
  hasText: boolean;
  streaming: boolean;
  hasToolSteps?: boolean;
  isActivelyThinking?: boolean;
  defaultExpanded?: boolean;
  summaryLabel: string;
}

export function shouldThinkingBlockAutoOpen(params: {
  defaultExpanded?: boolean;
  streaming: boolean;
  hasText: boolean;
  hasToolSteps?: boolean;
  isActivelyThinking?: boolean;
}): boolean {
  if (params.defaultExpanded) {
    return true;
  }
  if (!params.streaming || params.hasText) {
    return false;
  }
  if (params.hasToolSteps) {
    return false;
  }
  return params.isActivelyThinking !== false;
}

export function ThinkingBlock({
  thinking,
  hasText,
  streaming,
  hasToolSteps = false,
  isActivelyThinking = true,
  defaultExpanded = false,
  summaryLabel
}: ThinkingBlockProps) {
  const autoOpen = shouldThinkingBlockAutoOpen({
    defaultExpanded,
    streaming,
    hasText,
    hasToolSteps,
    isActivelyThinking
  });
  const [open, setOpen] = useState<boolean>(() => autoOpen);
  const userToggledRef = useRef(false);

  useEffect(() => {
    if (userToggledRef.current) {
      return;
    }
    setOpen(autoOpen);
  }, [autoOpen]);

  return (
    <div
      className={
        open
          ? 'my-0.5 rounded-xl bg-[var(--surface-rail)]/70 px-3 py-2'
          : 'my-0.5'
      }
    >
      <button
        type="button"
        aria-expanded={open}
        onClick={() => {
          userToggledRef.current = true;
          setOpen((prev) => !prev);
        }}
        className="inline-flex cursor-pointer items-center gap-1 select-none text-[12.5px] text-[var(--ink-muted)] hover:text-[var(--ink-secondary)] transition-colors"
      >
        {open ? (
          <CaretDown size={11} weight="bold" aria-hidden="true" />
        ) : (
          <CaretRight size={11} weight="bold" aria-hidden="true" />
        )}
        <span>{summaryLabel}</span>
      </button>
      {open && (
        <pre className="mt-1.5 max-h-[240px] overflow-y-auto whitespace-pre-wrap break-words font-mono text-[12px] leading-relaxed text-[var(--ink-secondary)]">
          {thinking}
        </pre>
      )}
    </div>
  );
}

export function shortenHomePath(rawPath: string): string {
  return rawPath.replace(/^\/(?:Users|home)\/[^/]+/, '~');
}

export function getStringArg(args: Record<string, unknown>, key: string): string | undefined {
  const val = args[key];
  return typeof val === 'string' && val.trim().length > 0 ? val.trim() : undefined;
}

export function getNumberArg(args: Record<string, unknown>, key: string): number | undefined {
  const val = args[key];
  return typeof val === 'number' && Number.isFinite(val) ? val : undefined;
}

export function formatDurationMs(durationMs: number): string {
  if (durationMs < 1000) {
    return `${Math.max(1, Math.round(durationMs))}ms`;
  }
  const sec = durationMs / 1000;
  return sec >= 10 ? `${Math.round(sec)}s` : `${sec.toFixed(1)}s`;
}

export function countDiffChanges(diffPreview: string): { additions: number; deletions: number } {
  let additions = 0;
  let deletions = 0;
  for (const line of diffPreview.split('\n')) {
    if (line.startsWith('+') && !line.startsWith('+++')) {
      additions += 1;
    } else if (line.startsWith('-') && !line.startsWith('---')) {
      deletions += 1;
    }
  }
  return { additions, deletions };
}

export function matchesDeniedCommandPattern(
  command: string,
  patterns: readonly string[]
): string | undefined {
  const normCommand = command.replace(/\s+/g, ' ').toLowerCase();
  for (const rawPattern of patterns) {
    const trimmed = rawPattern.trim();
    if (!trimmed) {
      continue;
    }
    const normPattern = trimmed.replace(/\s+/g, ' ').toLowerCase();
    const rawLower = rawPattern.toLowerCase();
    if (rawLower.endsWith(' ')) {
      if (normCommand.includes(`${normPattern} `) || normCommand === normPattern) {
        return rawPattern;
      }
    } else if (normCommand.includes(normPattern)) {
      return rawPattern;
    }
  }
  return undefined;
}

export function renderUnifiedDiff(diffText: string) {
  return diffText.split('\n').map((line, idx) => {
    let className = '';
    if (line.startsWith('+') && !line.startsWith('+++')) {
      className = 'diff-line-add';
    } else if (line.startsWith('-') && !line.startsWith('---')) {
      className = 'diff-line-del';
    } else if (line.startsWith('@@')) {
      className = 'diff-line-hunk';
    }
    return (
      <span key={idx} className={className}>
        {line}
        {'\n'}
      </span>
    );
  });
}

export function describeToolStep(
  step: PersistedToolStep,
  m: Messages
): {
  icon: ReactNode;
  verb: string;
  target?: string;
  metaText?: string;
} {
  const args = step.args;
  const pathArg = step.filePath ?? getStringArg(args, 'path') ?? getStringArg(args, 'filePath');

  switch (step.toolName) {
    case 'list_dir':
      return {
        icon: <FolderOpen size={13} weight="regular" className="shrink-0 text-[var(--ink-muted)]" aria-hidden="true" />,
        verb: m.tools.verbs.list_dir,
        target: pathArg ?? '.'
      };
    case 'find_files': {
      const pattern =
        getStringArg(args, 'pattern') ??
        getStringArg(args, 'query') ??
        getStringArg(args, 'subPath') ??
        '.';
      const matchCount = step.outputPreview
        ? step.outputPreview
            .split('\n')
            .map((line) => line.trim())
            .filter((line) => line.length > 0 && !line.startsWith('[')).length
        : 0;
      return {
        icon: <MagnifyingGlass size={13} weight="regular" className="shrink-0 text-[var(--ink-muted)]" aria-hidden="true" />,
        verb: m.tools.verbs.find_files,
        target: pattern,
        metaText: step.status === 'completed' && matchCount > 0 ? m.tools.matchesCount(matchCount) : undefined
      };
    }
    case 'read_file': {
      const startLine = getNumberArg(args, 'startLine') ?? getNumberArg(args, 'offset');
      const endLine = getNumberArg(args, 'endLine');
      const lineSuffix =
        startLine !== undefined && endLine !== undefined
          ? `:${startLine}-${endLine}`
          : startLine !== undefined
            ? `:${startLine}`
            : '';
      return {
        icon: <FileText size={13} weight="regular" className="shrink-0 text-[var(--ink-muted)]" aria-hidden="true" />,
        verb: m.tools.verbs.read_file,
        target: pathArg ? `${pathArg}${lineSuffix}` : undefined
      };
    }
    case 'search_files': {
      const query = getStringArg(args, 'query') ?? getStringArg(args, 'pattern');
      return {
        icon: <MagnifyingGlass size={13} weight="regular" className="shrink-0 text-[var(--ink-muted)]" aria-hidden="true" />,
        verb: m.tools.verbs.search_files,
        target: query ? `"${query}"` : pathArg ?? '.'
      };
    }
    case 'edit_file':
      return {
        icon: <PencilSimple size={13} weight="regular" className="shrink-0 text-[var(--ink-muted)]" aria-hidden="true" />,
        verb: m.tools.verbs.edit_file,
        target: pathArg
      };
    case 'write_file':
      return {
        icon: <FileCode size={13} weight="regular" className="shrink-0 text-[var(--ink-muted)]" aria-hidden="true" />,
        verb: m.tools.verbs.write_file,
        target: pathArg
      };
    case 'run_shell': {
      const cmd = getStringArg(args, 'command')?.replace(/\s+/g, ' ').trim();
      return {
        icon: <Terminal size={13} weight="regular" className="shrink-0 text-[var(--ink-muted)]" aria-hidden="true" />,
        verb: m.tools.verbs.run_shell,
        target: cmd
      };
    }
    case 'web_search': {
      const query = getStringArg(args, 'query');
      return {
        icon: <Globe size={13} weight="regular" className="shrink-0 text-[var(--ink-muted)]" aria-hidden="true" />,
        verb: m.tools.verbs.web_search,
        target: query ? `"${query}"` : undefined
      };
    }
    case 'web_fetch': {
      const url = getStringArg(args, 'url');
      return {
        icon: <Globe size={13} weight="regular" className="shrink-0 text-[var(--ink-muted)]" aria-hidden="true" />,
        verb: m.tools.verbs.web_fetch,
        target: url
      };
    }
    case 'open_url': {
      const url = getStringArg(args, 'url');
      return {
        icon: <Globe size={13} weight="regular" className="shrink-0 text-[var(--ink-muted)]" aria-hidden="true" />,
        verb: m.tools.verbs.open_url,
        target: url
      };
    }
    case 'ask_user_choice': {
      const question = getStringArg(args, 'question');
      return {
        icon: <ListChecks size={13} weight="regular" className="shrink-0 text-[var(--ink-muted)]" aria-hidden="true" />,
        verb: m.tools.verbs.ask_user_choice,
        target: question
      };
    }
    case 'recall_session_history': {
      const query = getStringArg(args, 'query') ?? getStringArg(args, 'artifactId');
      return {
        icon: <MagnifyingGlass size={13} weight="regular" className="shrink-0 text-[var(--ink-muted)]" aria-hidden="true" />,
        verb: m.tools.verbs.recall_session_history,
        target: query ? `"${query}"` : undefined
      };
    }
    case 'swarm_spawn_worker':
      return {
        icon: <UsersThree size={13} weight="regular" className="shrink-0 text-[var(--ink-muted)]" aria-hidden="true" />,
        verb: m.tools.verbs.swarm_spawn_worker,
        target: getStringArg(args, 'name')
      };
    case 'swarm_post_board':
      return {
        icon: <UsersThree size={13} weight="regular" className="shrink-0 text-[var(--ink-muted)]" aria-hidden="true" />,
        verb: m.tools.verbs.swarm_post_board,
        target: getStringArg(args, 'content')?.slice(0, 60)
      };
    case 'swarm_read_board':
      return {
        icon: <UsersThree size={13} weight="regular" className="shrink-0 text-[var(--ink-muted)]" aria-hidden="true" />,
        verb: m.tools.verbs.swarm_read_board
      };
    case 'swarm_wait_board':
      return {
        icon: <UsersThree size={13} weight="regular" className="shrink-0 text-[var(--ink-muted)]" aria-hidden="true" />,
        verb: m.tools.verbs.swarm_wait_board
      };
    case 'swarm_status':
      return {
        icon: <UsersThree size={13} weight="regular" className="shrink-0 text-[var(--ink-muted)]" aria-hidden="true" />,
        verb: m.tools.verbs.swarm_status
      };
    case 'swarm_retire_worker':
      return {
        icon: <UsersThree size={13} weight="regular" className="shrink-0 text-[var(--ink-muted)]" aria-hidden="true" />,
        verb: m.tools.verbs.swarm_retire_worker,
        target: getStringArg(args, 'name')
      };
    default:
      return {
        icon: <Wrench size={13} weight="regular" className="shrink-0 text-[var(--ink-muted)]" aria-hidden="true" />,
        verb: m.tools.verbs.generic(step.toolName),
        target: pathArg ?? getStringArg(args, 'command')?.replace(/\s+/g, ' ').trim()
      };
  }
}

export function buildToolStepsSummary(
  steps: readonly PersistedToolStep[],
  locale: EffectiveLocale,
  m: Messages
): string {
  const counts = new Map<string, number>();
  for (const step of steps) {
    counts.set(step.toolName, (counts.get(step.toolName) ?? 0) + 1);
  }

  const phrases: string[] = [];
  for (const [toolName, count] of counts.entries()) {
    if (phrases.length >= 3) {
      break;
    }
    if (locale === 'zh-CN') {
      if (count === 1) {
        switch (toolName) {
          case 'list_dir':
            phrases.push(m.tools.verbs.list_dir);
            break;
          case 'find_files':
            phrases.push(m.tools.verbs.find_files);
            break;
          case 'read_file':
            phrases.push(m.tools.verbs.read_file);
            break;
          case 'search_files':
            phrases.push(m.tools.verbs.search_files);
            break;
          case 'edit_file':
            phrases.push(m.tools.verbs.edit_file);
            break;
          case 'write_file':
            phrases.push(m.tools.verbs.write_file);
            break;
          case 'run_shell':
            phrases.push(m.tools.verbs.run_shell);
            break;
          case 'web_search':
            phrases.push(m.tools.verbs.web_search);
            break;
          case 'web_fetch':
            phrases.push(m.tools.verbs.web_fetch);
            break;
          case 'open_url':
            phrases.push(m.tools.verbs.open_url);
            break;
          case 'ask_user_choice':
            phrases.push(m.tools.verbs.ask_user_choice);
            break;
          case 'recall_session_history':
            phrases.push(m.tools.verbs.recall_session_history);
            break;
          case 'swarm_spawn_worker':
            phrases.push(m.tools.verbs.swarm_spawn_worker);
            break;
          case 'swarm_post_board':
            phrases.push(m.tools.verbs.swarm_post_board);
            break;
          case 'swarm_read_board':
            phrases.push(m.tools.verbs.swarm_read_board);
            break;
          case 'swarm_wait_board':
            phrases.push(m.tools.verbs.swarm_wait_board);
            break;
          case 'swarm_status':
            phrases.push(m.tools.verbs.swarm_status);
            break;
          case 'swarm_retire_worker':
            phrases.push(m.tools.verbs.swarm_retire_worker);
            break;
          default:
            phrases.push(m.tools.verbs.generic(toolName));
        }
      } else {
        switch (toolName) {
          case 'read_file':
            phrases.push(`读取 ${count} 个文件`);
            break;
          case 'edit_file':
            phrases.push(`编辑 ${count} 个文件`);
            break;
          case 'write_file':
            phrases.push(`写入 ${count} 个文件`);
            break;
          case 'run_shell':
            phrases.push(`运行 ${count} 条命令`);
            break;
          case 'list_dir':
            phrases.push(`列出 ${count} 个目录`);
            break;
          case 'find_files':
            phrases.push(`查找文件 ×${count}`);
            break;
          case 'search_files':
            phrases.push(`搜索代码 ×${count}`);
            break;
          default:
            phrases.push(`${m.tools.verbs.generic(toolName)} ×${count}`);
        }
      }
    } else if (count === 1) {
      switch (toolName) {
        case 'list_dir':
          phrases.push('listed dir');
          break;
        case 'find_files':
          phrases.push('found files');
          break;
        case 'read_file':
          phrases.push('read 1 file');
          break;
        case 'search_files':
          phrases.push('searched code');
          break;
        case 'edit_file':
          phrases.push('edited 1 file');
          break;
        case 'write_file':
          phrases.push('wrote 1 file');
          break;
        case 'run_shell':
          phrases.push('ran command');
          break;
        case 'web_search':
          phrases.push('searched web');
          break;
        case 'web_fetch':
          phrases.push('fetched page');
          break;
        case 'open_url':
          phrases.push('opened URL');
          break;
        case 'ask_user_choice':
          phrases.push('asked choice');
          break;
        case 'recall_session_history':
          phrases.push('recalled history');
          break;
        case 'swarm_spawn_worker':
          phrases.push('spawned worker');
          break;
        case 'swarm_post_board':
          phrases.push('posted to board');
          break;
        default:
          phrases.push(`ran ${toolName}`);
      }
    } else {
      switch (toolName) {
        case 'read_file':
          phrases.push(`read ${count} files`);
          break;
        case 'edit_file':
          phrases.push(`edited ${count} files`);
          break;
        case 'write_file':
          phrases.push(`wrote ${count} files`);
          break;
        case 'run_shell':
          phrases.push(`ran ${count} commands`);
          break;
        case 'list_dir':
          phrases.push(`listed ${count} dirs`);
          break;
        case 'find_files':
          phrases.push(`found files ×${count}`);
          break;
        case 'search_files':
          phrases.push(`searched ×${count}`);
          break;
        default:
          phrases.push(`ran ${toolName} ×${count}`);
      }
    }
  }

  let totalMs = 0;
  for (const step of steps) {
    if (typeof step.durationMs === 'number' && step.durationMs > 0) {
      totalMs += step.durationMs;
    } else if (typeof step.finishedAt === 'number' && step.finishedAt > step.startedAt) {
      totalMs += step.finishedAt - step.startedAt;
    }
  }

  const summaryJoin = locale === 'zh-CN' ? '、' : ', ';
  const overflowSuffix = counts.size > 3 ? (locale === 'zh-CN' ? '等' : '…') : '';
  const durationText = totalMs > 0 ? formatDurationMs(totalMs) : undefined;
  return m.tools.stepsSummary(
    steps.length,
    `${phrases.join(summaryJoin)}${overflowSuffix}`,
    durationText
  );
}

export interface ToolTimelineBlockProps {
  steps: readonly PersistedToolStep[];
  locale: EffectiveLocale;
  streaming: boolean;
}

export function shouldToolTimelineAutoOpen(steps: readonly PersistedToolStep[]): boolean {
  return steps.some((step) => step.status === 'running');
}

export function ToolTimelineBlock({ steps, locale }: ToolTimelineBlockProps) {
  const m = getMessages(locale);
  const hasRunning = shouldToolTimelineAutoOpen(steps);
  const failedCount = steps.filter(
    (step) => step.status === 'failed' || step.ok === false
  ).length;
  const hasFailure = failedCount > 0;
  const [open, setOpen] = useState<boolean>(() => hasRunning);
  const [expandedSteps, setExpandedSteps] = useState<Record<string, boolean>>({});
  const userToggledRef = useRef(false);

  useEffect(() => {
    if (userToggledRef.current) {
      return;
    }
    setOpen(hasRunning);
  }, [hasRunning]);

  const summaryLabel = useMemo(
    () => buildToolStepsSummary(steps, locale, m),
    [locale, m, steps]
  );

  const toggleExpanded = () => {
    userToggledRef.current = true;
    setOpen((prev) => !prev);
  };

  const toggleStepDetail = (stepKey: string) => {
    setExpandedSteps((prev) => ({
      ...prev,
      [stepKey]: !prev[stepKey]
    }));
  };

  return (
    <div className="my-0.5 rounded-xl bg-[var(--surface-rail)] px-3 py-2">
      <button
        type="button"
        aria-expanded={open}
        onClick={toggleExpanded}
        className="flex w-full items-center justify-between gap-2 text-left text-[12.5px] text-[var(--ink-secondary)] hover:text-[var(--ink-primary)] transition-colors cursor-pointer select-none"
      >
        <span className="flex min-w-0 items-center gap-1.5">
          {open ? (
            <CaretDown size={11} weight="bold" className="shrink-0 text-[var(--ink-muted)]" aria-hidden="true" />
          ) : (
            <CaretRight size={11} weight="bold" className="shrink-0 text-[var(--ink-muted)]" aria-hidden="true" />
          )}
          {hasRunning ? (
            <CircleNotch
              size={13}
              weight="bold"
              className="shrink-0 animate-spin text-[var(--accent-ink)]"
              aria-hidden="true"
            />
          ) : hasFailure ? (
            <XCircle
              size={13}
              weight="fill"
              className="shrink-0 text-[var(--tone-rose)]"
              aria-hidden="true"
            />
          ) : (
            <Check
              size={13}
              weight="bold"
              className="shrink-0 text-[var(--tone-emerald)]"
              aria-hidden="true"
            />
          )}
          <span className="truncate">{summaryLabel}</span>
        </span>
        {!open && hasFailure && (
          <span className="shrink-0 text-[11.5px] font-medium text-[var(--tone-rose)]">
            {locale === 'zh-CN' ? `${failedCount} 项失败` : `${failedCount} failed`}
          </span>
        )}
      </button>

      {open && (
        <ul className="mt-1.5 flex max-h-[220px] flex-col gap-0.5 overflow-y-auto" role="list">
          {steps.map((step, idx) => {
            const stepKey = `${step.callId}-${step.startedAt}-${idx}`;
            const desc = describeToolStep(step, m);
            const isFailed = step.status === 'failed' || step.ok === false;
            const isRunning = step.status === 'running';
            const hasDetail = Boolean(step.diffPreview || step.outputPreview);
            const isStepOpen = Boolean(expandedSteps[stepKey]);
            const diffStats = step.diffPreview ? countDiffChanges(step.diffPreview) : null;
            const durationMs =
              typeof step.durationMs === 'number'
                ? step.durationMs
                : typeof step.finishedAt === 'number' && step.finishedAt >= step.startedAt
                  ? step.finishedAt - step.startedAt
                  : undefined;

            return (
              <li key={stepKey} className="flex flex-col">
                <button
                  type="button"
                  disabled={!hasDetail}
                  aria-expanded={hasDetail ? isStepOpen : undefined}
                  onClick={() => {
                    if (hasDetail) {
                      toggleStepDetail(stepKey);
                    }
                  }}
                  className={`flex min-h-[28px] w-full items-center justify-between gap-2 rounded-lg px-2 py-1 text-left text-[12.5px] transition-colors ${
                    hasDetail ? 'hover:bg-[var(--surface-hover)] cursor-pointer' : 'cursor-default'
                  }`}
                >
                  <span className="flex min-w-0 flex-1 items-center gap-2">
                    {isRunning ? (
                      <CircleNotch
                        size={13}
                        weight="bold"
                        className="shrink-0 animate-spin text-[var(--accent-ink)]"
                        aria-hidden="true"
                      />
                    ) : isFailed ? (
                      <XCircle
                        size={13}
                        weight="fill"
                        className="shrink-0 text-[var(--tone-rose)]"
                        aria-hidden="true"
                      />
                    ) : (
                      <Check
                        size={13}
                        weight="bold"
                        className="shrink-0 text-[var(--tone-emerald)]"
                        aria-hidden="true"
                      />
                    )}
                    {desc.icon}
                    <span
                      className={`shrink-0 ${
                        isFailed ? 'font-medium text-[var(--tone-rose)]' : 'text-[var(--ink-secondary)]'
                      }`}
                    >
                      {desc.verb}
                    </span>
                    {desc.target && (
                      <span
                        title={desc.target}
                        className="min-w-0 truncate font-mono text-[12px] text-[var(--ink-primary)]"
                      >
                        {desc.target}
                      </span>
                    )}
                  </span>

                  <span className="flex shrink-0 items-center gap-2 font-mono text-[11px] text-[var(--ink-muted)]">
                    {diffStats && (diffStats.additions > 0 || diffStats.deletions > 0) && (
                      <span className="inline-flex items-center gap-1">
                        <span className="text-[var(--tone-emerald)]">+{diffStats.additions}</span>
                        <span className="text-[var(--tone-rose)]">-{diffStats.deletions}</span>
                      </span>
                    )}
                    {!diffStats && desc.metaText && <span>{desc.metaText}</span>}
                    {isFailed && <span className="font-sans text-[var(--tone-rose)]">{m.tools.stepFailed}</span>}
                    {durationMs !== undefined && !isRunning && <span>{formatDurationMs(durationMs)}</span>}
                  </span>
                </button>

                {hasDetail && isStepOpen && (
                  <div className="mb-1 ml-5 mt-1 max-h-[220px] overflow-auto rounded-lg bg-[var(--surface-code)] p-2.5 font-mono text-[11.5px] leading-relaxed">
                    {step.diffPreview ? (
                      <pre>{renderUnifiedDiff(step.diffPreview)}</pre>
                    ) : (
                      <pre className="whitespace-pre-wrap break-words text-[var(--ink-secondary)]">
                        {step.outputPreview || m.tools.noOutput}
                      </pre>
                    )}
                  </div>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
