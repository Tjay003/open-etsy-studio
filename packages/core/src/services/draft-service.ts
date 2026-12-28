import type { StudioDb } from "../db/client.js";
import { withTransaction } from "../db/client.js";
import {
  newId,
  nowIso,
  safeJsonParse,
  type ListingDraftRow,
  type ProductRow,
} from "../db/schema.js";
import {
  evaluateListingQuality,
  type ListingQualityReport,
} from "../copywriting/quality-eval.js";
import {
  evaluateSiblingOverlap,
  type SiblingOverlapCandidate,
  type SiblingOverlapWarning,
} from "../copywriting/sibling-overlap.js";
import {
  validateCopywritingDraft,
  type ListingEvidenceV1,
  type ListingValidationIssueV1,
  type ReviewStatus,
} from "../domain/etsy-rules.js";
import { resolveStatusAfterDraftApproval } from "../domain/listed-status.js";
import { NotFoundError, ValidationError } from "../errors.js";
import { requireShop } from "./shop-service.js";

export interface ListingDraft {
  id: string;
  product_id: string;
  version: number;
  title: string;
  description: string;
  tags: string[];
  category: string;
  review_status: ReviewStatus;
  quality_score: number;
  quality_report: ListingQualityReport | null;
  evidence: ListingEvidenceV1[];
  created_by: string;
  created_at: string;
  updated_at: string;
}

export interface SaveDraftInput {
  productId: string;
  title: string;
  description: string;
  tags: string[];
  category: string;
  evidence?: ListingEvidenceV1[];
  evidenceCount?: number;
  createdBy?: string;
  reviewStatus?: ReviewStatus;
}

export interface UpdateDraftInput {
  title?: string;
  description?: string;
  tags?: string[];
  category?: string;
  evidence?: ListingEvidenceV1[];
  evidenceCount?: number;
  reviewStatus?: ReviewStatus;
}

export interface DraftEvaluationResult {
  draft: ListingDraft;
  qualityReport: ListingQualityReport;
  validationIssues: ListingValidationIssueV1[];
  siblingOverlap: SiblingOverlapWarning | null;
}

function mapDraftRow(row: ListingDraftRow): ListingDraft {
  const tags = safeJsonParse<string[]>(row.tags_json, []);
  const report = safeJsonParse<ListingQualityReport | null>(
    row.quality_report_json,
    null
  );
  const evidence = safeJsonParse<ListingEvidenceV1[]>(
    row.evidence_json,
    []
  );
  return {
    id: row.id,
    product_id: row.product_id,
    version: row.version,
    title: row.title,
    description: row.description,
    tags: Array.isArray(tags) ? tags.map((t) => String(t)) : [],
    category: row.category,
    review_status: (row.review_status as ReviewStatus) || "needs_review",
    quality_score: row.quality_score,
    quality_report:
      report && typeof report.score === "number" && Array.isArray(report.checks)
        ? report
        : null,
    evidence: Array.isArray(evidence) ? evidence : [],
    created_by: row.created_by,
    created_at: row.created_at,
    updated_at: row.updated_at,
  };
}

function requireProductRow(db: StudioDb, productId: string): ProductRow {
  const row = db
    .prepare("SELECT * FROM products WHERE id = ?")
    .get(productId) as unknown as ProductRow | undefined;
  if (!row) throw new NotFoundError("Product");
  return row;
}

function countProductEvidence(db: StudioDb, productId: string): number {
  const row = db
    .prepare("SELECT COUNT(*) AS cnt FROM product_images WHERE product_id = ?")
    .get(productId) as { cnt: number };
  return row?.cnt ?? 0;
}

