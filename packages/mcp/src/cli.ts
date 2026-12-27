#!/usr/bin/env node
import { closeStudioDb } from "@open-etsy-studio/core";
import { STUDIO_TOOLS, createToolContext, runStudioTool } from "./tools.js";

interface ParsedCliArgs {
  showHelp: boolean;
  command: string | null;
  jsonArgs: string | null;
  dataDir: string | null;
}

function parseCliArgs(argv: readonly string[]): ParsedCliArgs {
  let showHelp = false;
  let dataDir: string | null = null;
  const positional: string[] = [];

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--help" || arg === "-h") {
      showHelp = true;
      continue;
    }
    if (arg === "--data-dir") {
      const value = argv[i + 1];
      if (!value || value.startsWith("-")) {
        throw new Error("Missing value for --data-dir");
      }
      dataDir = value;
      i += 1;
      continue;
    }
    if (arg.startsWith("--data-dir=")) {
      const value = arg.slice("--data-dir=".length).trim();
      if (!value) {
        throw new Error("Missing value for --data-dir");
      }
      dataDir = value;
      continue;
    }
    positional.push(arg);
  }

  return {
    showHelp,
    command: positional[0] ?? null,
    jsonArgs: positional[1] ?? null,
    dataDir,
  };
}

function printUsage(): void {
  const toolNames = STUDIO_TOOLS.map((tool) => `  - ${tool.name}`).join("\n");
  process.stdout.write(
    [
      "Usage:",
      "  studio-cli <tool_name|list> [json_args] [--data-dir <path>]",
      "",
      "Options:",
      "  --data-dir <path>   Override Open Etsy Studio data directory",
      "  -h, --help          Show this help message",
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

  let args: unknown = {};
  if (parsed.jsonArgs !== null) {
    try {
      args = JSON.parse(parsed.jsonArgs);
    } catch (err) {
      throw new Error(
        `Invalid JSON arguments: ${err instanceof Error ? err.message : String(err)}`
      );
    }
    if (args === null || typeof args !== "object" || Array.isArray(args)) {
      throw new Error("json_args must be a JSON object");
    }
  }

  const ctx = createToolContext({ dataDir: parsed.dataDir });
  try {
    const result = await runStudioTool(parsed.command, args, ctx);
    process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
  } finally {
    closeStudioDb(ctx.db);
  }
}

main().catch((err) => {
  const message = err instanceof Error ? err.message : String(err);
  console.error(JSON.stringify({ error: message }, null, 2));
  process.exitCode = 1;
});
