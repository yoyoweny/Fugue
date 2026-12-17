import { Linking, Platform } from 'react-native';
import * as AppleAuthentication from 'expo-apple-authentication';
import { Audio } from 'expo-av';
import * as Clipboard from 'expo-clipboard';
import * as DocumentPicker from 'expo-document-picker';
import * as FileSystem from 'expo-file-system';
import * as Haptics from 'expo-haptics';
import * as ImagePicker from 'expo-image-picker';
import * as IntentLauncher from 'expo-intent-launcher';
import * as Notifications from 'expo-notifications';
import * as SecureStore from 'expo-secure-store';
import { ExpoSpeechRecognitionModule } from 'expo-speech-recognition';
import type {
  ChatFileAttachment,
  ChatImageAttachment,
  MobileStorageAdapter
} from '../core';

const SECURE_CHUNK_SIZE = 1800;

function sanitizeSecureKey(key: string): string {
  return key.replace(/[^A-Za-z0-9._-]/g, '_');
}

/**
 * Hardware Keychain (iOS) / EncryptedSharedPreferences Keystore (Android) storage adapter
 * with automatic 1,800-byte chunking so multi-session state never hits SecureStore's 2 KiB single-entry cap.
 */
export function createSecureMobileStorageAdapter(): MobileStorageAdapter {
  const memoryFallback = new Map<string, string>();

  return {
    async getItem(rawKey: string): Promise<string | null> {
      const baseKey = sanitizeSecureKey(rawKey);
      try {
        const meta = await SecureStore.getItemAsync(`${baseKey}__chunks`);
        if (meta) {
          const count = Number.parseInt(meta, 10);
          if (Number.isFinite(count) && count > 0) {
            const parts: string[] = [];
            for (let i = 0; i < count; i += 1) {
              const part = await SecureStore.getItemAsync(`${baseKey}__c${i}`);
              if (part === null) return memoryFallback.get(rawKey) ?? null;
              parts.push(part);
            }
            return parts.join('');
          }
        }
        const single = await SecureStore.getItemAsync(baseKey);
        return single ?? memoryFallback.get(rawKey) ?? null;
      } catch {
        return memoryFallback.get(rawKey) ?? null;
      }
    },

    async setItem(rawKey: string, value: string): Promise<void> {
      memoryFallback.set(rawKey, value);
      const baseKey = sanitizeSecureKey(rawKey);
      try {
        if (value.length <= SECURE_CHUNK_SIZE) {
          await SecureStore.setItemAsync(baseKey, value);
          await SecureStore.deleteItemAsync(`${baseKey}__chunks`);
          return;
        }
        const chunks: string[] = [];
        for (let offset = 0; offset < value.length; offset += SECURE_CHUNK_SIZE) {
          chunks.push(value.slice(offset, offset + SECURE_CHUNK_SIZE));
        }
        for (let i = 0; i < chunks.length; i += 1) {
          const chunk = chunks[i];
          if (chunk !== undefined) {
            await SecureStore.setItemAsync(`${baseKey}__c${i}`, chunk);
          }
        }
        await SecureStore.setItemAsync(`${baseKey}__chunks`, String(chunks.length));
        await SecureStore.deleteItemAsync(baseKey);
      } catch {
        // Keep in-memory copy if running in simulator or web preview without SecureStore entitlement.
      }
    },

    async removeItem(rawKey: string): Promise<void> {
      memoryFallback.delete(rawKey);
      const baseKey = sanitizeSecureKey(rawKey);
      try {
        const meta = await SecureStore.getItemAsync(`${baseKey}__chunks`);
        if (meta) {
          const count = Number.parseInt(meta, 10);
          for (let i = 0; i < count; i += 1) {
            await SecureStore.deleteItemAsync(`${baseKey}__c${i}`);
          }
          await SecureStore.deleteItemAsync(`${baseKey}__chunks`);
        }
        await SecureStore.deleteItemAsync(baseKey);
      } catch {
        // Ignore cleanup errors.
      }
    }
  };
}

/**
 * Silent native system clipboard write via `expo-clipboard` (§6.2, §6.5, §9.1).
 * Never triggers system share sheets (`Share.share`).
 */
