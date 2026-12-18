import type { SwarmHiveNode } from './types';

export const HEX_RADIUS_STANDARD = 44;
export const HEX_RADIUS_DENSE = 38;
export const HEX_GAP = 10;
export const SQRT3 = Math.sqrt(3);

/**
 * Computes flat-top SVG polygon vertex string for a hexagon centered at `(cx, cy)`.
 */
export function computeSwarmHiveHexPoints(cx: number, cy: number, radius: number): string {
  const points: string[] = [];
  for (let i = 0; i < 6; i += 1) {
    const angleRad = (Math.PI / 180) * (60 * i);
    const x = cx + radius * Math.cos(angleRad);
    const y = cy + radius * Math.sin(angleRad);
    points.push(`${x.toFixed(1)},${y.toFixed(1)}`);
  }
  return points.join(' ');
}

export function getWorkerHexOffsets(
  count: number,
  radius: number,
  gap: number
): Array<[number, number]> {
  const height = SQRT3 * radius;
  const stepY = height + gap;
  const stepX = 1.5 * radius + gap * 0.866;
  const halfY = stepY * 0.5;

  const N: [number, number] = [0, -stepY];
  const NE: [number, number] = [stepX, -halfY];
  const SE: [number, number] = [stepX, halfY];
  const S: [number, number] = [0, stepY];
  const SW: [number, number] = [-stepX, halfY];
  const NW: [number, number] = [-stepX, -halfY];
  const E_OUTER: [number, number] = [stepX * 2, 0];
  const W_OUTER: [number, number] = [-stepX * 2, 0];

  if (count <= 1) {
    return [N];
  }
  if (count === 2) {
    return [NW, NE];
  }
  if (count === 3) {
    // Classic honeycomb Y-triad around Coordinator (Top + Bottom-Left + Bottom-Right)
    return [N, SW, SE];
  }
  if (count === 4) {
    return [NW, NE, SW, SE];
  }
  if (count === 5) {
    return [N, NE, SE, SW, NW];
  }
  if (count === 6) {
    return [N, NE, SE, S, SW, NW];
  }
  if (count === 7) {
    return [N, NE, SE, S, SW, NW, E_OUTER];
  }
  const base: Array<[number, number]> = [N, NE, SE, S, SW, NW, E_OUTER, W_OUTER];
  for (let i = base.length; i < count; i += 1) {
    const ringAngle = ((i - 8) / Math.max(1, count - 8)) * Math.PI * 2;
    base.push([Math.cos(ringAngle) * stepX * 2.2, Math.sin(ringAngle) * stepY * 1.9]);
  }
  return base.slice(0, count);
}

export function computeHiveViewBox(nodes: readonly SwarmHiveNode[]): string {
  let minX = -HEX_RADIUS_STANDARD;
  let maxX = HEX_RADIUS_STANDARD;
  let minY = -HEX_RADIUS_STANDARD;
  let maxY = HEX_RADIUS_STANDARD;
  for (const node of nodes) {
    minX = Math.min(minX, node.x - node.radius);
    maxX = Math.max(maxX, node.x + node.radius);
    minY = Math.min(minY, node.y - node.radius * 0.92);
    maxY = Math.max(maxY, node.y + node.radius * 0.92);
  }
  const padX = 24;
  const padY = 20;
  const width = Math.max(260, maxX - minX + padX * 2);
  const height = Math.max(220, maxY - minY + padY * 2);
  return `${(minX - padX).toFixed(1)} ${(minY - padY).toFixed(1)} ${width.toFixed(1)} ${height.toFixed(1)}`;
}

export function buildCurvedEdgePath(from: SwarmHiveNode, to: SwarmHiveNode): string {
  const dx = to.x - from.x;
  const dy = to.y - from.y;
  const dist = Math.hypot(dx, dy) || 1;
  const ux = dx / dist;
  const uy = dy / dist;

  // Anchor start & end cleanly on hex perimeters so arrowheads never overlap inner labels
  const startOffset = from.radius * 0.84;
  const endOffset = to.radius * 0.84;
  const x1 = from.x + ux * startOffset;
  const y1 = from.y + uy * startOffset;
  const x2 = to.x - ux * endOffset;
  const y2 = to.y - uy * endOffset;

  // Gentle perpendicular arc offset
  const mx = (x1 + x2) / 2;
  const my = (y1 + y2) / 2;
  const curveOffset = Math.min(18, dist * 0.14);
  const cx = mx - uy * curveOffset;
  const cy = my + ux * curveOffset;

  return `M ${x1.toFixed(1)} ${y1.toFixed(1)} Q ${cx.toFixed(1)} ${cy.toFixed(1)} ${x2.toFixed(1)} ${y2.toFixed(1)}`;
}

export function shortenModelId(modelId: string): string {
  const trimmed = modelId.trim();
  if (trimmed.length <= 12) {
    return trimmed;
  }
  const slashIdx = trimmed.lastIndexOf('/');
  const leaf = slashIdx >= 0 ? trimmed.slice(slashIdx + 1) : trimmed;
  return leaf.length <= 12 ? leaf : `${leaf.slice(0, 11)}…`;
}

export function shortenLabel(label: string, maxChars = 14): string {
  const trimmed = label.trim();
  return trimmed.length <= maxChars ? trimmed : `${trimmed.slice(0, maxChars - 1)}…`;
}

export function formatDurationCompact(startMs: number, endMs: number, isZh: boolean): string {
  const diffSec = Math.max(0, Math.floor((endMs - startMs) / 1000));
  if (diffSec < 60) {
    return isZh ? `${diffSec} 秒` : `${diffSec}s`;
  }
  const mins = Math.floor(diffSec / 60);
  if (mins < 60) {
    const secs = diffSec % 60;
    return isZh ? `${mins} 分 ${secs} 秒` : `${mins}m ${secs}s`;
  }
  const hours = Math.floor(mins / 60);
  const remMins = mins % 60;
  return isZh ? `${hours} 小时 ${remMins} 分` : `${hours}h ${remMins}m`;
}

export function formatEntryTime(ts: number): string {
  return new Date(ts).toLocaleTimeString([], {
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false
  });
}
