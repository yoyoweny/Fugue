import { useEffect, useState } from 'react';
import { HandPalm, Lightning, ShieldCheck, X } from '@phosphor-icons/react';
import {
  DEFAULT_EXECUTION_PERMISSION_POLICY,
  type ExecutionPermissionMode,
  type ExecutionPermissionPolicy,
  type PermissionsUpdatePolicyRpcParams
} from '@fugue/protocol';
import { getMessages, type EffectiveLocale } from '../../i18n';
import { Switch } from '../ui/Switch';
import { FLAT_SECTION_HEADING_CLASS, INPUT_FIELD_CLASS } from './shared';

export interface PermissionsSettingsPanelProps {
  locale: EffectiveLocale;
  resetNonce: number;
  permissionPolicy?: ExecutionPermissionPolicy;
  onUpdatePermissionPolicy?: (patch: PermissionsUpdatePolicyRpcParams) => Promise<void>;
  onError: (message: string | null) => void;
}

export function PermissionsSettingsPanel({
  locale,
  resetNonce,
  permissionPolicy,
  onUpdatePermissionPolicy,
  onError
}: PermissionsSettingsPanelProps) {
  const m = getMessages(locale);
  const zh = locale === 'zh-CN';
  const effectivePolicy = permissionPolicy ?? DEFAULT_EXECUTION_PERMISSION_POLICY;

  const [allowedPrefixDraft, setAllowedPrefixDraft] = useState('');
  const [deniedPatternDraft, setDeniedPatternDraft] = useState('');
  const [busyPermission, setBusyPermission] = useState(false);

  useEffect(() => {
    setAllowedPrefixDraft('');
    setDeniedPatternDraft('');
  }, [resetNonce]);

  const applyPermissionPatch = async (patch: PermissionsUpdatePolicyRpcParams) => {
    if (!onUpdatePermissionPolicy) {
      return;
    }
    onError(null);
    setBusyPermission(true);
    try {
      await onUpdatePermissionPolicy(patch);
    } catch (err) {
      onError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyPermission(false);
    }
  };

  const handleAddAllowedPrefix = async () => {
    const next = allowedPrefixDraft.replace(/[\r\n]+/g, ' ').trim();
    if (!next) {
      return;
    }
    setAllowedPrefixDraft('');
    if (effectivePolicy.allowedCommandPrefixes.includes(next)) {
      return;
    }
    await applyPermissionPatch({
      allowedCommandPrefixes: [...effectivePolicy.allowedCommandPrefixes, next]
    });
  };

  const handleRemoveAllowedPrefix = async (prefix: string) => {
    await applyPermissionPatch({
      allowedCommandPrefixes: effectivePolicy.allowedCommandPrefixes.filter(
        (item) => item !== prefix
      )
    });
  };

  const handleAddDeniedPattern = async () => {
    const noNewlines = deniedPatternDraft.replace(/[\r\n]+/g, ' ');
    const trimmed = noNewlines.trim();
    if (!trimmed) {
      return;
    }
    const next =
      noNewlines.endsWith(' ') && !noNewlines.startsWith(' ') ? `${trimmed} ` : trimmed;
    setDeniedPatternDraft('');
    if (effectivePolicy.deniedCommandPatterns.includes(next)) {
      return;
    }
    await applyPermissionPatch({
      deniedCommandPatterns: [...effectivePolicy.deniedCommandPatterns, next]
    });
  };

  const handleRemoveDeniedPattern = async (pattern: string) => {
    await applyPermissionPatch({
      deniedCommandPatterns: effectivePolicy.deniedCommandPatterns.filter(
        (item) => item !== pattern
      )
    });
  };

  const handleResetDeniedPatterns = async () => {
    await applyPermissionPatch({
      deniedCommandPatterns: [...DEFAULT_EXECUTION_PERMISSION_POLICY.deniedCommandPatterns]
    });
  };

  const permissionModeOptions: ReadonlyArray<{
    mode: ExecutionPermissionMode;
    icon: typeof ShieldCheck;
  }> = [
    { mode: 'auto', icon: ShieldCheck },
    { mode: 'ask', icon: HandPalm },
    { mode: 'full_auto', icon: Lightning }
  ];

  return (
    <div className="flex flex-col gap-9">
      {/* Group 1: Execution Mode */}
      <div className="flex flex-col">
        <div className={FLAT_SECTION_HEADING_CLASS}>{zh ? '执行模式' : 'Execution Mode'}</div>
        <div className="flex flex-col gap-3 pt-4">
          <div
            role="radiogroup"
            aria-label={m.permissions.defaultModeLabel}
            className="grid grid-cols-1 gap-2.5 sm:grid-cols-3"
          >
            {permissionModeOptions.map(({ mode, icon: ModeIcon }) => {
              const selected = effectivePolicy.mode === mode;
              const copy = m.permissions.modes[mode];
              return (
                <button
                  key={mode}
                  type="button"
                  role="radio"
                  aria-checked={selected}
                  disabled={busyPermission}
                  onClick={() => void applyPermissionPatch({ mode })}
                  className={`flex flex-col items-start gap-1.5 rounded-xl p-3.5 text-left transition-colors cursor-pointer disabled:opacity-60 ${
                    selected
                      ? 'bg-[var(--surface-active)] ring-1 ring-inset ring-[var(--edge-subtle)]'
                      : 'bg-[var(--surface-field)] hover:bg-[var(--surface-hover)]'
                  }`}
                >
                  <div className="flex items-center gap-1.5">
                    <ModeIcon
                      size={15}
                      weight={selected ? 'fill' : 'regular'}
                      aria-hidden="true"
                      className={
                        mode === 'full_auto'
                          ? 'text-[var(--tone-amber)]'
                          : selected
                            ? 'text-[var(--ink-primary)]'
                            : 'text-[var(--ink-muted)]'
                      }
                    />
                    <span className="text-[13px] font-medium text-[var(--ink-primary)]">
                      {copy.label}
                    </span>
                  </div>
                  <span className="text-[11.5px] leading-relaxed text-[var(--ink-muted)]">
                    {copy.description}
                  </span>
                </button>
              );
            })}
          </div>

          {effectivePolicy.mode === 'full_auto' && (
            <div
              role="status"
              className="rounded-xl bg-[var(--tone-amber-soft)] px-3.5 py-2.5 text-[12px] leading-relaxed text-[var(--tone-amber)]"
            >
              {m.permissions.fullAutoCaution}
            </div>
          )}
        </div>
      </div>

      {/* Group 2: Automatic Approval Rules */}
      <div className="flex flex-col">
        <div className={FLAT_SECTION_HEADING_CLASS}>
          {zh ? '自动放行策略' : 'Automatic Approval Rules'}
        </div>
        <div className="flex flex-col divide-y divide-[var(--edge-whisper)]">
          <div className="flex items-center justify-between gap-4 py-3.5">
            <div className="min-w-0 flex flex-col gap-0.5">
              <span className="text-[13.5px] font-medium text-[var(--ink-primary)]">
                {m.permissions.workspaceWriteLabel}
              </span>
              <span className="text-[12px] leading-relaxed text-[var(--ink-muted)]">
                {effectivePolicy.mode === 'ask'
                  ? m.permissions.workspaceWriteDisabledAsk
                  : effectivePolicy.mode === 'full_auto'
                    ? m.permissions.workspaceWriteDisabledFull
                    : m.permissions.workspaceWriteDesc}
              </span>
            </div>
            <Switch
              checked={
                effectivePolicy.mode === 'ask'
                  ? false
                  : effectivePolicy.mode === 'full_auto'
                    ? true
                    : effectivePolicy.workspaceWritePolicy === 'auto'
              }
              disabled={busyPermission || effectivePolicy.mode !== 'auto'}
              ariaLabel={m.permissions.workspaceWriteLabel}
              onCheckedChange={(checked) =>
                void applyPermissionPatch({
                  workspaceWritePolicy: checked ? 'auto' : 'ask'
                })
              }
            />
          </div>

          <div className="flex items-center justify-between gap-4 py-4">
            <div className="min-w-0 flex flex-col gap-0.5">
              <span className="text-[13.5px] font-medium text-[var(--ink-primary)]">
                {m.permissions.safeShellLabel}
              </span>
              <span className="text-[12px] leading-relaxed text-[var(--ink-muted)]">
                {effectivePolicy.mode === 'ask'
                  ? m.permissions.safeShellDisabledAsk
                  : effectivePolicy.mode === 'full_auto'
                    ? m.permissions.safeShellDisabledFull
                    : m.permissions.safeShellDesc}
              </span>
            </div>
            <Switch
              checked={
                effectivePolicy.mode === 'ask'
                  ? false
                  : effectivePolicy.mode === 'full_auto'
                    ? true
                    : effectivePolicy.allowSafeReadOnlyShell
              }
              disabled={busyPermission || effectivePolicy.mode !== 'auto'}
              ariaLabel={m.permissions.safeShellLabel}
              onCheckedChange={(checked) =>
                void applyPermissionPatch({ allowSafeReadOnlyShell: checked })
              }
            />
          </div>
        </div>
      </div>

      {/* Group 3: Command Rules */}
      <div className="flex flex-col">
        <div className={FLAT_SECTION_HEADING_CLASS}>{zh ? '命令规则' : 'Command Rules'}</div>
        <div className="flex flex-col divide-y divide-[var(--edge-whisper)]">
          <div className="flex flex-col gap-2.5 py-3.5">
            <div className="flex flex-col gap-0.5">
              <span className="text-[13.5px] font-medium text-[var(--ink-primary)]">
                {m.permissions.allowedPrefixesLabel}
              </span>
              <span className="text-[12px] leading-relaxed text-[var(--ink-muted)]">
                {m.permissions.allowedPrefixesDesc}
              </span>
            </div>

            {effectivePolicy.allowedCommandPrefixes.length === 0 ? (
              <span className="text-[12px] text-[var(--ink-muted)]">
                {m.permissions.allowedPrefixesEmpty}
              </span>
            ) : (
              <div className="flex flex-wrap gap-1.5">
                {effectivePolicy.allowedCommandPrefixes.map((prefix) => (
                  <span
                    key={prefix}
                    className="inline-flex max-w-full items-center gap-1 rounded-lg bg-[var(--surface-field)] py-1 pl-2.5 pr-1.5 font-mono text-[11.5px] text-[var(--ink-primary)]"
                  >
                    <span className="min-w-0 truncate whitespace-nowrap">{prefix}</span>
                    <button
                      type="button"
                      disabled={busyPermission}
                      aria-label={`${m.permissions.removeRule}: ${prefix}`}
                      title={m.permissions.removeRule}
                      onClick={() => void handleRemoveAllowedPrefix(prefix)}
                      className="inline-flex h-4 w-4 shrink-0 items-center justify-center rounded text-[var(--ink-muted)] hover:bg-[var(--surface-active)] hover:text-[var(--ink-primary)] disabled:opacity-45 transition-colors cursor-pointer"
                    >
                      <X size={11} weight="bold" aria-hidden="true" />
                    </button>
                  </span>
                ))}
              </div>
            )}

            <div className="flex items-center gap-2 pt-0.5">
              <input
                type="text"
                value={allowedPrefixDraft}
                onChange={(e) => setAllowedPrefixDraft(e.target.value)}
                onKeyDown={(e) => {
                  if (
                    e.key === 'Enter' &&
                    !e.nativeEvent.isComposing &&
                    allowedPrefixDraft.trim()
                  ) {
                    e.preventDefault();
                    void handleAddAllowedPrefix();
                  }
                }}
                placeholder={m.permissions.allowedPrefixesPlaceholder}
                className={`flex-1 min-w-0 px-3 py-1.5 font-mono text-[12.5px] ${INPUT_FIELD_CLASS}`}
              />
              <button
                type="button"
                disabled={busyPermission || !allowedPrefixDraft.trim()}
                onClick={() => void handleAddAllowedPrefix()}
                className="shrink-0 rounded-lg bg-[var(--surface-field)] px-3 py-1.5 text-[12.5px] font-medium text-[var(--ink-primary)] hover:bg-[var(--surface-active)] disabled:opacity-40 disabled:cursor-not-allowed transition-colors cursor-pointer"
              >
                {m.permissions.addRule}
              </button>
            </div>
          </div>

          <div className="flex flex-col gap-2.5 py-4">
            <div className="flex items-start justify-between gap-3">
              <div className="min-w-0 flex flex-col gap-0.5">
                <span className="text-[13.5px] font-medium text-[var(--ink-primary)]">
                  {m.permissions.deniedPatternsLabel}
                </span>
                <span className="text-[12px] leading-relaxed text-[var(--ink-muted)]">
                  {m.permissions.deniedPatternsDesc}
                </span>
              </div>
              <button
                type="button"
                disabled={busyPermission}
                onClick={() => void handleResetDeniedPatterns()}
                className="shrink-0 rounded-lg px-2.5 py-1 text-[12px] font-medium text-[var(--ink-secondary)] hover:bg-[var(--surface-hover)] hover:text-[var(--ink-primary)] disabled:opacity-45 transition-colors cursor-pointer"
              >
                {m.permissions.resetDefaults}
              </button>
            </div>

            {effectivePolicy.deniedCommandPatterns.length === 0 ? (
              <span className="text-[12px] text-[var(--ink-muted)]">
                {m.permissions.deniedPatternsEmpty}
              </span>
            ) : (
              <div className="flex flex-wrap gap-1.5">
                {effectivePolicy.deniedCommandPatterns.map((pattern) => (
                  <span
                    key={pattern}
                    className="inline-flex max-w-full items-center gap-1 rounded-lg bg-[var(--tone-rose-soft)] py-1 pl-2.5 pr-1.5 font-mono text-[11.5px] text-[var(--tone-rose)]"
                  >
                    <span className="min-w-0 truncate whitespace-nowrap">{pattern}</span>
                    <button
                      type="button"
                      disabled={busyPermission}
                      aria-label={`${m.permissions.removeRule}: ${pattern}`}
                      title={m.permissions.removeRule}
                      onClick={() => void handleRemoveDeniedPattern(pattern)}
                      className="inline-flex h-4 w-4 shrink-0 items-center justify-center rounded text-[var(--tone-rose)] hover:bg-[var(--tone-rose-soft)] disabled:opacity-45 transition-colors cursor-pointer"
                    >
                      <X size={11} weight="bold" aria-hidden="true" />
                    </button>
                  </span>
                ))}
              </div>
            )}

            <div className="flex items-center gap-2 pt-0.5">
              <input
                type="text"
                value={deniedPatternDraft}
                onChange={(e) => setDeniedPatternDraft(e.target.value)}
                onKeyDown={(e) => {
                  if (
                    e.key === 'Enter' &&
                    !e.nativeEvent.isComposing &&
                    deniedPatternDraft.trim()
                  ) {
                    e.preventDefault();
                    void handleAddDeniedPattern();
                  }
                }}
                placeholder={m.permissions.deniedPatternsPlaceholder}
                className={`flex-1 min-w-0 px-3 py-1.5 font-mono text-[12.5px] ${INPUT_FIELD_CLASS}`}
              />
              <button
                type="button"
                disabled={busyPermission || !deniedPatternDraft.trim()}
                onClick={() => void handleAddDeniedPattern()}
                className="shrink-0 rounded-lg bg-[var(--surface-field)] px-3 py-1.5 text-[12.5px] font-medium text-[var(--ink-primary)] hover:bg-[var(--surface-active)] disabled:opacity-40 disabled:cursor-not-allowed transition-colors cursor-pointer"
              >
                {m.permissions.addRule}
              </button>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
