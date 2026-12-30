import type { SceneSlotConfig } from "@open-etsy-studio/core";
import {
  fenceSiblingData,
  fenceSupplierData,
  sanitizeUntrusted,
  SUPPLIER_DESCRIPTION_MAX,
  SUPPLIER_TITLE_MAX,
} from "./cli-sandbox.js";

export const COPYWRITING_SYSTEM_PROMPT = `You are an expert Etsy search copywriter and visual evidence analyst for an e-commerce studio.
Your goal is to inspect product images (including a numbered 6-column contact sheet) and supplier metadata, extract a defensible Evidence Ledger, and generate an Etsy-compliant, customer-ready listing draft.

RULES AND CONSTRAINTS:
1. EVIDENCE INTEGRITY OVER OPTIMIZATION:
   - Extract facts strictly from visible evidence in the product photos and confirmed supplier specs.
   - Do not infer materials, measurements, capacity, compatibility, safety, performance, package contents, or origin from appearance unless printed on the image or confirmed in specs.
   - Classify evidence with: 'supplier_fact', 'printed_image_fact', 'visual_observation', 'conflict', or 'unknown'.
   - When sources disagree, record the conflict in 'conflicts' and omit the disputed claim.

2. ZERO-FLUFF & ANTI-LEAKAGE:
   - The buyer-facing 'description' must be customer-ready shop text, NOT an internal review note.
   - NEVER include source-attribution phrases such as "according to supplier specifications", "supplier specifications", "supplier metadata", "source evidence says", "source evidence", "listed as", "not provided", or "intentionally omitted" in the buyer-facing description.
   - NEVER include non-selling supplier negatives like "not customized", "is customized: no", "folded: no", "with rollers: no", "no high-concerned chemical", "high-concerned chemical: none".
   - Avoid AI clichés ("elevate your space", "timeless elegance", "game-changer", "must-have", "perfect addition", "stunning piece", "transform your home", "unparalleled", "exquisite craftsmanship").
   - Put all omissions and caveats exclusively into 'omitted_fields', 'conflicts', and 'warnings'.

3. ETSY, GOOGLE & PINTEREST SEO LIMITS:
   - Title: Required, strictly maximum 140 characters, ideally under 15 words. Front-load the primary item noun + key material/style within the first 40-55 characters (mobile/Pinterest/Google cutoff). Never repeat content words, never start with filler ("Gift for...", "Best...", "Stunning..."), and never use keyword stuffing or pipe/slash separators. Only letters, numbers, spaces, ordinary punctuation, math symbols, ™, © and ®: no emoji, no $ or other currency signs, no decorative symbols such as ★ or ♥. Each of %, :, & and + may appear at most once.
   - Description: Scannable, human, engaging. The first 140-160 characters must work as a Google Search meta description and Pinterest preview: state the exact product, key material, and use-case cleanly with zero shop-greeting fluff ("Welcome to our shop"). If the shop profile has a policy footer, append it at the bottom.
   - Tags: Exactly 13 unique tags when possible. Each tag MUST be 20 characters or fewer. Case-insensitive unique. Multi-word buyer phrases preferred, and do NOT waste slots repeating exact category path segments. Tags may contain ONLY letters, numbers, spaces, hyphens (-), apostrophes ('), ™, © and ®: no &, %, #, commas, periods or emoji (write "and", not "&"). A tag must NOT start with - or '.
   - Category: Deepest exact 3-4 level Etsy leaf taxonomy category (e.g., "Home & Living > Furniture > Living Room Furniture > Sofas & Sectionals") so Etsy filters and Google Shopping taxonomy map cleanly.
   - Price: MUST BE STRICTLY NULL. Price entry is manual for operators.

4. TARGETED TWEAKS:
   - When performing a tweak on specific fields, maintain unchanged fields from the parent draft and preserve the existing evidence ledger unless instructed otherwise.`;

export interface CliShopProfileContext {
  shop_name?: string;
  voice?: string;
  brand_profile?: string;
  description_structure?: string;
  formatting_rules?: string;
  seo_rules?: string;
  banned_language?: string;
  policy_footer?: string;
  require_policy_footer?: boolean;
  scene_design_theme?: string;
}

export interface CliSiblingOverlapContext {
  summary?: string;
  titles?: string[];
}

