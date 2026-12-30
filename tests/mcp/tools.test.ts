import fs from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  assertZeroMetadataAndC2PA,
  closeStudioDb,
  createProduct,
  createShop,
  enqueueTasks,
  getProductDetail,
  isAgentConnected,
  openStudioDb,
  type StudioDb,
  type StudioNotifyEvent,
} from "@open-etsy-studio/core";
import { startStudioServer } from "@open-etsy-studio/server";
import {
  STUDIO_TOOLS,
  createToolContext,
  registerStudioTools,
  runStudioTool,
  type McpToolRegistrar,
  type McpToolResult,
  type ToolContext,
} from "@open-etsy-studio/mcp";

const coreRequire = createRequire(
  new URL("../../packages/core/package.json", import.meta.url)
);
const sharp = coreRequire("sharp") as any;

const EXIF_MARKER_TEXT = "CAMERAGPSDATA_SECRET_123";

async function makeJpegWithExif(color = { r: 175, g: 120, b: 80 }): Promise<Buffer> {
  const base = (await sharp({
    create: { width: 64, height: 64, channels: 3, background: color },
  })
    .jpeg({ quality: 90 })
    .toBuffer()) as Buffer;
  const payload = Buffer.from(`Exif\x00\x00${EXIF_MARKER_TEXT}`);
  const seg = Buffer.alloc(4 + payload.length);
  seg[0] = 0xff;
  seg[1] = 0xe1;
  seg.writeUInt16BE(payload.length + 2, 2);
  payload.copy(seg, 4);
  return Buffer.concat([base.subarray(0, 2), seg, base.subarray(2)]);
}

