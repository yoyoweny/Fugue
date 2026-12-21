import { EngineBrandIcon, type EngineBrandKind } from './EngineBrandIcon';

export interface ColdEmptyBrandMatrixProps {
  isZh: boolean;
}

const DISCOVERY_BRANDS: ReadonlyArray<{ kind: EngineBrandKind; label: string }> = [
  { kind: 'dsh', label: 'DSH' },
  { kind: 'claude-code', label: 'Claude Code' },
  { kind: 'codex', label: 'Codex' },
  { kind: 'gemini', label: 'Gemini' },
  { kind: 'opencode', label: 'OpenCode' }
];

/**
 * Non-interactive Warm Atelier 5-brand discovery matrix displayed on Cold Empty startup.
 * Strictly zero `<button>` elements (Option A zero-unsolicited-probe authorization stays on the 2 action buttons below).
 */
export function ColdEmptyBrandMatrix({ isZh }: ColdEmptyBrandMatrixProps) {
  return (
    <div
      data-testid="cold-empty-brand-matrix"
      className="mt-6 grid w-full max-w-[560px] grid-cols-5 gap-2.5"
    >
      {DISCOVERY_BRANDS.map((brand) => (
        <div
          key={brand.kind}
          data-brand-tile={brand.kind}
          className="flex flex-col items-center gap-1.5 rounded-[14px] bg-[var(--surface-elevated)] px-2.5 py-3.5 text-center ring-1 ring-inset ring-[var(--edge-whisper)] shadow-[inset_0_1px_0_var(--specular-top),0_2px_8px_var(--shadow-composer-key)]"
        >
          <span className="inline-flex h-7 w-7 items-center justify-center rounded-lg bg-[var(--surface-field)] text-[var(--ink-primary)]">
            <EngineBrandIcon kind={brand.kind} size={17} />
          </span>
          <span className="truncate text-[12px] font-medium text-[var(--ink-primary)]">
            {brand.label}
          </span>
          <span className="text-[10.5px] text-[var(--ink-muted)]">
            {isZh ? '待检测' : 'Ready to scan'}
          </span>
        </div>
      ))}
    </div>
  );
}
