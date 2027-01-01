#!/usr/bin/env node
import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, "..", "..", "..", "..");
const SERVER_CLI = path.join(REPO_ROOT, "packages", "server", "dist", "cli.js");
const WEB_INDEX = path.join(REPO_ROOT, "packages", "web", "dist", "index.html");
const REAL_DATA_DIR = path.resolve(REPO_ROOT, "data");
const TMP_ROOT =
  typeof fs.realpathSync.native === "function"
    ? fs.realpathSync.native(os.tmpdir())
    : os.tmpdir();
const STATE_FILE = path.join(TMP_ROOT, "open-etsy-studio-verify-state.json");

function parseArgs(argv) {
  const flags = {};
  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i];
    if (!token.startsWith("--")) continue;
    const eqIdx = token.indexOf("=");
    if (eqIdx !== -1) {
      flags[token.slice(2, eqIdx)] = token.slice(eqIdx + 1);
    } else if (i + 1 < argv.length && !argv[i + 1].startsWith("--")) {
      flags[token.slice(2)] = argv[i + 1];
      i += 1;
    } else {
      flags[token.slice(2)] = "true";
    }
  }
  return flags;
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function normalizePathForCompare(p) {
  return path.resolve(p).replace(/\\/g, "/").toLowerCase();
}

function readState() {
  if (!fs.existsSync(STATE_FILE)) {
    throw new Error(
      `No active verification instance state found at ${STATE_FILE}. Run 'launch' first.`
    );
  }
  return JSON.parse(fs.readFileSync(STATE_FILE, "utf8"));
}

function isPidAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

function killPid(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  if (process.platform === "win32") {
    const res = spawnSync("taskkill", ["/PID", String(pid), "/T", "/F"], {
      stdio: "ignore",
      windowsHide: true,
    });
    return res.status === 0;
  }
  try {
    process.kill(pid, "SIGTERM");
    return true;
  } catch {
    return false;
  }
}

async function fetchJson(url, options) {
  const res = await fetch(url, options);
  const text = await res.text();
  let json = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    json = null;
  }
  return { ok: res.ok, status: res.status, json, text };
}

async function cmdLaunch(flags) {
  if (!fs.existsSync(SERVER_CLI)) {
    throw new Error(`Missing built server at ${SERVER_CLI}. Run 'pnpm build' first.`);
  }
  if (!fs.existsSync(WEB_INDEX)) {
    throw new Error(`Missing built web UI at ${WEB_INDEX}. Run 'pnpm build' first.`);
  }

  const port = Number(flags.port ?? "4399");
  if (!Number.isInteger(port) || port <= 0 || port > 65535) {
    throw new Error(`Invalid --port value: ${flags.port}`);
  }
  const runId =
    flags["run-id"]?.trim() ||
    `${new Date().toISOString().replace(/[:.]/g, "-")}-${Math.random().toString(36).slice(2, 6)}`;

  const dataDir = path.join(TMP_ROOT, `open-etsy-studio-verify-data-${runId}`);
  const evidenceDir = path.join(TMP_ROOT, "open-etsy-studio-verify-evidence", runId);
  const logFile = path.join(evidenceDir, "server.log");

  fs.mkdirSync(dataDir, { recursive: true });
  fs.mkdirSync(evidenceDir, { recursive: true });

  const logFd = fs.openSync(logFile, "a");
  const child = spawn(
    process.execPath,
    [SERVER_CLI, "--no-open", "--port", String(port), "--data-dir", dataDir],
    {
      cwd: REPO_ROOT,
      detached: true,
      windowsHide: true,
      stdio: ["ignore", logFd, logFd],
    }
  );
  fs.closeSync(logFd);

  const pid = child.pid;
  child.unref();

  const url = `http://127.0.0.1:${port}`;
  const deadline = Date.now() + 15000;
  let readyStatus = null;

  try {
    while (Date.now() < deadline) {
      if (!isPidAlive(pid)) {
        const logTail = fs.existsSync(logFile) ? fs.readFileSync(logFile, "utf8") : "";
        throw new Error(`Server exited early (PID ${pid}). Log:\n${logTail}`);
      }
      try {
        const { ok, json } = await fetchJson(`${url}/api/status`);
        if (
          ok &&
          json &&
          json.ok === true &&
          Array.isArray(json.shops) &&
          typeof json.setupCompleted === "boolean" &&
          json.dataDir &&
          normalizePathForCompare(json.dataDir) === normalizePathForCompare(dataDir)
        ) {
          readyStatus = json;
          break;
        }
      } catch {
        // Server still starting
      }
      await sleep(250);
    }

    if (!readyStatus) {
      throw new Error(`Timed out waiting for isolated Studio server at ${url} to become ready.`);
    }
  } catch (err) {
    killPid(pid);
    throw err;
  }

  const state = {
    runId,
    pid,
    url,
    port,
    dataDir,
    evidenceDir,
    logFile,
    startedAt: new Date().toISOString(),
  };

  fs.writeFileSync(STATE_FILE, JSON.stringify(state, null, 2), "utf8");
  console.log(JSON.stringify(state, null, 2));
}

