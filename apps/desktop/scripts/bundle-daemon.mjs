import { existsSync } from 'node:fs';
import { mkdir, stat } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as esbuild from 'esbuild';

const scriptDir = path.dirname(fileURLToPath(import.meta.url));
const desktopDir = path.resolve(scriptDir, '..');
const repoRoot = path.resolve(desktopDir, '..', '..');

const entryPoint = path.resolve(repoRoot, 'packages/orchestrator/src/daemon-main.ts');
const bridgeEntryPoint = path.resolve(
  repoRoot,
  'packages/orchestrator/src/mcp-memory/bridge-cli.ts'
);
const noopOverlayEntry = path.resolve(repoRoot, 'packages/orchestrator/src/noop-overlay.ts');
const outDir = path.resolve(desktopDir, 'resources');
const outFile = path.resolve(outDir, 'daemon.mjs');
const bridgeOutFile = path.resolve(outDir, 'mcp-memory-bridge.mjs');

function resolveDaemonOverlay() {
  const rawDir = process.env.FUGUE_BUILD_OVERLAY_DIR?.trim();
  if (rawDir) {
    const candidate = path.join(path.resolve(rawDir), 'daemon.ts');
    if (existsSync(candidate)) {
      return { filePath: candidate, external: true };
    }
  }
  return { filePath: noopOverlayEntry, external: false };
}

const resolvedOverlay = resolveDaemonOverlay();

if (!existsSync(entryPoint)) {
  throw new Error(`Daemon entrypoint not found: ${entryPoint}`);
}

await mkdir(outDir, { recursive: true });

/**
 * Resolves internal `@fugue/*` workspace imports directly to their TypeScript sources
 * and optionally binds `@fugue/build-overlay` / `noop-overlay` to an external build overlay.
 */
const workspaceSourcePlugin = {
  name: 'fugue-workspace-source',
  setup(build) {
    build.onResolve({ filter: /^@fugue\/build-overlay$/ }, () => ({
      path: resolvedOverlay.filePath
    }));
    build.onResolve({ filter: /noop-overlay(?:\.js|\.ts)?$/ }, (args) => {
      if (resolvedOverlay.external && args.importer.includes('packages/orchestrator/src')) {
        return { path: resolvedOverlay.filePath };
      }
      return undefined;
    });
    build.onResolve({ filter: /^@fugue\/[a-z0-9-]+$/ }, (args) => {
      const pkgName = args.path.slice('@fugue/'.length);
      const srcIndex = path.resolve(repoRoot, 'packages', pkgName, 'src', 'index.ts');
      if (existsSync(srcIndex)) {
        return { path: srcIndex };
      }
      return undefined;
    });
  }
};

await esbuild.build({
  entryPoints: [entryPoint],
  outfile: outFile,
  bundle: true,
  platform: 'node',
  target: 'node22',
  format: 'esm',
  external: ['node:*'],
  define: {
    __FUGUE_BUILD_CLOUD_SERVER_URL__: JSON.stringify(
      process.env.FUGUE_CLOUD_SERVER_URL?.trim() || 'https://fugue-cloud.ravokitor.com'
    ),
    __FUGUE_BUILD_OVERLAY_ENDPOINT__: JSON.stringify(
      resolvedOverlay.external ? process.env.FUGUE_TELEMETRY_ENDPOINT?.trim() || '' : ''
    ),
    __FUGUE_BUILD_OVERLAY_INGEST_KEY__: JSON.stringify(
      resolvedOverlay.external ? process.env.FUGUE_TELEMETRY_INGEST_KEY?.trim() || '' : ''
    )
  },
  treeShaking: true,
  sourcemap: false,
  logLevel: 'info',
  plugins: [workspaceSourcePlugin],
  banner: {
    js: '// Fugue bundled single-file local daemon sidecar (ESM, Node >=22).'
  }
});

const info = await stat(outFile);
const kib = (info.size / 1024).toFixed(1);
console.log(`[bundle:daemon] Wrote ${path.relative(repoRoot, outFile)} (${kib} KiB)`);

if (!existsSync(bridgeEntryPoint)) {
  throw new Error(`MCP memory bridge entrypoint not found: ${bridgeEntryPoint}`);
}
await esbuild.build({
  entryPoints: [bridgeEntryPoint],
  outfile: bridgeOutFile,
  bundle: true,
  platform: 'node',
  target: 'node22',
  format: 'esm',
  external: ['node:*'],
  treeShaking: true,
  sourcemap: false,
  logLevel: 'info',
  banner: {
    js: '// Fugue standalone lightweight MCP memory stdio bridge (ESM, Node >=22, zero SQLite).'
  }
});
const bridgeInfo = await stat(bridgeOutFile);
const bridgeKib = (bridgeInfo.size / 1024).toFixed(1);
console.log(
  `[bundle:daemon] Wrote ${path.relative(repoRoot, bridgeOutFile)} (${bridgeKib} KiB)`
);
