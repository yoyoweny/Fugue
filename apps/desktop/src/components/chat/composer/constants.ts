import type { ExtractedDocumentFormat, ImageAttachmentMimeType } from '@fugue/protocol';
import type { EffectiveLocale } from '../../../i18n';
import { inferFormatFromFileName } from '../../../state/store-helpers';

export const MAX_IMAGE_ATTACHMENTS = 4;
export const MAX_IMAGE_ATTACHMENT_BYTES = 8 * 1024 * 1024;
export const MAX_RAW_IMAGE_INGEST_BYTES = 20 * 1024 * 1024;
export const MAX_FILE_ATTACHMENTS = 6;
export const MAX_FILE_ATTACHMENT_BYTES = 20 * 1024 * 1024;
export const MAX_TEXT_FILE_EXTRACT_CHARS = 120_000;

export const SUPPORTED_IMAGE_MIME_TYPES: ReadonlySet<ImageAttachmentMimeType> = new Set([
  'image/png',
  'image/jpeg',
  'image/webp',
  'image/gif'
]);

const BINARY_DOC_EXTENSIONS = new Set(['.pdf', '.docx']);
const TEXT_CODE_EXTENSIONS = new Set([
  '.txt', '.md', '.markdown', '.json', '.jsonl', '.yaml', '.yml', '.toml', '.ini', '.cfg', '.conf',
  '.csv', '.tsv', '.log', '.xml', '.html', '.htm', '.svg', '.css', '.scss', '.less', '.js', '.jsx',
  '.mjs', '.cjs', '.ts', '.tsx', '.mts', '.cts', '.py', '.rb', '.go', '.rs', '.java', '.kt', '.swift',
  '.c', '.cc', '.cpp', '.h', '.hpp', '.cs', '.php', '.sql', '.graphql', '.gql', '.sh', '.bash',
  '.zsh', '.fish', '.ps1', '.dockerfile', '.makefile', '.diff', '.patch'
]);

export const COMPOSER_FILE_ACCEPT =
  'image/png,image/jpeg,image/webp,image/gif,.pdf,.docx,.md,.markdown,.txt,.json,.jsonl,.yaml,.yml,.toml,.csv,.tsv,.log,.xml,.html,.htm,.svg,.css,.scss,.js,.jsx,.ts,.tsx,.py,.go,.rs,.java,.kt,.swift,.c,.cpp,.h,.sql,.sh,.diff,.patch';

export type SlashCommandId = 'plan' | 'swarm' | 'compact' | 'learn' | 'clear';

export interface SlashCommandItem {
  id: SlashCommandId;
  command: string;
  description: string;
}

export function filterSlashCommands(
  draft: string,
  locale: EffectiveLocale
): SlashCommandItem[] {
  if (!draft.startsWith('/') || draft.includes(' ') || draft.includes('\n')) {
    return [];
  }
  const isZh = locale === 'zh-CN';
  const catalog: SlashCommandItem[] = [
    {
      id: 'plan',
      command: '/plan',
      description: isZh
        ? '制定分步执行方案并等待你的确认'
        : 'Create a step-by-step plan before editing'
    },
    {
      id: 'swarm',
      command: '/swarm',
      description: isZh
        ? '派生多 Agent 蜂群并行协作完成任务'
        : 'Run parallel multi-agent swarm collaboration'
    },
    {
      id: 'compact',
      command: '/compact',
      description: isZh
        ? '立即整理当前对话上下文释放窗口空间'
        : 'Compact current conversation context now'
    },
    {
      id: 'learn',
      command: '/learn',
      description: isZh
        ? '将本次经验或约束沉淀为永久记忆规则'
        : 'Distill a permanent rule into MEMORY.md'
    },
    {
      id: 'clear',
      command: '/clear',
      description: isZh ? '开始一段全新对话' : 'Start a fresh conversation'
    }
  ];
  const query = draft.slice(1).toLowerCase();
  if (!query) {
    return catalog;
  }
  return catalog.filter(
    (item) => item.id.startsWith(query) || item.command.slice(1).includes(query)
  );
}

