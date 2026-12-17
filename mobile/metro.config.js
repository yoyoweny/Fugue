const fs = require('node:fs');
const path = require('node:path');
const { getDefaultConfig } = require('expo/metro-config');

const projectRoot = __dirname;
const monorepoRoot = path.resolve(projectRoot, '..');
const protocolRoot = path.resolve(monorepoRoot, 'packages/protocol');
const clientCoreRoot = path.resolve(monorepoRoot, 'packages/client-core');

const config = getDefaultConfig(projectRoot);
config.watchFolders = [protocolRoot, clientCoreRoot];
config.resolver.nodeModulesPaths = [path.resolve(projectRoot, 'node_modules')];
config.resolver.extraNodeModules = {
  ...(config.resolver.extraNodeModules || {}),
  '@fugue/protocol': protocolRoot,
  '@fugue/client-core': clientCoreRoot,
};

const SOURCE_ENTRYPOINTS = {
  '@fugue/protocol': path.join(protocolRoot, 'src/index.ts'),
  '@fugue/client-core': path.join(clientCoreRoot, 'src/index.ts'),
};

const SHARED_PACKAGE_ROOTS = [
  `${protocolRoot}${path.sep}`,
  `${clientCoreRoot}${path.sep}`,
];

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
