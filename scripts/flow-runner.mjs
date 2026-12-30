#!/usr/bin/env node
/**
 * Deterministic Google Flow runner for Open Etsy Studio (zero LLM tokens per click).
 *
 * Uses playwright-core + a persistent local Chrome/Brave/Edge profile under
 * ./data/flow-chrome-profile so you log in once, then reuse the session for
 * batch all-in-one scene generation (upload all refs + paste 1 prompt ->
 * capture generated images -> Sharp EXIF/C2PA scrub into Studio).
 *
 * Usage:
 *   node scripts/flow-runner.mjs --product <productId>
 *   node scripts/flow-runner.mjs --login-only
 *   node scripts/flow-runner.mjs --product <productId> --dry-run
 *   node scripts/flow-runner.mjs --product <productId> --model "Nano Banana 3" --ratio "1:1" --outputs 2 --resolution 1k --thinking Medium
 */

import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, "..");

const DEFAULT_CONFIG = {
  server: "http://127.0.0.1:4321",
  model: "Nano Banana 3",
  ratio: "1:1",
  outputs: 2,
  resolution: "1k",
  thinking: "Medium",
  profileDir: path.join(REPO_ROOT, "data", "flow-chrome-profile"),
  timeoutSec: 210,
  loginTimeoutSec: 180,
};

function parseArgs(argv) {
  const opts = { ...DEFAULT_CONFIG, product: null, browser: null, dryRun: false, loginOnly: false, keepTmp: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--product" || a === "-p") opts.product = argv[++i];
    else if (a === "--server") opts.server = argv[++i];
    else if (a === "--model") opts.model = argv[++i];
    else if (a === "--ratio") opts.ratio = argv[++i];
    else if (a === "--outputs") opts.outputs = Number(argv[++i]);
    else if (a === "--resolution") opts.resolution = argv[++i];
    else if (a === "--thinking") opts.thinking = argv[++i];
    else if (a === "--profile") opts.profileDir = path.resolve(argv[++i]);
    else if (a === "--browser") opts.browser = argv[++i];
    else if (a === "--timeout") opts.timeoutSec = Number(argv[++i]);
    else if (a === "--dry-run") opts.dryRun = true;
    else if (a === "--login-only") opts.loginOnly = true;
    else if (a === "--keep-tmp") opts.keepTmp = true;
    else if (a === "--help" || a === "-h") {
      console.log(`Usage: node scripts/flow-runner.mjs [--product <id>] [--login-only] [--dry-run]
Options:
  --product, -p <id>     Product ID to generate scenes for
  --server <url>         Studio server URL (default: ${DEFAULT_CONFIG.server})
  --model <name>         Flow model (default: "${DEFAULT_CONFIG.model}")
  --ratio <ratio>        Aspect ratio (default: "${DEFAULT_CONFIG.ratio}")
  --outputs <n>          Outputs per shot: 1..4 (default: ${DEFAULT_CONFIG.outputs})
  --resolution <res>     1k or 2k (default: "${DEFAULT_CONFIG.resolution}")
  --thinking <level>     Low, Medium, or High (default: "${DEFAULT_CONFIG.thinking}")
  --profile <dir>        Persistent browser profile dir (default: ./data/flow-chrome-profile)
  --browser <path>       Explicit Chrome/Brave/Edge executable path
  --timeout <sec>        Max seconds to wait for generations (default: ${DEFAULT_CONFIG.timeoutSec})
  --login-only           Open Flow so you can log in once, then exit
  --dry-run              Download/extract bundle & check browser without opening Flow
  --keep-tmp             Keep ./data/tmp-flow/<productId> after completion`);
      process.exit(0);
    }
  }
  return opts;
}

function detectBrowser(explicitPath) {
  if (explicitPath) {
    if (!fs.existsSync(explicitPath)) throw new Error(`Browser not found: ${explicitPath}`);
    return explicitPath;
  }
  const candidates =
    process.platform === "win32"
      ? [
          "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
          "C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe",
          "C:\\Program Files\\BraveSoftware\\Brave-Browser\\Application\\brave.exe",
          "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe",
        ]
      : process.platform === "darwin"
        ? [
            "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
            "/Applications/Brave Browser.app/Contents/MacOS/Brave Browser",
            "/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge",
          ]
        : ["/usr/bin/google-chrome", "/usr/bin/chromium", "/usr/bin/chromium-browser", "/usr/bin/brave-browser"];
  const found = candidates.find((p) => fs.existsSync(p));
  if (!found) {
    throw new Error("Could not find Chrome, Brave, or Edge. Pass --browser <executablePath>.");
  }
  return found;
}