export function classifyAttachmentFile(file: {
  name: string;
  type: string;
  size: number;
}):
  | { ok: true; kind: 'image'; mimeType: ImageAttachmentMimeType }
  | { ok: true; kind: 'text' | 'binary_doc'; format: ExtractedDocumentFormat }
  | { ok: false; reason: 'too_large' | 'unsupported_type' } {
  const mime = file.type.trim().toLowerCase();
  if (SUPPORTED_IMAGE_MIME_TYPES.has(mime as ImageAttachmentMimeType)) {
    if (file.size > MAX_RAW_IMAGE_INGEST_BYTES) {
      return { ok: false, reason: 'too_large' };
    }
    return { ok: true, kind: 'image', mimeType: mime as ImageAttachmentMimeType };
  }

  const lowerName = file.name.trim().toLowerCase();
  const dotIdx = lowerName.lastIndexOf('.');
  const ext = dotIdx >= 0 ? lowerName.slice(dotIdx) : '';

  if (
    BINARY_DOC_EXTENSIONS.has(ext) ||
    mime === 'application/pdf' ||
    mime === 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
  ) {
    if (file.size > MAX_FILE_ATTACHMENT_BYTES) {
      return { ok: false, reason: 'too_large' };
    }
    return { ok: true, kind: 'binary_doc', format: inferFormatFromFileName(file.name) };
  }

  const isTextMime =
    mime.startsWith('text/') ||
    mime === 'application/json' ||
    mime === 'application/xml' ||
    mime === 'application/javascript' ||
    mime === 'application/typescript' ||
    mime === 'application/x-yaml';
  if (isTextMime || TEXT_CODE_EXTENSIONS.has(ext)) {
    if (file.size > MAX_FILE_ATTACHMENT_BYTES) {
      return { ok: false, reason: 'too_large' };
    }
    return { ok: true, kind: 'text', format: inferFormatFromFileName(file.name) };
  }

  return { ok: false, reason: 'unsupported_type' };
}

export function validateImageFile(file: {
  type: string;
  size: number;
  name?: string;
}):
  | { ok: true; mimeType: ImageAttachmentMimeType }
  | { ok: false; reason: 'unsupported_type' | 'too_large' } {
  const normalizedType = file.type.trim().toLowerCase() as ImageAttachmentMimeType;
  if (!SUPPORTED_IMAGE_MIME_TYPES.has(normalizedType)) {
    return { ok: false, reason: 'unsupported_type' };
  }
  if (file.size > MAX_IMAGE_ATTACHMENT_BYTES) {
    return { ok: false, reason: 'too_large' };
  }
  return { ok: true, mimeType: normalizedType };
}

export function formatAttachmentBytes(sizeBytes?: number): string {
  if (!sizeBytes || !Number.isFinite(sizeBytes) || sizeBytes <= 0) {
    return '';
  }
  if (sizeBytes < 1024) {
    return `${sizeBytes} B`;
  }
  if (sizeBytes < 1024 * 1024) {
    return `${Math.max(1, Math.round(sizeBytes / 1024))} KB`;
  }
  return `${(sizeBytes / (1024 * 1024)).toFixed(1)} MB`;
}

export function readFileAsDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === 'string') {
        resolve(reader.result);
      } else {
        reject(new Error('Failed to decode image file.'));
      }
    };
    reader.onerror = () => {
      reject(reader.error ?? new Error('Failed to read image file.'));
    };
    reader.readAsDataURL(file);
  });
}

export function decodeBase64FromDataUrl(dataUrl: string): string {
  const commaIdx = dataUrl.indexOf(',');
  return commaIdx >= 0 ? dataUrl.slice(commaIdx + 1) : dataUrl;
}
