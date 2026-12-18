import { Audio } from 'expo-av';
import * as FileSystem from 'expo-file-system';
import type {
  CloudAudioStartResult,
  VoiceSttCredentials,
  VoiceSttEndpointCredential
} from './speech-voice';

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
      if (!status.isRecording) return;
      if (
        typeof status.metering === 'number' &&
        Number.isFinite(status.metering) &&
        status.metering > -159
      ) {
        const clamped = Math.max(0.16, Math.min(1, (status.metering + 50) / 40));
        onMeterLevel?.(clamped);
        return;
      }
      const gentleFloor = 0.26 + 0.36 * (0.5 + 0.5 * Math.sin(Date.now() / 160));
      onMeterLevel?.(gentleFloor);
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

          let deleteAudioOnFinally = true;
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
            deleteAudioOnFinally = false;
            return { ok: false, errorCode: 'transcription_failed' };
          } catch {
            deleteAudioOnFinally = false;
            return { ok: false, errorCode: 'transcription_failed' };
          } finally {
            if (deleteAudioOnFinally) {
              await FileSystem.deleteAsync(uri, { idempotent: true }).catch(
                () => undefined
              );
            }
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
        },
        async retryLastTranscribe(credentials, locale) {
          const uri = recording.getURI();
          if (!uri) return { ok: false, errorCode: 'transcription_failed' };
          try {
            if (credentials.openAi?.apiKey.trim()) {
              const out = await transcribeWithOpenAiWhisper(uri, credentials.openAi, locale);
              if (out !== null) {
                await FileSystem.deleteAsync(uri, { idempotent: true }).catch(() => undefined);
                return out ? { ok: true, text: out } : { ok: false, errorCode: 'no_speech' };
              }
            }
            if (credentials.gemini?.apiKey.trim()) {
              const out = await transcribeWithGeminiAudio(uri, credentials.gemini, locale);
              if (out !== null) {
                await FileSystem.deleteAsync(uri, { idempotent: true }).catch(() => undefined);
                return out ? { ok: true, text: out } : { ok: false, errorCode: 'no_speech' };
              }
            }
            if (credentials.custom?.apiKey.trim()) {
              const out = await transcribeWithOpenAiWhisper(uri, credentials.custom, locale);
              if (out !== null) {
                await FileSystem.deleteAsync(uri, { idempotent: true }).catch(() => undefined);
                return out ? { ok: true, text: out } : { ok: false, errorCode: 'no_speech' };
              }
            }
            return { ok: false, errorCode: 'transcription_failed' };
          } catch {
            return { ok: false, errorCode: 'transcription_failed' };
          }
        }
      }
    };
  } catch {
    return { ok: false, errorCode: 'service_unavailable' };
  }
}
