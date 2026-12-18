import type { ReactNode } from 'react';
import {
  FileCode,
  FileText,
  FolderOpen,
  Globe,
  ListChecks,
  MagnifyingGlass,
  PencilSimple,
  Terminal,
  UsersThree,
  Wrench
} from '@phosphor-icons/react';
import type { PersistedToolStep } from '@fugue/protocol';
import type { EffectiveLocale, Messages } from '../../../i18n';
import { formatDurationMs, getNumberArg, getStringArg } from './formatters';

export interface DescribedToolStep {
  icon: ReactNode;
  verb: string;
  target?: string;
  metaText?: string;
}

export function describeToolStep(step: PersistedToolStep, m: Messages): DescribedToolStep {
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
    case 'web_fetch':
    case 'open_url': {
      const url = getStringArg(args, 'url');
      return {
        icon: <Globe size={13} weight="regular" className="shrink-0 text-[var(--ink-muted)]" aria-hidden="true" />,
        verb: step.toolName === 'web_fetch' ? m.tools.verbs.web_fetch : m.tools.verbs.open_url,
        target: url
      };
    }
    case 'ask_user_choice':
      return {
        icon: <ListChecks size={13} weight="regular" className="shrink-0 text-[var(--ink-muted)]" aria-hidden="true" />,
        verb: m.tools.verbs.ask_user_choice,
        target: getStringArg(args, 'question')
      };
    case 'recall_session_history': {
      const query = getStringArg(args, 'query') ?? getStringArg(args, 'artifactId');
      return {
        icon: <MagnifyingGlass size={13} weight="regular" className="shrink-0 text-[var(--ink-muted)]" aria-hidden="true" />,
        verb: m.tools.verbs.recall_session_history,
        target: query ? `"${query}"` : undefined
      };
    }
    case 'swarm_spawn_worker':
    case 'swarm_post_board':
    case 'swarm_read_board':
    case 'swarm_wait_board':
    case 'swarm_status':
    case 'swarm_retire_worker':
      return {
        icon: <UsersThree size={13} weight="regular" className="shrink-0 text-[var(--ink-muted)]" aria-hidden="true" />,
        verb: m.tools.verbs[step.toolName],
        target:
          step.toolName === 'swarm_post_board'
            ? getStringArg(args, 'content')?.slice(0, 60)
            : getStringArg(args, 'name')
      };
    default:
      return {
        icon: <Wrench size={13} weight="regular" className="shrink-0 text-[var(--ink-muted)]" aria-hidden="true" />,
        verb: m.tools.verbs.generic(step.toolName),
        target: pathArg ?? getStringArg(args, 'command')?.replace(/\s+/g, ' ').trim()
      };
  }
}

function formatZhToolPhrase(toolName: string, count: number, m: Messages): string {
  const verbs = m.tools.verbs as Record<string, string | ((name: string) => string)>;
  if (count === 1) {
    const known = verbs[toolName];
    return typeof known === 'string' ? known : m.tools.verbs.generic(toolName);
  }
  switch (toolName) {
    case 'read_file':
      return `读取 ${count} 个文件`;
    case 'edit_file':
      return `编辑 ${count} 个文件`;
    case 'write_file':
      return `写入 ${count} 个文件`;
    case 'run_shell':
      return `运行 ${count} 条命令`;
    case 'list_dir':
      return `列出 ${count} 个目录`;
    case 'find_files':
      return `查找文件 ×${count}`;
    case 'search_files':
      return `搜索代码 ×${count}`;
    default:
      return `${m.tools.verbs.generic(toolName)} ×${count}`;
  }
}

function formatEnToolPhrase(toolName: string, count: number): string {
  if (count === 1) {
    switch (toolName) {
      case 'list_dir': return 'listed dir';
      case 'find_files': return 'found files';
      case 'read_file': return 'read 1 file';
      case 'search_files': return 'searched code';
      case 'edit_file': return 'edited 1 file';
      case 'write_file': return 'wrote 1 file';
      case 'run_shell': return 'ran command';
      case 'web_search': return 'searched web';
      case 'web_fetch': return 'fetched page';
      case 'open_url': return 'opened URL';
      case 'ask_user_choice': return 'asked choice';
      case 'recall_session_history': return 'recalled history';
      case 'swarm_spawn_worker': return 'spawned worker';
      case 'swarm_post_board': return 'posted to board';
      default: return `ran ${toolName}`;
    }
  }
  switch (toolName) {
    case 'read_file': return `read ${count} files`;
    case 'edit_file': return `edited ${count} files`;
    case 'write_file': return `wrote ${count} files`;
    case 'run_shell': return `ran ${count} commands`;
    case 'list_dir': return `listed ${count} dirs`;
    case 'find_files': return `found files ×${count}`;
    case 'search_files': return `searched ×${count}`;
    default: return `ran ${toolName} ×${count}`;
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
    phrases.push(
      locale === 'zh-CN'
        ? formatZhToolPhrase(toolName, count, m)
        : formatEnToolPhrase(toolName, count)
    );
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