describe("@open-etsy-studio/mcp tools end-to-end", () => {
  let tmpDir: string;
  let db: StudioDb;
  let events: StudioNotifyEvent[];
  let ctx: ToolContext;

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "oes-mcp-test-"));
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

  it("exposes all 17 required studio_* tools", () => {
    const names = STUDIO_TOOLS.map((tool) => tool.name);
    expect(names).toHaveLength(17);
    expect(names).toEqual([
      "studio_status",
      "studio_shop_list",
      "studio_shop_get",
      "studio_shop_upsert",
      "studio_product_list",
      "studio_product_get",
      "studio_product_build_contact_sheet",
      "studio_product_prepare_bundle",
      "studio_draft_save",
      "studio_draft_approve",
      "studio_scene_prepare",
      "studio_scene_import_and_scrub",
      "studio_scene_save_prompt_pack",
      "studio_tasks_list",
      "studio_tasks_claim",
      "studio_tasks_update",
      "studio_tasks_wait",
    ]);
  });

  it("records heartbeat and reports status, shops, contact sheet, drafts, scenes, prompt packs, and task queue", async () => {
    expect(isAgentConnected(db)).toBe(false);

    // 1. studio_status records heartbeat and emits notification
    const status = (await runStudioTool(
      "studio_status",
      { agentName: "Antigravity Test", capabilities: ["vision", "image_gen"] },
      ctx
    )) as any;
    expect(status.setupCompleted).toBe(false);
    expect(status.agentConnected).toBe(true);
    expect(status.dataDir).toBe(path.resolve(tmpDir));
    expect(status.localTokenHint).toBe("configured");
    expect(status.serverUrl).toBeNull();
    expect(status.stats.shops).toBe(0);
    expect(isAgentConnected(db)).toBe(true);
    expect(events.some((e) => e.type === "agent.heartbeat")).toBe(true);

    // 2. studio_shop_upsert (create + update + activate) + list + get
    const createdShop = (await runStudioTool(
      "studio_shop_upsert",
      {
        shop_name: "Cedar & Brass Co",
        niche: "Solid wood desk accessories",
        voice: "Clear, practical, warm",
        brand_profile: "Hand-finished hardwood desk organization pieces.",
        seo_rules: "Front-load primary buyer noun phrase.",
        formatting_rules: "Short bullet specs.",
        banned_language: "luxury, guaranteed miracle",
        policy_footer: "Ships in plastic-free kraft packaging.",
        scene_design_theme: "Sunlit walnut studio desk with matte ceramics",
        pricing_markup_multiplier: 3,
        pricing_rounding: "99",
        scene_slots: [
          {
            id: "slot-hero",
            label: "Hero Desk Shot",
            mode: "auto",
            prompt: "",
            enabled: true,
          },
          {
            id: "slot-disabled",
            label: "Hidden Slot",
            mode: "custom",
            prompt: "Do not use",
            enabled: false,
          },
        ],
        activate: true,
      },
      ctx
    )) as any;
    expect(createdShop.action).toBe("created");
    const shopId = createdShop.shop.id as string;
    expect(createdShop.activeShopId).toBe(shopId);

    const updatedShop = (await runStudioTool(
      "studio_shop_upsert",
      {
        id: shopId,
        niche: "Walnut & cedar deskware",
      },
      ctx
    )) as any;
    expect(updatedShop.action).toBe("updated");
    expect(updatedShop.shop.shop_name).toBe("Cedar & Brass Co");
    expect(updatedShop.shop.niche).toBe("Walnut & cedar deskware");

    const shopList = (await runStudioTool("studio_shop_list", {}, ctx)) as any;
    expect(shopList.activeShopId).toBe(shopId);
    expect(shopList.shops).toHaveLength(1);

    const fetchedShop = (await runStudioTool("studio_shop_get", {}, ctx)) as any;
    expect(fetchedShop.id).toBe(shopId);
    expect(fetchedShop.policy_footer).toBe("Ships in plastic-free kraft packaging.");
    expect(fetchedShop.scene_slots).toHaveLength(1);
    expect(fetchedShop.scene_slots[0].id).toBe("slot-hero");
    expect(fetchedShop.raw_scene_slots).toHaveLength(2);
    expect(events.some((e) => e.type === "shop.updated")).toBe(true);

    // 3. Seed product with EXIF JPEGs (including pinned sizing image)
    const refJpeg = await makeJpegWithExif({ r: 160, g: 110, b: 70 });
    const sizeJpeg = await makeJpegWithExif({ r: 210, g: 205, b: 195 });
    const productDetail = await createProduct(db, {
      shopId,
      sourceUrl: "https://www.aliexpress.com/item/100500123456789.html",
      title: "Walnut Desk Organizer Tray",
      descriptionText: "Solid walnut valet tray, 24 x 14 x 2.5 cm.",
      quotationPrice: "15.00",
      dataDir: tmpDir,
      assetStore: ctx.assetStore,
      images: [
        { role: "main", buffer: refJpeg },
        { role: "description", buffer: sizeJpeg },
      ],
    });
    const productId = productDetail.product.id;
    const sizingImgId = productDetail.images[1].id;
    db.prepare("UPDATE products SET sizing_image_ids_json = ? WHERE id = ?").run(
      JSON.stringify([sizingImgId]),
      productId
    );

    const productList = (await runStudioTool(
      "studio_product_list",
      { status: "draft", search: "Walnut" },
      ctx
    )) as any;
    expect(productList.products).toHaveLength(1);
    expect(productList.products[0].id).toBe(productId);

    const productGet = (await runStudioTool(
      "studio_product_get",
      { productId },
      ctx
    )) as any;
    expect(productGet.product.id).toBe(productId);
    expect(productGet.images).toHaveLength(2);

    // 4. Build 48-tile contact sheet and confirm file exists on disk
    const contactSheet = (await runStudioTool(
      "studio_product_build_contact_sheet",
      { productId, allowRemoteFetch: false },
      ctx
    )) as any;
    expect(fs.existsSync(contactSheet.absolutePath)).toBe(true);
    expect(contactSheet.tilesCount).toBe(2);
    expect(contactSheet.width).toBeGreaterThan(0);
    expect(contactSheet.height).toBeGreaterThan(0);
    expect(contactSheet.publicUrl).toContain("/api/assets/");
    expect(contactSheet.sizingImages).toHaveLength(1);
    expect(fs.existsSync(contactSheet.sizingImages[0].absolutePath)).toBe(true);
    expect(events.some((e) => e.type === "product.updated")).toBe(true);

    // 5. Draft save returns Etsy/Google/Pinterest SEO scorecard & guidance
    const weakDraft = (await runStudioTool(
      "studio_draft_save",
      {
        productId,
        title: "Wood Tray",
        description: "Nice tray.",
        tags: ["tray"],
        category: "Home",
      },
      ctx
    )) as any;
    expect(weakDraft.qualityReport.score).toBeLessThan(85);
    expect(weakDraft.needsPolish).toBe(true);
    expect(weakDraft.guidance.length).toBeGreaterThan(0);

    const polishedDraft = (await runStudioTool(
      "studio_draft_save",
      {
        productId,
        title: "Walnut Desk Organizer Tray, Solid Wood Valet Catchall for Office Keys and Pens",
        description: [
          "Solid walnut desk organizer tray milled for keys, fountain pens, earbuds, and everyday office tools, measuring 24 x 14 x 2.5 cm.",
          "",
          "Key specifications:",
          "- Material: solid walnut wood with smooth satin finish",
          "- Dimensions: 24 x 14 x 2.5 cm",
          "- Care: wipe clean with a dry soft cloth",
          "- Included in the box: 1 walnut desk tray",
          "",
          "Ships in plastic-free kraft packaging.",
        ].join("\n"),
        tags: [
          "walnut desk tray",
          "wood valet tray",
          "office desk caddy",
          "solid wood catchall",
          "pen holder tray",
          "key bowl wood",
          "desk organizer wood",
          "wooden entry tray",
          "home office gift",
          "minimal desk tray",
          "mens valet tray",
          "everyday carry tray",
          "workspace storage",
        ],
        category: "Home & Living > Office > Office & Desk Storage > Desk Trays",
      },
      ctx
    )) as any;
    expect(polishedDraft.draft.version).toBe(2);
    expect(polishedDraft.qualityReport.score).toBeGreaterThanOrEqual(85);
    expect(polishedDraft.qualityReport.checks).toHaveLength(8);
    expect(polishedDraft.validationIssues).toEqual([]);
    expect(events.some((e) => e.type === "draft.saved")).toBe(true);

    // 6. Approve draft
    const approved = (await runStudioTool(
      "studio_draft_approve",
      { draftId: polishedDraft.draft.id },
      ctx
    )) as any;
    expect(approved.draft.review_status).toBe("approved");
    expect(approved.productStatus).toBe("approved");
    expect(events.some((e) => e.type === "draft.approved")).toBe(true);

    // 7. Prepare scene generation context
    const scenePrep = (await runStudioTool(
      "studio_scene_prepare",
      { productId },
      ctx
    )) as any;
    expect(scenePrep.scene_design_theme).toContain("Sunlit walnut studio desk");
    expect(scenePrep.scene_slots).toHaveLength(1);
    expect(scenePrep.listingTitle).toBe(polishedDraft.draft.title);
    expect(scenePrep.listingTitleSource).toBe("approved_draft");
    expect(fs.existsSync(scenePrep.referenceImage.absolutePath)).toBe(true);
    expect(scenePrep.sizingImages).toHaveLength(1);
    expect(scenePrep.instructions.tier1NativeImageGen.length).toBeGreaterThan(0);
    expect(scenePrep.instructions.tier2PromptPack.length).toBeGreaterThan(0);

    // 8. Import & scrub generated scene with EXIF metadata
    const rawScenePath = path.join(tmpDir, "generated-scene-with-exif.jpg");
    fs.writeFileSync(rawScenePath, await makeJpegWithExif({ r: 120, g: 90, b: 65 }));

    await expect(
      runStudioTool(
        "studio_scene_import_and_scrub",
        {
          productId,
          scenes: [
            { filePath: rawScenePath, presetKey: "slot-hero" },
            { filePath: path.join(tmpDir, "does-not-exist.jpg"), presetKey: "slot-2" },
          ],
        },
        ctx
      )
    ).rejects.toThrow(/Image file not found/);
    expect(getProductDetail(db, productId)?.variants).toHaveLength(0);

    const imported = (await runStudioTool(
      "studio_scene_import_and_scrub",
      {
        productId,
        scenes: [
          {
            filePath: rawScenePath,
            presetKey: "slot-hero",
            prompt: "Walnut desk tray on sunlit linen desk beside fountain pen.",
            altText: "Solid walnut desk organizer tray on warm wooden desk.",
            approved: true,
          },
        ],
      },
      ctx
    )) as any;
    expect(imported.importedCount).toBe(1);
    expect(imported.allCleanVerified).toBe(true);
    expect(imported.forensicsSummary[0].cleanVerified).toBe(true);
    expect(imported.forensicsSummary[0].beforeMetadataBytes).toBeGreaterThan(0);
    expect(imported.forensicsSummary[0].afterMetadataBytes).toBe(0);

    const storedSceneBytes = ctx.assetStore.readAsset(imported.variants[0].local_path);
    expect(storedSceneBytes.includes(Buffer.from(EXIF_MARKER_TEXT))).toBe(false);
    await expect(assertZeroMetadataAndC2PA(storedSceneBytes)).resolves.toBeUndefined();
    expect(events.some((e) => e.type === "scene.imported")).toBe(true);

    // 9. Save $0 I2I prompt pack
    const packResult = (await runStudioTool(
      "studio_scene_save_prompt_pack",
      {
        productId,
        mode: "manual_i2i",
        flowReferenceImageId: scenePrep.referenceImage.id,
        prompts: {
          analysis: {
            productType: "Walnut desk organizer tray",
            scaleAndSetting: "Compact 24 cm tray on standard office desk",
            rationale: "Matches verified sizing chart dimensions.",
          },
          flowPrompt: "Place the exact walnut desk tray on a sunlit oak studio desk.",
          prompts: [
            {
              id: "slot-hero",
              label: "Hero Desk Shot",
              prompt:
                "Photorealistic overhead three-quarter shot of the exact walnut desk tray on sunlit oak desk with ceramic mug.",
              referenceImageId: scenePrep.referenceImage.id,
            },
          ],
        },
      },
      ctx
    )) as any;
    expect(packResult.promptPack.mode).toBe("manual_i2i");
    expect(packResult.promptPack.prompts.prompts).toHaveLength(1);
    expect(events.some((e) => e.type === "prompt_pack.saved")).toBe(true);

    // 10. Task queue list / claim / update
    const [task1, task2] = enqueueTasks(db, [
      { shopId, productId, kind: "copywriting.create" },
      { shopId, productId, kind: "scene.generate" },
    ]);

    const listedQueued = (await runStudioTool("studio_tasks_list", {}, ctx)) as any;
    expect(listedQueued.statusFilter).toBe("queued");
    expect(listedQueued.count).toBe(2);

    const claimedSpecific = (await runStudioTool(
      "studio_tasks_claim",
      { taskId: task1.id },
      ctx
    )) as any;
    expect(claimedSpecific.claimed).toBe(true);
    expect(claimedSpecific.task.id).toBe(task1.id);
    expect(claimedSpecific.task.status).toBe("processing");

    const claimedNext = (await runStudioTool(
      "studio_tasks_claim",
      { shopId },
      ctx
    )) as any;
    expect(claimedNext.claimed).toBe(true);
    expect(claimedNext.task.id).toBe(task2.id);

    const noneLeft = (await runStudioTool("studio_tasks_claim", {}, ctx)) as any;
    expect(noneLeft.claimed).toBe(false);
    expect(noneLeft.task).toBeNull();

    const updatedTask = (await runStudioTool(
      "studio_tasks_update",
      {
        taskId: task1.id,
        status: "completed",
        progressPercent: 100,
        progressMessage: "Listing draft approved.",
        result: { draftId: polishedDraft.draft.id, score: polishedDraft.qualityReport.score },
      },
      ctx
    )) as any;
    expect(updatedTask.task.status).toBe("completed");
    expect(updatedTask.task.progress_percent).toBe(100);
    expect(updatedTask.task.result).toEqual({
      draftId: polishedDraft.draft.id,
      score: polishedDraft.qualityReport.score,
    });
    expect(events.filter((e) => e.type === "task.updated").length).toBeGreaterThanOrEqual(3);
  });

  it("wires all 16 tools via registerStudioTools and formats successes and errors as MCP text content", async () => {
    const handlers = new Map<
      string,
      {
        description: string;
        schemaKeys: string[];
        cb: (args: Record<string, unknown>) => Promise<McpToolResult>;
      }
    >();

    const mockServer: McpToolRegistrar = {
      tool(name, description, paramsSchema, cb) {
        handlers.set(name, {
          description,
          schemaKeys: Object.keys(paramsSchema),
          cb,
        });
      },
    };

    registerStudioTools(mockServer, ctx);

    expect(handlers.size).toBe(17);
    expect(handlers.has("studio_status")).toBe(true);
    expect(handlers.has("studio_product_prepare_bundle")).toBe(true);
    expect(handlers.has("studio_tasks_wait")).toBe(true);
    expect(handlers.get("studio_draft_save")?.schemaKeys).toContain("productId");

    const okResult = await handlers.get("studio_status")!.cb({
      agentName: "Mock MCP Client",
    });
    expect(okResult.isError).toBeUndefined();
    expect(okResult.content).toHaveLength(1);
    expect(okResult.content[0].type).toBe("text");
    const parsedOk = JSON.parse(okResult.content[0].text) as { agentConnected: boolean };
    expect(parsedOk.agentConnected).toBe(true);

    const errResult = await handlers.get("studio_product_get")!.cb({
      productId: "missing-product-id",
    });
    expect(errResult.isError).toBe(true);
    expect(errResult.content[0].type).toBe("text");
    const parsedErr = JSON.parse(errResult.content[0].text) as { error: string };
    expect(parsedErr.error).toMatch(/not found/i);

    const validationErr = await handlers.get("studio_shop_upsert")!.cb({});
    expect(validationErr.isError).toBe(true);
    expect(JSON.parse(validationErr.content[0].text).error).toMatch(/shop_name/i);
  });

  it("studio_tasks_wait falls back to SQLite polling to claim queued tasks and times out cleanly", async () => {
    const shop = createShop(db, { shop_name: "Wait Shop", niche: "Prints" });
    const created = await createProduct(db, {
      shopId: shop.id,
      title: "Linen Wall Print",
      images: [],
      autoQueueTask: false,
      assetStore: ctx.assetStore,
    });

    const timedOut = (await runStudioTool(
      "studio_tasks_wait",
      { agentName: "SQLite Timeout Agent", timeoutSeconds: 0.15 },
      ctx
    )) as any;
    expect(timedOut.mode).toBe("sqlite-poll");
    expect(timedOut.status).toBe("timeout");
    expect(timedOut.claimed).toBe(false);
    expect(timedOut.task).toBeNull();

    enqueueTasks(db, [
      {
        shopId: shop.id,
        productId: created.product.id,
        kind: "copywriting.create",
      },
    ]);

    const waited = (await runStudioTool(
      "studio_tasks_wait",
      { agentName: "SQLite Claim Agent", timeoutSeconds: 2, autoClaim: true },
      ctx
    )) as any;
    expect(waited.mode).toBe("sqlite-poll");
    expect(waited.status).toBe("task");
    expect(waited.claimed).toBe(true);
    expect(waited.task.status).toBe("processing");
    expect(waited.product?.id).toBe(created.product.id);
    expect(waited.product?.title).toBe("Linen Wall Print");
    expect(waited.shop?.shop_name).toBe("Wait Shop");
    expect(events.some((e) => e.type === "task.updated")).toBe(true);
  });

  it("studio_tasks_wait wakes immediately via live HTTP bridge when a server is running", async () => {
    const server = await startStudioServer({ dataDir: tmpDir, port: 0 });
    try {
      const shop = createShop(db, { shop_name: "HTTP Bridge Shop", niche: "Lighting" });
      const created = await createProduct(db, {
        shopId: shop.id,
        title: "Brass Table Lamp",
        images: [],
        autoQueueTask: false,
        assetStore: ctx.assetStore,
      });

      const waitPromise = runStudioTool(
        "studio_tasks_wait",
        {
          agentName: "Antigravity HTTP Bridge",
          capabilities: ["vision", "image_gen"],
          timeoutSeconds: 5,
          autoClaim: true,
        },
        ctx
      ) as Promise<any>;

      await new Promise((r) => setTimeout(r, 80));

      const statusRes = await fetch(`${server.url}/api/status`);
      expect(statusRes.ok).toBe(true);
      const statusBody = (await statusRes.json()) as {
        agentListening: boolean;
        agentListenerCount: number;
      };
      expect(statusBody.agentListening).toBe(true);
      expect(statusBody.agentListenerCount).toBe(1);

      const enqueueRes = await fetch(`${server.url}/api/tasks`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          shopId: shop.id,
          productIds: [created.product.id],
          kind: "scene.generate",
        }),
      });
      expect(enqueueRes.status).toBe(201);

      const result = await waitPromise;
      expect(result.mode).toBe("http-bridge");
      expect(result.status).toBe("task");
      expect(result.claimed).toBe(true);
      expect(result.task.kind).toBe("scene.generate");
      expect(result.task.status).toBe("processing");
      expect(result.product?.title).toBe("Brass Table Lamp");
      expect(result.shop?.shop_name).toBe("HTTP Bridge Shop");
    } finally {
      await server.close();
    }
  });
});
