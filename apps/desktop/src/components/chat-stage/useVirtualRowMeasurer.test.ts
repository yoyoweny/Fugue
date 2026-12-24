import { afterEach, describe, expect, it, vi } from 'vitest';

interface HookState {
  refs: Array<{ current: unknown }>;
  callbacks: Array<{ fn: unknown; deps: readonly unknown[] }>;
  effects: Array<{
    fn: () => void | (() => void);
    deps: readonly unknown[] | undefined;
    cleanup?: (() => void) | void;
    dirty: boolean;
  }>;
  refIdx: number;
  cbIdx: number;
  effIdx: number;
}

const hookState: HookState = {
  refs: [],
  callbacks: [],
  effects: [],
  refIdx: 0,
  cbIdx: 0,
  effIdx: 0
};

function depsEqual(a?: readonly unknown[], b?: readonly unknown[]): boolean {
  if (!a || !b || a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) {
    if (!Object.is(a[i], b[i])) return false;
  }
  return true;
}

vi.mock('react', () => ({
  useRef: <T,>(initial: T) => {
    const idx = hookState.refIdx++;
    if (!(idx in hookState.refs)) {
      hookState.refs[idx] = { current: initial };
    }
    return hookState.refs[idx] as { current: T };
  },
  useCallback: <T,>(fn: T, deps: readonly unknown[]) => {
    const idx = hookState.cbIdx++;
    const prev = hookState.callbacks[idx];
    if (!prev || !depsEqual(prev.deps, deps)) {
      hookState.callbacks[idx] = { fn, deps };
    }
    return hookState.callbacks[idx]!.fn as T;
  },
  useEffect: (fn: () => void | (() => void), deps?: readonly unknown[]) => {
    const idx = hookState.effIdx++;
    const prev = hookState.effects[idx];
    if (!prev) {
      hookState.effects[idx] = { fn, deps, dirty: true };
    } else if (!deps || !depsEqual(prev.deps, deps)) {
      prev.fn = fn;
      prev.deps = deps;
      prev.dirty = true;
    }
  }
}));

import { useVirtualRowMeasurer } from './useVirtualRowMeasurer';
import { VIRTUAL_ROW_GAP } from './virtual-range';

function resetHookState(): void {
  hookState.refs = [];
  hookState.callbacks = [];
  hookState.effects = [];
  hookState.refIdx = 0;
  hookState.cbIdx = 0;
  hookState.effIdx = 0;
}

function renderHook<T>(fn: () => T): T {
  hookState.refIdx = 0;
  hookState.cbIdx = 0;
  hookState.effIdx = 0;
  return fn();
}

function flushEffects(): void {
  for (const eff of hookState.effects) {
    if (!eff.dirty) continue;
    eff.dirty = false;
    eff.cleanup?.();
    eff.cleanup = eff.fn();
  }
}

function unmountHook(): void {
  for (const eff of hookState.effects) {
    eff.cleanup?.();
    eff.cleanup = undefined;
  }
  resetHookState();
}

class FakeResizeObserver {
  static instances: FakeResizeObserver[] = [];
  readonly observed = new Set<Element>();
  disconnected = false;
  constructor(private readonly callback: ResizeObserverCallback) {
    FakeResizeObserver.instances.push(this);
  }
  observe(target: Element): void {
    this.observed.add(target);
  }
  unobserve(target: Element): void {
    this.observed.delete(target);
  }
  disconnect(): void {
    this.disconnected = true;
    this.observed.clear();
  }
  trigger(target: Element, blockSize: number): void {
    this.callback(
      [
        {
          target,
          borderBoxSize: [{ blockSize, inlineSize: 600 }],
          contentRect: { height: blockSize } as DOMRectReadOnly
        } as unknown as ResizeObserverEntry
      ],
      this as unknown as ResizeObserver
    );
  }
}

function makeFakeDiv(height = 80): HTMLDivElement {
  return {
    getBoundingClientRect: () => ({ height } as DOMRect)
  } as unknown as HTMLDivElement;
}

const origResizeObserver = globalThis.ResizeObserver;

afterEach(() => {
  unmountHook();
  FakeResizeObserver.instances = [];
  if (origResizeObserver === undefined) {
    delete (globalThis as Record<string, unknown>).ResizeObserver;
  } else {
    globalThis.ResizeObserver = origResizeObserver;
  }
});

describe('useVirtualRowMeasurer React commit timing regression (P1-4)', () => {
  it('observes all rows attached during initial commit and preserves single ResizeObserver across conversation switches', () => {
    globalThis.ResizeObserver = FakeResizeObserver as unknown as typeof ResizeObserver;
    let heightBumps = 0;
    const onHeightsChanged = () => {
      heightBumps += 1;
    };

    // 1. Initial mount: Phase 1 render -> Phase 2 ref commit -> Phase 3 effects
    const mountResult = renderHook(() => useVirtualRowMeasurer('conv-A', onHeightsChanged));
    const refA1 = mountResult.getRowRef('msg-a1');
    const refA2 = mountResult.getRowRef('msg-a2');
    expect(mountResult.getRowRef('msg-a1')).toBe(refA1); // Referentially stable!

    const divA1 = makeFakeDiv(96);
    const divA2 = makeFakeDiv(120);
    // React commit attaches refs BEFORE useEffect runs
    refA1(divA1);
    refA2(divA2);

    // Phase 3: Effects flush — MUST NOT clear rowNodesRef before ResizeObserver observes them!
    flushEffects();
    expect(FakeResizeObserver.instances.length).toBe(1);
    const observer = FakeResizeObserver.instances[0]!;
    expect(observer.observed.has(divA1)).toBe(true);
    expect(observer.observed.has(divA2)).toBe(true);

    // ResizeObserver callback records updated height
    heightBumps = 0;
    observer.trigger(divA1, 180);
    expect(mountResult.measuredHeightsRef.current.get('msg-a1')).toBe(180 + VIRTUAL_ROW_GAP);
    expect(heightBumps).toBe(1);

    // 2. Conversation switch ('conv-A' -> 'conv-B')
    // Phase 1 render synchronously clears measuredHeightsRef without wiping mounted row refs
    const switchResult = renderHook(() => useVirtualRowMeasurer('conv-B', onHeightsChanged));
    expect(switchResult.measuredHeightsRef.current.size).toBe(0);
    const refB1 = switchResult.getRowRef('msg-b1');
    const divB1 = makeFakeDiv(140);

    // Phase 2 commit: React detaches conv-A rows via cb(null) and attaches conv-B row
    refA1(null);
    refA2(null);
    refB1(divB1);

    // Phase 3 effects flush
    flushEffects();
    // Single shared ResizeObserver reused (no recreate churn), old rows unobserved, new row observed!
    expect(FakeResizeObserver.instances.length).toBe(1);
    expect(observer.observed.has(divA1)).toBe(false);
    expect(observer.observed.has(divA2)).toBe(false);
    expect(observer.observed.has(divB1)).toBe(true);

    observer.trigger(divB1, 220);
    expect(switchResult.measuredHeightsRef.current.get('msg-b1')).toBe(220 + VIRTUAL_ROW_GAP);

    // 3. Unmount disconnects observer cleanly
    unmountHook();
    expect(observer.disconnected).toBe(true);
  });
});
