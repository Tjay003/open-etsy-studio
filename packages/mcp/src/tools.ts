import fs from "node:fs";
import path from "node:path";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import {
  ALT_TEXT_MAX,
  PRICING_ROUNDING_OPTIONS,
  ScenePromptItemSchema,
  ScenePromptOutputSchema,
  SceneSlotsSchema,
  NotFoundError,
  ValidationError,
  approveDraft,
  buildProductContactSheet,
  claimNextTask,
  claimTask,
  createAssetStore,
  createShop,
  getActiveShop,
  getActiveShopId,
  getDefaultRepoRoot,
  getOrCreatePairingToken,
  getProductDetail,
  getShop,
  getStudioConfigPath,
  importSceneFromFilePath,
  isAgentConnected,
  isSetupCompleted,
  listProducts,
  listShops,
  listTasks,
  notifyStudioServer,
  openStudioDb,
  readServerDiscovery,
  requireShop,
  resolveDataDir,
  resolveEffectiveSceneSlots,
  resolveExportDir,
  resolveShopPricing,
  saveAgentHeartbeat,
  saveDraft,
  savePromptPack,
  setActiveShopId,
  updateShop,
  updateTask,
  type AssetStore,
  type ListingEvidenceV1,
  type StudioDb,
  type StudioNotifyEvent,
} from "@open-etsy-studio/core";

export interface ToolContext {
  db: StudioDb;
  dataDir: string;
  assetStore: AssetStore;
  notify: (event: StudioNotifyEvent) => Promise<void>;
  signal?: AbortSignal;
}

export interface CreateToolContextOptions {
  dataDir?: string | null;
  db?: StudioDb;
  assetStore?: AssetStore;
  notify?: (event: StudioNotifyEvent) => Promise<void>;
  signal?: AbortSignal;
}

export interface StudioToolSpec<TSchema extends z.AnyZodObject = z.AnyZodObject> {
  name: string;
  description: string;
  inputSchema: TSchema;
  handler: (ctx: ToolContext, input: z.infer<TSchema>) => Promise<unknown>;
}

export interface McpToolResult {
  [x: string]: unknown;
  content: Array<{ type: "text"; text: string }>;
  isError?: boolean;
}

export interface McpToolRegistrar {
  tool(
    name: string,
    description: string,
    paramsSchema: Record<string, z.ZodTypeAny>,
    cb: (args: Record<string, unknown>) => Promise<McpToolResult>
  ): unknown;
}

export function createToolContext(
  options: CreateToolContextOptions = {}
): ToolContext {
  const dataDir = resolveDataDir(options.dataDir);
  const db = options.db ?? openStudioDb(dataDir);
  const assetStore = options.assetStore ?? createAssetStore(dataDir);
  const notify =
    options.notify ??
    (async (event: StudioNotifyEvent) => {
      await notifyStudioServer(dataDir, event);
    });
  return { db, dataDir, assetStore, notify, signal: options.signal };
}

function defineTool<TSchema extends z.AnyZodObject>(
  spec: StudioToolSpec<TSchema>
): StudioToolSpec {
  return {
    name: spec.name,
    description: spec.description,
    inputSchema: spec.inputSchema,
    handler: (ctx, input) => spec.handler(ctx, input as z.infer<TSchema>),
  };
}

function getProductShopId(db: StudioDb, productId: string): string | null {
  const row = db
    .prepare("SELECT shop_id FROM products WHERE id = ?")
    .get(productId) as unknown as { shop_id: string } | undefined;
  return row?.shop_id ?? null;
}

function getTaskStatusCounts(db: StudioDb) {
  const rows = db
    .prepare("SELECT status, COUNT(*) AS cnt FROM agent_tasks GROUP BY status")
    .all() as unknown as Array<{ status: string; cnt: number }>;
  const counts = {
    queued: 0,
    processing: 0,
    completed: 0,
    failed: 0,
    cancelled: 0,
  };
  for (const row of rows) {
    if (row.status in counts) {
      counts[row.status as keyof typeof counts] = Number(row.cnt);
    }
  }
  return counts;
}

function getGlobalProductCounts(db: StudioDb) {
  const rows = db
    .prepare("SELECT status, trashed_at FROM products")
    .all() as unknown as Array<{ status: string; trashed_at: string | null }>;
  const counts = {
    all: 0,
    draft: 0,
    approved: 0,
    published: 0,
    trashed: 0,
  };
  for (const row of rows) {
    if (row.trashed_at) {
      counts.trashed += 1;
      continue;
    }
    counts.all += 1;
    if (row.status === "published") counts.published += 1;
    else if (row.status === "approved") counts.approved += 1;
    else counts.draft += 1;
  }
  return counts;
}

function resolveAbsoluteIfExists(
  assetStore: AssetStore,
  localPath: string | null
): string | null {
  if (!localPath) return null;
  return assetStore.assetExists(localPath)
    ? assetStore.resolvePath(localPath)
    : null;
}

function formatZodIssues(error: z.ZodError): string {
  return error.issues
    .map((issue) => {
      const pathLabel = issue.path.length > 0 ? issue.path.join(".") : "input";
      return `${pathLabel}: ${issue.message}`;
    })
    .join("; ");
}

const sceneImportItemSchema = z.object({
  filePath: z
    .string()
    .trim()
    .min(1)
    .describe("Absolute or relative path to the generated scene image file on disk."),
  presetKey: z
    .string()
    .trim()
    .max(80)
    .nullable()
    .optional()
    .describe("Scene slot key/id (e.g., scene-1, hero, lifestyle)."),
  prompt: z
    .string()
    .max(4000)
    .optional()
    .describe("Prompt used to generate the scene."),
  altText: z
    .string()
    .max(ALT_TEXT_MAX)
    .nullable()
    .optional()
    .describe(`Etsy alt text (max ${ALT_TEXT_MAX} chars).`),
  approved: z
    .boolean()
    .optional()
    .describe("Whether to approve the scene into the listing gallery immediately."),
  position: z
    .number()
    .int()
    .min(1)
    .max(20)
    .nullable()
    .optional()
    .describe("Optional explicit 1-based gallery position."),
  provider: z
    .string()
    .trim()
    .max(80)
    .optional()
    .describe("Origin provider label (defaults to agent-native)."),
});

