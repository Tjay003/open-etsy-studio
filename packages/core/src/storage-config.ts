import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { ValidationError } from "./errors.js";

export interface StudioStorageConfig {
  dataDir?: string | null;
  exportDir?: string | null;
}

export type DataDirSource = "flag" | "env" | "config" | "default";

export interface StorageFolderInspection {
  path: string;
  exists: boolean;
  isDirectory: boolean;
  writable: boolean;
  hasStudioDb: boolean;
  hasAssetsDir: boolean;
  assetFileCount: number;
  error?: string;
}

/** Returns the path to the persistent machine-level Studio config file. */
export function getStudioConfigPath(): string {
  const override = process.env.OPEN_ETSY_STUDIO_CONFIG_PATH?.trim();
  if (override) return path.resolve(override);
  return path.join(os.homedir(), ".open-etsy-studio", "config.json");
}

/**
 * Resolves the repository root from this module's location so server, bridge,
 * CLI, and MCP always agree on the same default data directory instead of
 * depending on `process.cwd()`.
 */
export function getDefaultRepoRoot(): string {
  const here = path.dirname(fileURLToPath(import.meta.url));
  const candidate = path.resolve(here, "../../..");
  try {
    const pkgPath = path.join(candidate, "package.json");
    if (fs.existsSync(pkgPath)) {
      const parsed = JSON.parse(fs.readFileSync(pkgPath, "utf8")) as {
        name?: unknown;
      };
      if (parsed && parsed.name === "open-etsy-studio") {
        return candidate;
      }
    }
  } catch {
    // Fall back to home directory below.
  }
  return path.join(os.homedir(), ".open-etsy-studio");
}

/** Safely reads `~/.open-etsy-studio/config.json`. */
export function readStudioConfig(): StudioStorageConfig {
  const filePath = getStudioConfigPath();
  if (!fs.existsSync(filePath)) {
    return { dataDir: null, exportDir: null };
  }
  try {
    const raw = JSON.parse(fs.readFileSync(filePath, "utf8")) as Partial<StudioStorageConfig>;
    return {
      dataDir:
        typeof raw.dataDir === "string" && raw.dataDir.trim()
          ? path.resolve(raw.dataDir.trim())
          : null,
      exportDir:
        typeof raw.exportDir === "string" && raw.exportDir.trim()
          ? path.resolve(raw.exportDir.trim())
          : null,
    };
  } catch {
    return { dataDir: null, exportDir: null };
  }
}

/** Merges and persists `~/.open-etsy-studio/config.json`. */
export function writeStudioConfig(
  patch: Partial<StudioStorageConfig>
): StudioStorageConfig {
  const current = readStudioConfig();
  const next: StudioStorageConfig = {
    dataDir:
      patch.dataDir !== undefined
        ? patch.dataDir && patch.dataDir.trim()
          ? path.resolve(patch.dataDir.trim())
          : null
        : current.dataDir ?? null,
    exportDir:
      patch.exportDir !== undefined
        ? patch.exportDir && patch.exportDir.trim()
          ? path.resolve(patch.exportDir.trim())
          : null
        : current.exportDir ?? null,
  };
  const filePath = getStudioConfigPath();
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, JSON.stringify(next, null, 2), "utf8");
  return next;
}

/** Resolves the optional direct-to-disk export directory. */
export function resolveExportDir(override?: string | null): string | null {
  const rawOverride = override?.trim();
  if (rawOverride) return path.resolve(rawOverride);
  const envVal = process.env.OPEN_ETSY_STUDIO_EXPORT_DIR?.trim();
  if (envVal) return path.resolve(envVal);
  const cfgVal = readStudioConfig().exportDir?.trim();
  if (cfgVal) return path.resolve(cfgVal);
  return null;
}

/** Identifies where the active data directory came from. */
export function getDataDirSource(override?: string | null): DataDirSource {
  if (override?.trim()) return "flag";
  if (process.env.OPEN_ETSY_STUDIO_DATA_DIR?.trim()) return "env";
  if (readStudioConfig().dataDir?.trim()) return "config";
  return "default";
}

function isDirWritable(target: string): boolean {
  let probe = path.resolve(target);
  while (!fs.existsSync(probe)) {
    const parent = path.dirname(probe);
    if (parent === probe) return false;
    probe = parent;
  }
  try {
    const stat = fs.statSync(probe);
    if (!stat.isDirectory()) return false;
    fs.accessSync(probe, fs.constants.W_OK);
    const probeFile = path.join(probe, `.oes-write-probe-${process.pid}-${Date.now()}`);
    fs.writeFileSync(probeFile, "ok");
    fs.unlinkSync(probeFile);
    return true;
  } catch {
    return false;
  }
}

function countAssetFilesCapped(dir: string, cap = 5000): number {
  if (!fs.existsSync(dir)) return 0;
  let count = 0;
  const stack = [dir];
  while (stack.length > 0 && count < cap) {
    const current = stack.pop()!;
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(current, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      if (count >= cap) break;
      if (entry.isDirectory()) {
        stack.push(path.join(current, entry.name));
      } else if (entry.isFile()) {
        count += 1;
      }
    }
  }
  return count;
}

