import {
  useCallback,
  useState,
  type ClipboardEvent,
  type DragEvent
} from 'react';
import type {
  ChatFileAttachment,
  ChatImageAttachment,
  SessionExtractFileAttachmentRpcParams,
  SessionExtractFileAttachmentRpcResult
} from '@fugue/protocol';
import type { EffectiveLocale, Messages } from '../../../i18n';
import {
  FUGUE_PEER_DRAG_MIME,
  FUGUE_WORKSPACE_FILE_DRAG_MIME,
  formatEngineShortLabel,
  getActiveDragPreview,
  setActiveDragPreview,
  shouldCollapseLargePaste,
  type PeerDragPayload,
  type WorkspaceFileDragPayload
} from './composer-chips-types';
import {
  MAX_FILE_ATTACHMENTS,
  MAX_IMAGE_ATTACHMENTS,
  MAX_IMAGE_ATTACHMENT_BYTES,
  MAX_TEXT_FILE_EXTRACT_CHARS,
  classifyAttachmentFile,
  decodeBase64FromDataUrl,
  formatAttachmentBytes,
  readFileAsDataUrl
} from './constants';
import { compressImageAttachment } from './image-compress';

export interface UseAttachmentIngestParams {
  locale: EffectiveLocale;
  m: Messages;
  attachmentsCount: number;
  fileAttachmentsCount: number;
  onAttachmentsChange: (
    next: ChatImageAttachment[] | ((prev: ChatImageAttachment[]) => ChatImageAttachment[])
  ) => void;
  onFileAttachmentsChange?: (
    next: ChatFileAttachment[] | ((prev: ChatFileAttachment[]) => ChatFileAttachment[])
  ) => void;
  onExtractFileAttachment?: (
    params: SessionExtractFileAttachmentRpcParams
  ) => Promise<SessionExtractFileAttachmentRpcResult | null>;
  onAddPeerChip?: (peer: PeerDragPayload) => void;
  onAddFilePathChip?: (file: WorkspaceFileDragPayload) => void;
  onAddPastedSnippet?: (text: string, lineCount: number, charCount: number) => void;
  onSubmitErrorChange: (next: string | null) => void;
}

