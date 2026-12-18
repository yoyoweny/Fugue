import {
  CircleNotch,
  DownloadSimple,
  PencilSimple,
  Plus,
  Sparkle,
  Trash,
  X
} from '@phosphor-icons/react';
import type { SkillScope, SkillSummary } from '@fugue/protocol';
import type { EffectiveLocale } from '../../../i18n';
import { SegmentedControl } from '../../ui/SegmentedControl';
import { Switch } from '../../ui/Switch';
import { FLAT_SECTION_HEADING_CLASS } from '../shared';
import { ExternalSkillImportDrawer } from './ExternalSkillImportDrawer';
import {
  formatSkillProvenance,
  type ExternalImportSelection
} from './types';

export interface SkillListSectionProps {
  locale: EffectiveLocale;
  scope: SkillScope;
  hasProject: boolean;
  activeProjectName?: string;
  scopedSkills: readonly SkillSummary[];
  loading: boolean;
  canUpsert: boolean;
  canToggle: boolean;
  canDelete: boolean;
  canImport: boolean;
  importDrawerOpen: boolean;
  importingExternal: boolean;
  importFeedback: string | null;
  loadingSkillId: string | null;
  togglingSkillId: string | null;
  confirmDeleteId: string | null;
  deletingSkillId: string | null;
  onChangeScope: (scope: SkillScope) => void;
  onToggleImportDrawer: () => void;
  onCloseImportDrawer: () => void;
  onRunExternalImport: (selection: ExternalImportSelection) => Promise<void>;
  onDismissImportFeedback: () => void;
  onCreateSkill: () => void;
  onEditSkill: (skill: SkillSummary) => Promise<void>;
  onToggleSkill: (skill: SkillSummary, enabled: boolean) => Promise<void>;
  onRequestDeleteSkill: (skillId: string | null) => void;
  onConfirmDeleteSkill: (skill: SkillSummary) => Promise<void>;
}

export function SkillListSection({
  locale,
  scope,
  hasProject,
  activeProjectName,
  scopedSkills,
  loading,
  canUpsert,
  canToggle,
  canDelete,
  canImport,
  importDrawerOpen,
  importingExternal,
  importFeedback,
  loadingSkillId,
  togglingSkillId,
  confirmDeleteId,
  deletingSkillId,
  onChangeScope,
  onToggleImportDrawer,
  onCloseImportDrawer,
  onRunExternalImport,
  onDismissImportFeedback,
  onCreateSkill,
  onEditSkill,
  onToggleSkill,
  onRequestDeleteSkill,
  onConfirmDeleteSkill
}: SkillListSectionProps) {
  const zh = locale === 'zh-CN';

  return (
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
          onChange={onChangeScope}
        />

        <div className="flex flex-wrap items-center gap-2">
          {canImport && (
            <button
              type="button"
              disabled={importingExternal}
              onClick={onToggleImportDrawer}
              aria-expanded={importDrawerOpen}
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
                    ? '导入本机技能与扩展'
                    : 'Import Local Skills'}
              </span>
            </button>
          )}
          {canUpsert && (
            <button
              type="button"
              onClick={onCreateSkill}
              data-testid="skills-create-btn"
              className="inline-flex items-center gap-1.5 rounded-lg bg-[var(--accent)] px-3 py-1.5 text-[12px] font-medium text-[var(--accent-contrast)] hover:bg-[var(--accent-hover)] transition-colors cursor-pointer"
            >
              <Plus size={13} weight="bold" aria-hidden="true" />
              <span>{zh ? '新建技能' : 'New Skill'}</span>
            </button>
          )}
        </div>
      </div>

      <ExternalSkillImportDrawer
        locale={locale}
        open={importDrawerOpen}
        importing={importingExternal}
        onClose={onCloseImportDrawer}
        onConfirmImport={onRunExternalImport}
      />

      {importFeedback && (
        <div
          role="status"
          className="flex items-center justify-between gap-2 rounded-xl bg-[var(--tone-emerald-soft)] px-3.5 py-2.5 text-[12px] text-[var(--tone-emerald)]"
        >
          <span>{importFeedback}</span>
          <button
            type="button"
            aria-label={zh ? '关闭' : 'Close'}
            onClick={onDismissImportFeedback}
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
                ? '暂无技能。点击上方「新建技能」编写 SKILL.md，或导入本机已有技能。'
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
                    {canUpsert && (
                      <button
                        type="button"
                        disabled={loadingSkillId === skill.id}
                        aria-label={zh ? '编辑技能' : 'Edit skill'}
                        title={zh ? '编辑技能' : 'Edit skill'}
                        onClick={() => void onEditSkill(skill)}
                        className="inline-flex h-7 w-7 items-center justify-center rounded-md text-[var(--ink-muted)] hover:bg-[var(--surface-active)] hover:text-[var(--ink-primary)] disabled:opacity-45 transition-colors cursor-pointer"
                      >
                        <PencilSimple size={13} weight="regular" aria-hidden="true" />
                      </button>
                    )}

                    {canDelete &&
                      (isConfirming ? (
                        <span className="inline-flex items-center gap-1">
                          <button
                            type="button"
                            disabled={deletingSkillId === skill.id}
                            onClick={() => void onConfirmDeleteSkill(skill)}
                            className="rounded-md bg-[var(--tone-rose-soft)] px-2 py-1 text-[11px] font-medium text-[var(--tone-rose)] hover:brightness-105 disabled:opacity-45 cursor-pointer"
                          >
                            {zh ? '确认删除' : 'Delete'}
                          </button>
                          <button
                            type="button"
                            disabled={deletingSkillId === skill.id}
                            onClick={() => onRequestDeleteSkill(null)}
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
                          onClick={() => onRequestDeleteSkill(skill.id)}
                          className="inline-flex h-7 w-7 items-center justify-center rounded-md text-[var(--ink-muted)] hover:bg-[var(--tone-rose-soft)] hover:text-[var(--tone-rose)] transition-colors cursor-pointer"
                        >
                          <Trash size={13} weight="regular" aria-hidden="true" />
                        </button>
                      ))}

                    <Switch
                      checked={skill.enabled}
                      disabled={!canToggle || togglingSkillId === skill.id}
                      ariaLabel={`${skill.name} ${skill.enabled ? (zh ? '已启用' : 'Enabled') : zh ? '已禁用' : 'Disabled'}`}
                      onCheckedChange={(checked) => void onToggleSkill(skill, checked)}
                    />
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}
