import type { ApprovalHandler } from '@fugue/core';
import type { PostToolVerificationHook } from '@fugue/protocol';
import type { FetchLike } from '@fugue/providers';

export interface CliArgs {
  workspace: string;
  prompt?: string;
  mock: boolean;
  modelId?: string;
  baseUrl?: string;
  apiKeyEnv?: string;
  sweetSpot?: number;
  traceDir?: string;
  compactFocus?: string;
  autoApprove: boolean;
  help: boolean;
}

export interface CliIo {
  stdout: (chunk: string) => void;
  stderr: (chunk: string) => void;
}

export interface RunCliOptions extends Partial<CliIo> {
  env?: Readonly<Record<string, string | undefined>>;
  fetchImpl?: FetchLike;
  approvalHandler?: ApprovalHandler;
  verificationHooks?: PostToolVerificationHook[];
  projectId?: string;
  agentId?: string;
  runId?: string;
}

export class CliUsageError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'CliUsageError';
  }
}
