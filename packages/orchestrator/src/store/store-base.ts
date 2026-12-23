import type {
  AgentInstanceSummary,
  AgentLifecycleState,
  AgentPlanSnapshot,
  AgentUpdateConfigRpcParams,
  BlackboardTask,
  BoardMessage,
  CollabGroup,
  CollabGroupMember,
  ProjectWorkspace,
  SwarmSessionSnapshot,
  SwarmWorkerStatus,
  WorkspaceIsolationMode
} from '@fugue/protocol';
import { AgentsRepo } from './agents-repo.js';
import { BoardRepo } from './board-repo.js';
import { CheckpointsRepo } from './checkpoints-repo.js';
import { CollabRepo } from './collab-repo.js';
import { DbConnection } from './db-connection.js';
import { EngineHandlesRepo } from './engine-handles-repo.js';
import { EventsRepo } from './events-repo.js';
import { MessagesRepo } from './messages-repo.js';
import { applySchemaAndMigrations } from './migrations.js';
import { ProjectsRepo } from './projects-repo.js';
import { RulesRepo } from './rules-repo.js';
import { SwarmRepo } from './swarm-repo.js';
import type {
  AgentActiveGroupMembership,
  InterruptedAgentClaim,
  StoredMessageCheckpoint,
  StoredSessionEngineHandle,
  TaskUpdatePatch,
  UpsertSessionEngineHandleInput
} from './types.js';

/**
 * Base persistence facade owning the SQLite WAL connection and domain repositories
 * for projects, agents, rules/directory grants, collaboration groups, blackboard tasks,
 * board messages, swarm sessions, checkpoints, and execution plans.
 */
export class OrchestratorStoreBase {
  protected readonly conn: DbConnection;
  protected readonly eventsRepo: EventsRepo;
  protected readonly projectsRepo: ProjectsRepo;
  protected readonly agentsRepo: AgentsRepo;
  protected readonly rulesRepo: RulesRepo;
  protected readonly collabRepo: CollabRepo;
  protected readonly boardRepo: BoardRepo;
  protected readonly swarmRepo: SwarmRepo;
  protected readonly checkpointsRepo: CheckpointsRepo;
  protected readonly messagesRepo: MessagesRepo;
  protected readonly engineHandlesRepo: EngineHandlesRepo;

  constructor(dbPath: string) {
    this.conn = new DbConnection(dbPath);
    applySchemaAndMigrations(this.conn);

    this.eventsRepo = new EventsRepo(this.conn);
    this.projectsRepo = new ProjectsRepo(this.conn, (projectId) =>
      this.eventsRepo.getLiveSeq(projectId)
    );
    this.agentsRepo = new AgentsRepo(this.conn);
    this.rulesRepo = new RulesRepo(this.conn);
    this.collabRepo = new CollabRepo(this.conn);
    this.boardRepo = new BoardRepo(this.conn);
    this.swarmRepo = new SwarmRepo(this.conn);
    this.checkpointsRepo = new CheckpointsRepo(this.conn);
    this.messagesRepo = new MessagesRepo(this.conn);
    this.engineHandlesRepo = new EngineHandlesRepo(this.conn);
  }

  // Projects
  insertProject(project: ProjectWorkspace): ProjectWorkspace {
    return this.projectsRepo.insertProject(project);
  }

  updateProjectName(projectId: string, name: string): ProjectWorkspace | undefined {
    return this.projectsRepo.updateProjectName(projectId, name);
  }

  getProject(projectId: string): ProjectWorkspace | undefined {
    return this.projectsRepo.getProject(projectId);
  }

  getProjectByWorkspaceRoot(workspaceRoot: string): ProjectWorkspace | undefined {
    return this.projectsRepo.getProjectByWorkspaceRoot(workspaceRoot);
  }

  listProjects(): ProjectWorkspace[] {
    return this.projectsRepo.listProjects();
  }

  deleteProject(projectId: string): boolean {
    const projectAgents = this.agentsRepo.listProjectAgents(projectId);
    const deleted = this.projectsRepo.deleteProject(projectId);
    this.eventsRepo.clearProjectCache(projectId);
    for (const agent of projectAgents) {
      this.messagesRepo.clearAgentCache(agent.agentId);
    }
    return deleted;
  }

  // Agents
  insertAgent(agent: AgentInstanceSummary): AgentInstanceSummary {
    return this.agentsRepo.insertAgent(agent);
  }

  getAgent(agentId: string): AgentInstanceSummary | undefined {
    return this.agentsRepo.getAgent(agentId);
  }

  listProjectAgents(projectId: string): AgentInstanceSummary[] {
    return this.agentsRepo.listProjectAgents(projectId);
  }

  resetStaleAgentStates(): number {
    return this.agentsRepo.resetStaleAgentStates();
  }

