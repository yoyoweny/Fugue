export interface FugueMarkProps {
  size?: number;
  className?: string;
}

/**
 * Fugue brand mark — softened Swiss curved-shoulder diagonal-cut "F" (H2).
 */
export function FugueMark({ size = 16, className }: FugueMarkProps) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 240 240"
      fill="none"
      className={className}
      aria-hidden="true"
    >
      <path
        d="M 60.00 78.00 A 40.00 40.00 0 0 1 100.00 38.00 L 170.00 38.00 A 12.00 12.00 0 0 1 182.00 50.00 L 182.00 68.00 A 12.00 12.00 0 0 1 170.00 80.00 L 114.72 80.00 A 6.72 6.72 0 0 0 108.00 86.72 L 108.00 91.51 A 6.00 6.00 0 0 1 106.24 95.76 L 70.24 131.76 A 6.00 6.00 0 0 1 60.00 127.51 Z"
        fill="currentColor"
      />
      <path
        d="M 116.24 105.76 A 6.00 6.00 0 0 1 120.49 104.00 L 156.00 104.00 A 12.00 12.00 0 0 1 168.00 116.00 L 168.00 132.00 A 12.00 12.00 0 0 1 156.00 144.00 L 118.00 144.00 A 10.00 10.00 0 0 0 108.00 154.00 L 108.00 190.00 A 12.00 12.00 0 0 1 96.00 202.00 L 72.00 202.00 A 12.00 12.00 0 0 1 60.00 190.00 L 60.00 164.49 A 6.00 6.00 0 0 1 61.76 160.24 Z"
        fill="currentColor"
      />
    </svg>
  );
}
