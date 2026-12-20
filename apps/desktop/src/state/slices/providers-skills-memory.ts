import type {
  MemoryUpdateRpcParams,
  MemoryUpdateRpcResult,
  SkillDetail,
  SkillsDeleteRpcResult,
  SkillsImportExternalRpcParams,
  SkillsImportExternalRpcResult,
  SkillsListRpcResult,
  SkillsUpsertRpcParams,
  SkillSummary
} from '@fugue/protocol';
import { ownRecordGet, withOwnRecordValue } from '../helpers/preferences-storage';
import type { WorkbenchStoreContext } from './context';
import { GENERAL_PROJECT_ID } from './types';

export async function loadSkills(
  ctx: WorkbenchStoreContext,
  projectId?: string
): Promise<SkillsListRpcResult | null> {
  const cleanProjectId =
    projectId && projectId !== GENERAL_PROJECT_ID ? projectId.trim() : undefined;
  const state = ctx.getState();
  const client = ctx.getClient();
  if (state.connectionMode === 'live' && client) {
    const res = await client.listSkills(cleanProjectId ? { projectId: cleanProjectId } : {});
    if (ctx.isDisposed() || ctx.getClient() !== client) {
      return res;
    }
    ctx.setState((prev) => ({
      ...prev,
      skills: res.skills,
      globalMemory: res.globalMemory,
      ...(res.globalMemoryPath ? { globalMemoryPath: res.globalMemoryPath } : {}),
      ...(cleanProjectId && res.projectMemory !== undefined
        ? {
            projectMemoryByProjectId: withOwnRecordValue(
              prev.projectMemoryByProjectId,
              cleanProjectId,
              res.projectMemory
            )
          }
        : {}),
      ...(cleanProjectId && res.projectMemoryPath
        ? {
            projectMemoryPathByProjectId: withOwnRecordValue(
              prev.projectMemoryPathByProjectId,
              cleanProjectId,
              res.projectMemoryPath
            )
          }
        : {})
    }));
    return res;
  }
  return {
    skills: state.skills,
    globalMemory: state.globalMemory,
    ...(cleanProjectId
      ? { projectMemory: ownRecordGet(state.projectMemoryByProjectId, cleanProjectId) ?? '' }
      : {})
  };
}

export async function getSkill(
  ctx: WorkbenchStoreContext,
  id: string,
  projectId?: string
): Promise<SkillDetail | null> {
  const cleanProjectId =
    projectId && projectId !== GENERAL_PROJECT_ID ? projectId.trim() : undefined;
  const state = ctx.getState();
  const client = ctx.getClient();
  if (state.connectionMode === 'live' && client) {
    const res = await client.getSkill({
      id,
      ...(cleanProjectId ? { projectId: cleanProjectId } : {})
    });
    return res.skill;
  }
  const found = state.skills.find((s) => s.id === id);
  return found ? { ...found, content: `# ${found.name}\n\n${found.description}` } : null;
}

export async function upsertSkill(
  ctx: WorkbenchStoreContext,
  params: SkillsUpsertRpcParams
): Promise<SkillDetail | null> {
  const state = ctx.getState();
  const client = ctx.getClient();
  if (state.connectionMode === 'live' && client) {
    const res = await client.upsertSkill(params);
    if (ctx.isDisposed() || ctx.getClient() !== client) {
      return res.skill;
    }
    const summary: SkillSummary = {
      id: res.skill.id,
      slug: res.skill.slug,
      name: res.skill.name,
      description: res.skill.description,
      scope: res.skill.scope,
      ...(res.skill.projectId ? { projectId: res.skill.projectId } : {}),
      enabled: res.skill.enabled,
      ...(res.skill.source ? { source: res.skill.source } : {}),
      filePath: res.skill.filePath,
      updatedAt: res.skill.updatedAt
    };
    ctx.setState((prev) => ({
      ...prev,
      skills: [summary, ...prev.skills.filter((s) => s.id !== summary.id)]
    }));
    return res.skill;
  }
  const slug =
    params.slug?.trim() ||
    params.name
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-|-$/g, '') ||
    'skill';
  const id =
    params.id ??
    (params.scope === 'project' && params.projectId
      ? `project:${params.projectId}:${slug}`
      : `global:${slug}`);
  const detail: SkillDetail = {
    id,
    slug,
    name: params.name,
    description: params.description ?? '',
    scope: params.scope,
    ...(params.projectId ? { projectId: params.projectId } : {}),
    enabled: params.enabled !== false,
    source: 'native',
    filePath: `${slug}/SKILL.md`,
    updatedAt: Date.now(),
    content: params.content
  };
  ctx.setState((prev) => ({
    ...prev,
    skills: [detail, ...prev.skills.filter((s) => s.id !== detail.id)]
  }));
  return detail;
}

