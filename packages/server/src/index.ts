import net from "node:net";
import { serve, type ServerType } from "@hono/node-server";
import {
  removeServerDiscovery,
  resolveDataDir,
  writeServerDiscovery,
} from "@open-etsy-studio/core";
import { createStudioApp, type CreateStudioAppOptions } from "./app.js";

export { createStudioApp, type CreateStudioAppOptions, type StudioAppContext } from "./app.js";
export {
  LiveBridgeHub,
  type AgentListenerSnapshot,
  type WaitForTaskOptions,
  type WaitResult,
} from "./bridge.js";
export { StudioSseBus, SSE_KEEPALIVE_INTERVAL_MS, type StudioSseEvent } from "./sse.js";
export { openBrowser } from "./launcher.js";
export {
  buildJobInstruction,
  buildProviderInvocation,
  buildSpawnPlan,
  fenceSiblingData,
  fenceSupplierData,
  killProcessTree,
  resolveAgyFastModel,
  resolveAgyModelForSpeed,
  resolveExecutable,
  sanitizeUntrusted,
  type CliProviderName,
  type WorkerSpeedProfile,
} from "./cli-sandbox.js";
export {
  autoHealDraft,
  buildCombinedCopyAndPromptsPrompt,
  buildCopyOnlyPrompt,
  buildScenePromptsOnlyPrompt,
  buildTileZoomGuidance,
  COPYWRITING_SYSTEM_PROMPT,
  parseCliJsonOutput,
  type AutoHealDraftInput,
  type AutoHealDraftResult,
} from "./cli-prompts.js";
export {
  buildProviderOptions,
  createDefaultWorkerConfig,
  loadWorkerConfig,
  maskWorkerConfig,
  resolveProviderChain,
  runDirectGeminiApi,
  runDirectOpenAiCompatibleApi,
  runDirectAnthropicApi,
  saveWorkerConfig,
  testProviderConnection,
  type AiProviderId,
  type AiWorkerConfigPatch,
  type AiWorkerStoredConfig,
  type DirectApiProviderId,
  type ImageScanMode,
  type PublicAiWorkerConfig,
  type WorkerMode,
  type WorkerProviderOption,
  type WorkerTestResult,
} from "./ai-providers.js";
export {
  createCliWorkerService,
  type CliCommandExecutor,
  type CliExecResult,
  type CliWorkerService,
  type CliWorkerServiceOptions,
  type CliWorkerStatus,
} from "./cli-worker-service.js";

export interface StartStudioServerOptions
  extends Omit<CreateStudioAppOptions, "dataDir" | "port" | "host"> {
  dataDir?: string;
  host?: string;
  port?: number;
}

export interface StudioServerHandle {
  url: string;
  port: number;
  host: string;
  dataDir: string;
  token: string;
  server: ServerType;
  close: () => Promise<void>;
}

function canBindPort(host: string, port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const tester = net.createServer();
    tester.unref();
    tester.once("error", () => resolve(false));
    tester.once("listening", () => {
      tester.close(() => resolve(true));
    });
    tester.listen(port, host);
  });
}

async function resolveAvailablePort(
  host: string,
  preferredPort: number
): Promise<number> {
  if (preferredPort === 0) return 0;
  const maxTries = 25;
  for (let offset = 0; offset < maxTries; offset += 1) {
    const candidate = preferredPort + offset;
    if (candidate > 65535) break;
    if (await canBindPort(host, candidate)) {
      return candidate;
    }
  }
  return 0;
}

export async function startStudioServer(
  options: StartStudioServerOptions = {}
): Promise<StudioServerHandle> {
  const dataDir = resolveDataDir(options.dataDir);
  const host = options.host?.trim() || "127.0.0.1";
  const preferredPort = options.port ?? 4321;
  const chosenPort = await resolveAvailablePort(host, preferredPort);

  const ctx = createStudioApp({
    ...options,
    dataDir,
    host,
    port: chosenPort,
  });

  const { server, boundPort } = await new Promise<{
    server: ServerType;
    boundPort: number;
  }>((resolve, reject) => {
    let resolved = false;
    const instance = serve(
      {
        fetch: ctx.app.fetch,
        hostname: host,
        port: chosenPort,
      },
      (info) => {
        resolved = true;
        resolve({ server: instance, boundPort: info.port });
      }
    );
    if ("requestTimeout" in instance) {
      (instance as { requestTimeout: number }).requestTimeout = 0;
    }
    instance.once("error", (err) => {
      if (!resolved) reject(err);
    });
  });

  ctx.setBoundAddress(host, boundPort);

  const urlHost = host === "0.0.0.0" || host === "::" ? "127.0.0.1" : host;
  const url = `http://${urlHost}:${boundPort}`;

  writeServerDiscovery(
    {
      url,
      port: boundPort,
      pid: process.pid,
      token: ctx.internalToken,
      startedAt: new Date().toISOString(),
    },
    dataDir
  );

  let closed = false;
  const close = async () => {
    if (closed) return;
    closed = true;
    removeServerDiscovery(ctx.dataDir);
    ctx.close();
    await new Promise<void>((resolve) => {
      server.close(() => resolve());
    });
  };

  return {
    url,
    port: boundPort,
    host,
    get dataDir() {
      return ctx.dataDir;
    },
    token: ctx.internalToken,
    server,
    close,
  };
}
