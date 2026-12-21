import { describe, expect, it } from 'vitest';
import {
  BOTTOM_PIN_MAX_DURATION_MS,
  BottomPinController,
  type BottomPinStopReason,
  type ScrollPinContainerLike,
  type ScrollPinEventTargetLike
} from './components/chat-stage/scroll-pin-controller';
import { BACK_TO_BOTTOM_THRESHOLD_PX } from './components/chat-stage/useStageController';

class MockEventTarget implements ScrollPinEventTargetLike {
  readonly listeners = new Map<string, Set<EventListener>>();

  addEventListener(type: string, listener: EventListener): void {
    let set = this.listeners.get(type);
    if (!set) {
      set = new Set();
      this.listeners.set(type, set);
    }
    set.add(listener);
  }

  removeEventListener(type: string, listener: EventListener): void {
    this.listeners.get(type)?.delete(listener);
  }

  dispatch(type: string, event: Record<string, unknown> = {}): void {
    const set = this.listeners.get(type);
    if (!set) return;
    for (const listener of [...set]) {
      listener(event as unknown as Event);
    }
  }

  listenerCount(type: string): number {
    return this.listeners.get(type)?.size ?? 0;
  }
}

class MockScrollContainer extends MockEventTarget implements ScrollPinContainerLike {
  private _scrollTop: number;
  private _scrollHeight: number;
  readonly clientHeight: number;
  onScroll?: () => void;

  constructor(initialTop: number, initialHeight: number, clientHeight = 760) {
    super();
    this._scrollTop = initialTop;
    this._scrollHeight = initialHeight;
    this.clientHeight = clientHeight;
  }

  get scrollHeight(): number {
    return this._scrollHeight;
  }

  setScrollHeight(nextHeight: number): void {
    this._scrollHeight = nextHeight;
  }

  get scrollTop(): number {
    return this._scrollTop;
  }

  set scrollTop(raw: number) {
    const maxTop = Math.max(0, this._scrollHeight - this.clientHeight);
    const clamped = Math.max(0, Math.min(raw, maxTop));
    if (clamped !== this._scrollTop) {
      this._scrollTop = clamped;
      this.onScroll?.();
    }
  }
}

function createManualRafHarness() {
  let nowMs = 0;
  let nextId = 1;
  const queued = new Map<number, FrameRequestCallback>();

  return {
    now: () => nowMs,
    advanceTime: (deltaMs: number) => {
      nowMs += deltaMs;
    },
    requestAnimationFrame: (cb: FrameRequestCallback) => {
      const id = nextId++;
      queued.set(id, cb);
      return id;
    },
    cancelAnimationFrame: (id: number) => {
      queued.delete(id);
    },
    flushNextFrame: (stepMs = 16) => {
      nowMs += stepMs;
      const entries = [...queued.entries()];
      queued.clear();
      for (const [, cb] of entries) {
        cb(nowMs);
      }
      return entries.length;
    },
    pendingCount: () => queued.size
  };
}

