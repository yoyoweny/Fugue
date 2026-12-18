import {
  bchRemainder,
  buildInterleavedCodewords,
  encodeUtf8Bytes,
  selectVersionSpec
} from './reed-solomon';

export interface QrMatrix {
  version: number;
  size: number;
  modules: Uint8Array;
}

function maskMatches(mask: number, row: number, col: number): boolean {
  switch (mask) {
    case 0:
      return (row + col) % 2 === 0;
    case 1:
      return row % 2 === 0;
    case 2:
      return col % 3 === 0;
    case 3:
      return (row + col) % 3 === 0;
    case 4:
      return (Math.floor(row / 2) + Math.floor(col / 3)) % 2 === 0;
    case 5:
      return ((row * col) % 2) + ((row * col) % 3) === 0;
    case 6:
      return (((row * col) % 2) + ((row * col) % 3)) % 2 === 0;
    case 7:
    default:
      return (((row + col) % 2) + ((row * col) % 3)) % 2 === 0;
  }
}

function applyFormatInfo(modules: Uint8Array, size: number, mask: number): void {
  // EC Level L = 0b01
  const data = (0b01 << 3) | (mask & 0x7);
  const formatBits = ((data << 10) | bchRemainder(data, 0x537, 10)) ^ 0x5412;

  const set = (r: number, c: number, bitIndexFromLsb: number) => {
    modules[r * size + c] = (formatBits >>> bitIndexFromLsb) & 1;
  };

  for (let i = 0; i <= 5; i += 1) {
    set(8, i, 14 - i);
  }
  set(8, 7, 8);
  set(8, 8, 7);
  set(7, 8, 6);
  for (let i = 0; i <= 5; i += 1) {
    set(5 - i, 8, 5 - i);
  }

  for (let i = 0; i < 7; i += 1) {
    set(size - 1 - i, 8, 14 - i);
  }
  for (let i = 0; i < 8; i += 1) {
    set(8, size - 8 + i, 7 - i);
  }
}

function computePenalty(modules: Uint8Array, size: number): number {
  let penalty = 0;

  for (let r = 0; r < size; r += 1) {
    let runColor = modules[r * size]!;
    let runLen = 1;
    for (let c = 1; c < size; c += 1) {
      const color = modules[r * size + c]!;
      if (color === runColor) {
        runLen += 1;
      } else {
        if (runLen >= 5) penalty += 3 + (runLen - 5);
        runColor = color;
        runLen = 1;
      }
    }
    if (runLen >= 5) penalty += 3 + (runLen - 5);
  }

  for (let c = 0; c < size; c += 1) {
    let runColor = modules[c]!;
    let runLen = 1;
    for (let r = 1; r < size; r += 1) {
      const color = modules[r * size + c]!;
      if (color === runColor) {
        runLen += 1;
      } else {
        if (runLen >= 5) penalty += 3 + (runLen - 5);
        runColor = color;
        runLen = 1;
      }
    }
    if (runLen >= 5) penalty += 3 + (runLen - 5);
  }

  for (let r = 0; r < size - 1; r += 1) {
    for (let c = 0; c < size - 1; c += 1) {
      const v = modules[r * size + c]!;
      if (
        v === modules[r * size + c + 1] &&
        v === modules[(r + 1) * size + c] &&
        v === modules[(r + 1) * size + c + 1]
      ) {
        penalty += 3;
      }
    }
  }

  const matchesFinder = (get: (idx: number) => number, start: number): boolean => {
    const a =
      get(start) === 1 &&
      get(start + 1) === 0 &&
      get(start + 2) === 1 &&
      get(start + 3) === 1 &&
      get(start + 4) === 1 &&
      get(start + 5) === 0 &&
      get(start + 6) === 1 &&
      get(start + 7) === 0 &&
      get(start + 8) === 0 &&
      get(start + 9) === 0 &&
      get(start + 10) === 0;
    const b =
      get(start) === 0 &&
      get(start + 1) === 0 &&
      get(start + 2) === 0 &&
      get(start + 3) === 0 &&
      get(start + 4) === 1 &&
      get(start + 5) === 0 &&
      get(start + 6) === 1 &&
      get(start + 7) === 1 &&
      get(start + 8) === 1 &&
      get(start + 9) === 0 &&
      get(start + 10) === 1;
    return a || b;
  };

  for (let r = 0; r < size; r += 1) {
    const rowGet = (c: number) => modules[r * size + c]!;
    for (let c = 0; c <= size - 11; c += 1) {
      if (matchesFinder(rowGet, c)) {
        penalty += 40;
      }
    }
  }
  for (let c = 0; c < size; c += 1) {
    const colGet = (r: number) => modules[r * size + c]!;
    for (let r = 0; r <= size - 11; r += 1) {
      if (matchesFinder(colGet, r)) {
        penalty += 40;
      }
    }
  }

  let darkCount = 0;
  for (let i = 0; i < modules.length; i += 1) {
    if (modules[i] === 1) {
      darkCount += 1;
    }
  }
  const percent = (darkCount * 100) / modules.length;
  const deviation = Math.floor(Math.abs(percent - 50) / 5);
  penalty += deviation * 10;

  return penalty;
}

/**
 * Encodes a UTF-8 string into an ISO/IEC 18004 QR Code matrix (ECC Level L, Versions 1..14).
 * Returns `null` if the payload exceeds 458 UTF-8 bytes.
 */