async function cmdDoctor() {
  const state = readState();
  const checks = {
    pidAlive: isPidAlive(state.pid),
    webDistExists: fs.existsSync(WEB_INDEX),
    statusOk: false,
    dataDirMatches: false,
    isolatedFromRepoData:
      normalizePathForCompare(state.dataDir) !== normalizePathForCompare(REAL_DATA_DIR),
  };

  let statusJson = null;
  if (checks.pidAlive) {
    try {
      const res = await fetchJson(`${state.url}/api/status`);
      if (res.ok && res.json) {
        checks.statusOk = true;
        statusJson = res.json;
        checks.dataDirMatches =
          normalizePathForCompare(res.json.dataDir ?? "") ===
          normalizePathForCompare(state.dataDir);
      }
    } catch {
      checks.statusOk = false;
    }
  }

  const ok =
    checks.pidAlive &&
    checks.webDistExists &&
    checks.statusOk &&
    checks.dataDirMatches &&
    checks.isolatedFromRepoData;

  const output = {
    ok,
    pid: state.pid,
    url: state.url,
    dataDir: state.dataDir,
    evidenceDir: state.evidenceDir,
    checks,
    setupCompleted: statusJson ? Boolean(statusJson.setupCompleted) : null,
    shopsCount: statusJson && Array.isArray(statusJson.shops) ? statusJson.shops.length : null,
    productsCount: statusJson?.stats?.products ?? null,
  };

  console.log(JSON.stringify(output, null, 2));
  if (!ok) process.exit(1);
}

async function cmdSeedProduct(flags) {
  const state = readState();
  const title = flags.title?.trim() || "Verify Ceramic Lamp";
  const quotationPrice = flags.quote?.trim() || "18.50";

  const statusRes = await fetchJson(`${state.url}/api/status`);
  if (!statusRes.ok || !statusRes.json) {
    throw new Error(`Could not fetch /api/status from ${state.url}`);
  }
  const shopId = statusRes.json.activeShopId || statusRes.json.shops?.[0]?.id;
  if (!shopId) {
    throw new Error("No active shop found on isolated Studio server.");
  }

  const createRes = await fetchJson(`${state.url}/api/products`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      shopId,
      sourceKind: "manual",
      title,
      quotationPrice,
      notes: "Seeded by verify-studio.mjs for isolated UI verification.",
      autoQueueTask: false,
    }),
  });

  if (!createRes.ok || !createRes.json?.product) {
    throw new Error(
      `POST /api/products failed (${createRes.status}): ${createRes.text}`
    );
  }

  const p = createRes.json.product;
  console.log(
    JSON.stringify(
      {
        id: p.id,
        item_number: p.item_number,
        title: p.title,
        shop_id: p.shop_id,
      },
      null,
      2
    )
  );
}

