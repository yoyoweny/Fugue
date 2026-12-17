import type {
  ExternalSkillImportSource,
  MemoryUpdateRpcResult,
  SkillScope,
  SkillsDeleteRpcResult,
  SkillsGetRpcResult,
  SkillsImportExternalRpcResult,
  SkillsListRpcResult,
  SkillsToggleRpcResult,
  SkillsUpsertRpcResult
} from '@fugue/protocol';
import { OrchestratorValidationError } from '../orchestrator.js';
import {
  readRpcOptionalBoolean,
  readRpcOptionalString,
  readRpcOptionalStringArray,
  readRpcRequiredString
} from '../rpc/rpc-utils.js';
import type { SkillsManager } from '../skills-manager.js';
import type { RpcMethodHandler } from './types.js';

export function registerSkillsAndMemoryRpcMethods(ctx: {
  registerMethod: (method: string, handler: RpcMethodHandler) => void;
  skillsManager?: SkillsManager;
}): void {
  const { registerMethod, skillsManager } = ctx;
  if (!skillsManager) {
    return;
  }

  registerMethod('skills.list', async (params): Promise<SkillsListRpcResult> => {
    const projectId = readRpcOptionalString(params, 'projectId');
    const rawScope = readRpcOptionalString(params, 'scope');
    if (rawScope !== undefined && rawScope !== 'global' && rawScope !== 'project') {
      throw new OrchestratorValidationError(
        `RPC parameter "scope" must be global|project, got "${rawScope}".`
      );
    }
    return skillsManager.listSkills({
      ...(projectId !== undefined ? { projectId } : {}),
      ...(rawScope !== undefined ? { scope: rawScope as SkillScope } : {})
    });
  });

  registerMethod('skills.get', async (params): Promise<SkillsGetRpcResult> => {
    const id = readRpcRequiredString(params, 'id');
    const projectId = readRpcOptionalString(params, 'projectId');
    return skillsManager.getSkill({
      id,
      ...(projectId !== undefined ? { projectId } : {})
    });
  });

  registerMethod('skills.upsert', async (params): Promise<SkillsUpsertRpcResult> => {
    const id = readRpcOptionalString(params, 'id');
    const slug = readRpcOptionalString(params, 'slug');
    const name = readRpcRequiredString(params, 'name');
    const description = readRpcOptionalString(params, 'description');
    const rawScope = readRpcRequiredString(params, 'scope');
    if (rawScope !== 'global' && rawScope !== 'project') {
      throw new OrchestratorValidationError(
        `RPC parameter "scope" must be global|project, got "${rawScope}".`
      );
    }
    const projectId = readRpcOptionalString(params, 'projectId');
    const enabled = readRpcOptionalBoolean(params, 'enabled');
    const content =
      params.content === undefined || params.content === null
        ? ''
        : readRpcRequiredString(params, 'content');
    return skillsManager.upsertSkill({
      ...(id !== undefined ? { id } : {}),
      ...(slug !== undefined ? { slug } : {}),
      name,
      ...(description !== undefined ? { description } : {}),
      scope: rawScope,
      ...(projectId !== undefined ? { projectId } : {}),
      ...(enabled !== undefined ? { enabled } : {}),
      content
    });
  });

  registerMethod('skills.toggle', async (params): Promise<SkillsToggleRpcResult> => {
    const id = readRpcRequiredString(params, 'id');
    if (typeof params.enabled !== 'boolean') {
      throw new OrchestratorValidationError('RPC parameter "enabled" must be a boolean.');
    }
    const projectId = readRpcOptionalString(params, 'projectId');
    return skillsManager.toggleSkill({
      id,
      enabled: params.enabled,
      ...(projectId !== undefined ? { projectId } : {})
    });
  });

  registerMethod('skills.delete', async (params): Promise<SkillsDeleteRpcResult> => {
    const id = readRpcRequiredString(params, 'id');
    const projectId = readRpcOptionalString(params, 'projectId');
    return skillsManager.deleteSkill({
      id,
      ...(projectId !== undefined ? { projectId } : {})
    });
  });

  registerMethod(
    'skills.importExternal',
    async (params): Promise<SkillsImportExternalRpcResult> => {
      const rawSources = readRpcOptionalStringArray(params, 'sources');
      const sources = rawSources?.filter(
        (s): s is ExternalSkillImportSource =>
          s === 'antigravity' || s === 'claude' || s === 'codex' || s === 'cursor'
      );
      const rawTargetScope = readRpcOptionalString(params, 'targetScope');
      if (
        rawTargetScope !== undefined &&
        rawTargetScope !== 'global' &&
        rawTargetScope !== 'project'
      ) {
        throw new OrchestratorValidationError(
          `RPC parameter "targetScope" must be global|project, got "${rawTargetScope}".`
        );
      }
      const projectId = readRpcOptionalString(params, 'projectId');
      const importSkills = readRpcOptionalBoolean(params, 'importSkills');
      const importRules = readRpcOptionalBoolean(params, 'importRules');
      const importMcp = readRpcOptionalBoolean(params, 'importMcp');
      const overwriteExisting = readRpcOptionalBoolean(params, 'overwriteExisting');
      return skillsManager.importExternal({
        ...(sources !== undefined ? { sources } : {}),
        ...(rawTargetScope !== undefined ? { targetScope: rawTargetScope } : {}),
        ...(projectId !== undefined ? { projectId } : {}),
        ...(importSkills !== undefined ? { importSkills } : {}),
        ...(importRules !== undefined ? { importRules } : {}),
        ...(importMcp !== undefined ? { importMcp } : {}),
        ...(overwriteExisting !== undefined ? { overwriteExisting } : {})
      });
    }
  );

  registerMethod('memory.update', async (params): Promise<MemoryUpdateRpcResult> => {
    const rawScope = readRpcRequiredString(params, 'scope');
    if (rawScope !== 'global' && rawScope !== 'project') {
      throw new OrchestratorValidationError(
        `RPC parameter "scope" must be global|project, got "${rawScope}".`
      );
    }
    const projectId = readRpcOptionalString(params, 'projectId');
    const content =
      params.content !== undefined && params.content !== null
        ? typeof params.content === 'string'
          ? params.content
          : (() => {
              throw new OrchestratorValidationError('RPC parameter "content" must be a string.');
            })()
        : undefined;
    const appendRule = readRpcOptionalString(params, 'appendRule');
    return skillsManager.updateMemory({
      scope: rawScope,
      ...(projectId !== undefined ? { projectId } : {}),
      ...(content !== undefined ? { content } : {}),
      ...(appendRule !== undefined ? { appendRule } : {})
    });
  });
}
