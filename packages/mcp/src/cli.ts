#!/usr/bin/env node
import { closeStudioDb } from "@open-etsy-studio/core";
import { STUDIO_TOOLS, createToolContext, runStudioTool } from "./tools.js";

interface ParsedCliArgs {
  showHelp: boolean;
  command: string | null;
  jsonArgs: string | null;
  dataDir: string | null;
  waitOptions: {
    agentName?: string;
    capabilities?: string[];
    version?: string;
    shopId?: string;
    kind?: string;
    timeoutSeconds?: number;
    autoClaim?: boolean;
  };
}

function requireFlagValue(
  argv: readonly string[],
  index: number,
  flag: string
): string {
  const value = argv[index + 1];
  if (!value || value.startsWith("-")) {
    throw new Error(`Missing value for ${flag}`);
  }
  return value;
}

function parseCapabilities(raw: string): string[] {
  return raw
    .split(",")
    .map((entry) => entry.trim())
    .filter(Boolean);
}

function parseTimeoutSeconds(raw: string): number {
  const num = Number(raw);
  if (!Number.isFinite(num) || num < 0.1 || num > 1800) {
    throw new Error(`Invalid --timeout value "${raw}" (expected 0.1 to 1800 seconds)`);
  }
  return num;
}

function parseCliArgs(argv: readonly string[]): ParsedCliArgs {
  let showHelp = false;
  let dataDir: string | null = null;
  const positional: string[] = [];
  const waitOptions: ParsedCliArgs["waitOptions"] = {};

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]!;
    if (arg === "--help" || arg === "-h") {
      showHelp = true;
      continue;
    }
    if (arg === "--data-dir") {
      dataDir = requireFlagValue(argv, i, "--data-dir");
      i += 1;
      continue;
    }
    if (arg.startsWith("--data-dir=")) {
      const value = arg.slice("--data-dir=".length).trim();
      if (!value) throw new Error("Missing value for --data-dir");
      dataDir = value;
      continue;
    }
    if (arg === "--agent") {
      waitOptions.agentName = requireFlagValue(argv, i, "--agent");
      i += 1;
      continue;
    }
    if (arg.startsWith("--agent=")) {
      const value = arg.slice("--agent=".length).trim();
      if (!value) throw new Error("Missing value for --agent");
      waitOptions.agentName = value;
      continue;
    }
    if (arg === "--capabilities") {
      waitOptions.capabilities = parseCapabilities(
        requireFlagValue(argv, i, "--capabilities")
      );
      i += 1;
      continue;
    }
    if (arg.startsWith("--capabilities=")) {
      waitOptions.capabilities = parseCapabilities(
        arg.slice("--capabilities=".length)
      );
      continue;
    }
    if (arg === "--version-label") {
      waitOptions.version = requireFlagValue(argv, i, "--version-label");
      i += 1;
      continue;
    }
    if (arg.startsWith("--version-label=")) {
      waitOptions.version = arg.slice("--version-label=".length).trim();
      continue;
    }
    if (arg === "--shop") {
      waitOptions.shopId = requireFlagValue(argv, i, "--shop");
      i += 1;
      continue;
    }
    if (arg.startsWith("--shop=")) {
      const value = arg.slice("--shop=".length).trim();
      if (!value) throw new Error("Missing value for --shop");
      waitOptions.shopId = value;
      continue;
    }
    if (arg === "--kind") {
      waitOptions.kind = requireFlagValue(argv, i, "--kind");
      i += 1;
      continue;
    }
    if (arg.startsWith("--kind=")) {
      const value = arg.slice("--kind=".length).trim();
      if (!value) throw new Error("Missing value for --kind");
      waitOptions.kind = value;
      continue;
    }
    if (arg === "--timeout") {
      waitOptions.timeoutSeconds = parseTimeoutSeconds(
        requireFlagValue(argv, i, "--timeout")
      );
      i += 1;
      continue;
    }
    if (arg.startsWith("--timeout=")) {
      waitOptions.timeoutSeconds = parseTimeoutSeconds(
        arg.slice("--timeout=".length).trim()
      );
      continue;
    }
    if (arg === "--no-claim") {
      waitOptions.autoClaim = false;
      continue;
    }
    if (arg.startsWith("-")) {
      throw new Error(`Unknown option: ${arg}`);
    }
    positional.push(arg);
  }

  return {
    showHelp,
    command: positional[0] ?? null,
    jsonArgs: positional[1] ?? null,
    dataDir,
    waitOptions,
  };
}

