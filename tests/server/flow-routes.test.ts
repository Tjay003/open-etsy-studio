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
  savePromptPack,
  updateTask,
  type AgentTask,
} from "@open-etsy-studio/core";
import {
  createStudioApp,
  StudioSseBus,
  type StudioAppContext,
} from "@open-etsy-studio/server";

const requireFromCore = createRequire(
  new URL("../../packages/core/package.json", import.meta.url)
);
const sharp = requireFromCore("sharp") as typeof import("sharp");

async function makeJpeg(color = { r: 180, g: 120, b: 90 }): Promise<Buffer> {
  return sharp({
    create: { width: 64, height: 64, channels: 3, background: color },
  })
    .jpeg({ quality: 85 })
    .toBuffer();
}

describe("@open-etsy-studio/server flow & task routes", () => {
  let tempRoot: string;
  let dataDir: string;
  let webDistDir: string;
  let ctx: StudioAppContext;
  let sseBus: StudioSseBus;
  let shopId = "";
  let productId = "";

  beforeAll(async () => {
    tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), "oes-flow-routes-"));
    dataDir = path.join(tempRoot, "data");
    webDistDir = path.join(tempRoot, "web-dist");
    fs.mkdirSync(webDistDir, { recursive: true });
    fs.writeFileSync(
      path.join(webDistDir, "index.html"),
      "<!doctype html><html><body>ok</body></html>",
      "utf8"
    );

    sseBus = new StudioSseBus();
    ctx = createStudioApp({
      dataDir,
      webDistDir,
      port: 4398,
      internalToken: "test-flow-token-1234567890",
      sseBus,
      version: "0.1.0-test",
    });

    const shop = createShop(ctx.db, {
      shop_name: "Flow Test Shop",
      scene_design_theme: "Soft morning linen flatlay",
      setActive: true,
    });
    shopId = shop.id;

    const imgBuf = await makeJpeg();
    const detail = await createProduct(ctx.db, {
      shopId,
      title: "Ceramic Pour-Over Dripper",
      notes: "Matte speckled ceramic",
      images: [
        { role: "main", sort_index: 0, buffer: imgBuf },
      ],
      assetStore: ctx.assetStore,
    });
    productId = detail.product.id;
  });

  afterAll(() => {
    ctx?.close();
    sseBus?.close();
    if (tempRoot && fs.existsSync(tempRoot)) {
      fs.rmSync(tempRoot, { recursive: true, force: true });
    }
  });

  it("GET /api/products/:productId/flow-manifest returns manifest and supports ?slots=", async () => {
    const res = await ctx.app.request(`/api/products/${productId}/flow-manifest`);
    expect(res.status).toBe(200);
    const manifest = (await res.json()) as {
      productId: string;
      refFiles: Array<{ name: string; role: string; absPath: string }>;
      allInOnePrompt: string;
      missingSlotIds: string[];
      targetSlotIds: string[];
    };

    expect(manifest.productId).toBe(productId);
    expect(Array.isArray(manifest.refFiles)).toBe(true);
    expect(manifest.refFiles.length).toBeGreaterThan(0);
    expect(typeof manifest.allInOnePrompt).toBe("string");
    expect(manifest.allInOnePrompt.length).toBeGreaterThan(0);
    expect(Array.isArray(manifest.missingSlotIds)).toBe(true);
    expect(manifest.missingSlotIds.length).toBeGreaterThan(0);

    const firstSlot = manifest.missingSlotIds[0]!;
    const filteredRes = await ctx.app.request(
      `/api/products/${productId}/flow-manifest?slots=${encodeURIComponent(` ${firstSlot} , `)}`
    );
    expect(filteredRes.status).toBe(200);
    const filtered = (await filteredRes.json()) as {
      targetSlotIds: string[];
    };
    expect(filtered.targetSlotIds).toEqual([firstSlot]);

    const notFoundRes = await ctx.app.request("/api/products/does-not-exist/flow-manifest");
    expect(notFoundRes.status).toBe(404);
  });

  it("GET /api/flow/status returns valid status shape", async () => {
    const res = await ctx.app.request("/api/flow/status");
    expect(res.status).toBe(200);
    const status = (await res.json()) as {
      browserFound: boolean;
      profileDir: string;
      profileInitialized: boolean;
      loginInProgress: boolean;
      activeTaskIds: string[];
    };

    expect(typeof status.browserFound).toBe("boolean");
    expect(typeof status.profileDir).toBe("string");
    expect(status.profileDir.length).toBeGreaterThan(0);
    expect(typeof status.profileInitialized).toBe("boolean");
    expect(typeof status.loginInProgress).toBe("boolean");
    expect(Array.isArray(status.activeTaskIds)).toBe(true);
  });

  it("GET /api/tasks/:taskId returns the task and 404 for unknown ID", async () => {
    const [queued] = enqueueTasks(ctx.db, [
      {
        shopId,
        productId,
        kind: "copywriting.create",
      },
    ]);
    expect(queued).toBeDefined();

    const okRes = await ctx.app.request(`/api/tasks/${queued!.id}`);
    expect(okRes.status).toBe(200);
    const body = (await okRes.json()) as { task: AgentTask };
    expect(body.task.id).toBe(queued!.id);
    expect(body.task.status).toBe("queued");

    const missRes = await ctx.app.request("/api/tasks/nonexistent-task-id");
    expect(missRes.status).toBe(404);
  });

  it("POST /api/tasks/:taskId/cancel logs cancelled stageEvent and blocks overwrite to completed", async () => {
    const [queued] = enqueueTasks(ctx.db, [
      {
        shopId,
        productId,
        kind: "scene.flow",
        payload: { engine: "google_flow" },
      },
    ]);
    expect(queued).toBeDefined();

    const cancelRes = await ctx.app.request(`/api/tasks/${queued!.id}/cancel`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
    });
    expect(cancelRes.status).toBe(200);
    const cancelBody = (await cancelRes.json()) as { task: AgentTask };
    expect(cancelBody.task.status).toBe("cancelled");
    expect(
      cancelBody.task.stage_log.some(
        (evt) => evt.stage === "cancelled" && evt.status === "warn"
      )
    ).toBe(true);

    // Subsequent updateTask must not overwrite cancelled back to completed.
    const afterUpdate = updateTask(ctx.db, queued!.id, {
      status: "completed",
      progressPercent: 100,
      progressMessage: "Late worker finish",
    });
    expect(afterUpdate.status).toBe("cancelled");

    const persisted = getTask(ctx.db, queued!.id);
    expect(persisted?.status).toBe("cancelled");
  });

  it("POST /api/flow/browser saves preference and switches profileDir", async () => {
    const braveRes = await ctx.app.request("/api/flow/browser", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ browser: "brave" }),
    });
    expect(braveRes.status).toBe(200);
    const braveBody = (await braveRes.json()) as {
      browserPreference: string;
      availableBrowsers: Array<{ id: string; installed: boolean }>;
      profileDir: string;
    };
    expect(braveBody.browserPreference).toBe("brave");
    expect(Array.isArray(braveBody.availableBrowsers)).toBe(true);

    const statusRes = await ctx.app.request("/api/flow/status");
    expect(statusRes.status).toBe(200);
    const statusBody = (await statusRes.json()) as { browserPreference: string; profileDir: string };
    expect(statusBody.browserPreference).toBe("brave");

    const chromeRes = await ctx.app.request("/api/flow/browser", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ browser: "chrome" }),
    });
    expect(chromeRes.status).toBe(200);
    const chromeBody = (await chromeRes.json()) as { browserPreference: string; profileDir: string };
    expect(chromeBody.browserPreference).toBe("chrome");
    expect(chromeBody.profileDir.toLowerCase()).toContain("flow-chrome-profile");

    const autoRes = await ctx.app.request("/api/flow/browser", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ browser: "auto" }),
    });
    expect(autoRes.status).toBe(200);
  });

  it("GET /api/flow/status reports signedIn accurately based on Cookies + oes-flow-auth.json", async () => {
    const res1 = await ctx.app.request("/api/flow/status");
    const status1 = (await res1.json()) as { profileDir: string; signedIn: boolean };
    expect(status1.signedIn).toBe(false);

    // Folder exists without verified auth state -> must still be false
    fs.mkdirSync(path.join(status1.profileDir, "Default", "Network"), { recursive: true });
    fs.writeFileSync(path.join(status1.profileDir, "Default", "Network", "Cookies"), "dummy");
    const res2 = await ctx.app.request("/api/flow/status");
    const status2 = (await res2.json()) as { signedIn: boolean; cookiesFound: boolean };
    expect(status2.cookiesFound).toBe(true);
    expect(status2.signedIn).toBe(false);

    // Verified auth state + Cookies -> true
    fs.writeFileSync(
      path.join(status1.profileDir, "oes-flow-auth.json"),
      JSON.stringify({ verified: true, reason: null, checkedAt: new Date().toISOString() })
    );
    const res3 = await ctx.app.request("/api/flow/status");
    const status3 = (await res3.json()) as { signedIn: boolean };
    expect(status3.signedIn).toBe(true);

    // Cleanup synthetic auth file
    fs.rmSync(status1.profileDir, { recursive: true, force: true });
  });

  it("buildFlowManifest picks up to 8 clean refs, prioritizes promptPack picks, skips sizing images, and includes analysis", async () => {
    const imgs = [];
    for (let i = 0; i < 10; i++) {
      imgs.push({
        role: i === 0 ? ("main" as const) : ("extra" as const),
        sort_index: i,
        buffer: await makeJpeg({ r: 100 + i * 10, g: 120, b: 140 }),
      });
    }
    const created = await createProduct(ctx.db, {
      shopId,
      title: "Multi-Angle Walnut Side Table",
      notes: "Solid walnut, brass accents",
      images: imgs,
      assetStore: ctx.assetStore,
    });
    const multiProdId = created.product.id;
    const sizingImgId = created.images[2]!.id;
    const pickedAngleId = created.images[7]!.id;

    // Mark image #2 as a sizing chart so it should be skipped when clean angles exist
    ctx.db
      .prepare("UPDATE products SET sizing_image_ids_json = ? WHERE id = ?")
      .run(JSON.stringify([sizingImgId]), multiProdId);

    savePromptPack(ctx.db, {
      productId: multiProdId,
      mode: "google_flow",
      prompts: {
        analysis: {
          productType: "Solid walnut side table with matte brass legs",
          scaleAndSetting: "Beside a linen sofa in a Nordic living room",
          rationale: "Shows clean front and 3/4 angles without sizing overlays.",
        },
        prompts: [
          {
            id: "scene-2",
            label: "Hero Lifestyle Shot",
            prompt: "Place the walnut side table beside a linen sofa.",
            referenceImageId: pickedAngleId,
          },
          {
            id: "scene-3",
            label: "45° 3/4 View",
            prompt: "Photograph the table from a 45-degree angle.",
            tileNumber: 6,
          },
        ],
      },
    });

    const res = await ctx.app.request(`/api/products/${multiProdId}/flow-manifest`);
    expect(res.status).toBe(200);
    const manifest = (await res.json()) as {
      refFiles: Array<{ name: string; role: string; absPath: string }>;
      allInOnePrompt: string;
    };

    expect(manifest.refFiles.length).toBe(8);
    expect(manifest.refFiles[0]!.name).toMatch(/^00-reference-main\./);
    expect(manifest.refFiles[1]!.name).toMatch(/^01-reference-angle\./);
    expect(manifest.refFiles[7]!.name).toMatch(/^07-reference-angle\./);

    const pickedPath = ctx.assetStore.resolvePath(created.images[7]!.local_path!);
    const sizingPath = ctx.assetStore.resolvePath(created.images[2]!.local_path!);
    const tile6Path = ctx.assetStore.resolvePath(created.images[5]!.local_path!);
    const paths = manifest.refFiles.map((r) => r.absPath);
    expect(paths).toContain(pickedPath);
    expect(paths).toContain(tile6Path);
    expect(paths).not.toContain(sizingPath);
    expect(manifest.allInOnePrompt).toContain("Solid walnut side table with matte brass legs");
    expect(manifest.allInOnePrompt).toContain("Beside a linen sofa in a Nordic living room");
  });
});