/** Inspects a candidate Studio data or export folder without modifying it. */
export function inspectStorageFolder(targetDir: string): StorageFolderInspection {
  if (!targetDir || !targetDir.trim()) {
    throw new ValidationError("Folder path is required");
  }
  const resolved = path.resolve(targetDir.trim());
  const exists = fs.existsSync(resolved);
  let isDirectory = false;
  if (exists) {
    try {
      isDirectory = fs.statSync(resolved).isDirectory();
    } catch {
      isDirectory = false;
    }
  }
  if (exists && !isDirectory) {
    return {
      path: resolved,
      exists: true,
      isDirectory: false,
      writable: false,
      hasStudioDb: false,
      hasAssetsDir: false,
      assetFileCount: 0,
      error: "Path exists but is not a directory.",
    };
  }

  const hasStudioDb = exists && fs.existsSync(path.join(resolved, "studio.db"));
  const assetsDir = path.join(resolved, "assets");
  const hasAssetsDir = exists && fs.existsSync(assetsDir);

  return {
    path: resolved,
    exists,
    isDirectory,
    writable: isDirWritable(resolved),
    hasStudioDb,
    hasAssetsDir,
    assetFileCount: hasAssetsDir ? countAssetFilesCapped(assetsDir) : 0,
  };
}

function isSameOrInside(parent: string, child: string): boolean {
  const normParent = path.resolve(parent).toLowerCase();
  const normChild = path.resolve(child).toLowerCase();
  return (
    normChild === normParent ||
    normChild.startsWith(normParent + path.sep.toLowerCase())
  );
}

export interface MigrateDataDirOptions {
  /** Allow overwriting an existing `studio.db` in the destination folder. */
  overwrite?: boolean;
  /** Keep source files intact so caller can verify DB open + commit config before deleting. */
  deferSourceDelete?: boolean;
}

/**
 * Deletes `studio.db` (plus WAL/SHM sidecars) and `assets/` from a migrated source folder.
 * Caller MUST verify the destination database opens and persist config before calling.
 */
export function removeMigratedDataDirSource(fromDir: string): boolean {
  const src = path.resolve(fromDir);
  const srcDb = path.join(src, "studio.db");
  const srcAssets = path.join(src, "assets");
  let removed = false;
  for (const suffix of ["", "-wal", "-shm"]) {
    const file = srcDb + suffix;
    if (fs.existsSync(file)) {
      fs.unlinkSync(file);
      removed = true;
    }
  }
  if (fs.existsSync(srcAssets)) {
    fs.rmSync(srcAssets, { recursive: true, force: true });
    removed = true;
  }
  return removed;
}

/**
 * Copies or moves `studio.db` and `assets/` from `fromDir` to `toDir`.
 * Caller MUST close any open SQLite handle on `fromDir` before calling.
 */
export function migrateDataDir(
  fromDir: string,
  toDir: string,
  mode: "copy" | "move",
  options: MigrateDataDirOptions = {}
): { copiedDb: boolean; copiedAssets: boolean; removedSource: boolean } {
  const src = path.resolve(fromDir);
  const dst = path.resolve(toDir);

  if (src.toLowerCase() === dst.toLowerCase()) {
    throw new ValidationError("Source and destination folders must be different");
  }
  if (isSameOrInside(src, dst)) {
    throw new ValidationError("Destination folder cannot be inside the current data folder");
  }
  if (mode === "move" && isSameOrInside(dst, src)) {
    throw new ValidationError("Cannot move data into a parent of the current data folder");
  }

  const srcDb = path.join(src, "studio.db");
  const dstDb = path.join(dst, "studio.db");
  if (fs.existsSync(srcDb) && fs.existsSync(dstDb) && !options.overwrite) {
    throw new ValidationError(
      "Destination folder already contains studio.db. Choose an empty folder or enable overwrite."
    );
  }

  fs.mkdirSync(dst, { recursive: true });

  let copiedDb = false;
  if (fs.existsSync(srcDb)) {
    for (const suffix of ["-wal", "-shm"]) {
      const stale = dstDb + suffix;
      if (fs.existsSync(stale)) {
        try {
          fs.unlinkSync(stale);
        } catch {
          // Best-effort cleanup of stale WAL/SHM files.
        }
      }
    }
    fs.copyFileSync(srcDb, dstDb);
    for (const suffix of ["-wal", "-shm"]) {
      if (fs.existsSync(srcDb + suffix)) {
        fs.copyFileSync(srcDb + suffix, dstDb + suffix);
      }
    }
    copiedDb = true;
  }

  const srcAssets = path.join(src, "assets");
  const dstAssets = path.join(dst, "assets");
  let copiedAssets = false;
  if (fs.existsSync(srcAssets)) {
    fs.cpSync(srcAssets, dstAssets, { recursive: true, force: true });
    copiedAssets = true;
  }

  let removedSource = false;
  if (mode === "move" && !options.deferSourceDelete) {
    removeMigratedDataDirSource(src);
    removedSource = true;
  }

  return { copiedDb, copiedAssets, removedSource };
}