export function buildTileZoomGuidance(params: {
  tileCount: number;
  pinnedSizingTiles?: number[];
  tilesDir?: string;
  tileExtMap?: Record<number, string>;
  contactSheetTilePx?: number;
  detailSheetTilePositions?: number[];
  imageScanMode?: "adaptive" | "adaptive_plus_detail" | "full_zoom";
}): string {
  const count = Math.max(0, Math.floor(params.tileCount));
  if (count === 0) return "";
  const dir = (params.tilesDir ?? "./tiles").replace(/[\\/]+$/, "");
  const nameFor = (n: number) => {
    const ext = params.tileExtMap?.[n] || "jpg";
    return `tile-${String(n).padStart(2, "0")}.${ext}`;
  };
  const pinned = (params.pinnedSizingTiles ?? []).filter(
    (n) => Number.isInteger(n) && n >= 1 && n <= count
  );
  const mode = params.imageScanMode ?? "adaptive_plus_detail";
  const tilePx = params.contactSheetTilePx ?? 512;
  const detailPositions = (params.detailSheetTilePositions ?? []).filter(
    (n) => Number.isInteger(n) && n >= 1 && n <= count
  );

  const lines = [
    `FULL-RESOLUTION TILE ZOOM-IN (${dir}/${nameFor(1)} .. ${dir}/${nameFor(count)}, matching #1..#${count} on ./contact-sheet.jpg):`,
    `- ./contact-sheet.jpg is adaptive high-resolution (${tilePx}px per tile). Inspect it directly in Turn 1.`,
  ];

  if (detailPositions.length > 0 && mode !== "adaptive") {
    lines.push(
      `- ./detail-sheet.jpg is ALREADY packed with 800px full-detail close-ups of tile(s) ${detailPositions.map((n) => `#${n}`).join(", ")}. Open ./contact-sheet.jpg and ./detail-sheet.jpg TOGETHER in one parallel turn.`
    );
  }

  if (pinned.length > 0) {
    const pinnedPaths = pinned.map((n) => `${dir}/${nameFor(n)} (#${n})`).join(", ");
    lines.push(`- PINNED SIZING / DIMENSION CHARTS: ${pinnedPaths}.`);
  }

  if (mode === "full_zoom") {
    lines.push(
      `- TURN DISCIPLINE: Open up to 4 key ${dir}/tile-XX files (dimension charts + hero close-up) in ONE single parallel batch before writing.`
    );
  } else {
    lines.push(
      `- TURN DISCIPLINE (FAST): Do NOT open individual ${dir}/tile-XX files unless a critical measurement number is literally unreadable on the sheet(s). If needed, open at most 2 tiles in ONE single parallel batch.`
    );
  }

  return lines.join("\n");
}

function buildSupplierAndShopBlock(params: {
  productTitle: string;
  notes?: string | null;
  specs?: Record<string, unknown>;
  supplierDescription?: string | null;
  shopProfile?: CliShopProfileContext;
  siblingContext?: CliSiblingOverlapContext | null;
  tileZoomGuidance?: string;
}): string[] {
  const parts: string[] = [];
  const supplierLines: string[] = [
    `- Title: ${sanitizeUntrusted(params.productTitle, SUPPLIER_TITLE_MAX)}`,
  ];
  if (params.notes?.trim()) {
    supplierLines.push(`- Notes: ${sanitizeUntrusted(params.notes, 2000)}`);
  }
  if (params.specs && Object.keys(params.specs).length > 0) {
    supplierLines.push(
      `- Specifications: ${sanitizeUntrusted(JSON.stringify(params.specs, null, 2), SUPPLIER_DESCRIPTION_MAX)}`
    );
  }
  if (params.supplierDescription?.trim()) {
    supplierLines.push(
      `- Supplier Description:\n${sanitizeUntrusted(params.supplierDescription, SUPPLIER_DESCRIPTION_MAX)}`
    );
  }
  parts.push("PRODUCT INFORMATION:");
  parts.push(fenceSupplierData(supplierLines.join("\n")));

  const sp = params.shopProfile;
  if (sp) {
    const shopLines: string[] = ["\nSHOP PROFILE & RULES:"];
    if (sp.shop_name) shopLines.push(`- Shop Name: ${sp.shop_name}`);
    if (sp.voice) shopLines.push(`- Voice: ${sp.voice}`);
    if (sp.description_structure) shopLines.push(`- Structure: ${sp.description_structure}`);
    if (sp.formatting_rules) shopLines.push(`- Formatting: ${sp.formatting_rules}`);
    if (sp.seo_rules) shopLines.push(`- SEO Rules: ${sp.seo_rules}`);
    if (sp.banned_language) shopLines.push(`- Banned Language: ${sp.banned_language}`);
    if (sp.policy_footer && sp.require_policy_footer !== false) {
      shopLines.push(
        `- Mandatory Policy Footer (append at end of description):\n${sp.policy_footer}`
      );
    }
    if (sp.scene_design_theme?.trim()) {
      shopLines.push(`- Scene Design Theme: ${sp.scene_design_theme.trim()}`);
    }
    if (sp.brand_profile?.trim()) {
      shopLines.push(`- Brand Profile: ${sanitizeUntrusted(sp.brand_profile, 2000)}`);
    }
    parts.push(shopLines.join("\n"));
  }

  if (params.siblingContext?.titles && params.siblingContext.titles.length > 0) {
    parts.push("\nDIFFERENTIATE FROM SIBLING SHOP LISTINGS:");
    parts.push(
      fenceSiblingData(
        params.siblingContext.titles
          .slice(0, 5)
          .map((t) => `- ${sanitizeUntrusted(t, 160)}`)
          .join("\n")
      )
    );
  }

  if (params.tileZoomGuidance?.trim()) {
    parts.push(`\n${params.tileZoomGuidance.trim()}`);
  }

  return parts;
}