async function cmdSeedTask(flags) {
  const state = readState();
  const dbPath = path.join(state.dataDir, "studio.db");
  if (!fs.existsSync(dbPath)) {
    throw new Error(`SQLite database not found at ${dbPath}`);
  }

  const db = new DatabaseSync(dbPath);
  try {
    const product = flags["product-id"]
      ? db.prepare("SELECT id, shop_id FROM products WHERE id = ?").get(flags["product-id"])
      : db.prepare("SELECT id, shop_id FROM products ORDER BY created_at DESC LIMIT 1").get();
    if (!product) {
      throw new Error("No product found in isolated studio.db. Run seed-product first.");
    }

    const id = flags.id?.trim() || `task_verify_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
    const kind = flags.kind?.trim() || "scene.flow";
    const isRateLimited = flags["rate-limited"] === "true" || flags["rate-limited"] === true;
    const status = isRateLimited ? "failed" : flags.status?.trim() || "completed";
    const progress = Number.isFinite(Number(flags.progress))
      ? Number(flags.progress)
      : status === "completed"
        ? 100
        : isRateLimited
          ? 45
          : 50;
    const defaultRateLimitMsg =
      "Google Flow hit a rate or quota limit and was stopped. Your SEO copy and $0 I2I Prompt Pack are still saved—wait for your Flow limit to reset before retrying. (Nano Banana 3 has 0 images left in its 24-hour window)";
    const errorMessage =
      typeof flags["error-message"] === "string" && flags["error-message"].trim()
        ? flags["error-message"].trim()
        : isRateLimited
          ? defaultRateLimitMsg
          : null;
    const message = flags.message?.trim() || (isRateLimited ? "Google Flow rate limit reached — Flow stopped." : "Seeded by verify-studio.mjs.");
    const now = Date.now();
    const iso = (offsetSec) => new Date(now + offsetSec * 1000).toISOString();

    const defaultStageLog = isRateLimited
      ? [
          { stage: "claim", status: "done", note: "Isolated worker claimed task.", ts: iso(-60) },
          { stage: "sheet", status: "done", note: "Loaded cached contact sheet.", metrics: { durationSec: 0.4, cached: true }, ts: iso(-50) },
          { stage: "copy", status: "done", note: "Saved SEO copy and prompt pack.", metrics: { durationSec: 12, provider: "agy", speedProfile: "fast" }, ts: iso(-30) },
          { stage: "flow.rate_limit", status: "failed", note: errorMessage || defaultRateLimitMsg, metrics: { rateLimited: true }, ts: iso(-10) },
        ]
      : status === "completed"
        ? [
            { stage: "claim", status: "done", note: "Isolated worker claimed task.", ts: iso(-60) },
            { stage: "sheet", status: "done", note: "Loaded cached contact sheet.", metrics: { durationSec: 0.5, cached: true }, ts: iso(-50) },
            { stage: "copy", status: "done", note: "Saved grounded SEO draft.", metrics: { durationSec: 14, provider: "agy", speedProfile: "fast" }, ts: iso(-42) },
            { stage: "flow.warmup", status: "done", note: "Flow project pre-warmed in parallel while AI drafts copy.", metrics: { projectUrl: "https://flow.google.com/project/verify-demo" }, ts: iso(-40) },
            { stage: "flow.launch", status: "done", note: "Opened Flow tab in persistent Chrome pool.", metrics: { projectUrl: "https://flow.google.com/project/verify-demo" }, ts: iso(-35) },
            { stage: "flow.capture", status: "done", note: "Captured 5/5 full-res 1K scenes.", metrics: { scenes: "5/5", projectUrl: "https://flow.google.com/project/verify-demo" }, ts: iso(-12) },
            { stage: "scrub", status: "done", note: "Stripped EXIF/C2PA metadata (0 B remaining).", metrics: { metadataBytes: 0 }, ts: iso(-4) },
            { stage: "flow.finish", status: "done", note: "Imported 5/5 Flow scene(s).", metrics: { durationSec: 48, capturedCount: 5, expectedCount: 5, importedCount: 5 }, ts: iso(-1) },
          ]
        : [
            { stage: "claim", status: "done", note: "Claimed by flow-runner pool.", ts: iso(-25) },
            { stage: "flow.capture", status: "started", note: message, ts: iso(-5) },
          ];

    const stageLogJson = flags["stage-log-json"] ? flags["stage-log-json"] : JSON.stringify(defaultStageLog);
    const resultJson =
      flags["result-json"] !== undefined
        ? flags["result-json"]
        : isRateLimited
          ? JSON.stringify({ status: "rate_limited", rateLimited: true, error: errorMessage || defaultRateLimitMsg })
          : status === "completed"
            ? JSON.stringify({ seoScore: 100, importedCount: 5, projectUrl: "https://flow.google.com/project/verify-demo" })
            : null;

    db.prepare(
      `INSERT INTO agent_tasks (
        id, shop_id, product_id, kind, status, progress_percent,
        progress_message, payload_json, result_json, error_message,
        stage_log_json, created_at, started_at, completed_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(
      id,
      product.shop_id,
      product.id,
      kind,
      status,
      progress,
      message,
      JSON.stringify({ engine: "google_flow", includeCopywriting: true, useAllInOnePrompt: true }),
      resultJson,
      errorMessage,
      stageLogJson,
      iso(-65),
      status === "queued" ? null : iso(-60),
      status === "completed" || status === "failed" || status === "cancelled" ? iso(-1) : null
    );

    console.log(JSON.stringify({ id, product_id: product.id, shop_id: product.shop_id, kind, status }));
  } finally {
    db.close();
  }
}

async function cmdDbCheck() {
  const state = readState();
  const dbPath = path.join(state.dataDir, "studio.db");
  if (!fs.existsSync(dbPath)) {
    throw new Error(`SQLite database not found at ${dbPath}`);
  }

  const db = new DatabaseSync(dbPath, { readOnly: true });
  try {
    const settingsRows = db.prepare("SELECT key, value FROM settings").all();
    const settings = {};
    for (const row of settingsRows) {
      settings[row.key] =
        row.key === "local_pairing_token" ? "[redacted]" : row.value;
    }

    const shops = db
      .prepare("SELECT id, shop_name, voice, scene_slots_json FROM shops ORDER BY created_at ASC")
      .all()
      .map((s) => {
        let slotsCount = 0;
        try {
          const parsed = JSON.parse(s.scene_slots_json || "[]");
          slotsCount = Array.isArray(parsed) ? parsed.length : 0;
        } catch {
          slotsCount = 0;
        }
        return {
          id: s.id,
          shop_name: s.shop_name,
          voiceLength: (s.voice || "").length,
          sceneSlotsCount: slotsCount,
        };
      });

    const products = db
      .prepare("SELECT id, item_number, title, status FROM products ORDER BY item_number ASC")
      .all();

    const drafts = db
      .prepare("SELECT id, product_id, version, review_status, quality_score FROM listing_drafts ORDER BY created_at DESC")
      .all();

    const taskRows = db
      .prepare("SELECT status, COUNT(*) as count FROM agent_tasks GROUP BY status")
      .all();
    const agentTasks = {};
    for (const row of taskRows) {
      agentTasks[row.status] = Number(row.count);
    }

    console.log(
      JSON.stringify(
        {
          dbPath,
          setup_completed: settings.setup_completed === "true",
          settings,
          shops,
          products,
          drafts,
          agentTasks,
        },
        null,
        2
      )
    );
  } finally {
    db.close();
  }
}

function findBrowserBinary() {
  const candidates = [
    process.env.CHROME_PATH,
    "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
    "C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe",
    "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe",
    "C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe",
    "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
    "/usr/bin/google-chrome",
    "/usr/bin/chromium",
    "/usr/bin/chromium-browser",
  ].filter(Boolean);

  for (const candidate of candidates) {
    if (fs.existsSync(candidate)) return candidate;
  }
  throw new Error(
    "Could not find Chrome or Edge binary. Set CHROME_PATH to your browser executable."
  );
}

function getFreePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.unref();
    srv.once("error", reject);
    srv.listen(0, "127.0.0.1", () => {
      const addr = srv.address();
      const port = typeof addr === "object" && addr ? addr.port : 0;
      srv.close(() => resolve(port));
    });
  });
}

