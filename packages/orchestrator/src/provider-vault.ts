import { randomUUID } from 'node:crypto';
import { readFileSync, realpathSync } from 'node:fs';
import { chmod, mkdir, rename, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import type {
  ModelProfile,
  ProviderCredentialStatus,
  ProviderFamily,
  ProviderSetCredentialRpcParams
} from '@fugue/protocol';
import { ApiKeyAuth } from '@fugue/providers';
import { OrchestratorValidationError } from './orchestrator.js';

export interface LocalProviderVaultOptions {
  /** Private daemon storage, independent of the current project or worktree. */
  dataDir: string;
  filePath?: string;
  env?: Readonly<Record<string, string | undefined>>;
}

export interface ResolvedProviderAuth {
  auth: ApiKeyAuth;
  baseUrl?: string;
  source: 'vault' | 'env';
}

type Credential = Omit<ProviderSetCredentialRpcParams, 'provider'>;
type Credentials = Partial<Record<ProviderFamily, Credential>>;

const PROVIDERS: readonly ProviderFamily[] = ['openai-compat', 'anthropic', 'gemini'];
const DIALECT_KEYS: Partial<Record<ModelProfile['dialect'], string>> = {
  'deepseek-reasoning': 'DEEPSEEK_API_KEY',
  'qwen-compatible': 'DASHSCOPE_API_KEY',
  'glm-compatible': 'ZHIPU_API_KEY',
  'minimax-compatible': 'MINIMAX_API_KEY'
};

export function requireProvider(value: unknown): ProviderFamily {
  const provider = PROVIDERS.find((name) => name === value);
  if (!provider) {
    throw new OrchestratorValidationError('Unsupported provider family.');
  }
  return provider;
}

function validateCredential(value: unknown): Credential {
  if (
    !value || typeof value !== 'object' || !('apiKey' in value) ||
    typeof value.apiKey !== 'string' || !value.apiKey.trim() || /[\r\n]/.test(value.apiKey)
  ) {
    throw new OrchestratorValidationError('A non-empty API key is required.');
  }
  const apiKey = value.apiKey.trim();
  if (!('baseUrl' in value) || value.baseUrl === undefined) {
    return { apiKey };
  }
  const baseUrl = typeof value.baseUrl === 'string' ? value.baseUrl.trim() : '';
  // The URL is public status metadata. Never reflect embedded credentials in it.
  let url: URL | undefined;
  try {
    url = new URL(baseUrl);
  } catch {
    url = undefined;
  }
  if (!url || !/^https?:\/\//i.test(baseUrl) || url.username || url.password ||
      url.search || url.hash || baseUrl.includes(apiKey)) {
    throw new OrchestratorValidationError('Expected an HTTP(S) base URL without credentials, query or fragment.');
  }
  return { apiKey, baseUrl };
}

// Resolve existing ancestors even when a new vault directory has not been created yet.
function canonicalDirectory(directory: string): string {
  const target = path.resolve(directory);
  let current = target;
  while (true) {
    try {
      return path.resolve(realpathSync(current), path.relative(current, target));
    } catch (err) {
      const parent = path.dirname(current);
      if ((err as NodeJS.ErrnoException).code !== 'ENOENT' || parent === current) throw err;
      current = parent;
    }
  }
}

function loadCredentials(filePath: string): Credentials {
  let contents: string;
  try {
    contents = readFileSync(filePath, 'utf8');
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return {};
    throw err;
  }

  // JSON parser errors can contain excerpts of the secret. Fail closed without echoing them.
  try {
    const parsed: unknown = JSON.parse(contents);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw new Error();
    }
    const credentials: Credentials = {};
    for (const [provider, entry] of Object.entries(parsed)) {
      credentials[requireProvider(provider)] = validateCredential(entry);
    }
    return credentials;
  } catch {
    throw new OrchestratorValidationError('Invalid provider credentials file.');
  }
}

export class LocalProviderVault {
  private readonly filePath: string;
  private readonly env: NonNullable<LocalProviderVaultOptions['env']>;
  private credentials: Credentials;
  private pending: Promise<void> = Promise.resolve();

  constructor(options: LocalProviderVaultOptions) {
    if (!options.dataDir.trim()) {
      throw new OrchestratorValidationError('Provider vault requires a daemon data directory.');
    }
    this.filePath = path.resolve(options.dataDir, options.filePath ?? 'provider-credentials.json');
    this.env = options.env ?? process.env;
    this.credentials = loadCredentials(this.filePath);
  }

