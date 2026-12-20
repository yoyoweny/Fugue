import { useEffect, useMemo, useState } from 'react';
import type {
  GeneralUserPreferences,
  MemoryUpdateRpcParams,
  MemoryUpdateRpcResult,
  PreferencesUpdateRpcParams,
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
import { getMessages, type EffectiveLocale } from '../../i18n';
import { Switch } from '../ui/Switch';
import { MemoryEditorSection } from './skills/MemoryEditorSection';
import { SkillInlineEditor } from './skills/SkillInlineEditor';
import { SkillListSection } from './skills/SkillListSection';
import {
  DEFAULT_NEW_SKILL_TEMPLATE_EN,
  DEFAULT_NEW_SKILL_TEMPLATE_ZH,
  type EditingSkillDraft,
  type ExternalImportSelection
} from './skills/types';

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
  generalPreferences?: GeneralUserPreferences;
  onUpdateGeneralPreferences?: (patch: PreferencesUpdateRpcParams) => Promise<void>;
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
  generalPreferences,
  onUpdateGeneralPreferences,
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
  const [editingSkill, setEditingSkill] = useState<EditingSkillDraft | null>(null);
  const [loadingSkillId, setLoadingSkillId] = useState<string | null>(null);
  const [savingSkill, setSavingSkill] = useState(false);
  const [togglingSkillId, setTogglingSkillId] = useState<string | null>(null);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [deletingSkillId, setDeletingSkillId] = useState<string | null>(null);
  const [importDrawerOpen, setImportDrawerOpen] = useState(false);
  const [importingExternal, setImportingExternal] = useState(false);
  const [importFeedback, setImportFeedback] = useState<string | null>(null);

  useEffect(() => {
    setEditingSkill(null);
    setConfirmDeleteId(null);
    setImportDrawerOpen(false);
    setImportFeedback(null);
    if (!hasProject) {
      setScope('global');
    }
    if (onRefreshSkills) {
      void Promise.resolve(onRefreshSkills(activeProjectId)).catch(() => undefined);
    }
  }, [resetNonce, activeProjectId, hasProject]);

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

  const handleRunExternalImport = async (selection: ExternalImportSelection) => {
    if (!onImportExternal || importingExternal) {
      return;
    }
    onError(null);
    setImportFeedback(null);
    setImportingExternal(true);
    try {
      const result = await onImportExternal({
        sources: selection.sources,
        targetScope: scope,
        ...(scope === 'project' && activeProjectId ? { projectId: activeProjectId } : {}),
        importSkills: selection.importSkills,
        importRules: selection.importRules,
        importMcp: selection.importMcp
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
              ? `已导入 ${result.importedSkills} 个技能、${result.importedRules} 条规则、${result.importedMcpServers} 个扩展工具。`
              : `Imported ${result.importedSkills} skill(s), ${result.importedRules} rule(s), and ${result.importedMcpServers} extension(s).`
          );
        }
      }
      setImportDrawerOpen(false);
      if (onRefreshSkills) {
        await Promise.resolve(onRefreshSkills(activeProjectId)).catch(() => undefined);
      }
    } catch (err) {
      onError(err instanceof Error ? err.message : String(err));
    } finally {
      setImportingExternal(false);
    }
  };

  const handleSaveMemory = async (content: string): Promise<boolean> => {
    if (!onUpdateMemory) {
      return false;
    }
    onError(null);
    try {
      await onUpdateMemory({
        scope,
        ...(scope === 'project' && activeProjectId ? { projectId: activeProjectId } : {}),
        content
      });
      return true;
    } catch (err) {
      onError(err instanceof Error ? err.message : String(err));
      return false;
    }
  };

  if (editingSkill) {
    return (
      <SkillInlineEditor
        locale={locale}
        draft={editingSkill}
        saving={savingSkill}
        onChangeDraft={(updater) => setEditingSkill((prev) => (prev ? updater(prev) : prev))}
        onSave={handleSaveSkill}
        onCancel={() => setEditingSkill(null)}
      />
    );
  }

  const m = getMessages(locale);
  const shareCrossEngineMemory = generalPreferences?.shareCrossEngineMemory !== false;

  return (
    <div className="flex flex-col gap-9" data-testid="skills-settings-panel">
      {/* Single-row flat switch per desktop-v1-spec §3.3 (zero nested cards) */}
      <div
        data-testid="cross-engine-memory-setting"
        className="flex items-center justify-between gap-4 border-b border-[var(--edge-whisper)] pb-4"
      >
        <div className="min-w-0 flex-1">
          <div className="text-[13px] font-medium text-[var(--ink-primary)]">
            {m.settings.shareCrossEngineMemoryLabel}
          </div>
          <p className="mt-0.5 text-[12px] text-[var(--ink-muted)]">
            {m.settings.shareCrossEngineMemoryDesc}
          </p>
        </div>
        <Switch
          testId="toggle-share-cross-engine-memory"
          checked={shareCrossEngineMemory}
          disabled={!onUpdateGeneralPreferences}
          onCheckedChange={(checked) => {
            onError(null);
            void Promise.resolve(
              onUpdateGeneralPreferences?.({ shareCrossEngineMemory: checked })
            ).catch((err) => onError(err instanceof Error ? err.message : String(err)));
          }}
          ariaLabel={m.settings.shareCrossEngineMemoryLabel}
        />
      </div>

      <SkillListSection
        locale={locale}
        scope={scope}
        hasProject={hasProject}
        activeProjectName={activeProjectName}
        scopedSkills={scopedSkills}
        loading={loading}
        canUpsert={Boolean(onUpsertSkill)}
        canToggle={Boolean(onToggleSkill)}
        canDelete={Boolean(onDeleteSkill)}
        canImport={Boolean(onImportExternal)}
        importDrawerOpen={importDrawerOpen}
        importingExternal={importingExternal}
        importFeedback={importFeedback}
        loadingSkillId={loadingSkillId}
        togglingSkillId={togglingSkillId}
        confirmDeleteId={confirmDeleteId}
        deletingSkillId={deletingSkillId}
        onChangeScope={(nextScope) => {
          setScope(nextScope);
          setConfirmDeleteId(null);
        }}
        onToggleImportDrawer={() => setImportDrawerOpen((prev) => !prev)}
        onCloseImportDrawer={() => setImportDrawerOpen(false)}
        onRunExternalImport={handleRunExternalImport}
        onDismissImportFeedback={() => setImportFeedback(null)}
        onCreateSkill={handleOpenCreateSkill}
        onEditSkill={handleOpenEditSkill}
        onToggleSkill={handleToggleSkill}
        onRequestDeleteSkill={setConfirmDeleteId}
        onConfirmDeleteSkill={handleConfirmDeleteSkill}
      />

      <MemoryEditorSection
        locale={locale}
        scope={scope}
        resetNonce={resetNonce}
        memoryValue={scope === 'project' ? projectMemory : globalMemory}
        memoryPath={scope === 'project' ? projectMemoryPath : globalMemoryPath}
        canSave={Boolean(onUpdateMemory)}
        onSaveMemory={handleSaveMemory}
      />
    </div>
  );
}
