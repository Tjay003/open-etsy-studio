#!/usr/bin/env node
/**
 * Open Etsy Studio — Zero-dependency one-shot setup & preflight doctor.
 * Works on Windows, macOS, and Linux with Node.js >= 22.5.0 built-ins only.
 *
 * Flags:
 *   --check         Preflight doctor only (exits 0 if Node >= 22.5 & pnpm found)
 *   --skip-install  Skip `pnpm install`
 *   --skip-build    Skip `pnpm build`
 *   --no-open       Do not auto-open browser when starting the server
 *   --port <num>    Port to bind/poll (default: 4321)
 */
import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, "..");
const SERVER_CLI = path.join(REPO_ROOT, "packages", "server", "dist", "cli.js");
const REQUIRED_NODE = [22, 5, 0];
const PNPM_VERSION = "9.15.4";
const IS_WIN = process.platform === "win32";
const IS_MAC = process.platform === "darwin";

function printHelp() {
  console.log(`Open Etsy Studio — One-Shot Setup

Usage:
  node scripts/setup.mjs [options]

Options:
  --check         Run preflight doctor only (exits 0 if Node >= 22.5 & pnpm ready)
  --skip-install  Skip running pnpm install
  --skip-build    Skip running pnpm build
  --no-open       Start server without opening the browser
  --port <num>    Port for the local server (default: 4321)
  -h, --help      Show this help message
`);
}

function parseArgs(argv) {
  const opts = {
    check: false,
    skipInstall: false,
    skipBuild: false,
    noOpen: false,
    port: 4321,
    help: false,
  };

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "-h" || arg === "--help") {
      opts.help = true;
    } else if (arg === "--check") {
      opts.check = true;
    } else if (arg === "--skip-install") {
      opts.skipInstall = true;
    } else if (arg === "--skip-build") {
      opts.skipBuild = true;
    } else if (arg === "--no-open") {
      opts.noOpen = true;
    } else if (arg === "--port" && argv[i + 1] !== undefined) {
      const parsed = Number(argv[i + 1]);
      if (!Number.isInteger(parsed) || parsed < 1 || parsed > 65535) {
        throw new Error(`Invalid --port value: ${argv[i + 1]}`);
      }
      opts.port = parsed;
      i += 1;
    } else if (arg.startsWith("--port=")) {
      const raw = arg.slice("--port=".length);
      const parsed = Number(raw);
      if (!Number.isInteger(parsed) || parsed < 1 || parsed > 65535) {
        throw new Error(`Invalid --port value: ${raw}`);
      }
      opts.port = parsed;
    } else {
      throw new Error(`Unknown option: ${arg}`);
    }
  }

  return opts;
}

function compareSemver(actual, required) {
  for (let i = 0; i < 3; i += 1) {
    if (actual[i] > required[i]) return 1;
    if (actual[i] < required[i]) return -1;
  }
  return 0;
}

function checkNodeVersion() {
  const raw = process.versions.node;
  const parts = raw.split(".").map((n) => Number.parseInt(n, 10) || 0);
  const ok = compareSemver(parts, REQUIRED_NODE) >= 0;
  if (!ok) {
    console.error(`\n[ERROR] Node.js ${raw} is too old. Open Etsy Studio requires Node.js >= 22.5.0 (for built-in node:sqlite).`);
    console.error("\nUpgrade Node.js for your OS:");
    if (IS_WIN) {
      console.error("  winget install OpenJS.NodeJS.LTS   # or install Node 22+ from https://nodejs.org/");
    } else if (IS_MAC) {
      console.error("  brew install node@22 && brew link --overwrite node@22");
    } else {
      console.error("  # Using nvm (recommended): nvm install 22 && nvm use 22");
      console.error("  # Or download from https://nodejs.org/");
    }
    return { ok: false, version: raw };
  }
  return { ok: true, version: raw };
}

function runCapture(cmd, args, options = {}) {
  return spawnSync(cmd, args, {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
    shell: IS_WIN,
    ...options,
  });
}

function runInherit(cmd, args, options = {}) {
  return spawnSync(cmd, args, {
    cwd: REPO_ROOT,
    stdio: "inherit",
    shell: IS_WIN,
    ...options,
  });
}

function findOnPath(command) {
  const locator = IS_WIN ? "where.exe" : "which";
  const result = spawnSync(locator, [command], {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "ignore"],
    shell: false,
  });
  if (result.status !== 0 || !result.stdout) return null;
  const first = result.stdout
    .split(/\r?\n/)
    .map((line) => line.trim())
    .find(Boolean);
  return first || null;
}

function getPnpmVersion() {
  const res = runCapture("pnpm", ["--version"]);
  if (res.status !== 0) return null;
  const line = (res.stdout || "").trim().split(/\r?\n/).pop()?.trim();
  return line || null;
}

