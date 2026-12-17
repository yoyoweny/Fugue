import type { CollabGroup, CollabGroupMember } from '@fugue/protocol';
import { asNumber, asString, type DbConnection } from './db-connection.js';
import { toCollabGroup, toCollabGroupMember } from './row-mappers.js';
import type { AgentActiveGroupMembership, SqlRow } from './types.js';

export class CollabRepo {
  constructor(private readonly conn: DbConnection) {}

  insertCollabGroup(group: CollabGroup): CollabGroup {
    this.conn
      .prepare(
        `INSERT INTO collab_groups (
          group_id, project_id, name, shared_goal, lead_agent_id, status, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        group.groupId,
        group.projectId,
        group.name,
        group.sharedGoal,
        group.leadAgentId ?? null,
        group.status,
        group.createdAt
      );
    return { ...group };
  }

  updateCollabGroup(params: {
    groupId: string;
    name: string;
    sharedGoal: string;
    leadAgentId?: string | null;
    status: 'active' | 'archived';
  }): CollabGroup | undefined {
    this.conn
      .prepare(
        `UPDATE collab_groups
            SET name = ?,
                shared_goal = ?,
                lead_agent_id = ?,
                status = ?
          WHERE group_id = ?`
      )
      .run(
        params.name,
        params.sharedGoal,
        params.leadAgentId ?? null,
        params.status,
        params.groupId
      );
    return this.getCollabGroup(params.groupId);
  }

  getCollabGroup(groupId: string): CollabGroup | undefined {
    const row = this.conn
      .prepare(
        `SELECT group_id, project_id, name, shared_goal, lead_agent_id, status, created_at
           FROM collab_groups
          WHERE group_id = ?`
      )
      .get(groupId) as SqlRow | undefined;
    return row ? toCollabGroup(row) : undefined;
  }

  getCollabGroupByName(projectId: string, name: string): CollabGroup | undefined {
    const row = this.conn
      .prepare(
        `SELECT group_id, project_id, name, shared_goal, lead_agent_id, status, created_at
           FROM collab_groups
          WHERE project_id = ? AND name = ?`
      )
      .get(projectId, name) as SqlRow | undefined;
    return row ? toCollabGroup(row) : undefined;
  }

  listProjectCollabGroups(projectId: string, status?: 'active' | 'archived'): CollabGroup[] {
    const rows = (
      status
        ? this.conn
            .prepare(
              `SELECT group_id, project_id, name, shared_goal, lead_agent_id, status, created_at
                 FROM collab_groups
                WHERE project_id = ? AND status = ?
                ORDER BY created_at ASC, group_id ASC`
            )
            .all(projectId, status)
        : this.conn
            .prepare(
              `SELECT group_id, project_id, name, shared_goal, lead_agent_id, status, created_at
                 FROM collab_groups
                WHERE project_id = ?
                ORDER BY created_at ASC, group_id ASC`
            )
            .all(projectId)
    ) as SqlRow[];
    return rows.map(toCollabGroup);
  }

  listActiveCollabGroups(projectId?: string): CollabGroup[] {
    const rows = (
      projectId !== undefined
        ? this.conn
            .prepare(
              `SELECT group_id, project_id, name, shared_goal, lead_agent_id, status, created_at
                 FROM collab_groups
                WHERE project_id = ? AND status = 'active'
                ORDER BY created_at ASC, group_id ASC`
            )
            .all(projectId)
        : this.conn
            .prepare(
              `SELECT group_id, project_id, name, shared_goal, lead_agent_id, status, created_at
                 FROM collab_groups
                WHERE status = 'active'
                ORDER BY created_at ASC, group_id ASC`
            )
            .all()
    ) as SqlRow[];
    return rows.map(toCollabGroup);
  }

  replaceCollabGroupMembers(groupId: string, members: CollabGroupMember[]): CollabGroupMember[] {
    return this.conn.withTransaction(() => {
      const existingRows = this.conn
        .prepare('SELECT agent_id, joined_at FROM collab_group_members WHERE group_id = ?')
        .all(groupId) as SqlRow[];
      const existingJoinedAt = new Map<string, number>();
      for (const row of existingRows) {
        existingJoinedAt.set(
          asString(row.agent_id, 'agent_id'),
          asNumber(row.joined_at, 'joined_at')
        );
      }

      const nextAgentIds = new Set(members.map((m) => m.agentId));
      const delCursorStmt = this.conn.prepare(
        'DELETE FROM agent_board_cursors WHERE group_id = ? AND agent_id = ?'
      );
      for (const prevAgentId of existingJoinedAt.keys()) {
        if (!nextAgentIds.has(prevAgentId)) {
          delCursorStmt.run(groupId, prevAgentId);
        }
      }

      // Clear and re-insert members inside the transaction to allow alias swaps cleanly.
      this.conn.prepare('DELETE FROM collab_group_members WHERE group_id = ?').run(groupId);

      const insertMemberStmt = this.conn.prepare(
        `INSERT INTO collab_group_members (
          group_id, agent_id, member_alias, role_directive, focus_scope, joined_at
        ) VALUES (?, ?, ?, ?, ?, ?)`
      );
      const ensureCursorStmt = this.conn.prepare(
        `INSERT OR IGNORE INTO agent_board_cursors (group_id, agent_id, last_read_msg_seq)
         VALUES (?, ?, 0)`
      );

      for (const member of members) {
        const joinedAt = existingJoinedAt.get(member.agentId) ?? member.joinedAt;
        insertMemberStmt.run(
          groupId,
          member.agentId,
          member.memberAlias,
          member.roleDirective,
          member.focusScope ?? null,
          joinedAt
        );
        ensureCursorStmt.run(groupId, member.agentId);
      }

      return this.listCollabGroupMembers(groupId);
    });
  }

  listCollabGroupMembers(groupId: string): CollabGroupMember[] {
    const rows = this.conn
      .prepare(
        `SELECT group_id, agent_id, member_alias, role_directive, focus_scope, joined_at
           FROM collab_group_members
          WHERE group_id = ?
          ORDER BY joined_at ASC, member_alias ASC`
      )
      .all(groupId) as SqlRow[];
    return rows.map(toCollabGroupMember);
  }

  getCollabGroupMember(groupId: string, agentId: string): CollabGroupMember | undefined {
    const row = this.conn
      .prepare(
        `SELECT group_id, agent_id, member_alias, role_directive, focus_scope, joined_at
           FROM collab_group_members
          WHERE group_id = ? AND agent_id = ?`
      )
      .get(groupId, agentId) as SqlRow | undefined;
    return row ? toCollabGroupMember(row) : undefined;
  }

  listActiveMembershipsForAgent(agentId: string): AgentActiveGroupMembership[] {
    const rows = this.conn
      .prepare(
        `SELECT
            g.group_id        AS g_group_id,
            g.project_id      AS g_project_id,
            g.name            AS g_name,
            g.shared_goal     AS g_shared_goal,
            g.lead_agent_id   AS g_lead_agent_id,
            g.status          AS g_status,
            g.created_at      AS g_created_at,
            m.group_id        AS m_group_id,
            m.agent_id        AS m_agent_id,
            m.member_alias    AS m_member_alias,
            m.role_directive  AS m_role_directive,
            m.focus_scope     AS m_focus_scope,
            m.joined_at       AS m_joined_at
           FROM collab_group_members m
           JOIN collab_groups g ON g.group_id = m.group_id
          WHERE m.agent_id = ? AND g.status = 'active'
          ORDER BY g.created_at ASC, g.group_id ASC`
      )
      .all(agentId) as SqlRow[];

    return rows.map((row) => ({
      group: toCollabGroup({
        group_id: row.g_group_id,
        project_id: row.g_project_id,
        name: row.g_name,
        shared_goal: row.g_shared_goal,
        lead_agent_id: row.g_lead_agent_id,
        status: row.g_status,
        created_at: row.g_created_at
      }),
      member: toCollabGroupMember({
        group_id: row.m_group_id,
        agent_id: row.m_agent_id,
        member_alias: row.m_member_alias,
        role_directive: row.m_role_directive,
        focus_scope: row.m_focus_scope,
        joined_at: row.m_joined_at
      })
    }));
  }
}
