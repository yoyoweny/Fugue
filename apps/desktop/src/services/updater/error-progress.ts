import {
  MANUAL_INSTALL_REQUIRED_PREFIX,
  READ_ONLY_VOLUME_PREFIX,
  type AppUpdateInfo,
  type AppUpdateProgress
} from './types';

function normalizeSafeHttpUrl(raw: unknown): string | undefined {
  if (typeof raw !== 'string') {
    return undefined;
  }
  const trimmed = raw.trim();
  if (!trimmed) {
    return undefined;
  }
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
      return parsed.toString();
    }
  } catch {
    // Ignore malformed release URLs.
  }
  return undefined;
}

export function computeUpdateProgress(
  downloaded: number,
  total?: number | null
): AppUpdateProgress {
  const safeDownloaded =
    typeof downloaded === 'number' && Number.isFinite(downloaded) && downloaded >= 0
      ? Math.floor(downloaded)
      : 0;
  if (typeof total === 'number' && Number.isFinite(total) && total > 0) {
    const safeTotal = Math.floor(total);
    const percent = Math.max(0, Math.min(100, Math.round((safeDownloaded / safeTotal) * 100)));
    return {
      downloaded: safeDownloaded,
      total: safeTotal,
      percent
    };
  }
  return {
    downloaded: safeDownloaded
  };
}

export function parseUpdaterError(err: unknown): {
  message: string;
  isReadOnlyVolume: boolean;
  isManualInstallRequired?: boolean;
} {
  const raw = err instanceof Error ? err.message : String(err ?? '');
  const trimmed = raw.trim();
  const upperTrimmed = trimmed.toUpperCase();

  const roPrefixIdx = upperTrimmed.indexOf(READ_ONLY_VOLUME_PREFIX.toUpperCase());
  if (roPrefixIdx !== -1) {
    const stripped = trimmed
      .slice(roPrefixIdx + READ_ONLY_VOLUME_PREFIX.length)
      .trim();
    return {
      message:
        stripped.length > 0
          ? stripped
          : 'Move Fugue.app to /Applications before installing in-app updates.',
      isReadOnlyVolume: true
    };
  }

  const manualPrefixIdx = upperTrimmed.indexOf(MANUAL_INSTALL_REQUIRED_PREFIX.toUpperCase());
  if (manualPrefixIdx !== -1) {
    const stripped = trimmed
      .slice(manualPrefixIdx + MANUAL_INSTALL_REQUIRED_PREFIX.length)
      .trim();
    return {
      message:
        stripped.length > 0
          ? stripped
          : 'This unsigned macOS preview build requires downloading the latest DMG from GitHub Releases.',
      isReadOnlyVolume: false,
      isManualInstallRequired: true
    };
  }

  return {
    message: trimmed.length > 0 ? trimmed : 'Failed to complete app update.',
    isReadOnlyVolume: false
  };
}

export function normalizeAppUpdateInfo(raw: unknown): AppUpdateInfo | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return null;
  }
  const record = raw as Record<string, unknown>;
  const version = typeof record.version === 'string' ? record.version.trim() : '';
  if (version.length === 0) {
    return null;
  }
  const currentVersion =
    typeof record.currentVersion === 'string' ? record.currentVersion.trim() : '';
  const body =
    typeof record.body === 'string' && record.body.trim().length > 0
      ? record.body
      : undefined;
  const date =
    typeof record.date === 'string' && record.date.trim().length > 0
      ? record.date.trim()
      : undefined;
  const manualInstallRequired = record.manualInstallRequired === true ? true : undefined;
  const releaseUrl = normalizeSafeHttpUrl(record.releaseUrl);

  return {
    version,
    currentVersion,
    ...(body !== undefined ? { body } : {}),
    ...(date !== undefined ? { date } : {}),
    ...(manualInstallRequired ? { manualInstallRequired: true } : {}),
    ...(releaseUrl !== undefined ? { releaseUrl } : {})
  };
}