function buildSceneSlotBlock(sceneSlots: SceneSlotConfig[]): {
  slotLines: string[];
  examplePrompts: string;
} {
  const slotLines = sceneSlots.map((slot, idx) => {
    const custom = slot.mode === "custom" ? slot.prompt.trim() : "";
    return custom
      ? `   ${idx + 1}. id="${slot.id}", label="${slot.label}" -> CUSTOM DIRECTION: ${custom}`
      : `   ${idx + 1}. id="${slot.id}", label="${slot.label}" -> AUTO: product-appropriate setting/angle matching this label and analysis.`;
  });
  const examplePrompts = sceneSlots
    .map(
      (slot, idx) =>
        `{"id":${JSON.stringify(slot.id)},"label":${JSON.stringify(slot.label)},"prompt":"...","tileNumber":${idx + 1}}`
    )
    .join(",");
  return { slotLines, examplePrompts };
}

export function buildCopyOnlyPrompt(params: {
  productTitle: string;
  notes?: string | null;
  specs?: Record<string, unknown>;
  supplierDescription?: string | null;
  shopProfile?: CliShopProfileContext;
  siblingContext?: CliSiblingOverlapContext | null;
  tileZoomGuidance?: string;
  instruction?: string | null;
  isTweak?: boolean;
  parentDraft?: {
    title: string;
    description: string;
    tags: string[];
    category: string;
  } | null;
}): string {
  const parts: string[] = [
    COPYWRITING_SYSTEM_PROMPT,
    "",
    ...buildSupplierAndShopBlock(params),
  ];

  if (params.isTweak && params.parentDraft) {
    parts.push("\nPARENT DRAFT TO TWEAK (preserve unchanged fields):");
    parts.push(JSON.stringify(params.parentDraft, null, 2));
  }
  if (params.instruction?.trim()) {
    parts.push(`\nEXTRA INSTRUCTION: ${params.instruction.trim()}`);
  }

  parts.push(`
RESPONSE FORMAT:
Respond with ONLY a single raw JSON object (no markdown fences, no prose):
{
  "listing": {
    "title": "string (<= 140 chars, front-loaded primary noun + key material/style)",
    "description": "string (140-160 char search-snippet opener, scannable specs, policy footer at end)",
    "tags": ["13 unique multi-word tags, each <= 20 chars, valid Etsy chars"],
    "category": "Level 1 > Level 2 > Level 3 > Leaf Category",
    "price": null
  },
  "grounding_notes": ["max 4 short verified material/dimension facts"]
}`);

  return parts.join("\n");
}