export const STUDIO_TOOLS: readonly StudioToolSpec[] = [
  defineTool({
    name: "studio_status",
    description:
      "Record agent heartbeat, verify local Open Etsy Studio database connectivity, and return setup state, active shop, shops, stats, data directory, and server URL.",
    inputSchema: z.object({
      agentName: z
        .string()
        .trim()
        .min(1)
        .max(100)
        .optional()
        .default("MCP Agent")
        .describe("Display name shown in the Studio agent connection badge."),
      capabilities: z
        .array(z.string().trim().min(1).max(60))
        .max(32)
        .optional()
        .default([])
        .describe("Optional capabilities list (e.g., vision, image_gen)."),
      version: z.string().trim().max(40).optional(),
      note: z.string().trim().max(300).optional(),
    }),
    handler: async (ctx, input) => {
      const heartbeat = saveAgentHeartbeat(ctx.db, {
        agentName: input.agentName,
        capabilities: input.capabilities,
        version: input.version ?? null,
        note: input.note ?? null,
      });

      await ctx.notify({
        type: "agent.heartbeat",
        message: `Agent connected: ${heartbeat.agentName}`,
        payload: {
          agentName: heartbeat.agentName,
          capabilities: heartbeat.capabilities,
          lastSeenAt: heartbeat.lastSeenAt,
        },
      });

      const shops = listShops(ctx.db);
      const activeShop = getActiveShop(ctx.db);
      const setupCompleted = isSetupCompleted(ctx.db);
      const discovery = readServerDiscovery(ctx.dataDir);
      const pairingToken = getOrCreatePairingToken(ctx.db);

      const stats = {
        shops: shops.length,
        products: getGlobalProductCounts(ctx.db),
        activeShopProducts: activeShop
          ? listProducts(ctx.db, { shopId: activeShop.id }).counts
          : null,
        tasks: getTaskStatusCounts(ctx.db),
      };

      return {
        setupCompleted,
        agentConnected: isAgentConnected(ctx.db),
        agentHeartbeat: heartbeat,
        activeShopId: activeShop?.id ?? null,
        activeShop,
        shops: shops.map((s) => ({
          id: s.id,
          shop_name: s.shop_name,
          niche: s.niche,
          pricing_markup_multiplier: s.pricing_markup_multiplier,
          pricing_rounding: s.pricing_rounding,
        })),
        stats,
        dataDir: ctx.dataDir,
        exportDir: resolveExportDir(),
        repoRoot: getDefaultRepoRoot(),
        configPath: getStudioConfigPath(),
        serverUrl: discovery?.url ?? null,
        localTokenHint: pairingToken ? "configured" : "missing",
      };
    },
  }),

  defineTool({
    name: "studio_shop_list",
    description:
      "List all configured Etsy shop profiles along with the currently active shop ID.",
    inputSchema: z.object({}),
    handler: async (ctx) => {
      const shops = listShops(ctx.db);
      const activeShop = getActiveShop(ctx.db);
      return {
        activeShopId: activeShop?.id ?? null,
        shops: shops.map((shop) => ({
          ...shop,
          resolved_scene_slots: resolveEffectiveSceneSlots(shop.scene_slots),
        })),
      };
    },
  }),

  defineTool({
    name: "studio_shop_get",
    description:
      "Return one shop profile (defaults to active shop) including voice, brand profile, SEO rules, formatting, banned language, policy footer, pricing rules, and resolved scene_slots.",
    inputSchema: z.object({
      shopId: z
        .string()
        .trim()
        .min(1)
        .optional()
        .describe("Shop ID to fetch. Defaults to the active shop."),
    }),
    handler: async (ctx, input) => {
      const shop = input.shopId
        ? requireShop(ctx.db, input.shopId)
        : getActiveShop(ctx.db);
      if (!shop) {
        throw new NotFoundError("Active shop");
      }
      const activeShop = getActiveShop(ctx.db);
      return {
        ...shop,
        scene_slots: resolveEffectiveSceneSlots(shop.scene_slots),
        raw_scene_slots: shop.scene_slots,
        resolvedPricing: resolveShopPricing(shop),
        isActive: activeShop?.id === shop.id,
      };
    },
  }),

  defineTool({
    name: "studio_shop_upsert",
    description:
      "Create a new shop profile or update an existing one by id. Optionally activate the shop.",
    inputSchema: z.object({
      id: z.string().trim().min(1).optional().describe("Existing shop ID to update."),
      shop_name: z
        .string()
        .trim()
        .min(1)
        .max(120)
        .optional()
        .describe("Shop name (required when creating a new shop)."),
      tagline: z.string().max(240).optional(),
      niche: z.string().max(300).optional(),
      voice: z.string().max(4000).optional(),
      brand_profile: z.string().max(4000).optional(),
      seo_rules: z.string().max(4000).optional(),
      formatting_rules: z.string().max(4000).optional(),
      description_structure: z.string().max(4000).optional(),
      banned_language: z.string().max(4000).optional(),
      policy_footer: z.string().max(4000).optional(),
      require_policy_footer: z.boolean().optional(),
      google_sheets_webhook_url: z.string().max(1000).optional(),
      scene_design_theme: z.string().max(2000).optional(),
      scene_slots: SceneSlotsSchema.optional(),
      pricing_markup_multiplier: z.number().positive().nullable().optional(),
      pricing_rounding: z.enum(PRICING_ROUNDING_OPTIONS).nullable().optional(),
      next_item_number: z.number().int().min(1).optional(),
      activate: z
        .boolean()
        .optional()
        .describe("If true, set this shop as the active shop."),
    }),
    handler: async (ctx, input) => {
      const existing = input.id ? getShop(ctx.db, input.id) : null;
      let action: "created" | "updated";
      let shop;

      if (existing && input.id) {
        shop = updateShop(ctx.db, input.id, {
          shop_name: input.shop_name,
          tagline: input.tagline,
          niche: input.niche,
          voice: input.voice,
          brand_profile: input.brand_profile,
          seo_rules: input.seo_rules,
          formatting_rules: input.formatting_rules,
          description_structure: input.description_structure,
          banned_language: input.banned_language,
          policy_footer: input.policy_footer,
          require_policy_footer: input.require_policy_footer,
          google_sheets_webhook_url: input.google_sheets_webhook_url,
          scene_design_theme: input.scene_design_theme,
          scene_slots: input.scene_slots,
          pricing_markup_multiplier: input.pricing_markup_multiplier,
          pricing_rounding: input.pricing_rounding,
          next_item_number: input.next_item_number,
        });
        action = "updated";
      } else {
        if (!input.shop_name) {
          throw new ValidationError("shop_name is required when creating a shop");
        }
        shop = createShop(ctx.db, {
          id: input.id,
          shop_name: input.shop_name,
          tagline: input.tagline,
          niche: input.niche,
          voice: input.voice,
          brand_profile: input.brand_profile,
          seo_rules: input.seo_rules,
          formatting_rules: input.formatting_rules,
          description_structure: input.description_structure,
          banned_language: input.banned_language,
          policy_footer: input.policy_footer,
          require_policy_footer: input.require_policy_footer,
          google_sheets_webhook_url: input.google_sheets_webhook_url,
          scene_design_theme: input.scene_design_theme,
          scene_slots: input.scene_slots,
          pricing_markup_multiplier: input.pricing_markup_multiplier,
          pricing_rounding: input.pricing_rounding,
          next_item_number: input.next_item_number,
          setActive: input.activate,
        });
        action = "created";
      }

      if (input.activate === true) {
        setActiveShopId(ctx.db, shop.id);
      }

      await ctx.notify({
        type: "shop.updated",
        shopId: shop.id,
        message: `Shop ${action}: ${shop.shop_name}`,
      });

      return {
        action,
        shop,
        activeShopId: getActiveShopId(ctx.db),
      };
    },
  }),

  defineTool({
    name: "studio_product_list",
    description:
      "List products for a shop (defaults to active shop) with optional status filter and search query.",
    inputSchema: z.object({
      shopId: z
        .string()
        .trim()
        .min(1)
        .optional()
        .describe("Shop ID to filter products. Defaults to the active shop."),
      status: z
        .enum(["all", "draft", "approved", "published", "trashed"])
        .optional()
        .default("all"),
      search: z.string().trim().max(200).optional(),
      limit: z.number().int().min(1).max(200).optional(),
    }),
    handler: async (ctx, input) => {
      const shopId = input.shopId ?? getActiveShop(ctx.db)?.id ?? null;
      const result = listProducts(ctx.db, {
        shopId,
        status: input.status,
        search: input.search ?? null,
      });
      const products = input.limit
        ? result.products.slice(0, input.limit)
        : result.products;

      return {
        shopId,
        counts: result.counts,
        nextItemNumber: result.nextItemNumber,
        totalMatching: result.products.length,
        products,
      };
    },
  }),

  defineTool({
    name: "studio_product_get",
    description:
      "Return full product detail including images, drafts, variants, promptPack, tasks, siblingOverlap, qualityReport, and contactSheet metadata.",
    inputSchema: z.object({
      productId: z.string().trim().min(1).describe("Product ID to inspect."),
    }),
    handler: async (ctx, input) => {
      const detail = getProductDetail(ctx.db, input.productId, {
        dataDir: ctx.dataDir,
        assetStore: ctx.assetStore,
      });
      if (!detail) {
        throw new NotFoundError("Product");
      }
      return detail;
    },
  }),

  defineTool({
    name: "studio_product_build_contact_sheet",
    description:
      "Build the deduplicated 48-tile Sharp contact sheet on disk for a product and return its absolute path, public URL, dimensions, tile count, and pinned sizing image paths for immediate visual inspection.",
    inputSchema: z.object({
      productId: z.string().trim().min(1).describe("Product ID to build evidence for."),
      allowRemoteFetch: z
        .boolean()
        .optional()
        .default(true)
        .describe("Whether to fetch remote supplier URLs if no local copy is stored."),
    }),
    handler: async (ctx, input) => {
      const result = await buildProductContactSheet(ctx.db, input.productId, {
        dataDir: ctx.dataDir,
        assetStore: ctx.assetStore,
        allowRemoteFetch: input.allowRemoteFetch,
      });

      const shopId = getProductShopId(ctx.db, input.productId);
      await ctx.notify({
        type: "product.updated",
        shopId,
        productId: input.productId,
        message: `Built contact sheet (${result.tilesCount} tiles).`,
      });

      const sizingImages = result.sizingImages.map((img) => ({
        ...img,
        absolutePath: resolveAbsoluteIfExists(ctx.assetStore, img.local_path),
      }));

      return {
        localPath: result.localPath,
        absolutePath: result.absolutePath,
        publicUrl: result.publicUrl,
        tilesCount: result.tilesCount,
        width: result.width,
        height: result.height,
        manifest: result.manifest,
        sizingImages,
        nextStep:
          "Inspect absolutePath (contact-sheet.jpg) and every sizingImages file with your vision tool before drafting listing copy or scene prompts.",
      };
    },
  }),

  defineTool({
    name: "studio_product_prepare_bundle",
    description:
      "One-call context + cached contact-sheet loader for a product. Returns product, shopRules (with resolved scene_slots), contactSheet, referenceImage, sizingImages, latestDraft, promptPack, variants, expectedSceneCount, and missingSlotIds.",
    inputSchema: z.object({
      productId: z.string().trim().min(1),
      forceRebuildContactSheet: z.boolean().optional().default(false),
      allowRemoteFetch: z.boolean().optional().default(true),
    }),
    handler: async (ctx, input) => {
      const detail = getProductDetail(ctx.db, input.productId, {
        dataDir: ctx.dataDir,
        assetStore: ctx.assetStore,
      });
      if (!detail) {
        throw new NotFoundError("Product");
      }

      const contactSheet = await buildProductContactSheet(
        ctx.db,
        input.productId,
        {
          dataDir: ctx.dataDir,
          assetStore: ctx.assetStore,
          allowRemoteFetch: input.allowRemoteFetch,
          ...(input.forceRebuildContactSheet ? { forceRebuild: true } : {}),
        } as Parameters<typeof buildProductContactSheet>[2]
      );

      const sceneSlots = resolveEffectiveSceneSlots(detail.shop.scene_slots);
      const shopRules = {
        shop_id: detail.shop.id,
        shop_name: detail.shop.shop_name,
        niche: detail.shop.niche,
        voice: detail.shop.voice,
        brand_profile: detail.shop.brand_profile,
        seo_rules: detail.shop.seo_rules,
        formatting_rules: detail.shop.formatting_rules,
        description_structure: detail.shop.description_structure,
        banned_language: detail.shop.banned_language,
        policy_footer: detail.shop.policy_footer,
        require_policy_footer: detail.shop.require_policy_footer,
        scene_design_theme: detail.shop.scene_design_theme,
        scene_slots: sceneSlots,
      };

      const referenceImageRaw =
        detail.images.find(
          (img) => img.id === detail.product.reference_image_id
        ) ??
        detail.images.find((img) => img.role === "main") ??
        detail.images[0] ??
        null;

      const referenceImage = referenceImageRaw
        ? {
            id: referenceImageRaw.id,
            role: referenceImageRaw.role,
            localPath: referenceImageRaw.local_path,
            absolutePath: resolveAbsoluteIfExists(
              ctx.assetStore,
              referenceImageRaw.local_path
            ),
            publicUrl: referenceImageRaw.url,
            remoteUrl: referenceImageRaw.remote_url,
          }
        : null;

      const sizingSet = new Set(detail.product.sizing_image_ids);
      const sizingImages = detail.images
        .filter((img) => sizingSet.has(img.id))
        .map((img) => ({
          id: img.id,
          role: img.role,
          localPath: img.local_path,
          absolutePath: resolveAbsoluteIfExists(ctx.assetStore, img.local_path),
          publicUrl: img.url,
          remoteUrl: img.remote_url,
        }));

      const enabledSlots = sceneSlots.filter((slot) => slot.enabled !== false);
      const expectedSceneCount = enabledSlots.length;
      const approvedPresetKeys = new Set(
        detail.variants
          .filter((variant) => variant.approved && variant.preset_key)
          .map((variant) => variant.preset_key as string)
      );
      const missingSlotIds = enabledSlots
        .map((slot) => slot.id)
        .filter((slotId) => !approvedPresetKeys.has(slotId));

      return {
        product: detail.product,
        shopRules,
        contactSheet,
        referenceImage,
        sizingImages,
        latestDraft: detail.latestDraft,
        promptPack: detail.promptPack,
        variants: detail.variants,
        expectedSceneCount,
        missingSlotIds,
      };
    },
  }),

  defineTool({
    name: "studio_draft_save",
    description:
      "Save a new versioned listing draft. Automatically runs the Etsy/Google/Pinterest SEO scorecard, Etsy character/banned-phrase validation, and cross-shop sibling overlap check.",
    inputSchema: z.object({
      productId: z.string().trim().min(1),
      title: z.string().trim().min(1).max(300),
      description: z.string().trim().min(1).max(20000),
      tags: z.array(z.string().trim()).max(20),
      category: z.string().trim().max(300),
      evidence: z.array(z.record(z.unknown())).max(100).optional(),
      evidenceCount: z.number().int().min(0).max(500).optional(),
      createdBy: z.string().trim().min(1).max(80).optional().default("agent"),
      reviewStatus: z.enum(["needs_review", "approved", "rejected"]).optional(),
    }),
    handler: async (ctx, input) => {
      const saved = saveDraft(ctx.db, {
        productId: input.productId,
        title: input.title,
        description: input.description,
        tags: input.tags,
        category: input.category,
        evidence: input.evidence as ListingEvidenceV1[] | undefined,
        evidenceCount: input.evidenceCount,
        createdBy: input.createdBy,
        reviewStatus: input.reviewStatus,
      });

      const shopId = getProductShopId(ctx.db, input.productId);
      await ctx.notify({
        type: "draft.saved",
        shopId,
        productId: input.productId,
        message: `Saved draft v${saved.draft.version} (SEO score ${saved.qualityReport.score}/100).`,
        payload: {
          draftId: saved.draft.id,
          version: saved.draft.version,
          score: saved.qualityReport.score,
          grade: saved.qualityReport.grade,
        },
      });

      const failedChecks = saved.qualityReport.checks.filter((c) => !c.passed);
      const guidance: string[] = [];

      if (saved.qualityReport.score < 85) {
        guidance.push(
          `SEO score is ${saved.qualityReport.score}/100 (${saved.qualityReport.grade}). Self-polish once and call studio_draft_save again targeting >= 85.`
        );
      }
      if (failedChecks.length > 0) {
        guidance.push(
          `Failed checks: ${failedChecks.map((c) => `${c.id} (${c.detail})`).join("; ")}.`
        );
      }
      if (saved.validationIssues.length > 0) {
        guidance.push(
          `Validation issues: ${saved.validationIssues
            .map((issue) => `[${issue.severity}] ${issue.field}: ${issue.message}`)
            .join("; ")}.`
        );
      }
      if (saved.siblingOverlap) {
        const parts: string[] = [];
        if (saved.siblingOverlap.triggersTitle) {
          parts.push(`${saved.siblingOverlap.titleOverlapPercent}% title overlap`);
        }
        if (saved.siblingOverlap.triggersTags) {
          parts.push(`${saved.siblingOverlap.sharedTagCount} shared tags`);
        }
        guidance.push(
          `Sibling shop overlap warning with "${saved.siblingOverlap.shopName}" (${parts.join(", ")}). Differentiate title/tags to avoid duplicate listings.`
        );
      }

      return {
        draft: saved.draft,
        qualityReport: saved.qualityReport,
        validationIssues: saved.validationIssues,
        siblingOverlap: saved.siblingOverlap,
        needsPolish:
          saved.qualityReport.score < 85 ||
          failedChecks.length > 0 ||
          saved.validationIssues.some((issue) => issue.severity === "blocking"),
        guidance,
      };
    },
  }),

  defineTool({
    name: "studio_draft_approve",
    description:
      "Approve a listing draft version and advance the product status appropriately.",
    inputSchema: z.object({
      draftId: z.string().trim().min(1).describe("Draft ID to approve."),
    }),
    handler: async (ctx, input) => {
      const approved = approveDraft(ctx.db, input.draftId);
      const shopId = getProductShopId(ctx.db, approved.draft.product_id);

      await ctx.notify({
        type: "draft.approved",
        shopId,
        productId: approved.draft.product_id,
        message: `Approved draft v${approved.draft.version}.`,
        payload: {
          draftId: approved.draft.id,
          productStatus: approved.productStatus,
        },
      });

      return {
        draft: approved.draft,
        productStatus: approved.productStatus,
      };
    },
  }),

  defineTool({
    name: "studio_scene_prepare",
    description:
      "Return grounded scene generation context for a product: effective shop scene_slots, scene_design_theme, reference photo paths, sizing photo paths, approved/latest listing title, and Tier 1/Tier 2 instructions.",
    inputSchema: z.object({
      productId: z.string().trim().min(1),
    }),
    handler: async (ctx, input) => {
      const detail = getProductDetail(ctx.db, input.productId, {
        dataDir: ctx.dataDir,
        assetStore: ctx.assetStore,
      });
      if (!detail) {
        throw new NotFoundError("Product");
      }

      const sceneSlots = resolveEffectiveSceneSlots(detail.shop.scene_slots);
      const referenceImage =
        detail.images.find((img) => img.id === detail.product.reference_image_id) ??
        detail.images.find((img) => img.role === "main") ??
        detail.images[0] ??
        null;

      const sizingSet = new Set(detail.product.sizing_image_ids);
      const sizingImages = detail.images
        .filter((img) => sizingSet.has(img.id))
        .map((img) => ({
          id: img.id,
          role: img.role,
          localPath: img.local_path,
          absolutePath: resolveAbsoluteIfExists(ctx.assetStore, img.local_path),
          publicUrl: img.url,
          remoteUrl: img.remote_url,
        }));

      const approvedDraft =
        detail.drafts.find((d) => d.review_status === "approved") ?? null;
      const listingTitle =
        approvedDraft?.title ?? detail.latestDraft?.title ?? detail.product.title;

      const referenceAbsolutePath = referenceImage
        ? resolveAbsoluteIfExists(ctx.assetStore, referenceImage.local_path)
        : null;

      return {
        productId: detail.product.id,
        shopId: detail.shop.id,
        shopName: detail.shop.shop_name,
        listingTitle,
        listingTitleSource: approvedDraft
          ? "approved_draft"
          : detail.latestDraft
            ? "latest_draft"
            : "product",
        scene_design_theme: detail.shop.scene_design_theme,
        scene_slots: sceneSlots,
        referenceImage: referenceImage
          ? {
              id: referenceImage.id,
              role: referenceImage.role,
              localPath: referenceImage.local_path,
              absolutePath: referenceAbsolutePath,
              publicUrl: referenceImage.url,
              remoteUrl: referenceImage.remote_url,
            }
          : null,
        sizingImages,
        existingVariantCount: detail.variants.length,
        hasPromptPack: Boolean(detail.promptPack),
        instructions: {
          tier1NativeImageGen: [
            "Use your native image generation tool grounded strictly on referenceImage.absolutePath (and sizingImages for accurate scale).",
            "Generate one clean, photorealistic, text-free scene per enabled entry in scene_slots following scene_design_theme while preserving exact product geometry, material, color, and hardware.",
            "Call studio_scene_import_and_scrub with { productId, scenes: [{ filePath, presetKey, prompt, altText, approved }] } so Sharp strips EXIF/IPTC/XMP/C2PA metadata, verifies clean forensics, and notifies the browser UI.",
          ],
          tier2PromptPack: [
            "If you do not have native image generation, craft a ready-to-paste $0 image-to-image (I2I) prompt pack anchored to the reference photo and mapped 1:1 to every enabled entry in scene_slots.",
            "Call studio_scene_save_prompt_pack with { productId, mode: \"manual_i2i\", flowReferenceImageId: referenceImage?.id, prompts: { analysis?, flowPrompt?, prompts: [{ id, label, prompt, referenceImageId }] } }.",
            "Tell the user the prompt pack is ready in Studio under Scenes & Prompts so they can paste prompts into Flow, Gemini, or ChatGPT and drop the resulting images into Studio's auto-scrubber dropzone.",
          ],
        },
      };
    },
  }),

  defineTool({
    name: "studio_scene_import_and_scrub",
    description:
      "Validate generated scene image files, strip all EXIF/IPTC/XMP/C2PA metadata via Sharp with zero-metadata verification and forensics logging, save them as product scene variants, and notify connected browser tabs.",
    inputSchema: z.object({
      productId: z.string().trim().min(1),
      scenes: z.array(sceneImportItemSchema).min(1).max(20),
    }),
    handler: async (ctx, input) => {
      const shopId = getProductShopId(ctx.db, input.productId);
      if (!shopId) {
        throw new NotFoundError("Product");
      }

      // Pre-validate every file path before writing any variant so batch typos fail atomically.
      for (const scene of input.scenes) {
        const resolved = path.resolve(scene.filePath);
        if (!fs.existsSync(resolved)) {
          throw new ValidationError(`Image file not found: ${resolved}`);
        }
        const stat = fs.statSync(resolved);
        if (!stat.isFile()) {
          throw new ValidationError(`Path is not a regular file: ${resolved}`);
        }
      }

      const variants = [];
      for (const scene of input.scenes) {
        const saved = await importSceneFromFilePath(ctx.db, {
          productId: input.productId,
          filePath: scene.filePath,
          presetKey: scene.presetKey ?? null,
          provider: scene.provider ?? "agent-native",
          prompt: scene.prompt ?? "",
          approved: scene.approved ?? true,
          position: scene.position ?? null,
          altText: scene.altText ?? null,
          dataDir: ctx.dataDir,
          assetStore: ctx.assetStore,
        });
        variants.push(saved);
      }

      await ctx.notify({
        type: "scene.imported",
        shopId,
        productId: input.productId,
        message: `Imported and scrubbed ${variants.length} scene(s).`,
        payload: {
          variantIds: variants.map((v) => v.id),
        },
      });

      const forensicsSummary = variants.map((variant) => ({
        variantId: variant.id,
        presetKey: variant.preset_key,
        localPath: variant.local_path,
        publicUrl: variant.url,
        cleanVerified: variant.forensics?.clean_verified ?? false,
        beforeMetadataBytes: variant.forensics?.before_metadata_bytes ?? null,
        afterMetadataBytes: variant.forensics?.after_metadata_bytes ?? null,
        detectedChunks: variant.forensics?.detected_chunks ?? [],
        outputFormat: variant.forensics?.output_format ?? null,
        width: variant.width,
        height: variant.height,
        bytes: variant.bytes,
      }));

      return {
        productId: input.productId,
        importedCount: variants.length,
        allCleanVerified: forensicsSummary.every((item) => item.cleanVerified),
        variants,
        forensicsSummary,
      };
    },
  }),

  defineTool({
    name: "studio_scene_save_prompt_pack",
    description:
      "Save a $0 image-to-image (I2I) scene prompt pack for a product so users can paste prompts into Flow, Gemini, or ChatGPT and drop results into Studio's auto-scrubber.",
    inputSchema: z.object({
      productId: z.string().trim().min(1),
      mode: z
        .string()
        .trim()
        .min(1)
        .max(60)
        .optional()
        .default("manual_i2i"),
      flowReferenceImageId: z.string().trim().min(1).nullable().optional(),
      prompts: z
        .union([
          ScenePromptOutputSchema,
          z.array(ScenePromptItemSchema).min(1).max(10),
          z.record(z.string(), z.unknown()),
        ])
        .describe(
          "Structured prompt pack object ({ analysis?, flowPrompt?, flowTileNumber?, prompts: [...] }), array of slot items, or custom prompt record."
        ),
    }),
    handler: async (ctx, input) => {
      const promptPack = savePromptPack(ctx.db, {
        productId: input.productId,
        mode: input.mode,
        flowReferenceImageId: input.flowReferenceImageId ?? null,
        prompts: input.prompts,
      });

      const shopId = getProductShopId(ctx.db, input.productId);
      await ctx.notify({
        type: "prompt_pack.saved",
        shopId,
        productId: input.productId,
        message: `Saved ${promptPack.mode} prompt pack.`,
        payload: {
          promptPackId: promptPack.id,
          mode: promptPack.mode,
        },
      });

      return { promptPack };
    },
  }),

  defineTool({
    name: "studio_tasks_list",
    description:
      "List queued or historical agent tasks filtered by status (default: queued), shopId, productId, or kind.",
    inputSchema: z.object({
      shopId: z.string().trim().min(1).optional(),
      productId: z.string().trim().min(1).optional(),
      status: z
        .enum(["queued", "processing", "completed", "failed", "cancelled", "all"])
        .optional()
        .default("queued"),
      kind: z.string().trim().min(1).max(80).optional(),
      limit: z.number().int().min(1).max(500).optional().default(100),
    }),
    handler: async (ctx, input) => {
      const tasks = listTasks(ctx.db, {
        shopId: input.shopId ?? null,
        productId: input.productId ?? null,
        status: input.status === "all" ? null : input.status,
        kind: input.kind ?? null,
        limit: input.limit,
      });
      return {
        statusFilter: input.status,
        count: tasks.length,
        tasks,
      };
    },
  }),

  defineTool({
    name: "studio_tasks_claim",
    description:
      "Atomically claim a specific queued task by taskId, or claim the next oldest queued task matching optional shopId/kind.",
    inputSchema: z.object({
      taskId: z
        .string()
        .trim()
        .min(1)
        .optional()
        .describe("Specific task ID to claim. Omit to claim the next queued task."),
      shopId: z.string().trim().min(1).optional(),
      kind: z.string().trim().min(1).max(80).optional(),
    }),
    handler: async (ctx, input) => {
      const task = input.taskId
        ? claimTask(ctx.db, input.taskId)
        : claimNextTask(ctx.db, {
            shopId: input.shopId ?? null,
            kind: input.kind ?? null,
          });

      if (!task) {
        return { claimed: false, task: null };
      }

      await ctx.notify({
        type: "task.updated",
        shopId: task.shop_id,
        productId: task.product_id,
        taskId: task.id,
        message: `Claimed task ${task.id} (${task.kind}).`,
        payload: { status: task.status, progressPercent: task.progress_percent },
      });

      return { claimed: true, task };
    },
  }),

  defineTool({
    name: "studio_tasks_update",
    description:
      "Update a task's status, progressPercent, progressMessage, result payload, or errorMessage and push a live UI notification.",
    inputSchema: z.object({
      taskId: z.string().trim().min(1),
      status: z
        .enum(["queued", "processing", "completed", "failed", "cancelled"])
        .optional(),
      progressPercent: z.number().min(0).max(100).optional(),
      progressMessage: z.string().max(1000).optional(),
      result: z.record(z.string(), z.unknown()).nullable().optional(),
      errorMessage: z.string().max(2000).nullable().optional(),
      stageEvent: z
        .object({
          stage: z.string().trim().min(1).max(60),
          status: z.enum(["started", "done", "warn", "failed", "info"]),
          note: z.string().trim().min(1).max(500),
          metrics: z
            .record(
              z.string(),
              z.union([z.string(), z.number(), z.boolean(), z.null()])
            )
            .optional(),
        })
        .optional(),
    }),
    handler: async (ctx, input) => {
      const task = updateTask(ctx.db, input.taskId, {
        status: input.status,
        progressPercent: input.progressPercent,
        progressMessage: input.progressMessage,
        result: input.result,
        errorMessage: input.errorMessage,
        stageEvent: input.stageEvent,
      });

      await ctx.notify({
        type: "task.updated",
        shopId: task.shop_id,
        productId: task.product_id,
        taskId: task.id,
        message: task.progress_message || `Task ${task.id}: ${task.status}`,
        payload: {
          status: task.status,
          progressPercent: task.progress_percent,
        },
      });

      return { task };
    },
  }),

  defineTool({
    name: "studio_tasks_wait",
    description:
      "Wait for the next queued Studio task using the running server's live HTTP bridge (instant wake on browser click), falling back to local SQLite polling when no server discovery file is reachable.",
    inputSchema: z.object({
      agentName: z
        .string()
        .trim()
        .min(1)
        .max(100)
        .optional()
        .default("Live Agent")
        .describe("Display name shown in the Studio live-session status badge."),
      capabilities: z
        .array(z.string().trim().min(1).max(60))
        .max(32)
        .optional()
        .default([])
        .describe("Optional capabilities list (e.g., vision, image_gen)."),
      version: z.string().trim().max(40).optional(),
      shopId: z.string().trim().min(1).optional(),
      kind: z.string().trim().min(1).max(80).optional(),
      timeoutSeconds: z
        .number()
        .min(0.1)
        .max(1800)
        .optional()
        .default(240)
        .describe("Maximum seconds to wait for a task before returning status: timeout."),
      autoClaim: z
        .boolean()
        .optional()
        .default(true)
        .describe("Atomically claim the task when one arrives."),
    }),
    handler: async (ctx, input) => {
      const timeoutMs = Math.max(100, Math.round(input.timeoutSeconds * 1000));
      const shopId = input.shopId ?? null;
      const kind = input.kind ?? null;
      const discovery = readServerDiscovery(ctx.dataDir);

      if (ctx.signal?.aborted) {
        return {
          status: "aborted",
          claimed: false,
          task: null,
          product: null,
          shop: null,
          queuedRemaining: getTaskStatusCounts(ctx.db).queued,
          serverUrl: discovery?.url ?? null,
          mode: discovery ? "http-bridge" : "sqlite-poll",
        };
      }

      const deadline = Date.now() + timeoutMs;
      const MAX_HTTP_WAIT_CHUNK_MS = 240_000;
      let retriedStaleToken = false;

      if (discovery) {
        while (!ctx.signal?.aborted) {
          const currentDiscovery = readServerDiscovery(ctx.dataDir);
          if (!currentDiscovery) {
            break;
          }
          const endpoint = `${currentDiscovery.url.replace(/\/+$/, "")}/api/agent/wait`;
          const remainingMs = Math.max(100, deadline - Date.now());
          const chunkMs = Math.min(remainingMs, MAX_HTTP_WAIT_CHUNK_MS);
          const timeoutSignal = AbortSignal.timeout(chunkMs + 15_000);
          const signal = ctx.signal
            ? AbortSignal.any([timeoutSignal, ctx.signal])
            : timeoutSignal;
          try {
            const res = await fetch(endpoint, {
              method: "POST",
              headers: {
                "Content-Type": "application/json",
                "X-Studio-Token": currentDiscovery.token,
              },
              body: JSON.stringify({
                agentName: input.agentName,
                capabilities: input.capabilities,
                version: input.version ?? null,
                shopId,
                kind,
                timeoutMs: chunkMs,
                autoClaim: input.autoClaim,
              }),
              signal,
            });
            if (res.ok) {
              retriedStaleToken = false;
              const data = (await res.json()) as Record<string, unknown>;
              if (data.status !== "timeout" || Date.now() >= deadline - 100) {
                return data;
              }
              continue;
            }
            if (res.status === 401) {
              if (!retriedStaleToken) {
                retriedStaleToken = true;
                const refreshed = readServerDiscovery(ctx.dataDir);
                if (refreshed && refreshed.token !== currentDiscovery.token) {
                  continue;
                }
              }
              // Stale discovery token — fall back to SQLite polling.
              break;
            }
            if (res.status !== 404 && res.status !== 502 && res.status !== 503) {
              // Fall through only for unreachable/stale discovery or missing endpoint.
              const text = await res.text().catch(() => "");
              throw new Error(
                `Live bridge returned HTTP ${res.status}${text ? `: ${text}` : ""}`
              );
            }
            break;
          } catch (err) {
            if (ctx.signal?.aborted) {
              return {
                status: "aborted",
                claimed: false,
                task: null,
                product: null,
                shop: null,
                queuedRemaining: getTaskStatusCounts(ctx.db).queued,
                serverUrl: currentDiscovery.url,
                mode: "http-bridge",
              };
            }
            if (
              err instanceof Error &&
              err.message.startsWith("Live bridge returned HTTP ")
            ) {
              throw err;
            }
            // Server unreachable or stale server.json — fall back to SQLite polling.
            break;
          }
        }
      }

      saveAgentHeartbeat(ctx.db, {
        agentName: input.agentName,
        capabilities: input.capabilities,
        version: input.version ?? null,
        note: "sqlite-wait",
      });

      while (true) {
        if (ctx.signal?.aborted) {
          return {
            status: "aborted",
            claimed: false,
            task: null,
            product: null,
            shop: null,
            queuedRemaining: getTaskStatusCounts(ctx.db).queued,
            serverUrl: discovery?.url ?? null,
            mode: "sqlite-poll",
          };
        }

        const task = input.autoClaim
          ? claimNextTask(ctx.db, { shopId, kind })
          : listTasks(ctx.db, { shopId, kind, status: "queued", limit: 1 })[0] ??
            null;

        if (task) {
          if (input.autoClaim) {
            await ctx.notify({
              type: "task.updated",
              shopId: task.shop_id,
              productId: task.product_id,
              taskId: task.id,
              message: `Claimed task ${task.id} (${task.kind}).`,
              payload: {
                status: task.status,
                progressPercent: task.progress_percent,
              },
            });
          }
          const detail = task.product_id
            ? getProductDetail(ctx.db, task.product_id, {
                assetStore: ctx.assetStore,
              })
            : null;
          const shopRow = getShop(ctx.db, task.shop_id);
          return {
            status: "task",
            claimed: input.autoClaim,
            task,
            product: detail
              ? {
                  id: detail.product.id,
                  item_number: detail.product.item_number,
                  title: detail.product.title,
                  status: detail.product.status,
                  reference_image_id: detail.product.reference_image_id,
                  sizing_image_ids: detail.product.sizing_image_ids,
                  imageCount: detail.images.length,
                  draftCount: detail.drafts.length,
                  sceneCount: detail.variants.length,
                }
              : null,
            shop: shopRow
              ? {
                  id: shopRow.id,
                  shop_name: shopRow.shop_name,
                  niche: shopRow.niche,
                }
              : null,
            queuedRemaining: getTaskStatusCounts(ctx.db).queued,
            serverUrl: discovery?.url ?? null,
            mode: "sqlite-poll",
          };
        }

        const remainingMs = deadline - Date.now();
        if (remainingMs <= 0) {
          return {
            status: "timeout",
            claimed: false,
            task: null,
            product: null,
            shop: null,
            queuedRemaining: getTaskStatusCounts(ctx.db).queued,
            serverUrl: discovery?.url ?? null,
            mode: "sqlite-poll",
          };
        }

        await new Promise<void>((resolve) => {
          const onAbort = () => {
            clearTimeout(timer);
            resolve();
          };
          const timer = setTimeout(() => {
            ctx.signal?.removeEventListener("abort", onAbort);
            resolve();
          }, Math.min(200, remainingMs));
          timer.unref?.();
          ctx.signal?.addEventListener("abort", onAbort, { once: true });
        });
      }
    },
  }),
];