export function encodeQrMatrix(value: string): QrMatrix | null {
  const bytes = encodeUtf8Bytes(value);
  const spec = selectVersionSpec(bytes.length);
  if (!spec) {
    return null;
  }

  const size = 17 + spec.version * 4;
  const baseModules = new Uint8Array(size * size);
  const isFunction = new Uint8Array(size * size);

  const setFunction = (r: number, c: number, dark: boolean) => {
    if (r < 0 || c < 0 || r >= size || c >= size) {
      return;
    }
    baseModules[r * size + c] = dark ? 1 : 0;
    isFunction[r * size + c] = 1;
  };

  const drawFinder = (top: number, left: number) => {
    for (let dr = -1; dr <= 7; dr += 1) {
      for (let dc = -1; dc <= 7; dc += 1) {
        const r = top + dr;
        const c = left + dc;
        if (r < 0 || c < 0 || r >= size || c >= size) {
          continue;
        }
        const inOuter = dr >= 0 && dr <= 6 && dc >= 0 && dc <= 6;
        const onBorder = dr === 0 || dr === 6 || dc === 0 || dc === 6;
        const inCore = dr >= 2 && dr <= 4 && dc >= 2 && dc <= 4;
        setFunction(r, c, inOuter && (onBorder || inCore));
      }
    }
  };
  drawFinder(0, 0);
  drawFinder(0, size - 7);
  drawFinder(size - 7, 0);

  const centers = spec.alignmentCenters;
  for (let i = 0; i < centers.length; i += 1) {
    for (let j = 0; j < centers.length; j += 1) {
      const cr = centers[i]!;
      const cc = centers[j]!;
      if (
        (i === 0 && j === 0) ||
        (i === 0 && j === centers.length - 1) ||
        (i === centers.length - 1 && j === 0)
      ) {
        continue;
      }
      for (let dr = -2; dr <= 2; dr += 1) {
        for (let dc = -2; dc <= 2; dc += 1) {
          const dist = Math.max(Math.abs(dr), Math.abs(dc));
          setFunction(cr + dr, cc + dc, dist !== 1);
        }
      }
    }
  }

  for (let i = 8; i < size - 8; i += 1) {
    const dark = i % 2 === 0;
    setFunction(6, i, dark);
    setFunction(i, 6, dark);
  }

  for (let i = 0; i <= 8; i += 1) {
    if (!isFunction[8 * size + i]) setFunction(8, i, false);
    if (!isFunction[i * size + 8]) setFunction(i, 8, false);
  }
  for (let i = 0; i < 8; i += 1) {
    setFunction(8, size - 8 + i, false);
  }
  for (let i = 0; i < 7; i += 1) {
    setFunction(size - 1 - i, 8, false);
  }
  setFunction(size - 8, 8, true);

  if (spec.version >= 7) {
    const versionBits = (spec.version << 12) | bchRemainder(spec.version, 0x1f25, 12);
    for (let i = 0; i < 18; i += 1) {
      const dark = Boolean((versionBits >>> i) & 1);
      const a = size - 11 + (i % 3);
      const b = Math.floor(i / 3);
      setFunction(a, b, dark);
      setFunction(b, a, dark);
    }
  }

  const codewords = buildInterleavedCodewords(bytes, spec);
  let bitIdx = 0;
  const totalBits = codewords.length * 8;
  let upward = true;

  for (let right = size - 1; right >= 1; right -= 2) {
    if (right === 6) {
      right = 5;
    }
    for (let step = 0; step < size; step += 1) {
      const r = upward ? size - 1 - step : step;
      for (let colOffset = 0; colOffset < 2; colOffset += 1) {
        const c = right - colOffset;
        if (isFunction[r * size + c]) {
          continue;
        }
        let bit = 0;
        if (bitIdx < totalBits) {
          bit = (codewords[bitIdx >>> 3]! >>> (7 - (bitIdx & 7))) & 1;
          bitIdx += 1;
        }
        baseModules[r * size + c] = bit;
      }
    }
    upward = !upward;
  }

  let bestPenalty = Number.POSITIVE_INFINITY;
  let bestModules = baseModules;

  for (let mask = 0; mask < 8; mask += 1) {
    const candidate = new Uint8Array(baseModules);
    for (let r = 0; r < size; r += 1) {
      for (let c = 0; c < size; c += 1) {
        const idx = r * size + c;
        if (!isFunction[idx] && maskMatches(mask, r, c)) {
          candidate[idx] = (candidate[idx]! ^ 1) & 1;
        }
      }
    }
    applyFormatInfo(candidate, size, mask);
    const penalty = computePenalty(candidate, size);
    if (penalty < bestPenalty) {
      bestPenalty = penalty;
      bestModules = candidate;
    }
  }

  return {
    version: spec.version,
    size,
    modules: bestModules
  };
}

export function buildQrSvgPath(matrix: QrMatrix, quietZone = 4): string {
  const { size, modules } = matrix;
  const parts: string[] = [];
  for (let r = 0; r < size; r += 1) {
    const y = r + quietZone;
    let c = 0;
    while (c < size) {
      if (modules[r * size + c] === 1) {
        const start = c;
        while (c < size && modules[r * size + c] === 1) {
          c += 1;
        }
        const runLen = c - start;
        parts.push(`M${start + quietZone} ${y}h${runLen}v1h-${runLen}z`);
      } else {
        c += 1;
      }
    }
  }
  return parts.join('');
}
