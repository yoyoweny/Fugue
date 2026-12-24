import type { IncomingMessage, ServerResponse } from 'node:http';
import type { EventEnvelope } from '@fugue/protocol';
import {
  GENERAL_WORKSPACE_PROJECT_ID,
  type LocalWorkspaceOrchestrator
} from '../orchestrator.js';
import { writeJson } from './auth-guard.js';
import {
  formatSseFrame,
  mergeProjectBacklogQueues,
  parseGlobalProjectCursors,
  parseNonNegativeInt
} from './sse-helpers.js';
import type { SseClient } from './types.js';

export class GatewaySseHub {
  private readonly orchestrator: LocalWorkspaceOrchestrator;
  private readonly generalWorkspaceRoot?: string;
  private readonly sseHeartbeatMs: number;
  private readonly sseClients = new Set<SseClient>();
  private readonly sseClientsByClientId = new Map<string, SseClient>();
  private heartbeatTimer: ReturnType<typeof setInterval> | undefined;

  constructor(options: {
    orchestrator: LocalWorkspaceOrchestrator;
    generalWorkspaceRoot?: string;
    sseHeartbeatMs: number;
  }) {
    this.orchestrator = options.orchestrator;
    this.generalWorkspaceRoot = options.generalWorkspaceRoot;
    this.sseHeartbeatMs = options.sseHeartbeatMs;
  }

  get activeClientCount(): number {
    return this.sseClients.size;
  }

  startHeartbeat(): void {
    if (this.sseHeartbeatMs <= 0 || this.heartbeatTimer) {
      return;
    }
    this.heartbeatTimer = setInterval(() => {
      for (const client of this.sseClients) {
        if (
          client.closed ||
          client.res.writableEnded ||
          client.res.destroyed ||
          client.req.socket?.destroyed
        ) {
          this.removeSseClient(client);
          continue;
        }
        try {
          client.res.write(': ping\n\n');
        } catch {
          this.removeSseClient(client, true);
        }
      }
    }, this.sseHeartbeatMs);
    this.heartbeatTimer.unref();
  }

  stopAndCloseAll(): void {
    if (this.heartbeatTimer) {
      clearInterval(this.heartbeatTimer);
      this.heartbeatTimer = undefined;
    }
    for (const client of Array.from(this.sseClients)) {
      this.removeSseClient(client, true);
    }
    this.sseClients.clear();
    this.sseClientsByClientId.clear();
  }

  private removeSseClient(client: SseClient, forceDestroySocket = false): void {
    client.closed = true;
    this.sseClients.delete(client);
    if (client.clientId && this.sseClientsByClientId.get(client.clientId) === client) {
      this.sseClientsByClientId.delete(client.clientId);
    }
    if (forceDestroySocket) {
      try {
        if (!client.res.writableEnded) {
          client.res.end();
        }
      } catch {
        // Ignore already-closed stream errors.
      }
      try {
        client.req.socket?.destroy();
      } catch {
        // Ignore already-destroyed socket errors.
      }
    }
  }

  private writeSseEnvelope(client: SseClient, envelope: EventEnvelope): boolean {
    if (client.closed || client.res.writableEnded || client.res.destroyed) {
      this.removeSseClient(client);
      return false;
    }
    const prevSeq = client.highestSentSeqByProject.get(envelope.projectId) ?? 0;
    if (envelope.seq <= prevSeq) {
      return true;
    }
    try {
      client.res.write(formatSseFrame(envelope));
      client.highestSentSeqByProject.set(envelope.projectId, envelope.seq);
      return true;
    } catch {
      this.removeSseClient(client, true);
      return false;
    }
  }

