import type { DesktopBridgeTestOptions, DesktopUpdateChannel } from '../desktop-bridge';

export type AppUpdateChannel = DesktopUpdateChannel;

export const UPDATER_PROGRESS_EVENT = 'updater://progress';
export const NATIVE_MENU_ACTION_EVENT = 'menu://action';
export const READ_ONLY_VOLUME_PREFIX = 'READ_ONLY_VOLUME:';
export const MANUAL_INSTALL_REQUIRED_PREFIX = 'MANUAL_INSTALL_REQUIRED:';
export const GITHUB_RELEASES_FALLBACK_URL = 'https://github.com/yoyoweny/Fugue/releases/latest';

export type AppUpdateStatus =
  | 'idle'
  | 'checking'
  | 'available'
  | 'downloading'
  | 'ready'
  | 'up-to-date'
  | 'error';

export type AppUpdateCheckSource = 'menu' | 'settings' | 'auto';

export interface AppUpdateProgress {
  downloaded: number;
  total?: number;
  percent?: number;
}

export interface AppUpdateInfo {
  version: string;
  currentVersion: string;
  body?: string;
  date?: string;
  manualInstallRequired?: boolean;
  releaseUrl?: string;
}

export interface AppUpdateState {
  supported: boolean;
  currentVersion: string;
  status: AppUpdateStatus;
  channel?: AppUpdateChannel;
  checkSource?: AppUpdateCheckSource;
  latestVersion?: string;
  releaseNotes?: string;
  pubDate?: string;
  downloadProgress?: AppUpdateProgress;
  autoDownload: boolean;
  error?: string;
  isReadOnlyVolume?: boolean;
  manualInstallRequired?: boolean;
  releaseUrl?: string;
  lastCheckedAt?: number;
}

export interface UpdaterProgressPayload {
  downloaded: number;
  total?: number | null;
}

export type UpdaterProgressListener = (progress: AppUpdateProgress) => void;

export interface UpdaterClient {
  readonly supported: boolean;
  getAppVersion(): Promise<string>;
  getUpdateChannel?(): Promise<AppUpdateChannel>;
  setUpdateChannel?(channel: AppUpdateChannel): Promise<AppUpdateChannel>;
  checkForUpdate(): Promise<AppUpdateInfo | null>;
  downloadUpdate(onProgress?: UpdaterProgressListener): Promise<void>;
  installAndRestart(): Promise<void>;
}

export type CreateDesktopUpdaterClientOptions = DesktopBridgeTestOptions;
export type CreateTauriUpdaterClientOptions = DesktopBridgeTestOptions;

export interface PickedTextFileResult {
  path: string;
  fileName: string;
  content: string;
  sizeBytes: number;
  isBinary: boolean;
}
