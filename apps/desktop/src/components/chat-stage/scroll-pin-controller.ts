export const BOTTOM_PIN_EPSILON_PX = 2;
export const BOTTOM_PIN_STABLE_FRAMES = 3;
export const BOTTOM_PIN_MAX_DURATION_MS = 600;

export type BottomPinStopReason = 'converged' | 'timeout' | 'user' | 'disposed';

export interface ScrollPinEventTargetLike {
  addEventListener(
    type: string,
    listener: EventListener,
    options?: AddEventListenerOptions | boolean
  ): void;
  removeEventListener(
    type: string,
    listener: EventListener,
    options?: EventListenerOptions | boolean
  ): void;
}

export interface ScrollPinContainerLike extends Partial<ScrollPinEventTargetLike> {
  scrollTop: number;
  readonly scrollHeight: number;
  readonly clientHeight: number;
  readonly firstElementChild?: Element | null;
}

export interface BottomPinControllerOptions {
  requestAnimationFrame?: (cb: FrameRequestCallback) => number;
  cancelAnimationFrame?: (id: number) => void;
  now?: () => number;
  keydownTarget?: ScrollPinEventTargetLike | null;
  bottomEpsilonPx?: number;
  requiredStableFrames?: number;
  maxDurationMs?: number;
}

const USER_UPWARD_KEYS = new Set(['ArrowUp', 'PageUp', 'Home']);

/**
 * Keeps a virtualized chat scroll container pinned to its true bottom across
 * dynamic row height measurements (`measureRowRef`), converging once
 * `distanceFromBottom <= 2px` and `scrollHeight` stays unchanged for 3 consecutive
 * animation frames (bounded by a 600ms safety timeout).
 *
 * Immediately yields control the instant the user scrolls upward (`wheel` with
 * `deltaY < 0`, `touchstart`, `pointerdown`, or `ArrowUp`/`PageUp`/`Home`).
 */
export class BottomPinController {
  private readonly raf: (cb: FrameRequestCallback) => number;
  private readonly cancelRaf: (id: number) => void;
  private readonly now: () => number;
  private readonly keydownTarget: ScrollPinEventTargetLike | null;
  private readonly bottomEpsilonPx: number;
  private readonly requiredStableFrames: number;
  private readonly maxDurationMs: number;

  private active = false;
  private activeContainer: ScrollPinContainerLike | null = null;
  private activeOnFinish:
    | ((reason: BottomPinStopReason, container: ScrollPinContainerLike) => void)
    | null = null;
  private rafId: number | null = null;
  private resizeObserver: ResizeObserver | null = null;
  private cleanupListeners: (() => void) | null = null;
  private startedAt = 0;
  private lastScrollHeight = -1;
  private stableFrames = 0;

  constructor(options?: BottomPinControllerOptions) {
    this.raf =
      options?.requestAnimationFrame ??
      ((cb) =>
        typeof window !== 'undefined' && typeof window.requestAnimationFrame === 'function'
          ? window.requestAnimationFrame(cb)
          : (setTimeout(() => cb(Date.now()), 16) as unknown as number));
    this.cancelRaf =
      options?.cancelAnimationFrame ??
      ((id) => {
        if (typeof window !== 'undefined' && typeof window.cancelAnimationFrame === 'function') {
          window.cancelAnimationFrame(id);
        } else {
          clearTimeout(id as unknown as ReturnType<typeof setTimeout>);
        }
      });
    this.now = options?.now ?? (() => Date.now());
    this.keydownTarget =
      options?.keydownTarget !== undefined
        ? options.keydownTarget
        : typeof window !== 'undefined'
          ? window
          : null;
    this.bottomEpsilonPx = options?.bottomEpsilonPx ?? BOTTOM_PIN_EPSILON_PX;
    this.requiredStableFrames = options?.requiredStableFrames ?? BOTTOM_PIN_STABLE_FRAMES;
    this.maxDurationMs = options?.maxDurationMs ?? BOTTOM_PIN_MAX_DURATION_MS;
  }

  isActive(): boolean {
    return this.active;
  }

  start(
    container: ScrollPinContainerLike,
    onFinish?: (reason: BottomPinStopReason, container: ScrollPinContainerLike) => void
  ): void {
    this.stop('disposed', false);

    this.active = true;
    this.activeContainer = container;
    this.activeOnFinish = onFinish ?? null;
    this.startedAt = this.now();
    this.lastScrollHeight = container.scrollHeight;
    this.stableFrames = 0;

    // Snap synchronously so the virtual list mounts the bottom slice on the very first frame.
    container.scrollTop = container.scrollHeight;

    this.attachInteractionGuards(container);
    this.attachResizeObserver(container);
    this.scheduleNextFrame();
  }

