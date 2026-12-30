import { execFile } from "node:child_process";
import fs from "node:fs";
import {
  getSetting,
  setSetting,
  type StudioDb,
} from "@open-etsy-studio/core";
import {
  resolveAgyModelForSpeed,
  resolveExecutable,
  type CliProviderName,
  type WorkerSpeedProfile,
} from "./cli-sandbox.js";

export type DirectApiProviderId = "gemini_api" | "openai_compatible" | "anthropic_api";
export type AiProviderId = CliProviderName | DirectApiProviderId;
export type WorkerMode = "auto" | AiProviderId | "mcp_only";
export type ImageScanMode = "adaptive" | "adaptive_plus_detail" | "full_zoom";

export interface DirectApiConfig {
  geminiApiKey?: string;
  geminiModel?: string;
  anthropicApiKey?: string;
  anthropicModel?: string;
  openaiBaseUrl?: string;
  openaiApiKey?: string;
  openaiModel?: string;
}

export interface AiWorkerStoredConfig {
  enabled: boolean;
  mode: WorkerMode;
  speedProfile: WorkerSpeedProfile;
  imageScanMode: ImageScanMode;
  fallbackOrder: AiProviderId[];
  cliModels: Partial<Record<CliProviderName, string>>;
  directApi: DirectApiConfig;
}

export interface PublicDirectApiConfig {
  hasGeminiApiKey: boolean;
  geminiModel: string;
  hasAnthropicApiKey: boolean;
  anthropicModel: string;
  openaiBaseUrl: string;
  hasOpenaiApiKey: boolean;
  openaiModel: string;
}

export interface PublicAiWorkerConfig {
  enabled: boolean;
  mode: WorkerMode;
  speedProfile: WorkerSpeedProfile;
  imageScanMode: ImageScanMode;
  fallbackOrder: AiProviderId[];
  cliModels: Partial<Record<CliProviderName, string>>;
  directApi: PublicDirectApiConfig;
}

export interface WorkerProviderOption {
  id: AiProviderId;
  name: string;
  tier: "cli" | "api";
  available: boolean;
  detail: string;
  defaultModel: string;
  binaryPath?: string | null;
}

export interface AiWorkerConfigPatch {
  enabled?: boolean;
  mode?: WorkerMode;
  speedProfile?: WorkerSpeedProfile;
  imageScanMode?: ImageScanMode;
  fallbackOrder?: AiProviderId[];
  cliModels?: Partial<Record<CliProviderName, string>>;
  directApi?: Partial<DirectApiConfig> & {
    clearGeminiApiKey?: boolean;
    clearAnthropicApiKey?: boolean;
    clearOpenaiApiKey?: boolean;
  };
}

export interface DirectImageInput {
  path: string;
  mimeType: string;
}

export interface WorkerTestResult {
  ok: boolean;
  providerId: AiProviderId;
  latencyMs: number;
  message: string;
}

export const AI_WORKER_CONFIG_KEY = "ai_worker_config_json";
const LEGACY_CLI_WORKER_ENABLED_KEY = "local_cli_worker_enabled";

export const CLI_PROVIDER_IDS: CliProviderName[] = [
  "agy",
  "claude",
  "codex",
  "gemini",
  "opencode",
];

export const DIRECT_API_PROVIDER_IDS: DirectApiProviderId[] = [
  "gemini_api",
  "openai_compatible",
  "anthropic_api",
];

export const ALL_AI_PROVIDER_IDS: AiProviderId[] = [
  ...CLI_PROVIDER_IDS,
  ...DIRECT_API_PROVIDER_IDS,
];

export const DEFAULT_FALLBACK_ORDER: AiProviderId[] = [
  "gemini_api",
  "openai_compatible",
  "anthropic_api",
  "agy",
  "claude",
  "codex",
  "gemini",
  "opencode",
];

const PROVIDER_DISPLAY_NAMES: Record<AiProviderId, string> = {
  agy: "Antigravity CLI",
  claude: "Claude Code CLI",
  codex: "OpenAI Codex CLI",
  gemini: "Gemini CLI",
  opencode: "OpenCode CLI",
  gemini_api: "Gemini API (Direct)",
  openai_compatible: "OpenAI / OpenRouter / Ollama",
  anthropic_api: "Anthropic API (Direct)",
};

