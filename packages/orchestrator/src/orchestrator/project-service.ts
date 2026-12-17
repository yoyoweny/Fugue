import { randomUUID } from 'node:crypto';
import { mkdir, realpath, stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import type { ProjectInspectGitRpcResult, ProjectWorkspace } from '@fugue/protocol';
import { inspectGitRepository } from '../worktree-manager.js';
import {
  GENERAL_WORKSPACE_PROJECT_ID,
  OrchestratorNotFoundError,
  OrchestratorValidationError,
  type OrchestratorServiceDeps
} from './types.js';

export type ProjectAgentDeps = Pick<OrchestratorServiceDeps, 'store' | 'nowFn'>;

function expandLeadingTilde(rawPath: string): string {
  const trimmed = rawPath.trim();
  if (trimmed === '~') {
    return homedir();
  }
  if (trimmed.startsWith('~/') || trimmed.startsWith('~\\')) {
    return join(homedir(), trimmed.slice(2));
  }
  return trimmed;
}

export async function registerWorkspaceProject(
  deps: ProjectAgentDeps,
  name: string,
  workspaceRoot: string
): Promise<ProjectWorkspace> {
  const trimmedName = name.trim();
  if (!trimmedName) {
    throw new OrchestratorValidationError('Project name must be non-empty.');
  }
  const expandedRoot = expandLeadingTilde(workspaceRoot);
  if (!expandedRoot) {
    throw new OrchestratorValidationError('workspaceRoot must be non-empty.');
  }

  const canonicalRoot = await realpath(expandedRoot);
  const info = await stat(canonicalRoot);
  if (!info.isDirectory()) {
    throw new OrchestratorValidationError(
      `workspaceRoot must point to an existing directory: ${canonicalRoot}`
    );
  }

  return deps.store.withTransaction(() => {
    const existing = deps.store.getProjectByWorkspaceRoot(canonicalRoot);
    if (existing) {
      if (existing.name !== trimmedName) {
        return deps.store.updateProjectName(existing.projectId, trimmedName) ?? existing;
      }
      return existing;
    }

    const project: ProjectWorkspace = {
      projectId: `proj_${randomUUID().replace(/-/g, '').slice(0, 12)}`,
      name: trimmedName,
      workspaceRoot: canonicalRoot,
      createdAt: deps.nowFn()
    };
    return deps.store.insertProject(project);
  });
}

export async function ensureGeneralWorkspaceProject(
  deps: ProjectAgentDeps,
  workspaceRoot: string
): Promise<ProjectWorkspace> {
  if (!workspaceRoot.trim()) {
    throw new OrchestratorValidationError('General workspaceRoot must be non-empty.');
  }
  await mkdir(workspaceRoot, { recursive: true });
  const canonicalRoot = await realpath(workspaceRoot);

  return deps.store.withTransaction(() => {
    const existingById = deps.store.getProject(GENERAL_WORKSPACE_PROJECT_ID);
    if (existingById) {
      return existingById;
    }
    const existingByPath = deps.store.getProjectByWorkspaceRoot(canonicalRoot);
    if (existingByPath) {
      return existingByPath;
    }
    const project: ProjectWorkspace = {
      projectId: GENERAL_WORKSPACE_PROJECT_ID,
      name: 'General Workspace',
      workspaceRoot: canonicalRoot,
      createdAt: deps.nowFn()
    };
    return deps.store.insertProject(project);
  });
}

export function listWorkspaceProjects(
  deps: ProjectAgentDeps,
  options?: { includeGeneral?: boolean }
): ProjectWorkspace[] {
  const all = deps.store.listProjects();
  if (options?.includeGeneral) {
    return all;
  }
  return all.filter((project) => project.projectId !== GENERAL_WORKSPACE_PROJECT_ID);
}

export function renameWorkspaceProject(
  deps: ProjectAgentDeps,
  projectId: string,
  name: string
): ProjectWorkspace {
  const trimmedId = projectId.trim();
  if (!trimmedId) {
    throw new OrchestratorValidationError('projectId must be non-empty.');
  }
  if (trimmedId === GENERAL_WORKSPACE_PROJECT_ID) {
    throw new OrchestratorValidationError('Cannot rename the built-in general workspace.');
  }
  const trimmedName = name.trim();
  if (!trimmedName) {
    throw new OrchestratorValidationError('Project name must be non-empty.');
  }
  const updated = deps.store.updateProjectName(trimmedId, trimmedName);
  if (!updated) {
    throw new OrchestratorNotFoundError(`Project not found: ${trimmedId}`);
  }
  return updated;
}

export function deleteWorkspaceProject(deps: ProjectAgentDeps, projectId: string): boolean {
  const trimmedId = projectId.trim();
  if (!trimmedId) {
    return false;
  }
  if (trimmedId === GENERAL_WORKSPACE_PROJECT_ID) {
    throw new OrchestratorValidationError('Cannot delete the built-in general workspace.');
  }
  return deps.store.deleteProject(trimmedId);
}

export async function inspectWorkspaceProjectGit(
  deps: ProjectAgentDeps,
  projectId: string
): Promise<ProjectInspectGitRpcResult> {
  const project = deps.store.getProject(projectId);
  if (!project) {
    throw new OrchestratorNotFoundError(`Project not found: ${projectId}`);
  }
  const inspection = await inspectGitRepository(project.workspaceRoot);
  return {
    projectId: project.projectId,
    ...inspection
  };
}
