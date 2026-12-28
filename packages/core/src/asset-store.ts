import fs from "node:fs";
import path from "node:path";
import { ValidationError } from "./errors.js";
import { getDefaultRepoRoot, readStudioConfig } from "./storage-config.js";

export interface ServerDiscoveryInfo {
  url: string;
  port: number;
  pid: number;
  token: string;
  startedAt: string;
}

export interface AssetStore {
  readonly dataDir: string;
  readonly assetsDir: string;
  resolvePath(relPath: string): string;
  writeAsset(relPath: string, data: Buffer | Uint8Array): string;
  readAsset(relPath: string): Buffer;
  deleteAsset(relPath: string): boolean;
  deletePrefix(relPrefix: string): number;
  copyAsset(fromRelPath: string, toRelPath: string): string;
  assetExists(relPath: string): boolean;
  statAsset(relPath: string): { size: number; mtimeMs: number } | null;
}

/**
 * Resolves the Studio data directory from:
 * 1. Explicit override (`--data-dir`)
 * 2. `OPEN_ETSY_STUDIO_DATA_DIR` environment variable
 * 3. Saved `dataDir` in `~/.open-etsy-studio/config.json`
 * 4. `<repoRoot>/data` (anchored to module path, never `process.cwd()`)
 */
export function resolveDataDir(override?: string | null): string {
  const rawOverride = override?.trim();
  if (rawOverride) return path.resolve(rawOverride);
  const envVal = process.env.OPEN_ETSY_STUDIO_DATA_DIR?.trim();
  if (envVal) return path.resolve(envVal);
  const cfgVal = readStudioConfig().dataDir?.trim();
  if (cfgVal) return path.resolve(cfgVal);
  return path.join(getDefaultRepoRoot(), "data");
}

/** Normalizes a relative asset key to forward slashes without leading `./` or `/`. */
export function normalizeRelativeAssetPath(relPath: string): string {
  if (typeof relPath !== "string" || !relPath.trim()) {
    throw new ValidationError("Asset path must be a non-empty string");
  }
  if (relPath.includes("\0")) {
    throw new ValidationError("Asset path must not contain null bytes");
  }
  if (
    relPath.startsWith("/") ||
    relPath.startsWith("\\") ||
    /^[a-zA-Z]:/.test(relPath)
  ) {
    throw new ValidationError("Asset path must be relative");
  }
  const normalized = path.posix.normalize(relPath.replace(/\\/g, "/"));
  if (
    normalized === "." ||
    normalized === ".." ||
    normalized.startsWith("../") ||
    normalized.includes("/../") ||
    path.isAbsolute(normalized)
  ) {
    throw new ValidationError("Asset path escapes the assets directory");
  }
  return normalized;
}

/** Public URL serving a stored asset via the local server's `/api/assets/*` route. */
export function assetPublicUrl(localPath: string): string {
  const normalized = normalizeRelativeAssetPath(localPath);
  return `/api/assets/${normalized.split("/").map(encodeURIComponent).join("/")}`;
}

/**
 * Resolves `relPath` strictly inside `rootDir`, rejecting path traversal,
 * absolute paths, Windows drive prefixes, null bytes, and escaping symlinks.
 */
export function resolveSafePath(rootDir: string, relPath: string): string {
  const normalized = normalizeRelativeAssetPath(relPath);
  const resolvedRoot = path.resolve(rootDir);
  const candidate = path.resolve(resolvedRoot, ...normalized.split("/"));

  if (candidate !== resolvedRoot && !candidate.startsWith(resolvedRoot + path.sep)) {
    throw new ValidationError("Asset path escapes the allowed directory");
  }
  if (candidate === resolvedRoot) {
    throw new ValidationError("Asset path must point to a file or subdirectory");
  }

  // Verify existing parent or target does not escape via symlinks.
  const realRoot = fs.existsSync(resolvedRoot)
    ? fs.realpathSync(resolvedRoot)
    : resolvedRoot;
  let probe = candidate;
  while (probe !== resolvedRoot) {
    if (fs.existsSync(probe)) {
      const realProbe = fs.realpathSync(probe);
      if (realProbe !== realRoot && !realProbe.startsWith(realRoot + path.sep)) {
        throw new ValidationError("Asset path resolves outside the allowed directory via symlink");
      }
      break;
    }
    const parent = path.dirname(probe);
    if (parent === probe) break;
    probe = parent;
  }

  return candidate;
}