export function isCliProvider(id: AiProviderId): id is CliProviderName {
  return (CLI_PROVIDER_IDS as string[]).includes(id);
}

export function isDirectApiProvider(id: AiProviderId): id is DirectApiProviderId {
  return (DIRECT_API_PROVIDER_IDS as string[]).includes(id);
}

export function isLocalOpenAiEndpoint(baseUrl: string | undefined): boolean {
  if (!baseUrl) return false;
  const lower = baseUrl.trim().toLowerCase();
  return (
    lower.startsWith("http://127.0.0.1") ||
    lower.startsWith("http://localhost") ||
    lower.startsWith("http://0.0.0.0")
  );
}

export function defaultModelForProvider(
  providerId: AiProviderId,
  speedProfile: WorkerSpeedProfile
): string {
  switch (providerId) {
    case "agy":
      return resolveAgyModelForSpeed(speedProfile) ?? "Gemini Helium (Low)";
    case "claude":
      return speedProfile === "fast"
        ? "haiku"
        : speedProfile === "thorough"
          ? "opus"
          : "sonnet";
    case "codex":
      return speedProfile === "fast"
        ? "gpt-4.1-mini"
        : speedProfile === "thorough"
          ? "o4-mini"
          : "gpt-4.1";
    case "gemini":
    case "gemini_api":
      return speedProfile === "thorough" ? "gemini-2.5-pro" : "gemini-2.5-flash";
    case "openai_compatible":
      return speedProfile === "thorough"
        ? "openai/gpt-4.1"
        : "google/gemini-2.5-flash";
    case "anthropic_api":
      return speedProfile === "fast"
        ? "claude-haiku-4-5"
        : speedProfile === "thorough"
          ? "claude-opus-4-6"
          : "claude-sonnet-4-6";
    case "opencode":
      return "";
  }
}

export function createDefaultWorkerConfig(): AiWorkerStoredConfig {
  return {
    enabled: true,
    mode: "auto",
    speedProfile: "fast",
    imageScanMode: "adaptive_plus_detail",
    fallbackOrder: [...DEFAULT_FALLBACK_ORDER],
    cliModels: {},
    directApi: {
      openaiBaseUrl: "https://openrouter.ai/api/v1",
      openaiModel: "google/gemini-2.5-flash",
      geminiModel: "gemini-2.5-flash",
      anthropicModel: "claude-haiku-4-5",
    },
  };
}

function normalizeMode(raw: unknown): WorkerMode {
  if (raw === "auto" || raw === "mcp_only") return raw;
  if (typeof raw === "string" && (ALL_AI_PROVIDER_IDS as string[]).includes(raw)) {
    return raw as AiProviderId;
  }
  return "auto";
}

function normalizeSpeedProfile(raw: unknown): WorkerSpeedProfile {
  if (raw === "fast" || raw === "balanced" || raw === "thorough") return raw;
  return "fast";
}

function normalizeImageScanMode(raw: unknown): ImageScanMode {
  if (raw === "adaptive" || raw === "adaptive_plus_detail" || raw === "full_zoom") {
    return raw;
  }
  return "adaptive_plus_detail";
}

