import type { ChildProcess } from 'node:child_process';
import { EventEmitter } from 'node:events';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { PassThrough } from 'node:stream';
import { afterEach, describe, expect, it } from 'vitest';
import {
  createMcpSandboxedTools,
  formatMcpContentItems,
  formatMcpToolName,
  McpClient,
  McpJsonRpcError,
  McpToolManager,
  McpTransportError,
  StdioMcpTransport,
  StreamableHttpMcpTransport,
  type FetchFn,
  type McpServerConfig,
  type SpawnFn,
  type ToolExecutionContext
} from './index.js';

interface MockChildHandle {
  child: ChildProcess;
  stdin: PassThrough;
  stdout: PassThrough;
  stderr: PassThrough;
  sentMessages: Array<Record<string, unknown>>;
  sendServerJson: (payload: unknown) => void;
  sendServerRaw: (raw: string) => void;
  emitClose: (code?: number | null, signal?: NodeJS.Signals | null) => void;
}

function createMockChildProcess(
  pid: number,
  onClientMessage?: (msg: Record<string, unknown>, handle: MockChildHandle) => void
): MockChildHandle {
  const emitter = new EventEmitter();
  const stdin = new PassThrough();
  const stdout = new PassThrough();
  const stderr = new PassThrough();
  const sentMessages: Array<Record<string, unknown>> = [];

  const childObj = Object.assign(emitter, {
    pid,
    stdin,
    stdout,
    stderr,
    killed: false,
    kill: () => true
  }) as unknown as ChildProcess;

  const handle: MockChildHandle = {
    child: childObj,
    stdin,
    stdout,
    stderr,
    sentMessages,
    sendServerJson: (payload: unknown) => {
      stdout.write(`${JSON.stringify(payload)}\n`);
    },
    sendServerRaw: (raw: string) => {
      stdout.write(raw);
    },
    emitClose: (code: number | null = 0, signal: NodeJS.Signals | null = null) => {
      emitter.emit('close', code, signal);
    }
  };

  let stdinBuf = '';
  stdin.setEncoding('utf8');
  stdin.on('data', (chunk: string) => {
    stdinBuf += chunk;
    let nl = stdinBuf.indexOf('\n');
    while (nl !== -1) {
      const line = stdinBuf.slice(0, nl).trim();
      stdinBuf = stdinBuf.slice(nl + 1);
      if (line.length > 0) {
        const parsed = JSON.parse(line) as Record<string, unknown>;
        sentMessages.push(parsed);
        onClientMessage?.(parsed, handle);
      }
      nl = stdinBuf.indexOf('\n');
    }
  });

  return handle;
}

function makeDummyToolCtx(signal?: AbortSignal): ToolExecutionContext {
  return {
    projectId: 'proj_mcp',
    agentId: 'agent_mcp',
    runId: 'run_mcp_001',
    workspaceRoot: os.tmpdir(),
    artifactDir: os.tmpdir(),
    snapshotDir: os.tmpdir(),
    signal
  };
}

function isProcessAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return (err as NodeJS.ErrnoException).code !== 'ESRCH';
  }
}

async function waitForCondition(
  predicate: () => boolean,
  timeoutMs: number
): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (predicate()) {
      return true;
    }
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  return predicate();
}

const tempDirs: string[] = [];

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir !== undefined) {
      await fs.rm(dir, { recursive: true, force: true });
    }
  }
});

