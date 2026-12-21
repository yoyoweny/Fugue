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
      className="relative inline-flex h-[22px] w-[40px] shrink-0 cursor-pointer items-center rounded-full bg-[var(--surface-field-nested)] ring-1 ring-inset ring-[var(--edge-subtle)] transition-[background-color,box-shadow] duration-150 ease-[cubic-bezier(0.22,1,0.36,1)] data-[state=checked]:bg-[var(--accent)] data-[state=checked]:ring-0 disabled:cursor-not-allowed disabled:opacity-45"
    >
      <RadixSwitch.Thumb className="pointer-events-none block h-4 w-4 translate-x-[3px] rounded-full bg-[var(--surface-elevated)] shadow-[0_1px_3px_rgba(0,0,0,0.22)] transition-transform duration-150 ease-[cubic-bezier(0.22,1,0.36,1)] data-[state=checked]:translate-x-[21px] data-[state=checked]:bg-[var(--accent-contrast)]" />
    </RadixSwitch.Root>
  );
}
