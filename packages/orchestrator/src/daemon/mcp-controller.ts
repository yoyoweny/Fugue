import type {
  McpServerConfig,
  McpServerConfigItem,
  McpServerRuntimeStatus,
  SandboxedTool
} from '@fugue/protocol';
import { redactKeyFragments } from '@fugue/providers';
import { McpToolManager } from '@fugue/tools';
import type { GatewayMcpController } from '../gateway.js';
import { OrchestratorValidationError } from '../orchestrator.js';
import type { RuntimeSettingsStore } from '../runtime-config.js';

const DEFAULT_MCP_CONNECT_TIMEOUT_MS = 10_000;

function cloneMcpStatus(status: McpServerRuntimeStatus): McpServerRuntimeStatus {
  return {
    id: status.id,
    connected: status.connected,
    toolCount: status.toolCount,
    toolNames: [...status.toolNames],
    ...(status.lastError !== undefined ? { lastError: status.lastError } : {})
  };
}

function toMcpServerConfig(
  item: McpServerConfigItem,
  timeoutMs = DEFAULT_MCP_CONNECT_TIMEOUT_MS
): McpServerConfig {
  if (item.transport === 'stdio') {
    const command = item.command?.trim() ?? '';
    if (command.length === 0) {
      throw new OrchestratorValidationError(
        `MCP stdio server "${item.name}" requires a non-empty command.`
      );
    }
    return {
      serverId: item.id,
      displayName: item.name,
      transport: {
        kind: 'stdio',
        command,
        ...(item.args && item.args.length > 0 ? { args: [...item.args] } : {})
      },
      defaultPermission: 'ask_user',
      timeoutMs
    };
  }
  const url = item.url?.trim() ?? '';
  if (url.length === 0) {
    throw new OrchestratorValidationError(
      `MCP HTTP server "${item.name}" requires a non-empty url.`
    );
  }
  return {
    serverId: item.id,
    displayName: item.name,
    transport: {
      kind: 'streamable-http',
      url,
      ...(item.headers && Object.keys(item.headers).length > 0
        ? { headers: { ...item.headers } }
        : {})
    },
    defaultPermission: 'ask_user',
    timeoutMs
  };
}

function createTimedAbortSignal(
  timeoutMs: number,
  parentSignal?: AbortSignal
): { signal: AbortSignal; cleanup(): void } {
  const controller = new AbortController();
  const timer = setTimeout(() => {
    controller.abort(new Error(`Timed out after ${timeoutMs}ms`));
  }, timeoutMs);
  const onParentAbort = (): void => {
    controller.abort(parentSignal?.reason ?? new Error('Aborted'));
  };
  if (parentSignal) {
    if (parentSignal.aborted) {
      onParentAbort();
    } else {
      parentSignal.addEventListener('abort', onParentAbort, { once: true });
    }
  }
  return {
    signal: controller.signal,
    cleanup: () => {
      clearTimeout(timer);
      if (parentSignal) {
        parentSignal.removeEventListener('abort', onParentAbort);
      }
    }
  };
}

export interface DaemonMcpRuntime {
  controller: GatewayMcpController;
  getTools: () => SandboxedTool[];
  recordDisabledServerStatus: (serverId: string) => void;
  startPersistedServers: (runtimeSettings: RuntimeSettingsStore) => void;
  isShuttingDown: () => boolean;
  beginShutdown: () => void;
  closeAll: () => Promise<void>;
}

