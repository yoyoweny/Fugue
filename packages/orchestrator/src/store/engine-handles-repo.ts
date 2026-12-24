import {
  isValidAgentEngineType,
  type AcpAgentCapabilities,
  type AcpSessionConfigOption,
  type AcpSessionHandleState,
  type AcpSessionModelInfo,
  type AgentEngineType,
  type CrossEngineHandoffMode,
  type EngineHandleTransportKind
} from '@fugue/protocol';
import { asNumber, asOptionalString, asString, type DbConnection } from './db-connection.js';
import type {
  SqlRow,
  StoredSessionEngineHandle,
  UpsertSessionEngineHandleInput
} from './types.js';

const VALID_TRANSPORT_KINDS = new Set<EngineHandleTransportKind>([
  'acp',
  'codex_exec_fallback',
  'legacy_bridge'
]);

function parseOptionalJson<T>(raw: string | undefined): T | undefined {
  if (!raw) {
    return undefined;
  }
  try {
    return JSON.parse(raw) as T;
  } catch {
    return undefined;
  }
}

function toStoredEngineHandle(row: SqlRow): StoredSessionEngineHandle | undefined {
  const engineType = asString(row.engine_type, 'engine_type') as AgentEngineType;
  if (!isValidAgentEngineType(engineType)) {
    // Gracefully skip unknown future engine types on downgrade instead of crashing history loads.
    return undefined;
  }
  const rawTransport = asString(row.transport_kind, 'transport_kind') as EngineHandleTransportKind;
  const transportKind: EngineHandleTransportKind = VALID_TRANSPORT_KINDS.has(rawTransport)
    ? rawTransport
    : 'acp';

  const acpSessionId = asOptionalString(row.acp_session_id);
  const currentModelId = asOptionalString(row.current_model_id);
  const currentModeId = asOptionalString(row.current_mode_id);
  const configOptions = parseOptionalJson<AcpSessionConfigOption[]>(
    asOptionalString(row.config_options_json)
  );
  const capabilities = parseOptionalJson<AcpAgentCapabilities>(
    asOptionalString(row.capabilities_json)
  );

  return {
    agentId: asString(row.agent_id, 'agent_id'),
    engineType,
    transportKind,
    ...(acpSessionId !== undefined ? { acpSessionId } : {}),
    cwd: asString(row.cwd, 'cwd'),
    lastSyncedTurn: asNumber(row.last_synced_turn, 'last_synced_turn'),
    lastInjectedCloudSeq: asNumber(row.last_injected_cloud_seq, 'last_injected_cloud_seq'),
    ...(currentModelId !== undefined ? { currentModelId } : {}),
    ...(currentModeId !== undefined ? { currentModeId } : {}),
    ...(Array.isArray(configOptions) ? { configOptions } : {}),
    ...(capabilities !== undefined && typeof capabilities === 'object' && capabilities !== null
      ? { capabilities }
      : {}),
    updatedAt: asNumber(row.updated_at, 'updated_at')
  };
}

export interface LiveAcpHandleOverlay {
  warm?: boolean;
  availableModels?: AcpSessionModelInfo[];
  lastHandoffMode?: CrossEngineHandoffMode;
}

export function toAcpSessionHandleState(
  engineType: Exclude<AgentEngineType, 'native'>,
  handle: StoredSessionEngineHandle,
  live?: LiveAcpHandleOverlay
): AcpSessionHandleState {
  return {
    engineType,
    transportKind: handle.transportKind,
    ...(handle.acpSessionId !== undefined ? { acpSessionId: handle.acpSessionId } : {}),
    cwd: handle.cwd,
    ...(handle.currentModelId !== undefined ? { currentModelId: handle.currentModelId } : {}),
    ...(handle.currentModeId !== undefined ? { currentModeId: handle.currentModeId } : {}),
    ...(live?.availableModels !== undefined ? { availableModels: live.availableModels } : {}),
    ...(handle.configOptions !== undefined ? { configOptions: handle.configOptions } : {}),
    ...(handle.capabilities?.promptCapabilities !== undefined
      ? { promptCapabilities: { ...handle.capabilities.promptCapabilities } }
      : {}),
    warm: live?.warm ?? false,
    ...(live?.lastHandoffMode !== undefined ? { lastHandoffMode: live.lastHandoffMode } : {}),
    lastSyncedTurn: handle.lastSyncedTurn,
    updatedAt: handle.updatedAt
  };
}

