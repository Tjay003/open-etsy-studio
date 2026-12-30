#!/usr/bin/env node
/**
 * Deterministic Google Flow runner for Open Etsy Studio (zero LLM tokens per click).
 *
 * Uses playwright-core + a persistent local Chrome/Brave/Edge profile under
 * ./data/flow-chrome-profile so you log in once, then reuse the session for
 * single or pooled multi-tab batch scene generation (upload refs + paste prompt ->
 * capture full-res 1K images -> auto top-up missing slots -> Sharp EXIF/C2PA scrub).
 *
 * Usage:
 *   node scripts/flow-runner.mjs --product <productId>
 *   node scripts/flow-runner.mjs --products <id1,id2,id3> --concurrency 3
 *   node scripts/flow-runner.mjs --login-only
 *   node scripts/flow-runner.mjs --check-auth
 *   node scripts/flow-runner.mjs --product <productId> --slots scene-3,scene-4
 *   node scripts/flow-runner.mjs --product <productId> --dry-run
 */

import { execFileSync, spawn } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, "..");

const AUTH_STATE_FILENAME = "oes-flow-auth.json";
const MIN_FULL_RES_BYTES = 40_000;
const AUTH_CHECK_TIMEOUT_MS = 12_000;
const TOP_UP_TIMEOUT_MS = 90_000;
const CANCEL_POLL_INTERVAL_MS = 4_000;

const DEFAULT_CONFIG = {
  server: "http://127.0.0.1:4321",
  model: "Nano Banana 3",
  ratio: "1:1",
  outputs: 2,
  resolution: "1k",
  thinking: "Medium",
  concurrency: 3,
  profileDir: path.join(REPO_ROOT, "data", "flow-chrome-profile"),
  timeoutSec: 210,
  loginTimeoutSec: 180,
};

function emitResult(payload) {
  console.log(`FLOW_RESULT_JSON:${JSON.stringify(payload)}`);
}

function clampConcurrency(value) {
  const n = Number(value);
  if (!Number.isFinite(n)) return DEFAULT_CONFIG.concurrency;
  return Math.max(1, Math.min(5, Math.round(n)));
}

function parseListFlag(raw) {
  if (!raw || typeof raw !== "string") return [];
  return raw
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
}

function parseArgs(argv) {
  const opts = {
    ...DEFAULT_CONFIG,
    product: null,
    products: [],
    slots: [],
    taskId: null,
    taskMap: {},
    browser: null,
    dryRun: false,
    loginOnly: false,
    verifyOnly: false,
    checkAuth: false,
    keepTmp: false,
  };

  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--product" || a === "-p") opts.product = argv[++i];
    else if (a === "--products") opts.products = parseListFlag(argv[++i]);
    else if (a === "--concurrency") opts.concurrency = clampConcurrency(argv[++i]);
    else if (a === "--slots") opts.slots = parseListFlag(argv[++i]);
    else if (a === "--task-id") opts.taskId = argv[++i];
    else if (a === "--task-map") {
      const raw = argv[++i];
      if (raw) {
        try {
          const parsed = JSON.parse(raw);
          if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
            opts.taskMap = parsed;
          }
        } catch {
          throw new Error(`Invalid JSON for --task-map: ${raw}`);
        }
      }
    } else if (a === "--check-auth") opts.checkAuth = true;
    else if (a === "--verify-only") opts.verifyOnly = true;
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
      console.log(`Usage: node scripts/flow-runner.mjs [--product <id> | --products <id1,id2>] [--login-only] [--check-auth] [--dry-run]
Options:
  --product, -p <id>     Single product ID to generate scenes for
  --products <id1,id2>   Comma-separated product IDs for pooled multi-tab batch
  --concurrency <n>      Concurrent product tabs: 1..5 (default: ${DEFAULT_CONFIG.concurrency})
  --slots <id1,id2>      Optional target slot IDs (single-product missing-slot top-up)
  --task-id <id>         Optional Studio task ID for cooperative cancel polling
  --task-map <json>      Optional JSON map { [productId]: taskId } for batch polling
  --check-auth           Non-interactive browser/profile Cookies check (prints JSON & exits 0)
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
  --dry-run              Fetch manifest/bundle & check browser without opening Flow
  --keep-tmp             Keep ./data/tmp-flow/<productId> after completion`);
      process.exit(0);
    }
  }

  // Normalize product list
  if (opts.product && !opts.products.includes(opts.product)) {
    opts.products = [opts.product, ...opts.products];
  }
  opts.products = [...new Set(opts.products)];
  if (opts.taskId && opts.products.length === 1 && !opts.taskMap[opts.products[0]]) {
    opts.taskMap[opts.products[0]] = opts.taskId;
  }

  return opts;
}

