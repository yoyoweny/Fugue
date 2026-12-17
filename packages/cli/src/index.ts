#!/usr/bin/env node
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { runCli } from './runner.js';

export {
  createMockRuntimeDependencies,
  DEFAULT_MOCK_MODEL,
  type MockRuntimeBundle
} from './mock-demo.js';

export {
  createLiveRuntime,
  createProviderAdapterForModel,
  DEFAULT_LIVE_MODEL_ID,
  getCandidateApiKeyEnvVars,
  resolveApiKeyFromEnv,
  type LiveRuntimeBundle,
  type LiveRuntimeConfig
} from './live-runtime.js';

export {
  CliUsageError,
  type CliArgs,
  type CliIo,
  type RunCliOptions
} from './types.js';

export { getCliBanner, getCliUsage, parseCliArgs } from './arg-parser.js';

export { formatEventLine, formatSystemSegmentsSummary } from './event-renderer.js';

export { createHeadlessRuntime, runCli, runHeadlessSession } from './runner.js';

const entryScript = process.argv[1];
if (
  entryScript !== undefined &&
  pathToFileURL(path.resolve(entryScript)).href === import.meta.url
) {
  runCli(process.argv.slice(2))
    .then((exitCode) => {
      if (exitCode !== 0) {
        process.exitCode = exitCode;
      }
    })
    .catch((err: unknown) => {
      const message = err instanceof Error ? err.message : String(err);
      process.stderr.write(`Fatal error: ${message}\n`);
      process.exitCode = 1;
    });
}