function createCdpClient(wsUrl) {
  return new Promise((resolve, reject) => {
    const ws = new globalThis.WebSocket(wsUrl);
    let nextId = 1;
    const pending = new Map();
    const consoleErrors = [];
    const exceptions = [];

    ws.addEventListener("open", () => {
      const send = (method, params = {}) =>
        new Promise((res, rej) => {
          const id = nextId++;
          pending.set(id, { res, rej });
          ws.send(JSON.stringify({ id, method, params }));
        });

      const evaluate = async (expression) => {
        const result = await send("Runtime.evaluate", {
          expression,
          awaitPromise: true,
          returnByValue: true,
        });
        if (result.exceptionDetails) {
          throw new Error(
            result.exceptionDetails.exception?.description ||
              result.exceptionDetails.text ||
              "Runtime.evaluate failed"
          );
        }
        return result.result?.value;
      };

      resolve({
        send,
        evaluate,
        consoleErrors,
        exceptions,
        close: () => {
          try {
            ws.close();
          } catch {
            // ignore
          }
        },
      });
    });

    ws.addEventListener("message", (event) => {
      let msg;
      try {
        msg = JSON.parse(String(event.data));
      } catch {
        return;
      }
      if (msg.id && pending.has(msg.id)) {
        const { res, rej } = pending.get(msg.id);
        pending.delete(msg.id);
        if (msg.error) {
          rej(new Error(msg.error.message || JSON.stringify(msg.error)));
        } else {
          res(msg.result);
        }
      } else if (msg.method === "Runtime.consoleAPICalled" && msg.params?.type === "error") {
        const text = (msg.params.args || [])
          .map((a) => a.value ?? a.description ?? "")
          .join(" ")
          .trim();
        consoleErrors.push(text || "console.error");
      } else if (msg.method === "Runtime.exceptionThrown") {
        const details = msg.params?.exceptionDetails;
        exceptions.push(details?.exception?.description || details?.text || "Unhandled exception");
      }
    });

    ws.addEventListener("error", (err) => {
      reject(new Error(`CDP WebSocket error: ${err?.message || "connection failed"}`));
    });
  });
}