export function loadWorkerConfig(db: StudioDb): AiWorkerStoredConfig {
  const defaults = createDefaultWorkerConfig();
  const raw = getSetting(db, AI_WORKER_CONFIG_KEY);
  const legacyRaw = getSetting(db, LEGACY_CLI_WORKER_ENABLED_KEY);
  const legacyEnabled =
    legacyRaw === null || legacyRaw === undefined
      ? true
      : legacyRaw !== "false" && legacyRaw !== "0";

  if (!raw) {
    return { ...defaults, enabled: legacyEnabled };
  }

  try {
    const parsed = JSON.parse(raw) as Partial<AiWorkerStoredConfig>;
    const fallbackOrder = Array.isArray(parsed.fallbackOrder)
      ? Array.from(
          new Set(
            [
              ...parsed.fallbackOrder.filter((id): id is AiProviderId =>
                (ALL_AI_PROVIDER_IDS as string[]).includes(String(id))
              ),
              ...DEFAULT_FALLBACK_ORDER,
            ]
          )
        )
      : defaults.fallbackOrder;

    return {
      enabled: typeof parsed.enabled === "boolean" ? parsed.enabled : legacyEnabled,
      mode: normalizeMode(parsed.mode),
      speedProfile: normalizeSpeedProfile(parsed.speedProfile),
      imageScanMode: normalizeImageScanMode(parsed.imageScanMode),
      fallbackOrder,
      cliModels:
        parsed.cliModels && typeof parsed.cliModels === "object"
          ? { ...parsed.cliModels }
          : {},
      directApi: {
        ...defaults.directApi,
        ...(parsed.directApi && typeof parsed.directApi === "object"
          ? parsed.directApi
          : {}),
      },
    };
  } catch {
    return { ...defaults, enabled: legacyEnabled };
  }
}

export function saveWorkerConfig(
  db: StudioDb,
  patch: AiWorkerConfigPatch
): AiWorkerStoredConfig {
  const current = loadWorkerConfig(db);
  const nextDirect: DirectApiConfig = { ...current.directApi };

  if (patch.directApi) {
    const d = patch.directApi;
    if (d.clearGeminiApiKey) delete nextDirect.geminiApiKey;
    else if (typeof d.geminiApiKey === "string" && d.geminiApiKey.trim()) {
      nextDirect.geminiApiKey = d.geminiApiKey.trim();
    }
    if (typeof d.geminiModel === "string") nextDirect.geminiModel = d.geminiModel.trim();

    if (d.clearAnthropicApiKey) delete nextDirect.anthropicApiKey;
    else if (typeof d.anthropicApiKey === "string" && d.anthropicApiKey.trim()) {
      nextDirect.anthropicApiKey = d.anthropicApiKey.trim();
    }
    if (typeof d.anthropicModel === "string") {
      nextDirect.anthropicModel = d.anthropicModel.trim();
    }

    if (d.clearOpenaiApiKey) delete nextDirect.openaiApiKey;
    else if (typeof d.openaiApiKey === "string" && d.openaiApiKey.trim()) {
      nextDirect.openaiApiKey = d.openaiApiKey.trim();
    }
    if (typeof d.openaiBaseUrl === "string") {
      nextDirect.openaiBaseUrl = d.openaiBaseUrl.trim();
    }
    if (typeof d.openaiModel === "string") {
      nextDirect.openaiModel = d.openaiModel.trim();
    }
  }

  const nextFallback = Array.isArray(patch.fallbackOrder)
    ? Array.from(
        new Set([
          ...patch.fallbackOrder.filter((id): id is AiProviderId =>
            (ALL_AI_PROVIDER_IDS as string[]).includes(String(id))
          ),
          ...DEFAULT_FALLBACK_ORDER,
        ])
      )
    : current.fallbackOrder;

  const next: AiWorkerStoredConfig = {
    enabled: typeof patch.enabled === "boolean" ? patch.enabled : current.enabled,
    mode: patch.mode !== undefined ? normalizeMode(patch.mode) : current.mode,
    speedProfile:
      patch.speedProfile !== undefined
        ? normalizeSpeedProfile(patch.speedProfile)
        : current.speedProfile,
    imageScanMode:
      patch.imageScanMode !== undefined
        ? normalizeImageScanMode(patch.imageScanMode)
        : current.imageScanMode,
    fallbackOrder: nextFallback,
    cliModels: patch.cliModels
      ? { ...current.cliModels, ...patch.cliModels }
      : current.cliModels,
    directApi: nextDirect,
  };

  setSetting(db, AI_WORKER_CONFIG_KEY, JSON.stringify(next));
  setSetting(db, LEGACY_CLI_WORKER_ENABLED_KEY, next.enabled ? "true" : "false");
  return next;
}

