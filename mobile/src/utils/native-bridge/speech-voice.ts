import { Platform } from 'react-native';
import * as AppleAuthentication from 'expo-apple-authentication';
import { ExpoSpeechRecognitionModule } from 'expo-speech-recognition';

export { startCloudAudioDictation } from './cloud-stt';
export {
  type VoicePermissionState,
  getMicrophonePermissionStatusAsync,
  requestMicrophonePermissionAsync,
  checkSpeechRecognitionAvailabilityAsync
} from './voice-permissions';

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
  retryLastTranscribe?: (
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
const DICTATION_PUNCT_TRIM_RE = /[\s，。！？、；：,.!?]+$/g;

export function appendCommittedDictationSegment(
  segments: readonly string[],
  nextRaw: string
): string[] {
  const seg = nextRaw.trim();
  if (!seg) return [...segments];
  const normalize = (val: string) => val.trim().replace(DICTATION_PUNCT_TRIM_RE, '');
  const nextNorm = normalize(seg);
  const lastNorm = segments.length > 0 ? normalize(segments[segments.length - 1] ?? '') : '';
  if (nextNorm && nextNorm === lastNorm) {
    return [...segments];
  }
  const joinedNorm = normalize(joinDictationSegments(segments));
  if (joinedNorm && nextNorm.startsWith(joinedNorm)) {
    return [seg];
  }
  return [...segments, seg];
}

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

export function selectAndroidSpeechServicePackage(): {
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

    let committedSegments: string[] = [];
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
          if (segment) {
            committedSegments = appendCommittedDictationSegment(committedSegments, segment);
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