async function fetchAndExtractBundle(server, productId) {
  const tmpDir = path.join(REPO_ROOT, "data", "tmp-flow", productId);
  const zipPath = path.join(tmpDir, "bundle.zip");
  const extractDir = path.join(tmpDir, "bundle");
  fs.rmSync(tmpDir, { recursive: true, force: true });
  fs.mkdirSync(extractDir, { recursive: true });

  const url = `${server.replace(/\/$/, "")}/api/products/${encodeURIComponent(productId)}/flow-bundle`;
  const res = await fetch(url);
  if (!res.ok) throw new Error(`Failed to fetch flow-bundle (${res.status}): ${url}`);
  const buf = Buffer.from(await res.arrayBuffer());
  fs.writeFileSync(zipPath, buf);

  if (process.platform === "win32") {
    execFileSync(
      "powershell.exe",
      ["-NoProfile", "-Command", `Expand-Archive -Path '${zipPath.replace(/'/g, "''")}' -DestinationPath '${extractDir.replace(/'/g, "''")}' -Force`],
      { stdio: "pipe" }
    );
  } else {
    execFileSync("unzip", ["-oq", zipPath, "-d", extractDir], { stdio: "pipe" });
  }

  const packPath = path.join(extractDir, "prompt-pack.json");
  if (!fs.existsSync(packPath)) throw new Error("Missing prompt-pack.json inside flow-bundle zip.");
  const pack = JSON.parse(fs.readFileSync(packPath, "utf8"));

  const imgExts = new Set([".webp", ".jpg", ".jpeg", ".png"]);
  const refFiles = fs
    .readdirSync(extractDir)
    .filter((f) => imgExts.has(path.extname(f).toLowerCase()) && f.includes("reference"))
    .sort()
    .map((f) => path.join(extractDir, f));

  const templateDir = path.join(extractDir, "templates");
  if (fs.existsSync(templateDir)) {
    for (const f of fs.readdirSync(templateDir).sort()) {
      if (imgExts.has(path.extname(f).toLowerCase())) refFiles.push(path.join(templateDir, f));
    }
  }

  return {
    tmpDir,
    extractDir,
    refFiles,
    allInOnePrompt: pack?.brief?.allInOnePrompt || "",
    prompts: Array.isArray(pack?.prompts) ? pack.prompts : [],
    title: pack?.title || productId,
  };
}

async function waitForLogin(page, loginTimeoutSec) {
  const start = Date.now();
  const loggedInLocator = page.getByRole("tab", { name: /Projects/i }).or(page.getByText(/New project/i));
  if (await loggedInLocator.first().isVisible().catch(() => false)) return true;

  console.log(`\n[flow-runner] Not signed in yet — please sign in manually in the open browser window (waiting up to ${loginTimeoutSec}s)...`);
  while (Date.now() - start < loginTimeoutSec * 1000) {
    const ok =
      !page.url().includes("accounts.google.com") &&
      (await loggedInLocator.first().isVisible().catch(() => false));
    if (ok) {
      console.log("[flow-runner] Login detected!");
      return true;
    }
    await page.waitForTimeout(1500);
  }
  return false;
}

