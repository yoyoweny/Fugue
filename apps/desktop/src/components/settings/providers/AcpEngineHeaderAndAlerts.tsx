import { useState } from 'react';
import { ArrowClockwise, Check, Copy, Trash } from '@phosphor-icons/react';
import type { AcpAgentDescriptor, AcpAgentInstallState } from '@fugue/protocol';
import { getMessages, type EffectiveLocale } from '../../../i18n';
import type { AcpPresetHealthView } from '../../../state/workbench-store';
import { EngineBrandIcon } from '../../ui/EngineBrandIcon';
import { Switch } from '../../ui/Switch';
import type { AcpHealthBadgeMeta } from './acp-health';

export interface AcpEngineHeaderProps {
  locale: EffectiveLocale;
  engineKey: string;
  displayName: string;
  descriptor?: AcpAgentDescriptor;
  health: AcpPresetHealthView;
  badge: AcpHealthBadgeMeta;
  installState?: AcpAgentInstallState;
  installable: boolean;
  isTaskBusy: boolean;
  isCustom: boolean;
  enabled: boolean;
  busy: boolean;
  removing: boolean;
  canConfigure: boolean;
  canRemove: boolean;
  onConfigure: (nextEnabled: boolean, probeNow: boolean) => Promise<void>;
  onRemoveCustom: () => Promise<void>;
  onInstallAgent?: () => Promise<void>;
  onUpdateAgent?: () => Promise<void>;
  onCancelAgentTask?: () => Promise<void>;
}

