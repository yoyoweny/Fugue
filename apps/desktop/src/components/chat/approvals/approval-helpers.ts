import type { AgentInstanceSummary, ProjectWorkspace } from '@fugue/protocol';
import type { Messages } from '../../../i18n';
import type { PendingToolApproval } from '../../../state/workbench-types';
import { resolveInteractionScopedKey } from '../../../state/store-helpers';
import { getStringArg } from '../timeline/formatters';

/**
 * Sort all pending tool approvals across the workspace for the sticky composer dock:
 * 1) Active agent's pending approvals come first so the current conversation stays primary.
 * 2) Background agents across all projects follow in FIFO (`requestedAt` ascending) order.
 */
export function sortPendingApprovalsForDock(
  approvals: readonly PendingToolApproval[],
  activeAgentId?: string | null
): PendingToolApproval[] {
  const pending = approvals.filter((item) => item.status === 'pending');
  if (pending.length <= 1) {
    return pending;
  }
  return [...pending].sort((a, b) => {
    const aIsActive = Boolean(activeAgentId && a.agentId === activeAgentId);
    const bIsActive = Boolean(activeAgentId && b.agentId === activeAgentId);
    if (aIsActive !== bIsActive) {
      return aIsActive ? -1 : 1;
    }
    if (a.requestedAt !== b.requestedAt) {
      return a.requestedAt - b.requestedAt;
    }
    return resolveInteractionScopedKey(a).localeCompare(resolveInteractionScopedKey(b));
  });
}

export interface DockedApprovalSelection {
  current: PendingToolApproval | null;
  index: number;
  total: number;
}

/**
 * Clamp the active queue pager index safely whenever pending approvals arrive or resolve.
 */
export function resolveDockedApprovalSelection(
  approvals: readonly PendingToolApproval[],
  requestedIndex: number
): DockedApprovalSelection {
  const total = approvals.length;
  if (total === 0) {
    return { current: null, index: 0, total: 0 };
  }
  const normalized = Number.isFinite(requestedIndex) ? Math.trunc(requestedIndex) : 0;
  const index = Math.max(0, Math.min(total - 1, normalized));
  return {
    current: approvals[index] ?? null,
    index,
    total
  };
}

export interface ApprovalRequesterMeta {
  isCrossAgent: boolean;
  agentName: string;
  projectName?: string;
}

/**
 * Resolve cross-agent attribution (agent display name + optional project name)
 * so background requests from other conversations/projects are unmistakably labeled.
 */
export function resolveApprovalRequesterMeta(
  approval: PendingToolApproval,
  activeAgent: AgentInstanceSummary | null,
  agents: readonly AgentInstanceSummary[],
  projects?: readonly ProjectWorkspace[]
): ApprovalRequesterMeta {
  const isCrossAgent = !activeAgent || approval.agentId !== activeAgent.agentId;
  const agent = agents.find((item) => item.agentId === approval.agentId);
  const agentName = agent?.displayName ?? approval.agentId;
  const isDifferentProject = !activeAgent || approval.projectId !== activeAgent.projectId;
  const projectName =
    isCrossAgent && isDifferentProject
      ? projects?.find((proj) => proj.projectId === approval.projectId)?.name
      : undefined;
  return {
    isCrossAgent,
    agentName,
    ...(projectName ? { projectName } : {})
  };
}

/**
 * Derives the directory scope for C07 anti-nag session directory allowlisting from tool args,
 * matching project workspace root, or explicit `defaultDirectoryScope`.
 */
export function deriveApprovalDirectoryScope(
  approval: PendingToolApproval,
  projects?: readonly ProjectWorkspace[],
  defaultDirectoryScope?: string
): string {
  if (approval.allowDirectoryScope?.trim()) {
    return approval.allowDirectoryScope.trim();
  }
  const cwd = getStringArg(approval.args, 'cwd');
  if (cwd) {
    return cwd;
  }
  const rawPath = getStringArg(approval.args, 'path') ?? getStringArg(approval.args, 'filePath');
  if (rawPath) {
    const normalized = rawPath.replace(/\\/g, '/').replace(/\/+$/, '');
    const lastSlash = normalized.lastIndexOf('/');
    if (lastSlash > 0) {
      return normalized.slice(0, lastSlash);
    }
    if (lastSlash === 0) {
      return '/';
    }
  }
  const matchedProject = projects?.find((proj) => proj.projectId === approval.projectId);
  if (matchedProject?.workspaceRoot?.trim()) {
    return matchedProject.workspaceRoot.trim();
  }
  if (defaultDirectoryScope?.trim()) {
    return defaultDirectoryScope.trim();
  }
  return '.';
}

