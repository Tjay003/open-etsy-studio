import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  ALT_TEXT_MAX,
  applyPricingRounding,
  cleanProductSourceUrl,
  defaultAltText,
  evaluateListingQuality,
  evaluateSiblingOverlap,
  extractAliExpressId,
  formatItemNumber,
  formatPricingRuleSummary,
  galleryFileName,
  hasValidEtsyTagCharacters,
  isProductListed,
  normalizePricingRounding,
  orderGalleryPhotos,
  parseItemNumber,
  parseQuotationPrice,
  planBulkListedUpdates,
  planMissingGalleryPositions,
  resolveAltText,
  resolveExportPrice,
  resolveListedToggleStatus,
  resolveListingPrice,
  resolveStatusAfterDraftApproval,
  sceneLabel,
  validateCopywritingDraft,
} from "@open-etsy-studio/core/browser";

describe("pricing domain", () => {
  it("parses quotation prices and rejects invalid strings", () => {
    expect(parseQuotationPrice("$12.50")).toBe(12.5);
    expect(parseQuotationPrice("1,250.00")).toBe(1250);
    expect(parseQuotationPrice("0")).toBeNull();
    expect(parseQuotationPrice("abc")).toBeNull();
  });

  it("applies rounding rules and resolves custom vs auto prices", () => {
    expect(applyPricingRounding(41.23, "99")).toBe(41.99);
    expect(applyPricingRounding(41.23, "95")).toBe(41.95);
    expect(applyPricingRounding(41.6, "whole")).toBe(42);
    expect(applyPricingRounding(41.236, "none")).toBe(41.24);

    expect(
      resolveListingPrice({
        quotationPrice: "15.00",
        markupMultiplier: 3,
        rounding: "99",
      })
    ).toEqual({ amount: 45.99, formatted: "45.99", source: "auto" });

    expect(
      resolveListingPrice({
        quotationPrice: "15.00",
        customListingPrice: "59.00",
        markupMultiplier: 3,
        rounding: "99",
      })
    ).toEqual({ amount: 59, formatted: "59.00", source: "custom" });

    expect(
      resolveExportPrice({
        quotationPrice: "15.00",
        markupMultiplier: null,
      })
    ).toBe("15.00");

    expect(normalizePricingRounding("99")).toBe("99");
    expect(normalizePricingRounding("bad")).toBe("none");
    expect(formatPricingRuleSummary(3.5, "95")).toBe("3.5x (.95)");
  });
});

describe("listed-status domain", () => {
  it("resolves transitions and preserves published status on draft approval", () => {
    expect(isProductListed("published")).toBe(true);
    expect(isProductListed("approved")).toBe(false);
    expect(resolveListedToggleStatus({ nextListed: true, hasApprovedDraft: false })).toBe("published");
    expect(resolveListedToggleStatus({ nextListed: false, hasApprovedDraft: true })).toBe("approved");
    expect(resolveListedToggleStatus({ nextListed: false, hasApprovedDraft: false })).toBe("draft");
    expect(resolveStatusAfterDraftApproval("published")).toBe("published");
    expect(resolveStatusAfterDraftApproval("draft")).toBe("approved");

    const updates = planBulkListedUpdates(
      [
        { id: "a", status: "draft", hasApprovedDraft: false },
        { id: "b", status: "published", trashed_at: "2026-01-01", hasApprovedDraft: true },
        { id: "c", status: "approved", hasApprovedDraft: true },
      ],
      ["a", "b", "c"],
      false
    );
    expect(updates).toEqual([
      { id: "a", previousStatus: "draft", nextStatus: "draft" },
      { id: "c", previousStatus: "approved", nextStatus: "approved" },
    ]);
  });
});

describe("photo-order & alt-text domain", () => {
  it("orders approved photos deterministically and plans missing positions", () => {
    const ordered = orderGalleryPhotos([
      { id: "c", approved: true, position: null, created_at: "2026-01-02" },
      { id: "b", approved: true, position: 2, created_at: "2026-01-01" },
      { id: "u", approved: false, position: 1, created_at: "2026-01-01" },
      { id: "a", approved: true, position: 1, created_at: "2026-01-03" },
    ]);
    expect(ordered.map((x) => x.id)).toEqual(["a", "b", "c"]);

    expect(
      planMissingGalleryPositions([
        { id: "a", approved: true, position: 2, created_at: "2026-01-01" },
        { id: "b", approved: true, position: null, created_at: "2026-01-02" },
        { id: "c", approved: true, position: null, created_at: "2026-01-01" },
      ])
    ).toEqual([
      { id: "c", position: 3 },
      { id: "b", position: 4 },
    ]);

    expect(sceneLabel("marble_wood_hero", 1)).toBe("Marble & wood hero");
    expect(sceneLabel(null, 1)).toBe("main photo");
    expect(galleryFileName(1, "Marble & wood hero", "jpg")).toBe("01-main.jpg");
    expect(galleryFileName(2, "Marble & wood hero", "jpg")).toBe("02-marble-wood-hero.jpg");
  });

  it("resolves default, blank, custom, and truncated alt text", () => {
    expect(
      defaultAltText({
        listingTitle: "Handcrafted Walnut Desk Lamp",
        presetKey: "desk_flat_lay",
        position: 2,
      })
    ).toBe("Handcrafted Walnut Desk Lamp – Desk flat-lay");

    expect(
      resolveAltText("", { listingTitle: "Lamp", presetKey: null, position: 1 })
    ).toBe("");
    expect(
      resolveAltText("  Custom alt  ", { listingTitle: "Lamp", presetKey: null, position: 1 })
    ).toBe("Custom alt");

    const longTitle = "Handcrafted Solid Walnut Table Lamp ".repeat(12);
    const alt = defaultAltText({ listingTitle: longTitle, presetKey: null, position: 3 });
    expect(alt.length).toBeLessThanOrEqual(ALT_TEXT_MAX);
    expect(alt.endsWith("photo 3")).toBe(true);
  });
});