function getBrowserCandidates() {
  if (process.platform === "win32") {
    return [
      { name: "Google Chrome", path: "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe" },
      { name: "Google Chrome", path: "C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe" },
      { name: "Brave", path: "C:\\Program Files\\BraveSoftware\\Brave-Browser\\Application\\brave.exe" },
      { name: "Microsoft Edge", path: "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe" },
    ];
  }
  if (process.platform === "darwin") {
    return [
      { name: "Google Chrome", path: "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome" },
      { name: "Brave", path: "/Applications/Brave Browser.app/Contents/MacOS/Brave Browser" },
      { name: "Microsoft Edge", path: "/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge" },
    ];
  }
  return [
    { name: "Google Chrome", path: "/usr/bin/google-chrome" },
    { name: "Chromium", path: "/usr/bin/chromium" },
    { name: "Chromium", path: "/usr/bin/chromium-browser" },
    { name: "Brave", path: "/usr/bin/brave-browser" },
  ];
}

function detectBrowserOptional(explicitPath) {
  if (explicitPath) {
    if (!fs.existsSync(explicitPath)) {
      return { found: false, name: null, path: explicitPath };
    }
    return { found: true, name: path.basename(explicitPath), path: explicitPath };
  }
  const found = getBrowserCandidates().find((c) => fs.existsSync(c.path));
  return found ? { found: true, name: found.name, path: found.path } : { found: false, name: null, path: null };
}

function detectBrowser(explicitPath) {
  const info = detectBrowserOptional(explicitPath);
  if (!info.found || !info.path) {
    if (explicitPath) throw new Error(`Browser not found: ${explicitPath}`);
    throw new Error("Could not find Chrome, Brave, or Edge. Pass --browser <executablePath>.");
  }
  return info.path;
}

function writeAuthState(profileDir, state) {
  fs.mkdirSync(profileDir, { recursive: true });
  const filePath = path.join(profileDir, AUTH_STATE_FILENAME);
  fs.writeFileSync(
    filePath,
    JSON.stringify({ ...state, checkedAt: new Date().toISOString() }, null, 2),
    "utf8"
  );
}

function readAuthState(profileDir) {
  try {
    const filePath = path.join(profileDir, AUTH_STATE_FILENAME);
    if (!fs.existsSync(filePath)) return null;
    const parsed = JSON.parse(fs.readFileSync(filePath, "utf8"));
    return parsed && typeof parsed === "object" ? parsed : null;
  } catch {
    return null;
  }
}

function checkProfileCookies(profileDir) {
  const profileInitialized = fs.existsSync(profileDir);
  if (!profileInitialized) {
    return { profileInitialized: false, cookiesFound: false, signedIn: false, lastAuthError: null };
  }
  const cookiesNetwork = path.join(profileDir, "Default", "Network", "Cookies");
  const cookiesLegacy = path.join(profileDir, "Default", "Cookies");
  const cookiesFound = fs.existsSync(cookiesNetwork) || fs.existsSync(cookiesLegacy);
  const authState = readAuthState(profileDir);
  return {
    profileInitialized: true,
    cookiesFound,
    signedIn: Boolean(cookiesFound && authState?.verified === true),
    lastAuthError: authState?.verified === false ? authState.reason || null : null,
  };
}

function sha256(buf) {
  return crypto.createHash("sha256").update(buf).digest("hex");
}

function normalizeManifestPrompts(rawPrompts) {
  if (!Array.isArray(rawPrompts)) return [];
  return rawPrompts.map((p, idx) => ({
    id: typeof p?.id === "string" && p.id.trim() ? p.id.trim() : `slot-${idx + 1}`,
    label: typeof p?.label === "string" && p.label.trim() ? p.label.trim() : `Scene ${idx + 1}`,
    prompt: typeof p?.prompt === "string" ? p.prompt : "",
  }));
}

