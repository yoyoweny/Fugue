import { useMemo } from 'react';
import { buildQrSvgPath, encodeQrMatrix, type QrMatrix } from './qr/matrix-encoder';

export { buildQrSvgPath, encodeQrMatrix, type QrMatrix };

export interface QrCodeSvgProps {
  value: string;
  sizePx?: number;
  ariaLabel: string;
  testId?: string;
}

/**
 * Zero-dependency ISO/IEC 18004 pure-SVG QR code with a guaranteed 4-module white quiet zone
 * so mobile cameras scan reliably in both Dark and Light Monochrome Studio themes.
 */
export function QrCodeSvg({
  value,
  sizePx = 116,
  ariaLabel,
  testId = 'lan-pairing-qr-svg'
}: QrCodeSvgProps) {
  const encoded = useMemo(() => {
    const matrix = encodeQrMatrix(value);
    if (!matrix) {
      return null;
    }
    const quietZone = 4;
    return {
      viewBoxSize: matrix.size + quietZone * 2,
      pathD: buildQrSvgPath(matrix, quietZone)
    };
  }, [value]);

  if (!encoded) {
    return null;
  }

  return (
    <svg
      role="img"
      aria-label={ariaLabel}
      data-testid={testId}
      width={sizePx}
      height={sizePx}
      viewBox={`0 0 ${encoded.viewBoxSize} ${encoded.viewBoxSize}`}
      shapeRendering="crispEdges"
      className="shrink-0 rounded-lg bg-white ring-1 ring-inset ring-[var(--edge-whisper)]"
    >
      <rect width={encoded.viewBoxSize} height={encoded.viewBoxSize} fill="#ffffff" />
      <path d={encoded.pathD} fill="#111111" />
    </svg>
  );
}