export function createDaemonMcpRuntime(appVersion: string): DaemonMcpRuntime {
  const mcpManager = new McpToolManager({
    clientInfo: { name: 'fugue-daemon', version: appVersion }
  });
  const mcpStatuses = new Map<string, McpServerRuntimeStatus>();
  const mcpLocks = new Map<string, Promise<unknown>>();
  const mcpShutdownAbort = new AbortController();
  let shuttingDown = false;

  const withMcpServerLock = <T>(id: string, task: () => Promise<T>): Promise<T> => {
    const prev = mcpLocks.get(id) ?? Promise.resolve();
    const next = prev.catch(() => undefined).then(task);
    const tracked = next.finally(() => {
      if (mcpLocks.get(id) === tracked) {
        mcpLocks.delete(id);
      }
    });
    mcpLocks.set(id, tracked);
    return next;
  };

  const probeEphemeralMcpServer = async (
    server: McpServerConfigItem
  ): Promise<McpServerRuntimeStatus> => {
    const probeManager = new McpToolManager({
      clientInfo: { name: 'fugue-daemon-probe', version: appVersion }
    });
    const timed = createTimedAbortSignal(DEFAULT_MCP_CONNECT_TIMEOUT_MS, mcpShutdownAbort.signal);
    try {
      const tools = await probeManager.registerServer(toMcpServerConfig(server), timed.signal);
      const toolNames = tools.map((tool) => tool.definition.name);
      return {
        id: server.id,
        connected: true,
        toolCount: toolNames.length,
        toolNames
      };
    } catch (err) {
      const rawMsg = err instanceof Error ? err.message : String(err);
      return {
        id: server.id,
        connected: false,
        toolCount: 0,
        toolNames: [],
        lastError: redactKeyFragments(rawMsg)
      };
    } finally {
      timed.cleanup();
      await probeManager.closeAll().catch(() => undefined);
    }
  };

  const syncMcpServer = (server: McpServerConfigItem): Promise<McpServerRuntimeStatus> =>
    withMcpServerLock(server.id, async () => {
      await mcpManager.unregisterServer(server.id).catch(() => undefined);
      if (shuttingDown || !server.enabled) {
        const disabledStatus: McpServerRuntimeStatus = {
          id: server.id,
          connected: false,
          toolCount: 0,
          toolNames: []
        };
        mcpStatuses.set(server.id, disabledStatus);
        return cloneMcpStatus(disabledStatus);
      }

      const timed = createTimedAbortSignal(DEFAULT_MCP_CONNECT_TIMEOUT_MS, mcpShutdownAbort.signal);
      try {
        const tools = await mcpManager.registerServer(toMcpServerConfig(server), timed.signal);
        if (shuttingDown) {
          await mcpManager.unregisterServer(server.id).catch(() => undefined);
          const closedStatus: McpServerRuntimeStatus = {
            id: server.id,
            connected: false,
            toolCount: 0,
            toolNames: []
          };
          mcpStatuses.set(server.id, closedStatus);
          return cloneMcpStatus(closedStatus);
        }
        const toolNames = tools.map((tool) => tool.definition.name);
        const connectedStatus: McpServerRuntimeStatus = {
          id: server.id,
          connected: true,
          toolCount: toolNames.length,
          toolNames
        };
        mcpStatuses.set(server.id, connectedStatus);
        return cloneMcpStatus(connectedStatus);
      } catch (err) {
        const rawMsg = err instanceof Error ? err.message : String(err);
        const failedStatus: McpServerRuntimeStatus = {
          id: server.id,
          connected: false,
          toolCount: 0,
          toolNames: [],
          lastError: redactKeyFragments(rawMsg)
        };
        mcpStatuses.set(server.id, failedStatus);
        return cloneMcpStatus(failedStatus);
      } finally {
        timed.cleanup();
      }
    });

  const controller: GatewayMcpController = {
    listStatuses: () => Array.from(mcpStatuses.values(), cloneMcpStatus),
    syncServer: (server) => syncMcpServer(server),
    removeServer: (id) =>
      withMcpServerLock(id, async () => {
        await mcpManager.unregisterServer(id).catch(() => undefined);
        mcpStatuses.delete(id);
      }),
    testServer: async (server, options) => {
      if (options?.persisted && server.enabled) {
        return syncMcpServer(server);
      }
      const probeStatus = await probeEphemeralMcpServer(server);
      if (options?.persisted) {
        mcpStatuses.set(server.id, probeStatus);
      }
      return cloneMcpStatus(probeStatus);
    }
  };

  return {
    controller,
    getTools: () => mcpManager.getTools(),
    recordDisabledServerStatus: (serverId: string) => {
      mcpStatuses.set(serverId, {
        id: serverId,
        connected: false,
        toolCount: 0,
        toolNames: []
      });
    },
    startPersistedServers: (runtimeSettings: RuntimeSettingsStore) => {
      for (const persistedMcp of runtimeSettings.listMcpServers()) {
        mcpStatuses.set(persistedMcp.id, {
          id: persistedMcp.id,
          connected: false,
          toolCount: 0,
          toolNames: []
        });
        if (persistedMcp.enabled) {
          void syncMcpServer(persistedMcp).catch(() => undefined);
        }
      }
    },
    isShuttingDown: () => shuttingDown,
    beginShutdown: () => {
      shuttingDown = true;
      mcpShutdownAbort.abort();
    },
    closeAll: async () => {
      await mcpManager.closeAll().catch(() => undefined);
    }
  };
}