describe("item-numbering domain", () => {
  it("formats, parses, and normalizes AliExpress URLs", () => {
    expect(formatItemNumber(7)).toBe("#007");
    expect(formatItemNumber(1234)).toBe("#1234");
    expect(parseItemNumber("#042")).toBe(42);
    expect(parseItemNumber("invalid")).toBeNull();
    expect(
      extractAliExpressId("https://www.aliexpress.com/item/1005001234567890.html?spm=abc")
    ).toBe("1005001234567890");
    expect(
      cleanProductSourceUrl("https://m.aliexpress.com/item/1005001234567890.html?foo=bar")
    ).toBe("https://www.aliexpress.com/item/1005001234567890.html");
  });
});

describe("quality-eval, etsy-rules, and sibling-overlap", () => {
  it("scores a strong Etsy listing >= 85 and catches clichés / duplicate tags", () => {
    const goodTags = [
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
    ];
    const good = evaluateListingQuality({
      title: "Walnut Desk Lamp with Brass Switch for Modern Home Office",
      description:
        "This walnut desk lamp features a weighted brass base and directional shade for focused study or evening reading.\n\nMaterials & Dimensions: 42 cm tall, 18 cm base diameter.\n\nCare: Wipe clean with a dry cloth. Packed safely in protective foam for shipping.",
      tags: goodTags,
      category: "Home & Living > Lighting > Table Lamps",
      evidenceCount: 4,
    });
    expect(good.score).toBe(100);
    expect(good.grade).toBe("High-Ticket Ready");

    const weak = evaluateListingQuality({
      title: "Stunning Piece Walnut Walnut Lamp | Sale",
      description: "Welcome to our shop! Elevate your space with this must-have item.",
      tags: ["Table Lamps", "lamp"],
      category: "Home & Living > Lighting > Table Lamps",
      evidenceCount: 0,
    });
    expect(weak.score).toBeLessThan(65);
    expect(weak.grade).toBe("Needs Polish");
  });

  it("validates Etsy tag rules and banned phrases", () => {
    expect(hasValidEtsyTagCharacters("walnut desk lamp")).toBe(true);
    expect(hasValidEtsyTagCharacters("-leading-dash")).toBe(false);
    expect(hasValidEtsyTagCharacters("bad!tag")).toBe(false);

    const issues = validateCopywritingDraft(
      {
        title: "Lamp & Shade & Stand",
        description: "According to supplier specifications, it is forbidden phrase.",
        tags: ["ok tag", "ok tag", "too long tag name over twenty"],
        category: "",
      },
      { bannedLanguage: "forbidden phrase" }
    );
    const codes = issues.map((i) => i.code);
    expect(codes).toContain("title_symbol_repeated");
    expect(codes).toContain("source_attribution_in_copy");
    expect(codes).toContain("shop_banned_phrase_in_copy");
    expect(codes).toContain("missing_category");
    expect(codes).toContain("duplicate_tag");
    expect(codes).toContain("tag_too_long");
  });

  it("detects sibling shop overlap above thresholds", () => {
    const warning = evaluateSiblingOverlap(
      {
        title: "Walnut Desk Lamp with Brass Switch",
        tags: ["a b", "c d", "e f", "g h", "i j", "k l", "m n"],
      },
      [
        {
          shopProfileId: "shop-2",
          shopName: "Second Shop",
          title: "Mid Century Ceramic Vase",
          tags: ["ceramic vase"],
        },
        {
          shopProfileId: "shop-3",
          shopName: "Third Shop",
          title: "Walnut Desk Lamp Brass Switch Study",
          tags: ["a b", "c d", "e f", "g h", "i j", "k l"],
        },
      ]
    );
    expect(warning?.shopProfileId).toBe("shop-3");
    expect(warning?.triggersTitle).toBe(true);
    expect(warning?.triggersTags).toBe(true);
    expect(warning?.sharedTagCount).toBe(6);
  });

  it("keeps browser entrypoint free of Node-only imports", () => {
    const browserFiles = [
      "browser.ts",
      "export.ts",
      "domain/pricing.ts",
      "domain/listed-status.ts",
      "domain/photo-order.ts",
      "domain/alt-text.ts",
      "domain/item-numbering.ts",
      "domain/etsy-rules.ts",
      "scene-blueprint.ts",
      "copywriting/quality-eval.ts",
      "copywriting/sibling-overlap.ts",
      "jpeg-metadata.ts",
      "run-pool.ts",
      "single-file-upload.ts",
      "export/xlsx-writer.ts",
      "export/listing-export.ts",
    ];
    const coreSrc = path.resolve(process.cwd(), "packages/core/src");
    for (const rel of browserFiles) {
      const text = fs.readFileSync(path.join(coreSrc, rel), "utf8");
      expect(text).not.toMatch(/from\s+["']node:/);
      expect(text).not.toMatch(/from\s+["']sharp["']/);
      expect(text).not.toMatch(/from\s+["']fs["']/);
      expect(text).not.toMatch(/from\s+["']path["']/);
    }
  });
});
