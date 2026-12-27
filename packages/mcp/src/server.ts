#!/usr/bin/env node
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { closeStudioDb } from "@open-etsy-studio/core";
import { createToolContext, registerStudioTools } from "./tools.js";

function parseDataDirArg(argv: readonly string[]): string | null {
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--data-dir") {
      const value = argv[i + 1];
      if (!value || value.startsWith("-")) {
        throw new Error("Missing value for --data-dir");
      }
      return value;
    }
    if (arg.startsWith("--data-dir=")) {
      const value = arg.slice("--data-dir=".length).trim();
      if (!value) {
        throw new Error("Missing value for --data-dir");
      }
      return value;
    }
  }
  return null;
}

async function main(): Promise<void> {
  const dataDirOverride = parseDataDirArg(process.argv.slice(2));
  const ctx = createToolContext({ dataDir: dataDirOverride });

  const server = new McpServer({
    name: "open-etsy-studio",
    version: "0.1.0",
  });

  registerStudioTools(server, ctx);

  let shuttingDown = false;
  const shutdown = async () => {
    if (shuttingDown) return;
    shuttingDown = true;
    try {
      await server.close();
    } catch {
      // Ignore close errors during shutdown.
    }
    try {
      closeStudioDb(ctx.db);
    } catch {
      // Ignore DB close errors during shutdown.
    }
  };

  process.on("SIGINT", () => {
    void shutdown().finally(() => process.exit(0));
  });
  process.on("SIGTERM", () => {
    void shutdown().finally(() => process.exit(0));
  });

  const transport = new StdioServerTransport();
  await server.connect(transport);
  console.error(
    `[open-etsy-studio-mcp] ready (dataDir=${ctx.dataDir})`
  );
}

main().catch((err) => {
  console.error(
    "[open-etsy-studio-mcp] fatal:",
    err instanceof Error ? err.stack ?? err.message : String(err)
  );
  process.exit(1);
});
