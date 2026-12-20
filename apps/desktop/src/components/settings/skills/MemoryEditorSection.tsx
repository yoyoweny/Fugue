import { useEffect, useRef, useState } from 'react';
import { Check } from '@phosphor-icons/react';
import type { SkillScope } from '@fugue/protocol';
import type { EffectiveLocale } from '../../../i18n';
import { INPUT_FIELD_CLASS } from '../shared';

export interface MemoryEditorSectionProps {
  locale: EffectiveLocale;
  scope: SkillScope;
  resetNonce: number;
  memoryValue: string;
  memoryPath?: string;
  canSave: boolean;
  onSaveMemory: (content: string) => Promise<boolean>;
}

export function MemoryEditorSection({
  locale,
  scope,
  resetNonce,
  memoryValue,
  memoryPath,
  canSave,
  onSaveMemory
}: MemoryEditorSectionProps) {
  const zh = locale === 'zh-CN';
  const [memoryDraft, setMemoryDraft] = useState(memoryValue);
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);
  const focusedRef = useRef(false);
  const savedTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    setSaved(false);
  }, [resetNonce, scope]);

  useEffect(() => {
    if (!focusedRef.current) {
      setMemoryDraft(memoryValue);
    }
  }, [memoryValue, scope]);

  useEffect(() => {
    return () => {
      if (savedTimerRef.current !== null) {
        clearTimeout(savedTimerRef.current);
      }
    };
  }, []);

  const handleSave = async () => {
    if (!canSave || saving || memoryDraft === memoryValue) {
      return;
    }
    setSaving(true);
    try {
      const ok = await onSaveMemory(memoryDraft);
      if (!ok) {
        return;
      }
      setSaved(true);
      if (savedTimerRef.current !== null) {
        clearTimeout(savedTimerRef.current);
      }
      savedTimerRef.current = setTimeout(() => {
        savedTimerRef.current = null;
        setSaved(false);
      }, 2_200);
    } finally {
      setSaving(false);
    }
  };

  return (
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
            {saved && (
              <span
                role="status"
                className="inline-flex items-center gap-1 rounded-md bg-[var(--tone-emerald-soft)] px-2 py-0.5 text-[11px] font-medium text-[var(--tone-emerald)]"
              >
                <Check size={11} weight="bold" aria-hidden="true" />
                <span>{zh ? '已保存' : 'Saved'}</span>
              </span>
            )}
          </div>
          <span className="truncate font-mono text-[11px] text-[var(--ink-muted)]" title={memoryPath}>
            {memoryPath ||
              (zh
                ? '对话中使用 /learn 沉淀的长期偏好与规则将自动写入此处'
                : 'Long-term rules distilled via /learn are persisted here automatically')}
          </span>
        </div>

        <button
          type="button"
          disabled={!canSave || saving || memoryDraft === memoryValue}
          onClick={() => void handleSave()}
          data-testid="skills-save-memory-btn"
          className="rounded-lg bg-[var(--accent)] px-3.5 py-1.5 text-[12px] font-medium text-[var(--accent-contrast)] hover:bg-[var(--accent-hover)] disabled:bg-[var(--surface-field)] disabled:text-[var(--ink-muted)] disabled:opacity-100 disabled:cursor-not-allowed transition-colors cursor-pointer"
        >
          {saving ? (zh ? '保存中…' : 'Saving…') : zh ? '保存记忆' : 'Save Memory'}
        </button>
      </div>

      <textarea
        rows={8}
        value={memoryDraft}
        disabled={!canSave}
        onFocus={() => {
          focusedRef.current = true;
        }}
        onBlur={() => {
          focusedRef.current = false;
        }}
        onChange={(e) => {
          setMemoryDraft(e.target.value);
          if (saved) {
            setSaved(false);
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
  );
}
