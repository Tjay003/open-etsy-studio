import type { StudioDb } from "../db/client.js";
import { withTransaction } from "../db/client.js";
import { newId, nowIso, safeJsonParse, type AgentTaskRow } from "../db/schema.js";
import type { TaskKind, TaskStatus } from "../domain/etsy-rules.js";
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

export interface UpdateTaskInput {
  status?: TaskStatus;
  progressPercent?: number;
  progressMessage?: string;
  result?: Record<string, unknown> | null;
  errorMessage?: string | null;
}

function mapTaskRow(row: AgentTaskRow): AgentTask {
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
    db.prepare(
      `UPDATE agent_tasks
       SET status = 'processing',
           progress_percent = MAX(progress_percent, 5),
           progress_message = CASE WHEN progress_message = 'Queued for connected agent.' OR progress_message = '' THEN 'Claimed by agent.' ELSE progress_message END,
           started_at = COALESCE(started_at, ?)
       WHERE id = ? AND status = 'queued'`
    ).run(now, taskId);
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

  const now = nowIso();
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
      started_at = ?,
      completed_at = ?
    WHERE id = ?`
  ).run(
    nextStatus,
    nextPercent,
    nextMessage,
    nextResult === null ? null : JSON.stringify(nextResult),
    nextError,
    startedAt,
    completedAt,
    taskId
  );

  return getTask(db, taskId)!;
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
