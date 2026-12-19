import { existsSync } from 'node:fs';
import { mkdir, stat } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as esbuild from 'esbuild';

const scriptDir = path.dirname(fileURLToPath(import.meta.url));
const desktopDir = path.resolve(scriptDir, '..');
const repoRoot = path.resolve(desktopDir, '..', '..');

const mainEntry = path.resolve(desktopDir, 'electron/main.ts');
const preloadEntry = path.resolve(desktopDir, 'electron/preload.ts');
const noopOverlayEntry = path.resolve(desktopDir, 'src/services/noop-overlay.ts');
const outDir = path.resolve(desktopDir, 'dist-electron');

function resolveElectronOverlay() {
  const rawDir = process.env.FUGUE_BUILD_OVERLAY_DIR?.trim();
  if (rawDir) {
    const resolvedDir = path.resolve(rawDir);
    for (const fileName of ['electron.ts', 'daemon.ts']) {
      const candidate = path.join(resolvedDir, fileName);
      if (existsSync(candidate)) {
        return { filePath: candidate, external: true };
      }
    }
  }
  return { filePath: noopOverlayEntry, external: false };
}

const resolvedOverlay = resolveElectronOverlay();
const buildOverlayPlugin = {
  name: 'fugue-build-overlay',
  setup(build) {
    build.onResolve({ filter: /^@fugue\/build-overlay$/ }, () => ({
      path: resolvedOverlay.filePath
    }));
    build.onResolve({ filter: /^@fugue\/(client-core|protocol)$/ }, (args) => {
      const pkgName = args.path.slice('@fugue/'.length);
      const srcIndex = path.resolve(repoRoot, 'packages', pkgName, 'src', 'index.ts');
      if (existsSync(srcIndex)) {
        return { path: srcIndex };
      }
      return undefined;
    });
  }
};

if (!existsSync(mainEntry)) {
  throw new Error(`Electron main entrypoint not found: ${mainEntry}`);
}
if (!existsSync(preloadEntry)) {
  throw new Error(`Electron preload entrypoint not found: ${preloadEntry}`);
}

await mkdir(outDir, { recursive: true });

await Promise.all([
  esbuild.build({
    entryPoints: [mainEntry],
    outfile: path.resolve(outDir, 'main.cjs'),
    bundle: true,
    platform: 'node',
    target: 'node22',
    format: 'cjs',
    external: ['electron', 'electron-updater', '@lydell/node-pty', 'node:*'],
    define: {
      __FUGUE_BUILD_OVERLAY_ENDPOINT__: JSON.stringify(
        resolvedOverlay.external ? process.env.FUGUE_TELEMETRY_ENDPOINT?.trim() || '' : ''
      ),
      __FUGUE_BUILD_OVERLAY_INGEST_KEY__: JSON.stringify(
        resolvedOverlay.external ? process.env.FUGUE_TELEMETRY_INGEST_KEY?.trim() || '' : ''
      )
    },
    plugins: [buildOverlayPlugin],
    treeShaking: true,
    sourcemap: false,
    logLevel: 'info'
  }),
  esbuild.build({
    entryPoints: [preloadEntry],
    outfile: path.resolve(outDir, 'preload.cjs'),
    bundle: true,
    platform: 'node',
    target: 'node22',
    format: 'cjs',
    external: ['electron', 'node:*'],
    treeShaking: true,
    sourcemap: false,
    logLevel: 'info'
  })
]);

const [mainInfo, preloadInfo] = await Promise.all([
  stat(path.resolve(outDir, 'main.cjs')),
  stat(path.resolve(outDir, 'preload.cjs'))
]);

console.log(
  `[build:electron] Wrote ${path.relative(repoRoot, path.resolve(outDir, 'main.cjs'))} (${(mainInfo.size / 1024).toFixed(1)} KiB) and preload.cjs (${(preloadInfo.size / 1024).toFixed(1)} KiB)`
);