export function findSiblingOverlapCandidates(
  db: StudioDb,
  product: Pick<ProductRow, "id" | "shop_id" | "source_key" | "origin_product_id">
): SiblingOverlapCandidate[] {
  const rootOriginId = product.origin_product_id ?? product.id;

  const siblingProducts = db
    .prepare(
      `SELECT p.id, p.shop_id, s.shop_name
       FROM products p
       JOIN shops s ON s.id = p.shop_id
       WHERE p.shop_id != ?
         AND p.trashed_at IS NULL
         AND (
           (p.source_key IS NOT NULL AND p.source_key != '' AND p.source_key = ?)
           OR p.origin_product_id = ?
           OR p.id = ?
         )`
    )
    .all(
      product.shop_id,
      product.source_key ?? "",
      rootOriginId,
      rootOriginId
    ) as unknown as Array<{ id: string; shop_id: string; shop_name: string }>;

  const candidates: SiblingOverlapCandidate[] = [];
  for (const sib of siblingProducts) {
    const latest = db
      .prepare(
        `SELECT title, tags_json
         FROM listing_drafts
         WHERE product_id = ?
         ORDER BY (CASE WHEN review_status = 'approved' THEN 0 ELSE 1 END), version DESC
         LIMIT 1`
      )
      .get(sib.id) as { title: string; tags_json: string } | undefined;
    if (!latest) continue;
    candidates.push({
      shopProfileId: sib.shop_id,
      shopName: sib.shop_name,
      title: latest.title,
      tags: safeJsonParse<string[]>(latest.tags_json, []),
    });
  }
  return candidates;
}

function evaluateDraftPayload(
  db: StudioDb,
  product: ProductRow,
  payload: {
    title: string;
    description: string;
    tags: string[];
    category: string;
    evidenceCount?: number;
  }
) {
  const shop = requireShop(db, product.shop_id);
  const evidenceCount =
    payload.evidenceCount ?? countProductEvidence(db, product.id);
  const policyFooter = shop.policy_footer.trim();

  const qualityReport = evaluateListingQuality({
    title: payload.title,
    description: payload.description,
    tags: payload.tags,
    category: payload.category,
    evidenceCount,
    policyFooter,
    requirePolicyFooter: Boolean(shop.require_policy_footer) && policyFooter.length > 0,
  });

  const validationIssues = validateCopywritingDraft(
    {
      title: payload.title,
      description: payload.description,
      tags: payload.tags,
      category: payload.category,
    },
    { bannedLanguage: shop.banned_language }
  );

  const siblings = findSiblingOverlapCandidates(db, product);
  const siblingOverlap = evaluateSiblingOverlap(
    { title: payload.title, tags: payload.tags },
    siblings
  );

  return { qualityReport, validationIssues, siblingOverlap };
}

export function listDrafts(db: StudioDb, productId: string): ListingDraft[] {
  const rows = db
    .prepare(
      "SELECT * FROM listing_drafts WHERE product_id = ? ORDER BY version DESC"
    )
    .all(productId) as unknown as ListingDraftRow[];
  return rows.map(mapDraftRow);
}

export function getDraft(db: StudioDb, draftId: string): ListingDraft | null {
  const row = db
    .prepare("SELECT * FROM listing_drafts WHERE id = ?")
    .get(draftId) as unknown as ListingDraftRow | undefined;
  return row ? mapDraftRow(row) : null;
}

export function getLatestDraft(
  db: StudioDb,
  productId: string
): ListingDraft | null {
  const row = db
    .prepare(
      "SELECT * FROM listing_drafts WHERE product_id = ? ORDER BY version DESC LIMIT 1"
    )
    .get(productId) as unknown as ListingDraftRow | undefined;
  return row ? mapDraftRow(row) : null;
}