/**
 * Strictly local-only repository for per-(agent, engine) ACP/bridge session handles,
 * synced-turn watermarks, capabilities, and cloud-delta injection cursors.
 * Never synced to Cloud (`ON DELETE CASCADE` on `agents`).
 */
export class EngineHandlesRepo {
  constructor(private readonly conn: DbConnection) {}

  upsert(input: UpsertSessionEngineHandleInput): StoredSessionEngineHandle {
    const existing = this.get(input.agentId, input.engineType);
    const transportKind: EngineHandleTransportKind =
      input.transportKind ?? existing?.transportKind ?? 'acp';
    const acpSessionId =
      input.acpSessionId === undefined
        ? (existing?.acpSessionId ?? null)
        : input.acpSessionId;
    const rawLastSyncedTurn =
      typeof input.lastSyncedTurn === 'number' && Number.isFinite(input.lastSyncedTurn)
        ? input.lastSyncedTurn
        : (existing?.lastSyncedTurn ?? 0);
    const lastSyncedTurn = Math.max(0, Math.floor(rawLastSyncedTurn));
    const rawLastCloudSeq =
      typeof input.lastInjectedCloudSeq === 'number' && Number.isFinite(input.lastInjectedCloudSeq)
        ? input.lastInjectedCloudSeq
        : (existing?.lastInjectedCloudSeq ?? 0);
    const lastInjectedCloudSeq = Math.max(0, Math.floor(rawLastCloudSeq));
    const currentModelId =
      input.currentModelId === undefined
        ? (existing?.currentModelId ?? null)
        : input.currentModelId;
    const currentModeId =
      input.currentModeId === undefined
        ? (existing?.currentModeId ?? null)
        : input.currentModeId;
    const configOptionsJson =
      input.configOptions === undefined
        ? existing?.configOptions !== undefined
          ? JSON.stringify(existing.configOptions)
          : null
        : input.configOptions === null
          ? null
          : JSON.stringify(input.configOptions);
    const capabilitiesJson =
      input.capabilities === undefined
        ? existing?.capabilities !== undefined
          ? JSON.stringify(existing.capabilities)
          : null
        : input.capabilities === null
          ? null
          : JSON.stringify(input.capabilities);
    const updatedAt =
      typeof input.updatedAt === 'number' && Number.isFinite(input.updatedAt)
        ? Math.floor(input.updatedAt)
        : Date.now();

    this.conn
      .prepare(
        `INSERT INTO session_engine_handles (
           agent_id, engine_type, transport_kind, acp_session_id, cwd,
           last_synced_turn, last_injected_cloud_seq, current_model_id, current_mode_id,
           config_options_json, capabilities_json, updated_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(agent_id, engine_type) DO UPDATE SET
           transport_kind = excluded.transport_kind,
           acp_session_id = excluded.acp_session_id,
           cwd = excluded.cwd,
           last_synced_turn = excluded.last_synced_turn,
           last_injected_cloud_seq = excluded.last_injected_cloud_seq,
           current_model_id = excluded.current_model_id,
           current_mode_id = excluded.current_mode_id,
           config_options_json = excluded.config_options_json,
           capabilities_json = excluded.capabilities_json,
           updated_at = excluded.updated_at`
      )
      .run(
        input.agentId,
        input.engineType,
        transportKind,
        acpSessionId,
        input.cwd,
        lastSyncedTurn,
        lastInjectedCloudSeq,
        currentModelId,
        currentModeId,
        configOptionsJson,
        capabilitiesJson,
        updatedAt
      );

    return this.get(input.agentId, input.engineType)!;
  }