export async function copyTextToClipboard(text: string): Promise<boolean> {
  try {
    await Clipboard.setStringAsync(text);
    return true;
  } catch {
    return false;
  }
}

/**
 * Reads plaintext string from native system clipboard via `expo-clipboard`.
 */
export async function readTextFromClipboard(): Promise<string> {
  try {
    const content = await Clipboard.getStringAsync();
    return typeof content === 'string' ? content : '';
  } catch {
    return '';
  }
}

export async function openSystemAppSettings(): Promise<boolean> {
  try {
    await Linking.openSettings();
    return true;
  } catch {
    return false;
  }
}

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

export function triggerSelectionHaptic(enabled = true): void {
  if (!enabled) return;
  void Haptics.selectionAsync().catch(() => undefined);
}

export function triggerLightImpactHaptic(enabled = true): void {
  if (!enabled) return;
  void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light).catch(() => undefined);
}

export function triggerMediumImpactHaptic(enabled = true): void {
  if (!enabled) return;
  void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium).catch(() => undefined);
}

export function triggerSuccessHaptic(enabled = true): void {
  if (!enabled) return;
  void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success).catch(() => undefined);
}

export function triggerWarningHaptic(enabled = true): void {
  if (!enabled) return;
  void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Warning).catch(() => undefined);
}

export async function pickImageFromLibrary(): Promise<ChatImageAttachment | null> {
  const perm = await ImagePicker.requestMediaLibraryPermissionsAsync();
  if (!perm.granted) {
    return null;
  }
  const result = await ImagePicker.launchImageLibraryAsync({
    mediaTypes: ['images'],
    base64: true,
    quality: 0.82
  });
  const asset = result.assets?.[0];
  if (result.canceled || !asset || !asset.base64) {
    return null;
  }
  const rawMime = asset.mimeType ?? 'image/jpeg';
  const mimeType =
    rawMime === 'image/png' ||
    rawMime === 'image/jpeg' ||
    rawMime === 'image/webp' ||
    rawMime === 'image/gif'
      ? rawMime
      : 'image/jpeg';
  return {
    id: `img_${Date.now()}`,
    mimeType,
    dataBase64: asset.base64,
    fileName: asset.fileName ?? 'photo.jpg',
    width: asset.width,
    height: asset.height
  };
}

export async function capturePhotoWithCamera(): Promise<ChatImageAttachment | null> {
  const perm = await ImagePicker.requestCameraPermissionsAsync();
  if (!perm.granted) {
    return null;
  }
  const result = await ImagePicker.launchCameraAsync({
    base64: true,
    quality: 0.8
  });
  const asset = result.assets?.[0];
  if (result.canceled || !asset || !asset.base64) {
    return null;
  }
  return {
    id: `cam_${Date.now()}`,
    mimeType: 'image/jpeg',
    dataBase64: asset.base64,
    fileName: asset.fileName ?? 'camera.jpg',
    width: asset.width,
    height: asset.height
  };
}

export async function pickTextOrCodeDocument(): Promise<ChatFileAttachment | null> {
  const result = await DocumentPicker.getDocumentAsync({
    type: ['text/*', 'application/json', 'application/javascript', 'application/xml', '*/*'],
    copyToCacheDirectory: true
  });
  const asset = result.assets?.[0];
  if (result.canceled || !asset) {
    return null;
  }
  let textContent = '';
  try {
    const res = await fetch(asset.uri);
    textContent = await res.text();
  } catch {
    textContent = `[Attached file: ${asset.name}]`;
  }
  const truncated = textContent.length > 64_000;
  return {
    id: `file_${Date.now()}`,
    fileName: asset.name,
    ...(asset.mimeType ? { mimeType: asset.mimeType } : {}),
    format: asset.name.endsWith('.md') ? 'markdown' : 'text',
    textContent: truncated ? textContent.slice(0, 64_000) : textContent,
    ...(typeof asset.size === 'number' ? { sizeBytes: asset.size } : {}),
    truncated
  };
}

export interface VoiceSttEndpointCredential {
  apiKey: string;
  baseUrl?: string;
}

