import { inflateRawSync, inflateSync } from 'node:zlib';
import { decodeAsciiHexStream, parseToUnicodeCMap } from './pdf-cmap.js';
import { extractTextFromPdfContentStream } from './pdf-content-stream.js';
import { normalizeExtractedText, type ExtractedDocumentResult } from './types.js';

const MAX_PDF_INFLATED_STREAM_BYTES = 16 * 1024 * 1024;

export function extractPdfText(bytes: Uint8Array): ExtractedDocumentResult {
  const headerSlice = Buffer.from(
    bytes.buffer,
    bytes.byteOffset,
    Math.min(bytes.byteLength, 1024)
  ).toString('latin1');
  if (!headerSlice.includes('%PDF-')) {
    throw new Error('Invalid PDF file: missing %PDF- header.');
  }

  const latin1 = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString('latin1');

  // Estimate page count via /Type /Page dictionaries or /Pages /Count N
  const pageMatches = latin1.match(/\/Type\s*\/Page\b(?!s)/g);
  let pageCount = pageMatches ? pageMatches.length : 0;
  if (pageCount === 0) {
    const countMatches = [...latin1.matchAll(/\/Type\s*\/Pages[\s\S]{0,200}?\/Count\s+(\d+)/g)];
    for (const cm of countMatches) {
      const n = Number.parseInt(cm[1] ?? '0', 10);
      if (n > pageCount) {
        pageCount = n;
      }
    }
  }

  const decompressedStreams: string[] = [];
  const cmap = new Map<string, string>();

  // Scan all `stream ... endstream` blocks with their preceding dictionary header
  const streamKeywordRegex = /\bstream(?:\r\n|\n|\r)/g;
  let streamMatch: RegExpExecArray | null = streamKeywordRegex.exec(latin1);
  while (streamMatch !== null) {
    const streamKeywordPos = streamMatch.index;
    const dataStart = streamKeywordPos + streamMatch[0].length;
    const endStreamPos = latin1.indexOf('endstream', dataStart);
    if (endStreamPos === -1) {
      break;
    }

    // Trim single trailing CR/LF before endstream
    let dataEnd = endStreamPos;
    if (dataEnd > dataStart && bytes[dataEnd - 1] === 0x0a) {
      dataEnd -= 1;
      if (dataEnd > dataStart && bytes[dataEnd - 1] === 0x0d) {
        dataEnd -= 1;
      }
    } else if (dataEnd > dataStart && bytes[dataEnd - 1] === 0x0d) {
      dataEnd -= 1;
    }

    const dictWindowStart = Math.max(0, streamKeywordPos - 1024);
    const dictSlice = latin1.slice(dictWindowStart, streamKeywordPos);
    const lastDictOpen = dictSlice.lastIndexOf('<<');
    const dictText = lastDictOpen >= 0 ? dictSlice.slice(lastDictOpen) : dictSlice;

    // Skip image XObjects and embedded font binaries
    const isBinaryAsset =
      /\/Subtype\s*\/(?:Image|Type1C|CIDFontType0C|OpenType)\b/.test(dictText) ||
      /\/Filter\s*(?:\[\s*)?\/(?:DCTDecode|JPXDecode|JBIG2Decode|CCITTFaxDecode)\b/.test(dictText);

    if (!isBinaryAsset && dataEnd > dataStart) {
      const rawSlice = bytes.subarray(dataStart, dataEnd);
      let decodedBytes: Uint8Array | undefined = rawSlice;

      const usesAsciiHex = /\/ASCIIHexDecode\b/.test(dictText);
      const usesFlate = /\/FlateDecode\b/.test(dictText);

      try {
        if (usesAsciiHex && decodedBytes) {
          decodedBytes = decodeAsciiHexStream(decodedBytes);
        }
        if (usesFlate && decodedBytes) {
          try {
            const inflated = inflateSync(decodedBytes, {
              maxOutputLength: MAX_PDF_INFLATED_STREAM_BYTES
            });
            decodedBytes = new Uint8Array(
              inflated.buffer,
              inflated.byteOffset,
              inflated.byteLength
            );
          } catch {
            // Fallback for producers omitting the 2-byte zlib wrapper
            const inflatedRaw = inflateRawSync(decodedBytes, {
              maxOutputLength: MAX_PDF_INFLATED_STREAM_BYTES
            });
            decodedBytes = new Uint8Array(
              inflatedRaw.buffer,
              inflatedRaw.byteOffset,
              inflatedRaw.byteLength
            );
          }
        }
      } catch {
        decodedBytes = undefined;
      }

      if (decodedBytes && decodedBytes.byteLength > 0) {
        const textStream = Buffer.from(
          decodedBytes.buffer,
          decodedBytes.byteOffset,
          decodedBytes.byteLength
        ).toString('latin1');
        if (textStream.includes('beginbfchar') || textStream.includes('beginbfrange')) {
          parseToUnicodeCMap(textStream, cmap);
        } else if (/\bBT\b/.test(textStream) && /\bET\b/.test(textStream)) {
          decompressedStreams.push(textStream);
        }
      }
    }

    streamKeywordRegex.lastIndex = endStreamPos + 'endstream'.length;
    streamMatch = streamKeywordRegex.exec(latin1);
  }

  const extractedSegments: string[] = [];
  for (const streamText of decompressedStreams) {
    const piece = extractTextFromPdfContentStream(streamText, cmap);
    if (piece.trim().length > 0) {
      extractedSegments.push(piece);
    }
  }

  const text = normalizeExtractedText(extractedSegments.join('\n\n'));
  const hasEncryptedFlag = /\/Encrypt\b/.test(latin1);

  if (text.length === 0) {
    return {
      text: '',
      format: 'pdf',
      ...(pageCount > 0 ? { pageCount } : {}),
      warning: hasEncryptedFlag
        ? 'This PDF appears to be encrypted and could not be extracted without a password.'
        : 'No selectable text could be extracted from this PDF (it may be a scanned image-only PDF).'
    };
  }

  return {
    text,
    format: 'pdf',
    ...(pageCount > 0 ? { pageCount } : {})
  };
}
