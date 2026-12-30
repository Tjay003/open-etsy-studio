import type { StudioDb } from "../db/client.js";
import { withTransaction } from "../db/client.js";
import { newId, nowIso, safeJsonParse, type AgentTaskRow } from "../db/schema.js";
import type { TaskKind, TaskStageEvent, TaskStatus } from "../domain/etsy-rules.js";
import { ConflictError, NotFoundError, ValidationError } from "../errors.js";

export interface AgentTask {
  id: string;
  shop_id: string;
  product_id: string | null;
  kind: TaskKind;
  status: TaskStatus;
  progress_percent: number;
  progress_message: string;
  payload: Record<string, unknown>;
  result: Record<string, unknown> | null;
  error_message: string | null;
  stage_log: TaskStageEvent[];
  created_at: string;
  started_at: string | null;
  completed_at: string | null;
}

export interface ListTasksOptions {
  shopId?: string | null;
  productId?: string | null;
  status?: TaskStatus | null;
  kind?: TaskKind | null;
  limit?: number;
}

export interface EnqueueTaskInput {
  shopId: string;
  productId?: string | null;
  kind: TaskKind;
  payload?: Record<string, unknown>;
  progressMessage?: string;
}

export type TaskStageEventInput = Omit<TaskStageEvent, "ts"> & { ts?: string };

const MAX_STAGE_LOG_EVENTS = 60;

function appendStageLog(
  current: readonly TaskStageEvent[],
  event: TaskStageEvent
): TaskStageEvent[] {
  const next = [...current, event];
  return next.length > MAX_STAGE_LOG_EVENTS
    ? next.slice(next.length - MAX_STAGE_LOG_EVENTS)
    : next;
}

export interface UpdateTaskInput {
  status?: TaskStatus;
  progressPercent?: number;
  progressMessage?: string;
  result?: Record<string, unknown> | null;
  errorMessage?: string | null;
  stageEvent?: TaskStageEventInput;
  allowOverwriteCancelled?: boolean;
}

function mapTaskRow(row: AgentTaskRow): AgentTask {
  const parsedLog = safeJsonParse<unknown>(row.stage_log_json, []);
  return {
    id: row.id,
    shop_id: row.shop_id,
    product_id: row.product_id,
    kind: row.kind,
    status: row.status as TaskStatus,
    progress_percent: row.progress_percent,
    progress_message: row.progress_message,
    payload: safeJsonParse<Record<string, unknown>>(row.payload_json, {}),
    result: row.result_json
      ? safeJsonParse<Record<string, unknown> | null>(row.result_json, null)
      : null,
    error_message: row.error_message,
    stage_log: Array.isArray(parsedLog) ? (parsedLog as TaskStageEvent[]) : [],
    created_at: row.created_at,
    started_at: row.started_at,
    completed_at: row.completed_at,
  };
}

export function getTask(db: StudioDb, taskId: string): AgentTask | null {
  const row = db
    .prepare("SELECT * FROM agent_tasks WHERE id = ?")
    .get(taskId) as unknown as AgentTaskRow | undefined;
  return row ? mapTaskRow(row) : null;
}

export function listTasks(
  db: StudioDb,
  options: ListTasksOptions = {}
): AgentTask[] {
  const where: string[] = [];
  const params: Array<string | number> = [];

  if (options.shopId) {
    where.push("shop_id = ?");
    params.push(options.shopId);
  }
  if (options.productId) {
    where.push("product_id = ?");
    params.push(options.productId);
  }
  if (options.status) {
    where.push("status = ?");
    params.push(options.status);
  }
  if (options.kind) {
    where.push("kind = ?");
    params.push(options.kind);
  }

  const limit = Math.max(1, Math.min(options.limit ?? 100, 500));
  params.push(limit);

  const sql = `SELECT * FROM agent_tasks${where.length ? ` WHERE ${where.join(" AND ")}` : ""} ORDER BY created_at DESC LIMIT ?`;
  const rows = db.prepare(sql).all(...params) as unknown as AgentTaskRow[];
  return rows.map(mapTaskRow);
}