export interface VoiceSttCredentials {
  openAi?: VoiceSttEndpointCredential;
  gemini?: VoiceSttEndpointCredential;
  custom?: VoiceSttEndpointCredential;
}

export type VoiceDictationErrorCode =
  | 'permission_denied'
  | 'service_unavailable'
  | 'network_error'
  | 'no_speech'
  | 'transcription_failed';

export interface LiveDictationSession {
  stop: () => Promise<void>;
  cancel: () => Promise<void>;
}

export type LiveDictationStartResult =
  | { ok: true; session: LiveDictationSession }
  | { ok: false; errorCode: VoiceDictationErrorCode };

export interface VoiceRecordingHandle {
  stopAndTranscribe: (
    credentials: VoiceSttCredentials,
    locale: 'zh-CN' | 'en'
  ) => Promise<
    | { ok: true; text: string }
    | { ok: false; errorCode: VoiceDictationErrorCode }
  >;
  cancel: () => Promise<void>;
}

export type CloudAudioStartResult =
  | { ok: true; handle: VoiceRecordingHandle }
  | { ok: false; errorCode: VoiceDictationErrorCode };

const ANDROID_SPEECH_SERVICE_PRIORITY = [
  'com.google.android.tts',
  'com.google.android.as',
  'com.google.android.googlequicksearchbox',
  'com.samsung.android.bixby.agent',
  'com.vivo.voicerecognition'
] as const;

const EXCLUDED_ANDROID_SPEECH_PACKAGES = new Set(['com.anthropic.claude']);

const CJK_OR_ZH_PUNCT_END_RE = /[\u4e00-\u9fff\u3040-\u30ff\uff00-\uffef，。！？、；：]$/;
const CJK_OR_ZH_PUNCT_START_RE = /^[\u4e00-\u9fff\u3040-\u30ff\uff00-\uffef，。！？、；：,.!?]/;

/**
 * Joins speech segments without inserting awkward spaces between Chinese characters
 * while preserving clean word spacing for English / Latin runs.
 */
export function joinDictationSegments(segments: readonly string[]): string {
  let acc = '';
  for (const raw of segments) {
    const seg = raw.trim();
    if (!seg) continue;
    if (!acc) {
      acc = seg;
      continue;
    }
    const needsSpace =
      !CJK_OR_ZH_PUNCT_END_RE.test(acc) && !CJK_OR_ZH_PUNCT_START_RE.test(seg);
    acc = needsSpace ? `${acc} ${seg}` : `${acc}${seg}`;
  }
  return acc;
}

function selectAndroidSpeechServicePackage(): {
  available: boolean;
  packageName?: string;
} {
  if (Platform.OS !== 'android') {
    return { available: true };
  }
  try {
    const installed = ExpoSpeechRecognitionModule.getSpeechRecognitionServices().filter(
      (pkg) => pkg && !EXCLUDED_ANDROID_SPEECH_PACKAGES.has(pkg)
    );
    for (const preferred of ANDROID_SPEECH_SERVICE_PRIORITY) {
      if (installed.includes(preferred)) {
        return { available: true, packageName: preferred };
      }
    }
    if (installed.length > 0) {
      return { available: true, packageName: installed[0] };
    }
    const defPkg = ExpoSpeechRecognitionModule.getDefaultRecognitionService()?.packageName;
    if (defPkg && !EXCLUDED_ANDROID_SPEECH_PACKAGES.has(defPkg)) {
      return { available: true, packageName: defPkg };
    }
    return { available: false };
  } catch {
    return { available: false };
  }
}

function mapSpeechErrorCode(
  code: string | undefined
): VoiceDictationErrorCode {
  switch (code) {
    case 'not-allowed':
      return 'permission_denied';
    case 'service-not-allowed':
    case 'language-not-supported':
    case 'client':
    case 'unknown':
    case 'busy':
      return 'service_unavailable';
    case 'network':
      return 'network_error';
    case 'no-speech':
    case 'speech-timeout':
      return 'no_speech';
    default:
      return 'transcription_failed';
  }
}