async function fetchProductBundle(server, productId, onlySlots) {
  const baseUrl = server.replace(/\/$/, "");
  const tmpDir = path.join(REPO_ROOT, "data", "tmp-flow", productId);
  fs.rmSync(tmpDir, { recursive: true, force: true });
  fs.mkdirSync(tmpDir, { recursive: true });

  // 1. Prefer fast local JSON manifest (no ZIP / no PowerShell Expand-Archive)
  const slotsQuery =
    onlySlots && onlySlots.length > 0
      ? `?slots=${encodeURIComponent(onlySlots.join(","))}`
      : "";
  const manifestUrl = `${baseUrl}/api/products/${encodeURIComponent(productId)}/flow-manifest${slotsQuery}`;
  const manifestRes = await fetch(manifestUrl);

  if (manifestRes.ok) {
    const manifest = await manifestRes.json();
    const refFiles = [];
    for (const r of Array.isArray(manifest?.refFiles) ? manifest.refFiles : []) {
      const p = typeof r === "string" ? r : r?.absPath;
      if (p && fs.existsSync(p)) refFiles.push(p);
    }
    for (const t of Array.isArray(manifest?.templateFiles) ? manifest.templateFiles : []) {
      const p = typeof t === "string" ? t : t?.absPath;
      if (p && fs.existsSync(p)) refFiles.push(p);
    }

    const allPrompts = normalizeManifestPrompts(manifest?.prompts);
    const targetIds =
      onlySlots && onlySlots.length > 0
        ? onlySlots
        : Array.isArray(manifest?.targetSlotIds) && manifest.targetSlotIds.length > 0
          ? manifest.targetSlotIds
          : [];
    const targetPrompts =
      onlySlots && onlySlots.length > 0
        ? allPrompts.filter((p) => onlySlots.includes(p.id))
        : allPrompts;
    const prompts = targetPrompts.length > 0 ? targetPrompts : allPrompts;

    const useTargetedPrompt =
      onlySlots &&
      onlySlots.length > 0 &&
      typeof manifest?.missingSlotsPrompt === "string" &&
      manifest.missingSlotsPrompt.trim().length > 0;

    return {
      source: "manifest",
      tmpDir,
      refFiles,
      prompts,
      allPrompts,
      targetSlotIds: targetIds,
      allInOnePrompt: useTargetedPrompt
        ? manifest.missingSlotsPrompt
        : manifest?.allInOnePrompt || "",
      title: manifest?.title || productId,
    };
  }

  // Only fall back to legacy ZIP bundle if /flow-manifest is 404
  if (manifestRes.status !== 404) {
    throw new Error(`Failed to fetch flow-manifest (${manifestRes.status}): ${manifestUrl}`);
  }

  const zipPath = path.join(tmpDir, "bundle.zip");
  const extractDir = path.join(tmpDir, "bundle");
  fs.mkdirSync(extractDir, { recursive: true });

  const bundleUrl = `${baseUrl}/api/products/${encodeURIComponent(productId)}/flow-bundle`;
  const res = await fetch(bundleUrl);
  if (!res.ok) throw new Error(`Failed to fetch flow-bundle (${res.status}): ${bundleUrl}`);
  const buf = Buffer.from(await res.arrayBuffer());
  fs.writeFileSync(zipPath, buf);

  if (process.platform === "win32") {
    execFileSync(
      "powershell.exe",
      [
        "-NoProfile",
        "-Command",
        `Expand-Archive -Path '${zipPath.replace(/'/g, "''")}' -DestinationPath '${extractDir.replace(/'/g, "''")}' -Force`,
      ],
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

  const allPrompts = normalizeManifestPrompts(pack?.prompts);
  const filteredPrompts =
    onlySlots && onlySlots.length > 0
      ? allPrompts.filter((p) => onlySlots.includes(p.id))
      : allPrompts;
  const prompts = filteredPrompts.length > 0 ? filteredPrompts : allPrompts;

  return {
    source: "bundle",
    tmpDir,
    refFiles,
    prompts,
    allPrompts,
    targetSlotIds: prompts.map((p) => p.id),
    allInOnePrompt: pack?.brief?.allInOnePrompt || "",
    title: pack?.title || productId,
  };
}

async function isTaskCancelled(server, taskId) {
  if (!taskId) return false;
  try {
    const res = await fetch(
      `${server.replace(/\/$/, "")}/api/tasks/${encodeURIComponent(taskId)}`,
      { signal: AbortSignal.timeout(3000) }
    );
    if (!res.ok) return false;
    const data = await res.json();
    const status = data?.task?.status ?? data?.status;
    return status === "cancelled";
  } catch {
    return false;
  }
}

async function waitForLogin(page, loginTimeoutSec) {
  const start = Date.now();
  const loggedInLocator = page
    .getByRole("tab", { name: /Projects/i })
    .or(page.getByText(/New project/i));
  if (
    !page.url().includes("accounts.google.com") &&
    (await loggedInLocator.first().isVisible().catch(() => false))
  ) {
    return true;
  }

  console.log(
    `\n[flow-runner] Not signed in yet — please sign in manually in the open browser window (waiting up to ${loginTimeoutSec}s)...`
  );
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

async function checkAuthenticatedFast(page, timeoutMs = AUTH_CHECK_TIMEOUT_MS) {
  const start = Date.now();
  const loggedInLocator = page
    .getByRole("tab", { name: /Projects/i })
    .or(page.getByRole("button", { name: /New project/i }))
    .or(page.getByText(/New project/i));
  const signInLocator = page
    .getByRole("button", { name: /Sign in/i })
    .or(page.getByRole("link", { name: /Sign in/i }));
  const marketingCtaLocator = page
    .getByRole("button", { name: /Create with Google Flow/i })
    .or(page.getByRole("link", { name: /Create with Google Flow/i }));

  while (Date.now() - start < timeoutMs) {
    const currentUrl = page.url();
    if (currentUrl.includes("accounts.google.com")) {
      return { ok: false, reason: "Redirected to Google Sign-In (accounts.google.com)." };
    }
    if (currentUrl.includes("/about")) {
      return { ok: false, reason: "Redirected to Google Flow landing page (/about) — not signed in." };
    }
    if (await loggedInLocator.first().isVisible().catch(() => false)) {
      return { ok: true, reason: null };
    }
    if (await marketingCtaLocator.first().isVisible().catch(() => false)) {
      return { ok: false, reason: "Google Flow shows 'Create with Google Flow' — not signed in." };
    }
    if (await signInLocator.first().isVisible().catch(() => false)) {
      return { ok: false, reason: "Google Flow shows Sign-In button instead of Projects/New project." };
    }
    await page.waitForTimeout(500);
  }
  return { ok: false, reason: "Timed out checking Google Flow session (12s)." };
}

async function verifyProfileHeadless(browserPath, profileDir) {
  const { chromium } = await import("playwright-core");
  const context = await chromium.launchPersistentContext(profileDir, {
    executablePath: browserPath,
    headless: true,
    ignoreDefaultArgs: ["--enable-automation", "--no-sandbox"],
    viewport: { width: 1440, height: 900 },
  });
  try {
    const page = context.pages()[0] || (await context.newPage());
    await page.goto("https://flow.google.com/", { waitUntil: "domcontentloaded", timeout: 45000 });
    return await checkAuthenticatedFast(page, AUTH_CHECK_TIMEOUT_MS);
  } finally {
    await context.close();
  }
}

async function launchGenuineLoginBrowser(browserPath, profileDir) {
  fs.mkdirSync(profileDir, { recursive: true });
  console.log(
    `[flow-runner] Opening unmodified ${path.basename(browserPath)} for sign-in (no automation flags). Sign in to Google Flow, then close that browser window to verify.`
  );
  await new Promise((resolve, reject) => {
    const child = spawn(
      browserPath,
      [
        `--user-data-dir=${profileDir}`,
        "--no-first-run",
        "--no-default-browser-check",
        "https://flow.google.com/",
      ],
      { stdio: "ignore" }
    );
    child.once("exit", () => resolve());
    child.once("error", reject);
  });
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
  const modelOpt = page
    .getByText(new RegExp(opts.model.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "i"))
    .first();
  if (await modelOpt.isVisible({ timeout: 2500 }).catch(() => false)) {
    await modelOpt.click().catch(() => {});
  }

  // Aspect ratio dropdown
  const ratioBtn = page
    .getByRole("combobox")
    .or(page.getByRole("button", { name: /\d+:\d+/ }))
    .first();
  if (await ratioBtn.isVisible({ timeout: 2500 }).catch(() => false)) {
    const txt = (await ratioBtn.innerText().catch(() => "")).trim();
    if (!txt.includes(opts.ratio)) {
      await ratioBtn.click().catch(() => {});
      await page.waitForTimeout(250);
      const opt = page
        .getByRole("option", { name: new RegExp(opts.ratio) })
        .or(page.getByText(opts.ratio, { exact: false }))
        .first();
      if (await opt.isVisible({ timeout: 2500 }).catch(() => false)) {
        await opt.click().catch(() => {});
      }
    }
  }

  // Number of outputs (x1..x4)
  const outBtn = page.getByRole("button", { name: new RegExp(`^x${opts.outputs}$`, "i") }).first();
  if (await outBtn.isVisible({ timeout: 2000 }).catch(() => false)) {
    await outBtn.click().catch(() => {});
  }

  // Resolution (1k / 2k)
  const resBtn = page.getByRole("button", { name: new RegExp(`^${opts.resolution}$`, "i") }).first();
  if (await resBtn.isVisible({ timeout: 2000 }).catch(() => false)) {
    await resBtn.click().catch(() => {});
  }

  // Thinking level (Low / Medium / High)
  const thinkBtn = page.getByRole("button", { name: new RegExp(`^${opts.thinking}$`, "i") }).first();
  if (await thinkBtn.isVisible({ timeout: 2000 }).catch(() => false)) {
    await thinkBtn.click().catch(() => {});
  }

  // Return to prompt panel if Back arrow is shown
  const backBtn = page.getByRole("button", { name: /back/i }).first();
  if (await backBtn.isVisible({ timeout: 1000 }).catch(() => false)) {
    await backBtn.click().catch(() => {});
  }
}

async function tryDownloadFallback(page, state, expectedCount) {
  if (state.capturedImages.length >= expectedCount) return;

  console.log(
    `[flow-runner] Passive capture got ${state.capturedImages.length}/${expectedCount} — attempting Download menu (1K Original size) fallback...`
  );

  const downloadButtons = page.getByRole("button", { name: /Download/i });
  const btnCount = await downloadButtons.count().catch(() => 0);

  for (let i = 0; i < btnCount && state.capturedImages.length < expectedCount; i++) {
    try {
      const btn = downloadButtons.nth(i);
      if (!(await btn.isVisible().catch(() => false))) continue;

      const downloadPromise = page.waitForEvent("download", { timeout: 6000 }).catch(() => null);
      await btn.click({ timeout: 3000 }).catch(() => {});
      await page.waitForTimeout(350);

      // Look for "1K Original size" / "Original" menu item if a popover menu opened
      const menuItem = page
        .getByRole("menuitem", { name: /1K\s*Original|Original\s*size|Original/i })
        .or(page.getByText(/1K\s*Original\s*size|Original\s*size/i))
        .first();
      if (await menuItem.isVisible({ timeout: 1500 }).catch(() => false)) {
        await menuItem.click({ timeout: 3000 }).catch(() => {});
      }

      const download = await downloadPromise;
      if (download) {
        const tmpFile = path.join(state.outDir, `dl-tmp-${Date.now()}-${i}.bin`);
        await download.saveAs(tmpFile);
        if (fs.existsSync(tmpFile)) {
          const buf = fs.readFileSync(tmpFile);
          fs.unlinkSync(tmpFile);
          const suggested = download.suggestedFilename() || "";
          const ext = suggested.toLowerCase().endsWith(".png") ? "png" : "jpg";
          state.recordBuffer(buf, ext, `download:${suggested || i}`);
        }
      }
      await page.waitForTimeout(400);
    } catch {
      // Ignore individual card download failures.
    }
  }
}

async function waitForImagesWithCancel(page, state, targetCount, maxWaitMs, opts, taskId) {
  const start = Date.now();
  let lastPoll = 0;
  while (state.capturedImages.length < targetCount && Date.now() - start < maxWaitMs) {
    if (taskId && Date.now() - lastPoll >= CANCEL_POLL_INTERVAL_MS) {
      lastPoll = Date.now();
      if (await isTaskCancelled(opts.server, taskId)) {
        return { cancelled: true };
      }
    }
    await page.waitForTimeout(1500);
  }
  return { cancelled: false };
}

function buildTopUpPrompt(missingPrompts) {
  const labels = missingPrompts.map((p, idx) => `${idx + 1}. [${p.label}] ${p.prompt.trim()}`);
  return [
    `Using the same locked product reference ingredient in this project, generate the remaining ${missingPrompts.length} missing standalone full-frame Etsy listing photo(s) only (do NOT repeat earlier shots, no grid or collage):`,
    "",
    ...labels,
  ].join("\n");
}

function computeAggregateStatus(results) {
  if (results.length === 0) return "error";
  if (results.every((r) => r.status === "ok")) return "ok";
  if (results.every((r) => r.status === "cancelled")) return "cancelled";
  if (results.some((r) => r.status === "auth_required")) return "auth_required";
  if (results.some((r) => r.status === "ui_drift")) return "ui_drift";
  if (results.some((r) => r.status === "partial" || r.status === "ok")) return "partial";
  if (results.some((r) => r.status === "timeout")) return "timeout";
  return "error";
}

function makeEmptyResult(productId, taskId, status, error, durationSec = 0) {
  return {
    productId,
    taskId: taskId || null,
    projectUrl: null,
    capturedCount: 0,
    expectedCount: 0,
    importedCount: 0,
    allCleanVerified: false,
    missingSlots: [],
    durationSec,
    status,
    error: error || null,
  };
}

async function runProductInTab(context, existingPage, productId, opts) {
  const startedAt = Date.now();
  const taskId = opts.taskMap[productId] || null;
  const onlySlots = opts.products.length === 1 ? opts.slots : [];

  let bundle = null;
  let page = existingPage || null;
  let projectUrl = null;

  try {
    if (await isTaskCancelled(opts.server, taskId)) {
      return makeEmptyResult(productId, taskId, "cancelled", "Cancelled before start.");
    }

    console.log(`[flow-runner] Fetching manifest/bundle for ${productId}...`);
    bundle = await fetchProductBundle(opts.server, productId, onlySlots);
    const expectedCount = Math.max(1, bundle.prompts.length);
    console.log(
      `[flow-runner] [${productId}] Ready (${bundle.source}): ${bundle.refFiles.length} ref(s), ${expectedCount} slot(s), prompt=${bundle.allInOnePrompt.length} chars`
    );

    const outDir = path.join(bundle.tmpDir, "out");
    fs.mkdirSync(outDir, { recursive: true });

    const state = {
      outDir,
      capturedImages: [],
      seenUrls: new Set(),
      seenHashes: new Set(),
      recordBuffer(buf, ext, sourceLabel) {
        if (!buf || buf.length < MIN_FULL_RES_BYTES) return false;
        const hash = sha256(buf);
        if (this.seenHashes.has(hash)) return false;
        this.seenHashes.add(hash);
        const filePath = path.join(
          this.outDir,
          `flow-${String(this.capturedImages.length + 1).padStart(2, "0")}.${ext}`
        );
        fs.writeFileSync(filePath, buf);
        this.capturedImages.push({ filePath, source: sourceLabel, bytes: buf.length, hash });
        console.log(
          `[flow-runner] [${productId}] Captured image #${this.capturedImages.length} (${Math.round(buf.length / 1024)} KB, ${ext})`
        );
        return true;
      },
    };

    if (!page) {
      page = await context.newPage();
    }

    page.on("response", async (res) => {
      try {
        const url = res.url();
        const ct = (res.headers()["content-type"] || "").toLowerCase();
        if (!ct.startsWith("image/jpeg") && !ct.startsWith("image/png")) return;
        if (!url.includes("flow-content.google") && !url.includes("flow.google.com/asb/")) return;
        if (url.includes("=s512")) return;
        if (state.seenUrls.has(url)) return;
        const body = await res.body();
        if (body.length < MIN_FULL_RES_BYTES) return;
        state.seenUrls.add(url);
        const ext = ct.includes("png") ? "png" : "jpg";
        state.recordBuffer(body, ext, url);
      } catch {
        // ignore aborted/streamed responses
      }
    });

    if (!page.url().includes("flow.google.com")) {
      await page.goto("https://flow.google.com/", { waitUntil: "domcontentloaded", timeout: 45000 });
      const auth = await checkAuthenticatedFast(page, AUTH_CHECK_TIMEOUT_MS);
      if (!auth.ok) {
        return {
          ...makeEmptyResult(
            productId,
            taskId,
            "auth_required",
            auth.reason,
            Math.round((Date.now() - startedAt) / 1000)
          ),
          expectedCount,
        };
      }
    }

    // 1. Go to Projects -> + New project
    const projectsTab = page.getByRole("tab", { name: /Projects/i }).first();
    if (await projectsTab.isVisible({ timeout: 5000 }).catch(() => false)) {
      await projectsTab.click();
      await page.waitForTimeout(500);
    }
    const newProjBtn = page.getByRole("button", { name: /New project/i }).first();
    try {
      await newProjBtn.click({ timeout: 15000 });
      await page.waitForURL(/\/project\//, { timeout: 20000 });
      projectUrl = page.url();
    } catch (err) {
      return {
        ...makeEmptyResult(
          productId,
          taskId,
          "ui_drift",
          `Could not create Flow project (UI changed?): ${err instanceof Error ? err.message : String(err)}`,
          Math.round((Date.now() - startedAt) / 1000)
        ),
        expectedCount,
      };
    }
    console.log(`[flow-runner] [${productId}] Created project: ${projectUrl}`);

    // 2. Apply Image defaults
    await configureImageDefaults(page, opts);
    console.log(
      `[flow-runner] [${productId}] Defaults: ${opts.model} · ${opts.ratio} · x${opts.outputs} · ${opts.resolution} · ${opts.thinking}`
    );

    // 3. Upload ALL reference images in one shot
    if (bundle.refFiles.length > 0) {
      const fileInput = page.locator('input[type="file"]').first();
      await fileInput.setInputFiles(bundle.refFiles);
      await page.waitForTimeout(1000);

      const agreeBtn = page.getByRole("button", { name: /I agree/i }).first();
      if (await agreeBtn.isVisible({ timeout: 3000 }).catch(() => false)) {
        await agreeBtn.click();
        await page.waitForTimeout(800);
      }
      console.log(`[flow-runner] [${productId}] Uploaded ${bundle.refFiles.length} ref image(s).`);
    }

    if (await isTaskCancelled(opts.server, taskId)) {
      return {
        ...makeEmptyResult(productId, taskId, "cancelled", "Cancelled before prompt submission."),
        projectUrl,
        expectedCount,
        durationSec: Math.round((Date.now() - startedAt) / 1000),
      };
    }

    // 4. Submit all-in-one prompt
    const promptInput = page
      .getByPlaceholder(/What do you want to create/i)
      .or(page.locator("textarea, [contenteditable='true']").last());
    try {
      await promptInput.click({ timeout: 10000 });
      await promptInput.fill(bundle.allInOnePrompt);
      await page.waitForTimeout(300);
      await page.keyboard.press("Enter");
    } catch (err) {
      return {
        ...makeEmptyResult(
          productId,
          taskId,
          "ui_drift",
          `Could not submit prompt (UI changed?): ${err instanceof Error ? err.message : String(err)}`,
          Math.round((Date.now() - startedAt) / 1000)
        ),
        projectUrl,
        expectedCount,
      };
    }
    console.log(`[flow-runner] [${productId}] Submitted prompt — waiting for ${expectedCount} scene(s)...`);

    // 5. Passive CDN capture wait with cooperative cancellation
    const wait1 = await waitForImagesWithCancel(
      page,
      state,
      expectedCount,
      opts.timeoutSec * 1000,
      opts,
      taskId
    );
    if (wait1.cancelled) {
      return {
        ...makeEmptyResult(productId, taskId, "cancelled", "Task cancelled by user."),
        projectUrl,
        capturedCount: state.capturedImages.length,
        expectedCount,
        durationSec: Math.round((Date.now() - startedAt) / 1000),
      };
    }

    // 6. Download menu fallback (1K Original size) if passive capture is short
    if (state.capturedImages.length < expectedCount) {
      await tryDownloadFallback(page, state, expectedCount);
    }

    // 7. 5/5 Auto Top-Up (1 retry) if we captured some but not all expected slots
    if (state.capturedImages.length > 0 && state.capturedImages.length < expectedCount) {
      const missingPrompts = bundle.prompts.slice(state.capturedImages.length);
      if (missingPrompts.length > 0 && !(await isTaskCancelled(opts.server, taskId))) {
        console.log(
          `[flow-runner] [${productId}] Auto top-up: requesting ${missingPrompts.length} missing slot(s): ${missingPrompts.map((p) => p.label).join(", ")}`
        );
        try {
          await promptInput.click({ timeout: 5000 });
          await promptInput.fill(buildTopUpPrompt(missingPrompts));
          await page.waitForTimeout(300);
          await page.keyboard.press("Enter");

          const wait2 = await waitForImagesWithCancel(
            page,
            state,
            expectedCount,
            TOP_UP_TIMEOUT_MS,
            opts,
            taskId
          );
          if (wait2.cancelled) {
            return {
              ...makeEmptyResult(productId, taskId, "cancelled", "Task cancelled during top-up."),
              projectUrl,
              capturedCount: state.capturedImages.length,
              expectedCount,
              durationSec: Math.round((Date.now() - startedAt) / 1000),
            };
          }

          if (state.capturedImages.length < expectedCount) {
            await tryDownloadFallback(page, state, expectedCount);
          }
        } catch (err) {
          console.warn(
            `[flow-runner] [${productId}] Top-up retry skipped: ${err instanceof Error ? err.message : String(err)}`
          );
        }
      }
    }

    // Final cancel check before importing scenes
    if (await isTaskCancelled(opts.server, taskId)) {
      return {
        ...makeEmptyResult(productId, taskId, "cancelled", "Task cancelled before import."),
        projectUrl,
        capturedCount: state.capturedImages.length,
        expectedCount,
        durationSec: Math.round((Date.now() - startedAt) / 1000),
      };
    }

    if (state.capturedImages.length === 0) {
      return {
        productId,
        taskId,
        projectUrl,
        capturedCount: 0,
        expectedCount,
        importedCount: 0,
        allCleanVerified: false,
        missingSlots: bundle.prompts.map((p) => p.id),
        durationSec: Math.round((Date.now() - startedAt) / 1000),
        status: "timeout",
        error: "No generated high-res images were captured before timeout.",
      };
    }

    // 8. Import & Sharp-scrub directly into Open Etsy Studio
    const scenes = state.capturedImages.slice(0, expectedCount).map((img, i) => ({
      filePath: img.filePath,
      presetKey: bundle.prompts[i]?.id || `scene-${i + 1}`,
      prompt: bundle.prompts[i]?.prompt || "Generated via scripts/flow-runner.mjs (Google Flow)",
      altText: `${bundle.title} — ${bundle.prompts[i]?.label || `Scene ${i + 1}`}`,
      approved: true,
      provider: "google-flow",
    }));

    const cliOut = execFileSync(
      process.execPath,
      [
        path.join(REPO_ROOT, "packages", "mcp", "dist", "cli.js"),
        "studio_scene_import_and_scrub",
        JSON.stringify({ productId, scenes }),
      ],
      { encoding: "utf8" }
    );
    const imported = JSON.parse(cliOut);
    const missingSlots = bundle.prompts.slice(state.capturedImages.length).map((p) => p.id);
    const status = missingSlots.length === 0 ? "ok" : "partial";
    const durationSec = Math.round((Date.now() - startedAt) / 1000);

    return {
      productId,
      taskId,
      projectUrl,
      capturedCount: state.capturedImages.length,
      expectedCount,
      importedCount: imported.importedCount ?? scenes.length,
      allCleanVerified: Boolean(imported.allCleanVerified),
      missingSlots,
      durationSec,
      status,
      error: null,
    };
  } catch (err) {
    return {
      ...makeEmptyResult(
        productId,
        taskId,
        "error",
        err instanceof Error ? err.message : String(err),
        Math.round((Date.now() - startedAt) / 1000)
      ),
      projectUrl,
    };
  } finally {
    if (page && page !== existingPage) {
      await page.close().catch(() => {});
    }
    if (bundle && !opts.keepTmp) {
      fs.rmSync(bundle.tmpDir, { recursive: true, force: true });
    }
  }
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));

  // Non-interactive auth/browser probe (no window launched)
  if (opts.checkAuth) {
    const browser = detectBrowserOptional(opts.browser);
    const { profileInitialized, cookiesFound, signedIn, lastAuthError } = checkProfileCookies(opts.profileDir);
    const payload = {
      ok: browser.found && signedIn,
      status: !browser.found
        ? "browser_missing"
        : signedIn
          ? "logged_in"
          : cookiesFound
            ? "cookies_present"
            : "auth_required",
      browserFound: browser.found,
      browserName: browser.name,
      browserPath: browser.path,
      profileDir: opts.profileDir,
      profileInitialized,
      cookiesFound,
      signedIn,
      lastAuthError,
    };
    console.log(JSON.stringify(payload));
    return;
  }

  const browserPath = detectBrowser(opts.browser);

  if (!opts.loginOnly && !opts.verifyOnly && opts.products.length === 0) {
    throw new Error("Provide --product <id> or --products <id1,id2> (or --login-only / --verify-only / --check-auth).");
  }

  // Genuine unmodified browser login (zero Playwright automation flags or --no-sandbox banner)
  if (opts.loginOnly) {
    await launchGenuineLoginBrowser(browserPath, opts.profileDir);
    await new Promise((r) => setTimeout(r, 1000));
    const auth = await verifyProfileHeadless(browserPath, opts.profileDir);
    writeAuthState(opts.profileDir, {
      verified: auth.ok,
      reason: auth.reason,
      browserName: path.basename(browserPath),
    });
    if (auth.ok) {
      console.log("[flow-runner] Google Flow session verified and saved.");
      emitResult({ ok: true, status: "logged_in", verified: true });
    } else {
      emitResult({ ok: false, status: "auth_required", verified: false, error: auth.reason });
      process.exitCode = 1;
    }
    return;
  }

  // Headless verification only (no visible window)
  if (opts.verifyOnly) {
    const auth = await verifyProfileHeadless(browserPath, opts.profileDir);
    writeAuthState(opts.profileDir, {
      verified: auth.ok,
      reason: auth.reason,
      browserName: path.basename(browserPath),
    });
    if (auth.ok) {
      emitResult({ ok: true, status: "logged_in", verified: true });
    } else {
      emitResult({ ok: false, status: "auth_required", verified: false, error: auth.reason });
      process.exitCode = 1;
    }
    return;
  }

  if (opts.dryRun) {
    const summaries = [];
    for (const productId of opts.products) {
      const onlySlots = opts.products.length === 1 ? opts.slots : [];
      const b = await fetchProductBundle(opts.server, productId, onlySlots);
      summaries.push({
        productId,
        source: b.source,
        refFiles: b.refFiles,
        slots: b.prompts.map((p) => ({ id: p.id, label: p.label })),
        promptLength: b.allInOnePrompt.length,
      });
      if (!opts.keepTmp) fs.rmSync(b.tmpDir, { recursive: true, force: true });
    }
    console.log(
      JSON.stringify(
        {
          ok: true,
          mode: "dry-run",
          browserPath,
          profileDir: opts.profileDir,
          concurrency: opts.concurrency,
          config: {
            model: opts.model,
            ratio: opts.ratio,
            outputs: opts.outputs,
            resolution: opts.resolution,
            thinking: opts.thinking,
          },
          products: summaries,
        },
        null,
        2
      )
    );
    return;
  }

  const { chromium } = await import("playwright-core");
  fs.mkdirSync(opts.profileDir, { recursive: true });

  console.log(
    `[flow-runner] Launching ${path.basename(browserPath)} with persistent profile ${opts.profileDir} (concurrency=${opts.concurrency})`
  );
  const context = await chromium.launchPersistentContext(opts.profileDir, {
    executablePath: browserPath,
    headless: false,
    ignoreDefaultArgs: ["--enable-automation", "--no-sandbox"],
    viewport: { width: 1440, height: 900 },
    acceptDownloads: true,
  });

  try {
    const firstPage = context.pages()[0] || (await context.newPage());
    await firstPage.goto("https://flow.google.com/", { waitUntil: "domcontentloaded", timeout: 45000 });

    // Fast 12s auth check in normal generation mode (never stall 180s)
    const auth = await checkAuthenticatedFast(firstPage, AUTH_CHECK_TIMEOUT_MS);
    writeAuthState(opts.profileDir, {
      verified: auth.ok,
      reason: auth.reason,
      browserName: path.basename(browserPath),
    });
    if (!auth.ok) {
      const results = opts.products.map((productId) =>
        makeEmptyResult(productId, opts.taskMap[productId] || null, "auth_required", auth.reason)
      );
      emitResult({ ok: false, status: "auth_required", results, error: auth.reason });
      return;
    }

    // Pooled multi-tab execution inside the single persistent context
    const queue = [...opts.products];
    const resultsByProduct = new Map();
    const workerCount = Math.min(opts.concurrency, queue.length);

    const workers = Array.from({ length: workerCount }, async (_, workerIdx) => {
      while (queue.length > 0) {
        const productId = queue.shift();
        if (!productId) break;
        const reusePage = workerIdx === 0 && resultsByProduct.size === 0 ? firstPage : null;
        const res = await runProductInTab(context, reusePage, productId, opts);
        resultsByProduct.set(productId, res);
      }
    });

    await Promise.all(workers);

    const results = opts.products.map(
      (id) =>
        resultsByProduct.get(id) ||
        makeEmptyResult(id, opts.taskMap[id] || null, "error", "Worker produced no result.")
    );
    const status = computeAggregateStatus(results);
    emitResult({ ok: status === "ok", status, results });
  } finally {
    await context.close().catch(() => {});
  }
}

main().catch((err) => {
  const msg = err instanceof Error ? err.message : String(err);
  console.error("[flow-runner] ERROR:", msg);
  emitResult({ ok: false, status: "error", error: msg, results: [] });
  process.exit(1);
});
