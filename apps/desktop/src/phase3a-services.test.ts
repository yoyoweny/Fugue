import { describe, expect, it, vi } from 'vitest';
import type {
  ExecutionMode,
  WorkspaceRevertDiffHunkRpcParams,
  WorkspaceRevertDiffHunkRpcResult
} from '@fugue/protocol';
import {
  DaemonGatewayClient,
  type FetchFn
} from './services/daemon-client';
import {
  getDesktopBridge,
  isDesktopShell,
  isElectronShell,
  isMacDesktopShell,
  isWindowsDesktopShell,
  pickKbFile,
  type FugueDesktopApi
} from './services/desktop-bridge';
import {
  BROWSER_URL_CHANGED_EVENT,
  PTY_OUTPUT_EVENT,
  browserTabOpen,
  findInPage,
  isNativeBrowserSupported,
  isNativeFindInPageSupported,
  isNativePtySupported,
  ptySpawn
} from './services/native-workbench-client';
import {
  READ_ONLY_VOLUME_PREFIX,
  UPDATER_PROGRESS_EVENT,
  computeUpdateProgress,
  createDesktopUpdaterClient,
  parseUpdaterError
} from './services/updater-client';

interface CapturedRpcCall {
  url: string;
  auth: string | null;
  method: string;
  params: Record<string, unknown> | undefined;
}

function createMockRpcFetch(
  responder: (method: string, params: Record<string, unknown> | undefined) => unknown
): { fetchImpl: FetchFn; calls: CapturedRpcCall[] } {
  const calls: CapturedRpcCall[] = [];
  const fetchImpl: FetchFn = async (input, init) => {
    const url =
      typeof input === 'string'
        ? input
        : input instanceof Request
          ? input.url
          : input.toString();
    const headers = new Headers(init?.headers);
    const parsed = JSON.parse(String(init?.body ?? '{}')) as {
      id?: number | string;
      method?: string;
      params?: Record<string, unknown>;
    };
    const method = parsed.method ?? '';
    calls.push({
      url,
      auth: headers.get('Authorization'),
      method,
      params: parsed.params
    });

    return new Response(
      JSON.stringify({
        jsonrpc: '2.0',
        id: parsed.id ?? 1,
        result: responder(method, parsed.params)
      }),
      { status: 200, headers: { 'Content-Type': 'application/json' } }
    );
  };
  return { fetchImpl, calls };
}

