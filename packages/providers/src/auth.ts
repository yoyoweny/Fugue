import type { AuthStrategy } from '@consumagent/protocol';

export interface ApiKeyAuthOptions {
  /** HTTP header name carrying the API key (default: 'Authorization'). */
  headerName?: string;
  /**
   * Value prefix prepended before the key.
   * Defaults to 'Bearer ' for the 'Authorization' header, and '' for custom headers.
   */
  prefix?: string;
  /** Optional extra static headers sent alongside the authentication header. */
  extraHeaders?: Record<string, string>;
}

export interface ApiKeyAuthConfig extends ApiKeyAuthOptions {
  apiKey: string;
}

function formatAuthHeaderValue(apiKey: string, prefix: string): string {
  if (prefix.length === 0) {
    return apiKey;
  }
  return /\s$/.test(prefix) ? `${prefix}${apiKey}` : `${prefix} ${apiKey}`;
}

/**
 * Static API-key authentication strategy.
 * Defaults to `Authorization: Bearer <key>` and supports custom headers
 * (e.g., `x-api-key`, `api-key`) with optional value prefixes.
 */
export class ApiKeyAuth implements AuthStrategy {
  readonly kind = 'api_key' as const;

  private readonly apiKey: string;
  private readonly headerName: string;
  private readonly prefix: string;
  private readonly extraHeaders: Record<string, string>;

  constructor(apiKeyOrConfig: string | ApiKeyAuthConfig, options?: ApiKeyAuthOptions) {
    const config: ApiKeyAuthConfig =
      typeof apiKeyOrConfig === 'string'
        ? { apiKey: apiKeyOrConfig, ...options }
        : apiKeyOrConfig;

    if (typeof config.apiKey !== 'string' || config.apiKey.trim().length === 0) {
      throw new Error('ApiKeyAuth requires a non-empty apiKey');
    }

    const headerName = config.headerName?.trim() || 'Authorization';
    const isStandardAuthHeader = headerName.toLowerCase() === 'authorization';
    const prefix =
      config.prefix !== undefined ? config.prefix : isStandardAuthHeader ? 'Bearer ' : '';

    this.apiKey = config.apiKey;
    this.headerName = headerName;
    this.prefix = prefix;
    this.extraHeaders = config.extraHeaders ? { ...config.extraHeaders } : {};
  }

  async resolveHeaders(): Promise<Record<string, string>> {
    return {
      ...this.extraHeaders,
      [this.headerName]: formatAuthHeaderValue(this.apiKey, this.prefix)
    };
  }
}
