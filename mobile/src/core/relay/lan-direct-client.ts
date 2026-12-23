import type {
  AcpAgentDescriptor,
  AgentCreateRpcParams,
  AgentEngineType,
  AgentInstanceSummary,
  CloudDeviceEngineCapability,
  EventEnvelope,
  ProjectWorkspace,
  SessionAbortRpcParams,
  SessionAbortRpcResult,
  SessionAnswerChoiceRpcParams,
  SessionAnswerChoiceRpcResult,
  SessionApproveToolRpcParams,
  SessionApproveToolRpcResult,
  SessionGetHistoryRpcParams,
  SessionGetHistoryRpcResult,
  SessionSendRpcParams,
  SessionSendRpcResult,
  SwarmSessionSnapshot,
  WorkspaceGitDiffRpcResult
} from '@fugue/protocol';
import {
  openProgressiveXhrSse,
  readUniversalSseEvents,
  type ParsedSseEvent
} from '../direct/sse-parser';
import type { LanHostRecord } from '../mobile-types';
import type {
  LanDirectClientOptions,
  LanEndpointTarget,
  MobileFetchLike,
  MobileFetchResponseLike
} from './types';

export class LanDirectClient {
  private readonly fetchImpl: MobileFetchLike;
  private readonly hasCustomFetch: boolean;
  private readonly nowFn: () => number;
  private rpcCounter = 0;

  constructor(options?: LanDirectClientOptions) {
    this.hasCustomFetch = Boolean(options?.fetchImpl);
    this.fetchImpl =
      options?.fetchImpl ?? ((url, init) => fetch(url, init) as Promise<MobileFetchResponseLike>);
    this.nowFn = options?.now ?? Date.now;
  }

  buildBaseUrl(endpoint: LanEndpointTarget): string {
    const proto = endpoint.protocol ?? 'http';
    const formattedHost =
      endpoint.host.includes(':') && !endpoint.host.startsWith('[')
        ? `[${endpoint.host}]`
        : endpoint.host;
    return `${proto}://${formattedHost}:${endpoint.port}`;
  }

  async callRpcWithTiming<TResult = unknown>(
    endpoint: LanEndpointTarget,
    method: string,
    params?: unknown,
    signal?: AbortSignal,
    timeoutMs?: number
  ): Promise<{ result: TResult; latencyMs: number }> {
    this.rpcCounter += 1;
    const id = `lan-rpc-${this.rpcCounter}`;
    const baseUrl = this.buildBaseUrl(endpoint);
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      Accept: 'application/json'
    };
    if (endpoint.token.trim()) {
      headers.Authorization = `Bearer ${endpoint.token.trim()}`;
    }

    const effectiveTimeoutMs = typeof timeoutMs === 'number' && timeoutMs > 0 ? timeoutMs : undefined;
    const timeoutController = effectiveTimeoutMs !== undefined ? new AbortController() : null;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const onCallerAbort = (): void => {
      timeoutController?.abort();
    };
    if (timeoutController) {
      if (signal?.aborted) {
        timeoutController.abort();
      } else if (signal) {
        signal.addEventListener('abort', onCallerAbort, { once: true });
      }
      timer = setTimeout(() => timeoutController.abort(), effectiveTimeoutMs);
    }