  async handleSseRequest(
    req: IncomingMessage,
    res: ServerResponse,
    url: URL,
    corsHeaders: Record<string, string>
  ): Promise<void> {
    let registeredClient: SseClient | undefined;
    try {
      const rawScope = url.searchParams.get('scope')?.trim().toLowerCase();
    const isGlobalScope = rawScope === 'all';
    const rawClientId = url.searchParams.get('clientId')?.trim();
    const clientId = rawClientId && rawClientId.length > 0 ? rawClientId : undefined;
    const projectId = url.searchParams.get('projectId')?.trim();

    if (!isGlobalScope && !projectId) {
      writeJson(
        res,
        400,
        {
          error: 'MISSING_PROJECT_ID',
          message: 'Query parameter "projectId" (or "scope=all") is required.'
        },
        corsHeaders
      );
      return;
    }

    let globalCursors: Map<string, number> | undefined;
    if (isGlobalScope) {
      const parsedCursors = parseGlobalProjectCursors(
        req.headers['x-fugue-project-cursors'],
        url.searchParams.get('cursors')
      );
      if ('error' in parsedCursors) {
        writeJson(
          res,
          400,
          {
            error: 'INVALID_PROJECT_CURSORS',
            message: parsedCursors.error
          },
          corsHeaders
        );
        return;
      }
      if (parsedCursors.provided) {
        globalCursors = parsedCursors.cursors;
      }
    } else if (projectId) {
      let project = this.orchestrator.store.getProject(projectId);
      if (!project && projectId === GENERAL_WORKSPACE_PROJECT_ID && this.generalWorkspaceRoot) {
        project = await this.orchestrator.ensureGeneralWorkspace(this.generalWorkspaceRoot);
      }
      if (!project) {
        writeJson(
          res,
          404,
          { error: 'PROJECT_NOT_FOUND', message: `Project not found: ${projectId}` },
          corsHeaders
        );
        return;
      }
    }

    if (clientId) {
      const prior = this.sseClientsByClientId.get(clientId);
      if (prior) {
        this.removeSseClient(prior, true);
      }
    }

    const querySeq = parseNonNegativeInt(url.searchParams.get('lastSeenSeq'));
    const rawHeaderLastEventId = req.headers['last-event-id'];
    const headerSeq = parseNonNegativeInt(
      Array.isArray(rawHeaderLastEventId) ? rawHeaderLastEventId[0] : rawHeaderLastEventId
    );
    const lastSeenSeq = Math.max(querySeq ?? 0, headerSeq ?? 0);

    res.writeHead(200, {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no',
      ...corsHeaders
    });
    res.flushHeaders();

    const highestSentSeqByProject = new Map<string, number>();
    if (!isGlobalScope && projectId) {
      highestSentSeqByProject.set(projectId, lastSeenSeq);
    } else if (isGlobalScope && globalCursors) {
      for (const [projId, seq] of globalCursors.entries()) {
        highestSentSeqByProject.set(projId, seq);
      }
      for (const project of this.orchestrator.store.listProjects()) {
        if (!globalCursors.has(project.projectId)) {
          highestSentSeqByProject.set(
            project.projectId,
            this.orchestrator.store.getProjectLastEventSeq(project.projectId)
          );
        }
      }
    }

    const shouldReplayGlobal = isGlobalScope && globalCursors !== undefined;

    const client: SseClient = {
      scope: isGlobalScope ? 'all' : 'project',
      ...(!isGlobalScope && projectId ? { projectId } : {}),
      ...(clientId !== undefined ? { clientId } : {}),
      req,
      res,
      highestSentSeqByProject,
      replaying: !isGlobalScope || shouldReplayGlobal,
      buffer: [],
      closed: false
    };
    this.sseClients.add(client);
    registeredClient = client;
    if (clientId) {
      this.sseClientsByClientId.set(clientId, client);
    }

    const onDisconnect = (): void => {
      this.removeSseClient(client);
    };
    req.once('close', onDisconnect);
    res.once('close', onDisconnect);
    res.once('error', onDisconnect);

    if (isGlobalScope) {
      if (!shouldReplayGlobal) {
        if (!res.writableEnded) {
          try {
            res.write(
              `: subscribed scope=all${clientId ? ` clientId=${clientId}` : ''}\n\n`
            );
          } catch {
            this.removeSseClient(client, true);
          }
        }
        return;
      }

      const queues: EventEnvelope[][] = [];
      for (const [pid, afterSeq] of globalCursors!.entries()) {
        if (!this.orchestrator.store.getProject(pid)) {
          continue;
        }
        const events = this.orchestrator.listEventsSince(pid, afterSeq);
        if (events.length > 0) {
          queues.push(events);
        }
      }

      const mergedBacklog = mergeProjectBacklogQueues(queues);
      for (const env of mergedBacklog) {
        if (!this.writeSseEnvelope(client, env)) {
          return;
        }
      }

      client.replaying = false;
      for (const buffered of client.buffer) {
        if (!this.writeSseEnvelope(client, buffered)) {
          return;
        }
      }
      client.buffer.length = 0;

      if (mergedBacklog.length === 0 && !client.closed && !res.writableEnded) {
        try {
          res.write(
            `: subscribed scope=all replayed=0${clientId ? ` clientId=${clientId}` : ''}\n\n`
          );
        } catch {
          this.removeSseClient(client, true);
        }
      }
      return;
    }

    const targetProjectId = projectId!;
    const backlog = this.orchestrator.listEventsSince(targetProjectId, lastSeenSeq);
    for (const env of backlog) {
      if (!this.writeSseEnvelope(client, env)) {
        return;
      }
    }

    client.replaying = false;
    for (const buffered of client.buffer) {
      if (!this.writeSseEnvelope(client, buffered)) {
        return;
      }
    }
    client.buffer.length = 0;

    if (backlog.length === 0 && !client.closed && !res.writableEnded) {
      try {
        res.write(`: subscribed project=${targetProjectId} afterSeq=${lastSeenSeq}\n\n`);
      } catch {
        this.removeSseClient(client, true);
      }
    }
    } catch (err) {
      if (registeredClient) {
        this.removeSseClient(registeredClient, true);
      }
      if (!res.headersSent && !res.writableEnded && !res.destroyed) {
        try {
          writeJson(
            res,
            500,
            {
              error: 'SSE_INTERNAL_ERROR',
              message: err instanceof Error ? err.message : 'Unexpected SSE stream error.'
            },
            corsHeaders
          );
        } catch {
          try { res.destroy(); } catch { /* ignore */ }
        }
      } else if (!res.writableEnded && !res.destroyed) {
        try { res.end(); } catch { /* ignore */ }
      }
    }
  }

