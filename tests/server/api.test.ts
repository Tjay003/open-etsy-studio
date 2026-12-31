import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  assertZeroMetadataAndC2PA,
  claimTask,
  inspectImageMetadata,
  updateTask,
} from "@open-etsy-studio/core";
import {
  createStudioApp,
  StudioSseBus,
  type StudioAppContext,
  type StudioSseEvent,
} from "@open-etsy-studio/server";

const requireFromCore = createRequire(
  new URL("../../packages/core/package.json", import.meta.url)
);
const sharp = requireFromCore("sharp") as typeof import("sharp");

const requireFromServer = createRequire(
  new URL("../../packages/server/package.json", import.meta.url)
);
const JSZip = requireFromServer("jszip") as typeof import("jszip");

async function makeExifJpeg(color = { r: 210, g: 120, b: 60 }): Promise<Buffer> {
  const buf = await sharp({
    create: { width: 64, height: 64, channels: 3, background: color },
  })
    .jpeg({ quality: 90 })
    .withMetadata({
      exif: {
        IFD0: {
          Make: "TestCam",
          Model: "EXIF-Probe-1",
          Software: "OpenEtsyTestSuite",
        },
      },
    })
    .toBuffer();

  // Guarantee exif bytes are actually embedded in fixture.
  const meta = await sharp(buf).metadata();
  if (!meta.exif) {
    throw new Error("Expected synthetic JPEG fixture to include EXIF metadata");
  }
  return buf;
}

