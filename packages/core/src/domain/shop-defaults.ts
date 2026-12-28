/**
 * Universal Etsy listing rule defaults aligned with the 100-pt SEO scorecard.
 * Browser-safe: zero Node imports. Shop-specific identity fields (name, tagline,
 * niche, brand profile, policy footer) intentionally stay blank.
 */
export interface DefaultShopRules {
  voice: string;
  seo_rules: string;
  banned_language: string;
  description_structure: string;
  formatting_rules: string;
  scene_design_theme: string;
}

export const DEFAULT_SHOP_RULES: DefaultShopRules = {
  voice:
    "Warm, clear, grounded editorial tone — write like a knowledgeable shop owner who inspected the item in hand. Short, natural sentences. No hype, filler, or pushy sales language.",
  seo_rules: [
    "- Front-load the primary buyer search term in the first 40 characters of the title (max 140 chars, natural phrasing, no keyword stuffing or filler openers like \"Gift for...\" or \"Best...\").",
    "- Use all 13 unique multi-word long-tail tags (<= 20 chars each, Etsy-allowed characters only). Never repeat exact words already covered by the category.",
    "- Pick the most specific 3+ level Etsy category path (e.g. Home & Living > Lighting > Table Lamps).",
    "- Write the first 160 characters of the description as a clean Google/Pinterest search snippet mentioning the core product and key material or use.",
  ].join("\n"),
  banned_language: [
    "elevate your space",
    "timeless elegance",
    "game-changer",
    "must-have",
    "perfect addition",
    "stunning piece",
    "transform your home",
    "unparalleled",
    "exquisite craftsmanship",
    "look no further",
    "100% brand new",
    "best quality",
    "high quality",
  ].join("\n"),
  description_structure: [
    "- 1-2 sentence search-snippet hook grounded in visible facts (never open with \"Welcome to...\" or \"Thank you for visiting\").",
    "- Verified Specs & Dimensions bullet list (materials, measurements, colors, plug/fit, what is in the box — only facts visible in photos or supplier notes).",
    "- Practical Use, Styling & Gift Context (2-3 concise lines).",
    "- Care, Packaging & Buyer Clarity note (plus shop policy footer if configured).",
  ].join("\n"),
  formatting_rules: [
    "- Short paragraphs (2-3 lines max) for mobile Etsy buyers.",
    "- Plain hyphen (- ) bullets for specs and dimensions.",
    "- No ALL-CAPS shouting, no markdown syntax (**bold**, ##), and no excessive emojis.",
    "- Never mention suppliers, dropshipping, AliExpress, or missing specs (\"dimensions not provided\").",
  ].join("\n"),
  scene_design_theme:
    "Natural soft daylight, clean neutral surface (light oak, travertine, or matte linen), subtle realistic contact shadows, uncluttered editorial Etsy styling, true-to-life scale, zero text overlays or watermarks.",
};
