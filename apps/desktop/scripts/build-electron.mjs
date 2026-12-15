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
const outDir = path.resolve(desktopDir, 'dist-electron');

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