describe('Phase 3A Services: DaemonGatewayClient Phase 2 RPC wiring', () => {
  const TEST_TOKEN = 't'.repeat(48);

  it('forwards executionMode ("plan" and "build") accurately in sendSessionPrompt and sendPrompt', async () => {
    const { fetchImpl, calls } = createMockRpcFetch((_method, params) => ({
      projectId: String(params?.projectId ?? 'proj-1'),
      agentId: String(params?.agentId ?? 'agent-1'),
      runId: 'run-plan-1',
      accepted: true
    }));

    const client = new DaemonGatewayClient({
      baseUrl: 'http://127.0.0.1:49200',
      daemonToken: TEST_TOKEN,
      fetchImpl
    });

    const planMode: ExecutionMode = 'plan';
    const buildMode: ExecutionMode = 'build';

    const planResult = await client.sendSessionPrompt({
      projectId: 'proj-1',
      agentId: 'agent-1',
      prompt: 'Outline the refactor plan first',
      executionMode: planMode
    });

    const buildResult = await client.sendPrompt({
      projectId: 'proj-1',
      agentId: 'agent-1',
      prompt: 'Execute the approved plan',
      executionMode: buildMode
    });

    expect(planResult.accepted).toBe(true);
    expect(buildResult.accepted).toBe(true);
    expect(calls).toHaveLength(2);

    expect(calls[0]?.url).toBe('http://127.0.0.1:49200/rpc');
    expect(calls[0]?.auth).toBe(`Bearer ${TEST_TOKEN}`);
    expect(calls[0]?.method).toBe('session.send');
    expect(calls[0]?.params).toMatchObject({
      projectId: 'proj-1',
      agentId: 'agent-1',
      prompt: 'Outline the refactor plan first',
      executionMode: 'plan'
    });

    expect(calls[1]?.method).toBe('session.send');
    expect(calls[1]?.params).toMatchObject({
      projectId: 'proj-1',
      agentId: 'agent-1',
      prompt: 'Execute the approved plan',
      executionMode: 'build'
    });
  });

  it('forwards allowDirectoryScope alongside rememberForSession in approveTool', async () => {
    const { fetchImpl, calls } = createMockRpcFetch((_method, params) => ({
      ok: true,
      callId: String(params?.callId ?? ''),
      approved: Boolean(params?.approved)
    }));

    const client = new DaemonGatewayClient({
      baseUrl: 'http://127.0.0.1:49201',
      daemonToken: TEST_TOKEN,
      fetchImpl
    });

    const res = await client.approveTool({
      projectId: 'proj-1',
      agentId: 'agent-1',
      runId: 'run-42',
      callId: 'call-write-1',
      approved: true,
      rememberForSession: true,
      allowDirectoryScope: 'apps/desktop/src/services'
    });

    expect(res).toEqual({
      ok: true,
      callId: 'call-write-1',
      approved: true
    });
    expect(calls).toHaveLength(1);
    expect(calls[0]?.method).toBe('session.approveTool');
    expect(calls[0]?.params).toEqual({
      projectId: 'proj-1',
      agentId: 'agent-1',
      runId: 'run-42',
      callId: 'call-write-1',
      approved: true,
      rememberForSession: true,
      allowDirectoryScope: 'apps/desktop/src/services'
    });
  });

  it('dispatches workspace.revertDiffHunk for both hunk revert mode and undoToken/restoreText undo modes', async () => {
    const { fetchImpl, calls } = createMockRpcFetch((_method, params): WorkspaceRevertDiffHunkRpcResult => {
      if (params?.hunk) {
        return {
          ok: true,
          filePath: String(params.filePath),
          undoToken: 'undo-tok-001',
          undoText: 'const x = 2;\n',
          appliedStartLine: 1
        };
      }
      return {
        ok: true,
        filePath: String(params?.filePath ?? ''),
        appliedStartLine: 1
      };
    });

    const client = new DaemonGatewayClient({
      baseUrl: 'http://127.0.0.1:49202',
      daemonToken: TEST_TOKEN,
      fetchImpl
    });

    const revertParams: WorkspaceRevertDiffHunkRpcParams = {
      projectId: 'proj-1',
      agentId: 'agent-1',
      filePath: 'src/demo.ts',
      hunk: {
        header: '@@ -1,1 +1,1 @@',
        oldStart: 1,
        oldCount: 1,
        newStart: 1,
        newCount: 1,
        lines: ['-const x = 1;', '+const x = 2;']
      }
    };

    const revertRes = await client.revertWorkspaceDiffHunk(revertParams);
    expect(revertRes).toEqual({
      ok: true,
      filePath: 'src/demo.ts',
      undoToken: 'undo-tok-001',
      undoText: 'const x = 2;\n',
      appliedStartLine: 1
    });

    const undoByTokenRes = await client.revertWorkspaceDiffHunk({
      projectId: 'proj-1',
      agentId: 'agent-1',
      filePath: 'src/demo.ts',
      undoToken: revertRes.undoToken
    });
    expect(undoByTokenRes.ok).toBe(true);

    const undoByTextRes = await client.revertWorkspaceDiffHunk({
      projectId: 'proj-1',
      filePath: 'src/demo.ts',
      restoreText: revertRes.undoText
    });
    expect(undoByTextRes.ok).toBe(true);

    expect(calls).toHaveLength(3);
    expect(calls[0]?.method).toBe('workspace.revertDiffHunk');
    expect(calls[0]?.params).toEqual(revertParams);
    expect(calls[1]?.method).toBe('workspace.revertDiffHunk');
    expect(calls[1]?.params).toEqual({
      projectId: 'proj-1',
      agentId: 'agent-1',
      filePath: 'src/demo.ts',
      undoToken: 'undo-tok-001'
    });
    expect(calls[2]?.method).toBe('workspace.revertDiffHunk');
    expect(calls[2]?.params).toEqual({
      projectId: 'proj-1',
      filePath: 'src/demo.ts',
      restoreText: 'const x = 2;\n'
    });
  });

  it('dispatches system.resourceStatus via getSystemResourceStatus', async () => {
    const { fetchImpl, calls } = createMockRpcFetch(() => ({
      status: {
        profile: {
          cpuCores: 8,
          totalMemGb: 16,
          freeMemGb: 9.5,
          platform: 'darwin',
          arch: 'arm64',
          tier: 'balanced',
          maxConcurrentRuns: 4,
          maxConcurrentHeavyTools: 2
        },
        activeRuns: 1,
        activeHeavyTools: 0,
        queuedHeavyTools: 0
      }
    }));

    const client = new DaemonGatewayClient({
      baseUrl: 'http://127.0.0.1:49203',
      daemonToken: TEST_TOKEN,
      fetchImpl
    });

    const result = await client.getSystemResourceStatus();
    expect(calls).toHaveLength(1);
    expect(calls[0]?.method).toBe('system.resourceStatus');
    expect(result.status?.profile.tier).toBe('balanced');
    expect(result.status?.activeRuns).toBe(1);
  });
});

