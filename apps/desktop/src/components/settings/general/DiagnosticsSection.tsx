import { useState } from 'react';
import {
  buildRedactedDiagnosticBundle,
  hasExternalRuntimeObserver
} from '@fugue/client-core';
import type {
  DiagnosticsExportBundleRpcResult,
  GeneralUserPreferences,
  PreferencesUpdateRpcParams
} from '@fugue/protocol';
import type { EffectiveLocale } from '../../../i18n';
import { Switch } from '../../ui/Switch';
import { DiagnosticsPreviewModal } from './DiagnosticsPreviewModal';

export interface DiagnosticsSectionProps {
  locale: EffectiveLocale;
  preferences: GeneralUserPreferences;
  busyPreferences: boolean;
  canUpdate: boolean;
  onPatchPreferences: (patch: PreferencesUpdateRpcParams) => Promise<boolean>;
  onExportDiagnosticsBundle?: () => Promise<DiagnosticsExportBundleRpcResult>;
  onError: (message: string | null) => void;
}

export function DiagnosticsSection({
  locale,
  preferences,
  busyPreferences,
  canUpdate,
  onPatchPreferences,
  onExportDiagnosticsBundle,
  onError
}: DiagnosticsSectionProps) {
  const isZh = locale === 'zh-CN';
  const externalOverlayActive = hasExternalRuntimeObserver();

  const [exporting, setExporting] = useState(false);
  const [previewOpen, setPreviewOpen] = useState(false);
  const [bundleResult, setBundleResult] = useState<DiagnosticsExportBundleRpcResult | null>(null);

  const handleOpenPreview = async () => {
    if (exporting) return;
    onError(null);
    setExporting(true);
    try {
      if (onExportDiagnosticsBundle) {
        const res = await onExportDiagnosticsBundle();
        setBundleResult(res);
      } else {
        const built = buildRedactedDiagnosticBundle({
          appVersion: '0.10.0',
          runtime: 'desktop'
        });
        setBundleResult({
          bundle: built.bundle,
          json: built.json,
          summary: built.summary,
          externalObserverAttached: externalOverlayActive,
          anonymousDiagnosticsEnabled: preferences.anonymousDiagnosticsEnabled ?? true
        });
      }
      setPreviewOpen(true);
    } catch (err) {
      onError(err instanceof Error ? err.message : String(err));
    } finally {
      setExporting(false);
    }
  };

  return (
    <div className="flex flex-col" data-testid="diagnostics-settings-section">
      <div className="border-b border-[var(--edge-whisper)] pb-2.5 text-[13px] font-semibold text-[var(--ink-primary)]">
        {isZh ? '诊断与反馈' : 'Diagnostics & Privacy'}
      </div>

      <div className="flex flex-col divide-y divide-[var(--edge-whisper)]">
        {/* Row 1: Always visible in both Community OSS and Official builds */}
        <div className="flex items-center justify-between gap-4 py-3.5">
          <div className="min-w-0 flex flex-col gap-0.5">
            <span className="text-[13px] font-medium text-[var(--ink-primary)]">
              {isZh ? '导出脱敏诊断包' : 'Export Redacted Diagnostics'}
            </span>
            <span className="text-[12px] leading-relaxed text-[var(--ink-muted)]">
              {isZh
                ? '生成已移除密钥、路径与对话内容的诊断摘要，用于排查异常'
                : 'Generate a sanitized summary with keys, paths, and chat content stripped'}
            </span>
          </div>
          <button
            type="button"
            onClick={() => void handleOpenPreview()}
            disabled={exporting}
            data-testid="diagnostics-export-btn"
            className="h-8 shrink-0 rounded-lg bg-[var(--surface-field)] px-3 text-[12.5px] font-medium text-[var(--ink-primary)] hover:bg-[var(--surface-active)] transition-colors cursor-pointer disabled:opacity-55"
          >
            {exporting
              ? isZh
                ? '生成中...'
                : 'Generating...'
              : isZh
                ? '导出脱敏诊断包'
                : 'Export Diagnostics'}
          </button>
        </div>

        {/* Row 2: Strictly hidden in Community OSS builds (zero placeholder / zero disabled toggle) */}
        {externalOverlayActive && (
          <div
            className="flex items-center justify-between gap-4 py-3.5"
            data-testid="diagnostics-remote-toggle-row"
          >
            <div className="min-w-0 flex flex-col gap-0.5">
              <span className="text-[13px] font-medium text-[var(--ink-primary)]">
                {isZh ? '匿名使用统计与崩溃诊断' : 'Anonymous Usage & Crash Diagnostics'}
              </span>
              <span className="text-[12px] leading-relaxed text-[var(--ink-muted)]">
                {isZh
                  ? '仅记录匿名功能频次、耗时与脱敏错误指纹；绝不收集对话内容、代码、路径或密钥'
                  : 'Logs anonymous feature counts, timings, and redacted error fingerprints only; never collects chats, code, paths, or keys'}
              </span>
            </div>
            <Switch
              checked={preferences.anonymousDiagnosticsEnabled ?? true}
              disabled={busyPreferences || !canUpdate}
              ariaLabel={isZh ? '匿名使用统计与崩溃诊断' : 'Anonymous Usage & Crash Diagnostics'}
              onCheckedChange={(checked) =>
                void onPatchPreferences({ anonymousDiagnosticsEnabled: checked })
              }
            />
          </div>
        )}
      </div>

      <DiagnosticsPreviewModal
        open={previewOpen}
        locale={locale}
        result={bundleResult}
        canSubmitRemotely={externalOverlayActive}
        onOpenChange={setPreviewOpen}
      />
    </div>
  );
}
