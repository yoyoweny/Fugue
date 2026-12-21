import { useState } from 'react';
import { CaretDown, CaretRight, Check, Copy, SlidersHorizontal } from '@phosphor-icons/react';
import type { CloudConnectionStatus } from '@fugue/protocol';
import type { EffectiveLocale, Messages } from '../../i18n';
import { DEFAULT_PRODUCTION_CLOUD_SERVER_URL } from '../../state/helpers/provider-defaults';
import { INPUT_FIELD_CLASS } from '../settings/shared';
import { QrCodeSvg } from '../ui/QrCodeSvg';
import { copyTextToClipboard } from './helpers';

export interface AdvancedServerOptionsProps {
  locale: EffectiveLocale;
  copy: Messages['accountSync'];
  status: CloudConnectionStatus | null;
  customServerUrl: string;
  onCustomServerUrlChange: (value: string) => void;
  open: boolean;
  onToggle: () => void;
}

/**
 * Collapsed-by-default disclosure that keeps custom self-hosted server URL and LAN pairing
 * out of the primary sign-in flow (§2.1 Kill List / Platform Alignment).
 */
export function AdvancedServerOptions({
  locale,
  copy,
  status,
  customServerUrl,
  onCustomServerUrlChange,
  open,
  onToggle
}: AdvancedServerOptionsProps) {
  const zh = locale === 'zh-CN';
  const [copiedLan, setCopiedLan] = useState(false);

  const handleCopyLan = async (value: string) => {
    await copyTextToClipboard(value);
    setCopiedLan(true);
    window.setTimeout(() => setCopiedLan(false), 1800);
  };

  return (
    <div className="border-t border-[var(--edge-whisper)] pt-3">
      <button
        type="button"
        data-testid="advanced-server-options-toggle"
        aria-expanded={open}
        onClick={onToggle}
        className="inline-flex items-center gap-1.5 text-[12px] font-medium text-[var(--ink-muted)] hover:text-[var(--ink-primary)] transition-colors cursor-pointer"
      >
        {open ? (
          <CaretDown size={12} weight="bold" aria-hidden="true" />
        ) : (
          <CaretRight size={12} weight="bold" aria-hidden="true" />
        )}
        <SlidersHorizontal size={13} weight="regular" aria-hidden="true" />
        <span>{zh ? '高级服务器选项' : 'Advanced server options'}</span>
      </button>

      {open && (
        <div
          data-testid="advanced-server-options-panel"
          className="mt-3 flex flex-col gap-4"
        >
          <div className="flex flex-col gap-1.5">
            <label className="text-[12px] font-medium text-[var(--ink-secondary)]">
              {copy.selfHostedServerTitle}
            </label>
            <input
              type="url"
              data-testid="custom-server-url-input"
              value={customServerUrl}
              onChange={(e) => onCustomServerUrlChange(e.target.value)}
              placeholder={status?.serverUrl || DEFAULT_PRODUCTION_CLOUD_SERVER_URL}
              className={`w-full px-3 py-2 font-mono text-[12px] ${INPUT_FIELD_CLASS}`}
            />
            <p className="text-[11.5px] leading-relaxed text-[var(--ink-muted)]">
              {copy.selfHostedServerHint}
            </p>
          </div>

          {status?.lanPairing && (
            <div
              data-testid="lan-pairing-advanced-panel"
              className="flex flex-col gap-2.5 border-t border-[var(--edge-whisper)] pt-3"
            >
              <div className="text-[12px] font-medium text-[var(--ink-primary)]">
                {copy.lanPairingTitle}
              </div>
              <p className="text-[11.5px] leading-relaxed text-[var(--ink-muted)]">
                {copy.lanPairingSubtitle}
              </p>
              <div className="flex items-start gap-3">
                <QrCodeSvg
                  value={status.lanPairing.qrPayload}
                  sizePx={96}
                  ariaLabel={copy.lanPairingQrAlt}
                  testId="lan-pairing-qr-svg"
                />
                <div className="flex min-w-0 flex-1 flex-col gap-2">
                  <span className="truncate font-mono text-[11.5px] text-[var(--ink-secondary)]">
                    {status.lanPairing.lanUrl}
                  </span>
                  <button
                    type="button"
                    onClick={() => void handleCopyLan(status.lanPairing!.lanUrl)}
                    className="inline-flex w-fit items-center gap-1.5 rounded-lg bg-[var(--surface-field)] px-2.5 py-1.5 text-[11.5px] font-medium text-[var(--ink-primary)] hover:bg-[var(--surface-active)] transition-colors cursor-pointer"
                  >
                    {copiedLan ? (
                      <Check
                        size={12}
                        weight="bold"
                        className="text-[var(--tone-emerald)]"
                        aria-hidden="true"
                      />
                    ) : (
                      <Copy size={12} weight="regular" aria-hidden="true" />
                    )}
                    <span>{copiedLan ? copy.lanPairingCopied : copy.lanPairingCopyAddress}</span>
                  </button>
                </div>
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