export function AcpEngineHeader({
  locale,
  engineKey,
  displayName,
  descriptor,
  health,
  badge,
  installState,
  installable,
  isTaskBusy,
  isCustom,
  enabled,
  busy,
  removing,
  canConfigure,
  canRemove,
  onConfigure,
  onRemoveCustom,
  onInstallAgent,
  onUpdateAgent,
  onCancelAgentTask
}: AcpEngineHeaderProps) {
  const m = getMessages(locale);
  const zh = locale === 'zh-CN';

  const statusDotClass =
    health.status === 'available' && !health.quotaExhausted
      ? 'bg-[var(--tone-emerald)]'
      : health.status === 'error'
        ? 'bg-[var(--tone-rose)]'
        : health.status === 'disabled'
          ? 'bg-[var(--ink-muted)] opacity-50'
          : 'bg-[var(--tone-amber)]';

  const ver = descriptor?.installedVersion?.trim();
  const verPrefix = ver ? `v${ver.replace(/^v/i, '')} · ` : '';
  const versionSourcePill =
    installState === 'not_installed' || installState === 'installing'
      ? zh
        ? '本机智能体 · 未安装'
        : 'Local Agent · Not installed'
      : installState === 'installed_external'
        ? `${verPrefix}${zh ? '本机已有' : 'Installed locally'}`
        : installState === 'installed_managed' ||
            installState === 'updating' ||
            installState === 'uninstalling'
          ? `${verPrefix}${zh ? 'Fugue 托管' : 'Managed by Fugue'}`
          : null;

  return (
    <div className="flex items-start justify-between gap-4 border-b border-[var(--edge-whisper)] pb-4">
      <div className="flex min-w-0 items-center gap-3.5">
        <span className="inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-[12px] bg-[var(--surface-elevated)] text-[var(--ink-primary)] ring-1 ring-inset ring-[var(--edge-whisper)] shadow-[0_1px_3px_var(--shadow-composer-key)]">
          <EngineBrandIcon engine={engineKey} size={28} />
        </span>
        <div className="min-w-0 flex flex-col gap-1">
          <div className="flex flex-wrap items-center gap-2">
            <h3 className="truncate text-[18px] font-semibold tracking-[-0.015em] text-[var(--ink-primary)]">
              {displayName}
            </h3>
            {versionSourcePill && (
              <span
                data-testid="acp-version-source-pill"
                className="inline-flex items-center rounded-full bg-[var(--surface-field)] px-2.5 py-0.5 text-[11.5px] font-medium text-[var(--ink-secondary)]"
              >
                {versionSourcePill}
              </span>
            )}
            {installState === 'installed_managed' &&
              descriptor?.updateAvailable &&
              descriptor.latestVersion &&
              onUpdateAgent && (
                <button
                  type="button"
                  data-testid="acp-update-btn"
                  disabled={busy || isTaskBusy}
                  onClick={() => void onUpdateAgent()}
                  className="inline-flex h-6 items-center rounded-full bg-[var(--accent-soft)] px-2.5 text-[11.5px] font-medium text-[var(--accent-ink)] hover:brightness-95 disabled:opacity-45 transition cursor-pointer"
                >
                  {zh
                    ? `更新到 v${descriptor.latestVersion.replace(/^v/i, '')}`
                    : `Update to v${descriptor.latestVersion.replace(/^v/i, '')}`}
                </button>
              )}
          </div>
          <span
            data-testid="acp-health-badge"
            data-acp-health={health.status}
            className={`inline-flex items-center gap-1.5 text-[12px] font-medium ${badge.textClass}`}
          >
            <span aria-hidden="true" className={`inline-block h-1.5 w-1.5 rounded-full ${statusDotClass}`} />
            <span>{badge.label}</span>
          </span>
        </div>
      </div>

      {/* Right Primary Control */}
      <div className="flex shrink-0 items-center gap-2.5">
        {isTaskBusy ? (
          <>
            <span className="text-[12px] font-medium text-[var(--ink-muted)]">
              {installState === 'installing'
                ? zh
                  ? '安装中…'
                  : 'Installing…'
                : installState === 'updating'
                  ? zh
                    ? '更新中…'
                    : 'Updating…'
                  : zh
                    ? '卸载中…'
                    : 'Uninstalling…'}
            </span>
            {installState !== 'uninstalling' && onCancelAgentTask && (
              <button
                type="button"
                data-testid="acp-cancel-task-btn"
                onClick={() => void onCancelAgentTask()}
                className="rounded-full bg-[var(--surface-field)] px-3 py-1.5 text-[12px] font-medium text-[var(--ink-secondary)] hover:bg-[var(--surface-hover)] hover:text-[var(--ink-primary)] transition-colors cursor-pointer"
              >
                {zh ? '取消' : 'Cancel'}
              </button>
            )}
          </>
        ) : installState === 'not_installed' && installable && onInstallAgent ? (
          <button
            type="button"
            data-testid="acp-install-btn"
            disabled={busy}
            onClick={() => void onInstallAgent()}
            className="inline-flex h-[34px] items-center rounded-full bg-[var(--accent)] px-4 text-[13px] font-medium text-[var(--accent-contrast)] hover:bg-[var(--accent-hover)] disabled:opacity-45 transition-colors duration-150 cursor-pointer"
          >
            {zh ? '一键安装' : 'Install'}
          </button>
        ) : installState === 'installed_managed' || installState === 'installed_external' ? (
          <>
            {enabled && (
              <button
                type="button"
                disabled={busy || !canConfigure}
                onClick={() => void onConfigure(true, true)}
                className="inline-flex items-center gap-1.5 rounded-full bg-[var(--surface-elevated)] px-3 py-1.5 text-[12px] font-medium text-[var(--ink-primary)] ring-1 ring-inset ring-[var(--edge-subtle)] shadow-[0_1px_2px_var(--shadow-composer-key)] hover:bg-[var(--surface-field)] disabled:opacity-45 transition-colors duration-150 cursor-pointer"
              >
                <ArrowClockwise size={13} weight="regular" className={busy ? 'animate-spin' : ''} aria-hidden="true" />
                <span>{busy ? m.settings.detecting : m.settings.recheckBridge}</span>
              </button>
            )}
            <span className="text-[12px] font-medium text-[var(--ink-secondary)]">
              {enabled
                ? zh
                  ? '已在工作台中启用'
                  : 'Enabled in Fugue'
                : zh
                  ? '在 Fugue 中启用'
                  : 'Enable in Fugue'}
            </span>
            <Switch
              checked={enabled}
              disabled={busy || !canConfigure}
              onCheckedChange={(checked) => void onConfigure(checked, checked)}
              ariaLabel={`${displayName} ${zh ? '在 Fugue 中启用' : 'Enable in Fugue'}`}
            />
          </>
        ) : (
          <>
            {enabled && (
              <button
                type="button"
                disabled={busy || !canConfigure}
                onClick={() => void onConfigure(true, true)}
                className="inline-flex items-center gap-1.5 rounded-full bg-[var(--surface-elevated)] px-3.5 py-1.5 text-[12px] font-medium text-[var(--ink-primary)] ring-1 ring-inset ring-[var(--edge-subtle)] shadow-[0_1px_2px_var(--shadow-composer-key)] hover:bg-[var(--surface-field)] disabled:opacity-45 transition-colors duration-150 cursor-pointer"
              >
                <ArrowClockwise size={13} weight="regular" className={busy ? 'animate-spin' : ''} aria-hidden="true" />
                <span>{busy ? m.settings.detecting : m.settings.recheckBridge}</span>
              </button>
            )}
            {enabled && isCustom && canRemove && (
              <button
                type="button"
                disabled={removing}
                onClick={() => void onRemoveCustom()}
                className="inline-flex items-center gap-1 rounded-full px-2.5 py-1.5 text-[12px] font-medium text-[var(--tone-rose)] hover:bg-[var(--tone-rose-soft)] disabled:opacity-45 transition-colors cursor-pointer"
              >
                <Trash size={13} weight="regular" aria-hidden="true" />
                <span>{zh ? '移除' : 'Remove'}</span>
              </button>
            )}
          </>
        )}
      </div>
    </div>
  );
}

export interface AcpAuthAndDiagnosticStripProps {
  locale: EffectiveLocale;
  displayName: string;
  health: AcpPresetHealthView;
  actionableHint: string | null;
  loginCommand: string;
  hasLifecycleState: boolean;
  enabled: boolean;
  busy: boolean;
  canConfigure: boolean;
  onRecheck: () => Promise<void>;
}