  claimInterruptedAgents(): InterruptedAgentClaim[] {
    return this.agentsRepo.claimInterruptedAgents();
  }

  updateAgentLifecycleState(
    agentId: string,
    lifecycleState: AgentLifecycleState
  ): AgentInstanceSummary | undefined {
    return this.agentsRepo.updateAgentLifecycleState(agentId, lifecycleState);
  }

  updateAgentWorktree(
    agentId: string,
    params: {
      isolationMode: WorkspaceIsolationMode;
      worktreePath?: string | null;
      worktreeBranch?: string | null;
    }
  ): AgentInstanceSummary | undefined {
    return this.agentsRepo.updateAgentWorktree(agentId, params);
  }

  updateAgentConfig(
    params: AgentUpdateConfigRpcParams,
    now = Date.now()
  ): AgentInstanceSummary | undefined {
    return this.agentsRepo.updateAgentConfig(params, now);
  }

  deleteAgent(agentId: string): boolean {
    const deleted = this.agentsRepo.deleteAgent(agentId);
    if (deleted) {
      this.messagesRepo.clearAgentCache(agentId);
    }
    return deleted;
  }

  // Session Allow Rules & Persistent Directory Grants
  getAgentSessionAllowRules(agentId: string): string[] {
    return this.rulesRepo.getAgentSessionAllowRules(agentId);
  }

  saveAgentSessionAllowRules(agentId: string, rules: Iterable<string>): void {
    this.rulesRepo.saveAgentSessionAllowRules(agentId, rules);
  }

  getAgentDirectoryGrants(agentId: string): string[] {
    return this.rulesRepo.getAgentDirectoryGrants(agentId);
  }

  addAgentDirectoryGrant(agentId: string, dirPath: string, workspaceRoot?: string): string {
    return this.rulesRepo.addAgentDirectoryGrant(agentId, dirPath, workspaceRoot);
  }

  revokeAgentDirectoryGrant(agentId: string, dirPath: string, workspaceRoot?: string): boolean {
    return this.rulesRepo.revokeAgentDirectoryGrant(agentId, dirPath, workspaceRoot);
  }

  // Collab Groups & Members
  insertCollabGroup(group: CollabGroup): CollabGroup {
    return this.collabRepo.insertCollabGroup(group);
  }

  updateCollabGroup(params: {
    groupId: string;
    name: string;
    sharedGoal: string;
    leadAgentId?: string | null;
    status: 'active' | 'archived';
  }): CollabGroup | undefined {
    return this.collabRepo.updateCollabGroup(params);
  }

  getCollabGroup(groupId: string): CollabGroup | undefined {
    return this.collabRepo.getCollabGroup(groupId);
  }

  getCollabGroupByName(projectId: string, name: string): CollabGroup | undefined {
    return this.collabRepo.getCollabGroupByName(projectId, name);
  }

  listProjectCollabGroups(projectId: string, status?: 'active' | 'archived'): CollabGroup[] {
    return this.collabRepo.listProjectCollabGroups(projectId, status);
  }

  listActiveCollabGroups(projectId?: string): CollabGroup[] {
    return this.collabRepo.listActiveCollabGroups(projectId);
  }

  replaceCollabGroupMembers(groupId: string, members: CollabGroupMember[]): CollabGroupMember[] {
    return this.collabRepo.replaceCollabGroupMembers(groupId, members);
  }

  listCollabGroupMembers(groupId: string): CollabGroupMember[] {
    return this.collabRepo.listCollabGroupMembers(groupId);
  }

  getCollabGroupMember(groupId: string, agentId: string): CollabGroupMember | undefined {
    return this.collabRepo.getCollabGroupMember(groupId, agentId);
  }

  listActiveMembershipsForAgent(agentId: string): AgentActiveGroupMembership[] {
    return this.collabRepo.listActiveMembershipsForAgent(agentId);
  }

  // Blackboard Tasks, Board Messages & Cursors
  insertTask(task: BlackboardTask): BlackboardTask {
    return this.boardRepo.insertTask(task);
  }

  getTask(taskId: string): BlackboardTask | undefined {
    return this.boardRepo.getTask(taskId);
  }

  listGroupTasks(groupId: string): BlackboardTask[] {
    return this.boardRepo.listGroupTasks(groupId);
  }

  updateTask(taskId: string, patch: TaskUpdatePatch): BlackboardTask | undefined {
    return this.boardRepo.updateTask(taskId, patch);
  }

  insertBoardMessage(params: {
    groupId: string;
    authorAgentId?: string;
    mentions: string[];
    relatedTaskId?: string;
    content: string;
    createdAt: number;
  }): BoardMessage {
    return this.boardRepo.insertBoardMessage(params);
  }

