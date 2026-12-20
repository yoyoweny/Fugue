import * as RadixSwitch from '@radix-ui/react-switch';

export interface SwitchProps {
  checked: boolean;
  onCheckedChange: (checked: boolean) => void;
  ariaLabel: string;
  disabled?: boolean;
  testId?: string;
}

export function Switch({ checked, onCheckedChange, ariaLabel, disabled, testId }: SwitchProps) {
  return (
    <RadixSwitch.Root
      data-testid={testId}
      checked={checked}
      onCheckedChange={onCheckedChange}
      disabled={disabled}
      aria-label={ariaLabel}
      className="relative inline-flex h-5 w-9 shrink-0 cursor-pointer items-center rounded-full bg-[var(--surface-field)] transition-colors duration-150 data-[state=checked]:bg-[var(--accent)] disabled:cursor-not-allowed disabled:opacity-45"
    >
      <RadixSwitch.Thumb className="pointer-events-none block h-3.5 w-3.5 translate-x-[3px] rounded-full bg-[var(--ink-secondary)] shadow-xs transition-transform duration-150 data-[state=checked]:translate-x-[19px] data-[state=checked]:bg-[var(--accent-contrast)]" />
    </RadixSwitch.Root>
  );
}