export function enqueueTasks(
  db: StudioDb,
  inputs: readonly EnqueueTaskInput[]
): AgentTask[] {
  if (!inputs.length) return [];
  const now = nowIso();
  const stmt = db.prepare(
    `INSERT INTO agent_tasks (
      id, shop_id, product_id, kind, status, progress_percent,
      progress_message, payload_json, result_json, error_message,
      created_at, started_at, completed_at
    ) VALUES (?, ?, ?, ?, 'queued', 0, ?, ?, NULL, NULL, ?, NULL, NULL)`
  );

  return withTransaction(db, () => {
    const ids: string[] = [];
    for (const input of inputs) {
      if (!input.shopId?.trim()) throw new ValidationError("shopId is required");
      if (!input.kind?.trim()) throw new ValidationError("kind is required");
      const id = newId("task");
      stmt.run(
        id,
        input.shopId,
        input.productId ?? null,
        input.kind.trim(),
        input.progressMessage ?? "Queued for connected agent.",
        JSON.stringify(input.payload ?? {}),
        now
      );
      ids.push(id);
    }
    return ids.map((id) => getTask(db, id)!);
  });
}

export function claimTask(db: StudioDb, taskId: string): AgentTask {
  return withTransaction(db, () => {
    const existing = getTask(db, taskId);
    if (!existing) throw new NotFoundError("Task");
    if (existing.status !== "queued") {
      throw new ConflictError(`Task ${taskId} is ${existing.status}, not queued`);
    }
    const now = nowIso();
    const nextStageLog = appendStageLog(existing.stage_log, {
      stage: "claim",
      status: "done",
      note: "Task claimed by worker.",
      ts: now,
    });
    db.prepare(
      `UPDATE agent_tasks
       SET status = 'processing',
           progress_percent = MAX(progress_percent, 5),
           progress_message = CASE WHEN progress_message = 'Queued for connected agent.' OR progress_message = '' THEN 'Claimed by agent.' ELSE progress_message END,
           stage_log_json = ?,
           started_at = COALESCE(started_at, ?)
       WHERE id = ? AND status = 'queued'`
    ).run(JSON.stringify(nextStageLog), now, taskId);
    return getTask(db, taskId)!;
  });
}

export function claimNextTask(
  db: StudioDb,
  options: { shopId?: string | null; kind?: TaskKind | null } = {}
): AgentTask | null {
  return withTransaction(db, () => {
    const where = ["status = 'queued'"];
    const params: string[] = [];
    if (options.shopId) {
      where.push("shop_id = ?");
      params.push(options.shopId);
    }
    if (options.kind) {
      where.push("kind = ?");
      params.push(options.kind);
    }
    const row = db
      .prepare(
        `SELECT id FROM agent_tasks WHERE ${where.join(" AND ")} ORDER BY created_at ASC LIMIT 1`
      )
      .get(...params) as { id: string } | undefined;
    if (!row) return null;
    return claimTask(db, row.id);
  });
}

export function updateTask(
  db: StudioDb,
  taskId: string,
  patch: UpdateTaskInput
): AgentTask {
  const existing = getTask(db, taskId);
  if (!existing) throw new NotFoundError("Task");

  const now = nowIso();
  if (
    existing.status === "cancelled" &&
    !patch.allowOverwriteCancelled &&
    patch.status !== "cancelled"
  ) {
    const guardedLog = appendStageLog(existing.stage_log, {
      stage: "cancel-guard",
      status: "info",
      note: "Ignored worker update after user cancellation.",
      ts: now,
    });
    db.prepare("UPDATE agent_tasks SET stage_log_json = ? WHERE id = ?").run(
      JSON.stringify(guardedLog),
      taskId
    );
    return getTask(db, taskId)!;
  }

  const nextStatus: TaskStatus = patch.status ?? existing.status;
  const nextPercent =
    patch.progressPercent !== undefined
      ? Math.max(0, Math.min(100, Math.round(patch.progressPercent)))
      : nextStatus === "completed"
        ? 100
        : existing.progress_percent;
  const nextMessage =
    patch.progressMessage !== undefined
      ? patch.progressMessage
      : existing.progress_message;
  const nextResult =
    patch.result !== undefined ? patch.result : existing.result;
  const nextError =
    patch.errorMessage !== undefined ? patch.errorMessage : existing.error_message;
  const nextStageLog = patch.stageEvent
    ? appendStageLog(existing.stage_log, {
        ...patch.stageEvent,
        ts: patch.stageEvent.ts ?? now,
      })
    : existing.stage_log;

  const startedAt =
    existing.started_at ??
    (nextStatus === "processing" || nextStatus === "completed" ? now : null);
  const completedAt =
    nextStatus === "completed" ||
    nextStatus === "failed" ||
    nextStatus === "cancelled"
      ? existing.completed_at ?? now
      : null;

  db.prepare(
    `UPDATE agent_tasks SET
      status = ?,
      progress_percent = ?,
      progress_message = ?,
      result_json = ?,
      error_message = ?,
      stage_log_json = ?,
      started_at = ?,
      completed_at = ?
    WHERE id = ?`
  ).run(
    nextStatus,
    nextPercent,
    nextMessage,
    nextResult === null ? null : JSON.stringify(nextResult),
    nextError,
    JSON.stringify(nextStageLog),
    startedAt,
    completedAt,
    taskId
  );

  return getTask(db, taskId)!;
}

