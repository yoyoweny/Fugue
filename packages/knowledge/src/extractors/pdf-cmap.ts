// Windows-1252 / WinAnsi mapping for 0x80..0x9F
const WIN_ANSI_HIGH: Readonly<Record<number, string>> = {
  0x80: '\u20ac',
  0x82: '\u201a',
  0x83: '\u0192',
  0x84: '\u201e',
  0x85: '\u2026',
  0x86: '\u2020',
  0x87: '\u2021',
  0x88: '\u02c6',
  0x89: '\u2030',
  0x8a: '\u0160',
  0x8b: '\u2039',
  0x8c: '\u0152',
  0x8e: '\u017d',
  0x91: '\u2018',
  0x92: '\u2019',
  0x93: '\u201c',
  0x94: '\u201d',
  0x95: '\u2022',
  0x96: '\u2013',
  0x97: '\u2014',
  0x98: '\u02dc',
  0x99: '\u2122',
  0x9a: '\u0161',
  0x9b: '\u203a',
  0x9c: '\u0153',
  0x9e: '\u017e',
  0x9f: '\u0178'
};

export function decodeWinAnsiBytes(bytes: Uint8Array): string {
  let out = '';
  for (let i = 0; i < bytes.length; i += 1) {
    const b = bytes[i] ?? 0;
    if (b >= 0x80 && b <= 0x9f) {
      out += WIN_ANSI_HIGH[b] ?? String.fromCharCode(b);
    } else {
      out += String.fromCharCode(b);
    }
  }
  return out;
}

export function decodeUtf16BeBytes(bytes: Uint8Array): string {
  let out = '';
  for (let i = 0; i + 1 < bytes.length; i += 2) {
    const codeUnit = ((bytes[i] ?? 0) << 8) | (bytes[i + 1] ?? 0);
    if (codeUnit !== 0) {
      out += String.fromCharCode(codeUnit);
    }
  }
  return out;
}

export function hexToBytes(hex: string): Uint8Array {
  const cleaned = hex.replace(/\s+/g, '');
  const padded = cleaned.length % 2 === 1 ? `${cleaned}0` : cleaned;
  const out = new Uint8Array(padded.length / 2);
  for (let i = 0; i < out.length; i += 1) {
    out[i] = Number.parseInt(padded.slice(i * 2, i * 2 + 2), 16) || 0;
  }
  return out;
}

function decodeHexToUnicodeTarget(hex: string): string {
  const bytes = hexToBytes(hex);
  if (bytes.length === 0) {
    return '';
  }
  if (bytes.length === 1) {
    return decodeWinAnsiBytes(bytes);
  }
  return decodeUtf16BeBytes(bytes);
}

export function parseToUnicodeCMap(cmapText: string, map: Map<string, string>): void {
  // 1. beginbfchar ... endbfchar
  const bfcharRegex = /beginbfchar([\s\S]*?)endbfchar/g;
  let charBlock: RegExpExecArray | null = bfcharRegex.exec(cmapText);
  while (charBlock !== null) {
    const body = charBlock[1] ?? '';
    const pairRegex = /<([0-9A-Fa-f]+)>\s*<([0-9A-Fa-f]+)>/g;
    let pair: RegExpExecArray | null = pairRegex.exec(body);
    while (pair !== null) {
      const src = pair[1]?.toUpperCase();
      const dst = pair[2];
      if (src && dst) {
        const decoded = decodeHexToUnicodeTarget(dst);
        if (decoded.length > 0) {
          map.set(src, decoded);
        }
      }
      pair = pairRegex.exec(body);
    }
    charBlock = bfcharRegex.exec(cmapText);
  }

  // 2. beginbfrange ... endbfrange
  const bfrangeRegex = /beginbfrange([\s\S]*?)endbfrange/g;
  let rangeBlock: RegExpExecArray | null = bfrangeRegex.exec(cmapText);
  while (rangeBlock !== null) {
    const body = rangeBlock[1] ?? '';
    const lineRegex =
      /<([0-9A-Fa-f]+)>\s*<([0-9A-Fa-f]+)>\s*(?:<([0-9A-Fa-f]+)>|\[([^\]]+)\])/g;
    let entry: RegExpExecArray | null = lineRegex.exec(body);
    while (entry !== null) {
      const startHex = entry[1];
      const endHex = entry[2];
      if (!startHex || !endHex) {
        entry = lineRegex.exec(body);
        continue;
      }
      const keyWidth = startHex.length;
      const startVal = Number.parseInt(startHex, 16);
      const endVal = Number.parseInt(endHex, 16);
      const span = Math.min(2048, Math.max(0, endVal - startVal + 1));

      if (entry[3]) {
        const dstStartVal = Number.parseInt(entry[3], 16);
        for (let offset = 0; offset < span; offset += 1) {
          const srcKey = (startVal + offset).toString(16).toUpperCase().padStart(keyWidth, '0');
          const codePoint = dstStartVal + offset;
          if (codePoint > 0 && codePoint <= 0x10ffff) {
            map.set(srcKey, String.fromCodePoint(codePoint));
          }
        }
      } else if (entry[4]) {
        const dstTargets = [...entry[4].matchAll(/<([0-9A-Fa-f]+)>/g)];
        for (let offset = 0; offset < Math.min(span, dstTargets.length); offset += 1) {
          const dstHex = dstTargets[offset]?.[1];
          if (!dstHex) continue;
          const srcKey = (startVal + offset).toString(16).toUpperCase().padStart(keyWidth, '0');
          const decoded = decodeHexToUnicodeTarget(dstHex);
          if (decoded.length > 0) {
            map.set(srcKey, decoded);
          }
        }
      }
      entry = lineRegex.exec(body);
    }
    rangeBlock = bfrangeRegex.exec(cmapText);
  }
}

