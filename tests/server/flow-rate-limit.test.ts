import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  createProduct,
  createShop,
  enqueueTasks,
  getTask,
  updateTask,
  type AgentTask,
} from "@open-etsy-studio/core";
import {
  createCliWorkerService,
  createStudioApp,
  StudioSseBus,
  type StudioAppContext,
  type StudioSseEvent,
} from "@open-etsy-studio/server";
import { createFlowService } from "../../packages/server/src/flow-service.js";
import {
  classifyFlowHttpResponse,
  formatFlowRateLimitError,
  matchFlowRateLimitText,
} from "../../scripts/flow-rate-limit.mjs";

const requireFromCore = createRequire(
  new URL("../../packages/core/package.json", import.meta.url)
);
const sharp = requireFromCore("sharp") as typeof import("sharp");

async function makeJpeg(color = { r: 160, g: 120, b: 95 }): Promise<Buffer> {
  return sharp({
    create: { width: 64, height: 64, channels: 3, background: color },
  })
    .jpeg({ quality: 85 })
    .toBuffer();
}

async function waitForCondition(
  predicate: () => boolean,
  timeoutMs = 5000,
  intervalMs = 40
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (predicate()) return;
    await new Promise((r) => setTimeout(r, intervalMs));
  }
  throw new Error(`Timed out after ${timeoutMs}ms waiting for condition.`);
}

describe("flow-rate-limit helper", () => {
  it("matches genuine Google Flow rate, quota, and credit limit messages", () => {
    const positives = [
      "You've reached your daily generation limit. Try again tomorrow.",
      "Rate limit exceeded. Please wait before sending more requests.",
      "HTTP 429 Too Many Requests",
      '{"error":{"status":"RESOURCE_EXHAUSTED","message":"Quota exceeded"}}',
      "You are out of credits for this month.",
      "Insufficient credits remaining to generate images.",
      "Service is temporarily unavailable due to high demand. Try again later.",
      "Can't generate more images right now.",
      "PUBLIC_ERROR_USER_RATE_LIMITED",
      "You requested 5 images, but your default model (Nano Banana 3) has 0 images left in its 24-hour window (resets in about 13 minutes). You can wait for the reset, upgrade to raise the limit, or switch to another model below.",
      "Nano Banana 3 has 0 images left in its 24-hour window (resets in about 12 minutes), so I can't generate the 5 images with it right now. You can wait for the reset, upgrade to raise the limit, or switch to another model below.",
    ];
    for (const msg of positives) {
      const res = matchFlowRateLimitText(msg);
      expect(res.matched, `Expected match for: ${msg}`).toBe(true);
      expect(typeof res.snippet).toBe("string");
      expect((res.snippet ?? "").length).toBeGreaterThan(0);
    }
  });

  it("does not false-positive on normal product titles, prompts, or Flow chrome", () => {
    const negatives = [
      "Limited Edition Leather Credit Card Holder",
      "Daily Planner Journal with Linen Cover",
      "New project",
      "Reuse prompt",
      "Minimalist walnut TV stand in Scandinavian living room daylight",
      "Set of 4 ceramic coffee mugs with generous capacity",
      "",
    ];
    for (const msg of negatives) {
      const res = matchFlowRateLimitText(msg);
      expect(res.matched, `Unexpected match for: ${msg}`).toBe(false);
    }
  });

  it("classifies HTTP responses strictly for Flow hosts and non-static resources", () => {
    expect(
      classifyFlowHttpResponse({
        url: "https://aisandbox-pa.googleapis.com/v1/projects/abc/flow:generate",
        status: 429,
        contentType: "application/json",
        bodyText: "",
      })
    ).toMatchObject({ rateLimited: true, code: "HTTP_429" });

    expect(
      classifyFlowHttpResponse({
        url: "https://flow.google.com/api/generate",
        status: 403,
        contentType: "application/json",
        bodyText: JSON.stringify({ error: { status: "RESOURCE_EXHAUSTED" } }),
      })
    ).toMatchObject({ rateLimited: true, code: "HTTP_403" });

    // Non-limit 200 OK
    expect(
      classifyFlowHttpResponse({
        url: "https://flow.google.com/api/generate",
        status: 200,
        contentType: "application/json",
        bodyText: '{"error":"rate limit"}',
      }).rateLimited
    ).toBe(false);

    // Static asset ignored
    expect(
      classifyFlowHttpResponse({
        url: "https://flow.google.com/assets/app.js",
        status: 429,
        contentType: "application/javascript",
        bodyText: "",
      }).rateLimited
    ).toBe(false);

    // Unrelated host ignored
    expect(
      classifyFlowHttpResponse({
        url: "https://example.com/api",
        status: 429,
        contentType: "application/json",
        bodyText: "too many requests",
      }).rateLimited
    ).toBe(false);
  });

  it("formats clear user-facing messages for 0 and partial scene imports", () => {
    const none = formatFlowRateLimitError("HTTP 429 (Too Many Requests)");
    expect(none).toContain("stopped");
    expect(none).toContain("SEO copy");
    expect(none).toContain("$0 I2I Prompt Pack");
    expect(none).toContain("HTTP 429");

    const partial = formatFlowRateLimitError("Daily limit reached", {
      importedCount: 2,
      expectedCount: 5,
    });
    expect(partial).toContain("2/5 scene(s)");
    expect(partial).toContain("stopped");
    expect(partial).toContain("Daily limit reached");
  });
});