export function appendTaskStageEvent(
  db: StudioDb,
  taskId: string,
  event: TaskStageEventInput
): AgentTask {
  const existing = getTask(db, taskId);
  if (!existing) throw new NotFoundError("Task");
  const now = nowIso();
  const nextStageLog = appendStageLog(existing.stage_log, {
    ...event,
    ts: event.ts ?? now,
  });
  db.prepare("UPDATE agent_tasks SET stage_log_json = ? WHERE id = ?").run(
    JSON.stringify(nextStageLog),
    taskId
  );
  return getTask(db, taskId)!;
}

export function isTaskCancelled(db: StudioDb, taskId: string): boolean {
  const row = db
    .prepare("SELECT status FROM agent_tasks WHERE id = ?")
    .get(taskId) as { status: string } | undefined;
  return row?.status === "cancelled";
}

function parseValidEpoch(ts: string | null | undefined): number {
  if (!ts) return Number.NaN;
  const epoch = Date.parse(ts);
  return Number.isFinite(epoch) ? epoch : Number.NaN;
}

export function reapStaleProcessingTasks(
  db: StudioDb,
  maxAgeMs = 10 * 60 * 1000
): AgentTask[] {
  const rows = db
    .prepare("SELECT * FROM agent_tasks WHERE status = 'processing'")
    .all() as unknown as AgentTaskRow[];
  const nowMs = Date.now();
  const now = new Date(nowMs).toISOString();
  const recovered: AgentTask[] = [];

  for (const row of rows) {
    const task = mapTaskRow(row);
    const lastStageTs =
      task.stage_log.length > 0
        ? task.stage_log[task.stage_log.length - 1]?.ts
        : undefined;
    const candidates = [
      parseValidEpoch(lastStageTs),
      parseValidEpoch(task.started_at),
      parseValidEpoch(task.created_at),
    ].filter((value) => Number.isFinite(value));
    if (candidates.length === 0) continue;

    const lastActivityMs = Math.max(...candidates);
    if (nowMs - lastActivityMs > maxAgeMs) {
      const nextStageLog = appendStageLog(task.stage_log, {
        stage: "watchdog",
        status: "failed",
        note: "Task exceeded inactivity threshold and was auto-failed.",
        ts: now,
      });
      db.prepare(
        `UPDATE agent_tasks SET
          status = 'failed',
          error_message = ?,
          progress_message = ?,
          stage_log_json = ?,
          completed_at = ?
        WHERE id = ? AND status = 'processing'`
      ).run(
        "Timed out without worker progress (auto-recovered by stale watchdog).",
        "Auto-recovered after inactivity timeout.",
        JSON.stringify(nextStageLog),
        now,
        task.id
      );
      const updated = getTask(db, task.id);
      if (updated) recovered.push(updated);
    }
  }

  return recovered;
}

export function cancelAllQueuedTasks(
  db: StudioDb,
  shopId?: string | null
): number {
  const now = nowIso();
  const result = shopId
    ? db
        .prepare(
          `UPDATE agent_tasks
           SET status = 'cancelled', completed_at = ?, progress_message = 'Cancelled.'
           WHERE status = 'queued' AND shop_id = ?`
        )
        .run(now, shopId)
    : db
        .prepare(
          `UPDATE agent_tasks
           SET status = 'cancelled', completed_at = ?, progress_message = 'Cancelled.'
           WHERE status = 'queued'`
        )
        .run(now);
  return Number(result.changes);
}

export function clearTaskHistory(
  db: StudioDb,
  shopId?: string | null
): number {
  const result = shopId
    ? db
        .prepare(
          `DELETE FROM agent_tasks
           WHERE shop_id = ? AND status IN ('completed', 'failed', 'cancelled')`
        )
        .run(shopId)
    : db
        .prepare(
          `DELETE FROM agent_tasks
           WHERE status IN ('completed', 'failed', 'cancelled')`
        )
        .run();
  return Number(result.changes);
}

export function retryTask(db: StudioDb, taskId: string): AgentTask {
  const existing = getTask(db, taskId);
  if (!existing) throw new NotFoundError("Task");
  const [created] = enqueueTasks(db, [
    {
      shopId: existing.shop_id,
      productId: existing.product_id,
      kind: existing.kind,
      payload: existing.payload,
      progressMessage: "Retried task.",
    },
  ]);
  return created!;
}