async function cmdBrowserRun(flags) {
  const state = readState();
  let steps;
  if (flags["steps-file"]) {
    const raw = fs.readFileSync(path.resolve(flags["steps-file"]), "utf8").replace(/^\uFEFF/, "");
    steps = JSON.parse(raw);
  } else if (flags.steps) {
    steps = JSON.parse(flags.steps.replace(/^\uFEFF/, ""));
  } else {
    throw new Error("browser-run requires --steps-file <path> or --steps '<json>'");
  }
  if (!Array.isArray(steps) || steps.length === 0) {
    throw new Error("steps must be a non-empty JSON array");
  }

  const browserBin = findBrowserBinary();
  const cdpPort = await getFreePort();
  const profileDir = path.join(
    TMP_ROOT,
    `open-etsy-studio-verify-chrome-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`
  );
  fs.mkdirSync(profileDir, { recursive: true });
  fs.mkdirSync(state.evidenceDir, { recursive: true });

  const chrome = spawn(
    browserBin,
    [
      "--headless=new",
      "--disable-gpu",
      "--no-first-run",
      "--no-default-browser-check",
      "--window-size=1440,900",
      `--remote-debugging-port=${cdpPort}`,
      `--user-data-dir=${profileDir}`,
      "about:blank",
    ],
    {
      windowsHide: true,
      stdio: "ignore",
    }
  );

  let cdp = null;
  const savedFiles = [];
  let stepsCompleted = 0;

  try {
    const deadline = Date.now() + 15000;
    let wsUrl = null;
    while (Date.now() < deadline) {
      try {
        const res = await fetchJson(`http://127.0.0.1:${cdpPort}/json/list`);
        if (res.ok && Array.isArray(res.json)) {
          const page = res.json.find((t) => t.type === "page" && t.webSocketDebuggerUrl);
          if (page) {
            wsUrl = page.webSocketDebuggerUrl;
            break;
          }
        }
      } catch {
        // Chrome still booting
      }
      await sleep(200);
    }
    if (!wsUrl) {
      throw new Error(`Timed out waiting for Chrome CDP endpoint on port ${cdpPort}`);
    }

    cdp = await createCdpClient(wsUrl);
    await cdp.send("Page.enable");
    await cdp.send("Runtime.enable");
    await cdp.send("Log.enable");

    for (const step of steps) {
      const action = step.action;
      if (action === "goto") {
        const target = `${state.url}${step.path.startsWith("/") ? step.path : `/${step.path}`}`;
        await cdp.send("Page.navigate", { url: target });
        const navDeadline = Date.now() + (step.timeoutMs ?? 15000);
        while (Date.now() < navDeadline) {
          const ready = await cdp.evaluate("document.readyState").catch(() => "");
          if (ready === "complete") break;
          await sleep(150);
        }
        await sleep(600);
      } else if (action === "waitText") {
        const waitDeadline = Date.now() + (step.timeoutMs ?? 10000);
        let found = false;
        while (Date.now() < waitDeadline) {
          found = await cdp.evaluate(
            `document.body && document.body.innerText.includes(${JSON.stringify(step.text)})`
          );
          if (found) break;
          await sleep(200);
        }
        if (!found) {
          throw new Error(`waitText timed out looking for: ${step.text}`);
        }
      } else if (action === "assertPath") {
        const pathDeadline = Date.now() + (step.timeoutMs ?? 10000);
        let current = "";
        while (Date.now() < pathDeadline) {
          current = await cdp.evaluate("window.location.pathname");
          if (current === step.path) break;
          await sleep(200);
        }
        if (current !== step.path) {
          throw new Error(`assertPath expected ${step.path}, got ${current}`);
        }
      } else if (action === "clickButton") {
        const ok = await cdp.evaluate(`(() => {
          const wanted = ${JSON.stringify(step.name)}.trim().toLowerCase();
          const exactOnly = ${JSON.stringify(Boolean(step.exact))};
          const isVisible = (el) => {
            const rect = el.getBoundingClientRect();
            return rect.width > 0 && rect.height > 0;
          };
          const getLabel = (el) => (el.getAttribute('aria-label') || '').trim().toLowerCase();
          const getText = (el) => (el.innerText || el.textContent || '').replace(/\\s+/g, ' ').trim().toLowerCase();
          const pickFrom = (scope) => {
            const els = Array.from(scope.querySelectorAll('button, a, [role="button"]')).filter(isVisible);
            return (
              els.find((el) => getLabel(el) === wanted || getText(el) === wanted) ||
              (exactOnly ? null : els.find((el) => getText(el).includes(wanted) || getLabel(el).includes(wanted)))
            );
          };
          const openDialogs = Array.from(document.querySelectorAll('dialog[open], [role="dialog"]')).filter(isVisible);
          const match = (openDialogs.length > 0 ? pickFrom(openDialogs[openDialogs.length - 1]) : null) || pickFrom(document);
          if (!match) return false;
          match.scrollIntoView({ block: 'center' });
          match.click();
          return true;
        })()`);
        if (!ok) {
          throw new Error(`clickButton could not find visible element matching: ${step.name}`);
        }
        await sleep(500);
      } else if (action === "fillLabel") {
        const ok = await cdp.evaluate(`(() => {
          const wanted = ${JSON.stringify(step.label)}.trim().toLowerCase();
          const value = ${JSON.stringify(String(step.value))};
          const resolveLabelInput = (lbl) => {
            const forId = lbl.getAttribute('for');
            if (forId) {
              const byId = document.getElementById(forId);
              if (byId) return byId;
            }
            return lbl.querySelector('input, textarea');
          };
          const labels = Array.from(document.querySelectorAll('label'));
          let target = null;
          for (const matchExact of [true, false]) {
            for (const lbl of labels) {
              const txt = (lbl.innerText || lbl.textContent || '').replace(/\\s+/g, ' ').trim().toLowerCase();
              if (matchExact ? txt === wanted : txt.includes(wanted)) {
                const candidate = resolveLabelInput(lbl);
                if (candidate) {
                  target = candidate;
                  break;
                }
              }
            }
            if (target) break;
          }
          if (!target) {
            const inputs = Array.from(document.querySelectorAll('input, textarea'));
            target = inputs.find((el) => {
              const a = (el.getAttribute('aria-label') || '').trim().toLowerCase();
              const p = (el.getAttribute('placeholder') || '').trim().toLowerCase();
              return a === wanted || p === wanted;
            }) || inputs.find((el) => {
              const p = (el.getAttribute('placeholder') || '').trim().toLowerCase();
              return p.includes(wanted);
            });
          }
          if (!target) return false;
          const proto = target.tagName === 'TEXTAREA'
            ? HTMLTextAreaElement.prototype
            : HTMLInputElement.prototype;
          const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set;
          if (setter) setter.call(target, value);
          else target.value = value;
          target.dispatchEvent(new Event('input', { bubbles: true }));
          target.dispatchEvent(new Event('change', { bubbles: true }));
          return true;
        })()`);
        if (!ok) {
          throw new Error(`fillLabel could not find input matching: ${step.label}`);
        }
        await sleep(200);
      } else if (action === "pressKey") {
        const key = String(step.key || "Escape");
        const code = key === "Escape" ? "Escape" : key;
        const vk = key === "Escape" ? 27 : 0;
        await cdp.send("Input.dispatchKeyEvent", {
          type: "keyDown",
          key,
          code,
          windowsVirtualKeyCode: vk,
          nativeVirtualKeyCode: vk,
        });
        await cdp.send("Input.dispatchKeyEvent", {
          type: "keyUp",
          key,
          code,
          windowsVirtualKeyCode: vk,
          nativeVirtualKeyCode: vk,
        });
        await sleep(250);
      } else if (action === "scroll") {
        await cdp.evaluate(`window.scrollTo(0, ${Number(step.y ?? 0)})`);
        await sleep(250);
      } else if (action === "assertVisible") {
        const ok = await cdp.evaluate(`(() => {
          const wanted = ${JSON.stringify(step.name)}.trim().toLowerCase();
          const els = Array.from(document.querySelectorAll('button, a, [role="button"], h1, h2, h3, [role="status"]'));
          return els.some((el) => {
            const label = (el.getAttribute('aria-label') || '').trim().toLowerCase();
            const text = (el.innerText || el.textContent || '').replace(/\\s+/g, ' ').trim().toLowerCase();
            if (!(label === wanted || text === wanted || text.includes(wanted))) return false;
            const r = el.getBoundingClientRect();
            return r.width > 0 && r.height > 0 && r.bottom > 0 && r.top < window.innerHeight;
          });
        })()`);
        if (!ok) {
          throw new Error(`assertVisible failed for: ${step.name}`);
        }
      } else if (action === "screenshot") {
        const fileName = step.file || `step-${stepsCompleted + 1}.png`;
        const outPath = path.join(state.evidenceDir, fileName);
        const res = await cdp.send("Page.captureScreenshot", {
          format: "png",
          captureBeyondViewport: Boolean(step.fullPage),
        });
        fs.writeFileSync(outPath, Buffer.from(res.data, "base64"));
        savedFiles.push(outPath);
      } else if (action === "snapshot") {
        const fileName = step.file || `step-${stepsCompleted + 1}.json`;
        const outPath = path.join(state.evidenceDir, fileName);
        const snap = await cdp.evaluate(`(() => ({
          url: window.location.href,
          pathname: window.location.pathname,
          title: document.title,
          headings: Array.from(document.querySelectorAll('h1, h2, h3')).map((h) => (h.innerText || '').trim()).filter(Boolean),
          buttons: Array.from(document.querySelectorAll('button')).map((b) => (b.getAttribute('aria-label') || b.innerText || '').replace(/\\s+/g, ' ').trim()).filter(Boolean).slice(0, 40),
          textPreview: (document.body?.innerText || '').replace(/\\s+/g, ' ').trim().slice(0, 600)
        }))()`);
        fs.writeFileSync(outPath, JSON.stringify(snap, null, 2), "utf8");
        savedFiles.push(outPath);
      } else {
        throw new Error(`Unknown browser-run action: ${action}`);
      }
      stepsCompleted += 1;
    }

    const ok = cdp.consoleErrors.length === 0 && cdp.exceptions.length === 0;
    console.log(
      JSON.stringify(
        {
          ok,
          stepsCompleted,
          consoleErrors: cdp.consoleErrors,
          exceptions: cdp.exceptions,
          evidenceDir: state.evidenceDir,
          files: savedFiles,
        },
        null,
        2
      )
    );
    if (!ok) process.exitCode = 1;
  } finally {
    if (cdp) cdp.close();
    if (chrome.pid) killPid(chrome.pid);
    for (let attempt = 0; attempt < 5; attempt += 1) {
      if (!fs.existsSync(profileDir)) break;
      try {
        fs.rmSync(profileDir, { recursive: true, force: true });
        break;
      } catch {
        await sleep(250);
      }
    }
  }
}

