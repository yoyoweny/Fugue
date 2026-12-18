import type { AgentInstanceSummary, ProjectWorkspace } from '@fugue/protocol';

export const DEMO_BASE_TIME = Date.UTC(2026, 2, 15, 9, 30, 0);

export function createDemoProjects(): ProjectWorkspace[] {
  return [
    {
      projectId: 'proj-checkout-core',
      name: 'Checkout Engine v3',
      workspaceRoot: '/workspaces/checkout-engine',
      createdAt: DEMO_BASE_TIME - 86_400_000 * 12
    },
    {
      projectId: 'proj-telemetry-sdk',
      name: 'Edge Telemetry SDK',
      workspaceRoot: '/workspaces/edge-telemetry-sdk',
      createdAt: DEMO_BASE_TIME - 86_400_000 * 5
    }
  ];
}

export function createDemoAgents(): AgentInstanceSummary[] {
  // Project A: 10 agents (8 grouped into an intent-driven Ad-Hoc CollabGroup + 2 ungrouped standalone chats)
  // Project B: 3 isolated standalone agents
  return [
    {
      agentId: 'agent-lead-3',
      projectId: 'proj-checkout-core',
      displayName: 'Agent-3 · Checkout Lead',
      engineType: 'native',
      modelId: 'claude-sonnet-4-5',
      isolationMode: 'shared_tree',
      lifecycleState: 'WORKING',
      createdAt: DEMO_BASE_TIME - 7_200_000
    },
    {
      agentId: 'agent-design-4',
      projectId: 'proj-checkout-core',
      displayName: 'Agent-4 · UI Systems',
      engineType: 'native',
      modelId: 'gemini-2.5-pro',
      isolationMode: 'shared_tree',
      lifecycleState: 'WAITING',
      createdAt: DEMO_BASE_TIME - 7_100_000
    },
    {
      agentId: 'agent-fe-1',
      projectId: 'proj-checkout-core',
      displayName: 'Agent-1 · Payment Sheet FE',
      engineType: 'native',
      modelId: 'claude-sonnet-4-5',
      isolationMode: 'git_worktree',
      worktreePath: '/workspaces/checkout-engine/.worktrees/fe-1',
      worktreeBranch: 'ca/checkout/fe-1',
      lifecycleState: 'WORKING',
      createdAt: DEMO_BASE_TIME - 7_000_000
    },
    {
      agentId: 'agent-fe-2',
      projectId: 'proj-checkout-core',
      displayName: 'Agent-2 · Order Summary FE',
      engineType: 'bridge:opencode',
      modelId: 'gpt-4.1',
      isolationMode: 'git_worktree',
      worktreePath: '/workspaces/checkout-engine/.worktrees/fe-2',
      worktreeBranch: 'ca/checkout/fe-2',
      lifecycleState: 'AWAITING_APPROVAL',
      createdAt: DEMO_BASE_TIME - 6_900_000
    },
    {
      agentId: 'agent-be-5',
      projectId: 'proj-checkout-core',
      displayName: 'Agent-5 · Auth & Idempotency',
      engineType: 'native',
      modelId: 'deepseek-reasoner',
      isolationMode: 'git_worktree',
      worktreePath: '/workspaces/checkout-engine/.worktrees/be-auth',
      worktreeBranch: 'ca/checkout/be-auth',
      lifecycleState: 'WORKING',
      createdAt: DEMO_BASE_TIME - 6_800_000
    },
    {
      agentId: 'agent-be-6',
      projectId: 'proj-checkout-core',
      displayName: 'Agent-6 · Payment Intents',
      engineType: 'bridge:codex',
      modelId: 'o3',
      isolationMode: 'git_worktree',
      worktreePath: '/workspaces/checkout-engine/.worktrees/be-pay',
      worktreeBranch: 'ca/checkout/be-pay',
      lifecycleState: 'WAITING',
      createdAt: DEMO_BASE_TIME - 6_700_000
    },
    {
      agentId: 'agent-be-7',
      projectId: 'proj-checkout-core',
      displayName: 'Agent-7 · Ledger Journal',
      engineType: 'native',
      modelId: 'qwen3-coder-plus',
      isolationMode: 'git_worktree',
      worktreePath: '/workspaces/checkout-engine/.worktrees/be-ledger',
      worktreeBranch: 'ca/checkout/be-ledger',
      lifecycleState: 'WAITING',
      createdAt: DEMO_BASE_TIME - 6_600_000
    },
    {
      agentId: 'agent-be-8',
      projectId: 'proj-checkout-core',
      displayName: 'Agent-8 · Webhook Worker',
      engineType: 'native',
      modelId: 'local-qwen3-32b',
      isolationMode: 'shared_tree',
      lifecycleState: 'WAITING',
      createdAt: DEMO_BASE_TIME - 6_500_000
    },
    {
      agentId: 'agent-solo-9',
      projectId: 'proj-checkout-core',
      displayName: 'Agent-9 · Quick SQLite Q&A',
      engineType: 'native',
      modelId: 'deepseek-chat',
      isolationMode: 'shared_tree',
      lifecycleState: 'WAITING',
      createdAt: DEMO_BASE_TIME - 3_600_000
    },
    {
      agentId: 'agent-solo-10',
      projectId: 'proj-checkout-core',
      displayName: 'Agent-10 · Pricing Experiment',
      engineType: 'bridge:codex',
      modelId: 'gpt-4.1',
      isolationMode: 'shared_tree',
      lifecycleState: 'WAITING',
      createdAt: DEMO_BASE_TIME - 2_400_000
    },
    {
      agentId: 'agent-tel-1',
      projectId: 'proj-telemetry-sdk',
      displayName: 'SDK Core Architect',
      engineType: 'native',
      modelId: 'claude-sonnet-4-5',
      isolationMode: 'shared_tree',
      lifecycleState: 'WAITING',
      createdAt: DEMO_BASE_TIME - 5_400_000
    },
    {
      agentId: 'agent-tel-2',
      projectId: 'proj-telemetry-sdk',
      displayName: 'Ring Buffer Profiler',
      engineType: 'bridge:opencode',
      modelId: 'gpt-4.1',
      isolationMode: 'git_worktree',
      worktreePath: '/workspaces/edge-telemetry-sdk/.worktrees/profiler',
      worktreeBranch: 'ca/telemetry/profiler',
      lifecycleState: 'WAITING',
      createdAt: DEMO_BASE_TIME - 4_800_000
    },
    {
      agentId: 'agent-tel-3',
      projectId: 'proj-telemetry-sdk',
      displayName: 'Offline Queue Spec Chat',
      engineType: 'native',
      modelId: 'local-qwen3-32b',
      isolationMode: 'shared_tree',
      lifecycleState: 'WAITING',
      createdAt: DEMO_BASE_TIME - 4_200_000
    }
  ];
}