/**
 * Starts real-time streaming native speech-to-text (`SFSpeechRecognizer` on iOS,
 * `RecognitionService` on Android) with on-demand permission prompt and partial text updates.
 */
export async function startLiveSpeechDictation(options: {
  locale: 'zh-CN' | 'en';
  onTranscript: (fullText: string, isFinal: boolean) => void;
  onMeterLevel?: (normalizedLevel: number) => void;
  onEnd?: () => void;
  onError?: (code: VoiceDictationErrorCode, detail?: string) => void;
}): Promise<LiveDictationStartResult> {
  try {
    if (!ExpoSpeechRecognitionModule?.requestPermissionsAsync) {
      return { ok: false, errorCode: 'service_unavailable' };
    }

    const androidService = selectAndroidSpeechServicePackage();
    if (!androidService.available) {
      return { ok: false, errorCode: 'service_unavailable' };
    }

    const perm = await ExpoSpeechRecognitionModule.requestPermissionsAsync();
    if (!perm.granted) {
      return { ok: false, errorCode: 'permission_denied' };
    }

    const committedSegments: string[] = [];
    let closed = false;
    let explicitCancel = false;
    let resolveStop: (() => void) | null = null;

    const subs: Array<{ remove: () => void }> = [];
    const cleanup = () => {
      if (closed) return;
      closed = true;
      for (const s of subs) {
        try {
          s.remove();
        } catch {
          // Ignore listener removal errors.
        }
      }
      subs.length = 0;
      const done = resolveStop;
      resolveStop = null;
      done?.();
    };

    subs.push(
      ExpoSpeechRecognitionModule.addListener('result', (event) => {
        if (closed || explicitCancel) return;
        const segment = (event.results?.[0]?.transcript ?? '').trim();
        if (event.isFinal) {
          if (
            segment &&
            committedSegments[committedSegments.length - 1] !== segment
          ) {
            committedSegments.push(segment);
          }
          options.onTranscript(joinDictationSegments(committedSegments), true);
        } else {
          const preview = segment
            ? [...committedSegments, segment]
            : committedSegments;
          options.onTranscript(joinDictationSegments(preview), false);
        }
      })
    );

    subs.push(
      ExpoSpeechRecognitionModule.addListener('volumechange', (event) => {
        if (closed || explicitCancel) return;
        const raw = typeof event?.value === 'number' ? event.value : 0;
        const normalized = Math.max(0.14, Math.min(1, (raw + 2) / 12));
        options.onMeterLevel?.(normalized);
      })
    );

    subs.push(
      ExpoSpeechRecognitionModule.addListener('error', (event) => {
        if (explicitCancel && event?.error === 'aborted') {
          cleanup();
          return;
        }
        cleanup();
        options.onError?.(mapSpeechErrorCode(event?.error), event?.message);
      })
    );

    subs.push(
      ExpoSpeechRecognitionModule.addListener('end', () => {
        if (explicitCancel) {
          cleanup();
          return;
        }
        cleanup();
        options.onEnd?.();
      })
    );

    ExpoSpeechRecognitionModule.start({
      lang: options.locale === 'zh-CN' ? 'zh-CN' : 'en-US',
      interimResults: true,
      maxAlternatives: 1,
      continuous: true,
      addsPunctuation: true,
      iosTaskHint: 'dictation',
      volumeChangeEventOptions: {
        enabled: true,
        intervalMillis: 90
      },
      ...(androidService.packageName
        ? { androidRecognitionServicePackage: androidService.packageName }
        : {})
    });

    return {
      ok: true,
      session: {
        async stop() {
          if (closed) return;
          await new Promise<void>((resolve) => {
            const timer = setTimeout(() => {
              cleanup();
              resolve();
            }, 1_400);
            resolveStop = () => {
              clearTimeout(timer);
              resolve();
            };
            try {
              ExpoSpeechRecognitionModule.stop();
            } catch {
              clearTimeout(timer);
              cleanup();
              resolve();
            }
          });
        },
        async cancel() {
          explicitCancel = true;
          cleanup();
          try {
            ExpoSpeechRecognitionModule.abort();
          } catch {
            // Ignore abort errors.
          }
        }
      }
    };
  } catch {
    return { ok: false, errorCode: 'service_unavailable' };
  }
}