export function decodeAsciiHexStream(bytes: Uint8Array): Uint8Array {
  const str = Buffer.from(bytes).toString('latin1');
  const eod = str.indexOf('>');
  const body = eod >= 0 ? str.slice(0, eod) : str;
  return hexToBytes(body);
}

function tryDecodeBytesWithCMap(bytes: Uint8Array, cmap: Map<string, string>): string | undefined {
  if (bytes.length === 0 || cmap.size === 0) {
    return undefined;
  }

  // Try 2-byte CID lookups first when byte length is even
  if (bytes.length % 2 === 0) {
    let out2 = '';
    let hits2 = 0;
    const total2 = bytes.length / 2;
    for (let i = 0; i < bytes.length; i += 2) {
      const hex =
        ((bytes[i] ?? 0).toString(16).padStart(2, '0') +
          (bytes[i + 1] ?? 0).toString(16).padStart(2, '0')).toUpperCase();
      const mapped = cmap.get(hex);
      if (mapped !== undefined) {
        out2 += mapped;
        hits2 += 1;
      } else {
        out2 += decodeWinAnsiBytes(bytes.subarray(i, i + 2));
      }
    }
    if (hits2 > 0 && hits2 >= total2 * 0.5) {
      return out2;
    }
  }

  // Try 1-byte lookups
  let out1 = '';
  let hits1 = 0;
  for (let i = 0; i < bytes.length; i += 1) {
    const hex = (bytes[i] ?? 0).toString(16).toUpperCase().padStart(2, '0');
    const mapped = cmap.get(hex);
    if (mapped !== undefined) {
      out1 += mapped;
      hits1 += 1;
    } else {
      out1 += decodeWinAnsiBytes(bytes.subarray(i, i + 1));
    }
  }
  return hits1 > 0 ? out1 : undefined;
}

export function decodePdfLiteralString(rawInsideParens: string, cmap: Map<string, string>): string {
  const byteList: number[] = [];
  for (let i = 0; i < rawInsideParens.length; i += 1) {
    const ch = rawInsideParens[i];
    if (ch !== '\\') {
      byteList.push(rawInsideParens.charCodeAt(i) & 0xff);
      continue;
    }
    const next = rawInsideParens[i + 1];
    if (next === undefined) {
      break;
    }
    if (next === '\r' || next === '\n') {
      // Escaped line continuation
      i += 1;
      if (next === '\r' && rawInsideParens[i + 1] === '\n') {
        i += 1;
      }
      continue;
    }
    if (next >= '0' && next <= '7') {
      let oct = next;
      let consumed = 1;
      for (let k = 2; k <= 3; k += 1) {
        const d = rawInsideParens[i + k];
        if (d !== undefined && d >= '0' && d <= '7') {
          oct += d;
          consumed += 1;
        } else {
          break;
        }
      }
      byteList.push(Number.parseInt(oct, 8) & 0xff);
      i += consumed;
      continue;
    }
    i += 1;
    switch (next) {
      case 'n':
        byteList.push(0x0a);
        break;
      case 'r':
        byteList.push(0x0d);
        break;
      case 't':
        byteList.push(0x09);
        break;
      case 'b':
        byteList.push(0x08);
        break;
      case 'f':
        byteList.push(0x0c);
        break;
      case '(':
      case ')':
      case '\\':
        byteList.push(next.charCodeAt(0));
        break;
      default:
        byteList.push(next.charCodeAt(0) & 0xff);
        break;
    }
  }

  const bytes = Uint8Array.from(byteList);
  if (bytes.length >= 2 && bytes[0] === 0xfe && bytes[1] === 0xff) {
    return decodeUtf16BeBytes(bytes.subarray(2));
  }
  if (cmap.size > 0) {
    const mapped = tryDecodeBytesWithCMap(bytes, cmap);
    if (mapped !== undefined) {
      return mapped;
    }
  }
  return decodeWinAnsiBytes(bytes);
}

export function decodePdfHexString(rawInsideAngles: string, cmap: Map<string, string>): string {
  const bytes = hexToBytes(rawInsideAngles);
  if (bytes.length === 0) {
    return '';
  }
  if (bytes.length >= 2 && bytes[0] === 0xfe && bytes[1] === 0xff) {
    return decodeUtf16BeBytes(bytes.subarray(2));
  }
  if (cmap.size > 0) {
    const mapped = tryDecodeBytesWithCMap(bytes, cmap);
    if (mapped !== undefined) {
      return mapped;
    }
  }
  // Heuristic: UTF-16BE without BOM (e.g. 0048 0065 006C 006C 006F)
  if (bytes.length >= 4 && bytes.length % 2 === 0) {
    let zeroEven = 0;
    for (let i = 0; i < bytes.length; i += 2) {
      if (bytes[i] === 0) {
        zeroEven += 1;
      }
    }
    if (zeroEven >= bytes.length / 4) {
      return decodeUtf16BeBytes(bytes);
    }
  }
  return decodeWinAnsiBytes(bytes);
}
