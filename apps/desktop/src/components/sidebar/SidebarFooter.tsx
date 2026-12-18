import { ArrowCircleUp, GearSix, UserCircle } from '@phosphor-icons/react';
import type { CloudConnectionStatus } from '@fugue/protocol';
import type { EffectiveLocale, Messages } from '../../i18n';
import type { AppUpdateState } from '../../services/updater-client';

export interface SidebarFooterProps {
  locale: EffectiveLocale;
  m: Messages;
  modKey: string;
  cloudStatus?: CloudConnectionStatus | null;
  updateState?: AppUpdateState;
  onOpenAccountSync?: () => void;
  onOpenSettings: () => void;
  onInstallUpdate?: () => void;
  onOpenUpdateSettings?: () => void;
}

/**
 * Flat borderless 2-item Sidebar footer (§3.1):
 * 1) Account & Cloud Sync (avatar + green status dot, zero card border)
 * 2) Settings
 * When a silent update finishes downloading (`status === 'ready'`), renders ONLY a quiet,
 * ignorable single-line corner hint (`新版本 vX.Y.Z 已就绪 · 重启更新`) with zero card box.
 */
export function SidebarFooter({
  locale,
  m,
  modKey,
  cloudStatus,
  updateState,
  onOpenAccountSync,
  onOpenSettings,
  onInstallUpdate,
  onOpenUpdateSettings
}: SidebarFooterProps) {
  const zh = locale === 'zh-CN';
  const signedInUser = cloudStatus?.loggedIn ? cloudStatus.user : undefined;
  const readyVersion =
    updateState?.supported && updateState.status === 'ready' && updateState.latestVersion
      ? updateState.latestVersion
      : null;

  const initial = signedInUser
    ? (signedInUser.displayName || signedInUser.email || '?').trim().charAt(0).toUpperCase()
    : '';
  const safeAvatar =
    signedInUser?.avatarUrl && /^https?:\/\//i.test(signedInUser.avatarUrl)
      ? signedInUser.avatarUrl
      : null;

  return (
    <div
      data-testid="sidebar-footer"
      className="shrink-0 border-t border-[var(--edge-whisper)] px-3 py-2 flex flex-col gap-0.5"
    >
      {readyVersion && (
        <button
          type="button"
          data-testid="sidebar-update-ready-hint"
          data-sidebar-update-pill="ready"
          onClick={onInstallUpdate ?? onOpenUpdateSettings}
          className="mb-0.5 flex w-full items-center gap-1.5 rounded-md px-2.5 py-1 text-left text-[11.5px] font-medium text-[var(--accent-ink)] hover:bg-[var(--surface-hover)] transition-colors cursor-pointer"
        >
          <ArrowCircleUp size={13} weight="regular" className="shrink-0" aria-hidden="true" />
          <span className="min-w-0 flex-1 truncate">
            {m.updater.updateReadyInline(readyVersion)}
          </span>
        </button>
      )}

      {/* Row 1: Account & Cloud Sync (flat borderless single row) */}
      <button
        type="button"
        data-testid="sidebar-account-sync-btn"
        onClick={onOpenAccountSync ?? onOpenSettings}
        className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left hover:bg-[var(--surface-hover)] transition-colors cursor-pointer"
      >
        {signedInUser ? (
          <>
            <span className="relative inline-flex shrink-0">
              {safeAvatar ? (
                <img
                  src={safeAvatar}
                  alt=""
                  className="h-5 w-5 rounded-full object-cover bg-[var(--surface-active)]"
                />
              ) : (
                <span
                  aria-hidden="true"
                  className="flex h-5 w-5 items-center justify-center rounded-full bg-[var(--surface-active)] text-[10.5px] font-semibold text-[var(--ink-primary)]"
                >
                  {initial}
                </span>
              )}
              <span
                data-sync-status-dot={cloudStatus?.e2eeUnlocked ? 'synced' : 'locked'}
                aria-hidden="true"
                className={`absolute -right-0.5 -bottom-0.5 h-2 w-2 rounded-full ring-2 ring-[var(--surface-rail)] ${
                  cloudStatus?.e2eeUnlocked
                    ? 'bg-[var(--tone-emerald)]'
                    : 'bg-[var(--tone-amber)]'
                }`}
              />
            </span>
            <span className="min-w-0 flex-1 truncate text-[12.5px] font-medium text-[var(--ink-primary)]">
              {signedInUser.displayName || signedInUser.email}
            </span>
          </>
        ) : (
          <>
            <UserCircle
              size={16}
              weight="regular"
              className="shrink-0 text-[var(--ink-muted)]"
              aria-hidden="true"
            />
            <span className="min-w-0 flex-1 truncate text-[12.5px] font-medium text-[var(--ink-secondary)]">
              {zh ? '账号与云同步' : 'Account & Cloud Sync'}
            </span>
          </>
        )}
      </button>

      {/* Row 2: Settings (flat borderless single row) */}
      <button
        type="button"
        data-testid="sidebar-settings-btn"
        title={`${m.sidebar.settings} (${modKey},)`}
        onClick={onOpenSettings}
        className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-[12.5px] font-medium text-[var(--ink-secondary)] hover:bg-[var(--surface-hover)] hover:text-[var(--ink-primary)] transition-colors cursor-pointer"
      >
        <GearSix size={15} weight="regular" className="shrink-0 text-[var(--ink-muted)]" aria-hidden="true" />
        <span className="min-w-0 flex-1 truncate">{m.sidebar.settings}</span>
      </button>
    </div>
  );
}