async function transcribeWithOpenAiWhisper(
  uri: string,
  cred: VoiceSttEndpointCredential,
  locale: 'zh-CN' | 'en'
): Promise<string | null> {
  const base = (cred.baseUrl ?? 'https://api.openai.com/v1').replace(/\/+$/, '');
  const form = new FormData();
  form.append('file', {
    uri,
    name: 'voice.m4a',
    type: 'audio/m4a'
  } as unknown as Blob);
  form.append('model', 'whisper-1');
  form.append('language', locale === 'zh-CN' ? 'zh' : 'en');
  const res = await fetch(`${base}/audio/transcriptions`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${cred.apiKey}`
    },
    body: form
  });
  if (!res.ok) {
    return null;
  }
  const json = (await res.json()) as { text?: string };
  return typeof json.text === 'string' ? json.text.trim() : '';
}

async function transcribeWithGeminiAudio(
  uri: string,
  cred: VoiceSttEndpointCredential,
  locale: 'zh-CN' | 'en'
): Promise<string | null> {
  const baseRaw = (
    cred.baseUrl ?? 'https://generativelanguage.googleapis.com'
  )
    .replace(/\/+$/, '')
    .replace(/\/v1beta$/i, '')
    .replace(/\/v1$/i, '');
  const audioBase64 = await FileSystem.readAsStringAsync(uri, {
    encoding: FileSystem.EncodingType.Base64
  });
  if (!audioBase64) {
    return null;
  }
  const prompt =
    locale === 'zh-CN'
      ? '请逐字精确转录这段语音内容，保留标点符号，只输出转录文字本身，不要任何额外解释或前缀。如果没有有效语音，请只返回空字符串。'
      : 'Transcribe the spoken audio verbatim with punctuation. Output only the transcribed text itself with no prefix or commentary. If nothing is spoken, output an empty string.';
  const res = await fetch(
    `${baseRaw}/v1beta/models/gemini-2.5-flash:generateContent?key=${encodeURIComponent(
      cred.apiKey
    )}`,
    {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({
        contents: [
          {
            role: 'user',
            parts: [
              { text: prompt },
              {
                inlineData: {
                  mimeType: 'audio/mp4',
                  data: audioBase64
                }
              }
            ]
          }
        ]
      })
    }
  );
  if (!res.ok) {
    return null;
  }
  const json = (await res.json()) as {
    candidates?: Array<{
      content?: { parts?: Array<{ text?: string }> };
    }>;
  };
  const parts = json.candidates?.[0]?.content?.parts ?? [];
  const joined = parts
    .map((p) => (typeof p.text === 'string' ? p.text : ''))
    .join('')
    .trim();
  return joined;
}

/**
 * Cloud-backed audio dictation fallback (`expo-av` + OpenAI Whisper / Gemini Flash multimodal STT).
 * Never emits synthetic `[语音口述 · Ns]` placeholder text.
 */
export async function startCloudAudioDictation(
  onMeterLevel?: (normalizedLevel: number) => void
): Promise<CloudAudioStartResult> {
  try {
    const perm = await Audio.requestPermissionsAsync();
    if (!perm.granted) {
      return { ok: false, errorCode: 'permission_denied' };
    }
    await Audio.setAudioModeAsync({
      allowsRecordingIOS: true,
      playsInSilentModeIOS: true
    });

    const highQualityPreset = Audio.RecordingOptionsPresets.HIGH_QUALITY;
    if (!highQualityPreset) {
      return { ok: false, errorCode: 'service_unavailable' };
    }

    const recording = new Audio.Recording();
    await recording.prepareToRecordAsync({
      ...highQualityPreset,
      isMeteringEnabled: true
    });

    recording.setOnRecordingStatusUpdate((status) => {
      if (status.isRecording && typeof status.metering === 'number') {
        const clamped = Math.max(0.12, Math.min(1, (status.metering + 55) / 55));
        onMeterLevel?.(clamped);
      }
    });
    recording.setProgressUpdateInterval(90);
    await recording.startAsync();

    return {
      ok: true,
      handle: {
        async stopAndTranscribe(credentials, locale) {
          await recording.stopAndUnloadAsync();
          await Audio.setAudioModeAsync({ allowsRecordingIOS: false }).catch(
            () => undefined
          );
          const uri = recording.getURI();
          if (!uri) {
            return { ok: false, errorCode: 'transcription_failed' };
          }

          try {
            if (credentials.openAi?.apiKey.trim()) {
              const out = await transcribeWithOpenAiWhisper(
                uri,
                credentials.openAi,
                locale
              );
              if (out !== null) {
                return out
                  ? { ok: true, text: out }
                  : { ok: false, errorCode: 'no_speech' };
              }
            }
            if (credentials.gemini?.apiKey.trim()) {
              const out = await transcribeWithGeminiAudio(
                uri,
                credentials.gemini,
                locale
              );
              if (out !== null) {
                return out
                  ? { ok: true, text: out }
                  : { ok: false, errorCode: 'no_speech' };
              }
            }
            if (credentials.custom?.apiKey.trim()) {
              const out = await transcribeWithOpenAiWhisper(
                uri,
                credentials.custom,
                locale
              );
              if (out !== null) {
                return out
                  ? { ok: true, text: out }
                  : { ok: false, errorCode: 'no_speech' };
              }
            }
            return { ok: false, errorCode: 'transcription_failed' };
          } catch {
            return { ok: false, errorCode: 'transcription_failed' };
          } finally {
            await FileSystem.deleteAsync(uri, { idempotent: true }).catch(
              () => undefined
            );
          }
        },
        async cancel() {
          const uri = recording.getURI();
          await recording.stopAndUnloadAsync().catch(() => undefined);
          await Audio.setAudioModeAsync({ allowsRecordingIOS: false }).catch(
            () => undefined
          );
          if (uri) {
            await FileSystem.deleteAsync(uri, { idempotent: true }).catch(
              () => undefined
            );
          }
        }
      }
    };
  } catch {
    return { ok: false, errorCode: 'service_unavailable' };
  }
}

export async function performNativeAppleSignIn(): Promise<{
  identityToken: string;
  authorizationCode: string;
  fullName?: string;
  email?: string;
} | null> {
  if (Platform.OS !== 'ios') {
    return null;
  }
  const available = await AppleAuthentication.isAvailableAsync().catch(() => false);
  if (!available) {
    return null;
  }
  const credential = await AppleAuthentication.signInAsync({
    requestedScopes: [
      AppleAuthentication.AppleAuthenticationScope.FULL_NAME,
      AppleAuthentication.AppleAuthenticationScope.EMAIL
    ]
  });
  if (!credential.identityToken && !credential.authorizationCode) {
    return null;
  }
  const displayName = [credential.fullName?.givenName, credential.fullName?.familyName]
    .filter(Boolean)
    .join(' ')
    .trim();
  return {
    identityToken: credential.identityToken ?? '',
    authorizationCode: credential.authorizationCode ?? credential.identityToken ?? '',
    ...(displayName ? { fullName: displayName } : {}),
    ...(credential.email ? { email: credential.email } : {})
  };
}

export async function registerDevicePushTokenAsync(options?: {
  requestPermission?: boolean;
}): Promise<{
  platform: 'ios' | 'android';
  pushProvider: 'apns' | 'fcm' | 'expo';
  token: string;
} | null> {
  try {
    const existing = await Notifications.getPermissionsAsync();
    let finalStatus = existing.status;
    if (finalStatus !== 'granted' && options?.requestPermission === true) {
      const requested = await Notifications.requestPermissionsAsync();
      finalStatus = requested.status;
    }
    if (finalStatus !== 'granted') {
      return null;
    }
    const nativeToken = await Notifications.getDevicePushTokenAsync();
    const platform = Platform.OS === 'android' ? 'android' : 'ios';
    return {
      platform,
      pushProvider: platform === 'ios' ? 'apns' : 'fcm',
      token: String(nativeToken.data)
    };
  } catch {
    return null;
  }
}
