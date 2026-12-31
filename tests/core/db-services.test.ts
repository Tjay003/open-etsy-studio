import fs from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  approveDraft,
  assertZeroMetadataAndC2PA,
  buildExportRows,
  buildFlowAgentBrief,
  buildProductContactSheet,
  bulkApproveDrafts,
  bulkDeleteForever,
  bulkSetListed,
  bulkSetTrashed,
  cancelAllQueuedTasks,
  claimNextTask,
  claimTask,
  clearTaskHistory,
  cloneProductToShop,
  closeStudioDb,
  ConflictError,
  copyShopSceneSlots,
  createAssetStore,
  createProduct,
  createShop,
  deleteSceneVariant,
  enqueueTasks,
  getActiveShop,
  getDefaultRepoRoot,
  getOrCreatePairingToken,
  getProductDetail,
  getPromptPack,
  importSceneFromFilePath,
  isAgentConnected,
  isAppsScriptWebhookUrl,
  isSetupCompleted,
  listProducts,
  listShops,
  listTasks,
  markSetupCompleted,
  migrateDataDir,
  openStudioDb,
  readServerDiscovery,
  readStudioConfig,
  removeServerDiscovery,
  reorderScenes,
  resetBuilt,
  resolveDataDir,
  resolveSafePath,
  retryTask,
  saveAgentHeartbeat,
  saveDraft,
  writeStudioConfig,
  savePromptPack,
  updateDraft,
  updateSceneVariant,
  updateShop,
  updateTask,
  ValidationError,
  writeServerDiscovery,
  type StudioDb,
} from "@open-etsy-studio/core";

const coreRequire = createRequire(new URL("../../packages/core/package.json", import.meta.url));
const sharp = coreRequire("sharp") as any;

async function makeJpegWithExif(): Promise<Buffer> {
  const base = await sharp({
    create: { width: 48, height: 48, channels: 3, background: { r: 180, g: 130, b: 95 } },
  })
    .jpeg({ quality: 90 })
    .toBuffer();
  const payload = Buffer.from("Exif\x00\x00CAMERAGPSDATA");
  const seg = Buffer.alloc(4 + payload.length);
  seg[0] = 0xff;
  seg[1] = 0xe1;
  seg.writeUInt16BE(payload.length + 2, 2);
  payload.copy(seg, 4);
  return Buffer.concat([base.subarray(0, 2), seg, base.subarray(2)]);
}

describe("asset-store & server discovery", () => {
  let tmpDir: string;

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "oes-asset-test-"));
  });

  afterEach(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it("rejects path traversal, absolute paths, null bytes, and escaping symlinks", () => {
    const store = createAssetStore(tmpDir);
    expect(() => resolveSafePath(store.assetsDir, "../secret.txt")).toThrow(ValidationError);
    expect(() => resolveSafePath(store.assetsDir, "/etc/passwd")).toThrow(ValidationError);
    expect(() => resolveSafePath(store.assetsDir, "a/../../secret.txt")).toThrow(ValidationError);
    expect(() => resolveSafePath(store.assetsDir, "foo\0bar.jpg")).toThrow(ValidationError);

    const outside = path.join(tmpDir, "outside.txt");
    fs.writeFileSync(outside, "nope");
    let symlinkCreated = false;
    try {
      fs.symlinkSync(outside, path.join(store.assetsDir, "escape.txt"));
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
      expect(() => resolveSafePath(store.assetsDir, "escape.txt")).toThrow(ValidationError);
    }

    const rel = store.writeAsset("shops/s1/test.txt", Buffer.from("hello"));
    expect(store.readAsset(rel).toString()).toBe("hello");
    const copied = store.copyAsset(rel, "shops/s2/test.txt");
    expect(store.assetExists(copied)).toBe(true);
    expect(store.deletePrefix("shops/s1")).toBe(1);
    expect(store.assetExists(rel)).toBe(false);
  });

  it("writes, reads, and removes server.json discovery file", () => {
    const info = {
      url: "http://127.0.0.1:4321",
      port: 4321,
      pid: process.pid,
      token: "tok123",
      startedAt: new Date().toISOString(),
    };
    writeServerDiscovery(info, tmpDir);
    expect(readServerDiscovery(tmpDir)).toEqual(info);
    removeServerDiscovery(tmpDir);
    expect(readServerDiscovery(tmpDir)).toBeNull();
  });
});

