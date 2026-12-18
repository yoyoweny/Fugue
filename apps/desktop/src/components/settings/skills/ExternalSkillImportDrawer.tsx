import { useState } from 'react';
import { CircleNotch, DownloadSimple, X } from '@phosphor-icons/react';
import type { ExternalSkillImportSource } from '@fugue/protocol';
import type { EffectiveLocale } from '../../../i18n';
import {
  ALL_EXTERNAL_IMPORT_SOURCES,
  type ExternalImportSelection
} from './types';

export interface ExternalSkillImportDrawerProps {
  locale: EffectiveLocale;
  open: boolean;
  importing: boolean;
  onClose: () => void;
  onConfirmImport: (selection: ExternalImportSelection) => Promise<void>;
}

const SOURCE_LABELS: Record<ExternalSkillImportSource, string> = {
  antigravity: 'Antigravity',
  claude: 'Claude Code',
  codex: 'Codex',
  cursor: 'Cursor'
};

export function ExternalSkillImportDrawer({
  locale,
  open,
  importing,
  onClose,
  onConfirmImport
}: ExternalSkillImportDrawerProps) {
  const zh = locale === 'zh-CN';
  const [selectedSources, setSelectedSources] = useState<ExternalSkillImportSource[]>([
    ...ALL_EXTERNAL_IMPORT_SOURCES
  ]);
  const [importSkills, setImportSkills] = useState(true);
  const [importRules, setImportRules] = useState(true);
  const [importMcp, setImportMcp] = useState(true);

  if (!open) {
    return null;
  }

  const toggleSource = (source: ExternalSkillImportSource) => {
    setSelectedSources((prev) =>
      prev.includes(source) ? prev.filter((item) => item !== source) : [...prev, source]
    );
  };

  const canRun =
    !importing &&
    selectedSources.length > 0 &&
    (importSkills || importRules || importMcp);

  return (
    <div
      data-testid="skills-import-drawer"
      className="flex flex-col gap-3.5 rounded-xl bg-[var(--surface-field)] px-4 py-3.5"
    >
      <div className="flex items-start justify-between gap-3">
        <div className="flex flex-col gap-0.5">
          <span className="text-[13px] font-medium text-[var(--ink-primary)]">
            {zh ? '从本机工具导入技能与配置' : 'Import Local Skills & Configs'}
          </span>
          <span className="text-[11.5px] leading-relaxed text-[var(--ink-muted)]">
            {zh
              ? '仅在点击「开始扫描导入」时读取所选目录，绝不在启动时自动探测。'
              : 'Selected local directories are scanned strictly on demand with zero startup probing.'}
          </span>
        </div>
        <button
          type="button"
          aria-label={zh ? '收起导入面板' : 'Close import panel'}
          onClick={onClose}
          className="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-md text-[var(--ink-muted)] hover:bg-[var(--surface-active)] hover:text-[var(--ink-primary)] transition-colors cursor-pointer"
        >
          <X size={12} weight="bold" aria-hidden="true" />
        </button>
      </div>

      <div className="flex flex-col gap-2">
        <span className="text-[11.5px] font-medium text-[var(--ink-secondary)]">
          {zh ? '扫描来源' : 'Sources'}
        </span>
        <div className="flex flex-wrap gap-1.5">
          {ALL_EXTERNAL_IMPORT_SOURCES.map((source) => {
            const active = selectedSources.includes(source);
            return (
              <button
                key={source}
                type="button"
                aria-pressed={active}
                onClick={() => toggleSource(source)}
                className={`rounded-lg px-2.5 py-1 text-[12px] font-medium transition-colors cursor-pointer ${
                  active
                    ? 'bg-[var(--accent)] text-[var(--accent-contrast)]'
                    : 'bg-[var(--surface-canvas)] text-[var(--ink-secondary)] hover:text-[var(--ink-primary)]'
                }`}
              >
                {SOURCE_LABELS[source]}
              </button>
            );
          })}
        </div>
      </div>

      <div className="flex flex-wrap items-center justify-between gap-3 border-t border-[var(--edge-whisper)] pt-3">
        <div className="flex flex-wrap items-center gap-3 text-[12px] text-[var(--ink-secondary)]">
          <label className="inline-flex items-center gap-1.5 cursor-pointer">
            <input
              type="checkbox"
              checked={importSkills}
              onChange={(e) => setImportSkills(e.target.checked)}
            />
            <span>{zh ? 'SKILL.md 技能' : 'SKILL.md skills'}</span>
          </label>
          <label className="inline-flex items-center gap-1.5 cursor-pointer">
            <input
              type="checkbox"
              checked={importRules}
              onChange={(e) => setImportRules(e.target.checked)}
            />
            <span>{zh ? '规则与记忆' : 'Rules & memory'}</span>
          </label>
          <label className="inline-flex items-center gap-1.5 cursor-pointer">
            <input
              type="checkbox"
              checked={importMcp}
              onChange={(e) => setImportMcp(e.target.checked)}
            />
            <span>{zh ? '扩展工具 (MCP)' : 'Extensions (MCP)'}</span>
          </label>
        </div>

        <button
          type="button"
          disabled={!canRun}
          onClick={() =>
            void onConfirmImport({
              sources: selectedSources,
              importSkills,
              importRules,
              importMcp
            })
          }
          className="inline-flex items-center gap-1.5 rounded-lg bg-[var(--accent)] px-3.5 py-1.5 text-[12px] font-medium text-[var(--accent-contrast)] hover:bg-[var(--accent-hover)] disabled:opacity-40 disabled:cursor-not-allowed transition-colors cursor-pointer"
        >
          {importing ? (
            <CircleNotch size={13} weight="bold" className="animate-spin" aria-hidden="true" />
          ) : (
            <DownloadSimple size={13} weight="regular" aria-hidden="true" />
          )}
          <span>
            {importing
              ? zh
                ? '正在扫描导入…'
                : 'Importing…'
              : zh
                ? '开始扫描导入'
                : 'Scan & Import'}
          </span>
        </button>
      </div>
    </div>
  );
}
