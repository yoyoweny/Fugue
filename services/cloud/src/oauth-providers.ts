import type {
  CloudFetchLike,
  CloudServerConfig,
  OAuthIdentityProfile,
  OAuthVerifier,
  OAuthVerifyInput
} from './types.js';
import { JwksCache } from './oauth/jwks-cache.js';
import {
  verifyAppleOAuth,
  verifyGitHubOAuth,
  verifyGoogleOAuth
} from './oauth/provider-clients.js';

export {
  buildAppleClientAssertion,
  buildOAuthAuthorizeUrl,
  resolveDefaultOAuthRedirectUri,
  verifyAppleIdTokenWithJwks,
  verifyGoogleIdTokenWithJwks
} from './oauth/providers-helpers.js';

export class DefaultOAuthVerifier implements OAuthVerifier {
  private readonly config: CloudServerConfig;
  private readonly fetchImpl: CloudFetchLike;
  private readonly jwksCache: JwksCache;

  constructor(
    config: CloudServerConfig,
    options: { fetchImpl?: CloudFetchLike } = {}
  ) {
    this.config = config;
    this.fetchImpl =
      options.fetchImpl ?? ((url, init) => globalThis.fetch(url, init));
    this.jwksCache = new JwksCache(this.fetchImpl);
  }

  async verifyOAuth(input: OAuthVerifyInput): Promise<OAuthIdentityProfile> {
    const deps = {
      config: this.config,
      fetchImpl: this.fetchImpl,
      jwksCache: this.jwksCache
    };
    if (input.provider === 'github') {
      return verifyGitHubOAuth(deps, input);
    }
    if (input.provider === 'google') {
      return verifyGoogleOAuth(deps, input);
    }
    return verifyAppleOAuth(deps, input);
  }
}
