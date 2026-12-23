import path from 'node:path';
import {
  discoverAcpBinary,
  getAcpPresetSpec,
  type AcpLauncherCommand
} from '@fugue/bridges';
import type { StoredAcpAgentConfig } from '../runtime-config.js';
import {
  getManagedAgentDir,
  readManagedAgentReceipt,
  resolveManagedBinPath,
  resolveManagedJsEntrypoint
} from './managed-detection.js';
import { ensurePortableNodeShimDir, prependPathEnv } from './runtime-bootstrap.js';

export interface ManagedAcpLaunchResolution {
  isManaged: true;
  command: string;
  commandPrefixArgs?: string[];
  preserveElectronRunAsNode?: boolean;
  args: string[];
  env: Record<string, string>;
  fallbackLaunchers?: AcpLauncherCommand[];
  probeCommand: string;
  probeVersionArgs?: string[];
}

function toStringRecord(env: NodeJS.ProcessEnv): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(env)) {
    if (typeof v === 'string') out[k] = v;
  }
  return out;
}

/**
 * Resolves managed binary, portable Node shim, and managed sibling ACP bridge (e.g. managed
 * `claude-code-acp`) when `cfg` is installed under `<dataDir>/managed-agents/<id>`.
 */
export function resolveManagedAcpLaunch(
  cfg: StoredAcpAgentConfig,
  options: {
    dataDir: string;
    env?: NodeJS.ProcessEnv;
    platform?: NodeJS.Platform;
    execPath?: string;
    forceManagedRuntime?: boolean;
  }
): ManagedAcpLaunchResolution | undefined {
  const preset = cfg.presetId !== 'custom' ? getAcpPresetSpec(cfg.presetId) : undefined;
  if (preset && cfg.command !== preset.command) {
    return undefined;
  }
  const receipt = readManagedAgentReceipt(options.dataDir, cfg.id);
  if (!receipt) return undefined;

  const platform = options.platform ?? process.platform;
  const execPath = options.execPath ?? process.execPath;
  const baseEnv = { ...(options.env ?? process.env), ...(cfg.env ?? {}) };
  const managedDir = getManagedAgentDir(options.dataDir, cfg.id);
  const managedBinDir = path.join(managedDir, 'node_modules', '.bin');
  const binPath = resolveManagedBinPath(managedDir, receipt.binName, platform);
  const jsEntry = resolveManagedJsEntrypoint(managedDir, receipt.primaryPackage, receipt.binName);
  if (!binPath && !jsEntry) return undefined;

  const systemNode = options.forceManagedRuntime
    ? undefined
    : discoverAcpBinary('node', { env: baseEnv, platform });
  let launchEnv = prependPathEnv(baseEnv, managedBinDir, platform);
  let needsElectronNode = false;
  if (!systemNode) {
    const shimDir = ensurePortableNodeShimDir(options.dataDir, { execPath, platform });
    launchEnv = prependPathEnv(launchEnv, shimDir, platform);
    needsElectronNode = true;
  }

  const useDirectJs = Boolean(jsEntry && (!binPath || needsElectronNode));
  const command = useDirectJs ? execPath : (binPath ?? execPath);
  const commandPrefixArgs = useDirectJs && jsEntry ? [jsEntry] : undefined;
  const args = [...cfg.args];
  if (useDirectJs) {
    launchEnv = { ...launchEnv, ELECTRON_RUN_AS_NODE: '1' };
  }

  const fallbackLaunchers: AcpLauncherCommand[] = [];
  if (receipt.acpBinName) {
    const acpBin = resolveManagedBinPath(managedDir, receipt.acpBinName, platform);
    const acpJs = receipt.acpPackage
      ? resolveManagedJsEntrypoint(managedDir, receipt.acpPackage, receipt.acpBinName)
      : undefined;
    if (acpJs && (!acpBin || needsElectronNode)) {
      fallbackLaunchers.push({
        command: execPath,
        commandPrefixArgs: [acpJs],
        args: [],
        preserveElectronRunAsNode: true
      });
      launchEnv = { ...launchEnv, ELECTRON_RUN_AS_NODE: '1' };
    } else if (acpBin) {
      fallbackLaunchers.push({ command: acpBin, args: [] });
    }
  }
  if (preset?.fallbackLaunchers) {
    fallbackLaunchers.push(...preset.fallbackLaunchers);
  }

  return {
    isManaged: true,
    command,
    ...(commandPrefixArgs ? { commandPrefixArgs } : {}),
    ...(useDirectJs ? { preserveElectronRunAsNode: true } : {}),
    args,
    env: toStringRecord(launchEnv),
    ...(fallbackLaunchers.length > 0 ? { fallbackLaunchers } : {}),
    probeCommand: useDirectJs ? execPath : (binPath ?? execPath),
    ...(useDirectJs && jsEntry ? { probeVersionArgs: [jsEntry, '--version'] } : {})
  };
}