export function maskWorkerConfig(config: AiWorkerStoredConfig): PublicAiWorkerConfig {
  return {
    enabled: config.enabled,
    mode: config.mode,
    speedProfile: config.speedProfile,
    imageScanMode: config.imageScanMode,
    fallbackOrder: config.fallbackOrder,
    cliModels: config.cliModels,
    directApi: {
      hasGeminiApiKey: Boolean(config.directApi.geminiApiKey?.trim()),
      geminiModel:
        config.directApi.geminiModel?.trim() ||
        defaultModelForProvider("gemini_api", config.speedProfile),
      hasAnthropicApiKey: Boolean(config.directApi.anthropicApiKey?.trim()),
      anthropicModel:
        config.directApi.anthropicModel?.trim() ||
        defaultModelForProvider("anthropic_api", config.speedProfile),
      openaiBaseUrl:
        config.directApi.openaiBaseUrl?.trim() || "https://openrouter.ai/api/v1",
      hasOpenaiApiKey: Boolean(config.directApi.openaiApiKey?.trim()),
      openaiModel:
        config.directApi.openaiModel?.trim() ||
        defaultModelForProvider("openai_compatible", config.speedProfile),
    },
  };
}

export function detectCliBinaries(
  resolver: (cmd: string) => string | null = (cmd) => resolveExecutable(cmd)
): Partial<Record<CliProviderName, string>> {
  const found: Partial<Record<CliProviderName, string>> = {};
  for (const id of CLI_PROVIDER_IDS) {
    const bin = resolver(id);
    if (bin) found[id] = bin;
  }
  return found;
}

export function isDirectProviderReady(
  providerId: DirectApiProviderId,
  config: AiWorkerStoredConfig
): boolean {
  if (providerId === "gemini_api") {
    return Boolean(config.directApi.geminiApiKey?.trim());
  }
  if (providerId === "anthropic_api") {
    return Boolean(config.directApi.anthropicApiKey?.trim());
  }
  // openai_compatible: API key required for cloud endpoints, optional for localhost Ollama/LM Studio
  const baseUrl = config.directApi.openaiBaseUrl?.trim();
  if (!baseUrl) return false;
  return isLocalOpenAiEndpoint(baseUrl) || Boolean(config.directApi.openaiApiKey?.trim());
}

export function buildProviderOptions(
  config: AiWorkerStoredConfig,
  detectedCliPaths: Partial<Record<CliProviderName, string>>
): WorkerProviderOption[] {
  const cliOptions: WorkerProviderOption[] = CLI_PROVIDER_IDS.map((id) => {
    const bin = detectedCliPaths[id] ?? null;
    return {
      id,
      name: PROVIDER_DISPLAY_NAMES[id],
      tier: "cli",
      available: Boolean(bin),
      detail: bin ? "Installed locally ($0 extra API)" : "CLI not found on PATH",
      defaultModel: config.cliModels[id]?.trim() || defaultModelForProvider(id, config.speedProfile),
      binaryPath: bin,
    };
  });

  const apiOptions: WorkerProviderOption[] = DIRECT_API_PROVIDER_IDS.map((id) => {
    const ready = isDirectProviderReady(id, config);
    const detail =
      id === "gemini_api"
        ? ready
          ? "Direct Gemini API ready (~4-7s)"
          : "Add Gemini API key to enable"
        : id === "anthropic_api"
          ? ready
            ? "Direct Anthropic API ready (~5-9s)"
            : "Add Anthropic API key to enable"
          : ready
            ? isLocalOpenAiEndpoint(config.directApi.openaiBaseUrl)
              ? "Local endpoint ready (no key needed)"
              : "Direct OpenAI-compatible API ready (~4-8s)"
            : "Add base URL & API key (or local Ollama URL)";
    const model =
      id === "gemini_api"
        ? config.directApi.geminiModel?.trim() || defaultModelForProvider(id, config.speedProfile)
        : id === "anthropic_api"
          ? config.directApi.anthropicModel?.trim() || defaultModelForProvider(id, config.speedProfile)
          : config.directApi.openaiModel?.trim() || defaultModelForProvider(id, config.speedProfile);
    return {
      id,
      name: PROVIDER_DISPLAY_NAMES[id],
      tier: "api",
      available: ready,
      detail,
      defaultModel: model,
    };
  });

  return [...cliOptions, ...apiOptions];
}