describe("node:sqlite services end-to-end", () => {
  let tmpDir: string;
  let db: StudioDb;

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "oes-db-test-"));
    db = openStudioDb(tmpDir);
  });

  afterEach(() => {
    closeStudioDb(db);
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it("manages settings, pairing tokens, agent heartbeat, and multi-shop rules", () => {
    expect(isSetupCompleted(db)).toBe(false);
    const tok1 = getOrCreatePairingToken(db);
    expect(tok1.length).toBeGreaterThanOrEqual(32);
    expect(getOrCreatePairingToken(db)).toBe(tok1);

    markSetupCompleted(db, true);
    expect(isSetupCompleted(db)).toBe(true);

    expect(isAgentConnected(db)).toBe(false);
    saveAgentHeartbeat(db, { agentName: "Antigravity", capabilities: ["image_gen"] });
    expect(isAgentConnected(db)).toBe(true);
    expect(
      isAgentConnected(db, { now: new Date(Date.now() + 11 * 60 * 1000) })
    ).toBe(false);

    const s1 = createShop(db, {
      shop_name: "Timber Goods",
      niche: "Wood deskware",
      pricing_markup_multiplier: 3,
      pricing_rounding: "99",
      scene_design_theme: "Warm walnut studio",
    });
    const s2 = createShop(db, { shop_name: "Stone Studio" });
    expect(listShops(db)).toHaveLength(2);
    expect(getActiveShop(db)?.id).toBe(s1.id);

    const updatedS1 = updateShop(db, s1.id, {
      policy_footer: "Packed with recycled kraft padding.",
    });
    expect(updatedS1.policy_footer).toContain("kraft padding");

    const copied = copyShopSceneSlots(db, s1.id, s2.id);
    expect(copied.scene_design_theme).toBe("Warm walnut studio");
    expect(copied.scene_slots).toEqual(s1.scene_slots);
  });

  it("handles products, drafts, scenes, cloning, contact sheet, export rows, reset, and task queue", async () => {
    const shop1 = createShop(db, {
      shop_name: "Timber Goods",
      pricing_markup_multiplier: 3,
      pricing_rounding: "99",
    });
    const shop2 = createShop(db, { shop_name: "Modern Desk Co" });
    const sampleImg = await makeJpegWithExif();

    const created = await createProduct(db, {
      shopId: shop1.id,
      sourceUrl: "https://www.aliexpress.com/item/100500999888777.html?spm=test",
      title: "Walnut Desk Lamp",
      descriptionText: "Solid walnut frame, 42 cm height.",
      quotationPrice: "20.00",
      dataDir: tmpDir,
      autoQueueTask: true,
      images: [
        { role: "main", buffer: sampleImg },
        { role: "description", buffer: sampleImg },
      ],
    });

    expect(created.product.item_number).toBe(1);
    expect(created.product.source_key).toBe("100500999888777");
    expect(created.images).toHaveLength(2);
    expect(created.product.reference_image_id).toBe(created.images[0].id);

    const list1 = listProducts(db, { shopId: shop1.id, status: "all" });
    expect(list1.counts).toEqual({ all: 1, draft: 1, approved: 0, published: 0, trashed: 0 });
    expect(list1.nextItemNumber).toBe(2);
    expect(list1.products[0].resolvedPrice?.formatted).toBe("60.99");

    // Draft save + SEO report + update + approve
    const savedDraft = saveDraft(db, {
      productId: created.product.id,
      title: "Walnut Desk Lamp with Brass Switch for Modern Home Office",
      description:
        "This walnut desk lamp features a weighted brass base and directional shade for focused study or evening reading.\n\nMaterials & Dimensions: 42 cm tall, 18 cm base diameter.\n\nCare: Wipe clean with a dry cloth. Packed safely in protective foam for shipping.",
      tags: [
        "walnut desk lamp",
        "mid century lamp",
        "modern table lamp",
        "warm bedside light",
        "office reading lamp",
        "minimalist lighting",
        "wood accent lamp",
        "study room decor",
        "architect lamp gift",
        "brass switch lamp",
        "architect desk light",
        "scandi bedside lamp",
        "home studio light",
      ],
      category: "Home & Living > Lighting > Table Lamps",
    });
    expect(savedDraft.draft.version).toBe(1);
    expect(savedDraft.qualityReport.score).toBe(100);

    const updatedDraft = updateDraft(db, savedDraft.draft.id, {
      title: "Walnut Desk Lamp Brass Switch Mid Century Office Light",
    });
    expect(updatedDraft.draft.title).toContain("Mid Century");

    const approved = approveDraft(db, savedDraft.draft.id);
    expect(approved.productStatus).toBe("approved");
    bulkSetListed(db, [created.product.id], true);
    expect(getProductDetail(db, created.product.id)?.product.status).toBe("published");
    // Re-approving a draft keeps a published product listed
    expect(approveDraft(db, savedDraft.draft.id).productStatus).toBe("published");

    // Scene import from disk + EXIF scrub + reorder + alt text + prompt pack
    const rawFile = path.join(tmpDir, "agent-scene.jpg");
    fs.writeFileSync(rawFile, sampleImg);
    const scene1 = await importSceneFromFilePath(db, {
      productId: created.product.id,
      filePath: rawFile,
      presetKey: "marble_wood_hero",
      dataDir: tmpDir,
    });
    const scene2 = await importSceneFromFilePath(db, {
      productId: created.product.id,
      filePath: rawFile,
      presetKey: "desk_flat_lay",
      dataDir: tmpDir,
    });
    expect(scene1.position).toBe(1);
    expect(scene2.position).toBe(2);
    expect(scene1.forensics?.clean_verified).toBe(true);

    const store = createAssetStore(tmpDir);
    await expect(
      assertZeroMetadataAndC2PA(store.readAsset(scene1.local_path))
    ).resolves.toBeUndefined();

    const reordered = reorderScenes(db, created.product.id, [scene2.id, scene1.id]);
    expect(reordered[0].id).toBe(scene2.id);
    expect(reordered[0].position).toBe(1);

    updateSceneVariant(db, scene2.id, { alt_text: "" });
    updateSceneVariant(db, scene1.id, { alt_text: "Custom hero alt" });

    savePromptPack(db, {
      productId: created.product.id,
      mode: "manual_i2i",
      flowReferenceImageId: created.images[0].id,
      prompts: { flowPrompt: "Warm oak desk", prompts: [{ id: "1", label: "Hero", prompt: "On oak desk" }] },
    });
    expect(getPromptPack(db, created.product.id)?.mode).toBe("manual_i2i");

    // Contact sheet
    const sheet = await buildProductContactSheet(db, created.product.id, {
      dataDir: tmpDir,
      allowRemoteFetch: false,
    });
    expect(sheet.tilesCount).toBe(2);
    expect(fs.existsSync(sheet.absolutePath)).toBe(true);

    // Export rows
    const exportRows = buildExportRows(db, [created.product.id]);
    expect(exportRows).toHaveLength(1);
    expect(exportRows[0].price).toBe("60.99");
    expect(exportRows[0].photos).toHaveLength(2);
    expect(exportRows[0].photos[0].fileName).toBe("01-main.jpg");
    expect(exportRows[0].photos[0].altText).toBe("");
    expect(exportRows[0].photos[1].altText).toBe("Custom hero alt");
    expect(exportRows[0].photos[0].storagePath.startsWith("/api/assets/")).toBe(true);

    // Clone to shop2 + sibling overlap detection
    const cloned = cloneProductToShop(db, created.product.id, shop2.id, {
      dataDir: tmpDir,
    });
    expect(cloned.product.shop_id).toBe(shop2.id);
    expect(cloned.product.origin_product_id).toBe(created.product.id);
    expect(cloned.images).toHaveLength(2);
    expect(cloned.images[0].local_path).not.toBe(created.images[0].local_path);
    expect(store.assetExists(cloned.images[0].local_path!)).toBe(true);

    const overlapCheck = saveDraft(db, {
      productId: cloned.product.id,
      title: "Walnut Desk Lamp Brass Switch Mid Century Study",
      description: "Another lamp description with dimensions 42 cm.\nCare: dry cloth.",
      tags: ["walnut desk lamp", "mid century lamp", "modern table lamp", "warm bedside light", "office reading lamp", "minimalist lighting"],
      category: "Home & Living > Lighting > Table Lamps",
    });
    expect(overlapCheck.siblingOverlap?.shopProfileId).toBe(shop1.id);

    // Delete single scene
    expect(deleteSceneVariant(db, scene1.id, { dataDir: tmpDir }).deleted).toBe(true);
    expect(store.assetExists(scene1.local_path)).toBe(false);

    // Task queue lifecycle
    const queued = enqueueTasks(db, [
      { shopId: shop1.id, productId: created.product.id, kind: "scene.generate" },
    ]);
    const claimed = claimNextTask(db, { shopId: shop1.id });
    expect(claimed).not.toBeNull();
    expect(() => claimTask(db, claimed!.id)).toThrow(ConflictError);
    updateTask(db, claimed!.id, {
      status: "completed",
      progressPercent: 100,
      result: { ok: true },
    });
    expect(cancelAllQueuedTasks(db, shop1.id)).toBe(1);
    expect(queued[0].status).toBe("queued");
    expect(clearTaskHistory(db, shop1.id)).toBeGreaterThanOrEqual(1);
    expect(listTasks(db, { shopId: shop1.id })).toHaveLength(0);

    // Reset built keeps product & raw photos, removes drafts/scenes/evidence
    const afterReset = resetBuilt(db, created.product.id, { dataDir: tmpDir });
    expect(afterReset.product.status).toBe("draft");
    expect(afterReset.images).toHaveLength(2);
    expect(afterReset.drafts).toHaveLength(0);
    expect(afterReset.variants).toHaveLength(0);
    expect(afterReset.contactSheet?.exists).toBe(false);

    // Trash & delete forever
    expect(bulkSetTrashed(db, [cloned.product.id], true)).toBe(1);
    expect(listProducts(db, { shopId: shop2.id, status: "trashed" }).counts.trashed).toBe(1);
    expect(bulkDeleteForever(db, [created.product.id, cloned.product.id], { dataDir: tmpDir })).toBe(2);
    expect(listProducts(db).counts.all).toBe(0);
  });

  it("supports storage config priority, data migration, new shop fields, bulkApproveDrafts, retryTask, and Flow brief", async () => {
    const prevCfg = process.env.OPEN_ETSY_STUDIO_CONFIG_PATH;
    const prevDataEnv = process.env.OPEN_ETSY_STUDIO_DATA_DIR;
    const cfgPath = path.join(tmpDir, "cfg", "config.json");
    process.env.OPEN_ETSY_STUDIO_CONFIG_PATH = cfgPath;
    delete process.env.OPEN_ETSY_STUDIO_DATA_DIR;

    try {
      expect(getDefaultRepoRoot().length).toBeGreaterThan(0);
      const customDir = path.join(tmpDir, "custom-studio-data");
      writeStudioConfig({ dataDir: customDir, exportDir: path.join(tmpDir, "exports") });
      expect(readStudioConfig().dataDir).toBe(path.resolve(customDir));
      expect(resolveDataDir()).toBe(path.resolve(customDir));
      expect(resolveDataDir(path.join(tmpDir, "flag-dir"))).toBe(
        path.resolve(path.join(tmpDir, "flag-dir"))
      );

      // Migrate copy test
      const srcDir = path.join(tmpDir, "mig-src");
      const dstDir = path.join(tmpDir, "mig-dst");
      fs.mkdirSync(path.join(srcDir, "assets"), { recursive: true });
      fs.writeFileSync(path.join(srcDir, "studio.db"), "db-bytes");
      fs.writeFileSync(path.join(srcDir, "assets", "sample.txt"), "asset");
      const mig = migrateDataDir(srcDir, dstDir, "copy");
      expect(mig.copiedDb).toBe(true);
      expect(mig.copiedAssets).toBe(true);
      expect(fs.existsSync(path.join(dstDir, "studio.db"))).toBe(true);
      expect(fs.existsSync(path.join(dstDir, "assets", "sample.txt"))).toBe(true);

      // Shop rules parity fields & webhook validation
      expect(isAppsScriptWebhookUrl("https://script.google.com/macros/s/abc123/exec")).toBe(true);
      expect(isAppsScriptWebhookUrl("https://evil.example.com/macros/s/abc123/exec")).toBe(false);
      expect(() =>
        createShop(db, {
          shop_name: "Bad Hook",
          google_sheets_webhook_url: "https://example.com/hook",
        })
      ).toThrow();

      const shop = createShop(db, {
        shop_name: "Parity Shop",
        tagline: "Warm home accents",
        require_policy_footer: true,
        policy_footer: "Ships in 2 days.",
        next_item_number: 42,
        google_sheets_webhook_url: "https://script.google.com/macros/s/test123/exec",
      });
      expect(shop.tagline).toBe("Warm home accents");
      expect(shop.require_policy_footer).toBe(true);
      expect(shop.next_item_number).toBe(42);

      const prod = await createProduct(db, {
        shopId: shop.id,
        title: "Brass Candle Holder",
        dataDir: tmpDir,
      });
      expect(prod.product.item_number).toBe(42);

      const draftRes = saveDraft(db, {
        productId: prod.product.id,
        title: "Minimalist Brass Candle Holder",
        description: "Solid brass taper candle holder.\n\nShips in 2 days.",
        tags: ["brass candle holder", "minimalist decor"],
        category: "Home & Living > Candles",
        evidence: [
          {
            id: "ev-1",
            field: "material",
            value: "brass",
            kind: "supplier_fact",
            source_path: null,
            excerpt: "Solid brass",
          },
        ],
      });
      expect(draftRes.draft.evidence).toHaveLength(1);

      const approved = bulkApproveDrafts(db, [prod.product.id, "missing-id"]);
      expect(approved.approvedIds).toEqual([prod.product.id]);
      expect(approved.skippedIds).toEqual(["missing-id"]);

      const [t] = enqueueTasks(db, [
        { shopId: shop.id, productId: prod.product.id, kind: "copywriting.tweak" },
      ]);
      updateTask(db, t!.id, { status: "failed", errorMessage: "boom" });
      const retried = retryTask(db, t!.id);
      expect(retried.id).not.toBe(t!.id);
      expect(retried.status).toBe("queued");

      const brief = buildFlowAgentBrief({
        productTitle: "Brass Candle Holder",
        prompts: [{ id: "scene-1", label: "Hero", prompt: "Warm oak tabletop" }],
      });
      expect(brief.allInOnePrompt).toContain("Strict Product Lock");
      expect(brief.videoPrompt).toContain("Brass Candle Holder");
    } finally {
      if (prevCfg === undefined) delete process.env.OPEN_ETSY_STUDIO_CONFIG_PATH;
      else process.env.OPEN_ETSY_STUDIO_CONFIG_PATH = prevCfg;
      if (prevDataEnv === undefined) delete process.env.OPEN_ETSY_STUDIO_DATA_DIR;
      else process.env.OPEN_ETSY_STUDIO_DATA_DIR = prevDataEnv;
    }
  });
});