function printUsage(): void {
  const toolNames = STUDIO_TOOLS.map((tool) => `  - ${tool.name}`).join("\n");
  process.stdout.write(
    [
      "Usage:",
      "  studio-cli <tool_name|list> [json_args] [--data-dir <path>]",
      "  studio-cli wait [options]",
      "",
      "Wait Options:",
      "  --agent <name>           Agent display name (default: Live Agent)",
      "  --capabilities <a,b>     Comma-separated capabilities (e.g., vision,image_gen)",
      "  --shop <shopId>          Only wake for tasks in this shop",
      "  --kind <kind>            Only wake for tasks matching this kind",
      "  --timeout <seconds>      Max wait duration 0.1–1800s (default: 240)",
      "  --no-claim               Return queued task without claiming it",
      "",
      "General Options:",
      "  --data-dir <path>        Override Open Etsy Studio data directory",
      "  -h, --help               Show this help message",
      "",
      "Tools:",
      toolNames,
      "",
    ].join("\n")
  );
}

async function main(): Promise<void> {
  const parsed = parseCliArgs(process.argv.slice(2));

  if (parsed.showHelp || !parsed.command) {
    printUsage();
    process.exitCode = parsed.showHelp ? 0 : 1;
    return;
  }

  if (parsed.command === "list") {
    const listing = {
      tools: STUDIO_TOOLS.map((tool) => ({
        name: tool.name,
        description: tool.description,
        inputKeys: Object.keys(tool.inputSchema.shape),
      })),
    };
    process.stdout.write(`${JSON.stringify(listing, null, 2)}\n`);
    return;
  }

  let args: Record<string, unknown> = {};
  if (parsed.jsonArgs !== null) {
    let parsedJson: unknown;
    try {
      parsedJson = JSON.parse(parsed.jsonArgs);
    } catch (err) {
      throw new Error(
        `Invalid JSON arguments: ${err instanceof Error ? err.message : String(err)}`
      );
    }
    if (
      parsedJson === null ||
      typeof parsedJson !== "object" ||
      Array.isArray(parsedJson)
    ) {
      throw new Error("json_args must be a JSON object");
    }
    args = parsedJson as Record<string, unknown>;
  }

  const isWaitCommand =
    parsed.command === "wait" || parsed.command === "studio_tasks_wait";
  const toolName = parsed.command === "wait" ? "studio_tasks_wait" : parsed.command;

  if (parsed.command === "wait") {
    if (parsed.waitOptions.agentName !== undefined) {
      args.agentName = parsed.waitOptions.agentName;
    }
    if (parsed.waitOptions.capabilities !== undefined) {
      args.capabilities = parsed.waitOptions.capabilities;
    }
    if (parsed.waitOptions.version !== undefined) {
      args.version = parsed.waitOptions.version;
    }
    if (parsed.waitOptions.shopId !== undefined) {
      args.shopId = parsed.waitOptions.shopId;
    }
    if (parsed.waitOptions.kind !== undefined) {
      args.kind = parsed.waitOptions.kind;
    }
    if (parsed.waitOptions.timeoutSeconds !== undefined) {
      args.timeoutSeconds = parsed.waitOptions.timeoutSeconds;
    }
    if (parsed.waitOptions.autoClaim !== undefined) {
      args.autoClaim = parsed.waitOptions.autoClaim;
    }
  }

  const controller = new AbortController();
  const handleSignal = () => {
    controller.abort();
  };
  if (isWaitCommand) {
    process.once("SIGINT", handleSignal);
    process.once("SIGTERM", handleSignal);
  }

  const ctx = createToolContext({
    dataDir: parsed.dataDir,
    signal: isWaitCommand ? controller.signal : undefined,
  });
  try {
    const result = await runStudioTool(toolName, args, ctx);
    process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
  } finally {
    if (isWaitCommand) {
      process.removeListener("SIGINT", handleSignal);
      process.removeListener("SIGTERM", handleSignal);
    }
    closeStudioDb(ctx.db);
  }
}

main().catch((err) => {
  const message = err instanceof Error ? err.message : String(err);
  console.error(JSON.stringify({ error: message }, null, 2));
  process.exitCode = 1;
});
