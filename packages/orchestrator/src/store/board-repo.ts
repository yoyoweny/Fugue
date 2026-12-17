import type { BlackboardTask, BoardMessage } from '@fugue/protocol';
import { asNumber, type DbConnection } from './db-connection.js';
import { toBlackboardTask, toBoardMessage } from './row-mappers.js';
import type { SqlRow, TaskUpdatePatch } from './types.js';

export class BoardRepo {
  constructor(private readonly conn: DbConnection) {}

  // ---------------------------------------------------------------------------
  // Blackboard Tasks (Group-scoped DAG)
  // ---------------------------------------------------------------------------

  insertTask(task: BlackboardTask): BlackboardTask {
    this.conn
      .prepare(
        `INSERT INTO blackboard_tasks (
          task_id, group_id, title, brief_context, contract_refs_json,
          acceptance_criteria, status, assignee_agent_id, depends_on_json,
          deliverable_summary, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        task.taskId,
        task.groupId,
        task.title,
        task.briefContext,
        JSON.stringify(task.contractRefs),
        task.acceptanceCriteria,
        task.status,
        task.assigneeAgentId ?? null,
        JSON.stringify(task.dependsOn),
        task.deliverableSummary ?? null,
        task.updatedAt
      );
    return { ...task, contractRefs: [...task.contractRefs], dependsOn: [...task.dependsOn] };
  }

  getTask(taskId: string): BlackboardTask | undefined {
    const row = this.conn
      .prepare(
        `SELECT task_id, group_id, title, brief_context, contract_refs_json,
                acceptance_criteria, status, assignee_agent_id, depends_on_json,
                deliverable_summary, updated_at
           FROM blackboard_tasks
          WHERE task_id = ?`
      )
      .get(taskId) as SqlRow | undefined;
    return row ? toBlackboardTask(row) : undefined;
  }

  listGroupTasks(groupId: string): BlackboardTask[] {
    const rows = this.conn
      .prepare(
        `SELECT task_id, group_id, title, brief_context, contract_refs_json,
                acceptance_criteria, status, assignee_agent_id, depends_on_json,
                deliverable_summary, updated_at
           FROM blackboard_tasks
          WHERE group_id = ?
          ORDER BY updated_at ASC, task_id ASC`
      )
      .all(groupId) as SqlRow[];
    return rows.map(toBlackboardTask);
  }

  updateTask(taskId: string, patch: TaskUpdatePatch): BlackboardTask | undefined {
    const existing = this.getTask(taskId);
    if (!existing) {
      return undefined;
    }

    const nextTitle = patch.title ?? existing.title;
    const nextBrief = patch.briefContext ?? existing.briefContext;
    const nextContractRefs = patch.contractRefs ?? existing.contractRefs;
    const nextAcceptance = patch.acceptanceCriteria ?? existing.acceptanceCriteria;
    const nextStatus = patch.status ?? existing.status;
    const nextAssignee: string | null =
      patch.assigneeAgentId === undefined
        ? (existing.assigneeAgentId ?? null)
        : patch.assigneeAgentId;
    const nextDependsOn = patch.dependsOn ?? existing.dependsOn;
    const nextDeliverable =
      patch.deliverableSummary !== undefined
        ? patch.deliverableSummary
        : (existing.deliverableSummary ?? null);

    this.conn
      .prepare(
        `UPDATE blackboard_tasks
            SET title = ?,
                brief_context = ?,
                contract_refs_json = ?,
                acceptance_criteria = ?,
                status = ?,
                assignee_agent_id = ?,
                depends_on_json = ?,
                deliverable_summary = ?,
                updated_at = ?
          WHERE task_id = ?`
      )
      .run(
        nextTitle,
        nextBrief,
        JSON.stringify(nextContractRefs),
        nextAcceptance,
        nextStatus,
        nextAssignee,
        JSON.stringify(nextDependsOn),
        nextDeliverable,
        patch.updatedAt,
        taskId
      );

    return this.getTask(taskId);
  }

  // ---------------------------------------------------------------------------
  // Board Messages & Agent Board Cursors
  // ---------------------------------------------------------------------------

  insertBoardMessage(params: {
    groupId: string;
    authorAgentId?: string;
    mentions: string[];
    relatedTaskId?: string;
    content: string;
    createdAt: number;
  }): BoardMessage {
    const result = this.conn
      .prepare(
        `INSERT INTO board_messages (
          group_id, author_agent_id, mentions_json, related_task_id, content, created_at
        ) VALUES (?, ?, ?, ?, ?, ?)`
      )
      .run(
        params.groupId,
        params.authorAgentId ?? null,
        JSON.stringify(params.mentions),
        params.relatedTaskId ?? null,
        params.content,
        params.createdAt
      );

    const msgSeq = Number(result.lastInsertRowid);
    const message: BoardMessage = {
      msgSeq,
      groupId: params.groupId,
      mentions: [...params.mentions],
      content: params.content,
      createdAt: params.createdAt
    };
    if (params.authorAgentId !== undefined) {
      message.authorAgentId = params.authorAgentId;
    }
    if (params.relatedTaskId !== undefined) {
      message.relatedTaskId = params.relatedTaskId;
    }
    return message;
  }

  listBoardMessages(
    groupId: string,
    opts?: { afterSeq?: number; limit?: number }
  ): BoardMessage[] {
    const afterSeq = opts?.afterSeq ?? 0;
    const baseSql = `SELECT msg_seq, group_id, author_agent_id, mentions_json, related_task_id, content, created_at
                       FROM board_messages
                      WHERE group_id = ? AND msg_seq > ?
                      ORDER BY msg_seq ASC`;
    const rows = (
      opts?.limit !== undefined && opts.limit > 0
        ? this.conn.prepare(`${baseSql} LIMIT ?`).all(groupId, afterSeq, Math.floor(opts.limit))
        : this.conn.prepare(baseSql).all(groupId, afterSeq)
    ) as SqlRow[];
    return rows.map(toBoardMessage);
  }

  listGroupBoardMessages(
    groupId: string,
    options?: { afterSeq?: number; limit?: number }
  ): BoardMessage[] {
    return this.listBoardMessages(groupId, options);
  }

  getAgentBoardCursor(groupId: string, agentId: string): number {
    const row = this.conn
      .prepare(
        'SELECT last_read_msg_seq FROM agent_board_cursors WHERE group_id = ? AND agent_id = ?'
      )
      .get(groupId, agentId) as SqlRow | undefined;
    return row ? asNumber(row.last_read_msg_seq, 'last_read_msg_seq') : 0;
  }

  setAgentBoardCursor(groupId: string, agentId: string, lastReadMsgSeq: number): void {
    this.conn
      .prepare(
        `INSERT INTO agent_board_cursors (group_id, agent_id, last_read_msg_seq)
         VALUES (?, ?, ?)
         ON CONFLICT(group_id, agent_id) DO UPDATE SET last_read_msg_seq = excluded.last_read_msg_seq`
      )
      .run(groupId, agentId, lastReadMsgSeq);
  }

  readUnreadBoardMessages(
    groupId: string,
    agentId: string,
    advanceCursor = true
  ): BoardMessage[] {
    return this.conn.withTransaction(() => {
      const currentCursor = this.getAgentBoardCursor(groupId, agentId);
      const unread = this.listBoardMessages(groupId, { afterSeq: currentCursor });
      if (advanceCursor && unread.length > 0) {
        const lastMessage = unread[unread.length - 1];
        if (lastMessage) {
          this.setAgentBoardCursor(groupId, agentId, lastMessage.msgSeq);
        }
      }
      return unread;
    });
  }
}
