import { useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowLeft,
  Check,
  CircleNotch,
  DownloadSimple,
  PencilSimple,
  Plus,
  Sparkle,
  Trash,
  X
} from '@phosphor-icons/react';
import type {
  MemoryUpdateRpcParams,
  MemoryUpdateRpcResult,
  SkillDetail,
  SkillScope,
  SkillSummary,
  SkillsDeleteRpcParams,
  SkillsImportExternalRpcParams,
  SkillsImportExternalRpcResult,
  SkillsListRpcResult,
  SkillsToggleRpcParams,
  SkillsUpsertRpcParams
} from '@fugue/protocol';
import type { EffectiveLocale } from '../../i18n';
import { SegmentedControl } from '../ui/SegmentedControl';
import { Switch } from '../ui/Switch';
import { FLAT_SECTION_HEADING_CLASS, INPUT_FIELD_CLASS } from './shared';

export interface SkillsSettingsPanelProps {
  locale: EffectiveLocale;
  resetNonce: number;
  activeProjectId?: string;
  activeProjectName?: string;
  skills?: readonly SkillSummary[];
  globalMemory?: string;
  projectMemory?: string;
  globalMemoryPath?: string;
  projectMemoryPath?: string;
  loading?: boolean;
  onRefreshSkills?: (projectId?: string) => Promise<SkillsListRpcResult | void>;
  onGetSkill?: (id: string, projectId?: string) => Promise<SkillDetail | null>;
  onUpsertSkill?: (params: SkillsUpsertRpcParams) => Promise<SkillDetail | void>;
  onToggleSkill?: (params: SkillsToggleRpcParams) => Promise<void>;
  onDeleteSkill?: (params: SkillsDeleteRpcParams) => Promise<void>;
  onImportExternal?: (
    params?: SkillsImportExternalRpcParams
  ) => Promise<SkillsImportExternalRpcResult | void>;
  onUpdateMemory?: (params: MemoryUpdateRpcParams) => Promise<MemoryUpdateRpcResult | void>;
  onError: (message: string | null) => void;
}

const DEFAULT_NEW_SKILL_TEMPLATE_ZH = `---
name: my-skill
description: 简述何时触发本技能以及核心约束
---

# 适用场景
- 描述该技能应处理的任务类型

# 执行规范
1. 明确要求与输出格式
2. 禁止事项与边界条件
`;

const DEFAULT_NEW_SKILL_TEMPLATE_EN = `---
name: my-skill
description: Briefly describe when this skill applies and its core guidelines
---

# When to Use
- Describe the task types this skill should guide

# Guidelines
1. Concrete requirements and output expectations
2. Boundaries and pitfalls to avoid
`;

function formatSkillProvenance(source: SkillSummary['source'], zh: boolean): string | null {
  switch (source) {
    case 'antigravity':
      return 'Antigravity';
    case 'claude':
      return 'Claude';
    case 'codex':
      return 'Codex';
    case 'cursor':
      return 'Cursor';
    case 'native':
      return zh ? '原生' : 'Native';
    default:
      return null;
  }
}

