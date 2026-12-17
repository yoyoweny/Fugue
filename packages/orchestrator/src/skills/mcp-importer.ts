import * as path from 'node:path';
import type {
  ExternalSkillImportSource,
  ImportedExternalItem,
  McpUpsertServerRpcParams
} from '@fugue/protocol';
import { sanitizeMcpServerConfigInput } from '../runtime-config.js';
import { isRecord, readFileIfUnderLimit } from './markdown-parser.js';
import { MAX_MCP_CONFIG_BYTES } from './types.js';

export async function importExternalMcpJsonFile(params: {
  source: ExternalSkillImportSource;
  filePath: string;
  onImportMcpServer?: (
    server: McpUpsertServerRpcParams
  ) => Promise<{ imported: boolean; detail?: string }>;
  items: ImportedExternalItem[];
  warnings: string[];
}): Promise<{ importedMcpServers: number; skippedCount: number }> {
  if (!params.onImportMcpServer) {
    return { importedMcpServers: 0, skippedCount: 0 };
  }
  const raw = await readFileIfUnderLimit(params.filePath, MAX_MCP_CONFIG_BYTES);
  if (raw === null) {
    return { importedMcpServers: 0, skippedCount: 0 };
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    params.warnings.push(`Skipped malformed JSON in ${path.basename(params.filePath)} (${params.source}).`);
    return { importedMcpServers: 0, skippedCount: 0 };
  }
  if (!isRecord(parsed) || !isRecord(parsed.mcpServers)) {
    return { importedMcpServers: 0, skippedCount: 0 };
  }

  let importedMcpServers = 0;
  let skippedCount = 0;

  for (const [serverKey, entry] of Object.entries(parsed.mcpServers)) {
    if (!isRecord(entry)) continue;
    const rawUrl =
      typeof entry.url === 'string'
        ? entry.url
        : typeof entry.serverUrl === 'string'
          ? entry.serverUrl
          : undefined;
    const rawCommand = typeof entry.command === 'string' ? entry.command : undefined;
    if (!rawUrl && !rawCommand) {
      continue;
    }
    const transport = rawUrl ? 'http' : 'stdio';
    const rawArgs = Array.isArray(entry.args)
      ? entry.args.filter((a): a is string => typeof a === 'string')
      : undefined;
    const rawHeaders: Record<string, string> = {};
    if (isRecord(entry.headers)) {
      for (const [hk, hv] of Object.entries(entry.headers)) {
        if (typeof hv === 'string') {
          rawHeaders[hk] = hv;
        }
      }
    }
    try {
      const candidate: McpUpsertServerRpcParams = {
        name: serverKey,
        transport,
        // Imported disabled by default so untrusted external binaries never auto-spawn unprompted.
        enabled: false,
        ...(rawCommand !== undefined ? { command: rawCommand } : {}),
        ...(rawArgs !== undefined ? { args: rawArgs } : {}),
        ...(rawUrl !== undefined ? { url: rawUrl } : {}),
        ...(Object.keys(rawHeaders).length > 0 ? { headers: rawHeaders } : {})
      };
      // Validate safety before passing to runtime settings
      sanitizeMcpServerConfigInput(candidate);
      const outcome = await params.onImportMcpServer(candidate);
      if (outcome.imported) {
        importedMcpServers += 1;
        params.items.push({
          source: params.source,
          kind: 'mcp',
          name: serverKey,
          status: 'imported',
          ...(outcome.detail !== undefined ? { detail: outcome.detail } : {})
        });
      } else {
        skippedCount += 1;
        params.items.push({
          source: params.source,
          kind: 'mcp',
          name: serverKey,
          status: 'skipped',
          ...(outcome.detail !== undefined ? { detail: outcome.detail } : {})
        });
      }
    } catch (err) {
      params.items.push({
        source: params.source,
        kind: 'mcp',
        name: serverKey,
        status: 'error',
        detail: err instanceof Error ? err.message : String(err)
      });
    }
  }

  return { importedMcpServers, skippedCount };
}
