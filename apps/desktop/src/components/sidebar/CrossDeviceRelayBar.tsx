import { X } from '@phosphor-icons/react';
import type { CloudConnectionStatus, CloudDeviceSummary } from '@fugue/protocol';
import type { EffectiveLocale } from '../../i18n';

export interface CrossDeviceRelayBarProps {
  locale: EffectiveLocale;
  cloudStatus?: CloudConnectionStatus;
  dismissedDeviceIds?: readonly string[];
  onTakeOverDevice: (device: CloudDeviceSummary) => void;
  onDismissDevice: (deviceId: string) => void;
}

export function pickActiveRemoteRelayDevice(
  cloudStatus?: CloudConnectionStatus,
  dismissedDeviceIds: readonly string[] = []
): CloudDeviceSummary | null {
  if (!cloudStatus?.loggedIn || !Array.isArray(cloudStatus.devices)) {
    return null;
  }
  const dismissed = new Set(dismissedDeviceIds);
  for (const device of cloudStatus.devices) {
    if (
      device.deviceId !== cloudStatus.deviceId &&
      device.online &&
      !dismissed.has(device.deviceId) &&
      (device.activeRunCount ?? 0) > 0
    ) {
      return device;
    }
  }
  return null;
}

/**
 * Quiet Cross-Device Live Relay Bar (`quiet-power-interactions.md` §8):
 * - Mounted at top of Left Sidebar ONLY when another paired online device is actively running
 * - Strictly 36px height, 10px radius, `--surface-field` + `1px --edge-whisper`, 180ms fade
 */
export function CrossDeviceRelayBar({
  locale,
  cloudStatus,
  dismissedDeviceIds = [],
  onTakeOverDevice,
  onDismissDevice
}: CrossDeviceRelayBarProps) {
  const activeRemote = pickActiveRemoteRelayDevice(cloudStatus, dismissedDeviceIds);
  if (!activeRemote) {
    return null;
  }

  const zh = locale === 'zh-CN';
  const ariaLabel = zh
    ? `${activeRemote.name} 正在运行 · 接管`
    : `${activeRemote.name} running · Take over`;

  return (
    <div
      data-testid="cross-device-relay-bar"
      data-relay-device-id={activeRemote.deviceId}
      className="fg-quiet-enter mx-3 mb-2 flex h-[36px] items-center gap-1 rounded-[10px] bg-[var(--surface-field)] px-2.5 ring-1 ring-inset ring-[var(--edge-whisper)] transition-opacity duration-[180ms] ease-[cubic-bezier(0.22,1,0.36,1)]"
    >
      <button
        type="button"
        title={ariaLabel}
        aria-label={ariaLabel}
        onClick={() => onTakeOverDevice(activeRemote)}
        className="flex min-w-0 flex-1 items-center gap-1.5 text-left text-[11.5px] font-medium text-[var(--ink-primary)] hover:text-[var(--accent-ink)] transition-colors cursor-pointer"
      >
        <span className="fg-dot-pulse shrink-0" data-tone="emerald" aria-hidden="true" />
        <span className="min-w-0 truncate">{activeRemote.name}</span>
        <span className="shrink-0 font-normal text-[var(--ink-secondary)]">
          {zh ? '运行中' : 'running'}
        </span>
        <span className="shrink-0 text-[var(--accent-ink)]">
          · {zh ? '接管' : 'Take over'}
        </span>
      </button>
      <button
        type="button"
        aria-label={zh ? '收起跨设备接力提示' : 'Dismiss live relay notice'}
        onClick={() => onDismissDevice(activeRemote.deviceId)}
        className="inline-flex h-5 w-5 shrink-0 items-center justify-center rounded-md text-[var(--ink-muted)] hover:bg-[var(--surface-hover)] hover:text-[var(--ink-primary)] transition-colors cursor-pointer"
      >
        <X size={11.5} weight="bold" aria-hidden="true" />
      </button>
    </div>
  );
}