export function useAttachmentIngest({
  locale,
  m,
  attachmentsCount,
  fileAttachmentsCount,
  onAttachmentsChange,
  onFileAttachmentsChange,
  onExtractFileAttachment,
  onAddPeerChip,
  onAddFilePathChip,
  onAddPastedSnippet,
  onSubmitErrorChange
}: UseAttachmentIngestParams) {
  const [isDraggingImage, setIsDraggingImage] = useState(false);
  const [dragHint, setDragHint] = useState<string | null>(null);

  const addPickedOrDroppedFiles = useCallback(
    async (files: readonly File[]) => {
      if (files.length === 0) {
        return;
      }
      const acceptedImages: ChatImageAttachment[] = [];
      const acceptedFiles: ChatFileAttachment[] = [];
      let remainingImageSlots = MAX_IMAGE_ATTACHMENTS - attachmentsCount;
      let remainingFileSlots = MAX_FILE_ATTACHMENTS - fileAttachmentsCount;
      let errorMsg: string | null = null;

      for (const file of files) {
        const classified = classifyAttachmentFile(file);
        if (!classified.ok) {
          errorMsg =
            classified.reason === 'too_large'
              ? locale === 'zh-CN'
                ? '单个附件超出大小限制（原始图片/文档 ≤ 20 MB，压缩后图片 ≤ 8 MB）。'
                : 'Attachment exceeds size limit (raw images/documents ≤ 20 MB, compressed images ≤ 8 MB).'
              : locale === 'zh-CN'
                ? `暂不支持该文件格式：${file.name}`
                : `Unsupported attachment format: ${file.name}`;
          continue;
        }
        if (classified.kind === 'image') {
          if (remainingImageSlots <= 0) {
            errorMsg = m.composer.maxAttachmentsHint(MAX_IMAGE_ATTACHMENTS);
            continue;
          }
          try {
            const compressed = await compressImageAttachment(file, classified.mimeType);
            if (compressed && compressed.compressedBytes > MAX_IMAGE_ATTACHMENT_BYTES) {
              errorMsg =
                locale === 'zh-CN'
                  ? `图片压缩后仍超过 8 MB 上限：${file.name}`
                  : `Image still exceeds 8 MB after compression: ${file.name}`;
              continue;
            }
            if (compressed?.dataBase64) {
              acceptedImages.push({
                id: `img-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`,
                mimeType: compressed.mimeType,
                dataBase64: compressed.dataBase64,
                ...(file.name ? { fileName: file.name } : {})
              });
              remainingImageSlots -= 1;
            }
          } catch {
            errorMsg = locale === 'zh-CN' ? '无法读取图片文件。' : 'Failed to read image attachment.';
          }
          continue;
        }
        if (!onFileAttachmentsChange) {
          continue;
        }
        if (remainingFileSlots <= 0) {
          errorMsg =
            locale === 'zh-CN'
              ? `单条消息最多附加 ${MAX_FILE_ATTACHMENTS} 个文档/代码文件。`
              : `At most ${MAX_FILE_ATTACHMENTS} file attachments per message.`;
          continue;
        }
        if (classified.kind === 'text') {
          try {
            const rawText = await file.text();
            const truncated = rawText.length > MAX_TEXT_FILE_EXTRACT_CHARS;
            acceptedFiles.push({
              id: `file-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`,
              fileName: file.name || 'attachment.txt',
              ...(file.type ? { mimeType: file.type } : {}),
              format: classified.format,
              textContent: truncated ? rawText.slice(0, MAX_TEXT_FILE_EXTRACT_CHARS) : rawText,
              sizeBytes: file.size,
              ...(truncated ? { truncated: true } : {})
            });
            remainingFileSlots -= 1;
          } catch {
            errorMsg =
              locale === 'zh-CN'
                ? `无法读取文本文件：${file.name}`
                : `Failed to read text file: ${file.name}`;
          }
        } else {
          try {
            const contentBase64 = decodeBase64FromDataUrl(await readFileAsDataUrl(file));
            if (onExtractFileAttachment && contentBase64) {
              const extracted = await onExtractFileAttachment({
                fileName: file.name,
                ...(file.type ? { mimeType: file.type } : {}),
                contentBase64
              });
              if (extracted?.attachment) {
                acceptedFiles.push(extracted.attachment);
                remainingFileSlots -= 1;
                continue;
              }
            }
            acceptedFiles.push({
              id: `file-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`,
              fileName: file.name,
              ...(file.type ? { mimeType: file.type } : {}),
              format: classified.format,
              textContent: `[${file.name}] (${classified.format.toUpperCase()}, ${formatAttachmentBytes(file.size)})`,
              sizeBytes: file.size
            });
            remainingFileSlots -= 1;
          } catch {
            errorMsg =
              locale === 'zh-CN'
                ? `提取文档内容失败：${file.name}`
                : `Failed to extract document: ${file.name}`;
          }
        }
      }

      if (acceptedImages.length > 0) {
        onAttachmentsChange((prev) => [...prev, ...acceptedImages].slice(0, MAX_IMAGE_ATTACHMENTS));
      }
      if (acceptedFiles.length > 0 && onFileAttachmentsChange) {
        onFileAttachmentsChange((prev) => [...prev, ...acceptedFiles].slice(0, MAX_FILE_ATTACHMENTS));
      }
      if (errorMsg) {
        onSubmitErrorChange(errorMsg);
      } else if (acceptedImages.length > 0 || acceptedFiles.length > 0) {
        onSubmitErrorChange(null);
      }
    },
    [
      attachmentsCount,
      fileAttachmentsCount,
      locale,
      m.composer,
      onAttachmentsChange,
      onExtractFileAttachment,
      onFileAttachmentsChange,
      onSubmitErrorChange
    ]
  );

  const handlePaste = (event: ClipboardEvent<HTMLTextAreaElement>) => {
    const clipboardData = event.clipboardData;
    if (!clipboardData) {
      return;
    }
    const pastedFiles: File[] = [];
    if (clipboardData.items && clipboardData.items.length > 0) {
      for (const item of Array.from(clipboardData.items)) {
        if (item.kind === 'file') {
          const file = item.getAsFile();
          if (file) {
            pastedFiles.push(file);
          }
        }
      }
    } else if (clipboardData.files && clipboardData.files.length > 0) {
      pastedFiles.push(...Array.from(clipboardData.files));
    }
    if (pastedFiles.length === 0) {
      const plain = clipboardData.getData('text/plain');
      if (plain && onAddPastedSnippet) {
        const analysis = shouldCollapseLargePaste(plain);
        if (analysis.collapse) {
          event.preventDefault();
          onAddPastedSnippet(plain, analysis.lineCount, analysis.charCount);
        }
      }
      return;
    }
    if (!clipboardData.getData('text/plain')) {
      event.preventDefault();
    }
    void addPickedOrDroppedFiles(pastedFiles);
  };

  const handleDragOver = (event: DragEvent<HTMLFormElement>) => {
    const types = Array.from(event.dataTransfer?.types ?? []);
    const isPeer = types.includes(FUGUE_PEER_DRAG_MIME);
    const isWorkspaceFile = types.includes(FUGUE_WORKSPACE_FILE_DRAG_MIME);
    const isOsFiles = types.includes('Files');
    if (!isPeer && !isWorkspaceFile && !isOsFiles) {
      return;
    }
    event.preventDefault();
    const zh = locale === 'zh-CN';
    const preview = getActiveDragPreview();
    let nextHint: string;
    if (isPeer) {
      const peer = preview?.kind === 'peer' ? preview.peer : undefined;
      nextHint = peer
        ? zh
          ? `拖放以连接 @${peer.displayName} · ${formatEngineShortLabel(peer.engineType)}`
          : `Drop to connect @${peer.displayName} · ${formatEngineShortLabel(peer.engineType)}`
        : zh
          ? '拖放以连接协作者'
          : 'Drop to connect peer agent';
    } else if (isWorkspaceFile) {
      const file = preview?.kind === 'file' ? preview.file : undefined;
      nextHint = file
        ? zh
          ? `拖放以引用 @${file.path}`
          : `Drop to reference @${file.path}`
        : zh
          ? '拖放以引用工作区文件'
          : 'Drop to reference workspace file';
    } else {
      const count = event.dataTransfer?.items?.length || event.dataTransfer?.files?.length || 1;
      nextHint = zh
        ? `拖放以引用 ${count} 个项目`
        : `Drop to attach ${count} ${count === 1 ? 'item' : 'items'}`;
    }
    if (!isDraggingImage) {
      setIsDraggingImage(true);
    }
    if (dragHint !== nextHint) {
      setDragHint(nextHint);
    }
  };

  const handleDragLeave = (event: DragEvent<HTMLFormElement>) => {
    if (event.currentTarget.contains(event.relatedTarget as Node | null)) {
      return;
    }
    setIsDraggingImage(false);
    setDragHint(null);
  };

  const handleDrop = (event: DragEvent<HTMLFormElement>) => {
    setIsDraggingImage(false);
    setDragHint(null);
    const preview = getActiveDragPreview();
    setActiveDragPreview(null);

    const peerRaw = event.dataTransfer?.getData(FUGUE_PEER_DRAG_MIME);
    if (peerRaw || preview?.kind === 'peer') {
      event.preventDefault();
      try {
        const parsed = peerRaw
          ? (JSON.parse(peerRaw) as PeerDragPayload)
          : preview?.peer;
        if (parsed?.agentId && parsed.displayName) {
          onAddPeerChip?.(parsed);
        }
      } catch {
        if (preview?.peer) {
          onAddPeerChip?.(preview.peer);
        }
      }
      return;
    }

    const fileRaw = event.dataTransfer?.getData(FUGUE_WORKSPACE_FILE_DRAG_MIME);
    if (fileRaw || preview?.kind === 'file') {
      event.preventDefault();
      try {
        const parsed = fileRaw
          ? (JSON.parse(fileRaw) as WorkspaceFileDragPayload)
          : preview?.file;
        if (parsed?.path) {
          onAddFilePathChip?.(parsed);
        }
      } catch {
        if (preview?.file) {
          onAddFilePathChip?.(preview.file);
        }
      }
      return;
    }

    const files = Array.from(event.dataTransfer?.files ?? []);
    if (files.length === 0) {
      return;
    }
    event.preventDefault();
    void addPickedOrDroppedFiles(files);
  };

  return {
    isDraggingImage,
    dragHint,
    addPickedOrDroppedFiles,
    handlePaste,
    handleDragOver,
    handleDragLeave,
    handleDrop
  };
}
