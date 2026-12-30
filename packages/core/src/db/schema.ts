import crypto from "node:crypto";
import type { DatabaseSync } from "node:sqlite";

export const SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS settings (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS shops (
  id TEXT PRIMARY KEY,
  shop_name TEXT NOT NULL,
  tagline TEXT NOT NULL DEFAULT '',
  niche TEXT NOT NULL DEFAULT '',
  voice TEXT NOT NULL DEFAULT '',
  brand_profile TEXT NOT NULL DEFAULT '',
  seo_rules TEXT NOT NULL DEFAULT '',
  formatting_rules TEXT NOT NULL DEFAULT '',
  description_structure TEXT NOT NULL DEFAULT '',
  banned_language TEXT NOT NULL DEFAULT '',
  policy_footer TEXT NOT NULL DEFAULT '',
  require_policy_footer INTEGER NOT NULL DEFAULT 0,
  google_sheets_webhook_url TEXT NOT NULL DEFAULT '',
  scene_design_theme TEXT NOT NULL DEFAULT '',
  scene_slots_json TEXT NOT NULL DEFAULT '[]',
  pricing_markup_multiplier REAL,
  pricing_rounding TEXT NOT NULL DEFAULT 'none',
  next_item_number INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS products (
  id TEXT PRIMARY KEY,
  shop_id TEXT NOT NULL REFERENCES shops(id) ON DELETE CASCADE,
  item_number INTEGER NOT NULL,
  source_kind TEXT NOT NULL DEFAULT 'manual',
  source_url TEXT NOT NULL DEFAULT '',
  source_key TEXT,
  title TEXT NOT NULL DEFAULT '',
  description_text TEXT NOT NULL DEFAULT '',
  notes TEXT NOT NULL DEFAULT '',
  aliexpress_price TEXT,
  quotation_price TEXT,
  custom_listing_price TEXT,
  status TEXT NOT NULL DEFAULT 'draft',
  trashed_at TEXT,
  reference_image_id TEXT,
  sizing_image_ids_json TEXT NOT NULL DEFAULT '[]',
  edited_photos_ready INTEGER NOT NULL DEFAULT 0,
  origin_product_id TEXT,
  last_synced_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE(shop_id, item_number)
);

CREATE TABLE IF NOT EXISTS product_images (
  id TEXT PRIMARY KEY,
  product_id TEXT NOT NULL REFERENCES products(id) ON DELETE CASCADE,
  role TEXT NOT NULL DEFAULT 'main',
  sort_index INTEGER NOT NULL DEFAULT 0,
  local_path TEXT,
  remote_url TEXT,
  variation_name TEXT,
  width INTEGER,
  height INTEGER,
  bytes INTEGER,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS listing_drafts (
  id TEXT PRIMARY KEY,
  product_id TEXT NOT NULL REFERENCES products(id) ON DELETE CASCADE,
  version INTEGER NOT NULL,
  title TEXT NOT NULL,
  description TEXT NOT NULL,
  tags_json TEXT NOT NULL DEFAULT '[]',
  category TEXT NOT NULL DEFAULT '',
  review_status TEXT NOT NULL DEFAULT 'needs_review',
  quality_score INTEGER NOT NULL DEFAULT 0,
  quality_report_json TEXT NOT NULL DEFAULT '{}',
  evidence_json TEXT NOT NULL DEFAULT '[]',
  created_by TEXT NOT NULL DEFAULT 'agent',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS scene_variants (
  id TEXT PRIMARY KEY,
  product_id TEXT NOT NULL REFERENCES products(id) ON DELETE CASCADE,
  preset_key TEXT,
  provider TEXT NOT NULL DEFAULT 'agent',
  prompt TEXT NOT NULL DEFAULT '',
  local_path TEXT NOT NULL,
  approved INTEGER NOT NULL DEFAULT 1,
  position INTEGER,
  alt_text TEXT,
  width INTEGER,
  height INTEGER,
  bytes INTEGER,
  forensics_json TEXT,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS scene_prompt_packs (
  id TEXT PRIMARY KEY,
  product_id TEXT NOT NULL UNIQUE REFERENCES products(id) ON DELETE CASCADE,
  mode TEXT NOT NULL DEFAULT 'manual_i2i',
  flow_reference_image_id TEXT,
  prompts_json TEXT NOT NULL DEFAULT '{}',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS agent_tasks (
  id TEXT PRIMARY KEY,
  shop_id TEXT NOT NULL REFERENCES shops(id) ON DELETE CASCADE,
  product_id TEXT REFERENCES products(id) ON DELETE CASCADE,
  kind TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'queued',
  progress_percent INTEGER NOT NULL DEFAULT 0,
  progress_message TEXT NOT NULL DEFAULT '',
  payload_json TEXT NOT NULL DEFAULT '{}',
  result_json TEXT,
  error_message TEXT,
  stage_log_json TEXT NOT NULL DEFAULT '[]',
  created_at TEXT NOT NULL,
  started_at TEXT,
  completed_at TEXT
);

CREATE INDEX IF NOT EXISTS idx_products_shop_status ON products(shop_id, status, trashed_at);
CREATE INDEX IF NOT EXISTS idx_products_source_key ON products(source_key);
CREATE INDEX IF NOT EXISTS idx_product_images_product ON product_images(product_id, sort_index);
CREATE INDEX IF NOT EXISTS idx_listing_drafts_product ON listing_drafts(product_id, version DESC);
CREATE INDEX IF NOT EXISTS idx_scene_variants_product ON scene_variants(product_id, position, created_at);
CREATE INDEX IF NOT EXISTS idx_agent_tasks_status ON agent_tasks(status, created_at);
CREATE INDEX IF NOT EXISTS idx_agent_tasks_product ON agent_tasks(product_id, created_at DESC);
`;

function ensureColumns(db: DatabaseSync): void {
  const migrations: Array<{ table: string; column: string; ddl: string }> = [
    { table: "shops", column: "tagline", ddl: "TEXT NOT NULL DEFAULT ''" },
    { table: "shops", column: "require_policy_footer", ddl: "INTEGER NOT NULL DEFAULT 0" },
    { table: "shops", column: "google_sheets_webhook_url", ddl: "TEXT NOT NULL DEFAULT ''" },
    { table: "shops", column: "next_item_number", ddl: "INTEGER NOT NULL DEFAULT 1" },
    { table: "products", column: "last_synced_at", ddl: "TEXT" },
    { table: "listing_drafts", column: "evidence_json", ddl: "TEXT NOT NULL DEFAULT '[]'" },
    { table: "agent_tasks", column: "stage_log_json", ddl: "TEXT NOT NULL DEFAULT '[]'" },
  ];

  const cache = new Map<string, Set<string>>();
  for (const m of migrations) {
    let cols = cache.get(m.table);
    if (!cols) {
      const info = db
        .prepare(`PRAGMA table_info(${m.table})`)
        .all() as Array<{ name: string }>;
      cols = new Set(info.map((c) => c.name));
      cache.set(m.table, cols);
    }
    if (!cols.has(m.column)) {
      db.exec(`ALTER TABLE ${m.table} ADD COLUMN ${m.column} ${m.ddl}`);
      cols.add(m.column);
    }
  }
}

export function initializeSchema(db: DatabaseSync): void {
  db.exec(SCHEMA_SQL);
  ensureColumns(db);

  const insertSetting = db.prepare(
    "INSERT OR IGNORE INTO settings (key, value) VALUES (?, ?)"
  );
  insertSetting.run("setup_completed", "false");
  insertSetting.run(
    "local_pairing_token",
    crypto.randomBytes(24).toString("hex")
  );
}

export function safeJsonParse<T>(raw: string | null | undefined, fallback: T): T {
  if (!raw || typeof raw !== "string") return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

export function nowIso(): string {
  return new Date().toISOString();
}

export function newId(prefix?: string): string {
  const id = crypto.randomUUID();
  return prefix ? `${prefix}_${id}` : id;
}

export interface ShopRow {
  id: string;
  shop_name: string;
  tagline: string;
  niche: string;
  voice: string;
  brand_profile: string;
  seo_rules: string;
  formatting_rules: string;
  description_structure: string;
  banned_language: string;
  policy_footer: string;
  require_policy_footer: number;
  google_sheets_webhook_url: string;
  scene_design_theme: string;
  scene_slots_json: string;
  pricing_markup_multiplier: number | null;
  pricing_rounding: string;
  next_item_number: number;
  created_at: string;
  updated_at: string;
}

export interface ProductRow {
  id: string;
  shop_id: string;
  item_number: number;
  source_kind: string;
  source_url: string;
  source_key: string | null;
  title: string;
  description_text: string;
  notes: string;
  aliexpress_price: string | null;
  quotation_price: string | null;
  custom_listing_price: string | null;
  status: string;
  trashed_at: string | null;
  reference_image_id: string | null;
  sizing_image_ids_json: string;
  edited_photos_ready: number;
  origin_product_id: string | null;
  last_synced_at: string | null;
  created_at: string;
  updated_at: string;
}

export interface ProductImageRow {
  id: string;
  product_id: string;
  role: string;
  sort_index: number;
  local_path: string | null;
  remote_url: string | null;
  variation_name: string | null;
  width: number | null;
  height: number | null;
  bytes: number | null;
  created_at: string;
}

export interface ListingDraftRow {
  id: string;
  product_id: string;
  version: number;
  title: string;
  description: string;
  tags_json: string;
  category: string;
  review_status: string;
  quality_score: number;
  quality_report_json: string;
  evidence_json: string;
  created_by: string;
  created_at: string;
  updated_at: string;
}

export interface SceneVariantRow {
  id: string;
  product_id: string;
  preset_key: string | null;
  provider: string;
  prompt: string;
  local_path: string;
  approved: number;
  position: number | null;
  alt_text: string | null;
  width: number | null;
  height: number | null;
  bytes: number | null;
  forensics_json: string | null;
  created_at: string;
}

export interface ScenePromptPackRow {
  id: string;
  product_id: string;
  mode: string;
  flow_reference_image_id: string | null;
  prompts_json: string;
  created_at: string;
  updated_at: string;
}

export interface AgentTaskRow {
  id: string;
  shop_id: string;
  product_id: string | null;
  kind: string;
  status: string;
  progress_percent: number;
  progress_message: string;
  payload_json: string;
  result_json: string | null;
  error_message: string | null;
  stage_log_json: string;
  created_at: string;
  started_at: string | null;
  completed_at: string | null;
}
