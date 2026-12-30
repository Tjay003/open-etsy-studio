import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import zlib from "node:zlib";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  buildProductContactSheet,
  closeStudioDb,
  computeEvidenceFingerprint,
  computeMissingSlotIds,
  createAssetStore,
  createProduct,
  createShop,
  listProducts,
  openStudioDb,
  prepareEvidenceSheet,
  saveSceneVariant,
  updateProduct,
  type AssetStore,
  type EvidenceImageInput,
  type StudioDb,
} from "@open-etsy-studio/core";

function crc32(buf: Buffer): number {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i += 1) {
    c ^= buf[i]!;
    for (let k = 0; k < 8; k += 1) {
      c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
  }
  return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type: string, data: Buffer): Buffer {
  const typeBuf = Buffer.from(type, "ascii");
  const lenBuf = Buffer.alloc(4);
  lenBuf.writeUInt32BE(data.length, 0);
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0);
  return Buffer.concat([lenBuf, typeBuf, data, crcBuf]);
}

function makeTestImage(r: number, g: number, b: number, width = 32, height = 32): Buffer {
  const signature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 2; // RGB
  const rowSize = 1 + width * 3;
  const raw = Buffer.alloc(rowSize * height);
  for (let y = 0; y < height; y += 1) {
    const offset = y * rowSize;
    raw[offset] = 0; // filter none
    for (let x = 0; x < width; x += 1) {
      raw[offset + 1 + x * 3] = r;
      raw[offset + 2 + x * 3] = g;
      raw[offset + 3 + x * 3] = b;
    }
  }
  const idat = zlib.deflateSync(raw);
  return Buffer.concat([
    signature,
    pngChunk("IHDR", ihdr),
    pngChunk("IDAT", idat),
    pngChunk("IEND", Buffer.alloc(0)),
  ]);
}

