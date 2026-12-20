import { ArrowsClockwise, Key, MagnifyingGlass } from '@phosphor-icons/react';
import type { ProjectInspectGitRpcResult, ProjectWorkspace } from '@fugue/protocol';
import type { Messages } from '../../i18n';
import type { AcpScanSummary } from '../../state/workbench-store';
import { FugueMark } from '../ui/FugueMark';
import { ChatStageHeader } from './ChatStageHeader';
import type { StageViewState } from './types';

export interface EmptyAndDraftStageProps {
  stageState: Exclude<StageViewState, 'active-thread'>;
  m: Messages;
  boundProject: ProjectWorkspace | null;
  branchName?: string | null;
  draftProjectGit?: ProjectInspectGitRpcResult;
  draftProjectGitLoading: boolean;
  isComposerLocked: boolean;
  acpScanning?: boolean;
  acpScanSummary?: AcpScanSummary | null;
  onScanLocalAgents?: () => void;
  onOpenSettings: () => void;
  onOpenAccountSync?: () => void;
  onInstantStarter: (prompt: string) => void;
  onPrefillStarter: (prompt: string) => void;
}

/**
 * Strict State 1 (Cold Empty · Option A) and State 2 (Ready Draft) main stage per `desktop-v1-spec.zh-CN.md` §3.2:
 * - State 1: centered 40px FugueMark + "连接本机智能体或模型" + ONLY 2 buttons (一键扫描本机智能体 / 添加 API 密钥或登录账号)
 * - State 2: centered 32px FugueMark + "有什么可以帮你？" + at most 3 soft borderless suggestion pills
 */
