import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  AcpBridge,
  discoverAcpBinary,
  escapeWindowsCmdArg,
  isWindowsBatchCommand,
  prepareBridgeSpawnInvocation,
  resolveWindowsNodeShim
} from './index.js';
import { isUnsupportedAcpLauncherError } from './acp/jsonrpc-transport.js';

const tempDirs: string[] = [];

async function makeTempDir(prefix: string): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    await fs.rm(dir, { recursive: true, force: true });
  }
});

const MOCK_IMAGE_ACP_SCRIPT = `
import readline from 'node:readline';
import fs from 'node:fs';

const supportsImage = process.env.MOCK_SUPPORT_IMAGE === '1';
const outFile = process.env.MOCK_OUT_FILE;
const send = (obj) => process.stdout.write(JSON.stringify(obj) + '\\n');

readline.createInterface({ input: process.stdin }).on('line', (line) => {
  if (!line.trim()) return;
  const msg = JSON.parse(line);
  if (msg.method === 'initialize') {
    send({
      jsonrpc: '2.0',
      id: msg.id,
      result: {
        protocolVersion: 1,
        agentInfo: { name: 'mock-vision-acp', version: '1.0.0' },
        agentCapabilities: {
          promptCapabilities: { image: supportsImage, embeddedContext: true }
        }
      }
    });
    return;
  }
  if (msg.method === 'session/new') {
    send({ jsonrpc: '2.0', id: msg.id, result: { sessionId: 'sess-img-1' } });
    return;
  }
  if (msg.method === 'session/prompt') {
    if (outFile) {
      fs.writeFileSync(outFile, JSON.stringify({ prompt: msg.params?.prompt ?? [] }), 'utf8');
    }
    send({
      jsonrpc: '2.0',
      method: 'session/update',
      params: {
        sessionId: msg.params.sessionId,
        update: {
          sessionUpdate: 'agent_message_chunk',
          content: { type: 'text', text: 'Vision turn acknowledged.' }
        }
      }
    });
    send({ jsonrpc: '2.0', id: msg.id, result: { stopReason: 'end_turn' } });
  }
});
`;