export interface SummarizedApprovalCard {
  kind: 'shell' | 'file' | 'peer' | 'generic';
  title: string;
  command?: string;
  cwd?: string;
  filePath?: string;
  peerAction?: 'send' | 'read' | 'list';
  sourceProjectName?: string;
  targetProjectName?: string;
  targetAgentId?: string;
  targetAgentName?: string;
  targetEngineType?: string;
  peerMessage?: string;
}

function classifyPeerApprovalTool(toolName: string): 'send' | 'read' | 'list' | undefined {
  const normalized = toolName.trim().toLowerCase().replace(/^mcp__[^_]+__/, '');
  if (normalized === 'send_peer_message' || normalized === 'fugue_send_peer_message') {
    return 'send';
  }
  if (normalized === 'read_peer_context' || normalized === 'fugue_read_peer_context') {
    return 'read';
  }
  if (normalized === 'list_peer_agents' || normalized === 'fugue_list_peer_agents') {
    return 'list';
  }
  return undefined;
}

export function summarizeApprovalCard(
  toolName: string,
  args: Record<string, unknown>,
  m: Messages,
  locale?: 'en' | 'zh-CN'
): SummarizedApprovalCard {
  const peerAction = classifyPeerApprovalTool(toolName);
  if (peerAction) {
    const zh = locale ? locale === 'zh-CN' : m.approval.allowOnce === '允许一次';
    const title =
      peerAction === 'send'
        ? zh
          ? '跨项目协作委托'
          : 'Cross-Project Delegation'
        : peerAction === 'read'
          ? zh
            ? '读取跨项目同伴摘要'
            : 'Read Cross-Project Peer Context'
          : zh
            ? '查看跨项目同伴列表'
            : 'List Cross-Project Peers';
    const targetAgentId = getStringArg(args, 'targetAgentId') ?? getStringArg(args, 'agentId');
    const targetAgentName = getStringArg(args, 'targetAgentName') ?? targetAgentId;
    const sourceProjectName = getStringArg(args, 'sourceProjectName');
    const targetProjectName = getStringArg(args, 'targetProjectName');
    const targetEngineType = getStringArg(args, 'targetEngineType');
    const peerMessage =
      peerAction === 'send'
        ? (getStringArg(args, 'message') ?? getStringArg(args, 'prompt'))
        : undefined;
    return {
      kind: 'peer',
      title,
      peerAction,
      ...(sourceProjectName ? { sourceProjectName } : {}),
      ...(targetProjectName ? { targetProjectName } : {}),
      ...(targetAgentId ? { targetAgentId } : {}),
      ...(targetAgentName ? { targetAgentName } : {}),
      ...(targetEngineType ? { targetEngineType } : {}),
      ...(peerMessage ? { peerMessage } : {})
    };
  }

  const command = getStringArg(args, 'command');
  const cwd = getStringArg(args, 'cwd');
  const filePath = getStringArg(args, 'path') ?? getStringArg(args, 'filePath');

  if (toolName === 'run_shell' || command) {
    return { kind: 'shell', title: m.approval.runCommandTitle, command, cwd };
  }
  if (toolName === 'edit_file' || toolName.includes('edit')) {
    return { kind: 'file', title: m.approval.editFileTitle, filePath };
  }
  if (toolName === 'write_file' || toolName.includes('write')) {
    return { kind: 'file', title: m.approval.writeFileTitle, filePath };
  }
  return { kind: 'generic', title: m.approval.genericActionTitle(toolName), filePath };
}

export type ApprovalButtonAction = 'allow_once' | 'allow_session' | 'allow_directory' | 'decline';

export function invokeApprovalDecision(
  action: ApprovalButtonAction,
  params: {
    key: string;
    resolvedDirectoryScope: string;
    feedback?: string;
    onResolveApproval: (
      callIdOrScopedKey: string,
      approved: boolean,
      feedback?: string,
      rememberForSession?: boolean,
      allowDirectoryScope?: string
    ) => void;
  }
): void {
  if (action === 'allow_once') {
    params.onResolveApproval(params.key, true, undefined, false);
    return;
  }
  if (action === 'allow_session') {
    params.onResolveApproval(params.key, true, undefined, true);
    return;
  }
  if (action === 'allow_directory') {
    params.onResolveApproval(params.key, true, undefined, false, params.resolvedDirectoryScope);
    return;
  }
  params.onResolveApproval(params.key, false, params.feedback?.trim() || undefined, false);
}