  listBoardMessages(groupId: string, opts?: { afterSeq?: number; limit?: number }): BoardMessage[] {
    return this.boardRepo.listBoardMessages(groupId, opts);
  }

  listGroupBoardMessages(
    groupId: string,
    options?: { afterSeq?: number; limit?: number }
  ): BoardMessage[] {
    return this.boardRepo.listGroupBoardMessages(groupId, options);
  }

  getAgentBoardCursor(groupId: string, agentId: string): number {
    return this.boardRepo.getAgentBoardCursor(groupId, agentId);
  }

  setAgentBoardCursor(groupId: string, agentId: string, lastReadMsgSeq: number): void {
    this.boardRepo.setAgentBoardCursor(groupId, agentId, lastReadMsgSeq);
  }

  readUnreadBoardMessages(groupId: string, agentId: string, advanceCursor = true): BoardMessage[] {
    return this.boardRepo.readUnreadBoardMessages(groupId, agentId, advanceCursor);
  }

  // Persistent Swarm Sessions & Workers
  upsertSwarmSession(snapshot: SwarmSessionSnapshot): void {
    this.swarmRepo.upsertSwarmSession(snapshot);
  }

  listSwarmWorkers(swarmId: string): SwarmWorkerStatus[] {
    return this.swarmRepo.listSwarmWorkers(swarmId);
  }

  getSwarmSession(swarmId: string): SwarmSessionSnapshot | undefined {
    return this.swarmRepo.getSwarmSession(swarmId);
  }

  listSwarmSessions(): SwarmSessionSnapshot[] {
    return this.swarmRepo.listSwarmSessions();
  }

  listProjectSwarmSessions(projectId: string): SwarmSessionSnapshot[] {
    return this.swarmRepo.listProjectSwarmSessions(projectId);
  }

  findSwarmSessionByAgentId(agentId: string): SwarmSessionSnapshot | undefined {
    return this.swarmRepo.findSwarmSessionByAgentId(agentId);
  }

  deleteSwarmSession(swarmId: string): boolean {
    return this.swarmRepo.deleteSwarmSession(swarmId);
  }

  // Checkpoints & Agent Plans
  upsertMessageCheckpoint(cp: StoredMessageCheckpoint): void {
    this.checkpointsRepo.upsertMessageCheckpoint(cp);
  }

  getMessageCheckpoint(agentId: string, messageId: string): StoredMessageCheckpoint | undefined {
    return this.checkpointsRepo.getMessageCheckpoint(agentId, messageId);
  }

  listAgentCheckpointMessageIds(agentId: string): Set<string> {
    return this.checkpointsRepo.listAgentCheckpointMessageIds(agentId);
  }

  deleteAgentCheckpointsForMessages(agentId: string, messageIds: readonly string[]): void {
    this.checkpointsRepo.deleteAgentCheckpointsForMessages(agentId, messageIds);
  }

  upsertAgentPlan(projectId: string, plan: AgentPlanSnapshot): void {
    this.checkpointsRepo.upsertAgentPlan(projectId, plan);
  }

  getAgentPlan(agentId: string): AgentPlanSnapshot | undefined {
    return this.checkpointsRepo.getAgentPlan(agentId);
  }

  clearAgentPlan(agentId: string): void {
    this.checkpointsRepo.clearAgentPlan(agentId);
  }

  // Local-Only Per-(Agent, Engine) Session Handles
  get engineHandles(): EngineHandlesRepo {
    return this.engineHandlesRepo;
  }

  upsertEngineHandle(input: UpsertSessionEngineHandleInput): StoredSessionEngineHandle {
    return this.engineHandlesRepo.upsert(input);
  }

  getEngineHandle(
    agentId: string,
    engineType: StoredSessionEngineHandle['engineType']
  ): StoredSessionEngineHandle | undefined {
    return this.engineHandlesRepo.get(agentId, engineType);
  }

  listAgentEngineHandles(agentId: string): StoredSessionEngineHandle[] {
    return this.engineHandlesRepo.listByAgent(agentId);
  }

  deleteAgentEngineHandles(agentId: string): number {
    return this.engineHandlesRepo.deleteByAgent(agentId);
  }

  deleteEngineHandlesByEngine(engineType: StoredSessionEngineHandle['engineType']): number {
    return this.engineHandlesRepo.deleteByEngine(engineType);
  }

  invalidateEngineHandlesAfterTurn(agentId: string, maxValidTurn: number, now?: number): number {
    return this.engineHandlesRepo.invalidateAfterTurn(agentId, maxValidTurn, now);
  }

  markEngineHandleCloudSeqInjected(
    agentId: string,
    engineType: StoredSessionEngineHandle['engineType'],
    cloudSeq: number,
    now?: number
  ): boolean {
    return this.engineHandlesRepo.markCloudSeqInjected(agentId, engineType, cloudSeq, now);
  }
}