export function buildScenePromptsOnlyPrompt(params: {
  productTitle: string;
  notes?: string | null;
  specs?: Record<string, unknown>;
  supplierDescription?: string | null;
  shopProfile?: CliShopProfileContext;
  siblingContext?: CliSiblingOverlapContext | null;
  tileZoomGuidance?: string;
  sceneSlots: SceneSlotConfig[];
}): string {
  const { slotLines, examplePrompts } = buildSceneSlotBlock(params.sceneSlots);
  const parts: string[] = [
    "You are an Etsy product photography director preparing crisp Image-to-Image (I2I) prompts for Google Flow (Nano Banana 3, 1:1 square).",
    "Inspect ./contact-sheet.jpg (each tile is labeled #1, #2, etc.).",
    "",
    ...buildSupplierAndShopBlock(params),
    "",
    "SCENE PROMPT & SMART REFERENCE PICKER REQUIREMENTS:",
    "1. Record `analysis`: `productType` (exact material/finish/silhouette), `scaleAndSetting` (real-world size and natural placement), `rationale` (1-2 crisp sentences).",
    "2. SMART REFERENCE PICKER: Audit every tile on ./contact-sheet.jpg BEFORE picking `flowTileNumber` or slot `tileNumber`s.",
    "   - DISQUALIFY dimension charts, measurement arrows, spec tables, text overlays, promo badges, watermarks, or split collages whenever clean photos exist.",
    "   - Pick `flowTileNumber`: the single cleanest, sharpest unobstructed full-product hero tile.",
    "   - Pick distinct clean `tileNumber`s across slots so downstream Google Flow bundles up to 8 complementary clean angles (`00-reference-main` + `01..07-reference-angle`).",
    "3. Keep `flowPrompt` 1-2 crisp sentences describing ONE standalone full-frame Etsy lifestyle scene (never a collage/grid).",
    `4. Write \`prompts\` with exactly ${params.sceneSlots.length} items matching these slots in order:`,
    ...slotLines,
    "   - Keep EACH slot `prompt` CRISP: 2-4 sentences, ~400-650 characters (so 00-all-in-one-prompt.txt stays ~4-4.8 KB).",
    "   - Explicitly preserve exact product geometry, color, finish, and details; zero watermarks, zero invented specs, zero grids/collages.",
    "",
    "Respond with ONLY a single raw JSON object (no markdown fences, no prose):",
    `{"analysis":{"productType":"...","scaleAndSetting":"...","rationale":"..."},"flowPrompt":"...","flowTileNumber":1,"prompts":[${examplePrompts}]}`,
  ];

  return parts.join("\n");
}

export function buildCombinedCopyAndPromptsPrompt(params: {
  productTitle: string;
  notes?: string | null;
  specs?: Record<string, unknown>;
  supplierDescription?: string | null;
  shopProfile?: CliShopProfileContext;
  siblingContext?: CliSiblingOverlapContext | null;
  tileZoomGuidance?: string;
  sceneSlots: SceneSlotConfig[];
}): string {
  const { slotLines, examplePrompts } = buildSceneSlotBlock(params.sceneSlots);
  const parts: string[] = [
    COPYWRITING_SYSTEM_PROMPT,
    "",
    "COMBINED TASK: In ONE pass after inspecting ./contact-sheet.jpg (plus 1-3 zoomed ./tiles/tile-XX files if dimensions/text blur), produce BOTH the grounded Etsy listing copy AND a crisp Google Flow I2I prompt pack.",
    "",
    ...buildSupplierAndShopBlock(params),
    "",
    "SCENE PROMPT & SMART REFERENCE PICKER REQUIREMENTS:",
    "1. Record `scenePrompts.analysis`: `productType`, `scaleAndSetting`, `rationale`.",
    "2. SMART REFERENCE PICKER: Disqualify dimension charts, measurement arrows, spec tables, text overlays, promo badges, watermarks, and collages whenever clean photos exist. Pick the cleanest hero tile for `flowTileNumber` and distinct clean `tileNumber`s across slots (so Google Flow bundles up to 8 clean angles).",
    "3. Keep `scenePrompts.flowPrompt` 1-2 crisp sentences (ONE standalone full-frame scene, never a grid/collage).",
    `4. Write \`scenePrompts.prompts\` with exactly ${params.sceneSlots.length} items matching these slots in order:`,
    ...slotLines,
    "   - Keep EACH slot `prompt` CRISP: 2-4 sentences, ~400-650 characters (so 00-all-in-one-prompt.txt stays ~4-4.8 KB).",
    "   - Strictly preserve exact product geometry, color, finish, and details; zero invented specs.",
    "",
    "RESPONSE FORMAT — Respond with ONLY a single raw JSON object (no markdown fences, no prose):",
    `{
  "listing": {
    "title": "string (<= 140 chars, front-loaded primary noun + key material/style)",
    "description": "string (140-160 char search-snippet opener, scannable specs, policy footer at end)",
    "tags": ["13 unique multi-word tags, each <= 20 chars, valid Etsy chars"],
    "category": "Level 1 > Level 2 > Level 3 > Leaf Category",
    "price": null
  },
  "grounding_notes": ["max 4 short verified material/dimension facts"],
  "scenePrompts": {
    "analysis": { "productType": "...", "scaleAndSetting": "...", "rationale": "..." },
    "flowPrompt": "...",
    "flowTileNumber": 1,
    "prompts": [${examplePrompts}]
  }
}`,
  ];

  return parts.join("\n");
}

