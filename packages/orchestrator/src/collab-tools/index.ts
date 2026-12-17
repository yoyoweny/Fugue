import type { SandboxedTool } from '@fugue/protocol';
import type { LocalWorkspaceOrchestrator } from '../orchestrator.js';
import { createGroupCollaborationTools } from './group-tools.js';
import type { CollaborationToolScope } from './helpers.js';
import { createTaskBoardCollaborationTools } from './task-board-tools.js';

export type { CollaborationToolScope } from './helpers.js';

/**
 * Creates the 4 on-demand natural-language collaboration primitive tools bound
 * to a specific (projectId, agentId) isolation scope:
 * - workspace_list_agents
 * - collab_form_or_update_group
 * - collab_assign_task
 * - collab_post_board
 */
export function createCollaborationTools(
  orchestrator: LocalWorkspaceOrchestrator,
  scope: CollaborationToolScope
): SandboxedTool[] {
  return [
    ...createGroupCollaborationTools(orchestrator, scope),
    ...createTaskBoardCollaborationTools(orchestrator, scope)
  ];
}
