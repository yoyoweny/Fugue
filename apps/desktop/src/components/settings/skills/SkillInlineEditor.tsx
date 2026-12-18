import { ArrowLeft } from '@phosphor-icons/react';
import type { EffectiveLocale } from '../../../i18n';
import { INPUT_FIELD_CLASS } from '../shared';
import type { EditingSkillDraft } from './types';

export interface SkillInlineEditorProps {
  locale: EffectiveLocale;
  draft: EditingSkillDraft;
  saving: boolean;
  onChangeDraft: (updater: (prev: EditingSkillDraft) => EditingSkillDraft) => void;
  onSave: () => Promise<void>;
  onCancel: () => void;
}

export function SkillInlineEditor({
  locale,
  draft,
  saving,
  onChangeDraft,
  onSave,
  onCancel
}: SkillInlineEditorProps) {
  const zh = locale === 'zh-CN';

  return (
    <div className="flex flex-col gap-6" data-testid="skills-inline-editor">
      <div className="flex items-center justify-between gap-3 border-b border-[var(--edge-whisper)] pb-3">
        <button
          type="button"
          onClick={onCancel}
          className="inline-flex items-center gap-1.5 rounded-md px-2 py-1 text-[12.5px] font-medium text-[var(--ink-secondary)] hover:bg-[var(--surface-hover)] hover:text-[var(--ink-primary)] transition-colors cursor-pointer"
        >
          <ArrowLeft size={14} weight="regular" aria-hidden="true" />
          <span>{zh ? '返回技能列表' : 'Back to Skills'}</span>
        </button>

        <button
          type="button"
          disabled={saving || !draft.name.trim() || !draft.content.trim()}
          onClick={() => void onSave()}
          className="inline-flex items-center gap-1.5 rounded-lg bg-[var(--accent)] px-3.5 py-1.5 text-[12.5px] font-medium text-[var(--accent-contrast)] hover:bg-[var(--accent-hover)] disabled:opacity-40 disabled:cursor-not-allowed transition-colors cursor-pointer"
        >
          <span>{saving ? (zh ? '保存中…' : 'Saving…') : zh ? '保存技能' : 'Save Skill'}</span>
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
            value={draft.name}
            onChange={(e) => onChangeDraft((prev) => ({ ...prev, name: e.target.value }))}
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
            value={draft.description}
            onChange={(e) => onChangeDraft((prev) => ({ ...prev, description: e.target.value }))}
            placeholder={zh ? '说明何时触发及核心目标' : 'When to apply and key goal'}
            className={`w-full px-3 py-2 text-[13px] ${INPUT_FIELD_CLASS}`}
          />
        </div>
      </div>

      <div className="flex flex-col gap-1.5">
        <label className="text-[12px] font-medium text-[var(--ink-secondary)]">SKILL.md</label>
        <textarea
          rows={14}
          value={draft.content}
          onChange={(e) => onChangeDraft((prev) => ({ ...prev, content: e.target.value }))}
          className={`min-h-[260px] w-full resize-y px-3.5 py-2.5 font-mono text-[12.5px] leading-relaxed ${INPUT_FIELD_CLASS}`}
        />
      </div>
    </div>
  );
}
