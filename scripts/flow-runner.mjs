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
import {
  classifyFlowHttpResponse,
  formatFlowRateLimitError,
  matchFlowRateLimitText,
} from "./flow-rate-limit.mjs";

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
    projectMap: {},
    slotsMap: {},
    browser: null,
    dryRun: false,
    loginOnly: false,
    verifyOnly: false,
    checkAuth: false,
    keepTmp: false,
    waitForPrompts: false,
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
    } else if (a === "--project-map") {
      const raw = argv[++i];
      if (raw) {
        try {
          const parsed = JSON.parse(raw);
          if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
            opts.projectMap = parsed;
          }
        } catch {
          throw new Error(`Invalid JSON for --project-map: ${raw}`);
        }
      }
    } else if (a === "--slots-map") {
      const raw = argv[++i];
      if (raw) {
        try {
          const parsed = JSON.parse(raw);
          if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
            opts.slotsMap = parsed;
          }
        } catch {
          throw new Error(`Invalid JSON for --slots-map: ${raw}`);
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
    else if (a === "--wait-for-prompts") opts.waitForPrompts = true;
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
    const refsDir = path.join(tmpDir, "refs");
    fs.mkdirSync(refsDir, { recursive: true });

    const stageRefFile = (entry, fallbackName) => {
      const srcPath = typeof entry === "string" ? entry : entry?.absPath;
      if (!srcPath || !fs.existsSync(srcPath)) return null;
      const desiredName =
        typeof entry === "object" && entry?.name
          ? path.basename(String(entry.name))
          : fallbackName || path.basename(srcPath);
      const destPath = path.join(refsDir, desiredName);
      fs.copyFileSync(srcPath, destPath);
      return destPath;
    };

    const refFiles = [];
    for (const r of Array.isArray(manifest?.refFiles) ? manifest.refFiles : []) {
      const staged = stageRefFile(r);
      if (staged) refFiles.push(staged);
    }
    for (const t of Array.isArray(manifest?.templateFiles) ? manifest.templateFiles : []) {
      const fallback =
        typeof t === "object" && t?.filename ? path.basename(String(t.filename)) : null;
      const staged = stageRefFile(t, fallback);
      if (staged) refFiles.push(staged);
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
  if (await waitVisible(agentSettingsBtn, 15000)) {
    await agentSettingsBtn.click();
    await page.waitForTimeout(400);
  }

  // Click "Never" so Flow Agent does not pause asking for confirmation before generating
  const neverBtn = page.getByRole("button", { name: /^Never\b/i }).first();
  if (await waitVisible(neverBtn, 1500)) {
    await neverBtn.click().catch(() => {});
    await page.waitForTimeout(250);
  }

  const imageDefaults = page.getByText(/Image defaults/i).first();
  if (await waitVisible(imageDefaults, 4000)) {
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

  // Return all the way from Image defaults -> Agent settings -> Prompt panel (2-level Back stack)
  for (let i = 0; i < 3; i++) {
    const backBtn = page.getByRole("button", { name: /^Back$/i }).first();
    if (!(await waitVisible(backBtn, 1000))) break;
    await backBtn.click().catch(() => {});
    await page.waitForTimeout(350);
  }
  await dismissFlowOverlays(page);
  await page.waitForTimeout(250);
  await waitVisible(locatePromptInput(page), 5000);
}

async function waitVisible(locator, timeout = 5000) {
  return locator
    .waitFor({ state: "visible", timeout })
    .then(() => true)
    .catch(() => false);
}

async function openUploadTrigger(page) {
  await dismissFlowOverlays(page);
  const addIngredientsBtn = page
    .getByRole("button", { name: /Add ingredients to the prompt box/i })
    .first();
  const addMediaMenuBtn = page.getByRole("button", { name: /Add media menu/i }).first();

  // Wait for project editor toolbar to finish hydrating (Playwright isVisible() ignores timeout).
  await waitVisible(addIngredientsBtn.or(addMediaMenuBtn).first(), 20000);

  if (await addIngredientsBtn.isVisible().catch(() => false)) {
    await addIngredientsBtn.click();
    const uploadMediaBtn = page.getByRole("button", { name: /Upload media/i }).first();
    if (await waitVisible(uploadMediaBtn, 5000)) {
      return uploadMediaBtn;
    }
    await page.keyboard.press("Escape").catch(() => {});
    await page.waitForTimeout(300);
  }

  if (await addMediaMenuBtn.isVisible().catch(() => false)) {
    await addMediaMenuBtn.click();
    const uploadMenuItem = page.getByRole("menuitem", { name: /Upload/i }).first();
    if (await waitVisible(uploadMenuItem, 5000)) {
      return uploadMenuItem;
    }
  }

  return null;
}

async function acceptAgreeIfVisible(page) {
  const agreeBtn = page.getByRole("button", { name: /I agree/i }).first();
  if (await agreeBtn.isVisible({ timeout: 3000 }).catch(() => false)) {
    await agreeBtn.click();
    await page.waitForTimeout(800);
  }
}

function createAsyncMutex() {
  let chain = Promise.resolve();
  return async (fn) => {
    let release;
    const next = new Promise((resolve) => {
      release = resolve;
    });
    const prev = chain;
    chain = chain.then(() => next);
    await prev;
    try {
      return await fn();
    } finally {
      release();
    }
  };
}

async function withForeground(opts, page, fn) {
  const run = async () => {
    await page.bringToFront().catch(() => {});
    await page.waitForTimeout(150);
    return fn();
  };
  if (opts?.fgLock) return opts.fgLock(run);
  return run();
}

async function dismissFlowOverlays(page) {
  for (let i = 0; i < 5; i++) {
    const count = await page.locator(".cdk-overlay-backdrop-showing").count().catch(() => 0);
    if (count === 0) return true;

    const modalBtn = page
      .locator(".cdk-overlay-pane button", {
        hasText: /^(?:I agree|Got it|Continue|Close|Cancel)$/i,
      })
      .first();
    if (await modalBtn.isVisible().catch(() => false)) {
      await modalBtn.click({ timeout: 1500 }).catch(() => {});
      await page.waitForTimeout(250);
      continue;
    }

    const closeIconBtn = page
      .locator('.cdk-overlay-pane button[aria-label*="Close" i], .cdk-overlay-pane button[aria-label*="Dismiss" i]')
      .first();
    if (await closeIconBtn.isVisible().catch(() => false)) {
      await closeIconBtn.click({ timeout: 1500, force: true }).catch(() => {});
      await page.waitForTimeout(250);
      continue;
    }

    await page.keyboard.press("Escape").catch(() => {});
    await page
      .evaluate(() => {
        const target = document.activeElement || document.body;
        target.dispatchEvent(
          new KeyboardEvent("keydown", {
            key: "Escape",
            code: "Escape",
            keyCode: 27,
            bubbles: true,
          })
        );
      })
      .catch(() => {});
    await page.waitForTimeout(250);

    if ((await page.locator(".cdk-overlay-backdrop-showing").count().catch(() => 0)) > 0) {
      const backdrop = page.locator(".cdk-overlay-backdrop-showing").last();
      await backdrop
        .click({ position: { x: 10, y: 10 }, force: true, timeout: 1500 })
        .catch(() => {});
      await page.mouse.click(20, 20).catch(() => {});
      await page
        .evaluate(() => {
          const b = document.querySelector(".cdk-overlay-backdrop-showing");
          if (b instanceof HTMLElement) b.click();
        })
        .catch(() => {});
      await page.waitForTimeout(300);
    }

    if (
      i >= 2 &&
      (await page.locator(".cdk-overlay-backdrop-showing").count().catch(() => 0)) > 0
    ) {
      const addIngredientsBtn = page
        .locator('button[aria-label*="Add ingredients" i]')
        .first();
      if (await addIngredientsBtn.isVisible().catch(() => false)) {
        await addIngredientsBtn.click({ force: true, timeout: 1500 }).catch(() => {});
      }
      await page
        .evaluate(() => {
          const trigger = document.querySelector(
            'button.add-menu-trigger-active, button[aria-expanded="true"]'
          );
          if (trigger instanceof HTMLElement) trigger.click();
        })
        .catch(() => {});
      await page.waitForTimeout(300);
    }
  }
  const remaining = await page.locator(".cdk-overlay-backdrop-showing").count().catch(() => 0);
  if (remaining > 0) {
    const snippet = await page
      .evaluate(() => {
        const pane = document.querySelector(".cdk-overlay-pane");
        return pane ? (pane.innerText || "").replace(/\s+/g, " ").trim().slice(0, 240) : "";
      })
      .catch(() => "");
    console.warn(
      `[flow-runner] Overlay backdrop still open after 5 attempts (count=${remaining})${snippet ? `: "${snippet}"` : ""}`
    );
    return false;
  }
  return true;
}

async function waitForRefsUploadedToLibrary(page, expectedCount) {
  const deadline = Date.now() + 45_000;
  while (Date.now() < deadline) {
    const libraryTiles = await page
      .locator('img[alt="Tile displaying a user\'s image"]')
      .count()
      .catch(() => 0);
    const popoverItems = await page
      .locator(".cdk-overlay-pane button")
      .filter({ hasText: /Image$/ })
      .count()
      .catch(() => 0);
    const uploadingCount = await page
      .locator('[role="progressbar"]:visible')
      .count()
      .catch(() => 0);
    if ((libraryTiles >= expectedCount || popoverItems >= expectedCount) && uploadingCount === 0) {
      await page.waitForTimeout(1200);
      return true;
    }
    await page.waitForTimeout(700);
  }
  return false;
}

async function attachUploadedRefsToChatbox(page, refFiles, productId) {
  const ingredientImgs = page.locator('img[alt="Ingredient image"]');
  let attachedCount = await ingredientImgs.count().catch(() => 0);

  if (attachedCount < refFiles.length) {
    let stalledAttempts = 0;
    for (let i = 0; i < refFiles.length; i++) {
      attachedCount = await ingredientImgs.count().catch(() => 0);
      if (attachedCount >= refFiles.length) break;
      const beforeAttach = attachedCount;

      const baseName = path.basename(refFiles[i]);
      const overlayPane = page.locator(".cdk-overlay-pane").first();
      if (!(await overlayPane.isVisible().catch(() => false))) {
        await dismissFlowOverlays(page);
        const addIngredientsBtn = page
          .getByRole("button", { name: /Add ingredients to the prompt box/i })
          .first();
        if (await waitVisible(addIngredientsBtn, 4000)) {
          await addIngredientsBtn.click().catch(() => {});
          await waitVisible(overlayPane, 4000);
        }
      }

      const namedAsset = page
        .locator(".cdk-overlay-pane button.asset-item")
        .filter({ hasText: baseName })
        .first();
      const namedAny = page
        .locator(".cdk-overlay-pane button")
        .filter({ hasText: baseName })
        .first();
      const topAsset = page.locator(".cdk-overlay-pane button.asset-item").first();

      let targetBtn = null;
      if (await namedAsset.isVisible().catch(() => false)) {
        targetBtn = namedAsset;
      } else if (await namedAny.isVisible().catch(() => false)) {
        targetBtn = namedAny;
      } else if (await topAsset.isVisible().catch(() => false)) {
        targetBtn = topAsset;
      }

      if (!targetBtn) continue;

      await targetBtn.scrollIntoViewIfNeeded().catch(() => {});
      await targetBtn.click({ timeout: 3000 }).catch(() => {});
      await page.waitForTimeout(350);

      // Step 2: if .cdk-overlay-pane closed, the 1-click attach succeeded.
      // Otherwise wait up to 2000ms for "Add to prompt" to be visible & enabled, click it, and wait for count to increase.
      attachedCount = await ingredientImgs.count().catch(() => 0);
      const paneStillOpen = await overlayPane.isVisible().catch(() => false);
      if (paneStillOpen && attachedCount === beforeAttach) {
        const addToPromptBtn = page
          .locator(".cdk-overlay-pane button.detail-add-to-prompt-btn")
          .or(page.locator(".cdk-overlay-pane button", { hasText: /Add to prompt/i }))
          .first();
        if (await waitVisible(addToPromptBtn, 2000)) {
          const enabledDeadline = Date.now() + 2000;
          while (Date.now() < enabledDeadline) {
            const enabled = await addToPromptBtn.isEnabled().catch(() => false);
            if (enabled) break;
            await page.waitForTimeout(100);
          }
          const clicked = await addToPromptBtn
            .click({ timeout: 2000 })
            .then(() => true)
            .catch(() => false);
          if (!clicked) {
            await addToPromptBtn.click({ force: true, timeout: 1500 }).catch(() => {
              return page
                .evaluate(() => {
                  const b = document.querySelector(".cdk-overlay-pane button.detail-add-to-prompt-btn");
                  if (b instanceof HTMLElement) b.click();
                })
                .catch(() => {});
            });
          }
          const attachDeadline = Date.now() + 2000;
          while (Date.now() < attachDeadline) {
            attachedCount = await ingredientImgs.count().catch(() => 0);
            if (attachedCount > beforeAttach) break;
            await page.waitForTimeout(150);
          }
        }
      }

      attachedCount = await ingredientImgs.count().catch(() => 0);
      if (attachedCount === beforeAttach) {
        stalledAttempts += 1;
        await dismissFlowOverlays(page);
        if (stalledAttempts >= 3) {
          console.log(
            `[flow-runner] [${productId}] Stopping ingredient attach after 3 stalled clicks (${attachedCount}/${refFiles.length} attached).`
          );
          break;
        }
      } else {
        stalledAttempts = 0;
      }
    }
  }

  await dismissFlowOverlays(page);
  attachedCount = await ingredientImgs.count().catch(() => 0);
  console.log(
    `[flow-runner] [${productId}] Attached ${attachedCount}/${refFiles.length} ref image(s) to chatbox.`
  );
  return attachedCount;
}

async function uploadAndAttachReferenceImages(page, refFiles, productId) {
  if (refFiles.length === 0) return;

  // Step A: Upload all reference files into the Flow project library
  const directInput = page.locator('input[type="file"]').first();
  if ((await directInput.count().catch(() => 0)) > 0) {
    await directInput.setInputFiles(refFiles);
  } else {
    const firstTrigger = await openUploadTrigger(page);
    if (!firstTrigger) {
      throw new Error("Could not find Flow 'Upload media' or 'Add media menu -> Upload' trigger.");
    }

    const [chooser] = await Promise.all([
      page.waitForEvent("filechooser", { timeout: 10000 }),
      firstTrigger.click(),
    ]);

    if (chooser.isMultiple()) {
      await chooser.setFiles(refFiles);
    } else {
      await chooser.setFiles(refFiles[0]);
      await page.waitForTimeout(1200);
      await acceptAgreeIfVisible(page);
      for (const filePath of refFiles.slice(1)) {
        const nextTrigger = await openUploadTrigger(page);
        if (!nextTrigger) {
          throw new Error(`Could not reopen Flow upload trigger for ${path.basename(filePath)}.`);
        }
        const [nextChooser] = await Promise.all([
          page.waitForEvent("filechooser", { timeout: 10000 }),
          nextTrigger.click(),
        ]);
        await nextChooser.setFiles(filePath);
        await page.waitForTimeout(1200);
        await acceptAgreeIfVisible(page);
      }
    }
  }

  await page.waitForTimeout(1200);
  await acceptAgreeIfVisible(page);

  // Step B: Wait for ALL reference images to finish uploading to the project library
  await waitForRefsUploadedToLibrary(page, refFiles.length);
  console.log(`[flow-runner] [${productId}] All ${refFiles.length} ref image(s) uploaded to library.`);

  // Step C: Explicitly attach ALL uploaded reference images as Ingredients inside the chatbox
  await attachUploadedRefsToChatbox(page, refFiles, productId);
}

function locatePromptInput(page) {
  return page
    .getByRole("textbox", { name: /Describe your goal|What do you want to create/i })
    .or(page.getByPlaceholder(/What do you want to create|Describe your goal/i))
    .or(page.locator('[contenteditable="true"]:visible'))
    .first();
}

function normalizeAsbBase(url) {
  if (!url || typeof url !== "string") return "";
  if (!url.startsWith("http") || !url.includes("/asb/")) return "";
  const noQuery = url.split("?")[0];
  return noQuery.replace(/=[a-zA-Z0-9_-]+$/, "");
}

const REFERENCE_LABEL_RE =
  /^(?:0\d-reference-(?:main|angle)|\d+-ref-).*\.(?:webp|jpe?g|png)$/i;

async function discoverGeneratedTiles(page, state) {
  const pageData = await page.evaluate(() => {
    const reuseBtns = [...document.querySelectorAll('button[aria-label="Reuse prompt"]')];
    const genTiles = reuseBtns.map((btn, genIdx) => {
      let card = btn.parentElement;
      for (let k = 0; k < 8 && card; k++) {
        if (card.querySelectorAll("img").length === 1) break;
        card = card.parentElement;
      }
      const img = card && card.querySelectorAll("img").length === 1 ? card.querySelector("img") : null;
      const cardBtns = card
        ? [...card.querySelectorAll("button")].map((b) => b.getAttribute("aria-label") || "")
        : [];
      const cardLabel =
        cardBtns.find((l) => l && !/favourite|reuse prompt|download|more options|animate/i.test(l)) || "";
      const rect = card ? card.getBoundingClientRect() : null;
      return {
        genIdx,
        imgSrc: img ? img.src : "",
        naturalWidth: img ? img.naturalWidth || 0 : 0,
        naturalHeight: img ? img.naturalHeight || 0 : 0,
        y: rect ? Math.round(rect.y) : 0,
        x: rect ? Math.round(rect.x) : 0,
        cardLabel,
      };
    });

    const chatAltBySrc = [];
    for (const img of document.querySelectorAll("img")) {
      const alt = (img.getAttribute("alt") || "").trim();
      if (!alt) continue;
      if (/^Tile displaying a user's image$/i.test(alt)) continue;
      if (/^Uploaded Image/i.test(alt)) continue;
      if (/^Ingredient image$/i.test(alt)) continue;
      if (img.src) {
        chatAltBySrc.push({ src: img.src, alt });
      }
    }

    return { genTiles, chatAltBySrc };
  });

  const chatAltByBase = new Map();
  for (const item of pageData.chatAltBySrc) {
    const base = normalizeAsbBase(item.src);
    if (base && !chatAltByBase.has(base)) {
      chatAltByBase.set(base, item.alt);
    }
  }

  const seenBases = new Set();
  const tiles = [];
  for (const t of pageData.genTiles) {
    const baseAsbUrl = normalizeAsbBase(t.imgSrc);
    if (!baseAsbUrl) continue;
    if (t.naturalWidth > 0 && t.naturalWidth < 128) continue;
    if (t.cardLabel && REFERENCE_LABEL_RE.test(t.cardLabel.trim())) continue;
    if (state?.preSubmitAsbBases?.has(baseAsbUrl)) continue;
    if (state?.extractedAsbBases?.has(baseAsbUrl)) continue;
    if (seenBases.has(baseAsbUrl)) continue;
    seenBases.add(baseAsbUrl);
    tiles.push({
      ...t,
      baseAsbUrl,
      chatAlt: chatAltByBase.get(baseAsbUrl) || "",
    });
  }

  tiles.sort((a, b) => (Math.abs(a.y - b.y) > 20 ? a.y - b.y : a.x - b.x));
  return tiles;
}

async function fillAndSubmitPrompt(page, text, state) {
  // Ensure no CDK overlay backdrop intercepts clicks on the prompt box
  await dismissFlowOverlays(page);
  const promptInput = locatePromptInput(page);
  await promptInput.click({ timeout: 10000 });
  await page.waitForTimeout(150);
  await page.keyboard.press("Control+A").catch(() => {});
  await page.keyboard.press("Backspace").catch(() => {});
  await page.keyboard.insertText(text);
  await page.waitForTimeout(250);

  const currentText = (await promptInput.innerText().catch(() => "")).trim();
  if (!currentText) {
    await promptInput.fill(text);
  }
  await page.waitForTimeout(400);

  if (state) {
    const existingSrcs = await page
      .evaluate(() =>
        [...document.querySelectorAll("img")].map((img) => img.src).filter(Boolean)
      )
      .catch(() => []);
    for (const src of existingSrcs) {
      const base = normalizeAsbBase(src);
      if (base) state.preSubmitAsbBases.add(base);
    }
    state.promptSubmitted = true;
  }

  const submittedLen = (await promptInput.innerText().catch(() => "")).trim().length;
  const triggerSubmit = async (preferCtrlEnter = false) => {
    const startBtn = page.getByRole("button", { name: /Start generation/i }).first();
    if (await startBtn.isVisible({ timeout: 2000 }).catch(() => false)) {
      const deadline = Date.now() + 5000;
      while (Date.now() < deadline) {
        const disabled = await startBtn.isDisabled().catch(() => false);
        if (!disabled) break;
        await page.waitForTimeout(200);
      }
      await startBtn.click({ timeout: 5000 }).catch(async () => {
        await page.keyboard.press(preferCtrlEnter ? "Control+Enter" : "Enter").catch(() => {});
      });
    } else {
      await page.keyboard.press(preferCtrlEnter ? "Control+Enter" : "Enter").catch(() => {});
    }
  };

  await triggerSubmit(false);

  // Verify submission actually started (prompt cleared/shrank OR Stop button visible)
  const stopBtn = page.getByRole("button", { name: /Stop/i }).first();
  const pollSubmitStarted = async (timeoutMs = 4000) => {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      if (await stopBtn.isVisible().catch(() => false)) return true;
      const len = (await promptInput.innerText().catch(() => "")).trim().length;
      if (len === 0 || (submittedLen > 20 && len < submittedLen * 0.5)) return true;
      await page.waitForTimeout(250);
    }
    return false;
  };

  const started = await pollSubmitStarted(4000);
  if (!started) {
    const remainingText = (await promptInput.innerText().catch(() => "")).trim();
    if (remainingText.length > 0) {
      console.warn(
        `[flow-runner] Prompt still present (${remainingText.length} chars) after submit — re-dismissing overlays and retrying submit once...`
      );
      await dismissFlowOverlays(page);
      await triggerSubmit(true);
      await pollSubmitStarted(3000);
    }
  }
}

async function extractGeneratedTiles(context, page, state, bundle, expectedCount) {
  await page.waitForTimeout(500);

  const tiles = await discoverGeneratedTiles(page, state);
  const remainingSlots = bundle.prompts.filter((p) => !state.capturedSlotIds.has(p.id));

  console.log(
    `[flow-runner] Found ${tiles.length} new generated tile(s) (with "Reuse prompt") — matching to ${remainingSlots.length} remaining slot(s)...`
  );
  if (tiles.length === 0 || remainingSlots.length === 0) return;

  // Score each (tile, slot) pair by [label] bracket match + word overlap with prompt/label
  const tokenize = (s) =>
    new Set(
      (s || "")
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, " ")
        .split(" ")
        .filter((w) => w.length >= 4)
    );

  const slotTokens = remainingSlots.map((p) => ({
    id: p.id,
    label: p.label || "",
    labelLower: (p.label || "").toLowerCase(),
    promptLower: (p.prompt || "").slice(0, 120).toLowerCase(),
    tokens: tokenize(`${p.label || ""} ${(p.prompt || "").slice(0, 220)}`),
  }));

  const pairs = [];
  for (let ti = 0; ti < tiles.length; ti++) {
    const tile = tiles[ti];
    const haystack = `${tile.chatAlt} ${tile.cardLabel}`.toLowerCase();
    const tTokens = tokenize(`${tile.chatAlt} ${tile.cardLabel}`);
    for (let si = 0; si < slotTokens.length; si++) {
      const slot = slotTokens[si];
      let score = 0;
      if (slot.labelLower && haystack.includes(slot.labelLower)) score += 100;
      const labelShort = slot.labelLower.split("(")[0].trim();
      if (labelShort && labelShort.length >= 4 && haystack.includes(labelShort)) score += 50;
      if (slot.promptLower.length >= 25 && haystack.includes(slot.promptLower.slice(0, 40))) score += 80;
      for (const w of tTokens) {
        if (slot.tokens.has(w)) score += 1;
      }
      pairs.push({ ti, si, score });
    }
  }
  pairs.sort((a, b) => b.score - a.score);

  const usedTiles = new Set();
  const usedSlots = new Set();
  const assignments = [];

  for (const p of pairs) {
    if (p.score <= 0) break;
    if (usedTiles.has(p.ti) || usedSlots.has(p.si)) continue;
    usedTiles.add(p.ti);
    usedSlots.add(p.si);
    assignments.push({ tile: tiles[p.ti], slot: remainingSlots[p.si], score: p.score });
  }

  // Fallback for any remaining unassigned slots/tiles in visual order
  for (let ti = 0; ti < tiles.length && assignments.length < remainingSlots.length; ti++) {
    if (usedTiles.has(ti)) continue;
    const nextSi = remainingSlots.findIndex((_, si) => !usedSlots.has(si));
    if (nextSi === -1) break;
    usedTiles.add(ti);
    usedSlots.add(nextSi);
    assignments.push({ tile: tiles[ti], slot: remainingSlots[nextSi], score: 0 });
  }

  for (let idx = 0; idx < assignments.length && state.capturedImages.length < expectedCount; idx++) {
    const { tile, slot, score } = assignments[idx];
    console.log(
      `[flow-runner] Extracting tile #${idx + 1} (${tile.cardLabel || "untitled"}) -> slot ${slot.id} (score=${score})`
    );

    let saved = false;

    // Primary path: direct full-res =s0 fetch via authenticated browser request context
    try {
      const fullUrl = `${tile.baseAsbUrl}=s0`;
      const res = await context.request.get(fullUrl, { timeout: 20000 });
      if (res.ok()) {
        const ct = (res.headers()["content-type"] || "").toLowerCase();
        if (ct.startsWith("image/")) {
          const buf = await res.body();
          if (buf.length >= MIN_FULL_RES_BYTES) {
            const ext = ct.includes("png") ? "png" : ct.includes("webp") ? "webp" : "jpg";
            saved = state.recordTileBuffer(tile.baseAsbUrl, buf, ext, fullUrl, slot);
          }
        }
      }
    } catch (err) {
      console.warn(
        `[flow-runner] Direct =s0 fetch failed for tile #${idx + 1}: ${err instanceof Error ? err.message : String(err)}`
      );
    }

    // Fallback path: tile-scoped lightbox response capture or Download media button
    if (!saved && !state.extractedAsbBases.has(tile.baseAsbUrl)) {
      try {
        const tileImg = page.locator(`img[src^="${tile.baseAsbUrl}"]`).first();
        await tileImg.scrollIntoViewIfNeeded().catch(() => {});
        const respPromise = page
          .waitForResponse(
            (r) =>
              normalizeAsbBase(r.url()) === tile.baseAsbUrl &&
              (r.headers()["content-type"] || "").toLowerCase().startsWith("image/") &&
              !r.url().includes("=s512"),
            { timeout: 8000 }
          )
          .catch(() => null);
        await tileImg.click({ timeout: 5000 });

        const resp = await respPromise;
        if (resp) {
          const ct = (resp.headers()["content-type"] || "").toLowerCase();
          const buf = await resp.body().catch(() => null);
          if (buf && buf.length >= MIN_FULL_RES_BYTES) {
            const ext = ct.includes("png") ? "png" : ct.includes("webp") ? "webp" : "jpg";
            saved = state.recordTileBuffer(tile.baseAsbUrl, buf, ext, resp.url(), slot);
          }
        }

        if (!saved) {
          const dlBtn = page.getByRole("button", { name: /Download media/i }).first();
          if (await waitVisible(dlBtn, 2500)) {
            const dlPromise = page.waitForEvent("download", { timeout: 8000 }).catch(() => null);
            await dlBtn.click({ timeout: 3000 }).catch(() => {});
            await page.waitForTimeout(350);
            const menuItem = page
              .getByRole("menuitem", { name: /1K\s*Original|Original\s*size|Original/i })
              .or(page.getByText(/1K\s*Original\s*size|Original\s*size/i))
              .first();
            if (await waitVisible(menuItem, 1200)) {
              await menuItem.click({ timeout: 2500 }).catch(() => {});
            }
            const dl = await dlPromise;
            if (dl) {
              const tmpFile = path.join(state.outDir, `dl-lb-${Date.now()}-${idx}.bin`);
              await dl.saveAs(tmpFile);
              if (fs.existsSync(tmpFile)) {
                const buf = fs.readFileSync(tmpFile);
                fs.unlinkSync(tmpFile);
                const lower = (dl.suggestedFilename() || "").toLowerCase();
                const ext = lower.endsWith(".png") ? "png" : lower.endsWith(".webp") ? "webp" : "jpg";
                saved = state.recordTileBuffer(
                  tile.baseAsbUrl,
                  buf,
                  ext,
                  `lightbox-dl:${dl.suggestedFilename() || idx}`,
                  slot
                );
              }
            }
          }
        }
      } catch (err) {
        console.warn(
          `[flow-runner] Tile #${idx + 1} lightbox fallback failed: ${err instanceof Error ? err.message : String(err)}`
        );
      } finally {
        if (page.url().includes("/edit/")) {
          const backBtn = page
            .getByRole("button", { name: /Back button to go to previous page/i })
            .first();
          if (await waitVisible(backBtn, 2000)) {
            await backBtn.click().catch(() => {});
          } else {
            await page.goBack({ waitUntil: "domcontentloaded" }).catch(() => {});
          }
          await page
            .locator('button[aria-label="Reuse prompt"]')
            .first()
            .waitFor({ state: "attached", timeout: 6000 })
            .catch(() => {});
          await page.waitForTimeout(350);
        }
      }
    }
  }
}

function triggerRateLimitAbort(opts, { reason, code, source, productId } = {}) {
  if (!opts) return null;
  if (!opts.rateLimitAbort) {
    opts.rateLimitAbort = {
      triggered: false,
      reason: null,
      code: null,
      source: null,
      detectedAt: null,
    };
  }
  const cleanReason =
    typeof reason === "string" && reason.trim()
      ? reason.trim().replace(/\s+/g, " ")
      : "Google Flow rate or quota limit detected.";
  if (!opts.rateLimitAbort.triggered) {
    opts.rateLimitAbort.triggered = true;
    opts.rateLimitAbort.reason = cleanReason;
    opts.rateLimitAbort.code = code || "RATE_LIMITED";
    opts.rateLimitAbort.source = source || "dom";
    opts.rateLimitAbort.detectedAt = new Date().toISOString();
    console.log(`[flow-runner] [${productId || "batch"}] RATE_LIMITED: ${cleanReason}`);
  }
  return opts.rateLimitAbort;
}

function attachFlowRateLimitMonitor(page, opts, productId) {
  const onResponse = (response) => {
    try {
      if (opts?.rateLimitAbort?.triggered) return;
      const status = response.status();
      if (status !== 429 && status !== 400 && status !== 402 && status !== 403 && status !== 503) {
        return;
      }
      const url = response.url();
      const contentType = response.headers()?.["content-type"] || "";

      if (status === 429) {
        const preliminary = classifyFlowHttpResponse({ url, status, contentType, bodyText: "" });
        if (!preliminary.rateLimited) return;
        response
          .text()
          .then((text) => {
            const detailed = classifyFlowHttpResponse({
              url,
              status,
              contentType,
              bodyText: (text || "").slice(0, 2000),
            });
            triggerRateLimitAbort(opts, {
              reason: detailed.reason || preliminary.reason,
              code: detailed.code || preliminary.code,
              source: "http",
              productId,
            });
          })
          .catch(() => {
            triggerRateLimitAbort(opts, {
              reason: preliminary.reason,
              code: preliminary.code,
              source: "http",
              productId,
            });
          });
        return;
      }

      const lowerCt = String(contentType).toLowerCase();
      if (lowerCt && !lowerCt.includes("json") && !lowerCt.includes("text")) return;
      response
        .text()
        .then((text) => {
          if (opts?.rateLimitAbort?.triggered) return;
          const classified = classifyFlowHttpResponse({
            url,
            status,
            contentType,
            bodyText: (text || "").slice(0, 2000),
          });
          if (classified.rateLimited) {
            triggerRateLimitAbort(opts, {
              reason: classified.reason,
              code: classified.code,
              source: "http",
              productId,
            });
          }
        })
        .catch(() => {});
    } catch {
      // Ignore listener errors on closed responses/pages.
    }
  };
  page.on("response", onResponse);
  return () => {
    page.off("response", onResponse);
  };
}

async function detectFlowRateLimitInDom(page) {
  try {
    const candidates = await page.evaluate(() => {
      const seen = new Set();
      const out = [];
      const push = (raw) => {
        if (!raw) return;
        const clean = raw.replace(/\s+/g, " ").trim();
        if (clean.length < 10 || clean.length > 650 || seen.has(clean)) return;
        seen.add(clean);
        out.push(clean);
      };

      const isVisible = (el) => {
        if (!(el instanceof HTMLElement)) return false;
        const style = window.getComputedStyle(el);
        if (style.display === "none" || style.visibility === "hidden" || Number(style.opacity) === 0) {
          return false;
        }
        const rect = el.getBoundingClientRect();
        return rect.width > 0 && rect.height > 0;
      };

      const isExcluded = (el) =>
        Boolean(
          el.closest(
            '[contenteditable="true"], textarea, input, script, style, noscript, button[aria-label="Reuse prompt"]'
          )
        );

      const prioritySelectors = [
        '[role="alert"]',
        '[role="status"]',
        '.mat-mdc-snack-bar-container',
        '.cdk-overlay-pane',
        '[aria-live="assertive"]',
        '[aria-live="polite"]',
      ];
      for (const sel of prioritySelectors) {
        for (const el of document.querySelectorAll(sel)) {
          if (out.length >= 80) return out;
          if (!isVisible(el) || isExcluded(el)) continue;
          push(el.innerText);
        }
      }

      for (const el of document.querySelectorAll("p, span, div, li")) {
        if (out.length >= 80) break;
        if (!isVisible(el) || isExcluded(el)) continue;
        if (el.querySelector("p, div, li, section, article, table")) continue;
        push(el.innerText);
      }

      return out;
    });

    for (const snippet of candidates) {
      const matched = matchFlowRateLimitText(snippet);
      if (matched.matched) return matched;
    }
    return { matched: false, snippet: null };
  } catch {
    return { matched: false, snippet: null };
  }
}

function makeRateLimitedResult(productId, taskId, reason, opts = {}) {
  const importedCount = Number(opts.importedCount || 0);
  const expectedCount = Number(opts.expectedCount || 0);
  return {
    productId,
    taskId: taskId || null,
    projectUrl: opts.projectUrl || null,
    capturedCount: Number(opts.capturedCount || 0),
    expectedCount,
    importedCount,
    allCleanVerified: Boolean(opts.allCleanVerified),
    missingSlots: Array.isArray(opts.missingSlots) ? opts.missingSlots : [],
    durationSec: Number(opts.durationSec || 0),
    status: "rate_limited",
    rateLimited: true,
    rateLimitReason: reason || null,
    error: formatFlowRateLimitError(reason, { importedCount, expectedCount }),
  };
}

async function waitForImagesWithCancel(page, state, targetTotalCount, maxWaitMs, opts, taskId, productId) {
  const start = Date.now();
  let lastPoll = 0;
  let stableNewTilesSince = 0;
  let partialStableSince = 0;
  let lastPartialCount = 0;
  let lastForegroundWakeAt = Date.now();
  state.autoConfirmed = Boolean(state.autoConfirmed);

  const neededNew = Math.max(0, targetTotalCount - state.capturedImages.length);
  if (neededNew === 0) return { cancelled: false, rateLimited: false, reason: null };

  while (Date.now() - start < maxWaitMs) {
    if (opts?.rateLimitAbort?.triggered) {
      return { cancelled: false, rateLimited: true, reason: opts.rateLimitAbort.reason };
    }

    const domLimit = await detectFlowRateLimitInDom(page);
    if (domLimit.matched) {
      triggerRateLimitAbort(opts, {
        reason: domLimit.snippet,
        code: "DOM_RATE_LIMIT",
        source: "dom",
        productId,
      });
      return { cancelled: false, rateLimited: true, reason: domLimit.snippet };
    }

    if (taskId && Date.now() - lastPoll >= CANCEL_POLL_INTERVAL_MS) {
      lastPoll = Date.now();
      if (await isTaskCancelled(opts.server, taskId)) {
        return { cancelled: true, rateLimited: false, reason: null };
      }
    }

    const newTiles = await discoverGeneratedTiles(page, state).catch(() => []);
    const newGenCount = newTiles.length;

    if (newGenCount >= neededNew) {
      partialStableSince = 0;
      if (stableNewTilesSince === 0) {
        stableNewTilesSince = Date.now();
      } else if (Date.now() - stableNewTilesSince >= 3500) {
        console.log(
          `[flow-runner] Detected ${newGenCount} generated tile(s) (target ${neededNew}) — extracting full-res 1K images...`
        );
        break;
      }
    } else if (newGenCount > 0) {
      stableNewTilesSince = 0;
      const goodRespVisible = await page
        .getByRole("button", { name: /Good response/i })
        .first()
        .isVisible()
        .catch(() => false);
      const stopBtnVisible = await page
        .getByRole("button", { name: /Stop/i })
        .first()
        .isVisible()
        .catch(() => false);
      if (goodRespVisible && !stopBtnVisible && newGenCount === lastPartialCount) {
        if (partialStableSince === 0) {
          partialStableSince = Date.now();
        } else if (Date.now() - partialStableSince >= 12000) {
          console.log(
            `[flow-runner] Flow settled with ${newGenCount}/${neededNew} generated tile(s) — extracting now for top-up...`
          );
          break;
        }
      } else {
        lastPartialCount = newGenCount;
        partialStableSince = 0;
      }
    } else {
      stableNewTilesSince = 0;
      partialStableSince = 0;
      if (Date.now() - lastForegroundWakeAt >= 45_000) {
        lastForegroundWakeAt = Date.now();
        try {
          await withForeground(opts, page, async () => {
            const promptInput = locatePromptInput(page);
            const stopBtn = page.getByRole("button", { name: /Stop/i }).first();
            const stopVisible = await stopBtn.isVisible().catch(() => false);
            const unsentText = (await promptInput.innerText().catch(() => "")).trim();
            if (!stopVisible && unsentText.length > 100) {
              console.warn(
                `[flow-runner] Foreground wake found unsent prompt (${unsentText.length} chars) with Stop hidden — clicking Start generation to recover...`
              );
              await dismissFlowOverlays(page);
              const startBtn = page.getByRole("button", { name: /Start generation/i }).first();
              if (await startBtn.isVisible({ timeout: 1500 }).catch(() => false)) {
                await startBtn.click({ timeout: 3000 }).catch(() => {});
              } else {
                await page.keyboard.press("Control+Enter").catch(() => {});
              }
            }
            await page.evaluate(() => window.scrollTo(0, 0)).catch(() => {});
            await page.waitForTimeout(650);
          });
        } catch (err) {
          console.warn(
            `[flow-runner] Foreground wake turn skipped: ${err instanceof Error ? err.message : String(err)}`
          );
        }
      }
      if (!state.autoConfirmed && Date.now() - start >= 15000) {
        const goodRespVisible = await page
          .getByRole("button", { name: /Good response/i })
          .first()
          .isVisible()
          .catch(() => false);
        const stopBtnVisible = await page
          .getByRole("button", { name: /Stop/i })
          .first()
          .isVisible()
          .catch(() => false);
        if (goodRespVisible && !stopBtnVisible) {
          state.autoConfirmed = true;
          console.log("[flow-runner] Flow asked a clarifying question — auto-confirming generation...");
          try {
            await withForeground(opts, page, async () => {
              await fillAndSubmitPrompt(
                page,
                `Use all uploaded images together (Uploaded Image 1 is the primary reference photo). Do not ask any questions — immediately generate all ${neededNew} standalone full-frame Etsy listing images now.`,
                state
              );
            });
          } catch (err) {
            console.warn(
              `[flow-runner] Auto-confirm failed: ${err instanceof Error ? err.message : String(err)}`
            );
          }
        }
      }
    }

    await page.waitForTimeout(2000);
  }
  return { cancelled: false, rateLimited: false, reason: null };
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
  if (results.some((r) => r.status === "rate_limited")) return "rate_limited";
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

async function waitForTaskPromptsReady(serverUrl, taskId, timeoutMs = 240_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(`${serverUrl}/api/tasks/${encodeURIComponent(taskId)}`);
      if (res.ok) {
        const data = await res.json();
        const task = data.task || data;
        if (task.status === "cancelled" || task.status === "failed" || task.status === "completed") {
          return {
            ready: false,
            abortedStatus: task.status,
            reason: task.error_message || task.progress_message || `Task ${task.status}`,
          };
        }
        const stageLog = Array.isArray(task.stage_log) ? task.stage_log : [];
        const hasPromptsDone = stageLog.some(
          (e) => (e.stage === "copy" || e.stage === "prompts") && e.status === "done"
        );
        if (Number(task.progress_percent ?? 0) >= 45 || hasPromptsDone) {
          return { ready: true };
        }
      }
    } catch {
      // Transient fetch error while server is busy; retry.
    }
    await new Promise((r) => setTimeout(r, 1000));
  }
  return { ready: false, abortedStatus: "timeout", reason: "Timed out waiting for AI copy & prompts." };
}

async function runProductInTab(context, existingPage, productId, opts) {
  const startedAt = Date.now();
  const taskId = opts.taskMap[productId] || null;
  const onlySlots = opts.slotsMap[productId] || (opts.products.length === 1 ? opts.slots : []);

  let bundle = null;
  let page = existingPage || null;
  let projectUrl = null;
  let detachRateLimitMonitor = null;

  try {
    if (opts.rateLimitAbort?.triggered) {
      return makeRateLimitedResult(productId, taskId, opts.rateLimitAbort.reason, {
        durationSec: Math.round((Date.now() - startedAt) / 1000),
      });
    }
    if (await isTaskCancelled(opts.server, taskId)) {
      return makeEmptyResult(productId, taskId, "cancelled", "Cancelled before start.");
    }

    if (!page) {
      page = await context.newPage();
    }
    detachRateLimitMonitor = attachFlowRateLimitMonitor(page, opts, productId);
    await page.bringToFront().catch(() => {});

    const harvestProjectUrl = opts.projectMap[productId] || null;
    let preWarmed = false;

    // Parallel warmup: create Flow project & apply defaults BEFORE Phase A finishes
    if (opts.waitForPrompts && !harvestProjectUrl && taskId) {
      const warmRes = await withForeground(opts, page, async () => {
        if (!page.url().includes("flow.google.com")) {
          await page.goto("https://flow.google.com/", { waitUntil: "domcontentloaded", timeout: 45000 });
          const auth = await checkAuthenticatedFast(page, AUTH_CHECK_TIMEOUT_MS);
          if (!auth.ok) {
            return { authError: auth.reason };
          }
        }
        const projectsTab = page.getByRole("tab", { name: /Projects/i }).first();
        if (await projectsTab.isVisible({ timeout: 5000 }).catch(() => false)) {
          await projectsTab.click();
          await page.waitForTimeout(500);
        }
        const newProjBtn = page.getByRole("button", { name: /New project/i }).first();
        await newProjBtn.click({ timeout: 15000 });
        await page.waitForURL(/\/project\//, { timeout: 20000 });
        const url = page.url();
        await configureImageDefaults(page, opts);
        return { projectUrl: url };
      });
      if (warmRes.authError) {
        return makeEmptyResult(
          productId,
          taskId,
          "auth_required",
          warmRes.authError,
          Math.round((Date.now() - startedAt) / 1000)
        );
      }
      projectUrl = warmRes.projectUrl;
      console.log(`[flow-runner] [${productId}] Project pre-warmed (waiting for prompts): ${projectUrl}`);

      const waitPrompts = await waitForTaskPromptsReady(opts.server, taskId);
      if (!waitPrompts.ready) {
        return {
          ...makeEmptyResult(
            productId,
            taskId,
            "cancelled",
            waitPrompts.reason || "Phase A stopped before prompts completed.",
            Math.round((Date.now() - startedAt) / 1000)
          ),
          projectUrl,
        };
      }
      preWarmed = true;
    }

    console.log(`[flow-runner] Fetching manifest/bundle for ${productId}...`);
    bundle = await fetchProductBundle(opts.server, productId, onlySlots);
    const expectedCount = Math.max(1, bundle.prompts.length);
    console.log(
      `[flow-runner] [${productId}] Ready (${bundle.source}): ${bundle.refFiles.length} ref(s), ${expectedCount} slot(s), prompt=${bundle.allInOnePrompt.length} chars`
    );

    const outDir = path.join(bundle.tmpDir, "out");
    fs.mkdirSync(outDir, { recursive: true });

    const initialRefHashes = new Set();
    for (const refPath of bundle.refFiles) {
      try {
        initialRefHashes.add(sha256(fs.readFileSync(refPath)));
      } catch {
        // ignore unreadable ref file
      }
    }

    const state = {
      outDir,
      promptSubmitted: false,
      preSubmitAsbBases: new Set(),
      extractedAsbBases: new Set(),
      capturedSlotIds: new Set(),
      capturedImages: [],
      seenHashes: initialRefHashes,
      recordTileBuffer(baseAsbUrl, buf, ext, sourceLabel, slot) {
        if (!buf || buf.length < MIN_FULL_RES_BYTES) return false;
        if (baseAsbUrl && this.extractedAsbBases.has(baseAsbUrl)) return false;
        const hash = sha256(buf);
        if (this.seenHashes.has(hash)) return false;
        this.seenHashes.add(hash);
        if (baseAsbUrl) this.extractedAsbBases.add(baseAsbUrl);
        if (slot?.id) this.capturedSlotIds.add(slot.id);
        const filePath = path.join(
          this.outDir,
          `flow-${String(this.capturedImages.length + 1).padStart(2, "0")}.${ext}`
        );
        fs.writeFileSync(filePath, buf);
        this.capturedImages.push({
          filePath,
          source: sourceLabel,
          bytes: buf.length,
          hash,
          baseAsbUrl: baseAsbUrl || null,
          slotId: slot?.id || null,
          slotLabel: slot?.label || null,
          slotPrompt: slot?.prompt || null,
        });
        console.log(
          `[flow-runner] [${productId}] Captured image #${this.capturedImages.length} (${Math.round(buf.length / 1024)} KB, ${ext}, slot=${slot?.id || "auto"})`
        );
        return true;
      },
    };

    if (harvestProjectUrl) {
      projectUrl = harvestProjectUrl;
      console.log(`[flow-runner] [${productId}] Fast-harvest mode -> ${harvestProjectUrl}`);
      await page.goto(harvestProjectUrl, { waitUntil: "domcontentloaded", timeout: 45000 });
      await page
        .locator('button[aria-label="Reuse prompt"]')
        .first()
        .waitFor({ state: "attached", timeout: 15000 })
        .catch(() => {});
      await page.waitForTimeout(2000);
      state.promptSubmitted = true;
      await extractGeneratedTiles(context, page, state, bundle, expectedCount);
    } else {
      if (!preWarmed) {
        const initRes = await withForeground(opts, page, async () => {
          if (!page.url().includes("flow.google.com")) {
            await page.goto("https://flow.google.com/", { waitUntil: "domcontentloaded", timeout: 45000 });
            const auth = await checkAuthenticatedFast(page, AUTH_CHECK_TIMEOUT_MS);
            if (!auth.ok) {
              return { authError: auth.reason };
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
          } catch (err) {
            return { uiDrift: `Could not create Flow project (UI changed?): ${err instanceof Error ? err.message : String(err)}` };
          }
          const url = page.url();
          console.log(`[flow-runner] [${productId}] Created project: ${url}`);

          // 2. Apply Image defaults
          await configureImageDefaults(page, opts);
          console.log(
            `[flow-runner] [${productId}] Defaults: ${opts.model} · ${opts.ratio} · x${opts.outputs} · ${opts.resolution} · ${opts.thinking}`
          );
          return { projectUrl: url };
        });

        if (initRes.authError) {
          return {
            ...makeEmptyResult(
              productId,
              taskId,
              "auth_required",
              initRes.authError,
              Math.round((Date.now() - startedAt) / 1000)
            ),
            expectedCount,
          };
        }
        if (initRes.uiDrift) {
          return {
            ...makeEmptyResult(
              productId,
              taskId,
              "ui_drift",
              initRes.uiDrift,
              Math.round((Date.now() - startedAt) / 1000)
            ),
            expectedCount,
          };
        }
        projectUrl = initRes.projectUrl;
      }

      if (opts.rateLimitAbort?.triggered) {
        return makeRateLimitedResult(productId, taskId, opts.rateLimitAbort.reason, {
          projectUrl,
          expectedCount,
          missingSlots: bundle.prompts.map((p) => p.id),
          durationSec: Math.round((Date.now() - startedAt) / 1000),
        });
      }
      const preSubmitDomLimit = await detectFlowRateLimitInDom(page);
      if (preSubmitDomLimit.matched) {
        triggerRateLimitAbort(opts, {
          reason: preSubmitDomLimit.snippet,
          code: "DOM_RATE_LIMIT",
          source: "dom",
          productId,
        });
        return makeRateLimitedResult(productId, taskId, preSubmitDomLimit.snippet, {
          projectUrl,
          expectedCount,
          missingSlots: bundle.prompts.map((p) => p.id),
          durationSec: Math.round((Date.now() - startedAt) / 1000),
        });
      }

      // 3 & 4. Atomic foreground turn: upload refs, attach 8/8 ingredients, dismiss overlays & submit prompt
      const submitTurnErr = await withForeground(opts, page, async () => {
        if (bundle.refFiles.length > 0) {
          try {
            await uploadAndAttachReferenceImages(page, bundle.refFiles, productId);
          } catch (err) {
            return `Could not upload reference images (UI changed?): ${err instanceof Error ? err.message : String(err)}`;
          }
        }

        if (await isTaskCancelled(opts.server, taskId)) {
          return "__CANCELLED__";
        }

        try {
          await fillAndSubmitPrompt(page, bundle.allInOnePrompt, state);
        } catch (err) {
          return `Could not submit prompt (UI changed?): ${err instanceof Error ? err.message : String(err)}`;
        }
        return null;
      });

      if (submitTurnErr === "__CANCELLED__") {
        return {
          ...makeEmptyResult(productId, taskId, "cancelled", "Cancelled before prompt submission."),
          projectUrl,
          expectedCount,
          durationSec: Math.round((Date.now() - startedAt) / 1000),
        };
      }
      if (submitTurnErr) {
        return {
          ...makeEmptyResult(
            productId,
            taskId,
            "ui_drift",
            submitTurnErr,
            Math.round((Date.now() - startedAt) / 1000)
          ),
          projectUrl,
          expectedCount,
        };
      }
      console.log(`[flow-runner] [${productId}] Submitted prompt — waiting for ${expectedCount} scene(s)...`);

      await page.waitForTimeout(1200);
      if (opts.rateLimitAbort?.triggered) {
        return makeRateLimitedResult(productId, taskId, opts.rateLimitAbort.reason, {
          projectUrl,
          expectedCount,
          missingSlots: bundle.prompts.map((p) => p.id),
          durationSec: Math.round((Date.now() - startedAt) / 1000),
        });
      }
      const postSubmitDomLimit = await detectFlowRateLimitInDom(page);
      if (postSubmitDomLimit.matched) {
        triggerRateLimitAbort(opts, {
          reason: postSubmitDomLimit.snippet,
          code: "DOM_RATE_LIMIT",
          source: "dom",
          productId,
        });
        return makeRateLimitedResult(productId, taskId, postSubmitDomLimit.snippet, {
          projectUrl,
          expectedCount,
          missingSlots: bundle.prompts.map((p) => p.id),
          durationSec: Math.round((Date.now() - startedAt) / 1000),
        });
      }

      // 5. Wait for generated tiles with cooperative cancellation & fast rate-limit stop
      const wait1 = await waitForImagesWithCancel(
        page,
        state,
        expectedCount,
        opts.timeoutSec * 1000,
        opts,
        taskId,
        productId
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
      let hitRateLimit = Boolean(wait1.rateLimited || opts.rateLimitAbort?.triggered);
      let hitRateLimitReason = wait1.reason || opts.rateLimitAbort?.reason || null;

      // 6. Extract full-res =s0 images directly for each newly generated tile
      if (!hitRateLimit && state.capturedImages.length < expectedCount) {
        await extractGeneratedTiles(context, page, state, bundle, expectedCount);
      }

      // 7. 5/5 Auto Top-Up (1 retry) only when NOT rate-limited
      if (!hitRateLimit && state.capturedImages.length > 0 && state.capturedImages.length < expectedCount) {
        const missingPrompts = bundle.prompts.filter((p) => !state.capturedSlotIds.has(p.id));
        if (missingPrompts.length > 0 && !(await isTaskCancelled(opts.server, taskId))) {
          console.log(
            `[flow-runner] [${productId}] Auto top-up: requesting ${missingPrompts.length} missing slot(s): ${missingPrompts.map((p) => p.label).join(", ")}`
          );
          try {
            await withForeground(opts, page, async () => {
              await fillAndSubmitPrompt(page, buildTopUpPrompt(missingPrompts), state);
            });

            const wait2 = await waitForImagesWithCancel(
              page,
              state,
              expectedCount,
              TOP_UP_TIMEOUT_MS,
              opts,
              taskId,
              productId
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
            if (wait2.rateLimited || opts.rateLimitAbort?.triggered) {
              hitRateLimit = true;
              hitRateLimitReason = wait2.reason || opts.rateLimitAbort?.reason || hitRateLimitReason;
            } else if (state.capturedImages.length < expectedCount) {
              await extractGeneratedTiles(context, page, state, bundle, expectedCount);
            }
          } catch (err) {
            console.warn(
              `[flow-runner] [${productId}] Top-up retry skipped: ${err instanceof Error ? err.message : String(err)}`
            );
          }
        }
      }

      if (hitRateLimit && state.capturedImages.length === 0) {
        return makeRateLimitedResult(productId, taskId, hitRateLimitReason, {
          projectUrl,
          capturedCount: 0,
          expectedCount,
          importedCount: 0,
          allCleanVerified: false,
          missingSlots: bundle.prompts.map((p) => p.id),
          durationSec: Math.round((Date.now() - startedAt) / 1000),
        });
      }
      if (hitRateLimit) {
        state.rateLimited = true;
        state.rateLimitReason = hitRateLimitReason;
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

    // 8. Order scenes by slot blueprint & Sharp-scrub directly into Open Etsy Studio
    const slotOrderIndex = new Map(bundle.prompts.map((p, idx) => [p.id, idx]));
    const orderedCaptured = [...state.capturedImages].sort((a, b) => {
      const ia = a.slotId && slotOrderIndex.has(a.slotId) ? slotOrderIndex.get(a.slotId) : 999;
      const ib = b.slotId && slotOrderIndex.has(b.slotId) ? slotOrderIndex.get(b.slotId) : 999;
      return ia - ib;
    });
    const scenes = orderedCaptured.slice(0, expectedCount).map((img, i) => ({
      filePath: img.filePath,
      presetKey: img.slotId || bundle.prompts[i]?.id || `scene-${i + 1}`,
      prompt:
        img.slotPrompt || bundle.prompts[i]?.prompt || "Generated via scripts/flow-runner.mjs (Google Flow)",
      altText: `${bundle.title} — ${img.slotLabel || bundle.prompts[i]?.label || `Scene ${i + 1}`}`,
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
    const importedCount = imported.importedCount ?? scenes.length;
    const missingSlots = bundle.prompts
      .filter((p) => !state.capturedSlotIds.has(p.id))
      .map((p) => p.id);
    const durationSec = Math.round((Date.now() - startedAt) / 1000);

    if (state.rateLimited || opts.rateLimitAbort?.triggered) {
      const reason = state.rateLimitReason || opts.rateLimitAbort?.reason || null;
      return makeRateLimitedResult(productId, taskId, reason, {
        projectUrl,
        capturedCount: state.capturedImages.length,
        expectedCount,
        importedCount,
        allCleanVerified: Boolean(imported.allCleanVerified),
        missingSlots,
        durationSec,
      });
    }

    const status = missingSlots.length === 0 ? "ok" : "partial";

    return {
      productId,
      taskId,
      projectUrl,
      capturedCount: state.capturedImages.length,
      expectedCount,
      importedCount,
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
    if (detachRateLimitMonitor) {
      detachRateLimitMonitor();
    }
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
    args: ["--no-first-run", "--no-default-browser-check"],
    viewport: { width: 1680, height: 960 },
    acceptDownloads: true,
  });

  try {
    const existingPages = context.pages();
    const firstPage = existingPages[0] || (await context.newPage());
    for (const extra of existingPages.slice(1)) {
      await extra.close().catch(() => {});
    }
    await firstPage.bringToFront().catch(() => {});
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
    opts.fgLock = createAsyncMutex();
    opts.rateLimitAbort = {
      triggered: false,
      reason: null,
      code: null,
      source: null,
      detectedAt: null,
    };
    const queue = [...opts.products];
    const resultsByProduct = new Map();
    const workerCount = Math.min(opts.concurrency, queue.length);

    const workers = Array.from({ length: workerCount }, async (_, workerIdx) => {
      while (queue.length > 0) {
        const productId = queue.shift();
        if (!productId) break;
        if (opts.rateLimitAbort.triggered) {
          resultsByProduct.set(
            productId,
            makeRateLimitedResult(
              productId,
              opts.taskMap[productId] || null,
              opts.rateLimitAbort.reason
            )
          );
          continue;
        }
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
    const rateLimitedPayload =
      status === "rate_limited"
        ? {
            rateLimitReason:
              opts.rateLimitAbort.reason ||
              results.find((r) => r.status === "rate_limited")?.rateLimitReason ||
              null,
            error:
              results.find((r) => r.status === "rate_limited" && r.error)?.error ||
              formatFlowRateLimitError(opts.rateLimitAbort.reason),
          }
        : {};
    emitResult({ ok: status === "ok", status, ...rateLimitedPayload, results });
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
