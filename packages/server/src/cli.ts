#!/usr/bin/env node
import { resolveDataDir } from "@open-etsy-studio/core";
import { openBrowser } from "./launcher.js";
import { startStudioServer } from "./index.js";

interface CliArgs {
  port: number;
  host: string;
  dataDir: string;
  open: boolean;
  help: boolean;
}

function printHelp(): void {
  console.log(`Open Etsy Studio — Local Server

Usage:
  open-etsy-studio [options]

Options:
  --port <number>     Port to listen on (default: 4321, falls back if busy; 0 = random)
  --host <address>    Host interface to bind (default: 127.0.0.1)
  --data-dir <path>   Local SQLite + assets directory (default: $OPEN_ETSY_STUDIO_DATA_DIR or ./data)
  --no-open           Do not open the browser automatically
  -h, --help          Show this help message
`);
}

function parseArgs(argv: readonly string[]): CliArgs {
  const args: CliArgs = {
    port: 4321,
    host: "127.0.0.1",
    dataDir: resolveDataDir(),
    open: true,
    help: false,
  };

  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i]!;
    if (token === "-h" || token === "--help") {
      args.help = true;
    } else if (token === "--no-open") {
      args.open = false;
    } else if (token === "--port" && argv[i + 1] !== undefined) {
      const parsed = Number(argv[i + 1]);
      if (!Number.isInteger(parsed) || parsed < 0 || parsed > 65535) {
        throw new Error(`Invalid --port value: ${argv[i + 1]}`);
      }
      args.port = parsed;
      i += 1;
    } else if (token.startsWith("--port=")) {
      const raw = token.slice("--port=".length);
      const parsed = Number(raw);
      if (!Number.isInteger(parsed) || parsed < 0 || parsed > 65535) {
        throw new Error(`Invalid --port value: ${raw}`);
      }
      args.port = parsed;
    } else if (token === "--host" && argv[i + 1] !== undefined) {
      args.host = argv[i + 1]!;
      i += 1;
    } else if (token.startsWith("--host=")) {
      args.host = token.slice("--host=".length);
    } else if (token === "--data-dir" && argv[i + 1] !== undefined) {
      args.dataDir = resolveDataDir(argv[i + 1]!);
      i += 1;
    } else if (token.startsWith("--data-dir=")) {
      args.dataDir = resolveDataDir(token.slice("--data-dir=".length));
    } else {
      throw new Error(`Unknown option: ${token}`);
    }
  }

  return args;
}

async function main(): Promise<void> {
  const args = parseArgs(process.argv.slice(2));
  if (args.help) {
    printHelp();
    return;
  }

  const handle = await startStudioServer({
    port: args.port,
    host: args.host,
    dataDir: args.dataDir,
  });

  console.log("");
  console.log("  Open Etsy Studio is running locally");
  console.log(`  URL:      ${handle.url}`);
  console.log(`  Data dir: ${handle.dataDir}`);
  console.log("  Press Ctrl+C to stop.");
  console.log("");

  let shuttingDown = false;
  const shutdown = async () => {
    if (shuttingDown) return;
    shuttingDown = true;
    await handle.close();
    process.exit(0);
  };

  process.once("SIGINT", () => void shutdown());
  process.once("SIGTERM", () => void shutdown());

  if (args.open) {
    await openBrowser(handle.url);
  }
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : String(err));
  process.exit(1);
});