export function SkillsSettingsPanel({
  locale,
  resetNonce,
  activeProjectId,
  activeProjectName,
  skills = [],
  globalMemory = '',
  projectMemory = '',
  globalMemoryPath,
  projectMemoryPath,
  loading = false,
  onRefreshSkills,
  onGetSkill,
  onUpsertSkill,
  onToggleSkill,
  onDeleteSkill,
  onImportExternal,
  onUpdateMemory,
  onError
}: SkillsSettingsPanelProps) {
  const zh = locale === 'zh-CN';
  const hasProject = Boolean(activeProjectId);

  const [scope, setScope] = useState<SkillScope>('global');
  const [editingSkill, setEditingSkill] = useState<{
    id?: string;
    scope: SkillScope;
    name: string;
    description: string;
    content: string;
    enabled: boolean;
  } | null>(null);
  const [loadingSkillId, setLoadingSkillId] = useState<string | null>(null);
  const [savingSkill, setSavingSkill] = useState(false);
  const [togglingSkillId, setTogglingSkillId] = useState<string | null>(null);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [deletingSkillId, setDeletingSkillId] = useState<string | null>(null);

  const [importingExternal, setImportingExternal] = useState(false);
  const [importFeedback, setImportFeedback] = useState<string | null>(null);

  const activeMemoryValue = scope === 'project' ? projectMemory : globalMemory;
  const activeMemoryPath = scope === 'project' ? projectMemoryPath : globalMemoryPath;
  const [memoryDraft, setMemoryDraft] = useState(activeMemoryValue);
  const [savingMemory, setSavingMemory] = useState(false);
  const [memorySaved, setMemorySaved] = useState(false);
  const memoryFocusedRef = useRef(false);
  const memorySavedTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    setEditingSkill(null);
    setConfirmDeleteId(null);
    setImportFeedback(null);
    setMemorySaved(false);
    if (!hasProject) {
      setScope('global');
    }
    if (onRefreshSkills) {
      void Promise.resolve(onRefreshSkills(activeProjectId)).catch(() => undefined);
    }
  }, [resetNonce, activeProjectId, hasProject]);

  useEffect(() => {
    if (!memoryFocusedRef.current) {
      setMemoryDraft(activeMemoryValue);
    }
  }, [activeMemoryValue, scope]);

  useEffect(() => {
    return () => {
      if (memorySavedTimerRef.current !== null) {
        clearTimeout(memorySavedTimerRef.current);
      }
    };
  }, []);

  const scopedSkills = useMemo(
    () =>
      skills.filter((item) => {
        if (scope === 'global') {
          return item.scope === 'global';
        }
        return item.scope === 'project' && (!activeProjectId || item.projectId === activeProjectId);
      }),
    [skills, scope, activeProjectId]
  );

  const handleOpenCreateSkill = () => {
    onError(null);
    setEditingSkill({
      scope,
      name: '',
      description: '',
      content: zh ? DEFAULT_NEW_SKILL_TEMPLATE_ZH : DEFAULT_NEW_SKILL_TEMPLATE_EN,
      enabled: true
    });
  };

  const handleOpenEditSkill = async (summary: SkillSummary) => {
    if (loadingSkillId) {
      return;
    }
    onError(null);
    setConfirmDeleteId(null);
    setLoadingSkillId(summary.id);
    try {
      const detail = onGetSkill ? await onGetSkill(summary.id, activeProjectId) : null;
      setEditingSkill({
        id: summary.id,
        scope: summary.scope,
        name: detail?.name ?? summary.name,
        description: detail?.description ?? summary.description,
        content: detail?.content ?? '',
        enabled: detail?.enabled ?? summary.enabled
      });
    } catch (err) {
      onError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoadingSkillId(null);
    }
  };

  const handleSaveSkill = async () => {
    if (!editingSkill || !onUpsertSkill || savingSkill) {
      return;
    }
    const cleanName = editingSkill.name.trim();
    if (!cleanName || !editingSkill.content.trim()) {
      return;
    }
    onError(null);
    setSavingSkill(true);
    try {
      await onUpsertSkill({
        ...(editingSkill.id ? { id: editingSkill.id } : {}),
        name: cleanName,
        description: editingSkill.description.trim(),
        scope: editingSkill.scope,
        ...(editingSkill.scope === 'project' && activeProjectId ? { projectId: activeProjectId } : {}),
        enabled: editingSkill.enabled,
        content: editingSkill.content
      });
      setEditingSkill(null);
      if (onRefreshSkills) {
        await Promise.resolve(onRefreshSkills(activeProjectId)).catch(() => undefined);
      }
    } catch (err) {
      onError(err instanceof Error ? err.message : String(err));
    } finally {
      setSavingSkill(false);
    }
  };

  const handleToggleSkill = async (summary: SkillSummary, enabled: boolean) => {
    if (!onToggleSkill || togglingSkillId) {
      return;
    }
    onError(null);
    setTogglingSkillId(summary.id);
    try {
      await onToggleSkill({
        id: summary.id,
        enabled,
        ...(summary.scope === 'project' && activeProjectId ? { projectId: activeProjectId } : {})
      });
    } catch (err) {
      onError(err instanceof Error ? err.message : String(err));
    } finally {
      setTogglingSkillId(null);
    }
  };

  const handleConfirmDeleteSkill = async (summary: SkillSummary) => {
    if (!onDeleteSkill || deletingSkillId) {
      return;
    }
    onError(null);
    setDeletingSkillId(summary.id);
    try {
      await onDeleteSkill({
        id: summary.id,
        ...(summary.scope === 'project' && activeProjectId ? { projectId: activeProjectId } : {})
      });
      setConfirmDeleteId(null);
    } catch (err) {
      onError(err instanceof Error ? err.message : String(err));
    } finally {
      setDeletingSkillId(null);
    }
  };

  const handleImportExternalClick = async () => {
    if (!onImportExternal || importingExternal) {
      return;
    }
    onError(null);
    setImportFeedback(null);
    setImportingExternal(true);
    try {
      const result = await onImportExternal({
        sources: ['antigravity', 'claude', 'codex', 'cursor'],
        targetScope: scope,
        ...(scope === 'project' && activeProjectId ? { projectId: activeProjectId } : {}),
        importSkills: true,
        importRules: true,
        importMcp: true
      });
      if (result) {
        const total = result.importedSkills + result.importedRules + result.importedMcpServers;
        if (total === 0) {
          setImportFeedback(
            zh
              ? `未发现新增项（跳过已存在 ${result.skippedCount} 项）。`
              : `No new items found (${result.skippedCount} existing skipped).`
          );
        } else {
          setImportFeedback(
            zh
              ? `已导入 ${result.importedSkills} 个技能、${result.importedRules} 条规则、${result.importedMcpServers} 个 MCP 服务。`
              : `Imported ${result.importedSkills} skill(s), ${result.importedRules} rule(s), and ${result.importedMcpServers} MCP server(s).`
          );
        }
      }
      if (onRefreshSkills) {
        await Promise.resolve(onRefreshSkills(activeProjectId)).catch(() => undefined);
      }
    } catch (err) {
      onError(err instanceof Error ? err.message : String(err));
    } finally {
      setImportingExternal(false);
    }
  };

  const handleSaveMemory = async () => {
    if (!onUpdateMemory || savingMemory || memoryDraft === activeMemoryValue) {
      return;
    }
    onError(null);
    setSavingMemory(true);
    try {
      await onUpdateMemory({
        scope,
        ...(scope === 'project' && activeProjectId ? { projectId: activeProjectId } : {}),
        content: memoryDraft
      });
      setMemorySaved(true);
      if (memorySavedTimerRef.current !== null) {
        clearTimeout(memorySavedTimerRef.current);
      }
      memorySavedTimerRef.current = setTimeout(() => {
        memorySavedTimerRef.current = null;
        setMemorySaved(false);
      }, 2200);
    } catch (err) {
      onError(err instanceof Error ? err.message : String(err));
    } finally {
      setSavingMemory(false);
    }
  };

  // Inline 2nd-Level SKILL.md Editor (zero modal-on-modal nesting!)
  if (editingSkill) {
    return (
      <div className="flex flex-col gap-6" data-testid="skills-inline-editor">
        <div className="flex items-center justify-between gap-3 border-b border-[var(--edge-whisper)] pb-3">
          <button
            type="button"
            onClick={() => setEditingSkill(null)}
            className="inline-flex items-center gap-1.5 rounded-md px-2 py-1 text-[12.5px] font-medium text-[var(--ink-secondary)] hover:bg-[var(--surface-hover)] hover:text-[var(--ink-primary)] transition-colors cursor-pointer"
          >
            <ArrowLeft size={14} weight="regular" aria-hidden="true" />
            <span>{zh ? '返回技能列表' : 'Back to Skills'}</span>
          </button>

          <button
            type="button"
            disabled={savingSkill || !editingSkill.name.trim() || !editingSkill.content.trim()}
            onClick={() => void handleSaveSkill()}
            className="inline-flex items-center gap-1.5 rounded-lg bg-[var(--accent)] px-3.5 py-1.5 text-[12.5px] font-medium text-[var(--accent-contrast)] hover:bg-[var(--accent-hover)] disabled:opacity-40 disabled:cursor-not-allowed transition-colors cursor-pointer"
          >
            <span>{savingSkill ? (zh ? '保存中…' : 'Saving…') : zh ? '保存技能' : 'Save Skill'}</span>
          </button>
        </div>

        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          <div className="flex flex-col gap-1.5">
            <label className="text-[12px] font-medium text-[var(--ink-secondary)]">
              {zh ? '技能名称' : 'Skill Name'}
            </label>
            <input
              type="text"
              autoFocus
              value={editingSkill.name}
              onChange={(e) => setEditingSkill((prev) => (prev ? { ...prev, name: e.target.value } : prev))}
              placeholder={zh ? '如：代码审查规范' : 'e.g. code-review-checklist'}
              className={`w-full px-3 py-2 text-[13px] ${INPUT_FIELD_CLASS}`}
            />
          </div>

          <div className="flex flex-col gap-1.5">
            <label className="text-[12px] font-medium text-[var(--ink-secondary)]">
              {zh ? '简短描述' : 'Short Description'}
            </label>
            <input
              type="text"
              value={editingSkill.description}
              onChange={(e) =>
                setEditingSkill((prev) => (prev ? { ...prev, description: e.target.value } : prev))
              }
              placeholder={zh ? '说明何时触发及核心目标' : 'When to apply and key goal'}
              className={`w-full px-3 py-2 text-[13px] ${INPUT_FIELD_CLASS}`}
            />
          </div>
        </div>

        <div className="flex flex-col gap-1.5">
          <label className="text-[12px] font-medium text-[var(--ink-secondary)]">
            SKILL.md
          </label>
          <textarea
            rows={14}
            value={editingSkill.content}
            onChange={(e) =>
              setEditingSkill((prev) => (prev ? { ...prev, content: e.target.value } : prev))
            }
            className={`min-h-[260px] w-full resize-y px-3.5 py-2.5 font-mono text-[12.5px] leading-relaxed ${INPUT_FIELD_CLASS}`}
          />
        </div>
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-9" data-testid="skills-settings-panel">
      {/* Section 1: Skills Scope, Import & List */}
      <div className="flex flex-col gap-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <SegmentedControl
            ariaLabel={zh ? '技能作用域' : 'Skills scope'}
            value={scope}
            options={
              hasProject
                ? [
                    { value: 'global' as const, label: zh ? '全局技能' : 'Global Skills' },
                    {
                      value: 'project' as const,
                      label: activeProjectName
                        ? zh
                          ? `项目 · ${activeProjectName}`
                          : `Project · ${activeProjectName}`
                        : zh
                          ? '当前项目技能'
                          : 'Project Skills'
                    }
                  ]
                : [{ value: 'global' as const, label: zh ? '全局技能' : 'Global Skills' }]
            }
            onChange={(nextScope) => {
              setScope(nextScope);
              setConfirmDeleteId(null);
              setMemorySaved(false);
            }}
          />

          <div className="flex flex-wrap items-center gap-2">
            {onImportExternal && (
              <button
                type="button"
                disabled={importingExternal}
                onClick={() => void handleImportExternalClick()}
                data-testid="skills-import-external-btn"
                className="inline-flex items-center gap-1.5 rounded-lg bg-[var(--surface-field)] px-3 py-1.5 text-[12px] font-medium text-[var(--ink-primary)] hover:bg-[var(--surface-active)] disabled:opacity-45 transition-colors cursor-pointer"
              >
                {importingExternal ? (
                  <CircleNotch size={13} weight="bold" className="animate-spin" aria-hidden="true" />
                ) : (
                  <DownloadSimple size={13} weight="regular" aria-hidden="true" />
                )}
                <span>
                  {importingExternal
                    ? zh
                      ? '正在扫描导入…'
                      : 'Importing…'
                    : zh
                      ? '导入本机已有技能与 MCP'
                      : 'Import Local Skills & MCP'}
                </span>
              </button>
            )}
            {onUpsertSkill && (
              <button
                type="button"
                onClick={handleOpenCreateSkill}
                data-testid="skills-create-btn"
                className="inline-flex items-center gap-1.5 rounded-lg bg-[var(--accent)] px-3 py-1.5 text-[12px] font-medium text-[var(--accent-contrast)] hover:bg-[var(--accent-hover)] transition-colors cursor-pointer"
              >
                <Plus size={13} weight="bold" aria-hidden="true" />
                <span>{zh ? '新建技能' : 'New Skill'}</span>
              </button>
            )}
          </div>
        </div>

        <p className="text-[12px] leading-relaxed text-[var(--ink-muted)]">
          {zh
            ? '支持一键从本机 Antigravity、Claude Code、Codex、Cursor 目录导入已有 SKILL.md、规则与 MCP 配置（仅在点击导入时扫描，启动零探测）。'
            : 'Optionally import existing SKILL.md files, rules, and MCP configs from Antigravity, Claude Code, Codex, or Cursor on demand (zero startup probing).'}
        </p>

        {importFeedback && (
          <div
            role="status"
            className="flex items-center justify-between gap-2 rounded-xl bg-[var(--tone-emerald-soft)] px-3.5 py-2.5 text-[12px] text-[var(--tone-emerald)]"
          >
            <span>{importFeedback}</span>
            <button
              type="button"
              aria-label={zh ? '关闭' : 'Close'}
              onClick={() => setImportFeedback(null)}
              className="inline-flex h-5 w-5 items-center justify-center rounded opacity-75 hover:opacity-100 cursor-pointer"
            >
              <X size={11} weight="bold" aria-hidden="true" />
            </button>
          </div>
        )}

        <div className="flex flex-col">
          <div className={FLAT_SECTION_HEADING_CLASS}>
            {zh ? `已安装技能 (${scopedSkills.length})` : `Installed Skills (${scopedSkills.length})`}
          </div>

          {loading && scopedSkills.length === 0 ? (
            <div className="flex items-center gap-2 py-6 text-[12.5px] text-[var(--ink-muted)]">
              <CircleNotch size={14} weight="bold" className="animate-spin" aria-hidden="true" />
              <span>{zh ? '正在加载技能…' : 'Loading skills…'}</span>
            </div>
          ) : scopedSkills.length === 0 ? (
            <div className="flex items-center gap-2 py-6 text-[12.5px] text-[var(--ink-muted)]">
              <Sparkle size={14} weight="regular" aria-hidden="true" />
              <span>
                {zh
                  ? '暂无技能。点击上方「新建技能」编写 SKILL.md，或一键导入本机已有技能。'
                  : 'No skills yet. Click "New Skill" to author a SKILL.md or import local skills.'}
              </span>
            </div>
          ) : (
            <div className="flex flex-col divide-y divide-[var(--edge-whisper)]">
              {scopedSkills.map((skill) => {
                const prov = formatSkillProvenance(skill.source, zh);
                const isConfirming = confirmDeleteId === skill.id;
                return (
                  <div
                    key={skill.id}
                    className="-mx-2 flex items-center justify-between gap-3 rounded-lg px-2 py-3 hover:bg-[var(--surface-hover)] transition-colors"
                  >
                    <div className="min-w-0 flex-1 flex flex-col gap-0.5">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span className="truncate text-[13px] font-medium text-[var(--ink-primary)]">
                          {skill.name}
                        </span>
                        {prov && (
                          <span className="rounded bg-[var(--surface-field)] px-1.5 py-0.5 font-mono text-[10px] text-[var(--ink-muted)]">
                            {prov}
                          </span>
                        )}
                      </div>
                      {skill.description && (
                        <span className="truncate text-[12px] text-[var(--ink-muted)]">
                          {skill.description}
                        </span>
                      )}
                    </div>

                    <div className="flex shrink-0 items-center gap-2">
                      {onUpsertSkill && (
                        <button
                          type="button"
                          disabled={loadingSkillId === skill.id}
                          aria-label={zh ? '编辑技能' : 'Edit skill'}
                          title={zh ? '编辑技能' : 'Edit skill'}
                          onClick={() => void handleOpenEditSkill(skill)}
                          className="inline-flex h-7 w-7 items-center justify-center rounded-md text-[var(--ink-muted)] hover:bg-[var(--surface-active)] hover:text-[var(--ink-primary)] disabled:opacity-45 transition-colors cursor-pointer"
                        >
                          <PencilSimple size={13} weight="regular" aria-hidden="true" />
                        </button>
                      )}

                      {onDeleteSkill &&
                        (isConfirming ? (
                          <span className="inline-flex items-center gap-1">
                            <button
                              type="button"
                              disabled={deletingSkillId === skill.id}
                              onClick={() => void handleConfirmDeleteSkill(skill)}
                              className="rounded-md bg-[var(--tone-rose-soft)] px-2 py-1 text-[11px] font-medium text-[var(--tone-rose)] hover:brightness-105 disabled:opacity-45 cursor-pointer"
                            >
                              {zh ? '确认删除' : 'Delete'}
                            </button>
                            <button
                              type="button"
                              disabled={deletingSkillId === skill.id}
                              onClick={() => setConfirmDeleteId(null)}
                              className="inline-flex h-6 w-6 items-center justify-center rounded-md text-[var(--ink-muted)] hover:bg-[var(--surface-active)] hover:text-[var(--ink-primary)] cursor-pointer"
                            >
                              <X size={11} weight="bold" aria-hidden="true" />
                            </button>
                          </span>
                        ) : (
                          <button
                            type="button"
                            aria-label={zh ? '删除技能' : 'Delete skill'}
                            title={zh ? '删除技能' : 'Delete skill'}
                            onClick={() => setConfirmDeleteId(skill.id)}
                            className="inline-flex h-7 w-7 items-center justify-center rounded-md text-[var(--ink-muted)] hover:bg-[var(--tone-rose-soft)] hover:text-[var(--tone-rose)] transition-colors cursor-pointer"
                          >
                            <Trash size={13} weight="regular" aria-hidden="true" />
                          </button>
                        ))}

                      <Switch
                        checked={skill.enabled}
                        disabled={!onToggleSkill || togglingSkillId === skill.id}
                        ariaLabel={`${skill.name} ${skill.enabled ? (zh ? '已启用' : 'Enabled') : zh ? '已禁用' : 'Disabled'}`}
                        onCheckedChange={(checked) => void handleToggleSkill(skill, checked)}
                      />
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </div>

      {/* Section 2: Persistent MEMORY.md Editor (Hairline-separated, flat mono textarea) */}
      <section className="flex flex-col gap-3 border-t border-[var(--edge-whisper)] pt-6">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex min-w-0 flex-col gap-0.5">
            <div className="flex items-center gap-2">
              <span className="text-[13.5px] font-semibold text-[var(--ink-primary)]">
                {scope === 'project'
                  ? zh
                    ? '项目持久记忆 (MEMORY.md)'
                    : 'Project Persistent Memory (MEMORY.md)'
                  : zh
                    ? '全局持久记忆 (MEMORY.md)'
                    : 'Global Persistent Memory (MEMORY.md)'}
              </span>
              {memorySaved && (
                <span
                  role="status"
                  className="inline-flex items-center gap-1 rounded-md bg-[var(--tone-emerald-soft)] px-2 py-0.5 text-[11px] font-medium text-[var(--tone-emerald)]"
                >
                  <Check size={11} weight="bold" aria-hidden="true" />
                  <span>{zh ? '已保存' : 'Saved'}</span>
                </span>
              )}
            </div>
            <span className="truncate font-mono text-[11px] text-[var(--ink-muted)]" title={activeMemoryPath}>
              {activeMemoryPath ||
                (zh
                  ? '对话中使用 /learn 沉淀的长期偏好与规则将自动写入此处'
                  : 'Long-term rules distilled via /learn are persisted here automatically')}
            </span>
          </div>

          <button
            type="button"
            disabled={!onUpdateMemory || savingMemory || memoryDraft === activeMemoryValue}
            onClick={() => void handleSaveMemory()}
            data-testid="skills-save-memory-btn"
            className="rounded-lg bg-[var(--accent)] px-3.5 py-1.5 text-[12px] font-medium text-[var(--accent-contrast)] hover:bg-[var(--accent-hover)] disabled:opacity-35 disabled:cursor-not-allowed transition-colors cursor-pointer"
          >
            {savingMemory ? (zh ? '保存中…' : 'Saving…') : zh ? '保存记忆' : 'Save Memory'}
          </button>
        </div>

        <textarea
          rows={8}
          value={memoryDraft}
          disabled={!onUpdateMemory}
          onFocus={() => {
            memoryFocusedRef.current = true;
          }}
          onBlur={() => {
            memoryFocusedRef.current = false;
          }}
          onChange={(e) => {
            setMemoryDraft(e.target.value);
            if (memorySaved) {
              setMemorySaved(false);
            }
          }}
          placeholder={
            zh
              ? '- 始终使用中文回复并保持代码注释简洁\n- 禁止在本地运行耗时构建命令…'
              : '- Always keep diffs minimal and well-tested\n- Prefer TypeScript strict types…'
          }
          aria-label="MEMORY.md"
          className={`min-h-[160px] w-full resize-y px-3.5 py-2.5 font-mono text-[12.5px] leading-relaxed disabled:opacity-55 ${INPUT_FIELD_CLASS}`}
        />
      </section>
    </div>
  );
}
