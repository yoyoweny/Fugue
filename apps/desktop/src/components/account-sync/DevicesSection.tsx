import { Trash } from '@phosphor-icons/react';
import type { CloudConnectionStatus, CloudDeviceSummary } from '@fugue/protocol';
import type { EffectiveLocale, Messages } from '../../i18n';
import { ownRecordGet } from '../../state/helpers/preferences-storage';
import { INPUT_FIELD_CLASS } from '../settings/shared';
import { Switch } from '../ui/Switch';
import { formatEngineSummary, formatLastActive } from './helpers';
import { renderPlatformIcon } from './icons';

export interface DevicesSectionProps {
  locale: EffectiveLocale;
  m: Messages;
  status: CloudConnectionStatus;
  sortedDevices: readonly CloudDeviceSummary[];
  deviceNameDraft: string;
  deviceNameDirty: boolean;
  updatingHostRelay: boolean;
  revokingDeviceId: string | null;
  hasSetHostRelay: boolean;
  hasRevokeDevice: boolean;
  onDeviceNameChange: (value: string) => void;
  onSaveDeviceName: () => void;
  onToggleHostRelay: (enabled: boolean) => void;
  onRevokeDevice: (device: CloudDeviceSummary) => void;
}

export function DevicesSection({
  locale,
  m,
  status,
  sortedDevices,
  deviceNameDraft,
  deviceNameDirty,
  updatingHostRelay,
  revokingDeviceId,
  hasSetHostRelay,
  hasRevokeDevice,
  onDeviceNameChange,
  onSaveDeviceName,
  onToggleHostRelay,
  onRevokeDevice
}: DevicesSectionProps) {
  const copy = m.accountSync;

  return (
    <section className="flex flex-col gap-3 border-t border-[var(--edge-whisper)] pt-4">
      <div className="flex items-center justify-between gap-2">
        <h3 className="text-[12.5px] font-semibold text-[var(--ink-primary)]">
          {copy.devicesSectionTitle(sortedDevices.length)}
        </h3>
        <span className="inline-flex items-center gap-1.5 text-[11.5px] text-[var(--ink-muted)]">
          <span
            className={`h-1.5 w-1.5 rounded-full ${
              status.relayConnected
                ? 'bg-[var(--tone-emerald)]'
                : status.hostRelayEnabled
                  ? 'bg-[var(--tone-amber)]'
                  : 'bg-[var(--ink-muted)] opacity-50'
            }`}
            aria-hidden="true"
          />
          <span>
            {status.relayConnected
              ? copy.relayConnected
              : status.hostRelayEnabled
                ? copy.relayConnecting
                : copy.relayLocalOnly}
          </span>
        </span>
      </div>

      {/* Inline Device Name */}
      <div className="flex items-center gap-2">
        <label className="shrink-0 text-[12px] text-[var(--ink-secondary)]">
          {copy.deviceNameLabel}
        </label>
        <input
          type="text"
          value={deviceNameDraft}
          onChange={(e) => onDeviceNameChange(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !e.nativeEvent.isComposing && deviceNameDirty) {
              e.preventDefault();
              onSaveDeviceName();
            }
          }}
          className={`min-w-0 flex-1 px-2.5 py-1.5 text-[12.5px] ${INPUT_FIELD_CLASS}`}
        />
        {deviceNameDirty && hasSetHostRelay && (
          <button
            type="button"
            disabled={updatingHostRelay || !deviceNameDraft.trim()}
            onClick={onSaveDeviceName}
            className="shrink-0 rounded-lg bg-[var(--surface-field)] px-2.5 py-1.5 text-[12px] font-medium text-[var(--ink-primary)] hover:bg-[var(--surface-active)] disabled:opacity-45 transition-colors cursor-pointer"
          >
            {m.common.save}
          </button>
        )}
      </div>

      {/* Host-Node Toggle */}
      <div className="flex items-start justify-between gap-3 pt-0.5">
        <div className="min-w-0 flex-1">
          <div className="text-[12.5px] font-medium text-[var(--ink-primary)]">
            {copy.hostRelayToggleTitle}
          </div>
          <p className="mt-0.5 text-[11.5px] leading-relaxed text-[var(--ink-muted)]">
            {copy.hostRelayToggleDesc}
          </p>
        </div>
        <Switch
          checked={Boolean(status.hostRelayEnabled)}
          disabled={!hasSetHostRelay || updatingHostRelay}
          onCheckedChange={onToggleHostRelay}
          ariaLabel={copy.hostRelayToggleTitle}
        />
      </div>

      {/* Flat Hairline-Divided Devices List */}
      <div
        data-testid="logged-in-devices-list"
        className="flex flex-col divide-y divide-[var(--edge-whisper)] border-t border-[var(--edge-whisper)] pt-1"
      >
        {sortedDevices.length === 0 ? (
          <p className="py-2.5 text-[12px] text-[var(--ink-muted)]">{copy.noOtherDevices}</p>
        ) : (
          sortedDevices.map((device) => {
            const isSelf = device.deviceId === status.deviceId;
            const platformLabel = ownRecordGet(copy.platforms, device.platform) ?? device.platform;
            const lastActiveLabel = !device.online
              ? formatLastActive(device.lastSeenAt, copy, locale)
              : null;
            const revoking = revokingDeviceId === device.deviceId;
            return (
              <div
                key={device.deviceId}
                data-device-row={device.deviceId}
                className="flex items-center justify-between gap-3 py-2.5"
              >
                <div className="flex min-w-0 flex-1 items-center gap-2.5">
                  {renderPlatformIcon(device.platform)}
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-1.5">
                      <span className="truncate text-[12.5px] font-medium text-[var(--ink-primary)]">
                        {device.name}
                      </span>
                      {isSelf && (
                        <span className="shrink-0 text-[11px] text-[var(--ink-muted)]">
                          {copy.thisDeviceTag}
                        </span>
                      )}
                    </div>
                    <div className="truncate text-[11.5px] text-[var(--ink-muted)]">
                      <span>{platformLabel}</span>
                      <span> · {formatEngineSummary(device, copy)}</span>
                      {lastActiveLabel && <span> · {lastActiveLabel}</span>}
                    </div>
                  </div>
                </div>

                <div className="flex shrink-0 items-center gap-2">
                  <span className="inline-flex items-center gap-1.5 text-[11.5px] text-[var(--ink-muted)]">
                    <span
                      className={`h-1.5 w-1.5 rounded-full ${
                        device.online
                          ? 'bg-[var(--tone-emerald)]'
                          : 'bg-[var(--ink-muted)] opacity-45'
                      }`}
                      aria-hidden="true"
                    />
                    <span>{device.online ? copy.online : copy.offline}</span>
                  </span>

                  {!isSelf && hasRevokeDevice && (
                    <button
                      type="button"
                      disabled={Boolean(revokingDeviceId)}
                      data-testid={`revoke-device-${device.deviceId}`}
                      onClick={() => onRevokeDevice(device)}
                      className="inline-flex items-center gap-1 rounded-md px-2 py-1 text-[11.5px] font-medium text-[var(--ink-muted)] hover:bg-[var(--tone-rose-soft)] hover:text-[var(--tone-rose)] disabled:opacity-45 transition-colors cursor-pointer"
                    >
                      <Trash size={12} weight="regular" aria-hidden="true" />
                      <span>{revoking ? copy.revokingDevice : copy.revokeDevice}</span>
                    </button>
                  )}
                </div>
              </div>
            );
          })
        )}
      </div>
    </section>
  );
}