  cancel(reason: BottomPinStopReason = 'user'): void {
    this.stop(reason, true);
  }

  dispose(): void {
    this.stop('disposed', false);
  }

  private attachInteractionGuards(container: ScrollPinContainerLike): void {
    const cleanups: Array<() => void> = [];

    const onWheel: EventListener = (event) => {
      const wheel = event as WheelEvent;
      if (typeof wheel.deltaY === 'number' && wheel.deltaY < 0) {
        this.stop('user', true);
      }
    };
    const onDirectInterrupt: EventListener = () => {
      this.stop('user', true);
    };
    const onKeyDown: EventListener = (event) => {
      const key = (event as KeyboardEvent).key;
      if (typeof key === 'string' && USER_UPWARD_KEYS.has(key)) {
        this.stop('user', true);
      }
    };

    if (container.addEventListener && container.removeEventListener) {
      container.addEventListener('wheel', onWheel, { passive: true });
      container.addEventListener('touchstart', onDirectInterrupt, { passive: true });
      container.addEventListener('pointerdown', onDirectInterrupt, { passive: true });
      container.addEventListener('keydown', onKeyDown);
      cleanups.push(() => {
        container.removeEventListener?.('wheel', onWheel);
        container.removeEventListener?.('touchstart', onDirectInterrupt);
        container.removeEventListener?.('pointerdown', onDirectInterrupt);
        container.removeEventListener?.('keydown', onKeyDown);
      });
    }

    if (this.keydownTarget && this.keydownTarget !== container) {
      const target = this.keydownTarget;
      target.addEventListener('keydown', onKeyDown);
      cleanups.push(() => {
        target.removeEventListener('keydown', onKeyDown);
      });
    }

    this.cleanupListeners = () => {
      for (const fn of cleanups) {
        fn();
      }
    };
  }

  private attachResizeObserver(container: ScrollPinContainerLike): void {
    if (typeof ResizeObserver === 'undefined') {
      return;
    }
    const contentNode = container.firstElementChild;
    if (!contentNode) {
      return;
    }
    try {
      const observer = new ResizeObserver(() => {
        if (!this.active || this.activeContainer !== container) {
          return;
        }
        this.stableFrames = 0;
        this.lastScrollHeight = container.scrollHeight;
        container.scrollTop = container.scrollHeight;
      });
      observer.observe(contentNode);
      this.resizeObserver = observer;
    } catch {
      // Ignore environments where ResizeObserver cannot observe a mock node.
    }
  }

  private scheduleNextFrame(): void {
    if (!this.active) {
      return;
    }
    this.rafId = this.raf(() => {
      this.rafId = null;
      this.stepFrame();
    });
  }

  private stepFrame(): void {
    if (!this.active || !this.activeContainer) {
      return;
    }
    const container = this.activeContainer;
    container.scrollTop = container.scrollHeight;

    const currentHeight = container.scrollHeight;
    const distanceFromBottom = currentHeight - container.scrollTop - container.clientHeight;
    const elapsedMs = this.now() - this.startedAt;

    if (distanceFromBottom <= this.bottomEpsilonPx && currentHeight === this.lastScrollHeight) {
      this.stableFrames += 1;
      if (this.stableFrames >= this.requiredStableFrames) {
        this.stop('converged', true);
        return;
      }
    } else {
      this.stableFrames = 0;
      this.lastScrollHeight = currentHeight;
    }

    if (elapsedMs >= this.maxDurationMs) {
      this.stop('timeout', true);
      return;
    }

    this.scheduleNextFrame();
  }

  private stop(reason: BottomPinStopReason, notify: boolean): void {
    const wasActive = this.active;
    const container = this.activeContainer;
    const onFinish = this.activeOnFinish;

    this.active = false;
    this.activeContainer = null;
    this.activeOnFinish = null;
    this.stableFrames = 0;
    this.lastScrollHeight = -1;

    if (this.rafId !== null) {
      this.cancelRaf(this.rafId);
      this.rafId = null;
    }
    if (this.resizeObserver) {
      this.resizeObserver.disconnect();
      this.resizeObserver = null;
    }
    if (this.cleanupListeners) {
      this.cleanupListeners();
      this.cleanupListeners = null;
    }

    if (notify && wasActive && container) {
      onFinish?.(reason, container);
    }
  }
}