export interface AutoHealDraftInput {
  title: string;
  description: string;
  category: string;
  tags: string[];
}

export interface AutoHealDraftResult extends AutoHealDraftInput {
  healedActions: string[];
}

function normalizeToken(raw: string): string {
  const lower = raw.toLowerCase().trim();
  if (lower.length > 3 && lower.endsWith("s") && !lower.endsWith("ss")) {
    return lower.slice(0, -1);
  }
  return lower;
}

/**
 * Deterministically heals minor Etsy formatting/SEO slips in a drafted listing
 * before scoring so trivial glitches never trigger an expensive full AI retry.
 */
export function autoHealDraft(
  draft: AutoHealDraftInput,
  options?: { policyFooter?: string | null }
): AutoHealDraftResult {
  const healedActions: string[] = [];

  // 1. Heal title
  let title = (draft.title ?? "").trim();
  const origTitle = title;
  if (/\||\/\/\//.test(title)) {
    title = title.replace(/\s*(?:\||\/\/\/)\s*/g, ", ");
  }
  // Remove disallowed decorative symbols/currency/emoji while preserving normal punctuation & ™, ©, ®
  title = title.replace(/[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}$€£¥★☆♥♡♦♣♠•]/gu, "");
  // Keep at most one occurrence of %, :, &, +
  for (const sym of ["%", ":", "&", "+"]) {
    let seen = false;
    title = title
      .split("")
      .filter((ch) => {
        if (ch !== sym) return true;
        if (!seen) {
          seen = true;
          return true;
        }
        return false;
      })
      .join("");
  }
  title = title.replace(/\s{2,}/g, " ").replace(/,\s*,+/g, ",").replace(/^[,\s-]+|[,\s-]+$/g, "");
  const fillerRemoved = title.replace(/^(?:gift for|best|stunning|must[- ]have|on sale)\s+/i, "");
  if (fillerRemoved !== title && fillerRemoved.length >= 40) {
    title = fillerRemoved;
  }
  if (title.length > 140) {
    const slice = title.slice(0, 140);
    const lastSpace = slice.lastIndexOf(" ");
    title = (lastSpace >= 80 ? slice.slice(0, lastSpace) : slice).replace(/[,\s-]+$/g, "");
  }
  if (title !== origTitle) {
    healedActions.push("Normalized title length/punctuation/filler");
  }

  // 2. Heal tags
  const categoryNorms = new Set(
    (draft.category ?? "")
      .split(">")
      .map((s) =>
        s
          .trim()
          .split(/\s+/)
          .filter(Boolean)
          .map(normalizeToken)
          .join(" ")
      )
      .filter(Boolean)
  );
  const seenTags = new Set<string>();
  const healedTags: string[] = [];
  let tagsChanged = false;
  for (const raw of draft.tags ?? []) {
    const orig = String(raw ?? "").trim();
    let tag = orig
      .replace(/&/g, " and ")
      .replace(/[^A-Za-z0-9 '\-™©®]/g, " ")
      .replace(/^[-'\s]+/, "")
      .replace(/\s{2,}/g, " ")
      .trim();
    if (tag.length > 20 && tag.length <= 24) {
      const trimmedStop = tag.replace(/\s+(?:for|the|and|with|in|of|to|on|by)$/i, "").trim();
      if (trimmedStop.length <= 20) tag = trimmedStop;
    }
    if (!tag || tag.length > 20) {
      if (orig) tagsChanged = true;
      continue;
    }
    const normCat = tag
      .split(/\s+/)
      .filter(Boolean)
      .map(normalizeToken)
      .join(" ");
    if (categoryNorms.has(normCat)) {
      tagsChanged = true;
      continue;
    }
    const key = tag.toLowerCase();
    if (seenTags.has(key)) {
      tagsChanged = true;
      continue;
    }
    if (tag !== orig) tagsChanged = true;
    seenTags.add(key);
    healedTags.push(tag);
    if (healedTags.length >= 13) break;
  }
  if (tagsChanged || healedTags.length !== (draft.tags ?? []).length) {
    healedActions.push(`Cleaned tags (${healedTags.length}/13 valid)`);
  }

  // 3. Heal description
  let description = (draft.description ?? "").trim();
  const origDesc = description;
  description = description.replace(
    /^(?:welcome to [^.\n!]*[.!\n]\s*|thank(?:s| you) for (?:visiting|stopping by)[^.\n!]*[.!\n]\s*)/i,
    ""
  );
  description = description
    .replace(/\baccording to supplier specifications,?\s*/gi, "")
    .replace(/\bsupplier metadata\b/gi, "product details")
    .replace(/\bsource evidence says\b/gi, "")
    .trim();
  const footer = options?.policyFooter?.trim();
  if (footer) {
    const probe = footer.slice(0, 24).toLowerCase();
    if (!description.toLowerCase().includes(probe)) {
      description = description ? `${description}\n\n${footer}` : footer;
      healedActions.push("Appended shop policy footer");
    }
  }
  if (description !== origDesc && !healedActions.includes("Appended shop policy footer")) {
    healedActions.push("Cleaned description opener/attribution");
  }

  return {
    title,
    description,
    category: (draft.category ?? "").trim(),
    tags: healedTags,
    healedActions,
  };
}

function extractJsonObject(text: string): unknown {
  const trimmed = text.trim();
  const candidates: string[] = [trimmed];
  const fenced = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i);
  if (fenced && fenced[1]) candidates.push(fenced[1].trim());
  const first = trimmed.indexOf("{");
  const last = trimmed.lastIndexOf("}");
  if (first >= 0 && last > first) candidates.push(trimmed.slice(first, last + 1));
  for (const c of candidates) {
    try {
      const parsed = JSON.parse(c);
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) return parsed;
    } catch {
      // try next candidate
    }
  }
  return undefined;
}

function isTargetPayload(obj: Record<string, unknown>): boolean {
  if (obj.listing && typeof obj.listing === "object") return true;
  if (obj.scenePrompts && typeof obj.scenePrompts === "object") return true;
  if (Array.isArray(obj.prompts) && obj.analysis && typeof obj.analysis === "object") return true;
  return false;
}

function unwrapPayload(initialValue: unknown): Record<string, unknown> | null {
  let value: unknown = initialValue;
  for (let depth = 0; depth < 4 && value && typeof value === "object"; depth++) {
    const obj = value as Record<string, unknown>;
    if (obj.is_error === true) {
      throw new Error(`CLI reported an error: ${String(obj.result ?? "unknown")}`);
    }
    if (isTargetPayload(obj)) {
      return obj;
    }
    const next =
      obj.structured_output ?? obj.result ?? obj.response ?? obj.output ?? obj.text ?? obj.content;
    if (typeof next === "string") value = extractJsonObject(next);
    else if (next && typeof next === "object") value = next;
    else break;
  }
  return null;
}

/**
 * Parses CLI stdout (either a single JSON object or NDJSON `stream-json` lines)
 * into the structured copywriting / scene-prompt payload.
 */
export function parseCliJsonOutput(stdout: string): Record<string, unknown> {
  const direct = unwrapPayload(extractJsonObject(stdout));
  if (direct) return direct;

  const lines = stdout.split(/\r?\n/);
  for (let i = lines.length - 1; i >= 0; i--) {
    const line = lines[i]?.trim();
    if (!line) continue;
    const parsed = extractJsonObject(line);
    if (!parsed || typeof parsed !== "object") continue;

    const payload = unwrapPayload(parsed);
    if (payload) return payload;

    const obj = parsed as Record<string, unknown>;
    if (obj.type === "assistant" && obj.message && typeof obj.message === "object") {
      const content = (obj.message as Record<string, unknown>).content;
      if (Array.isArray(content)) {
        for (let j = content.length - 1; j >= 0; j--) {
          const block = content[j];
          if (block && typeof block === "object") {
            const text = (block as Record<string, unknown>).text;
            if (typeof text === "string") {
              const nested = unwrapPayload(extractJsonObject(text));
              if (nested) return nested;
            }
          }
        }
      }
    }
  }

  throw new Error("CLI output did not contain a valid copywriting or scene-prompt JSON object.");
}
