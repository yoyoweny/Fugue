import { cloneDefaultPermissionPolicy } from '../empty-dataset';
import type { WorkbenchDataset } from '../workbench-types';
import { createDemoCollabFixtures } from './collab-fixtures';
import { createDemoKbFixtures } from './kb-fixtures';
import { createDemoMessagesAndDiffs } from './messages-and-diffs';
import { createDemoModelFixtures } from './models-fixtures';
import { createDemoAgents, createDemoProjects } from './projects-and-agents';
import { createDemoTelemetryFixtures } from './telemetry-fixtures';

/**
 * Dev/test interactive fixture dataset (2 projects, 10-agent squad + standalone chats).
 * Never loaded on production cold-empty desktop boot unless explicitly requested.
 */
export function createDemoWorkbenchSnapshot(): WorkbenchDataset {
  const projects = createDemoProjects();
  const agents = createDemoAgents();
  const { collabGroups, collabMembers, tasks, boardMessages } = createDemoCollabFixtures();
  const { messages, diffs, approvals } = createDemoMessagesAndDiffs();
  const { models, configuredModels, providerCredentials, bridgeStatuses } =
    createDemoModelFixtures();
  const { kbCollections, kbDocuments, kbExcerpts } = createDemoKbFixtures();
  const { inspectorTurns, compactions } = createDemoTelemetryFixtures();

  return {
    projects,
    agents,
    collabGroups,
    collabMembers,
    tasks,
    boardMessages,
    messages,
    diffs,
    approvals,
    models,
    configuredModels,
    providerCredentials,
    bridgeStatuses,
    permissionPolicy: cloneDefaultPermissionPolicy(),
    kbCollections,
    kbDocuments,
    kbExcerpts,
    inspectorTurns,
    compactions
  };
}
