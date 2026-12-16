import { Platform } from 'react-native';
import * as AppleAuthentication from 'expo-apple-authentication';
import { Audio } from 'expo-av';
import * as DocumentPicker from 'expo-document-picker';
import * as Haptics from 'expo-haptics';
import * as ImagePicker from 'expo-image-picker';
import * as Notifications from 'expo-notifications';
import * as SecureStore from 'expo-secure-store';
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
          await SecureStore.setItemAsync(`${baseKey}__c${i}`, chunks[i]!);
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

export interface VoiceRecordingHandle {
  stopAndTranscribe: (options?: {
    openAiApiKey?: string;
    openAiBaseUrl?: string;
    locale?: 'zh-CN' | 'en';
  }) => Promise<string>;
  cancel: () => Promise<void>;
}

/**
 * Hold-to-Talk native microphone recorder using `expo-av` with real-time dB metering (`0..1`)
 * and Whisper `/audio/transcriptions` transcription when an OpenAI-compatible key is configured.
 */
export async function startHoldToTalkRecording(
  onMeterLevel?: (normalizedLevel: number) => void
): Promise<VoiceRecordingHandle | null> {
  try {
    const perm = await Audio.requestPermissionsAsync();
    if (!perm.granted) {
      return null;
    }
    await Audio.setAudioModeAsync({
      allowsRecordingIOS: true,
      playsInSilentModeIOS: true
    });

    const highQualityPreset = Audio.RecordingOptionsPresets.HIGH_QUALITY;
    if (!highQualityPreset) {
      return null;
    }

    const recording = new Audio.Recording();
    await recording.prepareToRecordAsync({
      ...highQualityPreset,
      isMeteringEnabled: true
    });

    recording.setOnRecordingStatusUpdate((status) => {
      if (status.isRecording && typeof status.metering === 'number') {
        const clamped = Math.max(0.08, Math.min(1, (status.metering + 55) / 55));
        onMeterLevel?.(clamped);
      }
    });
    recording.setProgressUpdateInterval(90);
    await recording.startAsync();

    return {
      async stopAndTranscribe(opts) {
        const status = await recording.getStatusAsync();
        const durationSec = Math.max(1, Math.round((status.durationMillis ?? 1000) / 1000));
        await recording.stopAndUnloadAsync();
        await Audio.setAudioModeAsync({ allowsRecordingIOS: false }).catch(() => undefined);
        const uri = recording.getURI();

        if (uri && opts?.openAiApiKey) {
          try {
            const base = (opts.openAiBaseUrl ?? 'https://api.openai.com/v1').replace(/\/+$/, '');
            const form = new FormData();
            form.append('file', {
              uri,
              name: 'voice.m4a',
              type: 'audio/m4a'
            } as unknown as Blob);
            form.append('model', 'whisper-1');
            const res = await fetch(`${base}/audio/transcriptions`, {
              method: 'POST',
              headers: {
                Authorization: `Bearer ${opts.openAiApiKey}`
              },
              body: form
            });
            if (res.ok) {
              const json = (await res.json()) as { text?: string };
              if (json.text?.trim()) {
                return json.text.trim();
              }
            }
          } catch {
            // Fall through to local voice note placeholder if endpoint lacks Whisper support.
          }
        }
        return opts?.locale === 'en'
          ? `[Voice memo · ${durationSec}s] `
          : `[语音口述 · ${durationSec}秒] `;
      },
      async cancel() {
        await recording.stopAndUnloadAsync().catch(() => undefined);
        await Audio.setAudioModeAsync({ allowsRecordingIOS: false }).catch(() => undefined);
      }
    };
  } catch {
    return null;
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

export async function registerDevicePushTokenAsync(): Promise<{
  platform: 'ios' | 'android';
  pushProvider: 'apns' | 'fcm' | 'expo';
  token: string;
} | null> {
  try {
    const existing = await Notifications.getPermissionsAsync();
    let finalStatus = existing.status;
    if (finalStatus !== 'granted') {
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
