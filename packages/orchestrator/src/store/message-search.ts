import type {
  CanonicalMessage,
  ContentBlock,
  SessionSearchHit,
  SessionSearchMessagesRpcParams,
  SessionSearchMessagesRpcResult
} from '@fugue/protocol';
import { asNumber, asString, type DbConnection } from './db-connection.js';
import {
  isInternalSystemUserPromptText,
  splitUserBlocksAndFileAttachments
} from './message-helpers.js';
import { toStoredSessionMessage } from './row-mappers.js';
import type { SqlRow } from './types.js';

/**
 * Indexed bounded query over canonical `session_messages` supporting turn-range and
 * keyword recall without scanning unrelated sessions.
 */
export function queryAgentMessages(
  conn: DbConnection,
  agentId: string,
  options?: {
    startTurn?: number;
    endTurn?: number;
    query?: string;
    limit?: number;
  }
): CanonicalMessage[] {
  const clauses: string[] = ['agent_id = ?'];
  const args: Array<string | number> = [agentId];

  if (options?.startTurn !== undefined && Number.isFinite(options.startTurn)) {
    clauses.push('turn_index >= ?');
    args.push(Math.max(0, Math.floor(options.startTurn)));
  }
  if (options?.endTurn !== undefined && Number.isFinite(options.endTurn)) {
    clauses.push('turn_index <= ?');
    args.push(Math.max(0, Math.floor(options.endTurn)));
  }

  const safeLimit = Math.min(100, Math.max(1, Math.floor(options?.limit ?? 20)));
  const trimmedQuery = options?.query?.trim().toLowerCase() ?? '';

  const sql =
    trimmedQuery.length > 0
      ? `SELECT agent_id, project_id, seq_order, message_id, run_id, model_id, origin_provider,
                origin_engine_type, role, turn_index, blocks_json, created_at
           FROM session_messages
          WHERE ${clauses.join(' AND ')}
          ORDER BY turn_index ASC, seq_order ASC`
      : `SELECT agent_id, project_id, seq_order, message_id, run_id, model_id, origin_provider,
                origin_engine_type, role, turn_index, blocks_json, created_at
           FROM session_messages
          WHERE ${clauses.join(' AND ')}
          ORDER BY turn_index ASC, seq_order ASC
          LIMIT ?`;

  const rows = (
    trimmedQuery.length > 0
      ? conn.prepareDynamic(sql).all(...args)
      : conn.prepareDynamic(sql).all(...args, safeLimit)
  ) as SqlRow[];

  const messages = rows.map((row) => toStoredSessionMessage(row).message);
  if (trimmedQuery.length === 0) {
    return messages;
  }

  const keywords = trimmedQuery.split(/\s+/).filter((token) => token.length > 0);
  const matched: Array<{ msg: CanonicalMessage; score: number }> = [];
  for (const msg of messages) {
    const hay = msg.blocks
      .map((block) => {
        if (block.type === 'text') return block.text;
        if (block.type === 'thinking') return block.thinking;
        if (block.type === 'image') return `[image ${block.fileName ?? block.mimeType}]`;
        if (block.type === 'tool_result') return `${block.toolName} ${block.content}`;
        return `${block.toolName} ${JSON.stringify(block.args)}`;
      })
      .join('\n')
      .toLowerCase();

    let score = 0;
    if (hay.includes(trimmedQuery)) {
      score += 10;
    }
    for (const kw of keywords) {
      if (hay.includes(kw)) {
        score += 2;
      }
    }
    if (score > 0) {
      matched.push({ msg, score });
    }
  }

  matched.sort((a, b) => b.score - a.score || b.msg.turnIndex - a.msg.turnIndex);
  return matched.slice(0, safeLimit).map((item) => item.msg);
}

/**
 * Global & project-scoped full-text search across `session_messages` and `agents.display_name`
 * powering the `Cmd/Ctrl + K` Command Palette (`session.searchMessages`).
 */
