import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  appendTaskStageEvent,
  claimTask,
  closeStudioDb,
  createShop,
  enqueueTasks,
  getTask,
  isTaskCancelled,
  openStudioDb,
  reapStaleProcessingTasks,
  updateTask,
  type StudioDb,
} from "@open-etsy-studio/core";

describe("task queue cancel guard, stage log, and stale watchdog", () => {
  let tmpDir: string;
  let db: StudioDb;
  let shopId: string;

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "oes-task-queue-"));
    db = openStudioDb(path.join(tmpDir, "studio.db"));
    shopId = createShop(db, { shop_name: "Test Shop" }).id;
  });

  afterEach(() => {
    closeStudioDb(db);
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it("blocks worker updates from overwriting a cancelled task unless allowOverwriteCancelled is true", () => {
    const [task] = enqueueTasks(db, [{ shopId, kind: "copywriting.create" }]);
    claimTask(db, task!.id);

    const cancelled = updateTask(db, task!.id, {
      status: "cancelled",
      progressPercent: 25,
      progressMessage: "Cancelled by user.",
    });
    expect(cancelled.status).toBe("cancelled");
    expect(cancelled.progress_percent).toBe(25);
    expect(isTaskCancelled(db, task!.id)).toBe(true);

    const afterProcessingAttempt = updateTask(db, task!.id, {
      status: "processing",
      progressPercent: 55,
      result: { draft: "stale" },
    });
    expect(afterProcessingAttempt.status).toBe("cancelled");
    expect(afterProcessingAttempt.progress_percent).toBe(25);
    expect(afterProcessingAttempt.result).toBeNull();
    expect(afterProcessingAttempt.stage_log.at(-1)).toMatchObject({
      stage: "cancel-guard",
      status: "info",
      note: "Ignored worker update after user cancellation.",
    });

    const afterCompletedAttempt = updateTask(db, task!.id, {
      status: "completed",
      progressPercent: 100,
      result: { draft: "done" },
    });
    expect(afterCompletedAttempt.status).toBe("cancelled");
    expect(afterCompletedAttempt.progress_percent).toBe(25);
    expect(afterCompletedAttempt.result).toBeNull();
    expect(afterCompletedAttempt.stage_log.at(-1)?.stage).toBe("cancel-guard");

    const overwritten = updateTask(db, task!.id, {
      status: "completed",
      progressPercent: 100,
      result: { draft: "forced" },
      allowOverwriteCancelled: true,
      stageEvent: {
        stage: "force-complete",
        status: "warn",
        note: "Explicit override.",
      },
    });
    expect(overwritten.status).toBe("completed");
    expect(overwritten.progress_percent).toBe(100);
    expect(overwritten.result).toEqual({ draft: "forced" });
    expect(isTaskCancelled(db, task!.id)).toBe(false);
    expect(overwritten.stage_log.at(-1)?.stage).toBe("force-complete");
  });

  it("appends and persists structured stage_log events and caps at 60", () => {
    const [task] = enqueueTasks(db, [{ shopId, kind: "scene.generate" }]);
    const claimed = claimTask(db, task!.id);
    expect(claimed.stage_log).toHaveLength(1);
    expect(claimed.stage_log[0]).toMatchObject({
      stage: "claim",
      status: "done",
      note: "Task claimed by worker.",
    });

    const updated = updateTask(db, task!.id, {
      progressPercent: 40,
      stageEvent: {
        stage: "contact-sheet",
        status: "done",
        note: "Built contact sheet.",
        metrics: { tiles: 24, cached: false },
      },
    });
    expect(updated.stage_log).toHaveLength(2);
    expect(updated.stage_log[1]?.metrics).toEqual({ tiles: 24, cached: false });

    for (let i = 0; i < 65; i++) {
      appendTaskStageEvent(db, task!.id, {
        stage: `step-${i}`,
        status: "info",
        note: `Event ${i}`,
      });
    }

    const reloaded = getTask(db, task!.id)!;
    expect(reloaded.stage_log).toHaveLength(60);
    expect(reloaded.stage_log[0]?.stage).toBe("step-5");
    expect(reloaded.stage_log.at(-1)?.stage).toBe("step-64");
  });

  it("reports isTaskCancelled accurately for missing, queued, processing, and cancelled tasks", () => {
    expect(isTaskCancelled(db, "task_does_not_exist")).toBe(false);

    const [task] = enqueueTasks(db, [{ shopId, kind: "listing.audit" }]);
    expect(isTaskCancelled(db, task!.id)).toBe(false);

    claimTask(db, task!.id);
    expect(isTaskCancelled(db, task!.id)).toBe(false);

    updateTask(db, task!.id, { status: "cancelled" });
    expect(isTaskCancelled(db, task!.id)).toBe(true);
  });

  it("recovers stale processing tasks and ignores fresh ones", () => {
    const [staleTask, activeStageTask, freshTask, queuedTask] = enqueueTasks(db, [
      { shopId, kind: "copywriting.create" },
      { shopId, kind: "scene.generate" },
      { shopId, kind: "copywriting.tweak" },
      { shopId, kind: "scene.prompts" },
    ]);

    claimTask(db, staleTask!.id);
    claimTask(db, activeStageTask!.id);
    claimTask(db, freshTask!.id);

    const oldIso = new Date(Date.now() - 20 * 60 * 1000).toISOString();
    const recentIso = new Date(Date.now() - 60 * 1000).toISOString();

    // Make staleTask completely old (started_at, created_at, and stage_log ts)
    db.prepare(
      "UPDATE agent_tasks SET created_at = ?, started_at = ?, stage_log_json = ? WHERE id = ?"
    ).run(
      oldIso,
      oldIso,
      JSON.stringify([{ stage: "claim", status: "done", note: "old", ts: oldIso }]),
      staleTask!.id
    );

    // Make activeStageTask have old created_at/started_at, but a recent stage_log event
    db.prepare(
      "UPDATE agent_tasks SET created_at = ?, started_at = ?, stage_log_json = ? WHERE id = ?"
    ).run(
      oldIso,
      oldIso,
      JSON.stringify([{ stage: "progress", status: "started", note: "working", ts: recentIso }]),
      activeStageTask!.id
    );

    const recovered = reapStaleProcessingTasks(db, 10 * 60 * 1000);
    expect(recovered.map((t) => t.id)).toEqual([staleTask!.id]);

    const staleAfter = getTask(db, staleTask!.id)!;
    expect(staleAfter.status).toBe("failed");
    expect(staleAfter.error_message).toBe(
      "Timed out without worker progress (auto-recovered by stale watchdog)."
    );
    expect(staleAfter.progress_message).toBe("Auto-recovered after inactivity timeout.");
    expect(staleAfter.stage_log.at(-1)).toMatchObject({
      stage: "watchdog",
      status: "failed",
      note: "Task exceeded inactivity threshold and was auto-failed.",
    });

    expect(getTask(db, activeStageTask!.id)?.status).toBe("processing");
    expect(getTask(db, freshTask!.id)?.status).toBe("processing");
    expect(getTask(db, queuedTask!.id)?.status).toBe("queued");
  });
});