describe("@open-etsy-studio/server Google Flow rate-limit handling", () => {
  let tempRoot: string;
  let dataDir: string;
  let webDistDir: string;
  let stubRunnerPath: string;
  let sseBus: StudioSseBus;
  let ctx: StudioAppContext;
  let shopId = "";
  let productIdA = "";
  let productIdB = "";
  const seenEvents: StudioSseEvent[] = [];

  beforeAll(async () => {
    tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), "oes-flow-rl-"));
    dataDir = path.join(tempRoot, "data");
    webDistDir = path.join(tempRoot, "web-dist");
    fs.mkdirSync(webDistDir, { recursive: true });
    fs.writeFileSync(
      path.join(webDistDir, "index.html"),
      "<!doctype html><html><body>ok</body></html>",
      "utf8"
    );

    stubRunnerPath = path.join(tempRoot, "stub-flow-runner.mjs");
    fs.writeFileSync(
      stubRunnerPath,
      `
const args = process.argv.slice(2);
const getArg = (name) => {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : null;
};
const products = (getArg("--products") || "").split(",").filter(Boolean);
const taskMap = JSON.parse(getArg("--task-map") || "{}");
const first = products[0] || "prod-1";
const reason = "You have reached your daily generation limit.";
console.log(\`[flow-runner] [\${first}] RATE_LIMITED: \${reason}\`);
const error = \`Google Flow hit a rate or quota limit and was stopped. Your SEO copy and $0 I2I Prompt Pack are still saved. (\${reason})\`;
const results = products.map((productId) => ({
  productId,
  taskId: taskMap[productId] || null,
  projectUrl: null,
  capturedCount: 0,
  expectedCount: 5,
  importedCount: 0,
  allCleanVerified: false,
  missingSlots: ["scene-1", "scene-2"],
  durationSec: 1,
  status: "rate_limited",
  rateLimited: true,
  rateLimitReason: reason,
  error,
}));
console.log("FLOW_RESULT_JSON:" + JSON.stringify({ ok: false, status: "rate_limited", rateLimitReason: reason, error, results }));
`,
      "utf8"
    );

    sseBus = new StudioSseBus();
    sseBus.subscribe((ev) => seenEvents.push(ev));

    ctx = createStudioApp({
      dataDir,
      webDistDir,
      port: 4397,
      internalToken: "test-rl-token-1234567890",
      sseBus,
      version: "0.1.0-test",
      flowRunnerScriptPath: stubRunnerPath,
    });

    const shop = createShop(ctx.db, {
      shop_name: "Rate Limit Test Shop",
      scene_design_theme: "Clean daylight studio",
      setActive: true,
    });
    shopId = shop.id;

    const buf = await makeJpeg();
    const pA = await createProduct(ctx.db, {
      shopId,
      title: "Oak Entryway Bench",
      images: [{ role: "main", sort_index: 0, buffer: buf }],
      assetStore: ctx.assetStore,
    });
    const pB = await createProduct(ctx.db, {
      shopId,
      title: "Fluted Nightstand",
      images: [{ role: "main", sort_index: 0, buffer: buf }],
      assetStore: ctx.assetStore,
    });
    productIdA = pA.product.id;
    productIdB = pB.product.id;
  });

  afterAll(() => {
    ctx?.close();
    sseBus?.close();
    if (tempRoot && fs.existsSync(tempRoot)) {
      fs.rmSync(tempRoot, { recursive: true, force: true });
    }
  });

  it("stops the batch on rate_limited, sets flow.status SSE + /api/flow/status, and clears via /api/flow/clear-limit", async () => {
    seenEvents.length = 0;
    const runRes = await ctx.app.request("/api/flow/run", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ productIds: [productIdA, productIdB], shopId }),
    });
    expect(runRes.status).toBe(202);
    const runBody = (await runRes.json()) as { tasks: AgentTask[] };
    expect(runBody.tasks.length).toBe(2);
    const [taskA, taskB] = runBody.tasks;

    await waitForCondition(() => {
      const a = getTask(ctx.db, taskA!.id);
      const b = getTask(ctx.db, taskB!.id);
      return a?.status === "failed" && b?.status === "failed";
    });

    for (const tid of [taskA!.id, taskB!.id]) {
      const finalTask = getTask(ctx.db, tid);
      expect(finalTask?.status).toBe("failed");
      expect(finalTask?.error_message).toContain("rate or quota limit");
      expect(
        finalTask?.stage_log.some((e) => e.stage === "flow.rate_limit" && e.status === "failed")
      ).toBe(true);
    }

    const statusRes = await ctx.app.request("/api/flow/status");
    expect(statusRes.status).toBe(200);
    const statusBody = (await statusRes.json()) as {
      rateLimited: boolean;
      rateLimitMessage: string | null;
      rateLimitedAt: string | null;
    };
    expect(statusBody.rateLimited).toBe(true);
    expect(statusBody.rateLimitMessage).toContain("rate or quota limit");
    expect(statusBody.rateLimitedAt).toBeTruthy();

    expect(
      seenEvents.some(
        (ev) => ev.type === "flow.status" && ev.payload?.rateLimited === true
      )
    ).toBe(true);

    const clearRes = await ctx.app.request("/api/flow/clear-limit", {
      method: "POST",
    });
    expect(clearRes.status).toBe(200);
    const clearBody = (await clearRes.json()) as {
      ok: boolean;
      rateLimited: boolean;
      rateLimitMessage: string | null;
      rateLimitedAt: string | null;
    };
    expect(clearBody.ok).toBe(true);
    expect(clearBody.rateLimited).toBe(false);
    expect(clearBody.rateLimitMessage).toBeNull();
    expect(clearBody.rateLimitedAt).toBeNull();
  });

  it("does not overwrite a rate-limited failed task back to processing when Phase A finishes", async () => {
    const flowService = createFlowService({
      db: ctx.db,
      assetStore: ctx.assetStore,
      dataDir,
      sseBus,
      repoRoot: tempRoot,
      runnerScriptPath: stubRunnerPath,
    });

    const [task] = enqueueTasks(ctx.db, [
      {
        shopId,
        productId: productIdA,
        kind: "scene.flow",
        payload: { engine: "google_flow", includeCopywriting: true },
      },
    ]);
    expect(task).toBeDefined();

    const worker = createCliWorkerService({
      db: ctx.db,
      assetStore: ctx.assetStore,
      dataDir,
      sseBus,
      flowService,
      executor: async () => {
        // Simulate Flow pre-warm failing with rate limit while Phase A is running.
        updateTask(ctx.db, task!.id, {
          status: "failed",
          progressMessage: "Google Flow rate limit reached — Flow stopped.",
          errorMessage: "Google Flow hit a rate or quota limit and was stopped.",
          stageEvent: {
            stage: "flow.rate_limit",
            status: "failed",
            note: "Rate limit hit during warmup.",
          },
        });
        return {
          code: 0,
          stderr: "",
          stdout: JSON.stringify({
            listing: {
              title: "Oak Entryway Bench with Slatted Shelf, Solid Wood Hallway Seat",
              description:
                "Solid oak entryway bench with slatted lower shelf for everyday shoes.\n\n- Material: Solid oak\n- Assembly: Tool-light",
              category: "Home & Living > Furniture > Entryway Furniture > Benches",
              tags: [
                "oak entryway bench",
                "wood hallway seat",
                "entryway storage",
                "minimalist bench",
                "slatted shoe bench",
                "nordic home bench",
                "apartment entryway",
                "solid wood bench",
                "modern foyer seat",
                "scandinavian bench",
                "small space bench",
                "natural oak seat",
                "mudroom bench",
              ],
            },
            scenePrompts: {
              analysis: { productType: "bench", scaleAndSetting: "entryway", rationale: "Clean shot" },
              flowTileNumber: 1,
              prompts: [
                {
                  id: "scene-2",
                  label: "Hero Lifestyle Shot",
                  tileNumber: 1,
                  prompt: "Place the oak entryway bench in a bright Nordic hallway.",
                },
              ],
            },
          }),
        };
      },
    });

    await worker.runTasks([task!], "http://127.0.0.1:4397");

    const after = getTask(ctx.db, task!.id);
    expect(after?.status).toBe("failed");
    expect(after?.stage_log.some((e) => e.stage === "copy" && e.status === "done")).toBe(true);
    expect(after?.stage_log.some((e) => e.stage === "flow.rate_limit")).toBe(true);

    worker.close();
    flowService.close();
  });
});
