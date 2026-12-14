import { existsSync } from 'node:fs';
import { mkdir, stat } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as esbuild from 'esbuild';

const scriptDir = path.dirname(fileURLToPath(import.meta.url));
const desktopDir = path.resolve(scriptDir, '..');
const repoRoot = path.resolve(desktopDir, '..', '..');

const entryPoint = path.resolve(repoRoot, 'packages/orchestrator/src/daemon-main.ts');
const outDir = path.resolve(desktopDir, 'src-tauri/resources');
const outFile = path.resolve(outDir, 'daemon.mjs');

if (!existsSync(entryPoint)) {
  throw new Error(`Daemon entrypoint not found: ${entryPoint}`);
}

await mkdir(outDir, { recursive: true });

/**
 * Resolves internal `@consumagent/*` workspace imports directly to their TypeScript sources
 * so bundling succeeds cleanly regardless of pnpm hoisting or prior dist build order.
 */
const workspaceSourcePlugin = {
  name: 'consumagent-workspace-source',
  setup(build) {
    build.onResolve({ filter: /^@consumagent\/[a-z0-9-]+$/ }, (args) => {
      const pkgName = args.path.slice('@consumagent/'.length);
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
  treeShaking: true,
  sourcemap: false,
  logLevel: 'info',
  plugins: [workspaceSourcePlugin],
  banner: {
    js: '// ConsumAgent bundled single-file local daemon sidecar (ESM, Node >=22).'
  }
});

const info = await stat(outFile);
const kib = (info.size / 1024).toFixed(1);
console.log(`[bundle:daemon] Wrote ${path.relative(repoRoot, outFile)} (${kib} KiB)`);
