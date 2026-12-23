import { FileText, FolderSimple } from '@phosphor-icons/react';
import type { EffectiveLocale, Messages } from '../../../i18n';
import { EngineBrandIcon } from '../../ui/EngineBrandIcon';
import type { SlashCommandItem } from './constants';
import type { UnifiedMentionCandidate } from './mentions';

export interface ComposerPopoversProps {
  locale: EffectiveLocale;
  m: Messages;
  showSlashPopover: boolean;
  slashCommands: readonly SlashCommandItem[];
  slashActiveIdx: number;
  onSlashHover: (index: number) => void;
  onSelectSlashCommand: (cmd: SlashCommandItem) => void;
  showMentionPopover: boolean;
  mentionCandidates: readonly UnifiedMentionCandidate[];
  mentionActiveIdx: number;
  onMentionHover: (index: number) => void;
  onSelectMention: (candidate: UnifiedMentionCandidate) => void;
}

export function ComposerPopovers({
  locale,
  m,
  showSlashPopover,
  slashCommands,
  slashActiveIdx,
  onSlashHover,
  onSelectSlashCommand,
  showMentionPopover,
  mentionCandidates,
  mentionActiveIdx,
  onMentionHover,
  onSelectMention
}: ComposerPopoversProps) {
  const agentItems = showMentionPopover
    ? mentionCandidates.filter((c) => c.kind === 'agent')
    : [];
  const fileItems = showMentionPopover
    ? mentionCandidates.filter((c) => c.kind === 'file')
    : [];

  const renderMentionOption = (candidate: UnifiedMentionCandidate, idx: number) => {
    const isActive = idx === mentionActiveIdx;
    return (
      <button
        key={candidate.id}
        type="button"
        role="option"
        aria-selected={isActive}
        onMouseEnter={() => onMentionHover(idx)}
        onMouseDown={(e) => {
          e.preventDefault();
          onSelectMention(candidate);
        }}
        className={`flex h-[34px] w-full items-center gap-2 rounded-[7px] px-2 text-left transition-colors cursor-pointer ${
          isActive
            ? 'bg-[var(--surface-active)] text-[var(--ink-primary)]'
            : 'text-[var(--ink-secondary)] hover:bg-[var(--surface-hover)] hover:text-[var(--ink-primary)]'
        }`}
      >
        {candidate.kind === 'agent' ? (
          <EngineBrandIcon
            engine={candidate.engineType}
            size={14}
            className="shrink-0 text-[var(--accent-ink)]"
          />
        ) : candidate.entry.type === 'directory' ? (
          <FolderSimple size={14} weight="regular" className="shrink-0 text-[var(--ink-muted)]" aria-hidden="true" />
        ) : (
          <FileText size={14} weight="regular" className="shrink-0 text-[var(--ink-muted)]" aria-hidden="true" />
        )}
        <span className="shrink-0 text-[12.5px] font-medium text-[var(--ink-primary)]">
          {candidate.kind === 'agent' ? `@${candidate.label}` : candidate.label}
        </span>
        {candidate.subtitle && (
          <span className="min-w-0 flex-1 truncate font-mono text-[11px] text-[var(--ink-muted)]">
            {candidate.subtitle}
          </span>
        )}
      </button>
    );
  };

  return (
    <>
      {showSlashPopover && (
        <div
          role="listbox"
          data-testid="slash-command-popover"
          aria-label={m.composer.quickCommandsLabel}
          className="fg-popover-menu absolute bottom-[calc(100%+8px)] left-0 z-30 w-[320px] p-1.5 ring-1 ring-inset ring-[var(--edge-subtle)]"
        >
          {slashCommands.map((cmd, idx) => {
            const isActive = idx === slashActiveIdx;
            return (
              <button
                key={cmd.id}
                type="button"
                role="option"
                aria-selected={isActive}
                onMouseEnter={() => onSlashHover(idx)}
                onMouseDown={(e) => {
                  e.preventDefault();
                  onSelectSlashCommand(cmd);
                }}
                className={`flex h-[34px] w-full items-center gap-2.5 rounded-[7px] px-2.5 text-left transition-colors cursor-pointer ${
                  isActive
                    ? 'bg-[var(--surface-active)] text-[var(--ink-primary)]'
                    : 'text-[var(--ink-secondary)] hover:bg-[var(--surface-hover)] hover:text-[var(--ink-primary)]'
                }`}
              >
                <span className="shrink-0 font-mono text-[12.5px] font-semibold text-[var(--ink-primary)]">
                  {cmd.command}
                </span>
                <span className="min-w-0 flex-1 truncate text-[12px] text-[var(--ink-muted)]">
                  {cmd.description}
                </span>
              </button>
            );
          })}
        </div>
      )}

      {showMentionPopover && (
        <div
          role="listbox"
          data-testid="at-file-popover"
          aria-label={
            locale === 'zh-CN' ? '提及协作 Agent 或工作区文件' : 'Mention agent or workspace file'
          }
          className="fg-popover-menu absolute bottom-[calc(100%+8px)] left-0 z-30 flex max-h-[260px] w-[340px] flex-col overflow-hidden ring-1 ring-inset ring-[var(--edge-subtle)]"
        >
          <div className="flex-1 overflow-y-auto p-1">
            {mentionCandidates.length === 0 ? (
              <div className="px-2.5 py-3 text-center text-[12px] text-[var(--ink-muted)]">
                {m.composer.fileMentionEmpty}
              </div>
            ) : (
              <>
                {agentItems.length > 0 && (
                  <div>
                    <div className="px-2 pt-1 pb-0.5 text-[10.5px] font-medium text-[var(--ink-muted)] select-none">
                      {locale === 'zh-CN' ? '协作 Agent' : 'Peer Agents'}
                    </div>
                    {agentItems.map((item, i) => renderMentionOption(item, i))}
                  </div>
                )}
                {agentItems.length > 0 && fileItems.length > 0 && (
                  <div className="my-1 h-px bg-[var(--edge-whisper)]" />
                )}
                {fileItems.length > 0 && (
                  <div>
                    <div className="px-2 pt-1 pb-0.5 text-[10.5px] font-medium text-[var(--ink-muted)] select-none">
                      {locale === 'zh-CN' ? '工作区文件' : 'Workspace Files'}
                    </div>
                    {fileItems.map((item, i) => renderMentionOption(item, agentItems.length + i))}
                  </div>
                )}
              </>
            )}
          </div>
          <div className="border-t border-[var(--edge-whisper)] px-2.5 py-1 text-[10.5px] text-[var(--ink-muted)] select-none">
            {locale === 'zh-CN'
              ? '↑↓ 选择 · Enter / Tab 插入 · Esc 关闭'
              : '↑↓ Select · Enter / Tab Insert · Esc Close'}
          </div>
        </div>
      )}
    </>
  );
}
