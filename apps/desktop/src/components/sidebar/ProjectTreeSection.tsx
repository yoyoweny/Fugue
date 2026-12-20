import type { ReactNode } from 'react';
import {
  CaretDown,
  CaretRight,
  FolderSimple,
  GearSix,
  NotePencil,
  Plus,
  PushPinSimple,
  UsersThree
} from '@phosphor-icons/react';
import type {
  AgentInstanceSummary,
  CollabGroup,
  CollabGroupMember,
  ProjectWorkspace
} from '@fugue/protocol';
import type { EffectiveLocale, Messages } from '../../i18n';
import { ownRecordGet } from '../../state/helpers/preferences-storage';

export interface ProjectTreeSectionProps {
  locale: EffectiveLocale;
  m: Messages;
  projects: readonly ProjectWorkspace[];
  pinnedProjectSet: ReadonlySet<string>;
  pinnedAgentSet: ReadonlySet<string>;
  collapsedProjects: Readonly<Record<string, boolean>>;
  activeProjectId: string;
  draftProjectId: string | null;
  isStandaloneDraft: boolean;
  collabGroups: readonly CollabGroup[];
  collabMembers: readonly CollabGroupMember[];
  getProjectAgents: (projectId: string) => AgentInstanceSummary[];
  onAddProject: () => void;
  onSelectProject: (projectId: string) => void;
  onToggleCollapseProject: (projectId: string, nextCollapsed: boolean) => void;
  onTogglePinProject?: (projectId: string) => void;
  onCreateProjectAgent: (projectId: string) => void;
  onOpenProjectSettings: (projectId: string) => void;
  onOpenCollab: (agentId?: string, groupId?: string) => void;
  renderThreadRow: (agent: AgentInstanceSummary, badgeText?: string) => ReactNode;
}

/**
 * Collapsible project tree strictly bounded to <= 2 levels (Project -> Direct Conversations).
 * Hover reveals `+` (new chat) and settings icon actions.
 */