export async function toggleSkill(
  ctx: WorkbenchStoreContext,
  id: string,
  enabled: boolean,
  projectId?: string
): Promise<SkillSummary | null> {
  const cleanProjectId =
    projectId && projectId !== GENERAL_PROJECT_ID ? projectId.trim() : undefined;
  ctx.setState((prev) => ({
    ...prev,
    skills: prev.skills.map((s) => (s.id === id ? { ...s, enabled } : s))
  }));
  const state = ctx.getState();
  const client = ctx.getClient();
  if (state.connectionMode === 'live' && client) {
    const res = await client.toggleSkill({
      id,
      enabled,
      ...(cleanProjectId ? { projectId: cleanProjectId } : {})
    });
    if (ctx.isDisposed() || ctx.getClient() !== client) {
      return res.skill;
    }
    ctx.setState((prev) => ({
      ...prev,
      skills: prev.skills.map((s) => (s.id === id ? res.skill : s))
    }));
    return res.skill;
  }
  return ctx.getState().skills.find((s) => s.id === id) ?? null;
}

export async function deleteSkill(
  ctx: WorkbenchStoreContext,
  id: string,
  projectId?: string
): Promise<SkillsDeleteRpcResult> {
  const cleanProjectId =
    projectId && projectId !== GENERAL_PROJECT_ID ? projectId.trim() : undefined;
  const state = ctx.getState();
  const client = ctx.getClient();
  if (state.connectionMode === 'live' && client) {
    const res = await client.deleteSkill({
      id,
      ...(cleanProjectId ? { projectId: cleanProjectId } : {})
    });
    if (ctx.isDisposed() || ctx.getClient() !== client) {
      return res;
    }
    if (res.ok) {
      ctx.setState((prev) => ({
        ...prev,
        skills: prev.skills.filter((s) => s.id !== id)
      }));
    }
    return res;
  }
  ctx.setState((prev) => ({
    ...prev,
    skills: prev.skills.filter((s) => s.id !== id)
  }));
  return { ok: true, id };
}

export async function importExternalSkills(
  ctx: WorkbenchStoreContext,
  params: SkillsImportExternalRpcParams = {}
): Promise<SkillsImportExternalRpcResult | null> {
  const state = ctx.getState();
  const client = ctx.getClient();
  if (state.connectionMode === 'live' && client) {
    const res = await client.importExternalSkills(params);
    if (ctx.isDisposed() || ctx.getClient() !== client) {
      return res;
    }
    await loadSkills(ctx, params.projectId);
    if (ctx.isDisposed() || ctx.getClient() !== client) {
      return res;
    }
    if (res.importedMcpServers > 0) {
      const mcpRes = await client.listMcpServers().catch(() => null);
      if (ctx.isDisposed() || ctx.getClient() !== client) {
        return res;
      }
      if (mcpRes) {
        ctx.setState((prev) => ({
          ...prev,
          mcpServers: mcpRes.servers,
          mcpStatuses: mcpRes.statuses
        }));
      }
    }
    return res;
  }
  return {
    ok: true,
    importedSkills: 0,
    importedRules: 0,
    importedMcpServers: 0,
    skippedCount: 0,
    items: []
  };
}

export async function updateMemory(
  ctx: WorkbenchStoreContext,
  params: MemoryUpdateRpcParams
): Promise<MemoryUpdateRpcResult | null> {
  const state = ctx.getState();
  const client = ctx.getClient();
  if (state.connectionMode === 'live' && client) {
    const res = await client.updateMemory(params);
    if (ctx.isDisposed() || ctx.getClient() !== client) {
      return res;
    }
    ctx.setState((prev) =>
      res.scope === 'global'
        ? {
            ...prev,
            globalMemory: res.content,
            globalMemoryPath: res.filePath
          }
        : params.projectId
          ? {
              ...prev,
              projectMemoryByProjectId: withOwnRecordValue(
                prev.projectMemoryByProjectId,
                params.projectId,
                res.content
              ),
              projectMemoryPathByProjectId: withOwnRecordValue(
                prev.projectMemoryPathByProjectId,
                params.projectId,
                res.filePath
              )
            }
          : prev
    );
    return res;
  }
  const nextContent =
    params.content !== undefined
      ? params.content
      : params.appendRule
        ? `${(params.scope === 'global' ? state.globalMemory : (ownRecordGet(state.projectMemoryByProjectId, params.projectId ?? '') ?? '')).trim()}\n- ${params.appendRule.trim()}`.trim()
        : '';
  ctx.setState((prev) =>
    params.scope === 'global'
      ? { ...prev, globalMemory: nextContent }
      : params.projectId
        ? {
            ...prev,
            projectMemoryByProjectId: withOwnRecordValue(
              prev.projectMemoryByProjectId,
              params.projectId,
              nextContent
            )
          }
        : prev
  );
  return {
    ok: true,
    scope: params.scope,
    ...(params.projectId ? { projectId: params.projectId } : {}),
    content: nextContent,
    filePath: 'MEMORY.md'
  };
}