function ensurePnpm({ checkOnly }) {
  const existing = getPnpmVersion();
  if (existing) {
    return { ok: true, version: existing };
  }

  if (checkOnly) {
    console.error("\n[ERROR] pnpm was not found on PATH.");
    console.error(`Install it with:\n  corepack enable && corepack prepare pnpm@${PNPM_VERSION} --activate`);
    console.error("  # or:\n  npm install -g pnpm@9");
    return { ok: false, version: null };
  }

  console.log(`\n[setup] pnpm not found — trying corepack prepare pnpm@${PNPM_VERSION}...`);
  const cp1 = runInherit("corepack", ["enable"]);
  const cp2 = cp1.status === 0
    ? runInherit("corepack", ["prepare", `pnpm@${PNPM_VERSION}`, "--activate"])
    : { status: 1 };

  if (cp2.status === 0) {
    const after = getPnpmVersion();
    if (after) return { ok: true, version: after };
  }

  console.error("\n[ERROR] corepack could not activate pnpm automatically.");
  console.error("Please install pnpm 9 manually and re-run setup:\n  npm install -g pnpm@9");
  return { ok: false, version: null };
}

function detectAiClis() {
  const names = ["agy", "claude", "codex", "gemini", "opencode"];
  return names.map((name) => {
    const location = findOnPath(name);
    return { name, found: Boolean(location), location };
  });
}

function firstExistingFile(candidates) {
  for (const candidate of candidates) {
    if (candidate && fs.existsSync(candidate)) return candidate;
  }
  return null;
}

function detectBrowsers() {
  const localAppData = process.env.LOCALAPPDATA || path.join(os.homedir(), "AppData", "Local");
  const programFiles = process.env.PROGRAMFILES || "C:\\Program Files";
  const programFilesX86 = process.env["PROGRAMFILES(X86)"] || "C:\\Program Files (x86)";

  if (IS_WIN) {
    return [
      {
        name: "Brave",
        location: firstExistingFile([
          path.join(programFiles, "BraveSoftware", "Brave-Browser", "Application", "brave.exe"),
          path.join(programFilesX86, "BraveSoftware", "Brave-Browser", "Application", "brave.exe"),
          path.join(localAppData, "BraveSoftware", "Brave-Browser", "Application", "brave.exe"),
        ]),
      },
      {
        name: "Chrome",
        location: firstExistingFile([
          path.join(programFiles, "Google", "Chrome", "Application", "chrome.exe"),
          path.join(programFilesX86, "Google", "Chrome", "Application", "chrome.exe"),
          path.join(localAppData, "Google", "Chrome", "Application", "chrome.exe"),
        ]),
      },
      {
        name: "Edge",
        location: firstExistingFile([
          path.join(programFiles, "Microsoft", "Edge", "Application", "msedge.exe"),
          path.join(programFilesX86, "Microsoft", "Edge", "Application", "msedge.exe"),
        ]),
      },
    ].map((b) => ({ ...b, found: Boolean(b.location) }));
  }

  if (IS_MAC) {
    return [
      {
        name: "Brave",
        location: firstExistingFile(["/Applications/Brave Browser.app/Contents/MacOS/Brave Browser"]),
      },
      {
        name: "Chrome",
        location: firstExistingFile(["/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"]),
      },
      {
        name: "Edge",
        location: firstExistingFile(["/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge"]),
      },
    ].map((b) => ({ ...b, found: Boolean(b.location) }));
  }

  return [
    { name: "Brave", location: findOnPath("brave-browser") || findOnPath("brave") },
    {
      name: "Chrome",
      location:
        findOnPath("google-chrome") ||
        findOnPath("google-chrome-stable") ||
        findOnPath("chromium") ||
        findOnPath("chromium-browser"),
    },
    { name: "Edge", location: findOnPath("microsoft-edge") || findOnPath("microsoft-edge-stable") },
  ].map((b) => ({ ...b, found: Boolean(b.location) }));
}

function pad(str, width) {
  return String(str).padEnd(width, " ");
}

function printSummary({ node, pnpm, clis, browsers }) {
  console.log("\n=== Open Etsy Studio — Environment Summary ===");
  const rows = [
    ["Runtime", "Node.js", node.ok ? `OK (${node.version})` : `MISSING/OLD (${node.version})`],
    ["Package Mgr", "pnpm", pnpm.ok ? `OK (${pnpm.version})` : "MISSING"],
    ...clis.map((c) => ["AI CLI", c.name, c.found ? "found" : "not found"]),
    ...browsers.map((b) => ["Browser", b.name, b.found ? "found" : "not found"]),
  ];

  const col1 = 12;
  const col2 = 10;
  console.log(`  ${pad("Category", col1)} ${pad("Item", col2)} Status`);
  console.log(`  ${"-".repeat(col1)} ${"-".repeat(col2)} ------`);
  for (const [cat, item, status] of rows) {
    console.log(`  ${pad(cat, col1)} ${pad(item, col2)} ${status}`);
  }
  console.log("");
}