  /** Guard both project registration and credential writes for existing projects. */
  assertOutsideWorkspace(workspaceRoot: string): void {
    const directory = canonicalDirectory(path.dirname(this.filePath));
    const relative = path.relative(canonicalDirectory(workspaceRoot), directory);
    if (relative !== '..' && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative)) {
      throw new OrchestratorValidationError('Choose a workspace outside the provider vault location.');
    }
  }

  listStatuses(): ProviderCredentialStatus[] {
    return PROVIDERS.map((provider) => this.status(provider));
  }

  async setCredential(params: ProviderSetCredentialRpcParams): Promise<ProviderCredentialStatus> {
    const provider = requireProvider(params.provider);
    const credential = validateCredential(params);
    await this.update(provider, credential);
    return this.status(provider);
  }

  async clearCredential(provider: ProviderFamily): Promise<{ ok: true; provider: ProviderFamily }> {
    await this.update(requireProvider(provider), undefined);
    return { ok: true, provider };
  }

  resolveAuth(provider: ProviderFamily): ResolvedProviderAuth | undefined {
    return this.resolve(requireProvider(provider));
  }

  /**
   * Server-side internal credential resolver for outbound provider calls (e.g. `provider.fetchModels`).
   * Never expose the returned `apiKey` over JSON-RPC or event logs.
   */
  resolveRawCredential(
    provider: ProviderFamily
  ): { apiKey: string; baseUrl?: string; source: 'vault' | 'env' } | undefined {
    const verified = requireProvider(provider);
    const saved = this.credentials[verified];
    const apiKey = saved?.apiKey ?? this.envKey(verified);
    if (!apiKey) {
      return undefined;
    }
    return {
      apiKey,
      source: saved ? 'vault' : 'env',
      ...(saved?.baseUrl ? { baseUrl: saved.baseUrl } : {})
    };
  }

  resolveAuthForModel(model: ModelProfile): ResolvedProviderAuth | undefined {
    return this.resolve(requireProvider(model.provider), model.dialect);
  }

  private envKey(provider: ProviderFamily, dialect?: ModelProfile['dialect']): string | undefined {
    const env = this.env;
    if (provider === 'anthropic') return env.ANTHROPIC_API_KEY?.trim();
    if (provider === 'gemini') return env.GEMINI_API_KEY?.trim() || env.GOOGLE_API_KEY?.trim();

    // Only family-level lookups scan all dialects. Models retain the daemon's OpenAI fallback.
    const specific = dialect ? DIALECT_KEYS[dialect] : undefined;
    const names = dialect
      ? [...(specific ? [specific] : []), 'OPENAI_API_KEY']
      : ['OPENAI_API_KEY', ...Object.values(DIALECT_KEYS)];
    for (const name of names) {
      if (!name) continue;
      const key = env[name]?.trim();
      if (key) return key;
    }
    return env.FUGUE_API_KEY?.trim();
  }

  private status(provider: ProviderFamily): ProviderCredentialStatus {
    const saved = this.credentials[provider];
    const key = saved?.apiKey ?? this.envKey(provider);
    if (!key) return { provider, configured: false, source: 'none' };
    return {
      provider,
      configured: true,
      source: saved ? 'vault' : 'env',
      maskedHint: key.length <= 8 ? '***' : `${key.startsWith('sk-') ? 'sk-' : ''}***${key.slice(-4)}`,
      ...(saved?.baseUrl ? { baseUrl: saved.baseUrl } : {})
    };
  }

  private resolve(provider: ProviderFamily, dialect?: ModelProfile['dialect']): ResolvedProviderAuth | undefined {
    const saved = this.credentials[provider];
    const key = saved?.apiKey ?? this.envKey(provider, dialect);
    if (!key) return undefined;
    const headerName = provider === 'anthropic' ? 'x-api-key'
      : provider === 'gemini' ? 'x-goog-api-key' : 'Authorization';
    return {
      auth: new ApiKeyAuth(key, { headerName }),
      source: saved ? 'vault' : 'env',
      ...(saved?.baseUrl ? { baseUrl: saved.baseUrl } : {})
    };
  }

  private update(provider: ProviderFamily, credential: Credential | undefined): Promise<void> {
    // Serialize read/modify/write across concurrent RPCs, including recovery after a failed write.
    const write = this.pending.then(async () => {
      const next = { ...this.credentials };
      if (credential) next[provider] = credential;
      else delete next[provider];

      await mkdir(path.dirname(this.filePath), { recursive: true, mode: 0o700 });
      const temp = `${this.filePath}.${randomUUID()}.tmp`;
      try {
        await writeFile(temp, JSON.stringify(next), { mode: 0o600, flag: 'wx' });
        await chmod(temp, 0o600);
        await rename(temp, this.filePath);
        this.credentials = next;
        await chmod(this.filePath, 0o600);
      } finally {
        await rm(temp, { force: true });
      }
    });
    this.pending = write.catch(() => {});
    return write;
  }
}
