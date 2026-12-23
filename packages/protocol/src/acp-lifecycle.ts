import type { AcpAgentDescriptor } from './acp.js';
import type { AcpPresetId } from './collaboration.js';

export type AcpAgentInstallState =
  | 'not_installed'
  | 'installed_managed'
  | 'installed_external'
  | 'installing'
  | 'updating'
  | 'uninstalling';

export type AcpRegistryMirrorId = 'official' | 'npmmirror';

export type AcpAgentLifecyclePhase =
  | 'bootstrapping_runtime'
  | 'downloading'
  | 'installing'
  | 'verifying'
  | 'stopping'
  | 'cleaning'
  | 'done'
  | 'cancelled'
  | 'failed';

export interface AcpAgentInstallProgress {
  agentId: string;
  operation: 'install' | 'update' | 'uninstall';
  phase: AcpAgentLifecyclePhase;
  percent?: number;
  message?: string;
  logTail?: string[];
  error?: string;
  updatedAt: number;
}

export type AcpAgentInstallSource =
  | {
      kind: 'npm';
      packages: string[];
      primaryPackage: string;
      binName: string;
      acpPackage?: string;
      acpBinName?: string;
    }
  | {
      kind: 'github_release';
      repo: string;
      binName: string;
      assets?: Partial<
        Record<
          'darwin-arm64' | 'darwin-x64' | 'win32-x64' | 'linux-x64',
          { pattern: string; sha256?: string }
        >
      >;
    }
  | {
      kind: 'external_only';
      docsUrl?: string;
    };

export type AcpOfficialConfigRelPaths =
  | string[]
  | {
      posix?: string[];
      win32?: string[];
    };

export interface AcpRemoteManifestEntry {
  id: AcpPresetId;
  displayName: string;
  description?: string;
  command?: string;
  args?: string[];
  fallbackLaunchers?: Array<{ command: string; args: string[] }>;
  minCompatibleVersion?: string;
  installSource: AcpAgentInstallSource;
  /** Relative paths under `$HOME` (or `%USERPROFILE%`) holding official CLI config/auth caches. */
  officialConfigRelPaths?: AcpOfficialConfigRelPaths;
  authHint?: string;
  minNodeVersion?: string;
}

export interface AcpRemoteManifest {
  schemaVersion: 1;
  updatedAt: string;
  entries: AcpRemoteManifestEntry[];
}

export interface AcpInstallAgentRpcParams {
  id: string;
  registryMirror?: AcpRegistryMirrorId;
  /** Defaults to true: auto-enables and probes the agent immediately after managed install succeeds. */
  enableOnComplete?: boolean;
}

export interface AcpInstallAgentRpcResult {
  agent: AcpAgentDescriptor;
  installedVersion?: string;
}

export interface AcpUpdateAgentRpcParams {
  id: string;
  registryMirror?: AcpRegistryMirrorId;
}

export interface AcpUpdateAgentRpcResult {
  agent: AcpAgentDescriptor;
  previousVersion?: string;
  installedVersion?: string;
}

export interface AcpUninstallAgentRpcParams {
  id: string;
  /** Defaults to true: also removes validated official CLI config/auth directories so uninstall leaves zero residue. */
  purgeOfficialConfig?: boolean;
}

export interface AcpUninstallAgentRpcResult {
  ok: boolean;
  agent: AcpAgentDescriptor;
  removedPaths: string[];
  freedBytes: number;
}

export interface AcpCancelAgentTaskRpcParams {
  id: string;
}

export interface AcpCancelAgentTaskRpcResult {
  ok: boolean;
  id: string;
  cancelled: boolean;
}

export interface AcpCheckAgentUpdatesRpcParams {
  ids?: string[];
  forceRefresh?: boolean;
}

export interface AcpCheckAgentUpdatesRpcResult {
  agents: AcpAgentDescriptor[];
  checkedAt: number;
  registryMirror: AcpRegistryMirrorId;
}

export interface AcpSetRegistryMirrorRpcParams {
  mirror: AcpRegistryMirrorId;
}

export interface AcpSetRegistryMirrorRpcResult {
  mirror: AcpRegistryMirrorId;
}
