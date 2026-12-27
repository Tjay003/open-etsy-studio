import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { resolveDataDir } from "../asset-store.js";
import { initializeSchema } from "./schema.js";

export type StudioDb = DatabaseSync;

export interface OpenStudioDbOptions {
  /** Override data directory (defaults to OPEN_ETSY_STUDIO_DATA_DIR or ./data). */
  dataDir?: string | null;
  /** Explicit SQLite file path (or `:memory:` for tests). Takes precedence over dataDir. */
  dbPath?: string | null;
}

const txDepthMap = new WeakMap<DatabaseSync, number>();

export function resolveDbPath(options: OpenStudioDbOptions = {}): string {
  if (options.dbPath) return options.dbPath;
  return path.join(resolveDataDir(options.dataDir), "studio.db");
}

/**
 * Opens (and idempotently initializes) the local SQLite database using Node 22's
 * built-in `node:sqlite` (`DatabaseSync`). No native compilation or Docker needed.
 */
export function openStudioDb(
  target?: string | OpenStudioDbOptions
): StudioDb {
  const options: OpenStudioDbOptions =
    typeof target === "string"
      ? target === ":memory:" || target.endsWith(".db") || target.endsWith(".sqlite")
        ? { dbPath: target }
        : { dataDir: target }
      : target ?? {};

  const dbPath = resolveDbPath(options);
  if (dbPath !== ":memory:") {
    fs.mkdirSync(path.dirname(dbPath), { recursive: true });
  }

  const db = new DatabaseSync(dbPath);
  if (dbPath !== ":memory:") {
    db.exec("PRAGMA journal_mode = WAL;");
  }
  db.exec("PRAGMA busy_timeout = 5000;");
  db.exec("PRAGMA foreign_keys = ON;");
  initializeSchema(db);
  return db;
}

/** Closes a StudioDb safely (no-op if already closed). */
export function closeStudioDb(db: StudioDb): void {
  try {
    db.close();
  } catch {
    // Already closed.
  }
}

/**
 * Executes `fn` inside a SQLite transaction (using SAVEPOINT when nested).
 */
export function withTransaction<T>(db: StudioDb, fn: () => T): T {
  const depth = txDepthMap.get(db) ?? 0;
  const savepoint = `oes_sp_${depth}`;
  if (depth === 0) {
    db.exec("BEGIN IMMEDIATE");
  } else {
    db.exec(`SAVEPOINT ${savepoint}`);
  }
  txDepthMap.set(db, depth + 1);
  try {
    const result = fn();
    txDepthMap.set(db, depth);
    if (depth === 0) {
      db.exec("COMMIT");
    } else {
      db.exec(`RELEASE SAVEPOINT ${savepoint}`);
    }
    return result;
  } catch (err) {
    txDepthMap.set(db, depth);
    try {
      if (depth === 0) {
        db.exec("ROLLBACK");
      } else {
        db.exec(`ROLLBACK TO SAVEPOINT ${savepoint}`);
        db.exec(`RELEASE SAVEPOINT ${savepoint}`);
      }
    } catch {
      // Ignore rollback error if connection already aborted.
    }
    throw err;
  }
}