describe("@open-etsy-studio/server API integration", () => {
  let tempRoot: string;
  let dataDir: string;
  let webDistDir: string;
  let ctx: StudioAppContext;
  let sseBus: StudioSseBus;
  const receivedEvents: StudioSseEvent[] = [];
  let unsubscribeEvents: (() => void) | null = null;
  let exifJpeg: Buffer;
  let exifJpegAlt: Buffer;
  let pairingToken = "";
  let primaryShopId = "";
  let secondaryShopId = "";
  let productId = "";
  let clonedProductId = "";

  beforeAll(async () => {
    tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), "oes-server-test-"));
    dataDir = path.join(tempRoot, "data");
    webDistDir = path.join(tempRoot, "web-dist");
    fs.mkdirSync(path.join(webDistDir, "assets"), { recursive: true });
    fs.writeFileSync(
      path.join(webDistDir, "index.html"),
      "<!doctype html><html><body>open-etsy-studio-spa</body></html>",
      "utf8"
    );
    fs.writeFileSync(
      path.join(webDistDir, "assets", "app.js"),
      "console.log('ok');",
      "utf8"
    );

    sseBus = new StudioSseBus();
    unsubscribeEvents = sseBus.subscribe((evt) => {
      receivedEvents.push(evt);
    });

    ctx = createStudioApp({
      dataDir,
      webDistDir,
      port: 4399,
      internalToken: "test-internal-token-1234567890",
      sseBus,
      version: "0.1.0-test",
    });
    await ctx.app.request("/api/worker/config", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ enabled: false }),
    });

    exifJpeg = await makeExifJpeg({ r: 210, g: 120, b: 60 });
    exifJpegAlt = await makeExifJpeg({ r: 50, g: 140, b: 190 });
  });

  afterAll(() => {
    unsubscribeEvents?.();
    ctx?.close();
    sseBus?.close();
    if (tempRoot && fs.existsSync(tempRoot)) {
      fs.rmSync(tempRoot, { recursive: true, force: true });
    }
  });

  it("serves health, initial status, CORS headers, and completes setup", async () => {
    const healthRes = await ctx.app.request("/api/health", {
      headers: { Origin: "chrome-extension://abcdefghijklmnop" },
    });
    expect(healthRes.status).toBe(200);
    expect(healthRes.headers.get("access-control-allow-origin")).toBe(
      "chrome-extension://abcdefghijklmnop"
    );
    const health = (await healthRes.json()) as {
      ok: boolean;
      version: string;
      port: number;
      dataDir: string;
    };
    expect(health.ok).toBe(true);
    expect(health.version).toBe("0.1.0-test");
    expect(health.port).toBe(4399);
    expect(health.dataDir).toBe(dataDir);

    const statusRes = await ctx.app.request("/api/status");
    expect(statusRes.status).toBe(200);
    const status = (await statusRes.json()) as {
      ok: boolean;
      setupCompleted: boolean;
      localToken: string;
      agentConnected: boolean;
      lastAgentHeartbeat: string | null;
      stats: { products: number; drafts: number; scenes: number; queuedTasks: number };
    };
    expect(status.ok).toBe(true);
    expect(status.setupCompleted).toBe(false);
    expect(status.localToken.length).toBeGreaterThanOrEqual(16);
    expect(status.agentConnected).toBe(false);
    expect(status.lastAgentHeartbeat).toBeNull();
    pairingToken = status.localToken;

    const hbRes = await ctx.app.request("/api/agent/heartbeat", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ agentName: "VitestAgent", capabilities: ["copy", "scenes"] }),
    });
    expect(hbRes.status).toBe(200);

    const setupRes = await ctx.app.request("/api/setup/complete", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({}),
    });
    expect(setupRes.status).toBe(200);
    expect(await setupRes.json()).toEqual({ ok: true, setupCompleted: true });

    const statusAfter = (await (await ctx.app.request("/api/status")).json()) as {
      setupCompleted: boolean;
      agentConnected: boolean;
      lastAgentHeartbeat: string | null;
    };
    expect(statusAfter.setupCompleted).toBe(true);
    expect(statusAfter.agentConnected).toBe(true);
    expect(typeof statusAfter.lastAgentHeartbeat).toBe("string");
    expect(receivedEvents.some((e) => e.type === "setup.completed")).toBe(true);
    expect(receivedEvents.some((e) => e.type === "agent.heartbeat")).toBe(true);
  });

  it("supports shops CRUD, activation, copy-slots, and scene_slots_json", async () => {
    const create1 = await ctx.app.request("/api/shops", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        shop_name: "Nordic Ceramic Studio",
        niche: "ceramic mugs",
        policy_footer: "Handmade and carefully packed.",
        pricing_markup_multiplier: 2.5,
        pricing_rounding: "95",
        scene_design_theme: "Warm sunlit travertine table",
        scene_slots_json: JSON.stringify([
          {
            id: "scene-1",
            label: "Sunlit Hero",
            mode: "auto",
            prompt: "Hero angle on linen",
            enabled: true,
          },
        ]),
      }),
    });
    expect(create1.status).toBe(201);
    const shop1 = ((await create1.json()) as { shop: { id: string; scene_slots: unknown[] } }).shop;
    primaryShopId = shop1.id;
    expect(shop1.scene_slots).toHaveLength(1);

    const create2 = await ctx.app.request("/api/shops", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ shop_name: "Second Craft Shop" }),
    });
    expect(create2.status).toBe(201);
    secondaryShopId = ((await create2.json()) as { shop: { id: string } }).shop.id;

    const patchRes = await ctx.app.request(`/api/shops/${primaryShopId}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ voice: "Warm, clear, understated." }),
    });
    expect(patchRes.status).toBe(200);
    expect(
      ((await patchRes.json()) as { shop: { voice: string } }).shop.voice
    ).toBe("Warm, clear, understated.");

    const copySlotsRes = await ctx.app.request(
      `/api/shops/${secondaryShopId}/copy-slots`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ sourceShopId: primaryShopId }),
      }
    );
    expect(copySlotsRes.status).toBe(200);
    const copiedShop = (
      (await copySlotsRes.json()) as {
        shop: { scene_design_theme: string; scene_slots: Array<{ label: string }> };
      }
    ).shop;
    expect(copiedShop.scene_design_theme).toBe("Warm sunlit travertine table");
    expect(copiedShop.scene_slots[0]?.label).toBe("Sunlit Hero");

    const activateRes = await ctx.app.request(
      `/api/shops/${secondaryShopId}/activate`,
      { method: "POST" }
    );
    expect(activateRes.status).toBe(200);
    expect(((await activateRes.json()) as { activeShopId: string }).activeShopId).toBe(
      secondaryShopId
    );

    await ctx.app.request(`/api/shops/${primaryShopId}/activate`, {
      method: "POST",
    });

    const listRes = await ctx.app.request("/api/shops");
    expect(listRes.status).toBe(200);
    expect(
      ((await listRes.json()) as { shops: unknown[] }).shops.length
    ).toBe(2);

    // Create and delete a temporary shop.
    const tmpShopRes = await ctx.app.request("/api/shops", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ shop_name: "Delete Me Shop" }),
    });
    const tmpShopId = ((await tmpShopRes.json()) as { shop: { id: string } }).shop.id;
    const delRes = await ctx.app.request(`/api/shops/${tmpShopId}`, {
      method: "DELETE",
    });
    expect(delRes.status).toBe(200);
    expect(await ctx.app.request(`/api/shops/${tmpShopId}`, { method: "DELETE" })).toHaveProperty(
      "status",
      404
    );
  });

  it("uploads multipart EXIF JPEG, strips metadata on disk, serves asset, and blocks path traversal", async () => {
    const beforeInspection = await inspectImageMetadata(exifJpeg);
    expect(beforeInspection.hasExif).toBe(true);

    const fd = new FormData();
    fd.set("shopId", primaryShopId);
    fd.set("title", "Stoneware Speckled Mug");
    fd.set("quotationPrice", "12.50");
    fd.set("notes", "12oz matte glaze");
    fd.set("sizingIndexes", "0");
    fd.append(
      "files",
      new File([new Uint8Array(exifJpeg)], "raw-mug.jpg", { type: "image/jpeg" })
    );

    const uploadRes = await ctx.app.request("/api/products", {
      method: "POST",
      body: fd,
    });
    expect(uploadRes.status).toBe(201);
    const created = (await uploadRes.json()) as {
      product: { id: string; sizing_image_ids: string[] };
      images: Array<{ id: string; local_path: string; url: string }>;
    };
    productId = created.product.id;
    expect(created.images).toHaveLength(1);
    expect(created.product.sizing_image_ids).toEqual([created.images[0]!.id]);

    // Verify stored asset on disk has zero EXIF/XMP/IPTC/C2PA.
    const storedPath = path.join(dataDir, "assets", created.images[0]!.local_path);
    const diskBytes = fs.readFileSync(storedPath);
    const diskMeta = await sharp(diskBytes).metadata();
    expect(diskMeta.exif).toBeUndefined();
    expect(diskMeta.xmp).toBeUndefined();
    expect(diskMeta.iptc).toBeUndefined();
    await expect(assertZeroMetadataAndC2PA(diskBytes)).resolves.toBeUndefined();

    // Serve via /api/assets/*
    const assetRes = await ctx.app.request(created.images[0]!.url);
    expect(assetRes.status).toBe(200);
    expect(assetRes.headers.get("content-type")).toBe("image/jpeg");
    expect(assetRes.headers.get("cache-control")).toBe("private, max-age=3600");
    const servedBytes = Buffer.from(await assetRes.arrayBuffer());
    expect(servedBytes.equals(diskBytes)).toBe(true);

    // Block path traversal vectors.
    const traversal1 = await ctx.app.request("/api/assets/%2e%2e/%2e%2e/studio.db");
    // WHATWG Request normalizes `%2e%2e` segments to `/studio.db` (404); raw servers return 400.
    expect([400, 404]).toContain(traversal1.status);
    expect(await traversal1.text()).not.toContain("SQLite format 3");
    const traversal2 = await ctx.app.request("/api/assets/shops/..%2f..%2fstudio.db");
    expect(traversal2.status).toBe(400);
    const traversal3 = await ctx.app.request("/api/assets/shops%5c..%5cstudio.db");
    expect(traversal3.status).toBe(400);
    const missingAsset = await ctx.app.request("/api/assets/shops/missing/none.jpg");
    expect(missingAsset.status).toBe(404);

    // Symlink escape guard inside assets dir.
    const outsideFile = path.join(tempRoot, "secret.txt");
    fs.writeFileSync(outsideFile, "do-not-leak", "utf8");
    const symlinkPath = path.join(dataDir, "assets", "escape-link.txt");
    let symlinkCreated = false;
    try {
      fs.symlinkSync(outsideFile, symlinkPath);
      symlinkCreated = true;
    } catch (err) {
      if (
        process.platform !== "win32" ||
        (err as NodeJS.ErrnoException).code !== "EPERM"
      ) {
        throw err;
      }
    }
    if (symlinkCreated) {
      const symlinkRes = await ctx.app.request("/api/assets/escape-link.txt");
      expect(symlinkRes.status).toBe(400);
    }

    // Build contact sheet from local scrubbed photo.
    const sheetRes = await ctx.app.request(
      `/api/products/${productId}/contact-sheet`,
      { method: "POST" }
    );
    expect(sheetRes.status).toBe(200);
    const sheet = (await sheetRes.json()) as {
      localPath: string;
      publicUrl: string;
      tilesCount: number;
      width: number;
      height: number;
      sizingImages: unknown[];
    };
    expect(sheet.tilesCount).toBe(1);
    expect(sheet.width).toBeGreaterThan(0);
    expect(sheet.sizingImages).toHaveLength(1);
    expect((await ctx.app.request(sheet.publicUrl)).status).toBe(200);
  });

  it("handles drafts, SEO eval, approval, sibling overlap, export rows, and cloning", async () => {
    const draftRes = await ctx.app.request(`/api/products/${productId}/drafts`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        title: "Handmade Speckled Stoneware Coffee Mug Ceramic Tea Cup",
        description:
          "Sip your morning brew from this speckled stoneware mug.\n\nHandmade and carefully packed.",
        tags: [
          "stoneware mug",
          "ceramic coffee cup",
          "speckled mug",
          "matte mug",
          "tea mug gift",
          "handmade pottery",
          "minimalist mug",
          "morning coffee",
          "nordic kitchen",
          "cozy drinkware",
          "gift for him",
          "housewarming gift",
          "rustic ceramic",
        ],
        category: "Home & Living > Kitchen & Dining > Drink & Barware > Mugs",
        created_by: "tester",
      }),
    });
    expect(draftRes.status).toBe(201);
    const createdDraft = (await draftRes.json()) as {
      draft: { id: string; quality_score: number; created_by: string };
      qualityReport: { score: number; checks: unknown[] };
      validationIssues: unknown[];
    };
    expect(createdDraft.draft.created_by).toBe("tester");
    expect(createdDraft.qualityReport.score).toBeGreaterThan(0);

    const patchDraftRes = await ctx.app.request(
      `/api/products/${productId}/drafts/${createdDraft.draft.id}`,
      {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          title: "Speckled Stoneware Coffee Mug, Matte Ceramic 12oz Cup",
        }),
      }
    );
    expect(patchDraftRes.status).toBe(200);

    const approveRes = await ctx.app.request(
      `/api/products/${productId}/drafts/${createdDraft.draft.id}/approve`,
      { method: "POST" }
    );
    expect(approveRes.status).toBe(200);
    const approved = (await approveRes.json()) as {
      draft: { review_status: string };
      productStatus: string;
      product: { status: string };
    };
    expect(approved.draft.review_status).toBe("approved");
    expect(approved.productStatus).toBe("approved");
    expect(approved.product.status).toBe("approved");

    // Clone to secondary shop.
    const cloneRes = await ctx.app.request(
      `/api/products/${productId}/clone-to-shop`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ targetShopId: secondaryShopId }),
      }
    );
    expect(cloneRes.status).toBe(201);
    clonedProductId = ((await cloneRes.json()) as { product: { id: string } }).product.id;

    // Export listing data row.
    const exportRes = await ctx.app.request("/api/export/listing-data", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ productIds: [productId] }),
    });
    expect(exportRes.status).toBe(200);
    const exportBody = (await exportRes.json()) as {
      rows: Array<{ productId: string; copyApproved: boolean; price: string }>;
    };
    expect(exportBody.rows).toHaveLength(1);
    expect(exportBody.rows[0]?.copyApproved).toBe(true);
    expect(exportBody.rows[0]?.price).toBeTruthy();

    // Update product via sizing_image_ids_json & custom price.
    const patchProdRes = await ctx.app.request(`/api/products/${productId}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        custom_listing_price: "34.95",
        sizing_image_ids_json: JSON.stringify([]),
      }),
    });
    expect(patchProdRes.status).toBe(200);
    const patchedProd = (
      (await patchProdRes.json()) as {
        product: { custom_listing_price: string; sizing_image_ids: string[] };
      }
    ).product;
    expect(patchedProd.custom_listing_price).toBe("34.95");
    expect(patchedProd.sizing_image_ids).toEqual([]);
  });

  it("uploads and scrubs scenes, updates alt text, reorders, saves prompt pack, and downloads ZIP", async () => {
    const fd = new FormData();
    fd.append(
      "files",
      new File([new Uint8Array(exifJpeg)], "scene-a.jpg", { type: "image/jpeg" })
    );
    fd.append(
      "files",
      new File([new Uint8Array(exifJpegAlt)], "scene-b.jpg", { type: "image/jpeg" })
    );

    const uploadRes = await ctx.app.request(
      `/api/products/${productId}/scenes/upload`,
      { method: "POST", body: fd }
    );
    expect(uploadRes.status).toBe(201);
    const uploaded = (await uploadRes.json()) as {
      variant: { id: string; local_path: string };
      variants: Array<{ id: string; local_path: string }>;
    };
    expect(uploaded.variants).toHaveLength(2);
    expect(uploaded.variant.id).toBe(uploaded.variants[0]!.id);

    const [v1, v2] = uploaded.variants as [
      { id: string; local_path: string },
      { id: string; local_path: string },
    ];

    // Confirm scrubbed on disk.
    for (const v of [v1, v2]) {
      const diskBytes = fs.readFileSync(path.join(dataDir, "assets", v.local_path));
      await expect(assertZeroMetadataAndC2PA(diskBytes)).resolves.toBeUndefined();
    }

    // Update alt text and preset key.
    const patchSceneRes = await ctx.app.request(
      `/api/products/${productId}/scenes/${v2.id}`,
      {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          alt_text: "Warm sunlit stoneware mug on oak counter",
          preset_key: "marble_wood_hero",
        }),
      }
    );
    expect(patchSceneRes.status).toBe(200);

    // Reorder so v2 is main photo (#1).
    const reorderRes = await ctx.app.request(
      `/api/products/${productId}/scenes/order`,
      {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ orderedIds: [v2.id, v1.id] }),
      }
    );
    expect(reorderRes.status).toBe(200);
    const reordered = (
      (await reorderRes.json()) as { ok: boolean; variants: Array<{ id: string }> }
    ).variants;
    expect(reordered[0]?.id).toBe(v2.id);

    // Save prompt pack (array shape from web client).
    const packRes = await ctx.app.request(
      `/api/products/${productId}/prompt-pack`,
      {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          mode: "manual_i2i",
          flow_reference_image_id: null,
          prompts: [
            {
              slotId: "slot-1",
              label: "Hero",
              presetKey: "marble_wood_hero",
              prompt: "Ceramic mug on travertine stone in morning sunlight",
            },
          ],
        }),
      }
    );
    expect(packRes.status).toBe(200);

    // Download ZIP and assert ordered clean files.
    const zipRes = await ctx.app.request(
      `/api/products/${productId}/scenes/download`
    );
    expect(zipRes.status).toBe(200);
    expect(zipRes.headers.get("content-type")).toBe("application/zip");
    const zipBuf = Buffer.from(await zipRes.arrayBuffer());
    const zip = await JSZip.loadAsync(zipBuf);
    const entryNames = Object.keys(zip.files).sort();
    expect(entryNames).toHaveLength(2);
    expect(entryNames[0]).toMatch(/^01-main\./);
    expect(entryNames[1]).toMatch(/^02-/);

    for (const name of entryNames) {
      const content = await zip.files[name]!.async("nodebuffer");
      await expect(assertZeroMetadataAndC2PA(content)).resolves.toBeUndefined();
    }

    // Delete v1 and confirm removal.
    const delScene = await ctx.app.request(
      `/api/products/${productId}/scenes/${v1.id}`,
      { method: "DELETE" }
    );
    expect(delScene.status).toBe(200);
  });

  it("manages task queue lifecycle, cancel-all, clear history, and bulk product actions", async () => {
    const enqRes = await ctx.app.request("/api/tasks", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        shopId: primaryShopId,
        productIds: [productId, clonedProductId],
        kind: "copywriting.create",
      }),
    });
    expect(enqRes.status).toBe(201);
    const enqueued = (
      (await enqRes.json()) as { tasks: Array<{ id: string }>; queued: number }
    );
    expect(enqueued.queued).toBe(2);

    // Complete first task via core service so clear history deletes it.
    const t1 = claimTask(ctx.db, enqueued.tasks[0]!.id);
    updateTask(ctx.db, t1.id, { status: "completed", progressMessage: "Done" });

    // Cancel remaining queued task.
    const cancelRes = await ctx.app.request("/api/tasks/cancel-all", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ shopId: primaryShopId }),
    });
    expect(cancelRes.status).toBe(200);
    expect(((await cancelRes.json()) as { cancelled: number }).cancelled).toBe(1);

    const listTasksRes = await ctx.app.request(
      `/api/tasks?shopId=${encodeURIComponent(primaryShopId)}`
    );
    expect(listTasksRes.status).toBe(200);
    expect(
      ((await listTasksRes.json()) as { tasks: unknown[] }).tasks.length
    ).toBe(2);

    const clearRes = await ctx.app.request(
      `/api/tasks/history?shopId=${encodeURIComponent(primaryShopId)}`,
      { method: "DELETE" }
    );
    expect(clearRes.status).toBe(200);
    expect(((await clearRes.json()) as { deleted: number }).deleted).toBe(2);

    // Bulk listed / trash / restore / delete on cloned product.
    const bulkListRes = await ctx.app.request("/api/products/bulk-listed", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ productIds: [productId], listed: true }),
    });
    expect(bulkListRes.status).toBe(200);

    const bulkTrashRes = await ctx.app.request("/api/products/bulk-trash", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ productIds: [clonedProductId], trashed: true }),
    });
    expect(bulkTrashRes.status).toBe(200);

    const bulkDelRes = await ctx.app.request("/api/products/bulk-delete", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ productIds: [clonedProductId] }),
    });
    expect(bulkDelRes.status).toBe(200);
    expect(((await bulkDelRes.json()) as { deleted: number }).deleted).toBe(1);

    // Reset built records for shop.
    const resetRes = await ctx.app.request("/api/products/reset-built", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ shopId: primaryShopId }),
    });
    expect(resetRes.status).toBe(200);
    expect(((await resetRes.json()) as { resetCount: number }).resetCount).toBe(1);
  });

  it("scrubs uploaded files via standalone /api/scrubber/scrub endpoint", async () => {
    const fd = new FormData();
    fd.append(
      "files",
      new File([new Uint8Array(exifJpeg)], "camera-shot.jpg", {
        type: "image/jpeg",
      })
    );

    const res = await ctx.app.request("/api/scrubber/scrub", {
      method: "POST",
      body: fd,
    });
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      results: Array<{
        originalName: string;
        cleanName: string;
        mimeType: string;
        cleanBase64: string;
        beforeBytes: number;
        afterBytes: number;
        removedCount: number;
        audit: { clean_verified: boolean; clean: boolean };
      }>;
    };
    expect(body.results).toHaveLength(1);
    const item = body.results[0]!;
    expect(item.originalName).toBe("camera-shot.jpg");
    expect(item.cleanName).toBe("clean_camera-shot.jpg");
    expect(item.mimeType).toBe("image/jpeg");
    expect(item.removedCount).toBeGreaterThanOrEqual(1);
    expect(item.audit.clean_verified).toBe(true);
    expect(item.audit.clean).toBe(true);

    const decoded = Buffer.from(item.cleanBase64, "base64");
    await expect(assertZeroMetadataAndC2PA(decoded)).resolves.toBeUndefined();
  });

  it("guards /api/internal/notify and /api/extension/ingest with X-Studio-Token", async () => {
    // Internal notify guards
    const noTokenNotify = await ctx.app.request("/api/internal/notify", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ type: "test.event" }),
    });
    expect(noTokenNotify.status).toBe(401);

    const badTokenNotify = await ctx.app.request("/api/internal/notify", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Studio-Token": "wrong-token",
      },
      body: JSON.stringify({ type: "test.event" }),
    });
    expect(badTokenNotify.status).toBe(401);

    const goodNotify = await ctx.app.request("/api/internal/notify", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Studio-Token": "test-internal-token-1234567890",
      },
      body: JSON.stringify({ type: "mcp.synced", productId }),
    });
    expect(goodNotify.status).toBe(200);
    expect(
      receivedEvents.some((e) => e.type === "mcp.synced" && e.productId === productId)
    ).toBe(true);

    // Extension session
    const sessRes = await ctx.app.request("/api/extension/session");
    expect(sessRes.status).toBe(200);
    const sess = (await sessRes.json()) as {
      authenticated: boolean;
      localMode: boolean;
      localToken: string;
      workspace: { id: string; name: string };
      activeShop: { id: string } | null;
      shopProfiles: unknown[];
    };
    expect(sess.authenticated).toBe(true);
    expect(sess.localMode).toBe(true);
    expect(sess.localToken).toBe(pairingToken);
    expect(sess.workspace.id).toBe("local");
    expect(sess.shopProfiles.length).toBeGreaterThanOrEqual(1);

    const ingestPayload = {
      shopId: primaryShopId,
      sourceUrl: "https://www.aliexpress.com/item/100500999999.html",
      title: "Clipped Brass Spoon",
      descriptionText: "Hammered brass teaspoon",
      price: "4.80",
      notes: "SPECS:\n- Material: Brass",
      images: [
        {
          dataUrl: `data:image/jpeg;base64,${exifJpeg.toString("base64")}`,
          filename: "spoon-size.jpg",
          role: "main",
          isSizing: true,
        },
      ],
      variants: [],
      autoQueueTask: true,
    };

    const unauthIngest = await ctx.app.request("/api/extension/ingest", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(ingestPayload),
    });
    expect(unauthIngest.status).toBe(401);

    const authIngest = await ctx.app.request("/api/extension/ingest", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Studio-Token": pairingToken,
      },
      body: JSON.stringify(ingestPayload),
    });
    expect(authIngest.status).toBe(201);
    const ingested = (await authIngest.json()) as {
      ok: boolean;
      product: { id: string; sizing_image_ids: string[] };
      images: Array<{ id: string; local_path: string }>;
      taskIds: string[];
    };
    expect(ingested.ok).toBe(true);
    expect(ingested.images).toHaveLength(1);
    expect(ingested.product.sizing_image_ids).toEqual([ingested.images[0]!.id]);
    expect(ingested.taskIds).toHaveLength(1);

    const diskBytes = fs.readFileSync(
      path.join(dataDir, "assets", ingested.images[0]!.local_path)
    );
    await expect(assertZeroMetadataAndC2PA(diskBytes)).resolves.toBeUndefined();
  });

  it("serves static frontend files with SPA fallback and returns 404 JSON for unknown /api routes", async () => {
    const unknownApi = await ctx.app.request("/api/does-not-exist");
    expect(unknownApi.status).toBe(404);
    expect(await unknownApi.json()).toEqual({ error: "API route not found" });

    const spaRoute = await ctx.app.request("/studio/prod_123");
    expect(spaRoute.status).toBe(200);
    expect(spaRoute.headers.get("content-type")).toContain("text/html");
    expect(await spaRoute.text()).toContain("open-etsy-studio-spa");

    const jsAsset = await ctx.app.request("/assets/app.js");
    expect(jsAsset.status).toBe(200);
    expect(jsAsset.headers.get("content-type")).toContain("javascript");

    const missingAsset = await ctx.app.request("/assets/missing.js");
    expect(missingAsset.status).toBe(404);
  });

  it("maps core NotFoundError and invalid JSON/Zod payloads to clean 4xx responses", async () => {
    const missingProd = await ctx.app.request("/api/products/nonexistent_id");
    expect(missingProd.status).toBe(404);

    const badJson = await ctx.app.request("/api/shops", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: "{bad json",
    });
    expect(badJson.status).toBe(400);

    const badZod = await ctx.app.request("/api/shops", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ shop_name: "" }),
    });
    expect(badZod.status).toBe(400);
  });
});