describe("evidence sheet parallel pool, contact sheet cache, and missing slot counts", () => {
  let tmpDir: string;
  let db: StudioDb;
  let store: AssetStore;
  let shopId: string;

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "oes-evidence-cache-"));
    db = openStudioDb(path.join(tmpDir, "studio.db"));
    store = createAssetStore(tmpDir);
    shopId = createShop(db, { shop_name: "Perf Test Shop" }).id;
  });

  afterEach(() => {
    closeStudioDb(db);
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it("prepares evidence sheet in parallel with exact ordered manifest (1..N) and valid JPEG", async () => {
    const images: EvidenceImageInput[] = [];
    for (let i = 0; i < 12; i += 1) {
      images.push({
        id: `img_${String(i).padStart(2, "0")}`,
        role: i % 3 === 0 ? "description" : i % 3 === 1 ? "main" : "variation",
        sort_index: 12 - i,
        buffer: await makeTestImage((i * 20) % 255, 100, 150),
      });
    }

    const result = await prepareEvidenceSheet({
      productId: "prod_parallel",
      images,
      referenceImageId: "img_11",
      sizingImageIds: ["img_05", "img_02"],
      includeTileBuffers: true,
      allowRemoteFetch: false,
    });

    expect(result.mimeType).toBe("image/jpeg");
    expect(result.contactSheetBuffer.length).toBeGreaterThan(0);
    // JPEG SOI marker check
    expect(result.contactSheetBuffer[0]).toBe(0xff);
    expect(result.contactSheetBuffer[1]).toBe(0xd8);
    expect(result.manifest.total_images).toBe(12);
    expect(result.manifest.images).toHaveLength(12);
    expect(result.manifest.images.map((e) => e.position)).toEqual(
      Array.from({ length: 12 }, (_, i) => i + 1)
    );
    expect(result.manifest.images[0]?.id).toBe("img_11");
    expect(result.manifest.images[0]?.reference).toBe(true);
    expect(result.manifest.images.slice(1, 3).every((e) => e.sizing)).toBe(true);
    expect(result.tileBuffers?.map((t) => t.position)).toEqual(
      Array.from({ length: 12 }, (_, i) => i + 1)
    );
    expect(result.tileBuffers?.map((t) => t.id)).toEqual(
      result.manifest.images.map((e) => e.id)
    );
  });

  it("caches contact sheet on repeat calls and invalidates when reference or sizing IDs change", async () => {
    const img1 = await makeTestImage(220, 40, 40);
    const img2 = await makeTestImage(40, 220, 40);
    const img3 = await makeTestImage(40, 40, 220);

    const detail = await createProduct(db, {
      shopId,
      title: "Cached Sheet Lamp",
      assetStore: store,
      downloadRemoteImages: false,
      images: [
        { role: "main", sort_index: 0, buffer: img1 },
        { role: "main", sort_index: 1, buffer: img2 },
        { role: "description", sort_index: 2, buffer: img3 },
      ],
    });

    const productId = detail.product.id;
    const [firstImg, secondImg, thirdImg] = detail.images;

    const first = await buildProductContactSheet(db, productId, {
      assetStore: store,
      allowRemoteFetch: false,
    });
    expect(first.cached).toBe(false);
    expect(first.tilesCount).toBe(3);

    const metaPath = `shops/${shopId}/products/${productId}/evidence/contact-sheet.meta.json`;
    expect(store.assetExists(metaPath)).toBe(true);
    const metaFirst = JSON.parse(store.readAsset(metaPath).toString("utf8")) as {
      fingerprint: string;
    };
    const expectedFp = computeEvidenceFingerprint(
      detail.images.map((i) => ({
        id: i.id,
        role: i.role,
        sort_index: i.sort_index,
        local_path: i.local_path,
        remote_url: i.remote_url,
        variation_name: i.variation_name,
      })),
      detail.product.reference_image_id,
      detail.product.sizing_image_ids
    );
    expect(metaFirst.fingerprint).toBe(expectedFp);

    // Repeat call hits cache.
    const second = await buildProductContactSheet(db, productId, {
      assetStore: store,
      allowRemoteFetch: false,
    });
    expect(second.cached).toBe(true);
    expect(second.manifest).toEqual(first.manifest);
    expect(second.width).toBe(first.width);
    expect(second.height).toBe(first.height);

    // Changing reference_image_id invalidates cache.
    updateProduct(db, productId, { reference_image_id: secondImg!.id });
    const afterRefChange = await buildProductContactSheet(db, productId, {
      assetStore: store,
      allowRemoteFetch: false,
    });
    expect(afterRefChange.cached).toBe(false);
    expect(afterRefChange.manifest.images[0]?.id).toBe(secondImg!.id);

    // Repeat after ref change hits cache again.
    const afterRefCached = await buildProductContactSheet(db, productId, {
      assetStore: store,
      allowRemoteFetch: false,
    });
    expect(afterRefCached.cached).toBe(true);

    // Changing sizing_image_ids invalidates cache.
    updateProduct(db, productId, { sizing_image_ids: [thirdImg!.id] });
    const afterSizingChange = await buildProductContactSheet(db, productId, {
      assetStore: store,
      allowRemoteFetch: false,
    });
    expect(afterSizingChange.cached).toBe(false);
    expect(afterSizingChange.sizingImages.map((s) => s.id)).toEqual([thirdImg!.id]);

    // forceRebuild bypasses cache.
    const forced = await buildProductContactSheet(db, productId, {
      assetStore: store,
      allowRemoteFetch: false,
      forceRebuild: true,
    });
    expect(forced.cached).toBe(false);
    expect(firstImg?.id).toBeTruthy();
  });

  it("computes missing slot IDs accurately in computeMissingSlotIds and listProducts", async () => {
    const slots = [
      { id: "hero" },
      { id: "lifestyle" },
      { id: "scale" },
      { id: "detail" },
    ];

    expect(computeMissingSlotIds(slots, [])).toEqual([
      "hero",
      "lifestyle",
      "scale",
      "detail",
    ]);
    expect(computeMissingSlotIds(slots, [{ preset_key: "lifestyle" }])).toEqual([
      "hero",
      "scale",
      "detail",
    ]);
    expect(
      computeMissingSlotIds(slots, [
        { preset_key: "lifestyle" },
        { preset_key: null },
      ])
    ).toEqual(["scale", "detail"]);
    expect(
      computeMissingSlotIds(slots, [
        { preset_key: "unknown-slot" },
        { preset_key: "detail" },
      ])
    ).toEqual(["lifestyle", "scale"]);
    expect(
      computeMissingSlotIds(slots, [
        { preset_key: "hero" },
        { preset_key: "lifestyle" },
        { preset_key: "scale" },
        { preset_key: "detail" },
      ])
    ).toEqual([]);

    const customShop = createShop(db, {
      shop_name: "Slot Tracking Shop",
      scene_slots: [
        { id: "s1", label: "Hero", role: "Hero", mode: "custom", prompt: "Hero prompt", enabled: true },
        { id: "s2", label: "Angle", role: "Angle", mode: "custom", prompt: "Angle prompt", enabled: true },
        { id: "s3", label: "Detail", role: "Detail", mode: "custom", prompt: "Detail prompt", enabled: true },
        { id: "s4", label: "Disabled", role: "Extra", mode: "custom", prompt: "Off", enabled: false },
      ],
    });

    const detail = await createProduct(db, {
      shopId: customShop.id,
      title: "Slot Product",
      assetStore: store,
      downloadRemoteImages: false,
      images: [{ role: "main", sort_index: 0, buffer: await makeTestImage(100, 120, 140) }],
    });

    const sceneBuf = makeTestImage(180, 180, 180);
    await saveSceneVariant(db, {
      productId: detail.product.id,
      assetStore: store,
      buffer: sceneBuf,
      presetKey: "s2",
      approved: true,
    });
    await saveSceneVariant(db, {
      productId: detail.product.id,
      assetStore: store,
      buffer: sceneBuf,
      presetKey: null,
      approved: true,
    });
    await saveSceneVariant(db, {
      productId: detail.product.id,
      assetStore: store,
      buffer: sceneBuf,
      presetKey: "s3",
      approved: false,
    });

    const list = listProducts(db, { shopId: customShop.id });
    expect(list.products).toHaveLength(1);
    const summary = list.products[0]!;
    expect(summary.expectedSceneCount).toBe(3);
    expect(summary.approvedSceneCount).toBe(2);
    expect(summary.missingSlotIds).toEqual(["s3"]);
    expect(summary.missingSceneCount).toBe(1);
  });
});