  get(agentId: string, engineType: AgentEngineType): StoredSessionEngineHandle | undefined {
    const row = this.conn
      .prepare(
        `SELECT agent_id, engine_type, transport_kind, acp_session_id, cwd,
                last_synced_turn, last_injected_cloud_seq, current_model_id, current_mode_id,
                config_options_json, capabilities_json, updated_at
           FROM session_engine_handles
          WHERE agent_id = ? AND engine_type = ?`
      )
      .get(agentId, engineType) as SqlRow | undefined;
    return row ? toStoredEngineHandle(row) : undefined;
  }

  listByAgent(agentId: string): StoredSessionEngineHandle[] {
    const rows = this.conn
      .prepare(
        `SELECT agent_id, engine_type, transport_kind, acp_session_id, cwd,
                last_synced_turn, last_injected_cloud_seq, current_model_id, current_mode_id,
                config_options_json, capabilities_json, updated_at
           FROM session_engine_handles
          WHERE agent_id = ?
          ORDER BY updated_at DESC, engine_type ASC`
      )
      .all(agentId) as SqlRow[];
    return rows
      .map(toStoredEngineHandle)
      .filter((entry): entry is StoredSessionEngineHandle => entry !== undefined);
  }

  delete(agentId: string, engineType: AgentEngineType): boolean {
    const res = this.conn
      .prepare('DELETE FROM session_engine_handles WHERE agent_id = ? AND engine_type = ?')
      .run(agentId, engineType);
    return Number(res.changes ?? 0) > 0;
  }

  deleteByAgent(agentId: string): number {
    const res = this.conn
      .prepare('DELETE FROM session_engine_handles WHERE agent_id = ?')
      .run(agentId);
    return Number(res.changes ?? 0);
  }

  deleteByEngine(engineType: AgentEngineType): number {
    const res = this.conn
      .prepare('DELETE FROM session_engine_handles WHERE engine_type = ?')
      .run(engineType);
    return Number(res.changes ?? 0);
  }

  /**
   * Invalidates any engine handle whose synced turn watermark exceeds `maxValidTurn`,
   * has an active `acp_session_id` at watermark 0, or on full rewind to turn 0,
   * forcing a fresh `full_projection` while preserving model/config preferences.
   */
  invalidateAfterTurn(agentId: string, maxValidTurn: number, now = Date.now()): number {
    const safeTurn = Number.isFinite(maxValidTurn) ? Math.max(0, Math.floor(maxValidTurn)) : 0;
    const safeNow = Number.isFinite(now) ? Math.floor(now) : Date.now();
    const res = this.conn
      .prepare(
        `UPDATE session_engine_handles
            SET acp_session_id = NULL,
                last_synced_turn = 0,
                updated_at = ?
          WHERE agent_id = ?
            AND (
              last_synced_turn > ?
              OR (? <= 0 AND acp_session_id IS NOT NULL)
              OR (acp_session_id IS NOT NULL AND last_synced_turn = 0)
            )`
      )
      .run(safeNow, agentId, safeTurn, safeTurn);
    return Number(res.changes ?? 0);
  }

  /**
   * Monotonically records that remote Cloud Sync deltas up to `cloudSeq` have been
   * projected into `(agentId, engineType)`.
   */
  markCloudSeqInjected(
    agentId: string,
    engineType: AgentEngineType,
    cloudSeq: number,
    now = Date.now()
  ): boolean {
    const safeSeq = Number.isFinite(cloudSeq) ? Math.max(0, Math.floor(cloudSeq)) : 0;
    const safeNow = Number.isFinite(now) ? Math.floor(now) : Date.now();
    const res = this.conn
      .prepare(
        `UPDATE session_engine_handles
            SET last_injected_cloud_seq = MAX(last_injected_cloud_seq, ?),
                updated_at = ?
          WHERE agent_id = ? AND engine_type = ?`
      )
      .run(safeSeq, safeNow, agentId, engineType);
    return Number(res.changes ?? 0) > 0;
  }
}