export function AcpAuthAndDiagnosticStrip({
  locale,
  displayName,
  health,
  actionableHint,
  loginCommand,
  hasLifecycleState,
  enabled,
  busy,
  canConfigure,
  onRecheck
}: AcpAuthAndDiagnosticStripProps) {
  const m = getMessages(locale);
  const zh = locale === 'zh-CN';
  const [copiedLoginCmd, setCopiedLoginCmd] = useState(false);

  const copyLoginCommand = () => {
    void navigator.clipboard?.writeText(loginCommand).catch(() => undefined);
    setCopiedLoginCmd(true);
    window.setTimeout(() => setCopiedLoginCmd(false), 1_800);
  };

  if (hasLifecycleState && enabled && health.status === 'auth_required') {
    return (
      <div
        data-testid="acp-health-guidance"
        className="flex flex-col gap-2 rounded-xl bg-[var(--tone-amber-soft)] px-3.5 py-3 text-[12.5px] text-[var(--tone-amber)]"
      >
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex min-w-0 items-center gap-2">
            <span aria-hidden="true" className="inline-block h-1.5 w-1.5 shrink-0 rounded-full bg-[var(--tone-amber)]" />
            <span className="font-medium">
              {zh
                ? `尚未登录 ${displayName} 官方账号`
                : `Not signed in to your official ${displayName} account`}
            </span>
          </div>
          <div className="flex shrink-0 items-center gap-2">
            <button
              type="button"
              data-testid="acp-copy-login-cmd-btn"
              onClick={copyLoginCommand}
              className="inline-flex items-center gap-1 rounded-full bg-[var(--surface-elevated)] px-3 py-1 text-[12px] font-medium text-[var(--ink-primary)] ring-1 ring-inset ring-[var(--edge-subtle)] hover:bg-[var(--surface-field)] transition-colors cursor-pointer"
            >
              {copiedLoginCmd ? (
                <Check size={12} weight="bold" aria-hidden="true" />
              ) : (
                <Copy size={12} weight="regular" aria-hidden="true" />
              )}
              <span>
                {copiedLoginCmd
                  ? zh
                    ? '已复制，运行后点刷新'
                    : 'Copied — run & re-check'
                  : zh
                    ? '复制登录指令'
                    : 'Copy sign-in command'}
              </span>
            </button>
            <button
              type="button"
              disabled={busy || !canConfigure}
              onClick={() => void onRecheck()}
              title={m.settings.recheckBridge}
              aria-label={m.settings.recheckBridge}
              className="inline-flex h-7 w-7 items-center justify-center rounded-full bg-[var(--surface-elevated)] text-[var(--ink-primary)] ring-1 ring-inset ring-[var(--edge-subtle)] hover:bg-[var(--surface-field)] disabled:opacity-45 transition-colors cursor-pointer"
            >
              <ArrowClockwise size={13} weight="regular" className={busy ? 'animate-spin' : ''} aria-hidden="true" />
            </button>
          </div>
        </div>
        <code
          data-testid="acp-login-command-preview"
          className="block truncate rounded-lg bg-[var(--surface-canvas)] px-2.5 py-1.5 font-mono text-[11.5px] text-[var(--ink-primary)] select-all"
          title={loginCommand}
        >
          {loginCommand}
        </code>
      </div>
    );
  }

  const showLegacy =
    !hasLifecycleState &&
    Boolean(
      actionableHint ||
        (health.status !== 'available' && health.status !== 'disabled' && health.detail)
    );
  if (!showLegacy) return null;

  return (
    <div
      data-testid="acp-health-guidance"
      className={`flex flex-col gap-1 rounded-xl px-3.5 py-2.5 text-[12px] leading-relaxed ${
        health.status === 'error'
          ? 'bg-[var(--tone-rose-soft)] text-[var(--tone-rose)]'
          : health.status === 'missing_binary' ||
              health.status === 'auth_required' ||
              health.quotaExhausted
            ? 'bg-[var(--tone-amber-soft)] text-[var(--tone-amber)]'
            : 'bg-[var(--surface-field)] text-[var(--ink-secondary)]'
      }`}
    >
      {actionableHint && <span className="font-medium">{actionableHint}</span>}
      {health.detail && <span className="font-mono text-[11.5px] opacity-90">{health.detail}</span>}
      {health.status === 'auth_required' && (
        <div className="mt-1 flex flex-wrap items-center gap-2">
          <code className="rounded bg-[var(--surface-canvas)] px-2 py-0.5 font-mono text-[11.5px] text-[var(--ink-primary)]">
            {loginCommand}
          </code>
          <button
            type="button"
            data-testid="acp-copy-login-cmd-btn"
            onClick={copyLoginCommand}
            className="inline-flex items-center gap-1 text-[11.5px] font-medium text-[var(--ink-primary)] hover:underline cursor-pointer"
          >
            {copiedLoginCmd ? (
              <Check size={12} weight="bold" aria-hidden="true" />
            ) : (
              <Copy size={12} weight="regular" aria-hidden="true" />
            )}
            <span>{copiedLoginCmd ? m.common.copied : zh ? '复制登录命令' : 'Copy login command'}</span>
          </button>
        </div>
      )}
    </div>
  );
}
