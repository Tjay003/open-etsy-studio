import type { StudioNotifyEvent } from "@open-etsy-studio/core";

export const SSE_KEEPALIVE_INTERVAL_MS = 25_000;

export interface StudioSseEvent extends StudioNotifyEvent {
  ts: string;
  timestamp: string;
}

export type StudioSseListener = (event: StudioSseEvent) => void;

/**
 * In-memory SSE event bus supporting multiple connected browser tabs with
 * clean unsubscribe and shutdown notification.
 */
export class StudioSseBus {
  private readonly listeners = new Set<StudioSseListener>();
  private readonly closeHandlers = new Set<() => void>();

  get clientCount(): number {
    return this.listeners.size;
  }

  subscribe(listener: StudioSseListener): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  onClose(handler: () => void): () => void {
    this.closeHandlers.add(handler);
    return () => {
      this.closeHandlers.delete(handler);
    };
  }

  broadcast(
    event: StudioNotifyEvent & { ts?: string; timestamp?: string }
  ): StudioSseEvent {
    const now = event.ts ?? event.timestamp ?? new Date().toISOString();
    const payload: StudioSseEvent = {
      ...event,
      ts: now,
      timestamp: now,
    };
    for (const listener of [...this.listeners]) {
      try {
        listener(payload);
      } catch {
        this.listeners.delete(listener);
      }
    }
    return payload;
  }

  close(): void {
    for (const handler of [...this.closeHandlers]) {
      try {
        handler();
      } catch {
        // Ignore handler errors during shutdown.
      }
    }
    this.closeHandlers.clear();
    this.listeners.clear();
  }
}