async function configureImageDefaults(page, opts) {
  // Open Agent settings (right panel icon — NOT top-bar View settings gear)
  const agentSettingsBtn = page.getByRole("button", { name: /Agent settings/i }).first();
  if (await agentSettingsBtn.isVisible({ timeout: 8000 }).catch(() => false)) {
    await agentSettingsBtn.click();
    await page.waitForTimeout(400);
  }

  const imageDefaults = page.getByText(/Image defaults/i).first();
  if (await imageDefaults.isVisible({ timeout: 4000 }).catch(() => false)) {
    await imageDefaults.click().catch(() => {});
    await page.waitForTimeout(300);
  }

  // Model radio
  const modelOpt = page.getByText(new RegExp(opts.model.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "i")).first();
  if (await modelOpt.isVisible({ timeout: 2500 }).catch(() => false)) await modelOpt.click().catch(() => {});

  // Aspect ratio dropdown
  const ratioBtn = page.getByRole("combobox").or(page.getByRole("button", { name: /\d+:\d+/ })).first();
  if (await ratioBtn.isVisible({ timeout: 2500 }).catch(() => false)) {
    const txt = (await ratioBtn.innerText().catch(() => "")).trim();
    if (!txt.includes(opts.ratio)) {
      await ratioBtn.click().catch(() => {});
      await page.waitForTimeout(250);
      const opt = page.getByRole("option", { name: new RegExp(opts.ratio) }).or(page.getByText(opts.ratio, { exact: false })).first();
      if (await opt.isVisible({ timeout: 2500 }).catch(() => false)) await opt.click().catch(() => {});
    }
  }

  // Number of outputs (x1..x4)
  const outBtn = page.getByRole("button", { name: new RegExp(`^x${opts.outputs}$`, "i") }).first();
  if (await outBtn.isVisible({ timeout: 2000 }).catch(() => false)) await outBtn.click().catch(() => {});

  // Resolution (1k / 2k)
  const resBtn = page.getByRole("button", { name: new RegExp(`^${opts.resolution}$`, "i") }).first();
  if (await resBtn.isVisible({ timeout: 2000 }).catch(() => false)) await resBtn.click().catch(() => {});

  // Thinking level (Low / Medium / High)
  const thinkBtn = page.getByRole("button", { name: new RegExp(`^${opts.thinking}$`, "i") }).first();
  if (await thinkBtn.isVisible({ timeout: 2000 }).catch(() => false)) await thinkBtn.click().catch(() => {});

  // Return to prompt panel if Back arrow is shown
  const backBtn = page.getByRole("button", { name: /back/i }).first();
  if (await backBtn.isVisible({ timeout: 1000 }).catch(() => false)) await backBtn.click().catch(() => {});
}

