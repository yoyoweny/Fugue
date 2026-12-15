export type SwarmWorkerState = 'working' | 'waiting' | 'done' | 'stopped' | 'error';

export type SwarmWorkspaceMode = 'inherit' | 'worktree';

export interface SwarmWorkerStatus {
  agentId: string;
  name: string;
  roleDirective: string;
  modelId: string;
  state: SwarmWorkerState;
  workspaceMode: SwarmWorkspaceMode;
  tokensUsed: number;
  turnsCompleted: number;
  lastBoardSeq?: number;
}

export interface SwarmBoardEntry {
  seq: number;
  authorName: string;
  authorAgentId: string;
  content: string;
  mentions: string[];
  timestamp: number;
}

export interface SwarmSessionSnapshot {
  swarmId: string;
  groupId: string;
  projectId: string;
  coordinatorAgentId: string;
  title: string;
  goal: string;
  status: 'active' | 'completed' | 'stopped';
  maxWorkers: number;
  workers: SwarmWorkerStatus[];
  boardMessages: SwarmBoardEntry[];
  createdAt: number;
  updatedAt: number;
}
