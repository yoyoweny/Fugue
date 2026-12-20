const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { getDefaultConfig } = require('expo/metro-config');

const projectRoot = __dirname;
const monorepoRoot = path.resolve(projectRoot, '..');
const protocolRoot = path.resolve(monorepoRoot, 'packages/protocol');
const clientCoreRoot = path.resolve(monorepoRoot, 'packages/client-core');
const noopOverlayEntry = path.join(projectRoot, 'src/core/noop-overlay.ts');

const rawOverlayDir = (process.env.FUGUE_BUILD_OVERLAY_DIR || '').trim();
const resolvedOverlayDir = rawOverlayDir
  ? path.isAbsolute(rawOverlayDir)
    ? rawOverlayDir
    : path.resolve(monorepoRoot, rawOverlayDir)
  : '';
const overlayMobileCandidate = resolvedOverlayDir
  ? path.join(resolvedOverlayDir, 'mobile.ts')
  : '';
const overlayMobileEntry =
  overlayMobileCandidate && fs.existsSync(overlayMobileCandidate)
    ? overlayMobileCandidate
    : '';

const config = getDefaultConfig(projectRoot);
config.watchFolders = overlayMobileEntry
  ? [protocolRoot, clientCoreRoot, resolvedOverlayDir]
  : [protocolRoot, clientCoreRoot];
config.resolver.nodeModulesPaths = [path.resolve(projectRoot, 'node_modules')];
config.resolver.extraNodeModules = {
  ...(config.resolver.extraNodeModules || {}),
  '@fugue/protocol': protocolRoot,
  '@fugue/client-core': clientCoreRoot,
  '@fugue/build-overlay': overlayMobileEntry || noopOverlayEntry
};

const SOURCE_ENTRYPOINTS = {
  '@fugue/protocol': path.join(protocolRoot, 'src/index.ts'),
  '@fugue/client-core': path.join(clientCoreRoot, 'src/index.ts'),
  '@fugue/build-overlay': overlayMobileEntry || noopOverlayEntry
};

const SHARED_PACKAGE_ROOTS = [
  `${protocolRoot}${path.sep}`,
  `${clientCoreRoot}${path.sep}`,
  ...(overlayMobileEntry ? [`${resolvedOverlayDir}${path.sep}`] : [])
];

const overlayFingerprint = crypto
  .createHash('sha256')
  .update(
    [
      overlayMobileEntry || 'noop',
      process.env.FUGUE_TELEMETRY_ENDPOINT || '',
      process.env.FUGUE_TELEMETRY_INGEST_KEY || ''
    ].join('|')
  )
  .digest('hex')
  .slice(0, 12);
config.cacheVersion = `${config.cacheVersion || '1'}-${overlayFingerprint}`;

const upstreamResolveRequest = config.resolver.resolveRequest;
config.resolver.resolveRequest = (context, moduleName, platform) => {
  const mappedEntry = SOURCE_ENTRYPOINTS[moduleName];
  if (mappedEntry) {
    return { filePath: mappedEntry, type: 'sourceFile' };
  }
  const origin = context.originModulePath || '';
  if (
    moduleName.startsWith('.') &&
    moduleName.endsWith('.js') &&
    SHARED_PACKAGE_ROOTS.some((root) => origin.startsWith(root))
  ) {
    const tsCandidate = path.resolve(path.dirname(origin), `${moduleName.slice(0, -3)}.ts`);
    if (fs.existsSync(tsCandidate)) {
      return { filePath: tsCandidate, type: 'sourceFile' };
    }
  }
  if (upstreamResolveRequest) {
    return upstreamResolveRequest(context, moduleName, platform);
  }
  return context.resolveRequest(context, moduleName, platform);
};

module.exports = config;
