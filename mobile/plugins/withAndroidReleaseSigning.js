const { withAppBuildGradle } = require('@expo/config-plugins');

const RELEASE_SIGNING_START = '// @fugue-release-signing-start';
const RELEASE_SIGNING_END = '// @fugue-release-signing-end';
const RELEASE_SIGNING_STRIP_RE =
  /\n?[ \t]*\/\/ @fugue-release-signing-start[\s\S]*?\/\/ @fugue-release-signing-end[ \t]*\n?/g;

const RELEASE_SIGNING_BLOCK = `        ${RELEASE_SIGNING_START}
        release {
            def storeFileEnv = (System.getenv("FUGUE_ANDROID_STORE_FILE") ?: "").trim()
            def storePasswordEnv = (System.getenv("FUGUE_ANDROID_STORE_PASSWORD") ?: "").trim()
            def keyAliasEnv = (System.getenv("FUGUE_ANDROID_KEY_ALIAS") ?: "").trim()
            def keyPasswordEnv = (System.getenv("FUGUE_ANDROID_KEY_PASSWORD") ?: "").trim()
            if (storeFileEnv && storePasswordEnv && keyAliasEnv && keyPasswordEnv) {
                storeFile file(storeFileEnv)
                storePassword storePasswordEnv
                keyAlias keyAliasEnv
                keyPassword keyPasswordEnv
            } else {
                def req = (System.getenv("FUGUE_REQUIRE_RELEASE_SIGNING") ?: "").trim()
                def prof = (System.getenv("EAS_BUILD_PROFILE") ?: "").trim()
                if ("true".equalsIgnoreCase(req) || "1".equals(req) || "production".equalsIgnoreCase(prof) || storeFileEnv || storePasswordEnv || keyAliasEnv || keyPasswordEnv) {
                    throw new org.gradle.api.GradleException("Missing or incomplete Android release signing credentials in strict release build")
                }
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

function hasAnyReleaseSigningEnv(env) {
  return Boolean(
    (env.FUGUE_ANDROID_STORE_FILE && env.FUGUE_ANDROID_STORE_FILE.trim()) ||
      (env.FUGUE_ANDROID_STORE_PASSWORD && env.FUGUE_ANDROID_STORE_PASSWORD.trim()) ||
      (env.FUGUE_ANDROID_KEY_ALIAS && env.FUGUE_ANDROID_KEY_ALIAS.trim()) ||
      (env.FUGUE_ANDROID_KEY_PASSWORD && env.FUGUE_ANDROID_KEY_PASSWORD.trim())
  );
}

function isStrictReleaseSigning(env) {
  const req = String(env.FUGUE_REQUIRE_RELEASE_SIGNING || '').trim().toLowerCase();
  const profile = String(env.EAS_BUILD_PROFILE || '').trim().toLowerCase();
  return req === '1' || req === 'true' || profile === 'production';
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
 * Fails fast under strict release mode (`FUGUE_REQUIRE_RELEASE_SIGNING=true` / `EAS_BUILD_PROFILE=production`)
 * or partial `FUGUE_ANDROID_*` env configuration instead of falling back to `debug.keystore`.
 */
function applyAndroidReleaseSigning(buildGradle, env = process.env) {
  const cleaned = buildGradle.replace(RELEASE_SIGNING_STRIP_RE, '\n');
  if (!hasAllReleaseSigningEnv(env)) {
    if (isStrictReleaseSigning(env) || hasAnyReleaseSigningEnv(env)) {
      throw new Error(
        'Missing or incomplete Android release signing credentials (FUGUE_ANDROID_STORE_FILE, FUGUE_ANDROID_STORE_PASSWORD, FUGUE_ANDROID_KEY_ALIAS, FUGUE_ANDROID_KEY_PASSWORD); refusing silent debug keystore fallback.'
      );
    }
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
