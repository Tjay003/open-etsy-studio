import crypto from "node:crypto";

export interface AgentListenerSnapshot {
  id: string;
  agentName: string;
  capabilities: string[];
  connectedAt: string;
  shopId: string | null;
  kind: string | null;
}

export type WaitResult<T> =
  | { status: "task"; value: T }
  | { status: "timeout" }
  | { status: "aborted" }
  | { status: "shutdown" };

export interface WaitForTaskOptions<T> {
  agentName: string;
  capabilities: string[];
  shopId?: string | null;
  kind?: string | null;
  timeoutMs: number;
  signal?: AbortSignal;
  pollIntervalMs?: number;
  onCheck: () => T | null;
  onHeartbeat?: () => void;
  onStateChange?: () => void;
}

interface WaiterEntry {
  snapshot: AgentListenerSnapshot;
  wake: () => void;
  shutdown: () => void;
}

/**
 * In-memory long-poll hub that parks live agent listeners and wakes matching
 * waiters immediately whenever a task is queued through the server or CLI.
 */
export class LiveBridgeHub {
  private readonly waiters = new Map<string, WaiterEntry>();

  get count(): number {
    return this.waiters.size;
  }

  list(): AgentListenerSnapshot[] {
    return [...this.waiters.values()].map((entry) => ({
      ...entry.snapshot,
      capabilities: [...entry.snapshot.capabilities],
    }));
  }

  notifyTaskQueued(hint?: { shopId?: string | null; kind?: string | null }): void {
    const hintShopId = hint?.shopId ?? null;
    const hintKind = hint?.kind ?? null;
    for (const entry of [...this.waiters.values()]) {
      const shopMatches =
        !entry.snapshot.shopId ||
        !hintShopId ||
        entry.snapshot.shopId === hintShopId;
      const kindMatches =
        !entry.snapshot.kind || !hintKind || entry.snapshot.kind === hintKind;
      if (shopMatches && kindMatches) {
        entry.wake();
      }
    }
  }

  close(): void {
    const entries = [...this.waiters.values()];
    this.waiters.clear();
    for (const entry of entries) {
      entry.shutdown();
    }
  }

  async waitForTask<T>(opts: WaitForTaskOptions<T>): Promise<WaitResult<T>> {
    if (opts.signal?.aborted) {
      return { status: "aborted" };
    }

    const immediate = opts.onCheck();
    if (immediate !== null) {
      return { status: "task", value: immediate };
    }

    const id = `listener_${crypto.randomUUID()}`;
    const snapshot: AgentListenerSnapshot = {
      id,
      agentName: opts.agentName,
      capabilities: [...opts.capabilities],
      connectedAt: new Date().toISOString(),
      shopId: opts.shopId ?? null,
      kind: opts.kind ?? null,
    };

    return new Promise<WaitResult<T>>((resolve) => {
      let settled = false;
      let timeoutTimer: NodeJS.Timeout | null = null;
      let pollTimer: NodeJS.Timeout | null = null;
      let heartbeatTimer: NodeJS.Timeout | null = null;

      const onAbort = () => {
        finish({ status: "aborted" });
      };

      const finish = (result: WaitResult<T>) => {
        if (settled) return;
        settled = true;
        if (timeoutTimer) {
          clearTimeout(timeoutTimer);
          timeoutTimer = null;
        }
        if (pollTimer) {
          clearInterval(pollTimer);
          pollTimer = null;
        }
        if (heartbeatTimer) {
          clearInterval(heartbeatTimer);
          heartbeatTimer = null;
        }
        if (opts.signal) {
          opts.signal.removeEventListener("abort", onAbort);
        }
        const removed = this.waiters.delete(id);
        if (removed) {
          opts.onStateChange?.();
        }
        resolve(result);
      };

      const tryCheck = () => {
        if (settled) return;
        try {
          const found = opts.onCheck();
          if (found !== null) {
            finish({ status: "task", value: found });
          }
        } catch {
          // Ignore transient read errors and allow retry on next wake/poll.
        }
      };

      const entry: WaiterEntry = {
        snapshot,
        wake: tryCheck,
        shutdown: () => finish({ status: "shutdown" }),
      };

      this.waiters.set(id, entry);
      opts.onStateChange?.();

      if (opts.signal) {
        opts.signal.addEventListener("abort", onAbort, { once: true });
      }

      timeoutTimer = setTimeout(() => {
        finish({ status: "timeout" });
      }, Math.max(100, opts.timeoutMs));
      timeoutTimer.unref?.();

      const pollIntervalMs = opts.pollIntervalMs ?? 2000;
      pollTimer = setInterval(tryCheck, Math.max(50, pollIntervalMs));
      pollTimer.unref?.();

      if (opts.onHeartbeat) {
        heartbeatTimer = setInterval(() => {
          if (settled) return;
          try {
            opts.onHeartbeat?.();
          } catch {
            // Keep waiter alive even if heartbeat refresh fails transiently.
          }
        }, 60_000);
        heartbeatTimer.unref?.();
      }
    });
  }
}
