import crypto from "node:crypto";
import type { StudioDb } from "../db/client.js";
import { nowIso, safeJsonParse } from "../db/schema.js";

export const AGENT_HEARTBEAT_TTL_MS = 10 * 60 * 1000;

export interface AgentHeartbeat {
  agentName: string;
  capabilities?: string[];
  version?: string | null;
  lastSeenAt: string;
  note?: string | null;
}

export function getSetting(db: StudioDb, key: string): string | null {
  const row = db
    .prepare("SELECT value FROM settings WHERE key = ?")
    .get(key) as { value: string } | undefined;
  return row ? row.value : null;
}

export function setSetting(db: StudioDb, key: string, value: string): void {
  db.prepare(
    `INSERT INTO settings (key, value) VALUES (?, ?)
     ON CONFLICT(key) DO UPDATE SET value = excluded.value`
  ).run(key, value);
}

export function isSetupCompleted(db: StudioDb): boolean {
  return getSetting(db, "setup_completed") === "true";
}

export function markSetupCompleted(db: StudioDb, completed = true): void {
  setSetting(db, "setup_completed", completed ? "true" : "false");
}

export function getOrCreatePairingToken(db: StudioDb): string {
  const existing = getSetting(db, "local_pairing_token");
  if (existing && existing.length >= 16) return existing;
  const token = crypto.randomBytes(24).toString("hex");
  setSetting(db, "local_pairing_token", token);
  return token;
}

export function getActiveShopId(db: StudioDb): string | null {
  return getSetting(db, "active_shop_id");
}

export function setActiveShopId(db: StudioDb, shopId: string | null): void {
  if (!shopId) {
    db.prepare("DELETE FROM settings WHERE key = 'active_shop_id'").run();
    return;
  }
  setSetting(db, "active_shop_id", shopId);
}

export function saveAgentHeartbeat(
  db: StudioDb,
  input: {
    agentName: string;
    capabilities?: string[];
    version?: string | null;
    note?: string | null;
    now?: Date;
  }
): AgentHeartbeat {
  const heartbeat: AgentHeartbeat = {
    agentName: input.agentName.trim() || "Unknown agent",
    capabilities: input.capabilities ?? [],
    version: input.version ?? null,
    lastSeenAt: (input.now ?? new Date()).toISOString(),
    note: input.note ?? null,
  };
  setSetting(db, "agent_heartbeat", JSON.stringify(heartbeat));
  return heartbeat;
}

export function getAgentHeartbeat(db: StudioDb): AgentHeartbeat | null {
  const raw = getSetting(db, "agent_heartbeat");
  if (!raw) return null;
  const parsed = safeJsonParse<Partial<AgentHeartbeat> | null>(raw, null);
  if (!parsed || typeof parsed.lastSeenAt !== "string") return null;
  return {
    agentName: typeof parsed.agentName === "string" ? parsed.agentName : "Agent",
    capabilities: Array.isArray(parsed.capabilities)
      ? parsed.capabilities.filter((c): c is string => typeof c === "string")
      : [],
    version: typeof parsed.version === "string" ? parsed.version : null,
    lastSeenAt: parsed.lastSeenAt,
    note: typeof parsed.note === "string" ? parsed.note : null,
  };
}

export function isAgentConnected(
  db: StudioDb,
  options: { now?: Date; ttlMs?: number } = {}
): boolean {
  const heartbeat = getAgentHeartbeat(db);
  if (!heartbeat) return false;
  const seenMs = Date.parse(heartbeat.lastSeenAt);
  if (!Number.isFinite(seenMs)) return false;
  const nowMs = (options.now ?? new Date()).getTime();
  const ttlMs = options.ttlMs ?? AGENT_HEARTBEAT_TTL_MS;
  return nowMs - seenMs <= ttlMs && nowMs - seenMs >= -60_000;
}

export function getSetupState(db: StudioDb) {
  return {
    setupCompleted: isSetupCompleted(db),
    activeShopId: getActiveShopId(db),
    agentConnected: isAgentConnected(db),
    agentHeartbeat: getAgentHeartbeat(db),
    checkedAt: nowIso(),
  };
}
