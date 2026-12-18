import {
  READ_ONLY_VOLUME_PREFIX,
  type AppUpdateInfo,
  type AppUpdateProgress
} from './types';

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
} {
  const raw = err instanceof Error ? err.message : String(err ?? '');
  const trimmed = raw.trim();
  const upperPrefix = READ_ONLY_VOLUME_PREFIX.toUpperCase();
  const prefixIdx = trimmed.toUpperCase().indexOf(upperPrefix);
  if (prefixIdx !== -1) {
    const stripped = trimmed
      .slice(prefixIdx + READ_ONLY_VOLUME_PREFIX.length)
      .trim();
    return {
      message:
        stripped.length > 0
          ? stripped
          : 'Move Fugue.app to /Applications before installing in-app updates.',
      isReadOnlyVolume: true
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

  return {
    version,
    currentVersion,
    ...(body !== undefined ? { body } : {}),
    ...(date !== undefined ? { date } : {})
  };
}
