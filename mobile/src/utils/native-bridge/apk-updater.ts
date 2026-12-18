import { Linking, Platform } from 'react-native';
import * as FileSystem from 'expo-file-system';
import * as IntentLauncher from 'expo-intent-launcher';

export interface ApkDownloadCancelHandle {
  cancelled: boolean;
  cancel: () => Promise<void>;
}

export function createApkDownloadCancelHandle(): ApkDownloadCancelHandle {
  let pauseFn: (() => Promise<void>) | null = null;
  const handle: ApkDownloadCancelHandle = {
    cancelled: false,
    async cancel() {
      handle.cancelled = true;
      if (pauseFn) {
        await pauseFn().catch(() => undefined);
      }
    }
  };
  Object.defineProperty(handle, '__bindPause', {
    value: (fn: () => Promise<void>) => {
      pauseFn = fn;
    },
    enumerable: false
  });
  return handle;
}

export interface ApkDownloadInstallResult {
  ok: boolean;
  launchedInstaller: boolean;
  openedBrowserFallback?: boolean;
  cancelled?: boolean;
  localUri?: string;
  error?: string;
}

class ApkArchiveIntegrityError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ApkArchiveIntegrityError';
  }
}

const MIN_VALID_APK_BYTES = 65_536;
/** Base64 prefix of ZIP/APK local file header magic `PK\x03\x04` (`0x50 0x4B 0x03 0x04`). */
const APK_ZIP_MAGIC_BASE64_PREFIX = 'UEsD';

/**
 * Downloads a release APK on Android with real-time `0..1` progress reporting, validates
 * minimum archive size (`> 64 KiB`) and `PK\x03\x04` ZIP/APK magic bytes before launching
 * the system package installer via FileProvider `content://` URI (`§7.3` & `§9.2`).
 */
export async function downloadAndInstallAndroidApk(
  apkUrl: string,
  onProgress?: (progress: number) => void,
  cancelHandle?: ApkDownloadCancelHandle
): Promise<ApkDownloadInstallResult> {
  const trimmedUrl = apkUrl.trim();
  if (!trimmedUrl || !/^https?:\/\/\S+$/i.test(trimmedUrl)) {
    return {
      ok: false,
      launchedInstaller: false,
      error: 'Invalid APK download URL (expected http:// or https://)'
    };
  }

  if (Platform.OS !== 'android' || !FileSystem.cacheDirectory) {
    try {
      await Linking.openURL(trimmedUrl);
      return {
        ok: true,
        launchedInstaller: false,
        openedBrowserFallback: true
      };
    } catch (err) {
      return {
        ok: false,
        launchedInstaller: false,
        error: err instanceof Error ? err.message : String(err)
      };
    }
  }

  const targetFileUri = `${FileSystem.cacheDirectory}fugue-go-update.apk`;

  try {
    await FileSystem.deleteAsync(targetFileUri, { idempotent: true }).catch(() => undefined);
    onProgress?.(0);

    const resumable = FileSystem.createDownloadResumable(
      trimmedUrl,
      targetFileUri,
      {},
      (progressEvent) => {
        const expected = progressEvent.totalBytesExpectedToWrite;
        if (expected > 0) {
          const ratio = Math.max(
            0,
            Math.min(1, progressEvent.totalBytesWritten / expected)
          );
          onProgress?.(ratio);
        }
      }
    );

    if (cancelHandle) {
      const binder = (
        cancelHandle as ApkDownloadCancelHandle & {
          __bindPause?: (fn: () => Promise<void>) => void;
        }
      ).__bindPause;
      binder?.(async () => {
        await resumable.pauseAsync();
      });
    }

    const downloadResult = await resumable.downloadAsync();
    if (cancelHandle?.cancelled) {
      await FileSystem.deleteAsync(targetFileUri, { idempotent: true }).catch(() => undefined);
      return {
        ok: false,
        launchedInstaller: false,
        cancelled: true
      };
    }

    if (
      !downloadResult ||
      downloadResult.status < 200 ||
      downloadResult.status >= 300 ||
      !downloadResult.uri
    ) {
      await FileSystem.deleteAsync(targetFileUri, { idempotent: true }).catch(() => undefined);
      throw new Error(
        `APK download failed (${downloadResult ? downloadResult.status : 'no response'})`
      );
    }

    // Verify downloaded file exists, exceeds 64 KiB, and starts with ZIP/APK magic header PK\x03\x04 ('UEsD')
    const fileInfo = await FileSystem.getInfoAsync(downloadResult.uri);
    const fileSize =
      fileInfo.exists && 'size' in fileInfo && typeof fileInfo.size === 'number'
        ? fileInfo.size
        : 0;
    if (!fileInfo.exists || fileSize <= MIN_VALID_APK_BYTES) {
      await FileSystem.deleteAsync(downloadResult.uri, { idempotent: true }).catch(() => undefined);
      throw new ApkArchiveIntegrityError(
        `Downloaded APK failed size check (${fileSize} bytes)`
      );
    }

    const headerBase64 = await FileSystem.readAsStringAsync(downloadResult.uri, {
      encoding: FileSystem.EncodingType.Base64,
      position: 0,
      length: 4
    });
    if (!headerBase64.startsWith(APK_ZIP_MAGIC_BASE64_PREFIX)) {
      await FileSystem.deleteAsync(downloadResult.uri, { idempotent: true }).catch(() => undefined);
      throw new ApkArchiveIntegrityError(
        'Downloaded file is not a valid APK package (magic header mismatch)'
      );
    }

    onProgress?.(1);
    const contentUri = await FileSystem.getContentUriAsync(downloadResult.uri);
    await IntentLauncher.startActivityAsync('android.intent.action.VIEW', {
      data: contentUri,
      // FLAG_GRANT_READ_URI_PERMISSION (1)
      flags: 1,
      type: 'application/vnd.android.package-archive'
    });

    return {
      ok: true,
      launchedInstaller: true,
      localUri: downloadResult.uri
    };
  } catch (err) {
    if (cancelHandle?.cancelled) {
      return {
        ok: false,
        launchedInstaller: false,
        cancelled: true
      };
    }
    if (err instanceof ApkArchiveIntegrityError) {
      return {
        ok: false,
        launchedInstaller: false,
        error: err.message
      };
    }
    try {
      await Linking.openURL(trimmedUrl);
      return {
        ok: true,
        launchedInstaller: false,
        openedBrowserFallback: true
      };
    } catch {
      return {
        ok: false,
        launchedInstaller: false,
        error: err instanceof Error ? err.message : String(err)
      };
    }
  }
}