export function EmptyAndDraftStage({
  stageState,
  m,
  boundProject,
  branchName,
  draftProjectGit,
  draftProjectGitLoading,
  isComposerLocked,
  acpScanning = false,
  acpScanSummary = null,
  onScanLocalAgents,
  onOpenSettings,
  onOpenAccountSync,
  onInstantStarter,
  onPrefillStarter
}: EmptyAndDraftStageProps) {
  if (stageState === 'cold-empty') {
    const showEmptyScanResult = Boolean(!acpScanning && acpScanSummary && acpScanSummary.readyCount === 0);
    const authNeededNames = acpScanSummary?.authRequiredAgents.map((a) => a.displayName).join(' / ');
    return (
      <section
        data-testid="cold-empty-stage"
        data-stage-state="cold-empty"
        className="flex h-full min-h-[300px] flex-col items-center justify-center px-6 pb-10 text-center"
      >
        <div className="flex max-w-[460px] flex-col items-center">
          <div className="text-[var(--ink-primary)]">
            <FugueMark size={40} />
          </div>
          <h1 className="mt-4 text-balance text-[20px] font-semibold tracking-[-0.02em] text-[var(--ink-primary)]">
            {m.stage.connectModelToStart}
          </h1>
          <div
            data-testid="cold-empty-actions"
            className="mt-6 flex flex-wrap items-center justify-center gap-2.5"
          >
            <button
              type="button"
              data-testid="cold-empty-scan-btn"
              disabled={acpScanning}
              onClick={onScanLocalAgents ?? onOpenSettings}
              className="inline-flex items-center gap-2 rounded-lg bg-[var(--accent)] px-4 py-2 text-[13px] font-medium text-[var(--accent-contrast)] hover:bg-[var(--accent-hover)] disabled:opacity-60 transition-colors cursor-pointer"
            >
              {acpScanning ? (
                <ArrowsClockwise size={14} weight="regular" className="animate-spin" aria-hidden="true" />
              ) : (
                <MagnifyingGlass size={14} weight="bold" aria-hidden="true" />
              )}
              <span>{acpScanning ? m.stage.scanningLocalAgents : m.stage.scanLocalAgents}</span>
            </button>
            <button
              type="button"
              data-testid="cold-empty-configure-btn"
              onClick={onOpenSettings}
              className="inline-flex items-center gap-1.5 rounded-lg bg-[var(--surface-field)] px-4 py-2 text-[13px] font-medium text-[var(--ink-primary)] hover:bg-[var(--surface-active)] transition-colors cursor-pointer"
            >
              <Key size={14} weight="regular" aria-hidden="true" />
              <span>{m.stage.addApiKeyOrSignIn}</span>
            </button>
          </div>
          {showEmptyScanResult && (
            <p
              role="status"
              data-testid="cold-empty-scan-result"
              className="mt-4 max-w-[400px] text-[12.5px] leading-relaxed text-[var(--ink-secondary)]"
            >
              {authNeededNames
                ? m.stage.scanAuthRequiredHint(authNeededNames)
                : m.stage.scanNoneFoundHint}{' '}
              {onOpenAccountSync && (
                <button
                  type="button"
                  data-testid="cold-empty-inline-signin-link"
                  onClick={onOpenAccountSync}
                  className="font-medium text-[var(--accent-ink)] hover:underline cursor-pointer"
                >
                  {m.stage.signInToSyncConfig}
                </button>
              )}
            </p>
          )}
        </div>
      </section>
    );
  }

  // State 2 · Ready Draft: at most 3 soft borderless suggestion pills
  const suggestions = boundProject
    ? ([
        {
          key: 'exploreProject',
          title: m.stage.projectStarters.exploreProject.title,
          prompt: m.stage.projectStarters.exploreProject.prompt,
          instant: true
        },
        {
          key: 'reviewRecentChanges',
          title: m.stage.projectStarters.reviewRecentChanges.title,
          prompt: m.stage.projectStarters.reviewRecentChanges.prompt,
          instant: true
        },
        {
          key: 'diagnoseBug',
          title: m.stage.projectStarters.diagnoseBug.title,
          prompt: m.stage.projectStarters.diagnoseBug.prompt,
          instant: false
        }
      ] as const)
    : ([
        {
          key: 'compareArchitectures',
          title: m.stage.standaloneStarters.compareArchitectures.title,
          prompt: m.stage.standaloneStarters.compareArchitectures.prompt,
          instant: false
        },
        {
          key: 'reviewRefactor',
          title: m.stage.standaloneStarters.reviewRefactor.title,
          prompt: m.stage.standaloneStarters.reviewRefactor.prompt,
          instant: false
        },
        {
          key: 'explainError',
          title: m.stage.standaloneStarters.explainError.title,
          prompt: m.stage.standaloneStarters.explainError.prompt,
          instant: false
        }
      ] as const);

  return (
    <section
      data-testid="ready-draft-stage"
      data-stage-state="ready-draft"
      className="flex h-full min-h-[260px] flex-col items-center justify-center px-6 pb-6 text-center"
    >
      <div className="flex w-full max-w-[580px] flex-col items-center">
        <ChatStageHeader
          project={boundProject}
          branchName={branchName}
          projectGit={draftProjectGit}
          projectGitLoading={draftProjectGitLoading}
          m={m}
        />

        <div className="text-[var(--ink-primary)]">
          <FugueMark size={32} />
        </div>

        <h1 className="mt-3.5 text-balance text-[22px] font-semibold tracking-[-0.025em] text-[var(--ink-primary)]">
          {m.stage.howCanIHelp}
        </h1>

        <div className="mt-5 flex flex-wrap items-center justify-center gap-2">
          {suggestions.map((item) => (
            <button
              key={item.key}
              type="button"
              data-testid="draft-suggestion-pill"
              disabled={item.instant && isComposerLocked}
              onClick={() => {
                if (item.instant) {
                  onInstantStarter(item.prompt);
                } else {
                  onPrefillStarter(item.prompt);
                }
              }}
              className="inline-flex items-center rounded-full bg-[var(--surface-rail)] px-3.5 py-1.5 text-[12.5px] text-[var(--ink-secondary)] hover:bg-[var(--surface-field)] hover:text-[var(--ink-primary)] disabled:opacity-50 disabled:cursor-not-allowed transition-colors cursor-pointer"
            >
              <span>{item.title}</span>
            </button>
          ))}
        </div>
      </div>
    </section>
  );
}
