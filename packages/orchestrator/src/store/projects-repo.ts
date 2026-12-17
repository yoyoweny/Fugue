import type { ProjectWorkspace } from '@fugue/protocol';
import type { DbConnection } from './db-connection.js';
import { toProjectWorkspace } from './row-mappers.js';
import type { SqlRow } from './types.js';

export class ProjectsRepo {
  constructor(
    private readonly conn: DbConnection,
    private readonly getLiveSeq: (projectId: string) => number
  ) {}

  private hydrateProjectSeq(project: ProjectWorkspace): ProjectWorkspace {
    const liveSeq = this.getLiveSeq(project.projectId);
    const lastEventSeq = Math.max(project.lastEventSeq ?? 0, liveSeq);
    return {
      ...project,
      lastEventSeq
    };
  }

  insertProject(project: ProjectWorkspace): ProjectWorkspace {
    this.conn
      .prepare(
        'INSERT INTO projects (project_id, name, workspace_root, created_at) VALUES (?, ?, ?, ?)'
      )
      .run(project.projectId, project.name, project.workspaceRoot, project.createdAt);
    return {
      ...project,
      lastEventSeq: project.lastEventSeq ?? 0
    };
  }

  updateProjectName(projectId: string, name: string): ProjectWorkspace | undefined {
    this.conn.prepare('UPDATE projects SET name = ? WHERE project_id = ?').run(name, projectId);
    return this.getProject(projectId);
  }

  getProject(projectId: string): ProjectWorkspace | undefined {
    const row = this.conn
      .prepare(
        'SELECT project_id, name, workspace_root, COALESCE(last_event_seq, 0) AS last_event_seq, created_at FROM projects WHERE project_id = ?'
      )
      .get(projectId) as SqlRow | undefined;
    return row ? this.hydrateProjectSeq(toProjectWorkspace(row)) : undefined;
  }

  getProjectByWorkspaceRoot(workspaceRoot: string): ProjectWorkspace | undefined {
    const row = this.conn
      .prepare(
        'SELECT project_id, name, workspace_root, COALESCE(last_event_seq, 0) AS last_event_seq, created_at FROM projects WHERE workspace_root = ?'
      )
      .get(workspaceRoot) as SqlRow | undefined;
    return row ? this.hydrateProjectSeq(toProjectWorkspace(row)) : undefined;
  }

  listProjects(): ProjectWorkspace[] {
    const rows = this.conn
      .prepare(
        'SELECT project_id, name, workspace_root, COALESCE(last_event_seq, 0) AS last_event_seq, created_at FROM projects ORDER BY created_at ASC, project_id ASC'
      )
      .all() as SqlRow[];
    return rows.map((row) => this.hydrateProjectSeq(toProjectWorkspace(row)));
  }

  deleteProject(projectId: string): boolean {
    const res = this.conn.prepare('DELETE FROM projects WHERE project_id = ?').run(projectId);
    return Number(res.changes) > 0;
  }
}
