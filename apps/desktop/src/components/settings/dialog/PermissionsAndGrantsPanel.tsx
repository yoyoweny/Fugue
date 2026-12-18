import { FolderSimple, X } from '@phosphor-icons/react';
import type {
  ExecutionPermissionPolicy,
  PermissionsUpdatePolicyRpcParams
} from '@fugue/protocol';
import type { EffectiveLocale } from '../../../i18n';
import { PermissionsSettingsPanel } from '../PermissionsSettingsPanel';
import { FLAT_SECTION_HEADING_CLASS } from '../shared';

export interface PermissionsAndGrantsPanelProps {
  locale: EffectiveLocale;
  resetNonce: number;
  permissionPolicy?: ExecutionPermissionPolicy;
  directoryGrants?: readonly string[];
  onUpdatePermissionPolicy?: (patch: PermissionsUpdatePolicyRpcParams) => Promise<void>;
  onRevokeDirectoryGrant?: (dirPath: string) => void;
  onError: (message: string | null) => void;
}

export function PermissionsAndGrantsPanel({
  locale,
  resetNonce,
  permissionPolicy,
  directoryGrants = [],
  onUpdatePermissionPolicy,
  onRevokeDirectoryGrant,
  onError
}: PermissionsAndGrantsPanelProps) {
  const zh = locale === 'zh-CN';

  return (
    <div className="flex flex-col gap-9" data-testid="permissions-and-grants-panel">
      <PermissionsSettingsPanel
        locale={locale}
        resetNonce={resetNonce}
        permissionPolicy={permissionPolicy}
        onUpdatePermissionPolicy={onUpdatePermissionPolicy}
        onError={onError}
      />

      {/* Directory-Scoped Session Grants Whitelist */}
      <section
        className="flex flex-col gap-3"
        data-testid="directory-grants-section"
      >
        <div className={FLAT_SECTION_HEADING_CLASS}>
          {zh ? '目录级会话授权白名单' : 'Directory-Scoped Session Grants'}
        </div>

        <p className="text-[12px] leading-relaxed text-[var(--ink-muted)]">
          {zh
            ? '在确认卡片选择「本次会话放行该目录」后，相应目录会出现在此处；可随时一键撤销放行。'
            : 'Directories approved with "Allow for this directory in session" appear here and can be revoked in one click.'}
        </p>

        {directoryGrants.length === 0 ? (
          <div className="flex items-center gap-2 py-2 text-[12.5px] text-[var(--ink-muted)]">
            <FolderSimple size={14} weight="regular" aria-hidden="true" />
            <span>
              {zh
                ? '当前会话暂无已放行目录。'
                : 'No directory-scoped session grants active.'}
            </span>
          </div>
        ) : (
          <div className="flex flex-col divide-y divide-[var(--edge-whisper)]">
            {directoryGrants.map((dirPath) => (
              <div
                key={dirPath}
                data-testid="directory-grant-row"
                className="flex items-center justify-between gap-3 py-2.5"
              >
                <div className="flex min-w-0 flex-1 items-center gap-2">
                  <FolderSimple
                    size={14}
                    weight="regular"
                    className="shrink-0 text-[var(--ink-muted)]"
                    aria-hidden="true"
                  />
                  <span
                    title={dirPath}
                    className="min-w-0 truncate font-mono text-[12px] text-[var(--ink-primary)]"
                  >
                    {dirPath}
                  </span>
                </div>

                {onRevokeDirectoryGrant && (
                  <button
                    type="button"
                    data-testid="revoke-directory-grant"
                    aria-label={`${zh ? '撤销授权' : 'Revoke grant'}: ${dirPath}`}
                    onClick={() => onRevokeDirectoryGrant(dirPath)}
                    className="inline-flex shrink-0 items-center gap-1 rounded-lg px-2.5 py-1 text-[12px] font-medium text-[var(--tone-rose)] hover:bg-[var(--tone-rose-soft)] transition-colors cursor-pointer"
                  >
                    <X size={11} weight="bold" aria-hidden="true" />
                    <span>{zh ? '撤销' : 'Revoke'}</span>
                  </button>
                )}
              </div>
            ))}
          </div>
        )}
      </section>
    </div>
  );
}