async function main() {
  const startedAt = Date.now();
  const opts = parseArgs(process.argv.slice(2));
  const browserPath = detectBrowser(opts.browser);

  if (!opts.loginOnly && !opts.product) {
    throw new Error("Provide --product <productId> (or --login-only). Run with --help for usage.");
  }

  let bundle = null;
  if (opts.product) {
    console.log(`[flow-runner] Fetching flow-bundle for ${opts.product}...`);
    bundle = await fetchAndExtractBundle(opts.server, opts.product);
    console.log(`[flow-runner] Bundle ready: ${bundle.refFiles.length} ref image(s), ${bundle.prompts.length} slot(s), prompt=${bundle.allInOnePrompt.length} chars`);
  }

  if (opts.dryRun) {
    console.log(
      JSON.stringify(
        {
          ok: true,
          mode: "dry-run",
          browserPath,
          profileDir: opts.profileDir,
          config: { model: opts.model, ratio: opts.ratio, outputs: opts.outputs, resolution: opts.resolution, thinking: opts.thinking },
          refFiles: bundle?.refFiles ?? [],
          slots: bundle?.prompts.map((p) => ({ id: p.id, label: p.label })) ?? [],
          promptLength: bundle?.allInOnePrompt.length ?? 0,
        },
        null,
        2
      )
    );
    return;
  }

  const { chromium } = await import("playwright-core");
  fs.mkdirSync(opts.profileDir, { recursive: true });

  console.log(`[flow-runner] Launching ${path.basename(browserPath)} with persistent profile ${opts.profileDir}`);
  const context = await chromium.launchPersistentContext(opts.profileDir, {
    executablePath: browserPath,
    headless: false,
    viewport: { width: 1440, height: 900 },
    acceptDownloads: true,
  });

  const page = context.pages()[0] || (await context.newPage());
  const outDir = bundle ? path.join(bundle.tmpDir, "out") : null;
  if (outDir) fs.mkdirSync(outDir, { recursive: true });

  const capturedImages = [];
  const seenUrls = new Set();

  // Capture generated full-res images directly from Flow CDN responses
  page.on("response", async (res) => {
    try {
      if (!outDir) return;
      const url = res.url();
      const ct = (res.headers()["content-type"] || "").toLowerCase();
      if (!ct.startsWith("image/jpeg") && !ct.startsWith("image/png")) return;
      if (!url.includes("flow-content.google") && !url.includes("flow.google.com/asb/")) return;
      if (url.includes("=s512")) return; // skip low-res thumbnails
      if (seenUrls.has(url)) return;
      const body = await res.body();
      if (body.length < 40_000) return; // skip tiny icons/avatars
      seenUrls.add(url);
      const ext = ct.includes("png") ? "png" : "jpg";
      const filePath = path.join(outDir, `flow-${String(capturedImages.length + 1).padStart(2, "0")}.${ext}`);
      fs.writeFileSync(filePath, body);
      capturedImages.push({ filePath, url, bytes: body.length });
      console.log(`[flow-runner] Captured image #${capturedImages.length} (${Math.round(body.length / 1024)} KB)`);
    } catch {
      // ignore aborted/streamed responses
    }
  });

  try {
    await page.goto("https://flow.google.com/", { waitUntil: "domcontentloaded", timeout: 45000 });
    const loggedIn = await waitForLogin(page, opts.loginTimeoutSec);
    if (!loggedIn) {
      throw new Error("Timed out waiting for Google Flow sign-in.");
    }

    if (opts.loginOnly) {
      console.log("[flow-runner] Login saved in persistent profile! You can now run with --product <id>.");
      return;
    }

    // 1. Go to Projects -> + New project
    const projectsTab = page.getByRole("tab", { name: /Projects/i }).first();
    if (await projectsTab.isVisible({ timeout: 5000 }).catch(() => false)) {
      await projectsTab.click();
      await page.waitForTimeout(500);
    }
    const newProjBtn = page.getByRole("button", { name: /New project/i }).first();
    await newProjBtn.click({ timeout: 15000 });
    await page.waitForURL(/\/project\//, { timeout: 20000 });
    const projectUrl = page.url();
    console.log(`[flow-runner] Created project: ${projectUrl}`);

    // 2. Apply Image defaults
    await configureImageDefaults(page, opts);
    console.log(`[flow-runner] Defaults set: ${opts.model} · ${opts.ratio} · x${opts.outputs} · ${opts.resolution} · ${opts.thinking}`);

    // 3. Upload ALL reference images in one shot
    if (bundle.refFiles.length > 0) {
      const fileInput = page.locator('input[type="file"]').first();
      await fileInput.setInputFiles(bundle.refFiles);
      await page.waitForTimeout(1000);

      // Accept first-time "Rights to use this image" modal if shown
      const agreeBtn = page.getByRole("button", { name: /I agree/i }).first();
      if (await agreeBtn.isVisible({ timeout: 3000 }).catch(() => false)) {
        await agreeBtn.click();
        await page.waitForTimeout(800);
      }
      console.log(`[flow-runner] Uploaded ${bundle.refFiles.length} reference image(s).`);
    }

    // 4. Paste all-in-one prompt ONCE and submit
    const expectedCount = Math.max(1, bundle.prompts.length);
    const promptInput = page
      .getByPlaceholder(/What do you want to create/i)
      .or(page.locator("textarea, [contenteditable='true']").last());
    await promptInput.click({ timeout: 10000 });
    await promptInput.fill(bundle.allInOnePrompt);
    await page.waitForTimeout(300);
    await page.keyboard.press("Enter");
    console.log(`[flow-runner] Submitted all-in-one prompt — waiting for ${expectedCount} scene(s)...`);

    // 5. Wait for expected CDN images to finish downloading
    const waitStart = Date.now();
    while (capturedImages.length < expectedCount && Date.now() - waitStart < opts.timeoutSec * 1000) {
      await page.waitForTimeout(2000);
    }

    if (capturedImages.length === 0) {
      throw new Error("No generated high-res images were captured. Check the open Flow project window.");
    }

    // 6. Import & Sharp-scrub directly into Open Etsy Studio
    const scenes = capturedImages.slice(0, expectedCount).map((img, i) => ({
      filePath: img.filePath,
      presetKey: bundle.prompts[i]?.id || `scene-${i + 1}`,
      prompt: bundle.prompts[i]?.prompt || "Generated via scripts/flow-runner.mjs (Google Flow)",
      altText: `${bundle.title} — ${bundle.prompts[i]?.label || `Scene ${i + 1}`}`,
      approved: true,
    }));

    const cliOut = execFileSync(
      process.execPath,
      [path.join(REPO_ROOT, "packages", "mcp", "dist", "cli.js"), "studio_scene_import_and_scrub", JSON.stringify({ productId: opts.product, scenes })],
      { encoding: "utf8" }
    );
    const imported = JSON.parse(cliOut);
    const durationSec = Math.round((Date.now() - startedAt) / 1000);

    console.log(
      JSON.stringify(
        {
          ok: true,
          productId: opts.product,
          projectUrl,
          capturedCount: capturedImages.length,
          importedCount: imported.importedCount,
          allCleanVerified: imported.allCleanVerified,
          durationSec,
        },
        null,
        2
      )
    );
  } finally {
    await context.close();
    if (bundle && !opts.keepTmp) {
      fs.rmSync(bundle.tmpDir, { recursive: true, force: true });
    }
  }
}

main().catch((err) => {
  console.error("[flow-runner] ERROR:", err instanceof Error ? err.message : err);
  process.exit(1);
});