    const requestSignal = timeoutController ? timeoutController.signal : signal;
    const t0 = this.nowFn();
    let res: MobileFetchResponseLike;
    try {
      res = await this.fetchImpl(`${baseUrl}/rpc`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ jsonrpc: '2.0', id, method, params: params ?? {} }),
        signal: requestSignal
      });
    } catch (err) {
      if (
        effectiveTimeoutMs !== undefined &&
        !signal?.aborted &&
        err instanceof Error &&
        err.name === 'AbortError'
      ) {
        throw new Error(`LAN RPC ${method} timed out after ${effectiveTimeoutMs}ms`);
      }
      throw err;
    } finally {
      if (timer !== null) clearTimeout(timer);
      if (signal && timeoutController) {
        signal.removeEventListener('abort', onCallerAbort);
      }
    }
    const latencyMs = Math.max(0, this.nowFn() - t0);

    if (!res.ok) {
      let detail = `${res.status}`;
      try {
        const bodyText = await res.text();
        if (bodyText) {
          detail = `${res.status}: ${bodyText.slice(0, 200)}`;
        }
      } catch {
        // Ignore body read error.
      }
      throw new Error(`LAN RPC ${method} HTTP failed (${detail})`);
    }

    const payload = (await res.json()) as {
      jsonrpc?: string;
      result?: TResult;
      error?: { code?: number; message?: string };
    };
    if (payload && typeof payload === 'object' && payload.error) {
      throw new Error(payload.error.message || `LAN RPC ${method} error (${payload.error.code ?? -1})`);
    }
    return { result: payload.result as TResult, latencyMs };
  }

  async callRpc<TResult = unknown>(
    endpoint: LanEndpointTarget,
    method: string,
    params?: unknown,
    signal?: AbortSignal,
    timeoutMs?: number
  ): Promise<TResult> {
    const { result } = await this.callRpcWithTiming<TResult>(
      endpoint,
      method,
      params,
      signal,
      timeoutMs
    );
    return result;
  }

  async probeHost(input: {
    host: string;
    port: number;
    token: string;
    name?: string;
    deviceId?: string;
    protocol?: 'http' | 'https';
  }): Promise<{ record: LanHostRecord; projects: ProjectWorkspace[] }> {
    const endpoint: LanEndpointTarget = {
      host: input.host.trim(),
      port: input.port,
      token: input.token.trim(),
      protocol: input.protocol
    };
    const { result: rawProjects, latencyMs } = await this.callRpcWithTiming<
      ProjectWorkspace[] | { projects?: ProjectWorkspace[] }
    >(endpoint, 'project.list', {});
    const projects = Array.isArray(rawProjects) ? rawProjects : (rawProjects?.projects ?? []);

    const engines: CloudDeviceEngineCapability[] = [
      { engineType: 'native', displayName: 'Fugue Native', available: true }
    ];

    try {
      const rawAcp = await this.callRpc<AcpAgentDescriptor[] | { agents?: AcpAgentDescriptor[] }>(
        endpoint, 'acp.listAgents', {}
      );
      const acpList = Array.isArray(rawAcp) ? rawAcp : (rawAcp?.agents ?? []);
      for (const acp of acpList) {
        const presetId = (acp as { presetId?: string; id?: string }).presetId ?? acp.id;
        const engineType = (
          presetId && !presetId.startsWith('acp:') ? `acp:${presetId}` : presetId
        ) as AgentEngineType;
        if (engineType && !engines.some((e) => e.engineType === engineType)) {
          engines.push({
            engineType,
            displayName:
              (acp as { displayName?: string; name?: string }).displayName ??
              (acp as { name?: string }).name ??
              engineType,
            available: (acp as { available?: boolean; enabled?: boolean }).available ?? true
          });
        }
      }
    } catch {
      // Optional ACP discovery.
    }

    try {
      const rawBridges = await this.callRpc<
        | Array<{ engineType?: AgentEngineType; displayName?: string; available?: boolean }>
        | { bridges?: Array<{ engineType?: AgentEngineType; displayName?: string; available?: boolean }> }
      >(endpoint, 'bridge.listStatus', {});
      const bridgeList = Array.isArray(rawBridges) ? rawBridges : (rawBridges?.bridges ?? []);
      for (const br of bridgeList) {
        if (br.engineType && !engines.some((e) => e.engineType === br.engineType)) {
          engines.push({
            engineType: br.engineType,
            displayName: br.displayName ?? br.engineType,
            available: br.available ?? true
          });
        }
      }
    } catch {
      // Optional bridge status discovery.
    }

    const sanitizedHost = endpoint.host.replace(/[^A-Za-z0-9._-]/g, '_');
    const deviceId = input.deviceId?.trim() || `lan_${sanitizedHost}_${endpoint.port}`;
    const name = input.name?.trim() || `${endpoint.host}:${endpoint.port}`;

    const record: LanHostRecord = {
      deviceId,
      name,
      host: endpoint.host,
      port: endpoint.port,
      token: endpoint.token,
      online: true,
      latencyMs,
      lastSeenAt: this.nowFn(),
      platform: 'macos',
      activeRunCount: 0,
      engines
    };

    return { record, projects };
  }

  async listProjects(endpoint: LanEndpointTarget): Promise<ProjectWorkspace[]> {
    const res = await this.callRpc<ProjectWorkspace[] | { projects: ProjectWorkspace[] }>(endpoint, 'project.list', {});
    return Array.isArray(res) ? res : (res?.projects ?? []);
  }
  async listAgents(endpoint: LanEndpointTarget, projectId: string): Promise<AgentInstanceSummary[]> {
    const res = await this.callRpc<AgentInstanceSummary[] | { agents: AgentInstanceSummary[] }>(endpoint, 'agent.list', { projectId });
    return Array.isArray(res) ? res : (res?.agents ?? []);
  }
  async listAcpAgents(endpoint: LanEndpointTarget): Promise<AcpAgentDescriptor[]> {
    const res = await this.callRpc<{ agents: AcpAgentDescriptor[] } | AcpAgentDescriptor[]>(endpoint, 'acp.listAgents', {});
    return Array.isArray(res) ? res : (res?.agents ?? []);
  }
  async createAgent(endpoint: LanEndpointTarget, params: AgentCreateRpcParams): Promise<AgentInstanceSummary> {
    const res = await this.callRpc<AgentInstanceSummary | { agent: AgentInstanceSummary }>(endpoint, 'agent.create', params);
    return 'agent' in res ? res.agent : res;
  }
  async getSessionHistory(endpoint: LanEndpointTarget, params: SessionGetHistoryRpcParams): Promise<SessionGetHistoryRpcResult> {
    return this.callRpc<SessionGetHistoryRpcResult>(endpoint, 'session.getHistory', params);
  }
  async sendPrompt(endpoint: LanEndpointTarget, params: SessionSendRpcParams): Promise<SessionSendRpcResult> {
    return this.callRpc<SessionSendRpcResult>(endpoint, 'session.send', params);
  }
  async abortSession(endpoint: LanEndpointTarget, params: SessionAbortRpcParams): Promise<SessionAbortRpcResult> {
    return this.callRpc<SessionAbortRpcResult>(endpoint, 'session.abort', params);
  }
  async approveTool(endpoint: LanEndpointTarget, params: SessionApproveToolRpcParams): Promise<SessionApproveToolRpcResult> {
    return this.callRpc<SessionApproveToolRpcResult>(endpoint, 'session.approveTool', params);
  }
  async answerChoice(endpoint: LanEndpointTarget, params: SessionAnswerChoiceRpcParams): Promise<SessionAnswerChoiceRpcResult> {
    return this.callRpc<SessionAnswerChoiceRpcResult>(endpoint, 'session.answerChoice', params);
  }
  async getSwarmSession(endpoint: LanEndpointTarget, params: { projectId: string; agentId: string }): Promise<SwarmSessionSnapshot | null> {
    const res = await this.callRpc<{ swarm: SwarmSessionSnapshot | null }>(endpoint, 'swarm.getSession', params);
    return res?.swarm ?? null;
  }
  async stopAllSwarm(endpoint: LanEndpointTarget, params: { projectId: string; coordinatorAgentId: string }): Promise<SwarmSessionSnapshot | null> {
    const res = await this.callRpc<{ ok: boolean; swarm: SwarmSessionSnapshot | null }>(endpoint, 'swarm.stopAll', params);
    return res?.swarm ?? null;
  }
  async getWorkspaceGitDiff(endpoint: LanEndpointTarget, params: { projectId: string; agentId?: string }): Promise<WorkspaceGitDiffRpcResult> {
    return this.callRpc<WorkspaceGitDiffRpcResult>(endpoint, 'workspace.gitDiff', params);
  }

  subscribeProjectEvents(
    endpoint: LanEndpointTarget,
    params: { projectId: string; scope?: 'all'; lastSeenSeq?: number; clientId?: string },
    onEvent: (envelope: EventEnvelope) => void
  ): { close: () => void } {
    const controller = new AbortController();
    let closed = false;
    let pollTimer: ReturnType<typeof setTimeout> | null = null;
    let xhrHandle: { close: () => void } | null = null;
    let cursorSeq = Math.max(0, params.lastSeenSeq ?? 0);

    const handleSseFrame = (frame: ParsedSseEvent): void => {
      if (!frame.data || frame.data === '[DONE]') return;
      try {
        const parsed = JSON.parse(frame.data) as
          | EventEnvelope
          | { type?: string; progress?: unknown };
        if (parsed && typeof parsed === 'object' && 'seq' in parsed && typeof parsed.seq === 'number') {
          if (parsed.seq > cursorSeq) cursorSeq = parsed.seq;
          onEvent(parsed as EventEnvelope);
        } else if (
          parsed &&
          typeof parsed === 'object' &&
          'type' in parsed &&
          parsed.type === 'acp.lifecycle.progress' &&
          'progress' in parsed &&
          parsed.progress
        ) {
          onEvent({
            projectId: params.projectId,
            agentId: '__acp__',
            runId: '',
            seq: cursorSeq,
            timestamp: Date.now(),
            payload: parsed as unknown as EventEnvelope['payload']
          });
        }
      } catch {
        // Skip keepalive or non-envelope frames.
      }
    };

    const startRpcFallback = (): void => {
      if (closed || pollTimer !== null) return;
      if (params.scope === 'all') {
        pollTimer = setTimeout(() => {
          pollTimer = null;
          if (!closed) void runSse();
        }, 2_000);
        return;
      }
      const pollOnce = async (): Promise<void> => {
        if (closed) return;
        try {
          const res = await this.callRpc<{ events?: EventEnvelope[]; latestSeq?: number }>(
            endpoint,
            'session.subscribe',
            { projectId: params.projectId, afterSeq: cursorSeq },
            controller.signal
          );
          for (const ev of res?.events ?? []) {
            if (ev.seq > cursorSeq) {
              cursorSeq = ev.seq;
              onEvent(ev);
            }
          }
          if (typeof res?.latestSeq === 'number' && res.latestSeq > cursorSeq) {
            cursorSeq = res.latestSeq;
          }
        } catch {
          return;
        }
        if (!closed) {
          pollTimer = setTimeout(() => void pollOnce(), 1_200);
        }
      };
      void pollOnce();
    };

    const runSse = async (): Promise<void> => {
      const baseUrl = this.buildBaseUrl(endpoint);
      const query = new URLSearchParams();
      if (params.scope === 'all') query.set('scope', 'all');
      else query.set('projectId', params.projectId);
      query.set('lastSeenSeq', String(cursorSeq));
      if (params.clientId) query.set('clientId', params.clientId);
      const headers: Record<string, string> = { Accept: 'text/event-stream' };
      if (endpoint.token.trim()) {
        headers.Authorization = `Bearer ${endpoint.token.trim()}`;
      }
      const eventsUrl = `${baseUrl}/events?${query.toString()}`;

      if (!this.hasCustomFetch && typeof XMLHttpRequest !== 'undefined') {
        xhrHandle = openProgressiveXhrSse(eventsUrl, {
          headers,
          signal: controller.signal,
          onEvent: (frame) => {
            if (!closed) handleSseFrame(frame);
          },
          onError: () => {
            if (!closed && !controller.signal.aborted) startRpcFallback();
          },
          onClose: () => {
            if (!closed && !controller.signal.aborted) startRpcFallback();
          }
        });
        return;
      }

      try {
        const res = await this.fetchImpl(eventsUrl, {
          method: 'GET',
          headers,
          signal: controller.signal
        });
        if (!res.ok || !res.body || typeof res.body.getReader !== 'function') {
          startRpcFallback();
          return;
        }
        for await (const frame of readUniversalSseEvents(res, controller.signal)) {
          if (closed) break;
          handleSseFrame(frame);
        }
        if (!closed && !controller.signal.aborted && params.scope === 'all') {
          startRpcFallback();
        }
      } catch {
        if (!closed && !controller.signal.aborted) {
          startRpcFallback();
        }
      }
    };

    void runSse();

    return {
      close: () => {
        closed = true;
        xhrHandle?.close();
        xhrHandle = null;
        if (pollTimer !== null) {
          clearTimeout(pollTimer);
          pollTimer = null;
        }
        controller.abort();
      }
    };
  }
}