function checkHealth(port) {
  return new Promise((resolve) => {
    const req = http.get(
      {
        hostname: "127.0.0.1",
        port,
        path: "/api/health",
        timeout: 1500,
      },
      (res) => {
        res.resume();
        resolve(res.statusCode === 200);
      },
    );
    req.on("error", () => resolve(false));
    req.on("timeout", () => {
      req.destroy();
      resolve(false);
    });
  });
}

async function waitForHealth(port, timeoutMs = 20000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await checkHealth(port)) return true;
    await new Promise((r) => setTimeout(r, 400));
  }
  return false;
}

function printNextSteps(url, clis = []) {
  console.log("==============================================");
  console.log(`  Open Etsy Studio is live: ${url}`);
  console.log("==============================================");
  if (clis.every((c) => !c.found)) {
    console.log("\nTip: No local AI CLI detected — open Agent & Storage in Studio to add a free Gemini API key, OpenAI/OpenRouter key, or local Ollama URL.");
  }
  console.log("\nOptional human-only steps:");
  console.log("  1. Google Flow (1-time sign-in): Open Agent & Storage -> Connect Google Flow in Studio,");
  console.log("     or run `node scripts/flow-runner.mjs --login` once to sign in to your Google account in the Flow profile.");
  console.log("  2. Chrome Extension Clipper: Open chrome://extensions, enable Developer mode,");
  console.log(`     click "Load unpacked", and select: ${path.join(REPO_ROOT, "extension")}`);
  console.log("\nPress Ctrl+C to stop the server.\n");
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  if (opts.help) {
    printHelp();
    return;
  }

  const node = checkNodeVersion();
  if (!node.ok) {
    process.exit(1);
  }

  const pnpm = ensurePnpm({ checkOnly: opts.check });
  const clis = detectAiClis();
  const browsers = detectBrowsers();

  printSummary({ node, pnpm, clis, browsers });

  if (!pnpm.ok) {
    process.exit(1);
  }

  if (opts.check) {
    console.log("[check] Preflight passed (Node >= 22.5.0 and pnpm are ready).");
    process.exit(0);
  }

  if (!opts.skipInstall) {
    console.log("[setup] Running pnpm install...");
    const installRes = runInherit("pnpm", ["install"]);
    if (installRes.status !== 0) {
      console.error("\n[ERROR] `pnpm install` failed.");
      process.exit(installRes.status || 1);
    }
  } else {
    console.log("[setup] Skipping pnpm install (--skip-install).");
  }

  if (!opts.skipBuild) {
    console.log("\n[setup] Running pnpm build...");
    const buildRes = runInherit("pnpm", ["build"]);
    if (buildRes.status !== 0) {
      console.error("\n[ERROR] `pnpm build` failed.");
      process.exit(buildRes.status || 1);
    }
  } else {
    console.log("[setup] Skipping pnpm build (--skip-build).");
  }

  if (!fs.existsSync(SERVER_CLI)) {
    console.error(`\n[ERROR] Server entry not found at ${SERVER_CLI}. Run without --skip-build.`);
    process.exit(1);
  }

  const url = `http://127.0.0.1:${opts.port}`;
  if (await checkHealth(opts.port)) {
    console.log(`\nOpen Etsy Studio is already running at ${url}`);
    printNextSteps(url, clis);
    process.exit(0);
  }

  const serverArgs = [SERVER_CLI, "--port", String(opts.port)];
  if (opts.noOpen) serverArgs.push("--no-open");

  console.log(`\n[setup] Starting Open Etsy Studio server on ${url}...`);
  const child = spawn(process.execPath, serverArgs, {
    cwd: REPO_ROOT,
    stdio: "inherit",
  });

  const forwardSignal = (signal) => {
    if (!child.killed) {
      child.kill(signal);
    }
  };
  process.once("SIGINT", () => forwardSignal("SIGINT"));
  process.once("SIGTERM", () => forwardSignal("SIGTERM"));

  child.once("exit", (code) => {
    process.exit(code ?? 0);
  });

  const healthy = await waitForHealth(opts.port);
  if (!healthy) {
    console.error(`\n[WARN] Server did not respond to GET ${url}/api/health within 20s.`);
    console.error("       Check the server output above (the port may have been busy).");
    return;
  }

  printNextSteps(url, clis);
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : String(err));
  process.exit(1);
});
