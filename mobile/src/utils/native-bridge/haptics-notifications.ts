import { Platform } from 'react-native';
import * as DocumentPicker from 'expo-document-picker';
import * as FileSystem from 'expo-file-system';
import * as Haptics from 'expo-haptics';
import * as ImagePicker from 'expo-image-picker';
import * as Notifications from 'expo-notifications';
import type {
  ChatFileAttachment,
  ChatImageAttachment
} from '../../core';
import {
  compressImageAttachmentIfNeeded,
  isImagePayloadWithinBudget,
  TARGET_JPEG_QUALITY
} from '../image-compression';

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

export function triggerIntensityHaptic(
  intensity: 'off' | 'light' | 'medium' | 'strong'
): void {
  if (intensity === 'off') return;
  const style =
    intensity === 'light'
      ? Haptics.ImpactFeedbackStyle.Light
      : intensity === 'medium'
        ? Haptics.ImpactFeedbackStyle.Medium
        : Haptics.ImpactFeedbackStyle.Heavy;
  void Haptics.impactAsync(style).catch(() => undefined);
}

export async function pickImageFromLibrary(): Promise<ChatImageAttachment | null> {
  const perm = await ImagePicker.requestMediaLibraryPermissionsAsync();
  if (!perm.granted) {
    return null;
  }
  const result = await ImagePicker.launchImageLibraryAsync({
    mediaTypes: ['images'],
    base64: true,
    quality: TARGET_JPEG_QUALITY,
    exif: false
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
  const processed = await compressImageAttachmentIfNeeded(
    {
      id: `img_${Date.now()}`,
      mimeType,
      dataBase64: asset.base64,
      fileName: asset.fileName ?? 'photo.jpg',
      width: asset.width,
      height: asset.height
    },
    { uri: asset.uri }
  );
  return isImagePayloadWithinBudget(processed) ? processed : null;
}

export async function capturePhotoWithCamera(): Promise<ChatImageAttachment | null> {
  const perm = await ImagePicker.requestCameraPermissionsAsync();
  if (!perm.granted) {
    return null;
  }
  const result = await ImagePicker.launchCameraAsync({
    base64: true,
    quality: TARGET_JPEG_QUALITY,
    exif: false
  });
  const asset = result.assets?.[0];
  if (result.canceled || !asset || !asset.base64) {
    return null;
  }
  const processed = await compressImageAttachmentIfNeeded(
    {
      id: `cam_${Date.now()}`,
      mimeType: 'image/jpeg',
      dataBase64: asset.base64,
      fileName: asset.fileName ?? 'camera.jpg',
      width: asset.width,
      height: asset.height
    },
    { uri: asset.uri }
  );
  return isImagePayloadWithinBudget(processed) ? processed : null;
}

const ALLOWED_TEXT_MIME_TYPES = [
  'text/*',
  'application/json',
  'application/javascript',
  'application/typescript',
  'application/xml',
  'application/yaml',
  'application/x-yaml',
  'text/csv',
  'text/markdown'
];

function isLikelyBinaryContent(sample: string, fileName: string): boolean {
  const lowerName = fileName.toLowerCase();
  if (/\.(pdf|png|jpe?g|webp|gif|zip|tar|gz|7z|rar|exe|dmg|apk|ipa|mp4|mov|mp3|wav)$/i.test(lowerName)) {
    return true;
  }
  const head = sample.slice(0, 512);
  if (head.startsWith('%PDF-') || head.startsWith('PK\x03\x04')) return true;
  let nulOrControl = 0;
  for (let i = 0; i < head.length; i += 1) {
    const code = head.charCodeAt(i);
    if (code === 0 || code === 0xfffd) nulOrControl += 1;
  }
  return head.length > 0 && nulOrControl / head.length > 0.08;
}

export async function pickTextOrCodeDocument(): Promise<ChatFileAttachment | null> {
  const result = await DocumentPicker.getDocumentAsync({
    type: ALLOWED_TEXT_MIME_TYPES,
    copyToCacheDirectory: true
  });
  const asset = result.assets?.[0];
  if (result.canceled || !asset) {
    return null;
  }
  let textContent = '';
  try {
    textContent = await FileSystem.readAsStringAsync(asset.uri, {
      encoding: FileSystem.EncodingType.UTF8
    });
  } catch {
    try {
      const res = await fetch(asset.uri);
      textContent = await res.text();
    } catch {
      return null;
    }
  }
  if (!textContent || isLikelyBinaryContent(textContent, asset.name)) {
    return null;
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
