import { GearSix, HandPalm, Lightning, ShieldCheck } from '@phosphor-icons/react';
import type { ExecutionPermissionMode } from '@fugue/protocol';
import type { EffectiveLocale, Messages } from '../../../i18n';
import { SelectMenu, type SelectMenuOption } from '../../ui/SelectMenu';

export interface PermissionModeSelectorProps {
  locale: EffectiveLocale;
  m: Messages;
  value: ExecutionPermissionMode;
  defaultPolicyMode?: ExecutionPermissionMode;
  onChange: (mode: ExecutionPermissionMode) => void;
  onOpenSettings?: () => void;
}

const PERMISSION_MODE_ORDER: readonly ExecutionPermissionMode[] = ['auto', 'ask', 'full_auto'];

function getCompactPermissionLabel(mode: ExecutionPermissionMode, locale: EffectiveLocale): string {
  const zh = locale === 'zh-CN';
  if (mode === 'ask') return zh ? '每次确认' : 'Always Ask';
  if (mode === 'full_auto') return zh ? '完全放行' : 'Full Auto';
  return zh ? '智能自动' : 'Smart Auto';
}

function renderPermissionIcon(mode: ExecutionPermissionMode) {
  if (mode === 'ask') {
    return <HandPalm size={13} weight="regular" className="shrink-0" aria-hidden="true" />;
  }
  if (mode === 'full_auto') {
    return <Lightning size={13} weight="fill" className="shrink-0" aria-hidden="true" />;
  }
  return <ShieldCheck size={13} weight="regular" className="shrink-0" aria-hidden="true" />;
}

/**
 * Lightweight Warm Atelier ghost pill selector for per-conversation execution approval mode
 * (`auto` / `ask` / `full_auto`) inside the Composer toolbar.
 */
export function PermissionModeSelector({
  locale,
  m,
  value,
  defaultPolicyMode,
  onChange,
  onOpenSettings
}: PermissionModeSelectorProps) {
  const options: SelectMenuOption<ExecutionPermissionMode>[] = PERMISSION_MODE_ORDER.map((mode) => {
    const label = getCompactPermissionLabel(mode, locale);
    const copy = m.permissions.modes[mode];
    const isGlobalDefault = defaultPolicyMode === mode;
    return {
      value: mode,
      label,
      description: copy.description,
      icon: renderPermissionIcon(mode),
      ...(isGlobalDefault ? { badge: m.permissions.defaultTag, badgeTone: 'muted' as const } : {})
    };
  });

  return (
    <div
      data-testid="composer-permission-mode-selector"
      data-permission-mode={value}
      className="max-w-[144px] shrink-0"
    >
      <SelectMenu
        compact
        variant="ghost"
        tone={value === 'full_auto' ? 'amber' : 'default'}
        ariaLabel={m.permissions.selectorAriaLabel}
        value={value}
        leadingIcon={renderPermissionIcon(value)}
        options={options}
        onChange={onChange}
        footerAction={
          onOpenSettings
            ? {
                label: m.permissions.openPermissionSettings,
                icon: <GearSix size={12.5} weight="regular" aria-hidden="true" />,
                onClick: onOpenSettings
              }
            : undefined
        }
      />
    </div>
  );
}
