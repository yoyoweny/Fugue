function fugueBuildOverlayDefinesPlugin({ types: t }) {
  const hasOverlayDir = Boolean((process.env.FUGUE_BUILD_OVERLAY_DIR || '').trim());
  const endpoint = hasOverlayDir ? String(process.env.FUGUE_TELEMETRY_ENDPOINT || '') : '';
  const ingestKey = hasOverlayDir ? String(process.env.FUGUE_TELEMETRY_INGEST_KEY || '') : '';
  const replacements = {
    __FUGUE_BUILD_OVERLAY_ENDPOINT__: endpoint,
    __FUGUE_BUILD_OVERLAY_INGEST_KEY__: ingestKey
  };

  return {
    name: 'fugue-build-overlay-defines',
    visitor: {
      Identifier(idPath) {
        const name = idPath.node.name;
        if (
          Object.prototype.hasOwnProperty.call(replacements, name) &&
          idPath.isReferencedIdentifier() &&
          !idPath.scope.hasBinding(name)
        ) {
          idPath.replaceWith(t.stringLiteral(replacements[name]));
        }
      }
    }
  };
}

module.exports = function (api) {
  api.cache.using(() =>
    [
      process.env.FUGUE_BUILD_OVERLAY_DIR || '',
      process.env.FUGUE_TELEMETRY_ENDPOINT || '',
      process.env.FUGUE_TELEMETRY_INGEST_KEY || ''
    ].join('|')
  );
  return {
    presets: ['babel-preset-expo'],
    plugins: [fugueBuildOverlayDefinesPlugin, 'react-native-reanimated/plugin']
  };
};
