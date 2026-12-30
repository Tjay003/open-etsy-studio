import fs from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  closeStudioDb,
  createProduct,
  createShop,
  enqueueTasks,
  importSceneFromFilePath,
  openStudioDb,
  saveDraft,
  savePromptPack,
  type StudioDb,
  type StudioNotifyEvent,
} from "@open-etsy-studio/core";
import {
  STUDIO_TOOLS,
  createToolContext,
  runStudioTool,
  type ToolContext,
} from "@open-etsy-studio/mcp";

const coreRequire = createRequire(
  new URL("../../packages/core/package.json", import.meta.url)
);
const sharp = coreRequire("sharp") as any;

async function makeJpeg(color = { r: 160, g: 120, b: 90 }): Promise<Buffer> {
  return (await sharp({
    create: { width: 48, height: 48, channels: 3, background: color },
  })
    .jpeg({ quality: 88 })
    .toBuffer()) as Buffer;
}

describe("@open-etsy-studio/mcp bundle & stageEvent", () => {
  let tmpDir: string;
  let db: StudioDb;
  let events: StudioNotifyEvent[];
  let ctx: ToolContext;

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "oes-mcp-bundle-test-"));
    db = openStudioDb(tmpDir);
    events = [];
    ctx = createToolContext({
      dataDir: tmpDir,
      db,
      notify: async (event) => {
        events.push(event);
      },
    });
  });

  afterEach(() => {
    closeStudioDb(db);
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it("registers studio_product_prepare_bundle and returns full grounded context in 1 call", async () => {
    expect(
      STUDIO_TOOLS.some((t) => t.name === "studio_product_prepare_bundle")
    ).toBe(true);

    const shop = createShop(db, {
      shop_name: "Oak & Linen Studio",
      niche: "Solid wood deskware",
      voice: "Practical and direct",
      brand_profile: "Small-batch walnut desk organizers.",
      seo_rules: "Front-load primary buyer noun phrase.",
      formatting_rules: "Short bullet points.",
      description_structure: "Opener, specs, footer.",
      banned_language: "luxury, must-have",
      policy_footer: "Plastic-free kraft shipping.",
      require_policy_footer: true,
      scene_design_theme: "Morning sunlight on oak desk",
      scene_slots: [
        {
          id: "slot-hero",
          label: "Hero",
          mode: "auto",
          prompt: "",
          enabled: true,
        },
        {
          id: "slot-detail",
          label: "Detail",
          mode: "auto",
          prompt: "",
          enabled: true,
        },
        {
          id: "slot-disabled",
          label: "Disabled",
          mode: "custom",
          prompt: "Skip me",
          enabled: false,
        },
      ],
      setActive: true,
    });

    const refJpeg = await makeJpeg({ r: 140, g: 100, b: 60 });
    const sizeJpeg = await makeJpeg({ r: 220, g: 220, b: 210 });
    const created = await createProduct(db, {
      shopId: shop.id,
      title: "Oak Pen Tray",
      descriptionText: "20 x 8 x 2 cm oak tray.",
      dataDir: tmpDir,
      assetStore: ctx.assetStore,
      autoQueueTask: false,
      images: [
        { role: "main", buffer: refJpeg },
        { role: "description", buffer: sizeJpeg },
      ],
    });
    const productId = created.product.id;
    const sizingImgId = created.images[1].id;
    db.prepare("UPDATE products SET sizing_image_ids_json = ? WHERE id = ?").run(
      JSON.stringify([sizingImgId]),
      productId
    );

    saveDraft(db, {
      productId,
      title: "Oak Pen Tray",
      description: "Solid oak pen tray measuring 20 x 8 x 2 cm.",
      tags: ["oak pen tray", "wood desk tray"],
      category: "Home & Living > Office > Desk Trays",
    });

    savePromptPack(db, {
      productId,
      mode: "manual_i2i",
      flowReferenceImageId: created.images[0].id,
      prompts: [
        {
          id: "slot-hero",
          label: "Hero",
          prompt: "Overhead oak desk shot.",
          referenceImageId: created.images[0].id,
        },
      ],
    });

    const heroFile = path.join(tmpDir, "hero-scene.jpg");
    const detailFile = path.join(tmpDir, "detail-scene.jpg");
    fs.writeFileSync(heroFile, await makeJpeg({ r: 110, g: 85, b: 60 }));
    fs.writeFileSync(detailFile, await makeJpeg({ r: 120, g: 95, b: 70 }));

    // Approved hero variant should satisfy slot-hero; unapproved detail variant should remain missing.
    await importSceneFromFilePath(db, {
      productId,
      filePath: heroFile,
      presetKey: "slot-hero",
      approved: true,
      dataDir: tmpDir,
      assetStore: ctx.assetStore,
    });
    await importSceneFromFilePath(db, {
      productId,
      filePath: detailFile,
      presetKey: "slot-detail",
      approved: false,
      dataDir: tmpDir,
      assetStore: ctx.assetStore,
    });

    const bundle = (await runStudioTool(
      "studio_product_prepare_bundle",
      {
        productId,
        allowRemoteFetch: false,
      },
      ctx
    )) as any;

    expect(bundle.product.id).toBe(productId);
    expect(bundle.shopRules.shop_id).toBe(shop.id);
    expect(bundle.shopRules.shop_name).toBe("Oak & Linen Studio");
    expect(bundle.shopRules.scene_slots).toHaveLength(2);
    expect(bundle.contactSheet.tilesCount).toBe(2);
    expect(fs.existsSync(bundle.contactSheet.absolutePath)).toBe(true);
    expect(bundle.referenceImage.id).toBe(created.images[0].id);
    expect(fs.existsSync(bundle.referenceImage.absolutePath)).toBe(true);
    expect(bundle.sizingImages).toHaveLength(1);
    expect(bundle.sizingImages[0].id).toBe(sizingImgId);
    expect(fs.existsSync(bundle.sizingImages[0].absolutePath)).toBe(true);
    expect(bundle.latestDraft?.title).toBe("Oak Pen Tray");
    expect(bundle.promptPack?.mode).toBe("manual_i2i");
    expect(bundle.variants).toHaveLength(2);
    expect(bundle.expectedSceneCount).toBe(2);
    expect(bundle.missingSlotIds).toEqual(["slot-detail"]);
  });

  it("throws NotFoundError when studio_product_prepare_bundle is called with unknown productId", async () => {
    await expect(
      runStudioTool(
        "studio_product_prepare_bundle",
        { productId: "non-existent-product" },
        ctx
      )
    ).rejects.toThrow(/not found/i);
  });

  it("studio_tasks_update persists stageEvent onto task.stage_log", async () => {
    const shop = createShop(db, { shop_name: "Stage Log Shop", niche: "Prints" });
    const created = await createProduct(db, {
      shopId: shop.id,
      title: "Canvas Print",
      images: [],
      autoQueueTask: false,
      assetStore: ctx.assetStore,
    });
    const [task] = enqueueTasks(db, [
      {
        shopId: shop.id,
        productId: created.product.id,
        kind: "listing.full",
      },
    ]);

    const updated = (await runStudioTool(
      "studio_tasks_update",
      {
        taskId: task.id,
        status: "processing",
        progressPercent: 40,
        progressMessage: "Inspecting contact sheet",
        stageEvent: {
          stage: "bundle",
          status: "done",
          note: "Loaded cached contact sheet and shop rules",
          metrics: { tiles: 12, cached: true },
        },
      },
      ctx
    )) as any;

    expect(updated.task.stage_log).toHaveLength(1);
    expect(updated.task.stage_log[0]).toMatchObject({
      stage: "bundle",
      status: "done",
      note: "Loaded cached contact sheet and shop rules",
      metrics: { tiles: 12, cached: true },
    });
    expect(typeof updated.task.stage_log[0].ts).toBe("string");
    expect(events.some((e) => e.type === "task.updated")).toBe(true);
  });
});
