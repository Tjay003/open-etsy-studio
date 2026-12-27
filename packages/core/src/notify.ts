import { readServerDiscovery } from "./asset-store.js";

export interface StudioNotifyEvent {
  type: string;
  shopId?: string | null;
  productId?: string | null;
  taskId?: string | null;
  message?: string;
  payload?: Record<string, unknown>;
}

/**
 * Best-effort fire-and-forget notification to a running local Studio server
 * so connected browser tabs receive live SSE updates when MCP/CLI mutates SQLite.
 * Swallows all errors if no server is running.
 */
export async function notifyStudioServer(
  dataDir: string | null | undefined,
  event: StudioNotifyEvent
): Promise<boolean> {
  const discovery = readServerDiscovery(dataDir);
  if (!discovery) return false;

  try {
    const endpoint = `${discovery.url.replace(/\/+$/, "")}/api/internal/notify`;
    const res = await fetch(endpoint, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Studio-Token": discovery.token,
      },
      body: JSON.stringify({
        ...event,
        timestamp: new Date().toISOString(),
      }),
      signal: AbortSignal.timeout(1500),
    });
    return res.ok;
  } catch {
    return false;
  }
}
