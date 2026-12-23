import { useEffect, useRef, useState } from 'react';
import { Check } from '@phosphor-icons/react';
import type { GeneralUserPreferences, PreferencesUpdateRpcParams } from '@fugue/protocol';
import { getMessages, type EffectiveLocale } from '../../../i18n';
import { Switch } from '../../ui/Switch';
import { FLAT_SECTION_HEADING_CLASS } from '../shared';

export interface ConversationSectionProps {
  locale: EffectiveLocale;
  resetNonce: number;
  preferences: GeneralUserPreferences;
  busyPreferences: boolean;
  canUpdate: boolean;
  onPatchPreferences: (patch: PreferencesUpdateRpcParams) => Promise<boolean>;
}

export function ConversationSection({
  locale,
  resetNonce,
  preferences,
  busyPreferences,
  canUpdate,
  onPatchPreferences
}: ConversationSectionProps) {
  const m = getMessages(locale);

  const [customInstructionsDraft, setCustomInstructionsDraft] = useState(
    preferences.customInstructions
  );
  const [customInstructionsSaved, setCustomInstructionsSaved] = useState(false);
  const customInstructionsFocusedRef = useRef(false);
  const savedIndicatorTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    setCustomInstructionsDraft(preferences.customInstructions);
    setCustomInstructionsSaved(false);
  }, [resetNonce]);

  useEffect(() => {
    if (!customInstructionsFocusedRef.current) {
      setCustomInstructionsDraft(preferences.customInstructions);
    }
  }, [preferences.customInstructions]);

  useEffect(() => {
    return () => {
      if (savedIndicatorTimerRef.current) {
        clearTimeout(savedIndicatorTimerRef.current);
      }
    };
  }, []);

  const handleSaveCustomInstructions = async () => {
    if (!canUpdate || customInstructionsDraft === preferences.customInstructions) {
      return;
    }
    const ok = await onPatchPreferences({ customInstructions: customInstructionsDraft });
    if (!ok) {
      return;
    }
    setCustomInstructionsSaved(true);
    if (savedIndicatorTimerRef.current) {
      clearTimeout(savedIndicatorTimerRef.current);
    }
    savedIndicatorTimerRef.current = setTimeout(() => {
      setCustomInstructionsSaved(false);
    }, 2_200);
  };

  const handleToggleDesktopNotifications = async (checked: boolean) => {
    if (
      checked &&
      typeof Notification !== 'undefined' &&
      Notification.permission === 'default' &&
      typeof Notification.requestPermission === 'function'
    ) {
      void Promise.resolve(Notification.requestPermission()).catch(() => undefined);
    }
    await onPatchPreferences({ desktopNotifications: checked });
  };

  return (
    <div className="flex flex-col">
      <div className={FLAT_SECTION_HEADING_CLASS}>{m.settings.groupConversation}</div>
      <div className="flex flex-col divide-y divide-[var(--edge-whisper)]">
        {/* Global Custom Instructions */}
        <div className="flex flex-col gap-2.5 py-3.5">
          <div className="flex items-start justify-between gap-3">
            <div className="flex flex-col gap-0.5">
              <span className="text-[13.5px] font-medium text-[var(--ink-primary)]">
                {m.settings.customInstructionsLabel}
              </span>
              <span className="text-[12px] leading-relaxed text-[var(--ink-muted)]">
                {m.settings.customInstructionsDesc}
              </span>
            </div>
            {customInstructionsSaved && (
              <span
                role="status"
                className="inline-flex shrink-0 items-center gap-1 rounded-md bg-[var(--tone-emerald-soft)] px-2 py-0.5 text-[11px] font-medium text-[var(--tone-emerald)]"
              >
                <Check size={11} weight="bold" aria-hidden="true" />
                <span>{m.settings.customInstructionsSaved}</span>
              </span>
            )}
          </div>
          <textarea
            rows={3}
            value={customInstructionsDraft}
            disabled={!canUpdate}
            onFocus={() => {
              customInstructionsFocusedRef.current = true;
            }}
            onBlur={() => {
              customInstructionsFocusedRef.current = false;
              void handleSaveCustomInstructions();
            }}
            onChange={(e) => {
              setCustomInstructionsDraft(e.target.value);
              if (customInstructionsSaved) {
                setCustomInstructionsSaved(false);
              }
            }}
            placeholder={m.settings.customInstructionsPlaceholder}
            aria-label={m.settings.customInstructionsLabel}
            className="min-h-[88px] max-h-[180px] w-full resize-none overflow-y-auto rounded-xl bg-[var(--surface-field)] px-3.5 py-2.5 text-[12.5px] leading-relaxed text-[var(--ink-primary)] placeholder:text-[var(--ink-muted)] ring-1 ring-inset ring-[var(--edge-whisper)] focus:outline-none focus:ring-[var(--accent-focus-ring)] disabled:opacity-55"
          />
        </div>

        {/* Default Expand Thinking */}
        <div className="flex items-center justify-between gap-4 py-3.5">
          <div className="min-w-0 flex flex-col gap-0.5">
            <span className="text-[13.5px] font-medium text-[var(--ink-primary)]">
              {m.settings.defaultExpandThinkingLabel}
            </span>
            <span className="text-[12px] leading-relaxed text-[var(--ink-muted)]">
              {m.settings.defaultExpandThinkingDesc}
            </span>
          </div>
          <Switch
            checked={preferences.defaultExpandThinking}
            disabled={busyPreferences || !canUpdate}
            ariaLabel={m.settings.defaultExpandThinkingLabel}
            onCheckedChange={(checked) =>
              void onPatchPreferences({ defaultExpandThinking: checked })
            }
          />
        </div>

        {/* Desktop Notifications */}
        <div className="flex items-center justify-between gap-4 py-3.5">
          <div className="min-w-0 flex flex-col gap-0.5">
            <span className="text-[13.5px] font-medium text-[var(--ink-primary)]">
              {m.settings.desktopNotificationsLabel}
            </span>
            <span className="text-[12px] leading-relaxed text-[var(--ink-muted)]">
              {m.settings.desktopNotificationsDesc}
            </span>
          </div>
          <Switch
            checked={preferences.desktopNotifications}
            disabled={busyPreferences || !canUpdate}
            ariaLabel={m.settings.desktopNotificationsLabel}
            onCheckedChange={(checked) => void handleToggleDesktopNotifications(checked)}
          />
        </div>

        {/* Allow Peer Agent Collaboration */}
        <div className="flex items-center justify-between gap-4 py-3.5">
          <div className="min-w-0 flex flex-col gap-0.5">
            <span className="text-[13.5px] font-medium text-[var(--ink-primary)]">
              {locale === 'zh-CN'
                ? '允许 Agent 之间互相协作'
                : 'Allow peer agent collaboration'}
            </span>
            <span className="text-[12px] leading-relaxed text-[var(--ink-muted)]">
              {locale === 'zh-CN'
                ? '允许支持工具的引擎互相读取摘要与委派任务；关闭后仅作孤立会话运行。'
                : 'Allow MCP-capable engines to read summaries and delegate tasks across threads; disable to isolate threads.'}
            </span>
          </div>
          <Switch
            checked={preferences.allowPeerAgentCollaboration !== false}
            disabled={busyPreferences || !canUpdate}
            ariaLabel={
              locale === 'zh-CN'
                ? '允许 Agent 之间互相协作'
                : 'Allow peer agent collaboration'
            }
            onCheckedChange={(checked) =>
              void onPatchPreferences({ allowPeerAgentCollaboration: checked })
            }
          />
        </div>
      </div>
    </div>
  );
}
