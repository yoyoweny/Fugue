import {
  ArrowsClockwise,
  FolderPlus,
  Key,
  MagnifyingGlass,
  NotePencil
} from '@phosphor-icons/react';
import { FugueMark } from '../components/ui/FugueMark';
import type { Messages } from '../i18n';
import type { AcpScanSummary } from '../state/workbench-store';

export interface ColdEmptyStageProps {
  m: Messages;
  scanning?: boolean;
  scanSummary?: AcpScanSummary | null;
  onScanLocalAgents?: () => void;
  onConfigureModel: () => void;
  onOpenAccountSync: () => void;
}

/**
 * State 1 · Cold Empty (§3.2 · Option A Zero-Unsolicited-Probe):
 * Centered 40px FugueMark + title ("连接本机智能体或模型") + strictly 2 action buttons:
 * 1) Primary: 一键扫描本机智能体 (explicit user authorization -> DSH-first preselect)
 * 2) Secondary: 添加 API 密钥或登录账号
 */
export function ColdEmptyStage({
  m,
  scanning = false,
  scanSummary = null,
  onScanLocalAgents,
  onConfigureModel,
  onOpenAccountSync
}: ColdEmptyStageProps) {
  const showEmptyScanResult = Boolean(!scanning && scanSummary && scanSummary.readyCount === 0);
  const authNeededNames = scanSummary?.authRequiredAgents.map((a) => a.displayName).join(' / ');

  return (
    <section
      data-testid="stage-cold-empty"
      className="flex flex-1 flex-col items-center justify-center px-8 pb-16 text-center"
    >
      <div className="flex max-w-[460px] flex-col items-center gap-4">
        <FugueMark size={40} className="text-[var(--ink-primary)]" />
        <h2 className="text-balance text-[20px] font-semibold tracking-[-0.02em] text-[var(--ink-primary)]">
          {m.stage.connectModelToStart}
        </h2>
        <div
          data-testid="cold-empty-actions"
          className="mt-1 flex flex-wrap items-center justify-center gap-2.5"
        >
          <button
            type="button"
            data-testid="cold-empty-scan-btn"
            disabled={scanning}
            onClick={onScanLocalAgents ?? onConfigureModel}
            className="inline-flex items-center gap-2 rounded-lg bg-[var(--accent)] px-4 py-2 text-[13px] font-medium text-[var(--accent-contrast)] hover:bg-[var(--accent-hover)] disabled:opacity-60 transition-colors cursor-pointer"
          >
            {scanning ? (
              <ArrowsClockwise size={14} weight="regular" className="animate-spin" aria-hidden="true" />
            ) : (
              <MagnifyingGlass size={14} weight="bold" aria-hidden="true" />
            )}
            <span>{scanning ? m.stage.scanningLocalAgents : m.stage.scanLocalAgents}</span>
          </button>
          <button
            type="button"
            data-testid="cold-empty-configure-btn"
            onClick={onConfigureModel}
            className="inline-flex items-center gap-1.5 rounded-lg bg-[var(--surface-field)] px-3.5 py-2 text-[13px] font-medium text-[var(--ink-primary)] hover:bg-[var(--surface-active)] transition-colors cursor-pointer"
          >
            <Key size={14} weight="regular" aria-hidden="true" />
            <span>{m.stage.addApiKeyOrSignIn}</span>
          </button>
        </div>

        {showEmptyScanResult && (
          <p
            role="status"
            data-testid="cold-empty-scan-result"
            className="mt-1 max-w-[400px] text-[12.5px] leading-relaxed text-[var(--ink-secondary)]"
          >
            {authNeededNames
              ? m.stage.scanAuthRequiredHint(authNeededNames)
              : m.stage.scanNoneFoundHint}{' '}
            <button
              type="button"
              data-testid="cold-empty-inline-signin-link"
              onClick={onOpenAccountSync}
              className="font-medium text-[var(--accent-ink)] hover:underline cursor-pointer"
            >
              {m.stage.signInToSyncConfig}
            </button>
          </p>
        )}
      </div>
    </section>
  );
}

export interface ReadyIdleStageProps {
  m: Messages;
  onStartNewChat: () => void;
  onAddProject: () => void;
}

/**
 * State 2 · Ready Idle (§3.2):
 * Centered 32px FugueMark + prompt ("How can I help?") + lightweight actions.
 */
export function ReadyIdleStage({ m, onStartNewChat, onAddProject }: ReadyIdleStageProps) {
  return (
    <section
      data-testid="stage-ready-idle"
      className="flex flex-1 flex-col items-center justify-center px-8 pb-16 text-center"
    >
      <div className="flex max-w-[380px] flex-col items-center gap-5">
        <FugueMark size={32} className="text-[var(--ink-primary)]" />
        <h2 className="text-balance text-[20px] font-semibold tracking-[-0.02em] text-[var(--ink-primary)]">
          {m.stage.howCanIHelp}
        </h2>
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={onStartNewChat}
            className="inline-flex items-center gap-1.5 rounded-lg bg-[var(--surface-field)] px-3.5 py-2 text-[13px] font-medium text-[var(--ink-primary)] hover:bg-[var(--surface-active)] transition-colors cursor-pointer"
          >
            <NotePencil size={15} weight="regular" aria-hidden="true" />
            <span>{m.sidebar.newChat}</span>
          </button>
          <button
            type="button"
            onClick={onAddProject}
            className="inline-flex items-center gap-1.5 rounded-lg px-3.5 py-2 text-[13px] font-medium text-[var(--ink-secondary)] hover:bg-[var(--surface-hover)] hover:text-[var(--ink-primary)] transition-colors cursor-pointer"
          >
            <FolderPlus size={15} weight="regular" aria-hidden="true" />
            <span>{m.stage.idleAddProject}</span>
          </button>
        </div>
      </div>
    </section>
  );
}