/** Creates a local filesystem AssetStore scoped to `<dataDir>/assets/`. */
export function createAssetStore(dataDirOverride?: string | null): AssetStore {
  const dataDir = resolveDataDir(dataDirOverride);
  const assetsDir = path.join(dataDir, "assets");
  fs.mkdirSync(assetsDir, { recursive: true });

  function resolvePath(relPath: string): string {
    return resolveSafePath(assetsDir, relPath);
  }

  function writeAsset(relPath: string, data: Buffer | Uint8Array): string {
    const normalized = normalizeRelativeAssetPath(relPath);
    const fullPath = resolvePath(normalized);
    fs.mkdirSync(path.dirname(fullPath), { recursive: true });
    fs.writeFileSync(fullPath, data);
    return normalized;
  }

  function readAsset(relPath: string): Buffer {
    const fullPath = resolvePath(relPath);
    return fs.readFileSync(fullPath);
  }

  function deleteAsset(relPath: string): boolean {
    const fullPath = resolvePath(relPath);
    if (!fs.existsSync(fullPath)) return false;
    const stat = fs.lstatSync(fullPath);
    if (stat.isDirectory()) {
      fs.rmSync(fullPath, { recursive: true, force: true });
    } else {
      fs.unlinkSync(fullPath);
    }
    return true;
  }

  function countFilesRecursive(target: string): number {
    if (!fs.existsSync(target)) return 0;
    const stat = fs.lstatSync(target);
    if (!stat.isDirectory()) return 1;
    let total = 0;
    for (const entry of fs.readdirSync(target)) {
      total += countFilesRecursive(path.join(target, entry));
    }
    return total;
  }

  function deletePrefix(relPrefix: string): number {
    const normalized = normalizeRelativeAssetPath(relPrefix);
    const target = resolvePath(normalized);
    if (fs.existsSync(target)) {
      const removed = countFilesRecursive(target);
      fs.rmSync(target, { recursive: true, force: true });
      return removed;
    }

    // Handle string prefix matching sibling files (e.g. "shops/s1/products/p1/raw/img_")
    const parent = path.dirname(target);
    const base = path.basename(target);
    if (!fs.existsSync(parent)) return 0;
    let removed = 0;
    for (const entry of fs.readdirSync(parent)) {
      if (entry.startsWith(base)) {
        const entryPath = path.join(parent, entry);
        removed += countFilesRecursive(entryPath);
        fs.rmSync(entryPath, { recursive: true, force: true });
      }
    }
    return removed;
  }

  function copyAsset(fromRelPath: string, toRelPath: string): string {
    const src = resolvePath(fromRelPath);
    const normalizedDest = normalizeRelativeAssetPath(toRelPath);
    const dest = resolvePath(normalizedDest);
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.copyFileSync(src, dest);
    return normalizedDest;
  }

  function assetExists(relPath: string): boolean {
    try {
      const fullPath = resolvePath(relPath);
      return fs.existsSync(fullPath) && fs.statSync(fullPath).isFile();
    } catch {
      return false;
    }
  }

  function statAsset(relPath: string): { size: number; mtimeMs: number } | null {
    const fullPath = resolvePath(relPath);
    if (!fs.existsSync(fullPath)) return null;
    const stat = fs.statSync(fullPath);
    if (!stat.isFile()) return null;
    return { size: stat.size, mtimeMs: stat.mtimeMs };
  }

  return {
    dataDir,
    assetsDir,
    resolvePath,
    writeAsset,
    readAsset,
    deleteAsset,
    deletePrefix,
    copyAsset,
    assetExists,
    statAsset,
  };
}

export function getServerDiscoveryPath(dataDirOverride?: string | null): string {
  return path.join(resolveDataDir(dataDirOverride), "server.json");
}

export function readServerDiscovery(
  dataDirOverride?: string | null
): ServerDiscoveryInfo | null {
  const filePath = getServerDiscoveryPath(dataDirOverride);
  if (!fs.existsSync(filePath)) return null;
  try {
    const parsed = JSON.parse(fs.readFileSync(filePath, "utf8")) as Partial<ServerDiscoveryInfo>;
    if (
      typeof parsed.url !== "string" ||
      typeof parsed.port !== "number" ||
      typeof parsed.pid !== "number" ||
      typeof parsed.token !== "string" ||
      typeof parsed.startedAt !== "string"
    ) {
      return null;
    }
    return parsed as ServerDiscoveryInfo;
  } catch {
    return null;
  }
}

export function writeServerDiscovery(
  info: ServerDiscoveryInfo,
  dataDirOverride?: string | null
): string {
  const dataDir = resolveDataDir(dataDirOverride);
  fs.mkdirSync(dataDir, { recursive: true });
  const filePath = path.join(dataDir, "server.json");
  fs.writeFileSync(filePath, JSON.stringify(info, null, 2), { mode: 0o600 });
  return filePath;
}

export function removeServerDiscovery(dataDirOverride?: string | null): void {
  const filePath = getServerDiscoveryPath(dataDirOverride);
  try {
    if (fs.existsSync(filePath)) fs.unlinkSync(filePath);
  } catch {
    // Best-effort cleanup on shutdown.
  }
}
