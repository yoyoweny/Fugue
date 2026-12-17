import { spawn } from 'node:child_process';

export interface SearchOutcome {
  matches: string[];
  truncated: boolean;
}

export interface RipgrepAttemptResult {
  status: 'ok' | 'missing_binary' | 'aborted' | 'error';
  outcome?: SearchOutcome;
  errorMessage?: string;
}

export async function runRipgrep(params: {
  rgBinary: string;
  cwd: string;
  targetArg: string;
  query: string;
  maxResults: number;
  fixedStrings?: boolean;
  signal?: AbortSignal;
}): Promise<RipgrepAttemptResult> {
  if (params.signal?.aborted) {
    return { status: 'aborted' };
  }

  const args = [
    '-n',
    '--no-heading',
    '--with-filename',
    '--color',
    'never',
    '--glob',
    '!.git/**',
    '--glob',
    '!node_modules/**',
    '--glob',
    '!target/**',
    '--glob',
    '!dist/**'
  ];

  if (params.fixedStrings === true) {
    args.push('-F');
  }

  args.push('--', params.query, params.targetArg);

  return new Promise<RipgrepAttemptResult>((resolve) => {
    let settled = false;
    let truncated = false;
    let aborted = false;
    let stdoutRemainder = '';
    const matches: string[] = [];
    const stderrChunks: string[] = [];

    const child = spawn(params.rgBinary, args, {
      cwd: params.cwd,
      stdio: ['ignore', 'pipe', 'pipe']
    });

    const onAbort = (): void => {
      aborted = true;
      child.kill('SIGKILL');
    };

    const finish = (result: RipgrepAttemptResult): void => {
      if (settled) {
        return;
      }
      settled = true;
      params.signal?.removeEventListener('abort', onAbort);
      resolve(result);
    };

    params.signal?.addEventListener('abort', onAbort, { once: true });

    const ingestLine = (rawLine: string): void => {
      const strippedCr = rawLine.endsWith('\r') ? rawLine.slice(0, -1) : rawLine;
      const line = strippedCr.startsWith('./') ? strippedCr.slice(2) : strippedCr;
      if (line.length === 0) {
        return;
      }
      if (matches.length < params.maxResults) {
        matches.push(line);
      } else if (!truncated) {
        truncated = true;
        child.kill('SIGTERM');
      }
    };

    child.stdout?.setEncoding('utf8');
    child.stdout?.on('data', (chunk: string) => {
      if (truncated) {
        return;
      }
      stdoutRemainder += chunk;
      let newlineIdx = stdoutRemainder.indexOf('\n');
      while (newlineIdx !== -1) {
        const line = stdoutRemainder.slice(0, newlineIdx);
        stdoutRemainder = stdoutRemainder.slice(newlineIdx + 1);
        ingestLine(line);
        if (truncated) {
          stdoutRemainder = '';
          break;
        }
        newlineIdx = stdoutRemainder.indexOf('\n');
      }
    });

    child.stderr?.setEncoding('utf8');
    child.stderr?.on('data', (chunk: string) => {
      if (stderrChunks.length < 20) {
        stderrChunks.push(chunk);
      }
    });

    child.on('error', (err: NodeJS.ErrnoException) => {
      if (err.code === 'ENOENT' || err.code === 'EACCES') {
        finish({ status: 'missing_binary' });
        return;
      }
      finish({ status: 'error', errorMessage: err.message });
    });

    child.on('close', (code: number | null) => {
      if (aborted) {
        finish({ status: 'aborted' });
        return;
      }
      if (!truncated && stdoutRemainder.length > 0) {
        ingestLine(stdoutRemainder);
      }
      if (truncated || code === 0 || code === 1) {
        finish({
          status: 'ok',
          outcome: { matches, truncated }
        });
        return;
      }
      const stderrText = stderrChunks.join('').trim();
      finish({
        status: 'error',
        errorMessage: stderrText.length > 0 ? stderrText : `rg exited with code ${String(code)}`
      });
    });
  });
}