  broadcastEvent(envelope: EventEnvelope): void {
    for (const client of this.sseClients) {
      if (client.scope === 'project' && client.projectId !== envelope.projectId) {
        continue;
      }
      if (client.closed || client.res.writableEnded || client.res.destroyed) {
        this.removeSseClient(client);
        continue;
      }
      if (client.replaying) {
        client.buffer.push(envelope);
        continue;
      }
      this.writeSseEnvelope(client, envelope);
    }
  }

  broadcastExternalRelayEvent(envelope: EventEnvelope): void {
    for (const client of this.sseClients) {
      if (client.scope === 'project' && client.projectId !== envelope.projectId) {
        continue;
      }
      if (client.closed || client.res.writableEnded || client.res.destroyed) {
        this.removeSseClient(client);
        continue;
      }
      try {
        client.res.write(formatSseFrame(envelope));
      } catch {
        this.removeSseClient(client, true);
      }
    }
  }

  /**
   * Broadcasts a transient global system/lifecycle event (such as `acp.lifecycle.progress`)
   * to every open SSE client without mutating per-project SQLite replay cursors.
   */
  broadcastGlobalEvent(envelope: EventEnvelope): void {
    for (const client of this.sseClients) {
      if (client.closed || client.res.writableEnded || client.res.destroyed) {
        this.removeSseClient(client);
        continue;
      }
      try {
        client.res.write(formatSseFrame(envelope));
      } catch {
        this.removeSseClient(client, true);
      }
    }
  }
}