export function ProjectTreeSection({
  locale,
  m,
  projects,
  pinnedProjectSet,
  pinnedAgentSet,
  collapsedProjects,
  activeProjectId,
  draftProjectId,
  isStandaloneDraft,
  collabGroups,
  collabMembers,
  getProjectAgents,
  onAddProject,
  onSelectProject,
  onToggleCollapseProject,
  onTogglePinProject,
  onCreateProjectAgent,
  onOpenProjectSettings,
  onOpenCollab,
  renderThreadRow
}: ProjectTreeSectionProps) {
  const zh = locale === 'zh-CN';

  return (
    <section className="flex flex-col gap-1" data-testid="sidebar-projects-section">
      <div className="flex items-center justify-between px-2.5 py-1 text-[11px] font-medium tracking-[0.03em] text-[var(--ink-muted)]">
        <span>{m.sidebar.projectsSection}</span>
        <button
          type="button"
          aria-label={m.sidebar.addProject}
          title={m.sidebar.addProject}
          onClick={onAddProject}
          className="inline-flex h-5 w-5 items-center justify-center rounded-md text-[var(--ink-muted)] hover:bg-[var(--surface-hover)] hover:text-[var(--ink-primary)] transition-colors cursor-pointer"
        >
          <Plus size={13} weight="bold" aria-hidden="true" />
        </button>
      </div>

      {projects.length === 0 ? (
        <button
          type="button"
          onClick={onAddProject}
          className="px-2.5 py-1 text-left text-[12px] text-[var(--ink-muted)] hover:text-[var(--ink-secondary)] transition-colors cursor-pointer"
        >
          {m.sidebar.noProjects}
        </button>
      ) : (
        <div className="flex flex-col gap-1">
          {projects.map((project) => {
            const hasProjectDraft = Boolean(draftProjectId && draftProjectId === project.projectId);
            const isActiveProject =
              hasProjectDraft ||
              (!isStandaloneDraft && !draftProjectId && project.projectId === activeProjectId);
            const isCollapsed = ownRecordGet(collapsedProjects, project.projectId) ?? !isActiveProject;
            const isProjectPinned = pinnedProjectSet.has(project.projectId);
            const allProjectAgents = getProjectAgents(project.projectId).filter(
              (a) => !a.archivedAt
            );
            const unpinnedProjectAgents = allProjectAgents.filter(
              (a) => !pinnedAgentSet.has(a.agentId)
            );
            const projectGroups = collabGroups.filter((g) => g.projectId === project.projectId);
            const leadAgentIds = new Set(projectGroups.map((g) => g.leadAgentId));
            const isProjectEmpty =
              allProjectAgents.length === 0 && projectGroups.length === 0;

            return (
              <div
                key={project.projectId}
                data-sidebar-project-id={project.projectId}
                className="flex flex-col gap-0.5"
              >
                <div
                  className={`group flex items-center gap-0.5 rounded-lg pr-1 transition-colors ${
                    isActiveProject
                      ? 'bg-[var(--surface-hover)] text-[var(--ink-primary)] hover:bg-[var(--surface-active)]'
                      : 'text-[var(--ink-secondary)] hover:bg-[var(--surface-hover)] hover:text-[var(--ink-primary)]'
                  }`}
                >
                  <button
                    type="button"
                    aria-expanded={!isCollapsed}
                    title={project.workspaceRoot}
                    onClick={() => {
                      if (!isActiveProject) {
                        onSelectProject(project.projectId);
                        onToggleCollapseProject(project.projectId, false);
                      } else {
                        onToggleCollapseProject(project.projectId, !isCollapsed);
                      }
                    }}
                    className="flex flex-1 min-w-0 items-center gap-1.5 px-2 py-1.5 text-left text-[13px] font-medium cursor-pointer"
                  >
                    {isCollapsed ? (
                      <CaretRight size={12} weight="bold" className="shrink-0 opacity-60" aria-hidden="true" />
                    ) : (
                      <CaretDown size={12} weight="bold" className="shrink-0 opacity-60" aria-hidden="true" />
                    )}
                    <FolderSimple
                      size={14}
                      weight={isActiveProject ? 'fill' : 'regular'}
                      className="shrink-0 opacity-75"
                      aria-hidden="true"
                    />
                    <span className="truncate">{project.name}</span>
                    {isProjectPinned && (
                      <PushPinSimple
                        size={11}
                        weight="fill"
                        className="ml-auto shrink-0 text-[var(--ink-muted)] opacity-75"
                        aria-hidden="true"
                      />
                    )}
                  </button>

                  <div className="flex shrink-0 items-center gap-0.5">
                    {onTogglePinProject && (
                      <button
                        type="button"
                        aria-label={
                          isProjectPinned
                            ? zh
                              ? '取消置顶项目'
                              : 'Unpin project'
                            : zh
                              ? '置顶项目'
                              : 'Pin project'
                        }
                        title={
                          isProjectPinned
                            ? zh
                              ? '取消置顶项目'
                              : 'Unpin project'
                            : zh
                              ? '置顶项目'
                              : 'Pin project'
                        }
                        onClick={() => onTogglePinProject(project.projectId)}
                        className="hidden group-hover:inline-flex group-focus-within:inline-flex h-6 w-6 items-center justify-center rounded-md text-[var(--ink-muted)] hover:bg-[var(--surface-elevated)] hover:text-[var(--ink-primary)] cursor-pointer"
                      >
                        <PushPinSimple
                          size={12.5}
                          weight={isProjectPinned ? 'fill' : 'regular'}
                          aria-hidden="true"
                        />
                      </button>
                    )}
                    <button
                      type="button"
                      aria-label={m.sidebar.newProjectAgent}
                      title={m.sidebar.newProjectAgent}
                      onClick={() => {
                        onToggleCollapseProject(project.projectId, false);
                        onCreateProjectAgent(project.projectId);
                      }}
                      className="hidden group-hover:inline-flex group-focus-within:inline-flex h-6 w-6 items-center justify-center rounded-md text-[var(--ink-muted)] hover:bg-[var(--surface-elevated)] hover:text-[var(--ink-primary)] cursor-pointer"
                    >
                      <Plus size={13} weight="bold" aria-hidden="true" />
                    </button>
                    <button
                      type="button"
                      aria-label={m.sidebar.projectSettings}
                      title={m.sidebar.projectSettings}
                      onClick={() => onOpenProjectSettings(project.projectId)}
                      className="hidden group-hover:inline-flex group-focus-within:inline-flex h-6 w-6 items-center justify-center rounded-md text-[var(--ink-muted)] hover:bg-[var(--surface-elevated)] hover:text-[var(--ink-primary)] cursor-pointer"
                    >
                      <GearSix size={13} weight="regular" aria-hidden="true" />
                    </button>
                  </div>
                </div>

                {!isCollapsed && (
                  <div className="pl-2.5 flex flex-col gap-0.5">
                    {hasProjectDraft && (
                      <div
                        aria-current="page"
                        className="flex items-center gap-2 rounded-lg bg-[var(--surface-active)] px-2.5 py-1.5 text-[13px] text-[var(--ink-primary)]"
                      >
                        <NotePencil
                          size={13}
                          weight="regular"
                          className="shrink-0 text-[var(--accent-ink)]"
                          aria-hidden="true"
                        />
                        <span className="flex-1 truncate font-medium">{m.sidebar.draftAgent}</span>
                      </div>
                    )}

                    {/* Collab team shortcut at Level 2 (never nesting a 3rd tree level) */}
                    {projectGroups.map((group) => {
                      const members = collabMembers.filter((mem) => mem.groupId === group.groupId);
                      const anyWorking = members.some((mem) => {
                        const ag = allProjectAgents.find((a) => a.agentId === mem.agentId);
                        return ag?.lifecycleState === 'WORKING';
                      });
                      return (
                        <button
                          key={group.groupId}
                          type="button"
                          onClick={() => onOpenCollab(members[0]?.agentId, group.groupId)}
                          className="flex w-full min-w-0 items-center justify-between gap-2 rounded-lg px-2.5 py-1.5 text-left text-[12.5px] text-[var(--ink-secondary)] hover:bg-[var(--surface-hover)] hover:text-[var(--ink-primary)] transition-colors cursor-pointer"
                        >
                          <span className="flex min-w-0 items-center gap-2">
                            <span
                              className="fg-dot"
                              data-state={anyWorking ? 'WORKING' : 'WAITING'}
                              aria-hidden="true"
                            />
                            <UsersThree size={13} weight="regular" className="shrink-0 opacity-75" aria-hidden="true" />
                            <span className="truncate">{group.name}</span>
                          </span>
                          <span className="shrink-0 text-[11px] text-[var(--ink-muted)]">
                            {m.sidebar.teamBadge(members.length)}
                          </span>
                        </button>
                      );
                    })}

                    {unpinnedProjectAgents.length > 0 && (
                      <ul className="flex flex-col gap-0.5" role="list">
                        {unpinnedProjectAgents.map((agent) =>
                          renderThreadRow(
                            agent,
                            leadAgentIds.has(agent.agentId) ? m.sidebar.leadRole : undefined
                          )
                        )}
                      </ul>
                    )}

                    {isProjectEmpty && !hasProjectDraft && (
                      <button
                        type="button"
                        onClick={() => onCreateProjectAgent(project.projectId)}
                        className="flex items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-left text-[12px] text-[var(--ink-muted)] hover:bg-[var(--surface-hover)] hover:text-[var(--ink-primary)] transition-colors cursor-pointer"
                      >
                        <Plus size={12} weight="bold" aria-hidden="true" />
                        <span>{m.sidebar.emptyProjectHint}</span>
                      </button>
                    )}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}
    </section>
  );
}
