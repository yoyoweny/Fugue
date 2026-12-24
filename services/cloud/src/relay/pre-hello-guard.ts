import type { ConnectedDeviceSession } from './types.js';

interface TrackedPreHelloEntry {
  userId: string;
  clientIp: string;
  timer: ReturnType<typeof setTimeout>;
}

/**
 * Enforces bounded per-IP, per-user, and global Pre-Hello WebSocket budgets
 * with strict handshake timeouts prior to device registration.
 */
export class PreHelloGuard {
  private readonly maxPerIp: number;
  private readonly maxGlobal: number;
  private readonly maxPerUser: number;
  private readonly helloTimeoutMs: number;
  private readonly pending = new Map<ConnectedDeviceSession, TrackedPreHelloEntry>();
  private readonly byIp = new Map<string, number>();
  private readonly byUser = new Map<string, number>();

  constructor(options: {
    maxPerIp: number;
    maxGlobal: number;
    maxPerUser: number;
    helloTimeoutMs: number;
  }) {
    this.maxPerIp = Math.max(1, options.maxPerIp);
    this.maxGlobal = Math.max(1, options.maxGlobal);
    this.maxPerUser = Math.max(1, options.maxPerUser);
    this.helloTimeoutMs = Math.max(25, options.helloTimeoutMs);
  }

  get totalPending(): number {
    return this.pending.size;
  }

  canAccept(userId: string, clientIp: string): { ok: true } | { ok: false; reason: string } {
    if (this.pending.size >= this.maxGlobal) {
      return { ok: false, reason: 'Too many pending WebSocket handshakes' };
    }
    if ((this.byIp.get(clientIp) ?? 0) >= this.maxPerIp) {
      return { ok: false, reason: 'Too many pending WebSocket connections from this IP' };
    }
    if ((this.byUser.get(userId) ?? 0) >= this.maxPerUser) {
      return { ok: false, reason: 'Too many pending WebSocket connections for this user' };
    }
    return { ok: true };
  }

  track(session: ConnectedDeviceSession, clientIp: string, onTimeout: () => void): void {
    this.release(session);
    const userId = session.userId;
    this.byIp.set(clientIp, (this.byIp.get(clientIp) ?? 0) + 1);
    this.byUser.set(userId, (this.byUser.get(userId) ?? 0) + 1);

    const timer = setTimeout(() => {
      if (!this.pending.has(session)) {
        return;
      }
      this.release(session);
      onTimeout();
    }, this.helloTimeoutMs);
    timer.unref();

    this.pending.set(session, { userId, clientIp, timer });
  }

  release(session: ConnectedDeviceSession): void {
    const entry = this.pending.get(session);
    if (!entry) {
      return;
    }
    clearTimeout(entry.timer);
    this.pending.delete(session);
    decrementCounter(this.byIp, entry.clientIp);
    decrementCounter(this.byUser, entry.userId);
  }

  clearAll(): void {
    for (const entry of this.pending.values()) {
      clearTimeout(entry.timer);
    }
    this.pending.clear();
    this.byIp.clear();
    this.byUser.clear();
  }
}

function decrementCounter(map: Map<string, number>, key: string): void {
  const next = (map.get(key) ?? 0) - 1;
  if (next <= 0) {
    map.delete(key);
  } else {
    map.set(key, next);
  }
}
