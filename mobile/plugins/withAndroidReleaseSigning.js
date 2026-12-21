const { withAppBuildGradle } = require('@expo/config-plugins');

const RELEASE_SIGNING_START = '// @fugue-release-signing-start';
const RELEASE_SIGNING_END = '// @fugue-release-signing-end';
const RELEASE_SIGNING_STRIP_RE =
  /\n?[ \t]*\/\/ @fugue-release-signing-start[\s\S]*?\/\/ @fugue-release-signing-end[ \t]*\n?/g;

const RELEASE_SIGNING_BLOCK = `        ${RELEASE_SIGNING_START}
        release {
            if (System.getenv("FUGUE_ANDROID_STORE_FILE")) {
                storeFile file(System.getenv("FUGUE_ANDROID_STORE_FILE"))
                storePassword System.getenv("FUGUE_ANDROID_STORE_PASSWORD")
                keyAlias System.getenv("FUGUE_ANDROID_KEY_ALIAS")
                keyPassword System.getenv("FUGUE_ANDROID_KEY_PASSWORD")
            }
        }
        ${RELEASE_SIGNING_END}`;

function hasAllReleaseSigningEnv(env) {
  return Boolean(
    env.FUGUE_ANDROID_STORE_FILE &&
      env.FUGUE_ANDROID_STORE_FILE.trim() &&
      env.FUGUE_ANDROID_STORE_PASSWORD &&
      env.FUGUE_ANDROID_STORE_PASSWORD.trim() &&
      env.FUGUE_ANDROID_KEY_ALIAS &&
      env.FUGUE_ANDROID_KEY_ALIAS.trim() &&
      env.FUGUE_ANDROID_KEY_PASSWORD &&
      env.FUGUE_ANDROID_KEY_PASSWORD.trim()
  );
}

/**
 * Updates `buildTypes { ... release { signingConfig ... } }` without altering `buildTypes.debug`.
 */
function rewriteReleaseBuildTypeSigningConfig(buildGradle, targetSigningConfig) {
  const buildTypesIdx = buildGradle.indexOf('buildTypes {');
  if (buildTypesIdx === -1) return buildGradle;
  const tail = buildGradle.slice(buildTypesIdx);
  const nextTail = tail.replace(
    /(release\s*\{[\s\S]*?signingConfig\s+)signingConfigs\.(?:debug|release)/,
    `$1signingConfigs.${targetSigningConfig}`
  );
  return buildGradle.slice(0, buildTypesIdx) + nextTail;
}

/**
 * Pure transformer for `android/app/build.gradle` (idempotent across repeated prebuilds).
 */
function applyAndroidReleaseSigning(buildGradle, env = process.env) {
  const cleaned = buildGradle.replace(RELEASE_SIGNING_STRIP_RE, '\n');
  if (!hasAllReleaseSigningEnv(env)) {
    return rewriteReleaseBuildTypeSigningConfig(cleaned, 'debug');
  }

  const withReleaseConfig = cleaned.replace(
    /(signingConfigs\s*\{)/,
    `$1\n${RELEASE_SIGNING_BLOCK}`
  );
  return rewriteReleaseBuildTypeSigningConfig(withReleaseConfig, 'release');
}

/**
 * Expo Config Plugin: wires permanent Android release keystore via `System.getenv(...)`
 * when `FUGUE_ANDROID_*` env vars are provided on the build host, or falls back safely
 * to `signingConfigs.debug` when absent for external open-source local builds.
 */
function withAndroidReleaseSigning(config) {
  return withAppBuildGradle(config, (modConfig) => {
    if (modConfig.modResults.language === 'groovy') {
      modConfig.modResults.contents = applyAndroidReleaseSigning(
        modConfig.modResults.contents,
        process.env
      );
    }
    return modConfig;
  });
}

withAndroidReleaseSigning.applyAndroidReleaseSigning = applyAndroidReleaseSigning;

module.exports = withAndroidReleaseSigning;