describe('v0.9.1 Bridges: Windows .cmd/.bat spawn safety, PATHEXT precedence, EINVAL & ACP images', () => {
  it('resolves npm/pnpm .cmd shims directly to node with shell:false and hardens non-Node .cmd/.bat fallback against quote breakout and control-char injection', async () => {
    expect(isWindowsBatchCommand('C:\\Users\\dev\\AppData\\Roaming\\npm\\claude.cmd')).toBe(true);
    expect(isWindowsBatchCommand('C:\\tools\\codex.BAT')).toBe(true);
    expect(isWindowsBatchCommand('C:\\tools\\codex.exe')).toBe(false);
    expect(isWindowsBatchCommand('/usr/local/bin/claude')).toBe(false);

    // 1. npm-style .cmd shim resolves directly to node (zero cmd.exe!) preserving quotes/newlines/metacharacters verbatim
    const npmDir = await makeTempDir('fugue-win32-npm-shim-');
    const cliEntry = path.join(npmDir, 'node_modules', '@anthropic-ai', 'claude-code', 'cli.js');
    await fs.mkdir(path.dirname(cliEntry), { recursive: true });
    await fs.writeFile(cliEntry, 'console.log("ok");\n', 'utf8');
    const claudeCmd = path.join(npmDir, 'claude.cmd');
    await fs.writeFile(
      claudeCmd,
      [
        '@ECHO off',
        'SETLOCAL',
        'SET dp0=%~dp0',
        'endLocal & goto #_undefined_# 2>NUL || title %COMSPEC% & "%_prog%"  "%dp0%\\node_modules\\@anthropic-ai\\claude-code\\cli.js" %*'
      ].join('\r\n'),
      'utf8'
    );
    const maliciousPrompt = 'hello " & calc.exe & "\nline2 %COMSPEC% | whoami';
    const resolvedNpm = prepareBridgeSpawnInvocation(
      claudeCmd,
      ['--prompt', maliciousPrompt],
      { cwd: npmDir, env: { PATH: '' } },
      'win32',
      { execPath: 'C:\\Program Files\\Fugue\\Fugue.exe', isElectron: true }
    );
    expect(resolvedNpm.wrappedWithCmd).toBe(false);
    expect(resolvedNpm.resolvedNodeShim).toBe(true);
    expect(resolvedNpm.options.shell).toBe(false);
    expect(resolvedNpm.command).toBe('C:\\Program Files\\Fugue\\Fugue.exe');
    expect(resolvedNpm.options.env?.ELECTRON_RUN_AS_NODE).toBe('1');
    expect(resolvedNpm.args).toEqual([cliEntry, '--prompt', maliciousPrompt]);

    // 2. pnpm-style .cmd shim with sibling node.exe spawns node.exe directly without ELECTRON_RUN_AS_NODE
    const pnpmShim = resolveWindowsNodeShim(
      'C:\\pnpm\\codex.cmd',
      { PATH: '' },
      {
        statSync: () => ({ size: 180, isFile: () => true }),
        readFileSync: () =>
          '@SETLOCAL\r\n@IF EXIST "%~dp0\\node.exe" (\r\n  "%~dp0\\node.exe"  "%~dp0\\global\\5\\node_modules\\@openai\\codex\\bin\\codex.mjs" %*\r\n)\r\n',
        existsSync: (p) =>
          p === 'C:\\pnpm\\node.exe' ||
          p === 'C:\\pnpm\\global\\5\\node_modules\\@openai\\codex\\bin\\codex.mjs'
      }
    );
    expect(pnpmShim?.nodeExecutable).toBe('C:\\pnpm\\node.exe');
    expect(pnpmShim?.useElectronRunAsNode).toBe(false);
    expect(pnpmShim?.scriptPath).toBe('C:\\pnpm\\global\\5\\node_modules\\@openai\\codex\\bin\\codex.mjs');

    // 3. Hardened non-Node .cmd/.bat fallback: rejects \n/\r/\0 and prevents quote breakout on `hello " & calc.exe & "`
    expect(() =>
      prepareBridgeSpawnInvocation(
        'C:\\tools\\custom.bat',
        ['--prompt', 'line1\ncalc.exe'],
        { cwd: 'C:\\repo' },
        'win32'
      )
    ).toThrow(/newline or NUL/i);
    expect(() => escapeWindowsCmdArg('bad\rvalue')).toThrow(/newline or NUL/i);
    expect(() => escapeWindowsCmdArg('bad\0value')).toThrow(/newline or NUL/i);

    const payloads = [
      'hello " & calc.exe & "',
      'hello \\" & calc.exe & \\"',
      'a & b | c > d %COMSPEC% !PATH!'
    ];
    const winBatch = prepareBridgeSpawnInvocation(
      'C:\\Users\\Alice & Bob\\tools\\custom.bat',
      ['--prompt', ...payloads],
      { cwd: 'C:\\repo', env: { ComSpec: 'C:\\Windows\\System32\\cmd.exe' } },
      'win32'
    );
    expect(winBatch.wrappedWithCmd).toBe(true);
    expect(winBatch.command).toBe('C:\\Windows\\System32\\cmd.exe');
    expect(winBatch.args.slice(0, 3)).toEqual(['/d', '/s', '/c']);
    expect(winBatch.options.shell).toBe(false);
    expect(winBatch.options.windowsVerbatimArguments).toBe(true);
    const cmdLine = winBatch.args[3]!;
    expect(escapeWindowsCmdArg('hello " & calc.exe & "')).not.toContain('\\"');
    expect(escapeWindowsCmdArg('hello " & calc.exe & "')).toBe('"hello "" & calc.exe & """');
    expect(cmdLine).toContain('"^%"COMSPEC"^%"');
    expect(cmdLine).toContain('"^!"PATH"^!"');

    // Simulate cmd.exe /s /c: strip outermost quotes and verify ZERO unquoted shell metacharacters (& | < > ; ( ))
    expect(cmdLine.startsWith('"') && cmdLine.endsWith('"')).toBe(true);
    const inner = cmdLine.slice(1, -1);
    let inQuotes = false;
    for (let i = 0; i < inner.length; i += 1) {
      const ch = inner[i]!;
      if (ch === '"') {
        inQuotes = !inQuotes;
        continue;
      }
      if (!inQuotes) {
        if (ch === '^' && i + 1 < inner.length) {
          // Caret-escaped single char (% or !) outside quotes is safe
          i += 1;
          continue;
        }
        expect('&|<>();').not.toContain(ch);
      }
    }
    expect(inQuotes).toBe(false);

    // Direct .exe on win32 or any binary on linux/darwin MUST NOT wrap in cmd.exe
    const winExe = prepareBridgeSpawnInvocation(
      'C:\\tools\\codex.exe',
      ['--version'],
      { cwd: 'C:\\repo' },
      'win32'
    );
    expect(winExe.command).toBe('C:\\tools\\codex.exe');
    expect(winExe.args).toEqual(['--version']);
    expect(winExe.options.windowsVerbatimArguments).toBeUndefined();

    const posixCmd = prepareBridgeSpawnInvocation(
      '/tmp/fake.cmd',
      ['--version'],
      { cwd: '/tmp' },
      'darwin'
    );
    expect(posixCmd.command).toBe('/tmp/fake.cmd');
  });

  it('prefers PATHEXT .cmd/.exe over bare extensionless npm shims on win32 and recognizes EINVAL', async () => {
    const existingWinFiles = new Set([
      'C:\\npm\\claude',
      'C:\\npm\\claude.cmd',
      'C:\\npm\\codex',
      'C:\\npm\\codex.exe'
    ]);
    const resolvedClaude = discoverAcpBinary('claude', {
      platform: 'win32',
      env: {
        PATH: 'C:\\npm',
        PATHEXT: '.COM;.EXE;.BAT;.CMD'
      },
      isExecutable: (candidate) => existingWinFiles.has(candidate)
    });
    expect(resolvedClaude).toBe('C:\\npm\\claude.cmd');

    const resolvedCodex = discoverAcpBinary('codex', {
      platform: 'win32',
      env: {
        PATH: 'C:\\npm',
        PATHEXT: '.COM;.EXE;.BAT;.CMD'
      },
      isExecutable: (candidate) => existingWinFiles.has(candidate)
    });
    expect(resolvedCodex).toBe('C:\\npm\\codex.exe');

    expect(isUnsupportedAcpLauncherError('spawn EINVAL')).toBe(true);
    expect(isUnsupportedAcpLauncherError('Error: spawn C:\\npm\\claude.cmd EINVAL')).toBe(true);
    expect(isUnsupportedAcpLauncherError('spawn ENOENT')).toBe(true);
    expect(isUnsupportedAcpLauncherError('permission denied')).toBe(false);
  });

  it('forwards native ACP image content blocks ONLY when agentCapabilities.promptCapabilities.image === true', async () => {
    const dir = await makeTempDir('fugue-acp-img-');
    const workspace = path.join(dir, 'ws');
    await fs.mkdir(workspace, { recursive: true });
    const mockScript = path.join(dir, 'mock-img-acp.mjs');
    await fs.writeFile(mockScript, MOCK_IMAGE_ACP_SCRIPT, 'utf8');

    const imgAttachment = {
      id: 'img-1',
      mimeType: 'image/png' as const,
      dataBase64: 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
      fileName: 'pixel.png'
    };

    // 1. Vision-capable ACP agent receives { type: 'image', mimeType, data }
    const outVision = path.join(dir, 'vision-out.json');
    const bridgeVision = new AcpBridge({
      engineType: 'acp:claude-code',
      presetId: 'claude-code',
      command: process.execPath,
      args: [mockScript],
      env: { MOCK_SUPPORT_IMAGE: '1', MOCK_OUT_FILE: outVision }
    });
    for await (const _ev of bridgeVision.dispatchPrompt({
      projectId: 'proj-img',
      agentId: 'ag-img-1',
      runId: 'run-img-1',
      prompt: 'Inspect this screenshot',
      workspaceRoot: workspace,
      attachments: [imgAttachment]
    })) {
      // consume stream
    }
    const visionPayload = JSON.parse(await fs.readFile(outVision, 'utf8')) as {
      prompt: Array<{ type: string; text?: string; mimeType?: string; data?: string }>;
    };
    expect(visionPayload.prompt.some((b) => b.type === 'text' && b.text?.includes('Inspect this screenshot'))).toBe(true);
    expect(visionPayload.prompt).toContainEqual({
      type: 'image',
      mimeType: 'image/png',
      data: imgAttachment.dataBase64
    });

    // 2. Non-vision ACP agent (promptCapabilities.image === false) MUST NOT receive image block
    const outNoVision = path.join(dir, 'no-vision-out.json');
    const bridgeNoVision = new AcpBridge({
      engineType: 'acp:codex',
      presetId: 'codex',
      command: process.execPath,
      args: [mockScript],
      env: { MOCK_SUPPORT_IMAGE: '0', MOCK_OUT_FILE: outNoVision }
    });
    for await (const _ev of bridgeNoVision.dispatchPrompt({
      projectId: 'proj-img',
      agentId: 'ag-img-2',
      runId: 'run-img-2',
      prompt: 'Text only turn',
      workspaceRoot: workspace,
      attachments: [imgAttachment]
    })) {
      // consume stream
    }
    const noVisionPayload = JSON.parse(await fs.readFile(outNoVision, 'utf8')) as {
      prompt: Array<{ type: string }>;
    };
    expect(noVisionPayload.prompt.some((b) => b.type === 'image')).toBe(false);
  });
});
