import { useEffect, useRef } from 'react';
import { AppState, type AppStateStatus } from 'react-native';
import { POCKET_DIRECT_NODE_ID, type MobileStore } from '../../core';

const RESUME_COOLDOWN_MS = 800;
const RESUME_WAKE_DELAY_MS = 80;
export const FOREGROUND_HEALTH_PROBE_TIMEOUT_MS = 1_500;

function raceWithTimeout<T>(promise: Promise<T>, timeoutMs: number): Promise<T | null> {
  return new Promise((resolve) => {
    const timer = setTimeout(() => resolve(null), timeoutMs);
    promise
      .then((res) => {
        clearTimeout(timer);
        resolve(res);
      })
      .catch(() => {
        clearTimeout(timer);
        resolve(null);
      });
  });
}

/**
 * Silent sub-second foreground recovery hook (`mobile-v1-spec.zh-CN.md` §6):
 * When returning from background or lock screen (`inactive` / `background` -> `active`),
 * triggers incremental delta catch-up (`flushAndPullDeltasBestEffort`), account device
 * refresh (`refreshAccountDevices`), and active host workspace refresh (`refreshHostWorkspace`)
 * within `<= 1s` — never showing blocking disconnect alerts and never clearing composer drafts
 * or pending tool approval cards.
 */
export function useForegroundReconnect(store: MobileStore): void {
  const appStateRef = useRef<AppStateStatus>(AppState.currentState);
  const lastResumeAtRef = useRef<number>(0);
  const wakeTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    let unmounted = false;

    const runSilentCatchUp = async () => {
      if (unmounted) return;
      const snap = store.getSnapshot();
      const hadUiErrorBefore = snap.lastUiError !== undefined;

      // Immediately wake relay WebSocket if signed in and sitting in backoff/disconnected
      if (
        snap.authSession &&
        snap.relayState !== 'connected' &&
        snap.relayState !== 'connecting'
      ) {
        try {
          void store.connectRelayWithFreshToken();
        } catch {
          // Non-blocking: relay client manages its own reconnect state.
        }
      }

      const tasks: Promise<unknown>[] = [
        raceWithTimeout(store.flushAndPullDeltasBestEffort(), FOREGROUND_HEALTH_PROBE_TIMEOUT_MS),
        raceWithTimeout(store.refreshAccountDevices(), FOREGROUND_HEALTH_PROBE_TIMEOUT_MS)
      ];

      const isPocket = snap.selectedNodeId === POCKET_DIRECT_NODE_ID;
      if (!isPocket) {
        tasks.push(
          raceWithTimeout(
            store.refreshHostWorkspace(snap.selectedNodeId, { silent: true }),
            FOREGROUND_HEALTH_PROBE_TIMEOUT_MS
          )
        );
      }

      await Promise.allSettled(tasks);

      // Keep foreground resume 100% silent: do not surface transient wake-up network errors
      // as a new blocking/inline error banner if the screen was clean prior to unlock.
      if (!unmounted && !hadUiErrorBefore && store.getSnapshot().lastUiError !== undefined) {
        store.clearUiError();
      }
    };

    const subscription = AppState.addEventListener('change', (nextState: AppStateStatus) => {
      const prevState = appStateRef.current;
      appStateRef.current = nextState;

      const cameFromBackground = prevState === 'background' || prevState === 'inactive';
      if (cameFromBackground && nextState === 'active') {
        const now = Date.now();
        if (now - lastResumeAtRef.current < RESUME_COOLDOWN_MS) {
          return;
        }
        lastResumeAtRef.current = now;

        if (wakeTimerRef.current !== null) {
          clearTimeout(wakeTimerRef.current);
        }
        wakeTimerRef.current = setTimeout(() => {
          wakeTimerRef.current = null;
          void runSilentCatchUp();
        }, RESUME_WAKE_DELAY_MS);
      }
    });

    return () => {
      unmounted = true;
      if (wakeTimerRef.current !== null) {
        clearTimeout(wakeTimerRef.current);
        wakeTimerRef.current = null;
      }
      subscription.remove();
    };
  }, [store]);
}