export function searchSessionMessages(
  conn: DbConnection,
  params: SessionSearchMessagesRpcParams
): SessionSearchMessagesRpcResult {
  const rawQuery = params.query?.trim() ?? '';
  if (rawQuery.length === 0) {
    return { hits: [] };
  }

  const lowerQuery = rawQuery.toLowerCase();
  const escapedLike = lowerQuery.replace(/[\\%_]/g, (ch) => `\\${ch}`);
  const likePattern = `%${escapedLike}%`;
  const safeLimit = Math.min(100, Math.max(1, Math.floor(params.limit ?? 30)));
  const includeArchived = params.includeArchived === true;
  const projectFilter = params.projectId?.trim() || undefined;

  const buildSnippet = (fullText: string): string => {
    const normalized = fullText.replace(/\s+/g, ' ').trim();
    if (normalized.length <= 140) {
      return normalized;
    }
    const idx = normalized.toLowerCase().indexOf(lowerQuery);
    if (idx === -1) {
      return `${normalized.slice(0, 137)}...`;
    }
    const start = Math.max(0, idx - 48);
    const end = Math.min(normalized.length, idx + rawQuery.length + 80);
    const prefix = start > 0 ? '...' : '';
    const suffix = end < normalized.length ? '...' : '';
    return `${prefix}${normalized.slice(start, end)}${suffix}`;
  };

  const whereClauses: string[] = [
    "sm.role IN ('user', 'assistant')",
    "(LOWER(sm.blocks_json) LIKE ? ESCAPE '\\' OR LOWER(a.display_name) LIKE ? ESCAPE '\\')"
  ];
  const sqlArgs: Array<string | number> = [likePattern, likePattern];

  if (projectFilter) {
    whereClauses.push('sm.project_id = ?');
    sqlArgs.push(projectFilter);
  }
  if (!includeArchived) {
    whereClauses.push('a.archived_at IS NULL');
  }

  const candidateCap = Math.min(400, safeLimit * 6);
  const rows = conn
    .prepareDynamic(
      `SELECT sm.message_id, sm.project_id, p.name AS project_name,
              sm.agent_id, a.display_name AS agent_name,
              sm.role, sm.blocks_json, sm.created_at
         FROM session_messages sm
         JOIN agents a ON a.agent_id = sm.agent_id
         JOIN projects p ON p.project_id = sm.project_id
        WHERE ${whereClauses.join(' AND ')}
        ORDER BY sm.created_at DESC, sm.seq_order DESC
        LIMIT ?`
    )
    .all(...sqlArgs, candidateCap) as SqlRow[];

  const hits: SessionSearchHit[] = [];
  const agentsWithHits = new Set<string>();

  for (const row of rows) {
    if (hits.length >= safeLimit) {
      break;
    }
    const role = asString(row.role, 'role') as 'user' | 'assistant';
    let blocks: ContentBlock[] = [];
    try {
      const parsed = JSON.parse(asString(row.blocks_json, 'blocks_json')) as unknown;
      if (Array.isArray(parsed)) {
        blocks = parsed as ContentBlock[];
      }
    } catch {
      continue;
    }

    let visibleText = '';
    if (role === 'user') {
      const { userText, parsedAttachments } = splitUserBlocksAndFileAttachments(blocks);
      if (isInternalSystemUserPromptText(userText)) {
        continue;
      }
      const attNames = parsedAttachments.map((att) => att.fileName).join(' ');
      visibleText = attNames ? `${userText} [${attNames}]`.trim() : userText;
    } else {
      visibleText = blocks
        .filter((b): b is Extract<ContentBlock, { type: 'text' }> => b.type === 'text')
        .map((b) => b.text)
        .join('\n');
    }

    const agentName = asString(row.agent_name, 'agent_name');
    const textMatched = visibleText.toLowerCase().includes(lowerQuery);
    const nameMatched = agentName.toLowerCase().includes(lowerQuery);
    if (!textMatched && !nameMatched) {
      continue;
    }
    if (visibleText.trim().length === 0 && !nameMatched) {
      continue;
    }

    const agentId = asString(row.agent_id, 'agent_id');
    agentsWithHits.add(agentId);
    hits.push({
      messageId: asString(row.message_id, 'message_id'),
      projectId: asString(row.project_id, 'project_id'),
      projectName: asString(row.project_name, 'project_name'),
      agentId,
      agentName,
      role,
      snippet: buildSnippet(visibleText.trim() || agentName),
      createdAt: asNumber(row.created_at, 'created_at')
    });
  }

  // Include matching agents that have zero message hits (e.g. freshly named agents)
  if (hits.length < safeLimit) {
    const agentClauses: string[] = ["LOWER(a.display_name) LIKE ? ESCAPE '\\'"];
    const agentArgs: Array<string | number> = [likePattern];
    if (projectFilter) {
      agentClauses.push('a.project_id = ?');
      agentArgs.push(projectFilter);
    }
    if (!includeArchived) {
      agentClauses.push('a.archived_at IS NULL');
    }
    const agentRows = conn
      .prepareDynamic(
        `SELECT a.agent_id, a.project_id, p.name AS project_name, a.display_name, a.created_at
           FROM agents a
           JOIN projects p ON p.project_id = a.project_id
          WHERE ${agentClauses.join(' AND ')}
          ORDER BY a.created_at DESC
          LIMIT ?`
      )
      .all(...agentArgs, safeLimit - hits.length) as SqlRow[];

    for (const r of agentRows) {
      const agentId = asString(r.agent_id, 'agent_id');
      if (agentsWithHits.has(agentId)) {
        continue;
      }
      const agentName = asString(r.display_name, 'display_name');
      hits.push({
        messageId: `agent:${agentId}`,
        projectId: asString(r.project_id, 'project_id'),
        projectName: asString(r.project_name, 'project_name'),
        agentId,
        agentName,
        role: 'system',
        snippet: agentName,
        createdAt: asNumber(r.created_at, 'created_at')
      });
      if (hits.length >= safeLimit) {
        break;
      }
    }
  }

  return { hits };
}
