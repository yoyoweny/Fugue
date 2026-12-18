import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { EffectiveLocale } from '../../../i18n';

interface SpeechRecognitionAlternativeLike {
  transcript: string;
}

interface SpeechRecognitionResultLike {
  isFinal: boolean;
  readonly length: number;
  [index: number]: SpeechRecognitionAlternativeLike | undefined;
}

interface SpeechRecognitionEventLike {
  resultIndex: number;
  results: {
    readonly length: number;
    [index: number]: SpeechRecognitionResultLike | undefined;
  };
}

interface SpeechRecognitionInstanceLike {
  continuous: boolean;
  interimResults: boolean;
  lang: string;
  onresult: ((event: SpeechRecognitionEventLike) => void) | null;
  onerror: ((event: { error?: string }) => void) | null;
  onend: (() => void) | null;
  start(): void;
  stop(): void;
}

type SpeechRecognitionCtor = new () => SpeechRecognitionInstanceLike;

function resolveSpeechRecognitionCtor(): SpeechRecognitionCtor | null {
  if (typeof window === 'undefined') {
    return null;
  }
  const win = window as unknown as {
    SpeechRecognition?: SpeechRecognitionCtor;
    webkitSpeechRecognition?: SpeechRecognitionCtor;
  };
  return win.SpeechRecognition ?? win.webkitSpeechRecognition ?? null;
}

export function useVoiceDictation(
  locale: EffectiveLocale,
  draft: string,
  onDraftChange: (next: string) => void
) {
  const [isRecordingVoice, setIsRecordingVoice] = useState(false);
  const speechRecognitionRef = useRef<SpeechRecognitionInstanceLike | null>(null);
  const draftLatestRef = useRef(draft);
  draftLatestRef.current = draft;

  const speechSupported = useMemo(() => resolveSpeechRecognitionCtor() !== null, []);

  useEffect(() => {
    return () => {
      try {
        speechRecognitionRef.current?.stop();
      } catch {
        // Ignore stop errors on unmount.
      }
      speechRecognitionRef.current = null;
    };
  }, []);

  const toggleVoiceDictation = useCallback(() => {
    const Ctor = resolveSpeechRecognitionCtor();
    if (!Ctor) {
      return;
    }
    if (isRecordingVoice && speechRecognitionRef.current) {
      try {
        speechRecognitionRef.current.stop();
      } catch {
        // Ignore stop errors.
      }
      speechRecognitionRef.current = null;
      setIsRecordingVoice(false);
      return;
    }

    try {
      const recognition = new Ctor();
      recognition.continuous = true;
      recognition.interimResults = false;
      recognition.lang = locale === 'zh-CN' ? 'zh-CN' : 'en-US';
      recognition.onresult = (event) => {
        const chunks: string[] = [];
        for (let i = event.resultIndex; i < event.results.length; i += 1) {
          const result = event.results[i];
          if (result && result.isFinal) {
            const transcript = result[0]?.transcript?.trim();
            if (transcript) {
              chunks.push(transcript);
            }
          }
        }
        if (chunks.length > 0) {
          const spoken = chunks.join(' ');
          const prev = draftLatestRef.current;
          const sep = prev.length > 0 && !/\s$/.test(prev) ? ' ' : '';
          onDraftChange(`${prev}${sep}${spoken}`);
        }
      };
      recognition.onerror = () => {
        speechRecognitionRef.current = null;
        setIsRecordingVoice(false);
      };
      recognition.onend = () => {
        speechRecognitionRef.current = null;
        setIsRecordingVoice(false);
      };
      speechRecognitionRef.current = recognition;
      setIsRecordingVoice(true);
      recognition.start();
    } catch {
      speechRecognitionRef.current = null;
      setIsRecordingVoice(false);
    }
  }, [isRecordingVoice, locale, onDraftChange]);

  return { speechSupported, isRecordingVoice, toggleVoiceDictation };
}
