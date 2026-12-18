import type { EffectiveLocale } from '../../i18n';
import type { PickedKbFileResult } from '../../services/desktop-bridge';
import type { LoadedKbFileMeta, StagedKbFile } from './types';

export const SUPPORTED_DOC_EXTENSIONS = new Set([
  '.pdf',
  '.docx',
  '.md',
  '.markdown',
  '.txt',
  '.html',
  '.htm',
  '.json',
  '.yaml',
  '.yml',
  '.rst',
  '.csv',
  '.ts',
  '.tsx',
  '.js',
  '.py'
]);

export const SUPPORTED_DOC_ACCEPT_ATTR =
  '.pdf,.docx,.md,.markdown,.txt,.html,.htm,.json,.yaml,.yml,.rst,.csv,.ts,.tsx,.js,.py';

export const ENGINE_EXTRACTED_EXTENSIONS = new Set(['.pdf', '.docx', '.html', '.htm']);

export interface StagedFileResult {
  stagedFile: StagedKbFile | null;
  loadedMeta: LoadedKbFileMeta | null;
  contentText: string;
  sourceUri: string;
  suggestedTitle: string;
  error?: string;
}

export function getFileExtension(fileName: string): string {
  const idx = fileName.lastIndexOf('.');
  return idx >= 0 ? fileName.slice(idx).toLowerCase() : '';
}

export function isSupportedDocFile(fileName: string): boolean {
  return SUPPORTED_DOC_EXTENSIONS.has(getFileExtension(fileName));
}

export function isEngineExtractedExtension(ext: string): boolean {
  return ENGINE_EXTRACTED_EXTENSIONS.has(ext.toLowerCase());
}

export function uint8ArrayToBase64(bytes: Uint8Array): string {
  let binary = '';
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    const slice = bytes.subarray(i, Math.min(i + chunkSize, bytes.length));
    binary += String.fromCharCode(...slice);
  }
  return btoa(binary);
}

export function formatByteSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) {
    return '0 B';
  }
  if (bytes >= 1024 * 1024) {
    return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  }
  if (bytes >= 1024) {
    return `${Math.round(bytes / 1024)} KB`;
  }
  return `${bytes} B`;
}

export function stripFileExtension(fileName: string): string {
  const idx = fileName.lastIndexOf('.');
  return idx > 0 ? fileName.slice(0, idx) : fileName;
}

export function hasBinaryBytes(bytes: Uint8Array): boolean {
  const probeLen = Math.min(bytes.byteLength, 8_192);
  for (let i = 0; i < probeLen; i += 1) {
    if (bytes[i] === 0) {
      return true;
    }
  }
  return false;
}

export function formatUnsupportedBinaryError(fileName: string, locale: EffectiveLocale): string {
  if (locale === 'zh-CN') {
    return `暂不支持解析「${fileName}」：目前支持 .pdf、.docx、.md、.txt、.html、.json、.csv、.yaml 文档格式。`;
  }
  return `Unsupported binary format ("${fileName}"): supported formats are .pdf, .docx, .md, .txt, .html, .json, .csv, and .yaml.`;
}

export function stagePickedKbFile(
  picked: PickedKbFileResult,
  locale: EffectiveLocale
): StagedFileResult {
  const ext = getFileExtension(picked.fileName);
  const hasBase64Only = Boolean(picked.contentBase64) && picked.content === undefined;
  const isEngineExtracted =
    picked.isBinary || ENGINE_EXTRACTED_EXTENSIONS.has(ext) || hasBase64Only;
  if (picked.isBinary && !ENGINE_EXTRACTED_EXTENSIONS.has(ext)) {
    return {
      stagedFile: null,
      loadedMeta: null,
      contentText: '',
      sourceUri: '',
      suggestedTitle: '',
      error: formatUnsupportedBinaryError(picked.fileName, locale)
    };
  }
  if (isEngineExtracted) {
    return {
      stagedFile: {
        fileName: picked.fileName,
        ...(picked.path ? { filePath: picked.path } : {}),
        ...(picked.contentBase64 ? { contentBase64: picked.contentBase64 } : {}),
        ...(picked.content !== undefined ? { contentText: picked.content } : {}),
        sizeBytes: picked.sizeBytes,
        isEngineExtracted: true
      },
      loadedMeta: {
        fileName: picked.fileName,
        sizeBytes: picked.sizeBytes,
        engineExtracted: true
      },
      contentText: '',
      sourceUri: picked.path || picked.fileName,
      suggestedTitle: stripFileExtension(picked.fileName)
    };
  }
  const text = picked.content ?? '';
  return {
    stagedFile: {
      fileName: picked.fileName,
      ...(picked.path ? { filePath: picked.path } : {}),
      contentText: text,
      sizeBytes: picked.sizeBytes,
      isEngineExtracted: false
    },
    loadedMeta: {
      fileName: picked.fileName,
      chars: text.length,
      sizeBytes: picked.sizeBytes,
      engineExtracted: false
    },
    contentText: text,
    sourceUri: picked.path || picked.fileName,
    suggestedTitle: stripFileExtension(picked.fileName)
  };
}

export async function readBrowserFileForIngest(
  file: File,
  locale: EffectiveLocale
): Promise<StagedFileResult> {
  const ext = getFileExtension(file.name);
  const buffer = await file.arrayBuffer();
  const bytes = new Uint8Array(buffer);
  const looksBinary = hasBinaryBytes(bytes);

  if (looksBinary && !ENGINE_EXTRACTED_EXTENSIONS.has(ext)) {
    return {
      stagedFile: null,
      loadedMeta: null,
      contentText: '',
      sourceUri: '',
      suggestedTitle: '',
      error: formatUnsupportedBinaryError(file.name, locale)
    };
  }

  if (ENGINE_EXTRACTED_EXTENSIONS.has(ext) || looksBinary) {
    return {
      stagedFile: {
        fileName: file.name,
        contentBase64: uint8ArrayToBase64(bytes),
        sizeBytes: bytes.byteLength,
        isEngineExtracted: true
      },
      loadedMeta: {
        fileName: file.name,
        sizeBytes: bytes.byteLength,
        engineExtracted: true
      },
      contentText: '',
      sourceUri: file.name,
      suggestedTitle: stripFileExtension(file.name)
    };
  }

  const text = new TextDecoder('utf-8', { fatal: false }).decode(bytes);
  return {
    stagedFile: SUPPORTED_DOC_EXTENSIONS.has(ext)
      ? {
          fileName: file.name,
          contentText: text,
          sizeBytes: bytes.byteLength,
          isEngineExtracted: false
        }
      : null,
    loadedMeta: {
      fileName: file.name,
      chars: text.length,
      sizeBytes: bytes.byteLength,
      engineExtracted: false
    },
    contentText: text,
    sourceUri: file.name,
    suggestedTitle: stripFileExtension(file.name)
  };
}