export async function runStudioTool(
  name: string,
  rawArgs: unknown,
  ctx: ToolContext
): Promise<unknown> {
  const spec = STUDIO_TOOLS.find((tool) => tool.name === name);
  if (!spec) {
    throw new ValidationError(
      `Unknown tool "${name}". Available tools: ${STUDIO_TOOLS.map((t) => t.name).join(", ")}`
    );
  }
  const parsed = spec.inputSchema.safeParse(rawArgs ?? {});
  if (!parsed.success) {
    throw new ValidationError(
      `Invalid arguments for ${name}: ${formatZodIssues(parsed.error)}`
    );
  }
  return spec.handler(ctx, parsed.data);
}

export function registerStudioTools(
  server: McpServer | McpToolRegistrar,
  ctx: ToolContext
): void {
  for (const spec of STUDIO_TOOLS) {
    const shape = spec.inputSchema.shape as Record<string, z.ZodTypeAny>;
    const handler = async (
      rawArgs: Record<string, unknown>
    ): Promise<McpToolResult> => {
      try {
        const parsed = spec.inputSchema.safeParse(rawArgs ?? {});
        if (!parsed.success) {
          throw new ValidationError(
            `Invalid arguments for ${spec.name}: ${formatZodIssues(parsed.error)}`
          );
        }
        const result = await spec.handler(ctx, parsed.data);
        return {
          content: [
            {
              type: "text" as const,
              text: JSON.stringify(result, null, 2),
            },
          ],
        };
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        return {
          isError: true,
          content: [
            {
              type: "text" as const,
              text: JSON.stringify({ error: message }, null, 2),
            },
          ],
        };
      }
    };

    if ("connect" in server) {
      server.tool(spec.name, spec.description, shape, handler);
    } else {
      server.tool(spec.name, spec.description, shape, handler);
    }
  }
}
