export interface SegmentedOption<T extends string> {
  value: T;
  label: string;
}

export interface SegmentedControlProps<T extends string> {
  ariaLabel: string;
  value: T;
  options: readonly SegmentedOption<T>[];
  onChange: (nextValue: T) => void;
  /** Stretch items equally across full container width (ideal for stacked form fields). */
  fullWidth?: boolean;
  /** Use recessed nested-modal track surface when rendered inside a nested dialog. */
  surface?: 'default' | 'nested';
}

export function SegmentedControl<T extends string>({
  ariaLabel,
  value,
  options,
  onChange,
  fullWidth = false,
  surface = 'default'
}: SegmentedControlProps<T>) {
  const trackBg =
    surface === 'nested'
      ? 'bg-[var(--surface-field-nested)] ring-1 ring-inset ring-[var(--edge-whisper)]'
      : 'bg-[var(--surface-field)]';
  const activeBg =
    surface === 'nested'
      ? 'bg-[var(--surface-modal-nested)] text-[var(--ink-primary)] ring-1 ring-inset ring-[var(--edge-subtle)] shadow-2xs'
      : 'bg-[var(--surface-elevated)] text-[var(--ink-primary)] shadow-2xs';

  return (
    <div
      role="group"
      aria-label={ariaLabel}
      className={`${fullWidth ? 'grid w-full' : 'inline-flex'} items-center gap-0.5 rounded-lg p-0.5 ${trackBg}`}
      style={fullWidth ? { gridTemplateColumns: `repeat(${options.length}, minmax(0, 1fr))` } : undefined}
    >
      {options.map((opt) => {
        const active = value === opt.value;
        return (
          <button
            key={opt.value}
            type="button"
            aria-pressed={active}
            onClick={() => onChange(opt.value)}
            className={`rounded-md px-3 py-1.5 text-[12px] font-medium transition-all cursor-pointer truncate ${
              active
                ? activeBg
                : 'text-[var(--ink-secondary)] hover:text-[var(--ink-primary)]'
            }`}
          >
            {opt.label}
          </button>
        );
      })}
    </div>
  );
}