export function saveDraft(
  db: StudioDb,
  input: SaveDraftInput
): DraftEvaluationResult {
  const product = requireProductRow(db, input.productId);
  const title = input.title.trim();
  const description = input.description.trim();
  const category = input.category.trim();
  const tags = (input.tags ?? []).map((t) => String(t).trim()).filter(Boolean);

  if (!title) throw new ValidationError("Draft title is required");
  if (!description) throw new ValidationError("Draft description is required");

  const { qualityReport, validationIssues, siblingOverlap } =
    evaluateDraftPayload(db, product, {
      title,
      description,
      tags,
      category,
      evidenceCount: input.evidenceCount,
    });

  const now = nowIso();
  const id = newId("draft");

  return withTransaction(db, () => {
    const versionRow = db
      .prepare(
        "SELECT COALESCE(MAX(version), 0) AS max_version FROM listing_drafts WHERE product_id = ?"
      )
      .get(product.id) as { max_version: number };
    const nextVersion = (versionRow?.max_version ?? 0) + 1;
    const reviewStatus: ReviewStatus = input.reviewStatus ?? "needs_review";

    db.prepare(
      `INSERT INTO listing_drafts (
        id, product_id, version, title, description, tags_json, category,
        review_status, quality_score, quality_report_json, evidence_json,
        created_by, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(
      id,
      product.id,
      nextVersion,
      title,
      description,
      JSON.stringify(tags),
      category,
      reviewStatus,
      qualityReport.score,
      JSON.stringify(qualityReport),
      JSON.stringify(Array.isArray(input.evidence) ? input.evidence : []),
      input.createdBy?.trim() || "agent",
      now,
      now
    );

    db.prepare("UPDATE products SET updated_at = ? WHERE id = ?").run(
      now,
      product.id
    );

    const draft = getDraft(db, id)!;
    return { draft, qualityReport, validationIssues, siblingOverlap };
  });
}

export function updateDraft(
  db: StudioDb,
  draftId: string,
  patch: UpdateDraftInput
): DraftEvaluationResult {
  const existingRow = db
    .prepare("SELECT * FROM listing_drafts WHERE id = ?")
    .get(draftId) as unknown as ListingDraftRow | undefined;
  if (!existingRow) throw new NotFoundError("Draft");

  const product = requireProductRow(db, existingRow.product_id);
  const current = mapDraftRow(existingRow);

  const title = patch.title !== undefined ? patch.title.trim() : current.title;
  const description =
    patch.description !== undefined
      ? patch.description.trim()
      : current.description;
  const category =
    patch.category !== undefined ? patch.category.trim() : current.category;
  const tags =
    patch.tags !== undefined
      ? patch.tags.map((t) => String(t).trim()).filter(Boolean)
      : current.tags;
  const reviewStatus: ReviewStatus =
    patch.reviewStatus ?? current.review_status;

  if (!title) throw new ValidationError("Draft title cannot be empty");
  if (!description) {
    throw new ValidationError("Draft description cannot be empty");
  }

  const { qualityReport, validationIssues, siblingOverlap } =
    evaluateDraftPayload(db, product, {
      title,
      description,
      tags,
      category,
      evidenceCount: patch.evidenceCount,
    });

  const now = nowIso();
  const nextEvidence =
    patch.evidence !== undefined ? patch.evidence : current.evidence;
  db.prepare(
    `UPDATE listing_drafts SET
      title = ?,
      description = ?,
      tags_json = ?,
      category = ?,
      review_status = ?,
      quality_score = ?,
      quality_report_json = ?,
      evidence_json = ?,
      updated_at = ?
    WHERE id = ?`
  ).run(
    title,
    description,
    JSON.stringify(tags),
    category,
    reviewStatus,
    qualityReport.score,
    JSON.stringify(qualityReport),
    JSON.stringify(Array.isArray(nextEvidence) ? nextEvidence : []),
    now,
    draftId
  );

  db.prepare("UPDATE products SET updated_at = ? WHERE id = ?").run(
    now,
    product.id
  );

  return {
    draft: getDraft(db, draftId)!,
    qualityReport,
    validationIssues,
    siblingOverlap,
  };
}

export function approveDraft(
  db: StudioDb,
  draftId: string
): { draft: ListingDraft; productStatus: "published" | "approved" } {
  return withTransaction(db, () => {
    const existingRow = db
      .prepare("SELECT * FROM listing_drafts WHERE id = ?")
      .get(draftId) as unknown as ListingDraftRow | undefined;
    if (!existingRow) throw new NotFoundError("Draft");

    const product = requireProductRow(db, existingRow.product_id);
    const now = nowIso();

    db.prepare(
      `UPDATE listing_drafts
       SET review_status = CASE WHEN id = ? THEN 'approved' ELSE 'needs_review' END,
           updated_at = ?
       WHERE product_id = ? AND (id = ? OR review_status = 'approved')`
    ).run(draftId, now, product.id, draftId);

    const nextStatus = resolveStatusAfterDraftApproval(product.status);
    db.prepare(
      "UPDATE products SET status = ?, last_synced_at = NULL, updated_at = ? WHERE id = ?"
    ).run(nextStatus, now, product.id);

    return { draft: getDraft(db, draftId)!, productStatus: nextStatus };
  });
}
