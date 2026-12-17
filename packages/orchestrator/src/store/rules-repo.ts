import { normalizeDirectoryScope } from '@fugue/tools';
import { asOptionalString, type DbConnection } from './db-connection.js';
import { DIRECTORY_SCOPE_RULE_PREFIX, type SqlRow } from './types.js';

export class RulesRepo {
  constructor(private readonly conn: DbConnection) {}

  getAgentSessionAllowRules(agentId: string): string[] {
    const row = this.conn
      .prepare('SELECT session_allow_rules_json FROM agents WHERE agent_id = ?')
      .get(agentId) as SqlRow | undefined;
    if (!row) {
      return [];
    }
    const raw = asOptionalString(row.session_allow_rules_json);
    if (!raw) {
      return [];
    }
    try {
      const parsed = JSON.parse(raw) as unknown;
      if (!Array.isArray(parsed)) {
        return [];
      }
      const unique = new Set<string>();
      for (const item of parsed) {
        if (typeof item === 'string') {
          const trimmed = item.trim();
          if (trimmed.length > 0) {
            unique.add(trimmed);
          }
        }
      }
      return [...unique];
    } catch {
      return [];
    }
  }

  saveAgentSessionAllowRules(agentId: string, rules: Iterable<string>): void {
    const unique = new Set<string>();
    for (const item of rules) {
      if (typeof item === 'string') {
        const trimmed = item.trim();
        if (trimmed.length > 0) {
          unique.add(trimmed);
        }
      }
    }
    this.conn
      .prepare('UPDATE agents SET session_allow_rules_json = ? WHERE agent_id = ?')
      .run(JSON.stringify([...unique]), agentId);
  }

  /**
   * Extracts all persisted `dir_scope:` directory grants for an agent as normalized canonical paths.
   */
  getAgentDirectoryGrants(agentId: string): string[] {
    const rules = this.getAgentSessionAllowRules(agentId);
    const grants = new Set<string>();
    for (const rule of rules) {
      if (!rule.startsWith(DIRECTORY_SCOPE_RULE_PREFIX)) {
        continue;
      }
      const rawDir = rule.slice(DIRECTORY_SCOPE_RULE_PREFIX.length).trim();
      if (rawDir.length === 0) {
        continue;
      }
      try {
        grants.add(normalizeDirectoryScope(rawDir));
      } catch {
        // Ignore malformed grant entries safely (fail closed).
      }
    }
    return [...grants];
  }

  /**
   * Normalizes `dirPath` via `normalizeDirectoryScope` and persists `dir_scope:<canonical>`
   * into `agents.session_allow_rules_json`. Returns the canonical directory path.
   */
  addAgentDirectoryGrant(agentId: string, dirPath: string, workspaceRoot?: string): string {
    const canonical = normalizeDirectoryScope(dirPath, workspaceRoot);
    const rule = `${DIRECTORY_SCOPE_RULE_PREFIX}${canonical}`;
    this.conn.withTransaction(() => {
      const existing = this.getAgentSessionAllowRules(agentId);
      if (!existing.includes(rule)) {
        existing.push(rule);
        this.saveAgentSessionAllowRules(agentId, existing);
      }
    });
    return canonical;
  }

  /**
   * Revokes a persisted directory grant matching `dirPath` (by canonical or lexical form)
   * from `agents.session_allow_rules_json`. Returns `true` if any rule was removed.
   */
  revokeAgentDirectoryGrant(agentId: string, dirPath: string, workspaceRoot?: string): boolean {
    const targets = new Set<string>();
    try {
      targets.add(normalizeDirectoryScope(dirPath, workspaceRoot, { resolveSymlinks: true }));
    } catch {
      // Fall through to lexical matching if symlink target disappeared.
    }
    try {
      targets.add(normalizeDirectoryScope(dirPath, workspaceRoot, { resolveSymlinks: false }));
    } catch {
      // Invalid input -> nothing to revoke.
    }
    if (targets.size === 0) {
      return false;
    }

    return this.conn.withTransaction(() => {
      const existing = this.getAgentSessionAllowRules(agentId);
      let removed = false;
      const kept: string[] = [];

      for (const rule of existing) {
        if (!rule.startsWith(DIRECTORY_SCOPE_RULE_PREFIX)) {
          kept.push(rule);
          continue;
        }
        const rawDir = rule.slice(DIRECTORY_SCOPE_RULE_PREFIX.length).trim();
        let matched = targets.has(rawDir);
        if (!matched && rawDir.length > 0) {
          try {
            if (targets.has(normalizeDirectoryScope(rawDir, workspaceRoot, { resolveSymlinks: true }))) {
              matched = true;
            }
          } catch {
            // Ignore normalization error and try lexical comparison below.
          }
        }
        if (!matched && rawDir.length > 0) {
          try {
            if (targets.has(normalizeDirectoryScope(rawDir, workspaceRoot, { resolveSymlinks: false }))) {
              matched = true;
            }
          } catch {
            // Ignore malformed entry.
          }
        }
        if (matched) {
          removed = true;
        } else {
          kept.push(rule);
        }
      }

      if (removed) {
        this.saveAgentSessionAllowRules(agentId, kept);
      }
      return removed;
    });
  }
}