describe('Phase 3A Services: Thin barrel export parity', () => {
  it('preserves updater-client progress, error parsing, constants, and client factory', async () => {
    expect(UPDATER_PROGRESS_EVENT).toBe('updater://progress');
    expect(READ_ONLY_VOLUME_PREFIX).toBe('READ_ONLY_VOLUME:');

    expect(computeUpdateProgress(500, 2_000)).toEqual({
      downloaded: 500,
      total: 2_000,
      percent: 25
    });
    expect(computeUpdateProgress(-10, null)).toEqual({
      downloaded: 0
    });

    expect(parseUpdaterError(`${READ_ONLY_VOLUME_PREFIX} Please move app to /Applications`)).toEqual({
      message: 'Please move app to /Applications',
      isReadOnlyVolume: true
    });
    expect(parseUpdaterError(new Error('Network offline'))).toEqual({
      message: 'Network offline',
      isReadOnlyVolume: false
    });

    const unsupported = createDesktopUpdaterClient();
    expect(unsupported.supported).toBe(false);
    expect(await unsupported.checkForUpdate()).toBeNull();
  });

  it('preserves desktop-bridge shell detection and file picker helpers', async () => {
    expect(isDesktopShell()).toBe(false);
    expect(isElectronShell()).toBe(false);
    expect(getDesktopBridge()).toBeNull();

    const macBridge: Partial<FugueDesktopApi> = {
      runtime: 'electron',
      platform: 'darwin',
      pickKbFile: vi.fn(async () => ({
        path: '/workspace/notes.md',
        fileName: 'notes.md',
        sizeBytes: 42,
        content: '# Notes',
        isBinary: false
      }))
    };

    expect(isDesktopShell({ desktopBridge: macBridge })).toBe(true);
    expect(isMacDesktopShell({ desktopBridge: macBridge })).toBe(true);
    expect(isWindowsDesktopShell({ desktopBridge: macBridge })).toBe(false);

    const winBridge: Partial<FugueDesktopApi> = {
      runtime: 'electron',
      platform: 'win32'
    };
    expect(isWindowsDesktopShell({ desktopBridge: winBridge })).toBe(true);

    const picked = await pickKbFile({ desktopBridge: macBridge });
    expect(picked).toEqual({
      path: '/workspace/notes.md',
      fileName: 'notes.md',
      sizeBytes: 42,
      content: '# Notes',
      isBinary: false
    });
  });

  it('preserves native-workbench-client browser, PTY, and find-in-page helpers', async () => {
    expect(BROWSER_URL_CHANGED_EVENT).toBe('browser://url-changed');
    expect(PTY_OUTPUT_EVENT).toBe('pty://output');

    const browserOpenSpy = vi.fn(async () => undefined);
    const ptySpawnSpy = vi.fn(async () => ({
      attached: true,
      bufferedOutput: 'ready\n',
      exitedCode: null
    }));
    const findInPageSpy = vi.fn(async () => 3);

    const bridge: Partial<FugueDesktopApi> = {
      runtime: 'electron',
      platform: 'darwin',
      browserTabOpen: browserOpenSpy,
      ptySpawn: ptySpawnSpy,
      findInPage: findInPageSpy
    };

    expect(isNativeBrowserSupported({ desktopBridge: bridge })).toBe(true);
    expect(isNativePtySupported({ desktopBridge: bridge })).toBe(true);
    expect(isNativeFindInPageSupported({ desktopBridge: bridge })).toBe(true);

    await browserTabOpen(
      { tabId: 'tab-1', url: 'example.com/docs', x: 10.4, y: -5, width: 800, height: 600 },
      { desktopBridge: bridge }
    );
    expect(browserOpenSpy).toHaveBeenCalledWith({
      tabId: 'tab-1',
      url: 'https://example.com/docs',
      x: 10,
      y: 0,
      width: 800,
      height: 600
    });

    const ptyRes = await ptySpawn(
      { sessionId: 'term-1', cwd: '/workspace', cols: 999, rows: 2 },
      { desktopBridge: bridge }
    );
    expect(ptySpawnSpy).toHaveBeenCalledWith({
      sessionId: 'term-1',
      cwd: '/workspace',
      cols: 500,
      rows: 5
    });
    expect(ptyRes).toEqual({
      attached: true,
      bufferedOutput: 'ready\n',
      exitedCode: null
    });

    const requestId = await findInPage('Fugue', { matchCase: true }, { desktopBridge: bridge });
    expect(requestId).toBe(3);
    expect(findInPageSpy).toHaveBeenCalledWith('Fugue', { matchCase: true });
  });
});