export function resolveProviderChain(
  config: AiWorkerStoredConfig,
  detectedCliPaths: Partial<Record<CliProviderName, string>>
): AiProviderId[] {
  if (!config.enabled || config.mode === "mcp_only") return [];

  const isAvailable = (id: AiProviderId): boolean =>
    isCliProvider(id)
      ? Boolean(detectedCliPaths[id])
      : isDirectProviderReady(id, config);

  if (config.mode !== "auto") {
    const ordered: AiProviderId[] = [];
    if (isAvailable(config.mode)) ordered.push(config.mode);
    for (const id of config.fallbackOrder) {
      if (id !== config.mode && isAvailable(id)) ordered.push(id);
    }
    return ordered;
  }

  return config.fallbackOrder.filter(isAvailable);
}

export function resolveModelForProvider(
  providerId: AiProviderId,
  config: AiWorkerStoredConfig
): string {
  if (isCliProvider(providerId)) {
    const override = config.cliModels[providerId]?.trim();
    if (override) return override;
    return defaultModelForProvider(providerId, config.speedProfile);
  }
  if (providerId === "gemini_api") {
    return (
      config.directApi.geminiModel?.trim() ||
      defaultModelForProvider("gemini_api", config.speedProfile)
    );
  }
  if (providerId === "anthropic_api") {
    return (
      config.directApi.anthropicModel?.trim() ||
      defaultModelForProvider("anthropic_api", config.speedProfile)
    );
  }
  return (
    config.directApi.openaiModel?.trim() ||
    defaultModelForProvider("openai_compatible", config.speedProfile)
  );
}

function encodeImageBase64(filePath: string): string {
  return fs.readFileSync(filePath).toString("base64");
}