describe('ChatStage BottomPinController (1-click back-to-bottom convergence)', () => {
  it('converges to true bottom in 1 click across dynamically growing virtual scrollHeight (3000 -> 6500 -> 9200) without flashing showBackToBottom', () => {
    const raf = createManualRafHarness();
    const keyTarget = new MockEventTarget();
    const container = new MockScrollContainer(100, 3000, 760);

    let isNearBottom = false;
    let showBackToBottom = true;
    const showHistory: boolean[] = [];
    const finishReasons: BottomPinStopReason[] = [];

    const controller = new BottomPinController({
      requestAnimationFrame: raf.requestAnimationFrame,
      cancelAnimationFrame: raf.cancelAnimationFrame,
      now: raf.now,
      keydownTarget: keyTarget
    });

    // Mirror useStageController.handleMessagesScroll guard
    container.onScroll = () => {
      if (controller.isActive()) {
        isNearBottom = true;
        showBackToBottom = false;
        showHistory.push(showBackToBottom);
        return;
      }
      const dist = container.scrollHeight - container.scrollTop - container.clientHeight;
      isNearBottom = dist <= 80;
      showBackToBottom = dist > BACK_TO_BOTTOM_THRESHOLD_PX;
      showHistory.push(showBackToBottom);
    };

    // Single click on back-to-bottom button
    isNearBottom = true;
    showBackToBottom = false;
    controller.start(container, (reason, target) => {
      finishReasons.push(reason);
      if (reason !== 'user' && reason !== 'disposed') {
        const dist = target.scrollHeight - target.scrollTop - target.clientHeight;
        isNearBottom = dist <= 80;
        showBackToBottom = dist > BACK_TO_BOTTOM_THRESHOLD_PX;
      }
    });

    expect(controller.isActive()).toBe(true);
    expect(container.scrollTop).toBe(3000 - 760);
    expect(showBackToBottom).toBe(false);

    // Frame 1: newly mounted bottom rows measure taller (3000 -> 6500)
    container.setScrollHeight(6500);
    raf.flushNextFrame();
    expect(controller.isActive()).toBe(true);
    expect(container.scrollTop).toBe(6500 - 760);
    expect(showBackToBottom).toBe(false);

    // Frame 2: additional code/tool rows expand further (6500 -> 9200)
    container.setScrollHeight(9200);
    raf.flushNextFrame();
    expect(controller.isActive()).toBe(true);
    expect(container.scrollTop).toBe(9200 - 760);
    expect(showBackToBottom).toBe(false);

    // Frames 3, 4, 5: height stabilizes at 9200 for 3 consecutive frames -> converged!
    raf.flushNextFrame();
    expect(controller.isActive()).toBe(true);
    raf.flushNextFrame();
    expect(controller.isActive()).toBe(true);
    raf.flushNextFrame();

    expect(controller.isActive()).toBe(false);
    expect(finishReasons).toEqual(['converged']);
    expect(container.scrollTop + container.clientHeight).toBe(9200);
    expect(isNearBottom).toBe(true);
    expect(showBackToBottom).toBe(false);
    expect(showHistory.every((v) => v === false)).toBe(true);
    expect(raf.pendingCount()).toBe(0);
    expect(container.listenerCount('wheel')).toBe(0);
    expect(keyTarget.listenerCount('keydown')).toBe(0);
  });

  it('immediately cancels pinning on upward wheel (deltaY: -40) without hijacking user scroll', () => {
    const raf = createManualRafHarness();
    const keyTarget = new MockEventTarget();
    const container = new MockScrollContainer(100, 3000, 760);
    const finishReasons: BottomPinStopReason[] = [];

    const controller = new BottomPinController({
      requestAnimationFrame: raf.requestAnimationFrame,
      cancelAnimationFrame: raf.cancelAnimationFrame,
      now: raf.now,
      keydownTarget: keyTarget
    });

    controller.start(container, (reason) => finishReasons.push(reason));
    expect(controller.isActive()).toBe(true);

    // Downward wheel must NOT cancel pinning
    container.dispatch('wheel', { deltaY: 40 });
    expect(controller.isActive()).toBe(true);

    // Mid-convergence height expands to 6500, then user scrolls up with wheel deltaY: -40
    container.setScrollHeight(6500);
    raf.flushNextFrame();
    expect(container.scrollTop).toBe(6500 - 760);

    container.dispatch('wheel', { deltaY: -40 });
    expect(controller.isActive()).toBe(false);
    expect(finishReasons).toEqual(['user']);
    expect(raf.pendingCount()).toBe(0);

    // User scrolls upward freely; pinning must not pull scrollTop back down even if height grows
    container.scrollTop = 4000;
    container.setScrollHeight(9200);
    raf.flushNextFrame();
    expect(container.scrollTop).toBe(4000);
  });

  it('immediately yields on touchstart, pointerdown, and upward keyboard navigation (ArrowUp/PageUp/Home)', () => {
    const raf = createManualRafHarness();
    const keyTarget = new MockEventTarget();
    const container = new MockScrollContainer(0, 4000, 760);
    const controller = new BottomPinController({
      requestAnimationFrame: raf.requestAnimationFrame,
      cancelAnimationFrame: raf.cancelAnimationFrame,
      now: raf.now,
      keydownTarget: keyTarget
    });

    const triggers: Array<() => void> = [
      () => container.dispatch('touchstart'),
      () => container.dispatch('pointerdown'),
      () => keyTarget.dispatch('keydown', { key: 'ArrowUp' }),
      () => keyTarget.dispatch('keydown', { key: 'PageUp' }),
      () => keyTarget.dispatch('keydown', { key: 'Home' })
    ];

    for (const fireInterrupt of triggers) {
      let stopReason: BottomPinStopReason | null = null;
      controller.start(container, (reason) => {
        stopReason = reason;
      });
      // Non-upward key must NOT cancel
      keyTarget.dispatch('keydown', { key: 'ArrowDown' });
      expect(controller.isActive()).toBe(true);

      fireInterrupt();
      expect(controller.isActive()).toBe(false);
      expect(stopReason).toBe('user');
    }
  });

  it('stops cleanly at maxDurationMs safety timeout if scrollHeight keeps changing indefinitely', () => {
    const raf = createManualRafHarness();
    const container = new MockScrollContainer(0, 3000, 760);
    const finishReasons: BottomPinStopReason[] = [];

    const controller = new BottomPinController({
      requestAnimationFrame: raf.requestAnimationFrame,
      cancelAnimationFrame: raf.cancelAnimationFrame,
      now: raf.now,
      keydownTarget: null
    });

    controller.start(container, (reason) => finishReasons.push(reason));

    let height = 3000;
    for (let i = 0; i < 60 && controller.isActive(); i += 1) {
      height += 200;
      container.setScrollHeight(height);
      raf.flushNextFrame(20);
    }

    expect(controller.isActive()).toBe(false);
    expect(finishReasons).toEqual(['timeout']);
    expect(raf.now()).toBeGreaterThanOrEqual(BOTTOM_PIN_MAX_DURATION_MS);
    expect(raf.pendingCount()).toBe(0);
    expect(container.listenerCount('wheel')).toBe(0);
  });
});
