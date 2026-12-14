export interface FugueMarkProps {
  size?: number;
  className?: string;
}

/**
 * Minimalist 3-voice counterpoint brand glyph for Fugue.
 */
export function FugueMark({ size = 16, className }: FugueMarkProps) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      className={className}
      aria-hidden="true"
    >
      <path d="M4 7.5H20" stroke="currentColor" strokeWidth="2.1" strokeLinecap="round" />
      <path d="M7.5 12H19" stroke="var(--accent)" strokeWidth="2.1" strokeLinecap="round" />
      <path d="M4 16.5H15.5" stroke="currentColor" strokeWidth="2.1" strokeLinecap="round" />
    </svg>
  );
}
