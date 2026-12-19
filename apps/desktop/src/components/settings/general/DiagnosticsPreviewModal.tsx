import { useEffect, useRef, useState } from 'react';
import { Check, Copy, DownloadSimple, PaperPlaneTilt, ShieldCheck } from '@phosphor-icons/react';
import {
  submitRedactedDiagnosticBundle,
  type RedactedDiagnosticBundle
} from '@fugue/client-core';
import type { DiagnosticsExportBundleRpcResult } from '@fugue/protocol';
import type { EffectiveLocale } from '../../../i18n';
import { DialogShell } from '../../ui/DialogShell';

export interface DiagnosticsPreviewModalProps {
  open: boolean;
  locale: EffectiveLocale;
  result: DiagnosticsExportBundleRpcResult | null;
  canSubmitRemotely: boolean;
  onOpenChange: (open: boolean) => void;
}

function formatDiagnosticsFilename(now = new Date()): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  const y = now.getFullYear();
  const m = pad(now.getMonth() + 1);
  const d = pad(now.getDate());
  const hh = pad(now.getHours());
  const mm = pad(now.getMinutes());
  return `fugue-diagnostics-${y}${m}${d}-${hh}${mm}.json`;
}

async function copyTextToClipboard(text: string): Promise<boolean> {
  try {
    if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    // Fallback below.
  }
  try {
    if (typeof document !== 'undefined') {
      const textarea = document.createElement('textarea');
      textarea.value = text;
      textarea.style.position = 'fixed';
      textarea.style.opacity = '0';
      document.body.appendChild(textarea);
      textarea.select();
      const ok = document.execCommand('copy');
      document.body.removeChild(textarea);
      return ok;
    }
  } catch {
    return false;
  }
  return false;
}

