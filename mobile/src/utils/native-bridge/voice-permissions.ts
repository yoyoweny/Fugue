import { Platform } from 'react-native';
import { Audio } from 'expo-av';
import { ExpoSpeechRecognitionModule } from 'expo-speech-recognition';
import { selectAndroidSpeechServicePackage } from './speech-voice';

export interface VoicePermissionState {
  granted: boolean;
  canAskAgain: boolean;
  status: 'granted' | 'denied' | 'undetermined';
}

function normalizePermissionStatus(
  status?: string,
  granted?: boolean
): VoicePermissionState['status'] {
  if (granted || status === 'granted') return 'granted';
  if (status === 'denied') return 'denied';
  return 'undetermined';
}

/**
 * Read-only microphone & speech recognition permission query.
 * Never triggers a system permission prompt on mount.
 */
export async function getMicrophonePermissionStatusAsync(): Promise<VoicePermissionState> {
  try {
    const audioPerm = await Audio.getPermissionsAsync();
    const speechPerm = await ExpoSpeechRecognitionModule?.getPermissionsAsync?.().catch(
      () => null
    );
    if (!speechPerm) {
      return {
        granted: Boolean(audioPerm.granted),
        canAskAgain: audioPerm.canAskAgain ?? true,
        status: normalizePermissionStatus(audioPerm.status, audioPerm.granted)
      };
    }
    const granted = Boolean(audioPerm.granted && speechPerm.granted);
    const audioStatus = normalizePermissionStatus(audioPerm.status, audioPerm.granted);
    const speechStatus = normalizePermissionStatus(speechPerm.status, speechPerm.granted);
    const status: VoicePermissionState['status'] = granted
      ? 'granted'
      : audioStatus === 'denied' || speechStatus === 'denied'
        ? 'denied'
        : 'undetermined';
    const canAskAgain =
      (audioPerm.canAskAgain ?? true) && (speechPerm.canAskAgain ?? true);
    return { granted, canAskAgain, status };
  } catch {
    return { granted: false, canAskAgain: true, status: 'undetermined' };
  }
}

/**
 * Requests microphone (& system speech recognition when supported) permission on explicit user tap.
 */
export async function requestMicrophonePermissionAsync(): Promise<VoicePermissionState> {
  try {
    if (ExpoSpeechRecognitionModule?.requestPermissionsAsync) {
      const speechPerm = await ExpoSpeechRecognitionModule.requestPermissionsAsync();
      const audioPerm = await Audio.getPermissionsAsync().catch(() => null);
      const granted = Boolean(
        speechPerm.granted && (audioPerm ? audioPerm.granted : true)
      );
      const status = normalizePermissionStatus(
        granted ? 'granted' : speechPerm.status,
        granted
      );
      return {
        granted,
        canAskAgain:
          (speechPerm.canAskAgain ?? true) && (audioPerm?.canAskAgain ?? true),
        status
      };
    }
    const audioPerm = await Audio.requestPermissionsAsync();
    return {
      granted: Boolean(audioPerm.granted),
      canAskAgain: audioPerm.canAskAgain ?? true,
      status: normalizePermissionStatus(audioPerm.status, audioPerm.granted)
    };
  } catch {
    return { granted: false, canAskAgain: false, status: 'denied' };
  }
}

/**
 * Safely probes whether native system speech recognition is available on this device
 * without triggering any system dialog.
 */
export async function checkSpeechRecognitionAvailabilityAsync(): Promise<{
  systemAvailable: boolean;
  detail: string;
}> {
  try {
    if (!ExpoSpeechRecognitionModule) {
      return { systemAvailable: false, detail: 'module_unavailable' };
    }
    const available =
      typeof ExpoSpeechRecognitionModule.isRecognitionAvailable === 'function'
        ? Boolean(ExpoSpeechRecognitionModule.isRecognitionAvailable())
        : true;
    if (!available) {
      return { systemAvailable: false, detail: 'recognition_unavailable' };
    }
    if (Platform.OS === 'android') {
      const svc = selectAndroidSpeechServicePackage();
      if (!svc.available) {
        return { systemAvailable: false, detail: 'android_service_missing' };
      }
      return {
        systemAvailable: true,
        detail: svc.packageName ?? 'android_recognition_service'
      };
    }
    return {
      systemAvailable: true,
      detail: Platform.OS === 'ios' ? 'ios_speech_recognizer' : 'system_speech'
    };
  } catch {
    return { systemAvailable: false, detail: 'probe_failed' };
  }
}