async function cmdCleanup() {
  const state = readState();
  const wasAlive = isPidAlive(state.pid);
  if (wasAlive) {
    killPid(state.pid);
    await sleep(300);
  }
  const processStopped = !isPidAlive(state.pid);

  // Brief retry loop on Windows so SQLite WAL/SHM handles release cleanly.
  let removedDataDir = false;
  for (let attempt = 0; attempt < 5; attempt += 1) {
    if (!fs.existsSync(state.dataDir)) {
      removedDataDir = true;
      break;
    }
    try {
      fs.rmSync(state.dataDir, { recursive: true, force: true });
      removedDataDir = true;
      break;
    } catch {
      await sleep(300);
    }
  }

  if (fs.existsSync(STATE_FILE)) {
    fs.rmSync(STATE_FILE, { force: true });
  }

  console.log(
    JSON.stringify(
      {
        cleaned: true,
        pid: state.pid,
        wasAlive,
        processStopped,
        removedDataDir,
        preservedEvidenceDir: state.evidenceDir,
        evidenceExists: fs.existsSync(state.evidenceDir),
      },
      null,
      2
    )
  );
}

async function main() {
  const [command, ...rest] = process.argv.slice(2);
  const flags = parseArgs(rest);

  switch (command) {
    case "launch":
      await cmdLaunch(flags);
      break;
    case "doctor":
      await cmdDoctor();
      break;
    case "seed-product":
      await cmdSeedProduct(flags);
      break;
    case "seed-task":
      await cmdSeedTask(flags);
      break;
    case "browser-run":
      await cmdBrowserRun(flags);
      break;
    case "db-check":
      await cmdDbCheck();
      break;
    case "cleanup":
      await cmdCleanup();
      break;
    default:
      console.error(
        "Usage: node verify-studio.mjs <launch|doctor|seed-product|seed-task|browser-run|db-check|cleanup> [options]"
      );
      process.exit(1);
  }
}

main().catch((err) => {
  console.error(
    JSON.stringify(
      {
        ok: false,
        error: err instanceof Error ? err.message : String(err),
      },
      null,
      2
    )
  );
  process.exit(1);
});