function downloadJsonFile(jsonText: string): void {
  if (typeof document === 'undefined' || typeof Blob === 'undefined' || typeof URL === 'undefined') {
    return;
  }
  const blob = new Blob([jsonText], { type: 'application/json;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = formatDiagnosticsFilename();
  document.body.appendChild(anchor);
  anchor.click();
  document.body.removeChild(anchor);
  setTimeout(() => URL.revokeObjectURL(url), 1_000);
}

export function DiagnosticsPreviewModal({
  open,
  locale,
  result,
  canSubmitRemotely,
  onOpenChange
}: DiagnosticsPreviewModalProps) {
  const isZh = locale === 'zh-CN';
  const [copiedJson, setCopiedJson] = useState(false);
  const [copiedRef, setCopiedRef] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [submittedRef, setSubmittedRef] = useState<string | null>(null);
  const [submitFailed, setSubmitFailed] = useState(false);

  const copyJsonTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const copyRefTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    if (!open) {
      setCopiedJson(false);
      setCopiedRef(false);
      setSubmitting(false);
      setSubmittedRef(null);
      setSubmitFailed(false);
    }
  }, [open, result]);

  useEffect(() => {
    return () => {
      if (copyJsonTimerRef.current) clearTimeout(copyJsonTimerRef.current);
      if (copyRefTimerRef.current) clearTimeout(copyRefTimerRef.current);
    };
  }, []);

  const jsonText = result?.json ?? '';

  const handleCopyJson = async () => {
    if (!jsonText) return;
    await copyTextToClipboard(jsonText);
    setCopiedJson(true);
    if (copyJsonTimerRef.current) clearTimeout(copyJsonTimerRef.current);
    copyJsonTimerRef.current = setTimeout(() => setCopiedJson(false), 2_000);
  };

  const handleCopyRef = async () => {
    if (!submittedRef) return;
    await copyTextToClipboard(submittedRef);
    setCopiedRef(true);
    if (copyRefTimerRef.current) clearTimeout(copyRefTimerRef.current);
    copyRefTimerRef.current = setTimeout(() => setCopiedRef(false), 2_000);
  };

  const handleSubmit = async () => {
    if (!result || !canSubmitRemotely || submitting) return;
    setSubmitting(true);
    setSubmitFailed(false);
    try {
      const res = await submitRedactedDiagnosticBundle(
        result.bundle as unknown as RedactedDiagnosticBundle
      );
      if (res.submitted) {
        setSubmittedRef(res.bundleId ?? 'DIAG-LOCAL');
      } else {
        setSubmitFailed(true);
      }
    } catch {
      setSubmitFailed(true);
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <DialogShell
      open={open}
      onOpenChange={onOpenChange}
      title={isZh ? '脱敏诊断包预览' : 'Redacted Diagnostics Preview'}
      closeLabel={isZh ? '关闭' : 'Close'}
      layer="nested"
      contentClassName="w-[min(560px,calc(100vw-32px))] max-h-[min(84dvh,640px)]"
      headerExtra={
        <span
          data-testid="diagnostics-redacted-pill"
          className="mt-1 inline-flex w-fit items-center gap-1 rounded-full bg-[var(--tone-emerald-soft)] px-2 py-0.5 text-[11px] font-medium text-[var(--tone-emerald)]"
        >
          <ShieldCheck size={12} weight="bold" aria-hidden="true" />
          <span>{isZh ? '已脱敏 · 无密钥与对话' : 'Redacted · No secrets or chats'}</span>
        </span>
      }
    >
      <div className="flex flex-col gap-3 px-6 pb-5" data-testid="diagnostics-preview-modal">
        <pre
          data-testid="diagnostics-preview-json"
          className="max-h-[300px] overflow-auto rounded-xl bg-[var(--surface-code)] p-3.5 font-mono text-[11.5px] leading-relaxed text-[var(--ink-primary)] select-text"
        >
          {jsonText}
        </pre>

        {submitFailed && (
          <p
            role="alert"
            className="text-[12px] leading-snug text-[var(--tone-rose)]"
            data-testid="diagnostics-submit-error"
          >
            {isZh
              ? '提交失败，可先保存本地文件发送给支持团队'
              : 'Submission failed. Save the local JSON file to share with support.'}
          </p>
        )}

        <div className="flex flex-wrap items-center justify-between gap-2.5 border-t border-[var(--edge-whisper)] pt-3.5">
          {submittedRef ? (
            <div
              className="flex items-center gap-2 text-[12px] text-[var(--tone-emerald)]"
              data-testid="diagnostics-submit-receipt"
            >
              <Check size={13} weight="bold" aria-hidden="true" />
              <span className="font-mono font-medium">
                {isZh ? `已提交 · 参考码 ${submittedRef}` : `Submitted · ${submittedRef}`}
              </span>
              <button
                type="button"
                onClick={() => void handleCopyRef()}
                className="inline-flex h-7 items-center gap-1 rounded-md bg-[var(--surface-field)] px-2 font-mono text-[11.5px] font-medium text-[var(--ink-primary)] hover:bg-[var(--surface-active)] transition-colors cursor-pointer"
              >
                {copiedRef
                  ? isZh
                    ? '已复制'
                    : 'Copied'
                  : isZh
                    ? '复制参考码'
                    : 'Copy Ref'}
              </button>
            </div>
          ) : (
            <div />
          )}

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => void handleCopyJson()}
              disabled={!jsonText}
              data-testid="diagnostics-copy-json-btn"
              className="inline-flex h-8 items-center gap-1.5 rounded-lg bg-[var(--surface-field)] px-3 text-[12.5px] font-medium text-[var(--ink-primary)] hover:bg-[var(--surface-active)] transition-colors cursor-pointer disabled:opacity-50"
            >
              {copiedJson ? (
                <Check size={13} weight="bold" aria-hidden="true" />
              ) : (
                <Copy size={13} weight="regular" aria-hidden="true" />
              )}
              <span>
                {copiedJson
                  ? isZh
                    ? '已复制'
                    : 'Copied'
                  : isZh
                    ? '复制内容'
                    : 'Copy JSON'}
              </span>
            </button>

            <button
              type="button"
              onClick={() => downloadJsonFile(jsonText)}
              disabled={!jsonText}
              data-testid="diagnostics-save-json-btn"
              className="inline-flex h-8 items-center gap-1.5 rounded-lg bg-[var(--surface-field)] px-3 text-[12.5px] font-medium text-[var(--ink-primary)] hover:bg-[var(--surface-active)] transition-colors cursor-pointer disabled:opacity-50"
            >
              <DownloadSimple size={13} weight="regular" aria-hidden="true" />
              <span>{isZh ? '保存为 .json' : 'Save .json'}</span>
            </button>

            {canSubmitRemotely && !submittedRef && (
              <button
                type="button"
                onClick={() => void handleSubmit()}
                disabled={!jsonText || submitting}
                data-testid="diagnostics-submit-remote-btn"
                className="inline-flex h-8 items-center gap-1.5 rounded-lg bg-[var(--accent)] px-3.5 text-[12.5px] font-medium text-[var(--accent-contrast)] hover:opacity-92 transition-opacity cursor-pointer disabled:opacity-55"
              >
                <PaperPlaneTilt size={13} weight="bold" aria-hidden="true" />
                <span>
                  {submitting
                    ? isZh
                      ? '提交中...'
                      : 'Submitting...'
                    : submitFailed
                      ? isZh
                        ? '重试提交'
                        : 'Retry Submit'
                      : isZh
                        ? '提交至诊断服务'
                        : 'Submit Diagnostics'}
                </span>
              </button>
            )}
          </div>
        </div>
      </div>
    </DialogShell>
  );
}
