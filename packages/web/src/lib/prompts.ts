import { formatItemNumber } from "@open-etsy-studio/core/browser";
import type { ProductListItem } from "./types";

export function buildAgentCopyPrompt(products: readonly ProductListItem[], shopName?: string): string {
  const label = shopName ? ` for shop "${shopName}"` : "";
  if (products.length === 1) {
    const p = products[0];
    return [
      `Use the open-etsy-studio MCP tools (or studio-cli) to write an Etsy listing${label} for ${formatItemNumber(p.item_number)} "${p.title}" (product_id: ${p.id}).`,
      "1. Call studio_product_build_contact_sheet and visually inspect contact-sheet.jpg plus any pinned sizing images.",
      "2. Call studio_draft_save with a front-loaded 140-char title, grounded description, 13 multi-word tags (<=20 chars each), and 3+ level Etsy category.",
      "3. Review the Etsy/Google/Pinterest SEO scorecard returned and polish once if score < 85 or warnings remain.",
    ].join("\n");
  }

  const lines = products.map((p) => `- ${formatItemNumber(p.item_number)} "${p.title}" (product_id: ${p.id})`);
  return [
    `Use the open-etsy-studio MCP tools (or studio-cli) to check the queue and build Etsy listings${label} for these ${products.length} products:`,
    ...lines,
    "",
    "For each product: call studio_product_build_contact_sheet, inspect the sheet & sizing images visually, call studio_draft_save, and polish once if the SEO score < 85.",
  ].join("\n");
}

export function buildAgentScenesPrompt(product: ProductListItem, shopName?: string): string {
  const label = shopName ? ` in shop "${shopName}"` : "";
  return [
    `Use open-etsy-studio MCP tools to create clean Etsy product scenes for ${formatItemNumber(product.item_number)} "${product.title}" (product_id: ${product.id})${label}.`,
    "1. Call studio_scene_prepare to load the pinned reference photo and shop scene blueprint.",
    "2. If you have native image generation, generate each slot grounded on the reference photo and call studio_scene_import_and_scrub.",
    "3. If you do not have native image generation, call studio_scene_save_prompt_pack with copy-ready $0 I2I prompts for Flow/Gemini/ChatGPT.",
  ].join("\n");
}

export function buildLiveBridgeCommand(repoHint = "/path/to/open-etsy-studio", dataDir?: string | null): string {
  const normalizedRoot = repoHint.replace(/\\/g, "/").replace(/\/+$/, "");
  const cliPath = `${normalizedRoot}/packages/mcp/dist/cli.js`;
  const dataFlag = dataDir ? ` --data-dir "${dataDir.replace(/\\/g, "/")}"` : "";
  return `node "${cliPath}" wait --agent "Antigravity" --capabilities vision,image_gen${dataFlag}`;
}

export function buildAgentThemeAnalyzePrompt(
  shopName: string,
  imagePaths: readonly string[],
  slotLabel?: string | null,
): string {
  const target = slotLabel ? `custom slot "${slotLabel}"` : `global Scene Design Theme`;
  return [
    `Inspect these inspiration image(s) for Etsy shop "${shopName}" and write a concise 2-4 line reusable ${target}:`,
    ...imagePaths.map((p) => `- ${p}`),
    "",
    "Capture lighting, surfaces/textures, props/styling accents, and color palette/mood.",
    "Do NOT mention specific product nouns (no mug, lamp, jewelry, etc.) so it stays reusable.",
  ].join("\n");
}

export function buildMcpConfigJson(repoHint = "/path/to/open-etsy-studio", client: "antigravity" | "claude" | "cursor" | "codex") {
  const normalizedRoot = repoHint.replace(/\\/g, "/").replace(/\/+$/, "");
  const serverPath = `${normalizedRoot}/packages/mcp/dist/server.js`;
  if (client === "codex") {
    return `[mcp_servers.open-etsy-studio]\ncommand = "node"\nargs = ["${serverPath}"]\n`;
  }
  return JSON.stringify(
    {
      mcpServers: {
        "open-etsy-studio": {
          command: "node",
          args: [serverPath],
        },
      },
    },
    null,
    2,
  );
}
