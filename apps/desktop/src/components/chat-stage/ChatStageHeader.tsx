import { FolderSimple, GitBranch } from '@phosphor-icons/react';
import type { ProjectInspectGitRpcResult, ProjectWorkspace } from '@fugue/protocol';
import type { Messages } from '../../i18n';

export interface ChatStageHeaderProps {
  project: ProjectWorkspace | null;
  branchName?: string | null;
  projectGit?: ProjectInspectGitRpcResult;
  projectGitLoading?: boolean;
  m: Messages;
}

/**
 * Lightweight single-line project context chip shown in Ready Draft when bound to a project:
 * `项目名 · 当前分支` (zero heavy header chrome, per desktop-v1-spec §3.2).
 */
export function ChatStageHeader({
  project,
  branchName,
  projectGit,
  projectGitLoading = false,
  m
}: ChatStageHeaderProps) {
  if (!project) {
    return null;
  }

  const resolvedBranch =
    branchName?.trim() ||
    projectGit?.currentBranch?.trim() ||
    projectGit?.branches?.[0]?.trim() ||
    undefined;

  return (
    <div className="mb-4 flex justify-center">
      <div
        data-testid="stage-project-chip"
        title={project.workspaceRoot}
        className="inline-flex max-w-full items-center gap-1.5 rounded-full bg-[var(--surface-rail)] px-3 py-1 text-[12px] text-[var(--ink-secondary)]"
      >
        <FolderSimple size={13} weight="regular" className="shrink-0 text-[var(--ink-muted)]" aria-hidden="true" />
        <span className="truncate font-medium text-[var(--ink-primary)]">{project.name}</span>
        {projectGitLoading ? (
          <>
            <span aria-hidden="true" className="text-[var(--ink-muted)]">·</span>
            <span className="shrink-0 text-[var(--ink-muted)]">{m.composer.checkingGit}</span>
          </>
        ) : resolvedBranch ? (
          <>
            <span aria-hidden="true" className="text-[var(--ink-muted)]">·</span>
            <span className="inline-flex shrink-0 items-center gap-1 font-mono text-[11.5px] text-[var(--ink-secondary)]">
              <GitBranch size={12} weight="regular" aria-hidden="true" />
              <span>{resolvedBranch}</span>
            </span>
          </>
        ) : null}
      </div>
    </div>
  );
}
