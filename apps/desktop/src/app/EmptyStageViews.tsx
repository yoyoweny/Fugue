import {
  ArrowsClockwise,
  FolderPlus,
  Key,
  MagnifyingGlass,
  NotePencil
} from '@phosphor-icons/react';
import { ColdEmptyBrandMatrix } from '../components/ui/ColdEmptyBrandMatrix';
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
  const isZh = m.stage.scanLocalAgents.includes('扫描');

  return (
    <section
      data-testid="stage-cold-empty"
      className="flex flex-1 flex-col items-center justify-center px-8 pb-16 text-center"
    >
      <div className="flex w-full max-w-[600px] flex-col items-center">
        <div className="inline-flex h-12 w-12 items-center justify-center rounded-[14px] bg-[var(--surface-elevated)] text-[var(--ink-primary)] ring-1 ring-inset ring-[var(--edge-whisper)] shadow-[var(--shadow-composer)]">
          <FugueMark size={24} />
        </div>
        <h2 className="font-editorial mt-5 text-balance text-[26px] font-semibold tracking-[-0.02em] text-[var(--ink-primary)]">
          {isZh ? '今天想推进什么？' : 'What would you like to build today?'}
        </h2>
        <p className="mt-2 max-w-[440px] text-[13.5px] leading-relaxed text-[var(--ink-secondary)]">
          {m.stage.connectModelToStart}
        </p>

        <ColdEmptyBrandMatrix isZh={isZh} />

        <div
          data-testid="cold-empty-actions"
          className="mt-6 flex flex-wrap items-center justify-center gap-3"
        >
          <button
            type="button"
            data-testid="cold-empty-scan-btn"
            disabled={scanning}
            onClick={onScanLocalAgents ?? onConfigureModel}
            className="inline-flex items-center gap-2 rounded-full bg-[var(--accent)] px-5 py-2.5 text-[13px] font-medium text-[var(--accent-contrast)] shadow-[inset_0_1px_0_rgba(255,255,255,0.22),0_4px_14px_rgba(178,82,43,0.24)] hover:bg-[var(--accent-hover)] disabled:opacity-60 transition-colors duration-150 cursor-pointer"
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
            className="inline-flex items-center gap-1.5 rounded-full bg-[var(--surface-elevated)] px-5 py-2.5 text-[13px] font-medium text-[var(--ink-primary)] ring-1 ring-inset ring-[var(--edge-subtle)] hover:bg-[var(--surface-field)] transition-colors duration-150 cursor-pointer"
          >
            <Key size={14} weight="regular" aria-hidden="true" />
            <span>{m.stage.addApiKeyOrSignIn}</span>
          </button>
        </div>

        {showEmptyScanResult && (
          <p
            role="status"
            data-testid="cold-empty-scan-result"
            className="mt-4 max-w-[420px] text-[12.5px] leading-relaxed text-[var(--ink-secondary)]"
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
      <div className="flex max-w-[420px] flex-col items-center gap-5">
        <div className="inline-flex h-11 w-11 items-center justify-center rounded-[13px] bg-[var(--surface-elevated)] text-[var(--ink-primary)] ring-1 ring-inset ring-[var(--edge-whisper)] shadow-[var(--shadow-composer)]">
          <FugueMark size={22} />
        </div>
        <h2 className="font-editorial text-balance text-[24px] font-semibold tracking-[-0.02em] text-[var(--ink-primary)]">
          {m.stage.howCanIHelp}
        </h2>
        <div className="flex items-center gap-2.5">
          <button
            type="button"
            onClick={onStartNewChat}
            className="inline-flex items-center gap-1.5 rounded-full bg-[var(--surface-elevated)] px-4 py-2 text-[13px] font-medium text-[var(--ink-primary)] ring-1 ring-inset ring-[var(--edge-subtle)] hover:bg-[var(--surface-field)] transition-colors duration-150 cursor-pointer"
          >
            <NotePencil size={15} weight="regular" aria-hidden="true" />
            <span>{m.sidebar.newChat}</span>
          </button>
          <button
            type="button"
            onClick={onAddProject}
            className="inline-flex items-center gap-1.5 rounded-full px-4 py-2 text-[13px] font-medium text-[var(--ink-secondary)] hover:bg-[var(--surface-hover)] hover:text-[var(--ink-primary)] transition-colors duration-150 cursor-pointer"
          >
            <FolderPlus size={15} weight="regular" aria-hidden="true" />
            <span>{m.stage.idleAddProject}</span>
          </button>
        </div>
      </div>
    </section>
  );
}
