import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import type { AccessClearanceTier, AgentEngineType } from '@fugue/protocol';

export const MCP_MEMORY_TOKEN_PREFIX = 'fmem_';
export const DEFAULT_MCP_MEMORY_TOKEN_TTL_MS = 4 * 60 * 60 * 1_000;
export const MAX_MCP_MEMORY_TOKEN_LIFETIME_MS = 24 * 60 * 60 * 1_000;
const MAX_ACTIVE_MCP_MEMORY_TOKENS = 256;
const MIN_TOKEN_TTL_MS = 1_000;

export interface McpMemoryTokenScope {
  readonly projectId: string;
  readonly agentId: string;
  readonly allowedClearanceTiers: readonly AccessClearanceTier[];
  readonly workspaceRoot: string;
  readonly engineType: AgentEngineType;
  /** When false, this token grants peer collaboration tools only (no cross-engine session memory). */
  readonly memoryAllowed?: boolean;
  readonly issuedAt: number;
  readonly expiresAt: number;
}

export interface IssueMcpMemoryTokenParams {
  projectId: string;
  agentId: string;
  allowedClearanceTiers: readonly AccessClearanceTier[];
  workspaceRoot: string;
  engineType: AgentEngineType;
  memoryAllowed?: boolean;
  ttlMs?: number;
  /** Default true: revokes any prior token for `(agentId, engineType)` before minting. */
  replaceForAgentEngine?: boolean;
}

export interface IssuedMcpMemoryToken {
  readonly token: string;
  readonly scope: McpMemoryTokenScope;
}

export interface McpMemoryTokenRegistryOptions {
  defaultTtlMs?: number;
  maxLifetimeMs?: number;
  maxActiveTokens?: number;
  now?: () => number;
}

interface StoredTokenEntry {
  readonly digestHex: string;
  readonly digest: Buffer;
  scope: McpMemoryTokenScope;
}

function sha256Digest(value: string): Buffer {
  return createHash('sha256').update(value, 'utf8').digest();
}

function cloneScope(scope: McpMemoryTokenScope): McpMemoryTokenScope {
  return {
    ...scope,
    allowedClearanceTiers: [...scope.allowedClearanceTiers]
  };
}

/**
 * Least-privilege per-session read-only token registry for the built-in loopback
 * `fugue-session-memory` MCP server.
 *
 * Security invariants:
 * - Mints 256-bit CSPRNG tokens strictly distinct from the master `daemonToken`.
 * - Stores ONLY SHA-256 digests in memory (raw tokens are returned once at mint time).
 * - Verifies via `timingSafeEqual` on fixed-length SHA-256 digests with bounded TTL.
 * - Supports immediate revocation by token, agent, `(agent, engine)`, project, engine, or all.
 */
export class McpMemoryTokenRegistry {
  private readonly entries = new Map<string, StoredTokenEntry>();
  private readonly defaultTtlMs: number;
  private readonly maxLifetimeMs: number;
  private readonly maxActiveTokens: number;
  private readonly nowFn: () => number;

  constructor(options: McpMemoryTokenRegistryOptions = {}) {
    this.nowFn = options.now ?? Date.now;
    const rawTtl = options.defaultTtlMs ?? DEFAULT_MCP_MEMORY_TOKEN_TTL_MS;
    this.defaultTtlMs =
      Number.isFinite(rawTtl) && rawTtl >= MIN_TOKEN_TTL_MS
        ? Math.floor(rawTtl)
        : DEFAULT_MCP_MEMORY_TOKEN_TTL_MS;
    const rawMaxLife = options.maxLifetimeMs ?? MAX_MCP_MEMORY_TOKEN_LIFETIME_MS;
    this.maxLifetimeMs = Math.max(
      this.defaultTtlMs,
      Number.isFinite(rawMaxLife) && rawMaxLife >= MIN_TOKEN_TTL_MS
        ? Math.floor(rawMaxLife)
        : MAX_MCP_MEMORY_TOKEN_LIFETIME_MS
    );
    const rawCap = options.maxActiveTokens ?? MAX_ACTIVE_MCP_MEMORY_TOKENS;
    this.maxActiveTokens =
      Number.isFinite(rawCap) && rawCap >= 1 ? Math.floor(rawCap) : MAX_ACTIVE_MCP_MEMORY_TOKENS;
  }

  private pruneExpired(now = this.nowFn()): number {
    let removed = 0;
    for (const [key, entry] of this.entries.entries()) {
      if (now >= entry.scope.expiresAt) {
        this.entries.delete(key);
        removed += 1;
      }
    }
    return removed;
  }