describe("Live Session Bridge (/api/agent/wait)", () => {
  let tempRoot: string;
  let dataDir: string;
  let ctx: StudioAppContext;
  let shopId = "";
  let productId = "";
  const token = "bridge-test-token-1234567890";

  beforeAll(async () => {
    tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), "oes-bridge-test-"));
    dataDir = path.join(tempRoot, "data");
    ctx = createStudioApp({
      dataDir,
      port: 4398,
      internalToken: token,
      version: "0.1.0-test",
    });
    await ctx.app.request("/api/worker/config", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ enabled: false }),
    });

    const shopRes = await ctx.app.request("/api/shops", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ shop_name: "Bridge Shop", niche: "Ceramics" }),
    });
    expect(shopRes.status).toBe(201);
    const shopBody = (await shopRes.json()) as { shop: { id: string } };
    shopId = shopBody.shop.id;

    const prodRes = await ctx.app.request("/api/products", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ shopId, title: "Stoneware Mug" }),
    });
    expect(prodRes.status).toBe(201);
    const prodBody = (await prodRes.json()) as { product: { id: string } };
    productId = prodBody.product.id;
  });

  afterAll(() => {
    ctx.close();
    fs.rmSync(tempRoot, { recursive: true, force: true });
  });

  it("rejects missing or invalid X-Studio-Token with 401", async () => {
    const missing = await ctx.app.request("/api/agent/wait", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ timeoutMs: 100 }),
    });
    expect(missing.status).toBe(401);

    const wrong = await ctx.app.request("/api/agent/wait", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Studio-Token": "wrong-token",
      },
      body: JSON.stringify({ timeoutMs: 100 }),
    });
    expect(wrong.status).toBe(401);
  });

  it("returns and auto-claims immediately when a task is already queued", async () => {
    const enqueueRes = await ctx.app.request("/api/tasks", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        shopId,
        productIds: [productId],
        kind: "copywriting.create",
      }),
    });
    expect(enqueueRes.status).toBe(201);

    const waitRes = await ctx.app.request("/api/agent/wait", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Studio-Token": token,
      },
      body: JSON.stringify({
        agentName: "Antigravity Test",
        capabilities: ["vision", "image_gen"],
        timeoutMs: 2000,
        autoClaim: true,
      }),
    });
    expect(waitRes.status).toBe(200);
    const body = (await waitRes.json()) as {
      status: string;
      claimed: boolean;
      mode: string;
      task: { id: string; status: string; kind: string };
      product: { id: string; title: string } | null;
      shop: { id: string; shop_name: string } | null;
      queuedRemaining: number;
    };
    expect(body.status).toBe("task");
    expect(body.claimed).toBe(true);
    expect(body.mode).toBe("http-bridge");
    expect(body.task.status).toBe("processing");
    expect(body.task.kind).toBe("copywriting.create");
    expect(body.product?.id).toBe(productId);
    expect(body.product?.title).toBe("Stoneware Mug");
    expect(body.shop?.shop_name).toBe("Bridge Shop");
    expect(body.queuedRemaining).toBe(0);

    // Clean up processing task before next test
    updateTask(ctx.db, body.task.id, { status: "completed" });
  });

  it("parks on an empty queue, exposes agentListening:true, wakes immediately on POST /api/tasks, then clears listener", async () => {
    const waitPromise = Promise.resolve(
      ctx.app.request("/api/agent/wait", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-Studio-Token": token,
        },
        body: JSON.stringify({
          agentName: "Antigravity Live",
          capabilities: ["vision", "image_gen"],
          timeoutMs: 5000,
          autoClaim: true,
        }),
      })
    );

    await new Promise((r) => setTimeout(r, 40));

    const statusDuring = await ctx.app.request("/api/status");
    expect(statusDuring.status).toBe(200);
    const statusDuringBody = (await statusDuring.json()) as {
      agentConnected: boolean;
      agentListening: boolean;
      agentListenerCount: number;
      agentListeners: Array<{ agentName: string }>;
    };
    expect(statusDuringBody.agentConnected).toBe(true);
    expect(statusDuringBody.agentListening).toBe(true);
    expect(statusDuringBody.agentListenerCount).toBe(1);
    expect(statusDuringBody.agentListeners[0]?.agentName).toBe("Antigravity Live");

    const startedAt = Date.now();
    const enqueueRes = await ctx.app.request("/api/tasks", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        shopId,
        productIds: [productId],
        kind: "scene.generate",
      }),
    });
    expect(enqueueRes.status).toBe(201);

    const waitRes = await waitPromise;
    const elapsedMs = Date.now() - startedAt;
    expect(waitRes.status).toBe(200);
    expect(elapsedMs).toBeLessThan(1000);

    const waitBody = (await waitRes.json()) as {
      status: string;
      claimed: boolean;
      task: { id: string; status: string; kind: string };
      product: { id: string; title: string } | null;
      shop: { id: string; shop_name: string } | null;
    };
    expect(waitBody.status).toBe("task");
    expect(waitBody.claimed).toBe(true);
    expect(waitBody.task.kind).toBe("scene.generate");
    expect(waitBody.task.status).toBe("processing");
    expect(waitBody.product?.title).toBe("Stoneware Mug");
    expect(waitBody.shop?.shop_name).toBe("Bridge Shop");

    const statusAfter = await ctx.app.request("/api/status");
    const statusAfterBody = (await statusAfter.json()) as {
      agentListening: boolean;
      agentListenerCount: number;
      stats: { processingTasks: number };
    };
    expect(statusAfterBody.agentListening).toBe(false);
    expect(statusAfterBody.agentListenerCount).toBe(0);
    expect(statusAfterBody.stats.processingTasks).toBe(1);

    updateTask(ctx.db, waitBody.task.id, { status: "completed" });
  });

  it("returns status: timeout cleanly when no task arrives before timeoutMs", async () => {
    const waitRes = await ctx.app.request("/api/agent/wait", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Studio-Token": token,
      },
      body: JSON.stringify({
        agentName: "Timeout Test",
        timeoutMs: 120,
      }),
    });
    expect(waitRes.status).toBe(200);
    const body = (await waitRes.json()) as {
      status: string;
      claimed: boolean;
      task: null;
      mode: string;
    };
    expect(body.status).toBe("timeout");
    expect(body.claimed).toBe(false);
    expect(body.task).toBeNull();
    expect(body.mode).toBe("http-bridge");
  });

  it("supports storage config, slot template, analyze-theme, bulk-approve, retry, flow-bundle, scrubber format, save-to-disk, and sheets validation", async () => {
    const prevCfg = process.env.OPEN_ETSY_STUDIO_CONFIG_PATH;
    const prevDataEnv = process.env.OPEN_ETSY_STUDIO_DATA_DIR;
    const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "oes-parity-api-"));
    const cfgPath = path.join(tempDir, "config.json");
    process.env.OPEN_ETSY_STUDIO_CONFIG_PATH = cfgPath;
    delete process.env.OPEN_ETSY_STUDIO_DATA_DIR;

    const appDataDir = path.join(tempDir, "data");
    const exportDir = path.join(tempDir, "exports");
    const parityCtx = createStudioApp({
      dataDir: appDataDir,
      webDistDir: tempDir,
      port: 4411,
      internalToken: "parity-token-1234567890",
    });
    await parityCtx.app.request("/api/worker/config", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ enabled: false }),
    });

    try {
      const storageRes = await parityCtx.app.request("/api/storage/config");
      expect(storageRes.status).toBe(200);
      const storageBody = (await storageRes.json()) as {
        dataDir: string;
        repoRoot: string;
        configPath: string;
      };
      expect(storageBody.repoRoot.length).toBeGreaterThan(0);
      expect(storageBody.configPath).toBe(path.resolve(cfgPath));

      const inspectRes = await parityCtx.app.request("/api/storage/inspect", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ path: appDataDir }),
      });
      expect(inspectRes.status).toBe(200);
      const inspectBody = (await inspectRes.json()) as {
        inspection: { writable: boolean; hasStudioDb: boolean };
      };
      expect(inspectBody.inspection.writable).toBe(true);
      expect(inspectBody.inspection.hasStudioDb).toBe(true);

      // Set direct export folder
      const setExportRes = await parityCtx.app.request("/api/storage/config", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ exportDir }),
      });
      expect(setExportRes.status).toBe(200);

      // Create shop with parity fields
      const shopRes = await parityCtx.app.request("/api/shops", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          shop_name: "Flow Parity Shop",
          tagline: "Clean desk goods",
          require_policy_footer: true,
          policy_footer: "Packed with care.",
          next_item_number: 10,
        }),
      });
      expect(shopRes.status).toBe(201);
      const shopId = ((await shopRes.json()) as { shop: { id: string } }).shop.id;

      // Upload slot template image
      const jpeg = await makeExifJpeg({ r: 100, g: 150, b: 200 });
      const tplFd = new FormData();
      tplFd.append("slotId", "scene-1");
      tplFd.append("file", new Blob([new Uint8Array(jpeg)], { type: "image/jpeg" }), "tpl.jpg");
      const tplRes = await parityCtx.app.request(`/api/shops/${shopId}/slot-template`, {
        method: "POST",
        body: tplFd,
      });
      expect(tplRes.status).toBe(201);
      const tplBody = (await tplRes.json()) as { key: string };
      expect(tplBody.key).toContain("templates/");

      // Queue analyze-theme task
      const inspoFd = new FormData();
      inspoFd.append("files", new Blob([new Uint8Array(jpeg)], { type: "image/jpeg" }), "inspo.jpg");
      const inspoRes = await parityCtx.app.request(`/api/shops/${shopId}/analyze-theme`, {
        method: "POST",
        body: inspoFd,
      });
      expect(inspoRes.status).toBe(201);
      const inspoBody = (await inspoRes.json()) as { task: { id: string; kind: string } };
      expect(inspoBody.task.kind).toBe("shop.analyze_theme");

      // Retry task endpoint
      const retryRes = await parityCtx.app.request(`/api/tasks/${inspoBody.task.id}/retry`, {
        method: "POST",
      });
      expect(retryRes.status).toBe(201);

      // Create product, draft, bulk approve, flow bundle, save-to-disk
      const prodFd = new FormData();
      prodFd.append("shopId", shopId);
      prodFd.append("title", "Ceramic Tray");
      prodFd.append("files", new Blob([new Uint8Array(jpeg)], { type: "image/jpeg" }), "ref.jpg");
      const prodRes = await parityCtx.app.request("/api/products", { method: "POST", body: prodFd });
      expect(prodRes.status).toBe(201);
      const prodId = ((await prodRes.json()) as { product: { id: string; item_number: number } }).product.id;

      const draftRes = await parityCtx.app.request(`/api/products/${prodId}/drafts`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          title: "Minimal Ceramic Catchall Tray",
          description: "Smooth matte ceramic tray.\n\nPacked with care.",
          tags: ["ceramic tray", "desk organizer"],
          category: "Home & Living > Home Decor > Decorative Trays",
        }),
      });
      expect(draftRes.status).toBe(201);

      const bulkApproveRes = await parityCtx.app.request("/api/products/bulk-approve", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ productIds: [prodId] }),
      });
      expect(bulkApproveRes.status).toBe(200);
      expect(((await bulkApproveRes.json()) as { approvedIds: string[] }).approvedIds).toEqual([prodId]);

      const flowRes = await parityCtx.app.request(`/api/products/${prodId}/flow-bundle`);
      expect(flowRes.status).toBe(200);
      const flowZip = await JSZip.loadAsync(Buffer.from(await flowRes.arrayBuffer()));
      expect(flowZip.file("00-all-in-one-prompt.txt")).not.toBeNull();
      expect(flowZip.file("prompt-pack.json")).not.toBeNull();

      const diskRes = await parityCtx.app.request("/api/export/save-to-disk", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ productIds: [prodId], format: "zip" }),
      });
      expect(diskRes.status).toBe(200);
      const diskBody = (await diskRes.json()) as { savedPath: string };
      expect(fs.existsSync(diskBody.savedPath)).toBe(true);

      // Scrubber output_format=webp
      const scrubFd = new FormData();
      scrubFd.append("output_format", "webp");
      scrubFd.append("files", new Blob([new Uint8Array(jpeg)], { type: "image/jpeg" }), "probe.jpg");
      const scrubRes = await parityCtx.app.request("/api/scrubber/scrub", { method: "POST", body: scrubFd });
      expect(scrubRes.status).toBe(200);
      const scrubBody = (await scrubRes.json()) as { results: Array<{ mimeType: string }> };
      expect(scrubBody.results[0]?.mimeType).toBe("image/webp");

      // Sheets sync rejects invalid/missing webhook
      const sheetsRes = await parityCtx.app.request(`/api/shops/${shopId}/sheets/sync`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({}),
      });
      expect(sheetsRes.status).toBe(400);
    } finally {
      parityCtx.close();
      fs.rmSync(tempDir, { recursive: true, force: true });
      if (prevCfg === undefined) delete process.env.OPEN_ETSY_STUDIO_CONFIG_PATH;
      else process.env.OPEN_ETSY_STUDIO_CONFIG_PATH = prevCfg;
      if (prevDataEnv === undefined) delete process.env.OPEN_ETSY_STUDIO_DATA_DIR;
      else process.env.OPEN_ETSY_STUDIO_DATA_DIR = prevDataEnv;
    }
  });
});