export async function runDirectGeminiApi(params: {
  apiKey: string;
  model: string;
  promptText: string;
  imageFiles: DirectImageInput[];
  speedProfile: WorkerSpeedProfile;
  signal?: AbortSignal;
  fetchImpl?: typeof fetch;
}): Promise<string> {
  const fetchFn = params.fetchImpl ?? fetch;
  const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(
    params.model
  )}:generateContent?key=${encodeURIComponent(params.apiKey)}`;

  const parts: Array<Record<string, unknown>> = params.imageFiles.map((img) => ({
    inline_data: {
      mime_type: img.mimeType,
      data: encodeImageBase64(img.path),
    },
  }));
  parts.push({ text: params.promptText });

  const thinkingBudget =
    params.speedProfile === "fast" ? 0 : params.speedProfile === "balanced" ? 1024 : 4096;

  const res = await fetchFn(endpoint, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    signal: params.signal,
    body: JSON.stringify({
      contents: [{ role: "user", parts }],
      generationConfig: {
        responseMimeType: "application/json",
        temperature: 0.4,
        thinkingConfig: { thinkingBudget },
      },
    }),
  });

  if (!res.ok) {
    const errText = await res.text().catch(() => "");
    throw new Error(`Gemini API HTTP ${res.status}: ${errText.slice(0, 260)}`);
  }

  const data = (await res.json()) as {
    candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }>;
  };
  const text = data.candidates?.[0]?.content?.parts?.map((p) => p.text ?? "").join("") ?? "";
  if (!text.trim()) throw new Error("Gemini API returned empty response.");
  return text;
}

export async function runDirectOpenAiCompatibleApi(params: {
  baseUrl: string;
  apiKey?: string;
  model: string;
  promptText: string;
  imageFiles: DirectImageInput[];
  signal?: AbortSignal;
  fetchImpl?: typeof fetch;
}): Promise<string> {
  const fetchFn = params.fetchImpl ?? fetch;
  const endpoint = `${params.baseUrl.replace(/\/+$/, "")}/chat/completions`;
  const headers: Record<string, string> = { "Content-Type": "application/json" };
  if (params.apiKey?.trim()) {
    headers.Authorization = `Bearer ${params.apiKey.trim()}`;
  }

  const content: Array<Record<string, unknown>> = [
    { type: "text", text: params.promptText },
    ...params.imageFiles.map((img) => ({
      type: "image_url",
      image_url: {
        url: `data:${img.mimeType};base64,${encodeImageBase64(img.path)}`,
      },
    })),
  ];

  const makeBody = (includeResponseFormat: boolean) =>
    JSON.stringify({
      model: params.model,
      temperature: 0.4,
      ...(includeResponseFormat ? { response_format: { type: "json_object" } } : {}),
      messages: [{ role: "user", content }],
    });

  let res = await fetchFn(endpoint, {
    method: "POST",
    headers,
    signal: params.signal,
    body: makeBody(true),
  });

  if (res.status === 400) {
    const firstErr = await res.text().catch(() => "");
    if (/response_format|json_object/i.test(firstErr)) {
      res = await fetchFn(endpoint, {
        method: "POST",
        headers,
        signal: params.signal,
        body: makeBody(false),
      });
    } else {
      throw new Error(`OpenAI-compatible API HTTP 400: ${firstErr.slice(0, 260)}`);
    }
  }

  if (!res.ok) {
    const errText = await res.text().catch(() => "");
    throw new Error(`OpenAI-compatible API HTTP ${res.status}: ${errText.slice(0, 260)}`);
  }

  const data = (await res.json()) as {
    choices?: Array<{ message?: { content?: string | Array<{ text?: string }> } }>;
  };
  const msgContent = data.choices?.[0]?.message?.content;
  const text = Array.isArray(msgContent)
    ? msgContent.map((c) => c.text ?? "").join("")
    : typeof msgContent === "string"
      ? msgContent
      : "";
  if (!text.trim()) throw new Error("OpenAI-compatible API returned empty response.");
  return text;
}

export async function runDirectAnthropicApi(params: {
  apiKey: string;
  model: string;
  promptText: string;
  imageFiles: DirectImageInput[];
  signal?: AbortSignal;
  fetchImpl?: typeof fetch;
}): Promise<string> {
  const fetchFn = params.fetchImpl ?? fetch;
  const content: Array<Record<string, unknown>> = [
    ...params.imageFiles.map((img) => ({
      type: "image",
      source: {
        type: "base64",
        media_type: img.mimeType,
        data: encodeImageBase64(img.path),
      },
    })),
    { type: "text", text: params.promptText },
  ];

  const res = await fetchFn("https://api.anthropic.com/v1/messages", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "x-api-key": params.apiKey,
      "anthropic-version": "2023-06-01",
    },
    signal: params.signal,
    body: JSON.stringify({
      model: params.model,
      max_tokens: 8192,
      temperature: 0.4,
      messages: [{ role: "user", content }],
    }),
  });

  if (!res.ok) {
    const errText = await res.text().catch(() => "");
    throw new Error(`Anthropic API HTTP ${res.status}: ${errText.slice(0, 260)}`);
  }

  const data = (await res.json()) as {
    content?: Array<{ type?: string; text?: string }>;
  };
  const text = (data.content ?? [])
    .filter((b) => b.type === "text" || typeof b.text === "string")
    .map((b) => b.text ?? "")
    .join("");
  if (!text.trim()) throw new Error("Anthropic API returned empty response.");
  return text;
}

export async function runDirectProvider(params: {
  providerId: DirectApiProviderId;
  config: AiWorkerStoredConfig;
  promptText: string;
  imageFiles: DirectImageInput[];
  signal?: AbortSignal;
  fetchImpl?: typeof fetch;
}): Promise<{ stdout: string; model: string }> {
  const model = resolveModelForProvider(params.providerId, params.config);
  if (params.providerId === "gemini_api") {
    const apiKey = params.config.directApi.geminiApiKey?.trim();
    if (!apiKey) throw new Error("Gemini API key is missing.");
    const stdout = await runDirectGeminiApi({
      apiKey,
      model,
      promptText: params.promptText,
      imageFiles: params.imageFiles,
      speedProfile: params.config.speedProfile,
      signal: params.signal,
      fetchImpl: params.fetchImpl,
    });
    return { stdout, model };
  }
  if (params.providerId === "anthropic_api") {
    const apiKey = params.config.directApi.anthropicApiKey?.trim();
    if (!apiKey) throw new Error("Anthropic API key is missing.");
    const stdout = await runDirectAnthropicApi({
      apiKey,
      model,
      promptText: params.promptText,
      imageFiles: params.imageFiles,
      signal: params.signal,
      fetchImpl: params.fetchImpl,
    });
    return { stdout, model };
  }
  const baseUrl = params.config.directApi.openaiBaseUrl?.trim();
  if (!baseUrl) throw new Error("OpenAI-compatible base URL is missing.");
  const stdout = await runDirectOpenAiCompatibleApi({
    baseUrl,
    apiKey: params.config.directApi.openaiApiKey?.trim(),
    model,
    promptText: params.promptText,
    imageFiles: params.imageFiles,
    signal: params.signal,
    fetchImpl: params.fetchImpl,
  });
  return { stdout, model };
}

export async function testProviderConnection(
  providerId: AiProviderId,
  config: AiWorkerStoredConfig,
  detectedCliPaths: Partial<Record<CliProviderName, string>>,
  fetchImpl?: typeof fetch
): Promise<WorkerTestResult> {
  const t0 = Date.now();
  const fetchFn = fetchImpl ?? fetch;

  if (isCliProvider(providerId)) {
    const bin = detectedCliPaths[providerId];
    if (!bin) {
      return {
        ok: false,
        providerId,
        latencyMs: Date.now() - t0,
        message: `${PROVIDER_DISPLAY_NAMES[providerId]} is not installed on PATH.`,
      };
    }
    return new Promise((resolve) => {
      execFile(
        bin,
        ["--version"],
        { timeout: 4000, windowsHide: true },
        (err, stdout) => {
          const latencyMs = Date.now() - t0;
          if (err && !stdout.trim()) {
            resolve({
              ok: true,
              providerId,
              latencyMs,
              message: `Found binary at ${bin}`,
            });
            return;
          }
          resolve({
            ok: true,
            providerId,
            latencyMs,
            message: `${PROVIDER_DISPLAY_NAMES[providerId]} ready (${stdout.trim().split("\n")[0]?.slice(0, 60) || bin})`,
          });
        }
      );
    });
  }

  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 6000);
    try {
      if (providerId === "openai_compatible") {
        const baseUrl = config.directApi.openaiBaseUrl?.trim();
        if (!baseUrl) throw new Error("Base URL is empty.");
        const headers: Record<string, string> = {};
        if (config.directApi.openaiApiKey?.trim()) {
          headers.Authorization = `Bearer ${config.directApi.openaiApiKey.trim()}`;
        }
        const res = await fetchFn(`${baseUrl.replace(/\/+$/, "")}/models`, {
          headers,
          signal: controller.signal,
        });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        return {
          ok: true,
          providerId,
          latencyMs: Date.now() - t0,
          message: `Connected to ${baseUrl} (${Date.now() - t0}ms)`,
        };
      }
      if (providerId === "gemini_api") {
        const apiKey = config.directApi.geminiApiKey?.trim();
        if (!apiKey) throw new Error("Gemini API key is missing.");
        const model = resolveModelForProvider("gemini_api", config);
        const res = await fetchFn(
          `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(
            model
          )}?key=${encodeURIComponent(apiKey)}`,
          { signal: controller.signal }
        );
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        return {
          ok: true,
          providerId,
          latencyMs: Date.now() - t0,
          message: `Gemini API verified (${model}) in ${Date.now() - t0}ms`,
        };
      }
      // anthropic_api
      const apiKey = config.directApi.anthropicApiKey?.trim();
      if (!apiKey) throw new Error("Anthropic API key is missing.");
      const res = await fetchFn("https://api.anthropic.com/v1/models", {
        headers: {
          "x-api-key": apiKey,
          "anthropic-version": "2023-06-01",
        },
        signal: controller.signal,
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      return {
        ok: true,
        providerId,
        latencyMs: Date.now() - t0,
        message: `Anthropic API verified in ${Date.now() - t0}ms`,
      };
    } finally {
      clearTimeout(timer);
    }
  } catch (err) {
    return {
      ok: false,
      providerId,
      latencyMs: Date.now() - t0,
      message: err instanceof Error ? err.message : String(err),
    };
  }
}