  issue(params: IssueMcpMemoryTokenParams): IssuedMcpMemoryToken {
    const now = this.nowFn();
    this.pruneExpired(now);

    if (params.replaceForAgentEngine !== false) {
      this.revokeForAgent(params.agentId, params.engineType);
    }

    while (this.entries.size >= this.maxActiveTokens) {
      const oldestKey = this.entries.keys().next().value;
      if (oldestKey === undefined) break;
      this.entries.delete(oldestKey);
    }

    const rawTtl = params.ttlMs ?? this.defaultTtlMs;
    const effectiveTtl =
      Number.isFinite(rawTtl) && rawTtl >= MIN_TOKEN_TTL_MS
        ? Math.min(Math.floor(rawTtl), this.maxLifetimeMs)
        : this.defaultTtlMs;

    const rawToken = `${MCP_MEMORY_TOKEN_PREFIX}${randomBytes(32).toString('hex')}`;
    const digest = sha256Digest(rawToken);
    const digestHex = digest.toString('hex');
    const dedupedTiers = [...new Set(params.allowedClearanceTiers)];

    const scope: McpMemoryTokenScope = {
      projectId: params.projectId,
      agentId: params.agentId,
      allowedClearanceTiers: dedupedTiers,
      workspaceRoot: params.workspaceRoot,
      engineType: params.engineType,
      ...(params.memoryAllowed !== undefined ? { memoryAllowed: params.memoryAllowed } : {}),
      issuedAt: now,
      expiresAt: now + effectiveTtl
    };

    this.entries.set(digestHex, { digestHex, digest, scope });
    return { token: rawToken, scope: cloneScope(scope) };
  }

  verify(rawToken: string | undefined): McpMemoryTokenScope | undefined {
    if (typeof rawToken !== 'string' || rawToken.length === 0 || rawToken.length > 512) {
      return undefined;
    }
    const candidateDigest = sha256Digest(rawToken);
    const candidateHex = candidateDigest.toString('hex');
    const entry = this.entries.get(candidateHex);
    if (!entry) {
      // Constant-time dummy compare to avoid short-circuit timing discrepancy on misses.
      timingSafeEqual(candidateDigest, candidateDigest);
      return undefined;
    }
    if (!timingSafeEqual(entry.digest, candidateDigest)) {
      return undefined;
    }
    const now = this.nowFn();
    if (now >= entry.scope.expiresAt) {
      this.entries.delete(candidateHex);
      return undefined;
    }
    return cloneScope(entry.scope);
  }

  touchForAgentEngine(agentId: string, engineType: AgentEngineType): boolean {
    const now = this.nowFn();
    let touched = false;
    for (const [key, entry] of this.entries.entries()) {
      if (entry.scope.agentId !== agentId || entry.scope.engineType !== engineType) {
        continue;
      }
      if (now >= entry.scope.expiresAt) {
        this.entries.delete(key);
        continue;
      }
      const nextExpiry = Math.min(
        entry.scope.issuedAt + this.maxLifetimeMs,
        Math.max(entry.scope.expiresAt, now + this.defaultTtlMs)
      );
      entry.scope = { ...entry.scope, expiresAt: nextExpiry };
      touched = true;
    }
    return touched;
  }

  revokeToken(rawToken: string | undefined): boolean {
    if (typeof rawToken !== 'string' || rawToken.length === 0) {
      return false;
    }
    const digestHex = sha256Digest(rawToken).toString('hex');
    return this.entries.delete(digestHex);
  }

  revokeForAgent(agentId: string, engineType?: AgentEngineType): number {
    let removed = 0;
    for (const [key, entry] of this.entries.entries()) {
      if (
        entry.scope.agentId === agentId &&
        (engineType === undefined || entry.scope.engineType === engineType)
      ) {
        this.entries.delete(key);
        removed += 1;
      }
    }
    return removed;
  }

  revokeForProject(projectId: string): number {
    let removed = 0;
    for (const [key, entry] of this.entries.entries()) {
      if (entry.scope.projectId === projectId) {
        this.entries.delete(key);
        removed += 1;
      }
    }
    return removed;
  }

  revokeForEngine(engineType: AgentEngineType): number {
    let removed = 0;
    for (const [key, entry] of this.entries.entries()) {
      if (entry.scope.engineType === engineType) {
        this.entries.delete(key);
        removed += 1;
      }
    }
    return removed;
  }

  revokeAll(): number {
    const count = this.entries.size;
    this.entries.clear();
    return count;
  }

  activeCount(): number {
    this.pruneExpired();
    return this.entries.size;
  }
}
