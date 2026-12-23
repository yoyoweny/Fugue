import { useEffect } from 'react';
import { NativeEventEmitter, NativeModules, Platform } from 'react-native';
import {
  dispatchHardwareShortcutAction,
  type HardwareShortcutAction,
  type HardwareShortcutHandlers
} from './hardware-shortcut-model';

export {
  dispatchHardwareShortcutAction,
  type HardwareShortcutAction,
  type HardwareShortcutHandlers
};

/**
 * Subscribes to native `FugueKeyCommands` `UIKeyCommand` events on iPadOS / iOS (`>= 768pt`).
 * Complete zero-side-effect no-op on Android, Node tests, and Expo Go without the native module.
 */
export function useHardwareKeyboardShortcuts(
  enabled: boolean,
  handlers: HardwareShortcutHandlers
): void {
  useEffect(() => {
    if (!enabled || Platform.OS !== 'ios') return;
    const nativeModule = (NativeModules as Record<string, unknown> | undefined)?.FugueKeyCommands;
    if (!nativeModule) return;

    try {
      const emitter = new NativeEventEmitter(nativeModule as never);
      const subscription = emitter.addListener(
        'FugueHardwareShortcut',
        (payload?: { action?: string }) => {
          dispatchHardwareShortcutAction(payload?.action, handlers);
        }
      );
      return () => {
        subscription.remove();
      };
    } catch {
      return;
    }
  }, [enabled, handlers]);
}