describe('@consumagent/tools Stage 4: Standard MCP Client Integration', () => {
  describe('StdioMcpTransport & McpClient', () => {
    it('completes initialize handshake, caches capabilities, paginates tools/list, and correlates out-of-order tools/call responses', async () => {
      const delayedCallReplies: Array<{ id: number; text: string }> = [];
      const killedPids: Array<number | undefined> = [];

      const mockHandle = createMockChildProcess(42420, (msg, handle) => {
        const method = msg['method'];
        const id = msg['id'];

        if (method === 'initialize') {
          // Emit stray non-JSON noise + server notification before actual reply
          handle.sendServerRaw('startup banner ignored\n');
          handle.sendServerJson({
            jsonrpc: '2.0',
            method: 'notifications/message',
            params: { level: 'info', data: 'booting' }
          });
          handle.sendServerJson({
            jsonrpc: '2.0',
            id,
            result: {
              protocolVersion: '2025-03-26',
              capabilities: {
                tools: { listChanged: true },
                resources: { subscribe: false }
              },
              serverInfo: { name: 'mock-stdio-server', version: '1.2.0' }
            }
          });
          return;
        }

        if (method === 'tools/list') {
          const params = msg['params'] as Record<string, unknown> | undefined;
          const cursor = params?.['cursor'];
          if (cursor === undefined) {
            handle.sendServerJson({
              jsonrpc: '2.0',
              id,
              result: {
                tools: [
                  {
                    name: 'zeta_ping',
                    description: 'Ping remote service',
                    inputSchema: { type: 'object', properties: { host: { type: 'string' } } }
                  }
                ],
                nextCursor: 'cursor_page_2'
              }
            });
          } else if (cursor === 'cursor_page_2') {
            handle.sendServerJson({
              jsonrpc: '2.0',
              id,
              result: {
                tools: [
                  {
                    name: 'alpha_echo',
                    description: 'Echo a payload',
                    inputSchema: { type: 'object', properties: { text: { type: 'string' } } }
                  }
                ]
              }
            });
          }
          return;
        }

        if (method === 'tools/call' && typeof id === 'number') {
          const params = msg['params'] as { name: string; arguments?: { text?: string } };
          if (params.name === 'rpc_error_tool') {
            handle.sendServerJson({
              jsonrpc: '2.0',
              id,
              error: { code: -32602, message: 'Invalid arguments supplied' }
            });
            return;
          }

          delayedCallReplies.push({
            id,
            text: `${params.name}:${params.arguments?.text ?? ''}`
          });

          // Once 2 concurrent calls arrive, flush replies in REVERSE order to test ID correlation
          if (delayedCallReplies.length === 2) {
            const second = delayedCallReplies[1]!;
            const first = delayedCallReplies[0]!;
            handle.sendServerJson({
              jsonrpc: '2.0',
              id: second.id,
              result: { content: [{ type: 'text', text: second.text }] }
            });
            handle.sendServerJson({
              jsonrpc: '2.0',
              id: first.id,
              result: { content: [{ type: 'text', text: first.text }] }
            });
          }
        }
      });

      const spawnImpl: SpawnFn = () => mockHandle.child;
      const transport = new StdioMcpTransport(
        { kind: 'stdio', command: 'mock-mcp-bin', args: ['--stdio'] },
        {
          spawnImpl,
          killProcessGroupImpl: (pid) => {
            killedPids.push(pid);
          }
        }
      );

      const client = new McpClient({ serverId: 'mock-stdio', transport });
      const initResult = await client.connect();

      expect(client.connected).toBe(true);
      expect(initResult.serverInfo).toEqual({ name: 'mock-stdio-server', version: '1.2.0' });
      expect(client.serverCapabilities).toEqual({
        tools: { listChanged: true },
        resources: { subscribe: false }
      });

      // Verify notifications/initialized was sent without an id
      const notifMsg = mockHandle.sentMessages.find(
        (m) => m['method'] === 'notifications/initialized'
      );
      expect(notifMsg).toBeDefined();
      expect('id' in (notifMsg ?? {})).toBe(false);

      // Paginated tools/list aggregates both pages
      const tools = await client.listTools();
      expect(tools.map((t) => t.name)).toEqual(['zeta_ping', 'alpha_echo']);

      // Concurrent out-of-order responses correlate accurately by JSON-RPC request id
      const [resFirst, resSecond] = await Promise.all([
        client.callTool('alpha_echo', { text: 'one' }),
        client.callTool('zeta_ping', { text: 'two' })
      ]);
      expect(resFirst.content).toEqual([{ type: 'text', text: 'alpha_echo:one' }]);
      expect(resSecond.content).toEqual([{ type: 'text', text: 'zeta_ping:two' }]);

      // JSON-RPC error object maps cleanly to McpJsonRpcError
      await expect(client.callTool('rpc_error_tool', {})).rejects.toMatchObject({
        name: 'McpJsonRpcError',
        rpcCode: -32602
      });

      await client.close();
      expect(client.connected).toBe(false);
      expect(killedPids).toContain(42420);
    });

    it('cleanly rejects all pending promises when stdio server exits unexpectedly or times out/aborts', async () => {
      // 1. Unexpected crash rejects all in-flight promises
      const crashHandle = createMockChildProcess(51510);
      const crashTransport = new StdioMcpTransport(
        { kind: 'stdio', command: 'crash-server' },
        {
          spawnImpl: () => crashHandle.child,
          killProcessGroupImpl: () => undefined
        }
      );
      await crashTransport.start();

      const pending1 = crashTransport.request('tools/list');
      const pending2 = crashTransport.request('tools/call', { name: 'x', arguments: {} });
      crashHandle.stderr.write('fatal: out of memory\n');
      crashHandle.emitClose(137, null);

      await expect(pending1).rejects.toMatchObject({
        name: 'McpTransportError',
        code: 'TRANSPORT_CLOSED'
      });
      await expect(pending2).rejects.toMatchObject({
        name: 'McpTransportError',
        code: 'TRANSPORT_CLOSED'
      });

      // 2. AbortSignal cancels request and kills process group
      const abortedPids: Array<number | undefined> = [];
      const abortHandle = createMockChildProcess(52520);
      const abortTransport = new StdioMcpTransport(
        { kind: 'stdio', command: 'slow-server' },
        {
          spawnImpl: () => abortHandle.child,
          killProcessGroupImpl: (pid) => {
            abortedPids.push(pid);
          }
        }
      );
      await abortTransport.start();

      const controller = new AbortController();
      const abortPromise = abortTransport.request('tools/call', { name: 'slow' }, {
        signal: controller.signal,
        timeoutMs: 10_000
      });
      controller.abort();

      await expect(abortPromise).rejects.toMatchObject({
        name: 'McpTransportError',
        code: 'ABORTED'
      });
      expect(abortedPids).toContain(52520);
    });

    it('reaps the entire POSIX process group (including grandchildren) when a real stdio MCP server times out', async () => {
      if (process.platform === 'win32') {
        return;
      }

      const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'consumagent-mcp-stdio-'));
      tempDirs.push(tmpDir);

      const pidFile = path.join(tmpDir, 'mcp-grandchild.pid');
      const serverScript = path.join(tmpDir, 'hanging-mcp-server.mjs');
      await fs.writeFile(
        serverScript,
        [
          'import { spawn } from "node:child_process";',
          'import { writeFileSync } from "node:fs";',
          'const grandchild = spawn("sleep", ["30"], { stdio: "ignore" });',
          `writeFileSync(${JSON.stringify(pidFile)}, String(grandchild.pid), "utf8");`,
          'let buf = "";',
          'process.stdin.setEncoding("utf8");',
          'process.stdin.on("data", (chunk) => {',
          '  buf += chunk;',
          '  let nl = buf.indexOf("\\n");',
          '  while (nl !== -1) {',
          '    const line = buf.slice(0, nl).trim();',
          '    buf = buf.slice(nl + 1);',
          '    if (line) {',
          '      const msg = JSON.parse(line);',
          '      if (msg.method === "initialize") {',
          '        process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result: { protocolVersion: "2025-03-26", capabilities: { tools: {} }, serverInfo: { name: "real-stdio-hang" } } }) + "\\n");',
          '      }',
          '      // Intentionally never reply to tools/call so timeout triggers whole-group kill',
          '    }',
          '    nl = buf.indexOf("\\n");',
          '  }',
          '});'
        ].join('\n'),
        'utf8'
      );

      const client = new McpClient({
        serverConfig: {
          serverId: 'real-hang',
          transport: {
            kind: 'stdio',
            command: process.execPath,
            args: [serverScript]
          },
          timeoutMs: 500
        }
      });

      const init = await client.connect();
      expect(init.serverInfo.name).toBe('real-stdio-hang');

      await expect(client.callTool('never_returns', {})).rejects.toMatchObject({
        name: 'McpTransportError',
        code: 'TIMEOUT'
      });

      const pidText = (await fs.readFile(pidFile, 'utf8')).trim();
      const grandchildPid = Number.parseInt(pidText, 10);
      expect(Number.isInteger(grandchildPid) && grandchildPid > 0).toBe(true);

      const dead = await waitForCondition(() => !isProcessAlive(grandchildPid), 1500);
      expect(dead).toBe(true);
    });
  });

  describe('StreamableHttpMcpTransport & McpClient', () => {
    it('supports both application/json and chunked text/event-stream SSE responses while forwarding Mcp-Session-Id', async () => {
      const seenHeaders: Array<Record<string, string>> = [];
      const seenMethods: string[] = [];

      const fetchImpl: FetchFn = async (_input, init) => {
        const headers = init?.headers ?? {};
        seenHeaders.push({ ...headers });
        const body = JSON.parse(init?.body ?? '{}') as Record<string, unknown>;
        const method = String(body['method']);
        const id = body['id'];
        seenMethods.push(method);

        if (method === 'initialize') {
          return new Response(
            JSON.stringify({
              jsonrpc: '2.0',
              id,
              result: {
                protocolVersion: '2025-03-26',
                capabilities: { tools: { listChanged: false } },
                serverInfo: { name: 'mock-http-mcp', version: '2.0.0' }
              }
            }),
            {
              status: 200,
              headers: {
                'Content-Type': 'application/json',
                'Mcp-Session-Id': 'mcp-sess-999'
              }
            }
          );
        }

        if (method === 'notifications/initialized') {
          return new Response(null, { status: 202 });
        }

        if (method === 'tools/list') {
          return new Response(
            JSON.stringify({
              jsonrpc: '2.0',
              id,
              result: {
                tools: [
                  {
                    name: 'search_docs',
                    description: 'Search remote documentation',
                    inputSchema: {
                      type: 'object',
                      properties: { query: { type: 'string' } },
                      required: ['query']
                    }
                  }
                ]
              }
            }),
            {
              status: 200,
              headers: { 'Content-Type': 'application/json' }
            }
          );
        }

        if (method === 'tools/call') {
          // Respond using chunked SSE with comments, a progress notification, and split final reply
          const encoder = new TextEncoder();
          const finalPayload = JSON.stringify({
            jsonrpc: '2.0',
            id,
            result: {
              content: [{ type: 'text', text: 'SSE result payload ok' }]
            }
          });
          const splitAt = Math.floor(finalPayload.length / 2);

          const stream = new ReadableStream<Uint8Array>({
            start(controller) {
              controller.enqueue(encoder.encode(': keepalive comment\n\n'));
              controller.enqueue(
                encoder.encode(
                  'event: message\ndata: {"jsonrpc":"2.0","method":"notifications/progress","params":{"progress":50}}\n\n'
                )
              );
              controller.enqueue(
                encoder.encode(`event: message\ndata: ${finalPayload.slice(0, splitAt)}`)
              );
              controller.enqueue(
                encoder.encode(`${finalPayload.slice(splitAt)}\n\n`)
              );
              controller.close();
            }
          });

          return new Response(stream, {
            status: 200,
            headers: {
              'Content-Type': 'text/event-stream; charset=utf-8',
              'Mcp-Session-Id': 'mcp-sess-999'
            }
          });
        }

        return new Response('Not Found', { status: 404 });
      };

      const transport = new StreamableHttpMcpTransport(
        {
          kind: 'streamable-http',
          url: 'https://mcp.example.test/rpc',
          headers: { Authorization: 'Bearer fake-test-token' }
        },
        { fetchImpl }
      );

      const client = new McpClient({ serverId: 'docs-http', transport });
      const init = await client.connect();
      expect(init.serverInfo.name).toBe('mock-http-mcp');
      expect(transport.getSessionId()).toBe('mcp-sess-999');

      const tools = await client.listTools();
      expect(tools).toHaveLength(1);
      expect(tools[0]?.name).toBe('search_docs');

      const callRes = await client.callTool('search_docs', { query: 'mcp' });
      expect(callRes.content).toEqual([{ type: 'text', text: 'SSE result payload ok' }]);

      // Verify Accept + custom auth header on initialize, and Mcp-Session-Id on all subsequent calls
      expect(seenMethods).toEqual([
        'initialize',
        'notifications/initialized',
        'tools/list',
        'tools/call'
      ]);
      expect(seenHeaders[0]?.['Accept']).toBe('application/json, text/event-stream');
      expect(seenHeaders[0]?.['Authorization']).toBe('Bearer fake-test-token');
      expect(seenHeaders[0]?.['Mcp-Session-Id']).toBeUndefined();
      expect(seenHeaders[1]?.['Mcp-Session-Id']).toBe('mcp-sess-999');
      expect(seenHeaders[2]?.['Mcp-Session-Id']).toBe('mcp-sess-999');
      expect(seenHeaders[3]?.['Mcp-Session-Id']).toBe('mcp-sess-999');

      await client.close();
    });

    it('maps HTTP failures and stalled SSE streams to typed McpTransportError', async () => {
      // 1. HTTP 503 failure
      const errorFetch: FetchFn = async () =>
        new Response('Service Unavailable', { status: 503, statusText: 'Service Unavailable' });
      const errorTransport = new StreamableHttpMcpTransport(
        { kind: 'streamable-http', url: 'https://mcp.example.test/down' },
        { fetchImpl: errorFetch }
      );
      await expect(errorTransport.request('tools/list')).rejects.toMatchObject({
        name: 'McpTransportError',
        code: 'HTTP_ERROR'
      });

      // 2. Stalled SSE stream times out cleanly
      const stalledFetch: FetchFn = async () => {
        const stalledStream = new ReadableStream<Uint8Array>({
          start() {
            // Never enqueues or closes
          }
        });
        return new Response(stalledStream, {
          status: 200,
          headers: { 'Content-Type': 'text/event-stream' }
        });
      };
      const stalledTransport = new StreamableHttpMcpTransport(
        { kind: 'streamable-http', url: 'https://mcp.example.test/stall' },
        { fetchImpl: stalledFetch, defaultTimeoutMs: 120 }
      );
      await expect(stalledTransport.request('tools/call', { name: 'hang' })).rejects.toMatchObject({
        name: 'McpTransportError',
        code: 'TIMEOUT'
      });
    });
  });

  describe('SandboxedTool Bridge Adapter & McpToolManager', () => {
    it('applies deterministic namespaces, permissions, multimodal rendering, and kernel-safe error mapping', async () => {
      const serverConfig: McpServerConfig = {
        serverId: 'github',
        displayName: 'GitHub',
        transport: { kind: 'streamable-http', url: 'https://mcp.example.test/github' },
        defaultPermission: 'auto_allow',
        readOnlyByDefault: true
      };

      expect(formatMcpToolName(serverConfig, 'list_issues')).toBe('mcp__github__list_issues');
      expect(
        formatMcpToolName({ ...serverConfig, toolNamePrefix: 'gh_' }, 'list_issues')
      ).toBe('gh_list_issues');
      expect(
        formatMcpToolName({ ...serverConfig, toolNamePrefix: 'gh' }, 'list_issues')
      ).toBe('gh__list_issues');

      const fetchImpl: FetchFn = async (_input, init) => {
        const body = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
        const method = String(body['method']);
        const id = body['id'];

        if (method === 'initialize') {
          return new Response(
            JSON.stringify({
              jsonrpc: '2.0',
              id,
              result: {
                protocolVersion: '2025-03-26',
                capabilities: { tools: {} },
                serverInfo: { name: 'gh-mcp' }
              }
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } }
          );
        }
        if (method === 'notifications/initialized') {
          return new Response(null, { status: 202 });
        }
        if (method === 'tools/list') {
          return new Response(
            JSON.stringify({
              jsonrpc: '2.0',
              id,
              result: {
                tools: [
                  {
                    name: 'render_mix',
                    description: 'Returns text, image, and resource items',
                    inputSchema: { type: 'object', properties: { id: { type: 'string' } } }
                  },
                  {
                    name: 'fail_gracefully',
                    description: 'Returns isError=true',
                    inputSchema: { type: 'object', properties: {} }
                  },
                  {
                    name: 'crash_network',
                    description: 'Simulates network exception',
                    inputSchema: { type: 'object', properties: {} }
                  }
                ]
              }
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } }
          );
        }
        if (method === 'tools/call') {
          const params = body['params'] as { name: string };
          if (params.name === 'render_mix') {
            return new Response(
              JSON.stringify({
                jsonrpc: '2.0',
                id,
                result: {
                  content: [
                    { type: 'text', text: 'Summary paragraph' },
                    { type: 'image', data: 'iVBORw0KGgo=', mimeType: 'image/png' },
                    {
                      type: 'resource',
                      resource: {
                        uri: 'file:///repo/spec.md',
                        mimeType: 'text/markdown',
                        text: '# Spec Body'
                      }
                    },
                    {
                      type: 'resource',
                      resource: {
                        uri: 'file:///repo/archive.bin',
                        mimeType: 'application/octet-stream',
                        blob: 'AQIDBA=='
                      }
                    }
                  ]
                }
              }),
              { status: 200, headers: { 'Content-Type': 'application/json' } }
            );
          }
          if (params.name === 'fail_gracefully') {
            return new Response(
              JSON.stringify({
                jsonrpc: '2.0',
                id,
                result: {
                  isError: true,
                  content: [{ type: 'text', text: 'Repository not found (404)' }]
                }
              }),
              { status: 200, headers: { 'Content-Type': 'application/json' } }
            );
          }
          if (params.name === 'crash_network') {
            throw new Error('ECONNRESET peer dropped connection');
          }
        }
        return new Response('Bad Request', { status: 400 });
      };

      const client = new McpClient({ serverConfig, fetchImpl });
      await client.connect();

      const sandboxedTools = await createMcpSandboxedTools(client, serverConfig);
      // Sorted deterministically by descriptor name
      expect(sandboxedTools.map((t) => t.definition.name)).toEqual([
        'mcp__github__crash_network',
        'mcp__github__fail_gracefully',
        'mcp__github__render_mix'
      ]);

      for (const tool of sandboxedTools) {
        expect(tool.definition.defaultPermission).toBe('auto_allow');
        expect(tool.definition.readOnly).toBe(true);
      }

      const byName = new Map(sandboxedTools.map((t) => [t.definition.name, t]));
      const ctx = makeDummyToolCtx();

      // 1. Multimodal content rendering
      const mixRes = await byName.get('mcp__github__render_mix')!.execute({ id: '42' }, ctx);
      expect(mixRes.ok).toBe(true);
      expect(mixRes.output).toContain('Summary paragraph');
      expect(mixRes.output).toContain('mimeType=image/png');
      expect(mixRes.output).toContain('[Resource: file:///repo/spec.md (text/markdown)]');
      expect(mixRes.output).toContain('# Spec Body');
      expect(mixRes.output).toContain('[Binary Resource: file:///repo/archive.bin');

      // 2. isError=true maps to structured { ok: false } without throwing
      const errRes = await byName.get('mcp__github__fail_gracefully')!.execute({}, ctx);
      expect(errRes.ok).toBe(false);
      expect(errRes.output).toContain('MCP_TOOL_ERROR');
      expect(errRes.output).toContain('Repository not found (404)');

      // 3. Transport/network failure maps to structured { ok: false } and never crashes kernel
      const netRes = await byName.get('mcp__github__crash_network')!.execute({}, ctx);
      expect(netRes.ok).toBe(false);
      expect(netRes.output).toContain('MCP_HTTP_ERROR');
      expect(netRes.output).toContain('ECONNRESET');

      // Direct formatter sanity check
      expect(formatMcpContentItems([{ type: 'text', text: 'plain' }])).toBe('plain');

      await client.close();
    });

    it('orchestrates multiple stdio + HTTP MCP servers via McpToolManager with default ask_user permissions and clean closeAll()', async () => {
      const killedPids: Array<number | undefined> = [];
      const stdioHandle = createMockChildProcess(63630, (msg, handle) => {
        const method = msg['method'];
        const id = msg['id'];
        if (method === 'initialize') {
          handle.sendServerJson({
            jsonrpc: '2.0',
            id,
            result: {
              protocolVersion: '2025-03-26',
              capabilities: { tools: {} },
              serverInfo: { name: 'local-fs-mcp' }
            }
          });
        } else if (method === 'tools/list') {
          handle.sendServerJson({
            jsonrpc: '2.0',
            id,
            result: {
              tools: [
                {
                  name: 'list_buckets',
                  description: 'List storage buckets',
                  inputSchema: { type: 'object', properties: {} }
                }
              ]
            }
          });
        } else if (method === 'tools/call') {
          handle.sendServerJson({
            jsonrpc: '2.0',
            id,
            result: { content: [{ type: 'text', text: 'bucket-alpha' }] }
          });
        }
      });

      const httpFetch: FetchFn = async (_input, init) => {
        const body = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
        const method = String(body['method']);
        const id = body['id'];
        if (method === 'initialize') {
          return new Response(
            JSON.stringify({
              jsonrpc: '2.0',
              id,
              result: {
                protocolVersion: '2025-03-26',
                capabilities: { tools: {} },
                serverInfo: { name: 'remote-ci-mcp' }
              }
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } }
          );
        }
        if (method === 'notifications/initialized') {
          return new Response(null, { status: 202 });
        }
        if (method === 'tools/list') {
          return new Response(
            JSON.stringify({
              jsonrpc: '2.0',
              id,
              result: {
                tools: [
                  {
                    name: 'trigger_build',
                    description: 'Trigger CI pipeline',
                    inputSchema: { type: 'object', properties: { branch: { type: 'string' } } }
                  }
                ]
              }
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } }
          );
        }
        return new Response(
          JSON.stringify({
            jsonrpc: '2.0',
            id,
            result: { content: [{ type: 'text', text: 'build-started' }] }
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      };

      const manager = new McpToolManager({
        spawnImpl: () => stdioHandle.child,
        killProcessGroupImpl: (pid) => {
          killedPids.push(pid);
        },
        fetchImpl: httpFetch
      });

      const allTools = await manager.registerServers([
        {
          serverId: 'storage',
          transport: { kind: 'stdio', command: 'storage-mcp' }
        },
        {
          serverId: 'ci',
          toolNamePrefix: 'ci_',
          transport: { kind: 'streamable-http', url: 'https://mcp.example.test/ci' }
        }
      ]);

      expect(manager.listServerIds()).toEqual(['ci', 'storage']);
      expect(allTools.map((t) => t.definition.name)).toEqual([
        'ci_trigger_build',
        'mcp__storage__list_buckets'
      ]);

      // Defaults when serverConfig omits permission/readOnly flags
      for (const tool of allTools) {
        expect(tool.definition.defaultPermission).toBe('ask_user');
        expect(tool.definition.readOnly).toBe(false);
      }

      const ctx = makeDummyToolCtx();
      const ciRes = await allTools[0]!.execute({ branch: 'main' }, ctx);
      const storageRes = await allTools[1]!.execute({}, ctx);
      expect(ciRes).toEqual({ ok: true, output: 'build-started' });
      expect(storageRes).toEqual({ ok: true, output: 'bucket-alpha' });

      // Duplicate serverId registration is rejected cleanly
      await expect(
        manager.registerServer({
          serverId: 'ci',
          transport: { kind: 'streamable-http', url: 'https://mcp.example.test/ci' }
        })
      ).rejects.toThrow(/already registered/i);

      // Clean shutdown tears down all servers and kills stdio process group
      await manager.closeAll();
      expect(manager.listServerIds()).toEqual([]);
      expect(manager.getTools()).toEqual([]);
      expect(killedPids).toContain(63630);
    });
  });

  describe('McpJsonRpcError & McpTransportError types', () => {
    it('constructs structured protocol errors cleanly', () => {
      const rpcErr = new McpJsonRpcError({ code: -32601, message: 'Method not found' });
      expect(rpcErr).toBeInstanceOf(Error);
      expect(rpcErr.rpcCode).toBe(-32601);

      const transportErr = new McpTransportError('PROTOCOL_ERROR', 'Unexpected payload');
      expect(transportErr).toBeInstanceOf(Error);
      expect(transportErr.code).toBe('PROTOCOL_ERROR');
    });
  });
});
