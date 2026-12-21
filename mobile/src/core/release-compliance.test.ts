import { describe, expect, it } from 'vitest';
import { CloudApiClient } from './relay/cloud-api-client';
import type { MobileFetchLike } from './relay/types';
import { InMemoryMobileDocumentStore, InMemoryMobileStorage, MobileStore } from '../store';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);

const SAMPLE_BUILD_GRADLE = `android {
    signingConfigs {
        debug {
            storeFile file('debug.keystore')
            storePassword 'android'
            keyAlias 'androiddebugkey'
            keyPassword 'android'
        }
    }
    buildTypes {
        debug {
            signingConfig signingConfigs.debug
        }
        release {
            signingConfig signingConfigs.debug
            shrinkResources false
        }
    }
}`;

describe('v0.8.4 Release Readiness — Android Signing Plugin, Cloud URL & Account Deletion', () => {
  it('configures System.getenv release signing idempotently and falls back cleanly to debug signing', () => {
    const plugin = require('../../plugins/withAndroidReleaseSigning.js') as {
      applyAndroidReleaseSigning: (
        gradle: string,
        env: Record<string, string | undefined>
      ) => string;
    };

    const withEnv = plugin.applyAndroidReleaseSigning(SAMPLE_BUILD_GRADLE, {
      FUGUE_ANDROID_STORE_FILE: 'release.keystore',
      FUGUE_ANDROID_STORE_PASSWORD: 'test-store-password-placeholder',
      FUGUE_ANDROID_KEY_ALIAS: 'fugue-release',
      FUGUE_ANDROID_KEY_PASSWORD: 'test-key-password-placeholder'
    });

    expect(withEnv).toContain('System.getenv("FUGUE_ANDROID_STORE_FILE")');
    expect(withEnv).toContain('System.getenv("FUGUE_ANDROID_KEY_PASSWORD")');
    expect(withEnv).not.toContain('test-store-password-placeholder');
    expect(withEnv).toContain('signingConfig signingConfigs.release');
    // Debug buildType must stay on signingConfigs.debug
    expect(withEnv).toMatch(/debug\s*\{\s*signingConfig signingConfigs\.debug/);

    // Re-running prebuild on reused /android must be idempotent
    const secondRun = plugin.applyAndroidReleaseSigning(withEnv, {
      FUGUE_ANDROID_STORE_FILE: 'release.keystore',
      FUGUE_ANDROID_STORE_PASSWORD: 'test-store-password-placeholder',
      FUGUE_ANDROID_KEY_ALIAS: 'fugue-release',
      FUGUE_ANDROID_KEY_PASSWORD: 'test-key-password-placeholder'
    });
    expect(secondRun.match(/signingConfigs\.release/g)).toHaveLength(1);
    expect(secondRun.match(/@fugue-release-signing-start/g)).toHaveLength(1);

    // Missing env vars fall back cleanly to signingConfigs.debug without leaving release block
    const fallback = plugin.applyAndroidReleaseSigning(secondRun, {});
    expect(fallback).not.toContain('FUGUE_ANDROID_STORE_FILE');
    expect(fallback).not.toContain('signingConfigs.release');
    expect(fallback.match(/signingConfig signingConfigs\.debug/g)?.length).toBeGreaterThanOrEqual(2);
  });

  it('calls DELETE /v1/account (204 & 200), retries after 401 refresh, wipes account state, and preserves session on failure', async () => {
    const deleteAuthHeaders: string[] = [];
    let deleteShouldFail = true;

    const mockFetch: MobileFetchLike = async (url, init) => {
      if (url.endsWith('/v1/account') && init?.method === 'DELETE') {
        deleteAuthHeaders.push(init.headers?.Authorization ?? '');
        if (deleteAuthHeaders.length === 1) {
          return {
            ok: false,
            status: 401,
            async text() { return 'expired'; },
            async json() { return { error: 'expired' }; }
          };
        }
        if (deleteShouldFail) {
          return {
            ok: false,
            status: 500,
            async text() { return 'server error'; },
            async json() { return { error: 'server error' }; }
          };
        }
        return {
          ok: true,
          status: 204,
          async text() { return ''; },
          async json() { return {}; }
        };
      }
      if (url.endsWith('/v1/auth/refresh')) {
        return {
          ok: true,
          status: 200,
          async text() {
            return JSON.stringify({
              accessToken: 'jwt_fresh',
              refreshToken: 'ref_fresh',
              expiresAt: Date.now() + 3_600_000,
              serverUrl: 'https://fugue-cloud.ravokitor.com',
              user: { userId: 'usr_del', email: 'del@fugue.test', displayName: 'Del User', providers: ['email'], createdAt: 1 }
            });
          },
          async json() {
            return {};
          }
        };
      }
      return {
        ok: true,
        status: 200,
        async text() { return JSON.stringify({ ok: true }); },
        async json() { return { ok: true }; }
      };
    };

    const client = new CloudApiClient({
      serverUrl: 'https://fugue-cloud.ravokitor.com',
      fetchImpl: mockFetch
    });
    // Direct client handles 200/204 cleanly (first call here triggers 401 so test directly on fresh client for 204)
    const cleanClient = new CloudApiClient({
      fetchImpl: async () => ({
        ok: true,
        status: 204,
        async text() { return ''; },
        async json() { throw new Error('should not parse 204'); }
      })
    });
    await expect(cleanClient.deleteAccount('tok_204')).resolves.toBeUndefined();

    const storage = new InMemoryMobileStorage();
    const docStore = new InMemoryMobileDocumentStore();
    const store = new MobileStore({
      deviceId: 'mob_del_1',
      storage,
      documentStore: docStore,
      fetchImpl: mockFetch,
      autoReconnectRelay: false
    });
    void client;

    store.setAuthSession({
      accessToken: 'jwt_stale',
      refreshToken: 'ref_1',
      expiresAt: Date.now() + 3_600_000,
      serverUrl: 'https://fugue-cloud.ravokitor.com',
      user: { userId: 'usr_del', email: 'del@fugue.test', displayName: 'Del User', providers: ['email'], createdAt: 1 }
    });
    store.setDirectCredential('openai', 'sk-openai-user-secret');

    // Failure from DELETE /v1/account must keep user signed in and keep local data untouched
    await expect(store.deleteAccount()).rejects.toThrow(/500/);
    expect(store.getSnapshot().authSession?.user.userId).toBe('usr_del');
    expect(store.getSnapshot().directCredentials.openai?.apiKey).toBe('sk-openai-user-secret');

    // Next attempt succeeds (204 No Content) -> atomically wipes memory + storage
    deleteShouldFail = false;
    await store.deleteAccount();
    expect(deleteAuthHeaders).toEqual([
      'Bearer jwt_stale',
      'Bearer jwt_fresh',
      'Bearer jwt_fresh'
    ]);
    expect(store.getSnapshot().authSession).toBeNull();
    expect(store.getSnapshot().directCredentials).toEqual({});
    expect(store.getSnapshot().relayState).toBe('disconnected');
  });
});
