import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Link, useNavigate, useParams } from "react-router-dom";
import {
  AlertCircle,
  AlertTriangle,
  ArrowLeft,
  Bot,
  Check,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  Copy,
  Download,
  FileSpreadsheet,
  FolderOutput,
  Image as ImageIcon,
  Layers,
  Loader2,
  Maximize2,
  Minimize2,
  PanelLeft,
  Pin,
  RotateCcw,
  Ruler,
  Save,
  Sparkles,
  Trash2,
  Wand2,
  X,
  ZoomIn,
} from "lucide-react";
import {
  buildFlowAgentBrief,
  buildListingExportZip,
  evaluateListingQuality,
  formatItemNumber,
  formatSellPriceDisplay,
  isProductListed,
  listingExportToast,
  orderGalleryPhotos,
  resolveListingPrice,
  writeListingXlsx,
} from "@open-etsy-studio/core/browser";
import { studioApi } from "../lib/api";
import { buildAgentCopyPrompt, buildAgentScenesPrompt } from "../lib/prompts";
import type {
  ContactSheetResponse,
  DraftRecord,
  ProductDetailResponse,
  ProductListItem,
  PromptPackSlot,
  SceneVariantRecord,
  ShopRecord,
  StudioEventPayload,
} from "../lib/types";
import {
  DEFAULT_GOOGLE_FLOW_CONFIG,
  parsePromptPackSlots,
  parseSizingIds,
  parseTags,
  resolveAssetUrl,
} from "../lib/types";
import { triggerBlobDownload, uploadFilesOneByOne } from "../lib/upload";
import { ConfirmDialog } from "../components/ConfirmDialog";
import { CopyToShopModal } from "../components/CopyToShopModal";
import { GalleryOrderStrip } from "../components/GalleryOrderStrip";
import { ImageLightbox } from "../components/ImageLightbox";
import { ListingRailDrawer } from "../components/ListingRailDrawer";
import { ScrubberDropzone } from "../components/ScrubberDropzone";

export interface StudioPageProps {
  shops: ShopRecord[];
  activeShop: ShopRecord | null;
  exportDir?: string | null;
  agentListening?: boolean;
  agentName?: string | null;
  refreshToken: number;
  lastEvent?: StudioEventPayload | null;
  onToast: (toast: {
    tone: "ok" | "info" | "error" | "progress";
    title: string;
    detail?: string;
    progressPercent?: number;
  }) => void;
}

type InspectorTab = "copy" | "scenes" | "supplier" | "details";

export function StudioPage({
  shops,
  activeShop,
  exportDir = null,
  agentListening = false,
  agentName = null,
  refreshToken,
  lastEvent = null,
  onToast,
}: StudioPageProps) {
  const { productId } = useParams<{ productId: string }>();
  const navigate = useNavigate();

  const [shopProducts, setShopProducts] = useState<ProductListItem[]>([]);
  const [detail, setDetail] = useState<ProductDetailResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [activeTab, setActiveTab] = useState<InspectorTab>("copy");
  const [focusModalOpen, setFocusModalOpen] = useState(false);

  const [selectedDraftId, setSelectedDraftId] = useState<string | null>(null);
  const [draftTitle, setDraftTitle] = useState("");
  const [draftDescription, setDraftDescription] = useState("");
  const [draftTagsText, setDraftTagsText] = useState("");
  const [draftCategory, setDraftCategory] = useState("");
  const [savingDraft, setSavingDraft] = useState(false);
  const [approvingDraft, setApprovingDraft] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [savingDisk, setSavingDisk] = useState(false);
  const [railOpen, setRailOpen] = useState(false);
  const [resetOpen, setResetOpen] = useState(false);
  const [resetting, setResetting] = useState(false);
  const [tweakField, setTweakField] = useState<"title" | "category" | "description" | "tags" | null>(
    null,
  );
  const [tweakInstruction, setTweakInstruction] = useState("");
  const [promptViewMode, setPromptViewMode] = useState<"flow" | "separate">("flow");

  const [sceneVariants, setSceneVariants] = useState<SceneVariantRecord[]>([]);
  const [activeHeroId, setActiveHeroId] = useState<string | null>(null);
  const [batchUploading, setBatchUploading] = useState(false);
  const [batchProgress, setBatchProgress] = useState<{ done: number; total: number } | null>(null);
  const [batchNotice, setBatchNotice] = useState<{ success: string | null; error: string | null } | null>(
    null,
  );
  const [promptSlots, setPromptSlots] = useState<PromptPackSlot[]>([]);
  const [savingPrompts, setSavingPrompts] = useState(false);
  const [startingFlowDirect, setStartingFlowDirect] = useState(false);

  const [detailsCost, setDetailsCost] = useState("");
  const [detailsCustomPrice, setDetailsCustomPrice] = useState("");
  const [detailsSourceUrl, setDetailsSourceUrl] = useState("");
  const [detailsNotes, setDetailsNotes] = useState("");
  const [savingDetails, setSavingDetails] = useState(false);
  const [contactSheet, setContactSheet] = useState<ContactSheetResponse | null>(null);
  const [buildingSheet, setBuildingSheet] = useState(false);

  const [lightbox, setLightbox] = useState<{ src: string; caption: string } | null>(null);
  const [copyModalOpen, setCopyModalOpen] = useState(false);
  const [copyPending, setCopyPending] = useState(false);
  const [deleteSceneTarget, setDeleteSceneTarget] = useState<SceneVariantRecord | null>(null);

  const activeShopId = activeShop?.id ?? null;
  const requestIdRef = useRef(0);
  const prevRefreshTokenRef = useRef(refreshToken);
  const lastEventRef = useRef<StudioEventPayload | null>(lastEvent);
  lastEventRef.current = lastEvent;

  const loadedDraftRef = useRef<{
    id: string | null;
    title: string;
    description: string;
    tagsText: string;
    category: string;
  } | null>(null);
  const loadedDetailsRef = useRef<{
    cost: string;
    customPrice: string;
    sourceUrl: string;
    notes: string;
  } | null>(null);
  const loadedPromptsRef = useRef<string | null>(null);
  const editorStateRef = useRef({
    draftTitle: "",
    draftDescription: "",
    draftTagsText: "",
    draftCategory: "",
    detailsCost: "",
    detailsCustomPrice: "",
    detailsSourceUrl: "",
    detailsNotes: "",
    promptSlotsJson: "[]",
  });
  editorStateRef.current = {
    draftTitle,
    draftDescription,
    draftTagsText,
    draftCategory,
    detailsCost,
    detailsCustomPrice,
    detailsSourceUrl,
    detailsNotes,
    promptSlotsJson: JSON.stringify(promptSlots),
  };

  const hydrateDraftEditor = useCallback((draft: DraftRecord | null, fallbackTitle: string) => {
    if (!draft) {
      setSelectedDraftId(null);
      setDraftTitle(fallbackTitle);
      setDraftDescription("");
      setDraftTagsText("");
      setDraftCategory("");
      loadedDraftRef.current = {
        id: null,
        title: fallbackTitle,
        description: "",
        tagsText: "",
        category: "",
      };
      return;
    }
    const tagsText = parseTags(draft).join(", ");
    const category = draft.category ?? "";
    setSelectedDraftId(draft.id);
    setDraftTitle(draft.title);
    setDraftDescription(draft.description);
    setDraftTagsText(tagsText);
    setDraftCategory(category);
    loadedDraftRef.current = {
      id: draft.id,
      title: draft.title,
      description: draft.description,
      tagsText,
      category,
    };
  }, []);

  const loadShopList = useCallback(async () => {
    if (!activeShopId) return [];
    const res = await studioApi.listProducts({ shopId: activeShopId, status: "all" });
    setShopProducts(res.products ?? []);
    return res.products ?? [];
  }, [activeShopId]);

  const loadDetail = useCallback(
    async (id: string, opts?: { silent?: boolean }) => {
      const reqId = ++requestIdRef.current;
      if (!opts?.silent) setLoading(true);
      try {
        const res = await studioApi.getProduct(id);
        if (reqId !== requestIdRef.current) return;
        setDetail(res);
        setSceneVariants(res.variants ?? []);
        const ordered = orderGalleryPhotos(res.variants ?? []);
        setActiveHeroId((prev) =>
          prev && (res.variants ?? []).some((v) => v.id === prev)
            ? prev
            : (ordered[0]?.id ?? res.variants?.[0]?.id ?? null),
        );
        const latestDraft =
          [...(res.drafts ?? [])].sort((a, b) => b.version - a.version)[0] ?? null;
        const cur = editorStateRef.current;
        const prevDraft = loadedDraftRef.current;
        const draftDirty =
          prevDraft !== null &&
          (cur.draftTitle !== prevDraft.title ||
            cur.draftDescription !== prevDraft.description ||
            cur.draftTagsText !== prevDraft.tagsText ||
            cur.draftCategory !== prevDraft.category);
        if (!opts?.silent || !draftDirty) {
          hydrateDraftEditor(latestDraft, res.product.title);
        }

        const nextSlots = parsePromptPackSlots(res.promptPack);
        const nextSlotsJson = JSON.stringify(nextSlots);
        const promptsDirty =
          loadedPromptsRef.current !== null && cur.promptSlotsJson !== loadedPromptsRef.current;
        if (!opts?.silent || !promptsDirty) {
          setPromptSlots(nextSlots);
          loadedPromptsRef.current = nextSlotsJson;
        }

        const nextCost = res.product.quotation_price ?? res.product.aliexpress_price ?? "";
        const nextCustomPrice = res.product.custom_listing_price ?? "";
        const nextSourceUrl = res.product.source_url ?? "";
        const nextNotes = res.product.notes ?? "";
        const prevDetails = loadedDetailsRef.current;
        const detailsDirty =
          prevDetails !== null &&
          (cur.detailsCost !== prevDetails.cost ||
            cur.detailsCustomPrice !== prevDetails.customPrice ||
            cur.detailsSourceUrl !== prevDetails.sourceUrl ||
            cur.detailsNotes !== prevDetails.notes);
        if (!opts?.silent || !detailsDirty) {
          setDetailsCost(nextCost);
          setDetailsCustomPrice(nextCustomPrice);
          setDetailsSourceUrl(nextSourceUrl);
          setDetailsNotes(nextNotes);
          loadedDetailsRef.current = {
            cost: nextCost,
            customPrice: nextCustomPrice,
            sourceUrl: nextSourceUrl,
            notes: nextNotes,
          };
        }
      } catch (err: unknown) {
        if (reqId !== requestIdRef.current) return;
        onToast({
          tone: "error",
          title: "Could not load listing",
          detail: err instanceof Error ? err.message : undefined,
        });
      } finally {
        if (reqId === requestIdRef.current && !opts?.silent) setLoading(false);
      }
    },
    [hydrateDraftEditor, onToast],
  );

  useEffect(() => {
    setBatchNotice(null);
    setContactSheet(null);
  }, [productId]);

  useEffect(() => {
    let active = true;
    void (async () => {
      const list = await loadShopList().catch(() => []);
      if (!active) return;
      if (!productId) {
        if (list.length > 0) {
          navigate(`/studio/${list[0].id}`, { replace: true });
        } else {
          setLoading(false);
        }
        return;
      }
      await loadDetail(productId);
    })();
    return () => {
      active = false;
    };
  }, [productId, loadShopList, loadDetail, navigate]);

  useEffect(() => {
    if (prevRefreshTokenRef.current === refreshToken) return;
    prevRefreshTokenRef.current = refreshToken;
    const ev = lastEventRef.current;
    if (ev?.shopId && activeShopId && ev.shopId !== activeShopId) return;
    void loadShopList().catch(() => {});
    if (!productId) return;
    if (ev?.productId && ev.productId !== productId) return;
    void loadDetail(productId, { silent: true });
  }, [refreshToken, productId, activeShopId, loadShopList, loadDetail]);

  useEffect(() => {
    if (!focusModalOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setFocusModalOpen(false);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [focusModalOpen]);

  const product = detail?.product ?? null;
  const images = detail?.images ?? [];
  const activeProductTask = useMemo(
    () =>
      (detail?.tasks ?? []).find(
        (t) => t.status === "processing" || t.status === "queued",
      ) ?? null,
    [detail?.tasks],
  );
  const drafts = useMemo(
    () => [...(detail?.drafts ?? [])].sort((a, b) => b.version - a.version),
    [detail?.drafts],
  );
  const selectedDraft = useMemo(
    () => drafts.find((d) => d.id === selectedDraftId) ?? drafts[0] ?? null,
    [drafts, selectedDraftId],
  );

  const parsedTags = useMemo(
    () =>
      draftTagsText
        .split(",")
        .map((t) => t.trim())
        .filter(Boolean),
    [draftTagsText],
  );

  const qualityReport = useMemo(
    () =>
      evaluateListingQuality({
        title: draftTitle,
        description: draftDescription,
        tags: parsedTags,
        category: draftCategory,
        evidenceCount: images.length,
        policyFooter: activeShop?.policy_footer,
        requirePolicyFooter:
          Boolean(activeShop?.require_policy_footer) && Boolean(activeShop?.policy_footer?.trim()),
      }),
    [
      draftTitle,
      draftDescription,
      parsedTags,
      draftCategory,
      images.length,
      activeShop?.policy_footer,
      activeShop?.require_policy_footer,
    ],
  );

  const galleryPhotos = useMemo(() => orderGalleryPhotos(sceneVariants), [sceneVariants]);
  const hasGeneratedScenes = sceneVariants.length > 0;
  const activeHeroScene = useMemo(
    () => sceneVariants.find((v) => v.id === activeHeroId) ?? galleryPhotos[0] ?? sceneVariants[0] ?? null,
    [sceneVariants, activeHeroId, galleryPhotos],
  );

  const sizingIds = useMemo(() => parseSizingIds(product), [product]);
  const resolvedPrice = useMemo(
    () =>
      product
        ? resolveListingPrice({
            quotationPrice: detailsCost || product.quotation_price || product.aliexpress_price,
            customListingPrice: detailsCustomPrice || null,
            markupMultiplier: activeShop?.pricing_markup_multiplier,
            rounding: activeShop?.pricing_rounding,
          })
        : null,
    [product, detailsCost, detailsCustomPrice, activeShop?.pricing_markup_multiplier, activeShop?.pricing_rounding],
  );

  const handleToggleListed = async () => {
    if (!product) return;
    const nextListed = !isProductListed(product.status);
    try {
      await studioApi.bulkSetListed([product.id], nextListed);
      await loadDetail(product.id);
      onToast({ tone: "ok", title: nextListed ? "Marked Posted on Etsy" : "Marked Unlisted" });
    } catch (err: unknown) {
      onToast({
        tone: "error",
        title: "Update failed",
        detail: err instanceof Error ? err.message : undefined,
      });
    }
  };

  const handleSaveDraft = async () => {
    if (!product) return;
    setSavingDraft(true);
    try {
      if (selectedDraft) {
        await studioApi.updateDraft(product.id, selectedDraft.id, {
          title: draftTitle,
          description: draftDescription,
          tags: parsedTags.slice(0, 13),
          category: draftCategory,
        });
      } else {
        await studioApi.createDraft(product.id, {
          title: draftTitle,
          description: draftDescription,
          tags: parsedTags.slice(0, 13),
          category: draftCategory,
          created_by: "user",
        });
      }
      await loadDetail(product.id);
      onToast({ tone: "ok", title: "Draft saved", detail: `SEO score: ${qualityReport.score}/100` });
    } catch (err: unknown) {
      onToast({
        tone: "error",
        title: "Could not save draft",
        detail: err instanceof Error ? err.message : undefined,
      });
    } finally {
      setSavingDraft(false);
    }
  };

  const handleApproveDraft = async () => {
    if (!product) return;
    setApprovingDraft(true);
    try {
      let draftId = selectedDraft?.id;
      if (!draftId) {
        const created = await studioApi.createDraft(product.id, {
          title: draftTitle,
          description: draftDescription,
          tags: parsedTags.slice(0, 13),
          category: draftCategory,
          created_by: "user",
        });
        draftId = created.draft.id;
      } else {
        await studioApi.updateDraft(product.id, draftId, {
          title: draftTitle,
          description: draftDescription,
          tags: parsedTags.slice(0, 13),
          category: draftCategory,
        });
      }
      await studioApi.approveDraft(product.id, draftId);
      await loadDetail(product.id);
      onToast({ tone: "ok", title: "Listing approved!" });
    } catch (err: unknown) {
      onToast({
        tone: "error",
        title: "Approval failed",
        detail: err instanceof Error ? err.message : undefined,
      });
    } finally {
      setApprovingDraft(false);
    }
  };

  const handleExportZip = async () => {
    if (!product) return;
    setExporting(true);
    try {
      const rows = await studioApi.getExportListingData([product.id]);
      const result = await buildListingExportZip(rows, {
        mode: "single",
        shopName: activeShop?.shop_name,
        fetchBytes: studioApi.fetchBytes,
        writeXlsx: writeListingXlsx,
      });
      triggerBlobDownload(result.bytes, result.fileName, "application/zip");
      onToast(listingExportToast(result, "single"));
    } catch (err: unknown) {
      onToast({
        tone: "error",
        title: "Export failed",
        detail: err instanceof Error ? err.message : undefined,
      });
    } finally {
      setExporting(false);
    }
  };

  const handleRunFlowDirect = async (onlyMissingSlots: boolean) => {
    if (!product) return;
    setStartingFlowDirect(true);
    try {
      await studioApi.runFlowDirect({
        productIds: [product.id],
        shopId: activeShop?.id,
        onlyMissingSlots,
        flowConfig: DEFAULT_GOOGLE_FLOW_CONFIG as unknown as Record<string, unknown>,
      });
      onToast({
        tone: "ok",
        title: onlyMissingSlots
          ? "Filling missing scenes via Flow"
          : "Started Google Flow direct runner",
        detail: "Running flow-runner.mjs (0 LLM browser tokens).",
      });
    } catch (err: unknown) {
      onToast({
        tone: "error",
        title: "Could not start Google Flow runner",
        detail: err instanceof Error ? err.message : undefined,
      });
    } finally {
      setStartingFlowDirect(false);
    }
  };

  const handleQueueTask = async (
    kind: "copywriting.create" | "copywriting.tweak" | "scene.generate" | "scene.flow" | "scene.prompts",
    payload?: Record<string, unknown>,
  ) => {
    if (!product || !activeShop) return;
    try {
      await studioApi.enqueueTasks({
        shopId: activeShop.id,
        productIds: [product.id],
        kind,
        payload,
      });
      onToast({
        tone: "ok",
        title: agentListening ? "Sent to live agent session" : "Queued for AI agent",
        detail: agentListening
          ? agentName
            ? `${agentName} is picking this up now.`
            : "Your connected agent session is picking this up automatically."
          : "Run your agent or connect Live Session Bridge to process.",
      });
    } catch (err: unknown) {
      onToast({
        tone: "error",
        title: "Queue failed",
        detail: err instanceof Error ? err.message : undefined,
      });
    }
  };

  const handleTriggerTweak = async (field: "title" | "category" | "description" | "tags") => {
    if (!tweakInstruction.trim()) {
      onToast({ tone: "error", title: "Enter an instruction for this tweak" });
      return;
    }
    await handleQueueTask("copywriting.tweak", {
      targetField: field,
      instruction: tweakInstruction.trim(),
      parentDraftId: selectedDraft?.id ?? null,
    });
    setTweakField(null);
    setTweakInstruction("");
  };

  const handleCopyField = async (label: string, text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      onToast({ tone: "ok", title: `${label} copied` });
    } catch {
      onToast({ tone: "error", title: "Clipboard blocked" });
    }
  };

  const handleSaveToDisk = async () => {
    if (!product) return;
    setSavingDisk(true);
    try {
      const res = await studioApi.saveExportToDisk({ productIds: [product.id], format: "both" });
      onToast({
        tone: "ok",
        title: "Saved listing pack to PC folder",
        detail: res.savedPath,
      });
    } catch (err: unknown) {
      onToast({
        tone: "error",
        title: "Save to disk failed",
        detail: err instanceof Error ? err.message : undefined,
      });
    } finally {
      setSavingDisk(false);
    }
  };

  const handleResetProduct = async () => {
    if (!product || !activeShop) return;
    setResetting(true);
    try {
      await studioApi.resetBuilt(activeShop.id, [product.id]);
      setResetOpen(false);
      await loadDetail(product.id);
      onToast({
        tone: "ok",
        title: "Reset built drafts & scenes",
        detail: "Raw supplier photos stayed safe.",
      });
    } catch (err: unknown) {
      onToast({
        tone: "error",
        title: "Reset failed",
        detail: err instanceof Error ? err.message : undefined,
      });
    } finally {
      setResetting(false);
    }
  };

  const handleCopyPrompt = async (kind: "copy" | "scenes") => {
    if (!product) return;
    const text =
      kind === "copy"
        ? buildAgentCopyPrompt([product], activeShop?.shop_name)
        : buildAgentScenesPrompt(product, activeShop?.shop_name);
    try {
      await navigator.clipboard.writeText(text);
      onToast({ tone: "ok", title: "Agent prompt copied" });
    } catch {
      onToast({ tone: "error", title: "Clipboard blocked" });
    }
  };

  // Batch upload updates sceneVariants ONCE after all files settle so the Hero Stage never flips mid-batch.
  const handleBatchDropScenes = async (files: File[]) => {
    if (!product || files.length === 0) return;
    setBatchUploading(true);
    setBatchNotice(null);
    setBatchProgress({ done: 0, total: files.length });

    let done = 0;
    const added: SceneVariantRecord[] = [];
    const failures: string[] = [];

    const results = await uploadFilesOneByOne(
      files,
      async (file) => studioApi.uploadSceneFiles(product.id, [file]),
      {
        concurrency: 2,
        onSettled: (_idx, res) => {
          done += 1;
          setBatchProgress({ done, total: files.length });
          if (res.ok) {
            added.push(...res.value);
          } else {
            failures.push(res.error.message);
          }
        },
      },
    );

    const savedCount = results.filter((r) => r.ok).length;
    if (added.length > 0) {
      setSceneVariants((prev) => {
        const byId = new Map(prev.map((v) => [v.id, v]));
        for (const v of added) byId.set(v.id, v);
        return Array.from(byId.values());
      });
      setActiveHeroId((prev) => prev ?? added[0].id);
    }

    const successMsg =
      savedCount > 0
        ? `Scrubbed & saved ${savedCount} clean ${savedCount === 1 ? "scene" : "scenes"}`
        : null;
    const errorMsg = failures.length > 0 ? failures.join(" ") : null;
    if (successMsg || errorMsg) {
      setBatchNotice({ success: successMsg, error: errorMsg });
    }
    setBatchUploading(false);
    setBatchProgress(null);
  };

  const handleToggleHeroApproval = async (variant: SceneVariantRecord) => {
    if (!product) return;
    const nextApproved = !variant.approved;
    try {
      const res = await studioApi.updateScene(product.id, variant.id, { approved: nextApproved });
      const saved = res.variant;
      setSceneVariants((prev) =>
        prev.map((v) =>
          v.id === variant.id
            ? (saved ?? { ...v, approved: nextApproved, position: nextApproved ? v.position : null })
            : v,
        ),
      );
      onToast({ tone: "ok", title: nextApproved ? "Added to Gallery Order" : "Removed from Gallery" });
    } catch (err: unknown) {
      onToast({
        tone: "error",
        title: "Approval update failed",
        detail: err instanceof Error ? err.message : undefined,
      });
    }
  };

  const handleReorderGallery = async (orderedIds: string[]) => {
    if (!product) return;
    const prevVariants = sceneVariants;
    const posMap = new Map(orderedIds.map((id, idx) => [id, idx + 1]));
    setSceneVariants((prev) =>
      prev.map((v) => (posMap.has(v.id) ? { ...v, position: posMap.get(v.id)! } : v)),
    );
    try {
      const res = await studioApi.reorderScenes(product.id, orderedIds);
      if (Array.isArray(res.variants)) {
        setSceneVariants(res.variants);
      }
    } catch (err: unknown) {
      setSceneVariants(prevVariants);
      onToast({
        tone: "error",
        title: "Reorder failed",
        detail: err instanceof Error ? err.message : undefined,
      });
    }
  };

  const handleSaveAltText = async (variantId: string, altText: string | null): Promise<boolean> => {
    if (!product) return false;
    try {
      const res = await studioApi.updateScene(product.id, variantId, { alt_text: altText });
      const saved = res.variant;
      setSceneVariants((prev) =>
        prev.map((v) => (v.id === variantId ? (saved ?? { ...v, alt_text: altText }) : v)),
      );
      return true;
    } catch (err: unknown) {
      onToast({
        tone: "error",
        title: "Alt text save failed",
        detail: err instanceof Error ? err.message : undefined,
      });
      return false;
    }
  };

  const handleDeleteSceneConfirm = async () => {
    if (!product || !deleteSceneTarget) return;
    try {
      await studioApi.deleteScene(product.id, deleteSceneTarget.id);
      setSceneVariants((prev) => prev.filter((v) => v.id !== deleteSceneTarget.id));
      if (activeHeroId === deleteSceneTarget.id) setActiveHeroId(null);
      setDeleteSceneTarget(null);
      onToast({ tone: "ok", title: "Scene deleted" });
    } catch (err: unknown) {
      onToast({
        tone: "error",
        title: "Delete failed",
        detail: err instanceof Error ? err.message : undefined,
      });
    }
  };

  const handleSavePromptPack = async () => {
    if (!product) return;
    setSavingPrompts(true);
    try {
      await studioApi.savePromptPack(product.id, {
        mode: "flow_i2i",
        flow_reference_image_id: product.reference_image_id,
        prompts: promptSlots,
      });
      onToast({ tone: "ok", title: "Prompt pack saved" });
    } catch (err: unknown) {
      onToast({
        tone: "error",
        title: "Could not save prompt pack",
        detail: err instanceof Error ? err.message : undefined,
      });
    } finally {
      setSavingPrompts(false);
    }
  };

  const handlePinReference = async (imageId: string) => {
    if (!product) return;
    try {
      await studioApi.updateProduct(product.id, { reference_image_id: imageId });
      setDetail((prev) =>
        prev ? { ...prev, product: { ...prev.product, reference_image_id: imageId } } : prev,
      );
      onToast({ tone: "ok", title: "Reference photo pinned" });
    } catch (err: unknown) {
      onToast({
        tone: "error",
        title: "Could not pin reference",
        detail: err instanceof Error ? err.message : undefined,
      });
    }
  };

  const handleToggleSizingPin = async (imageId: string) => {
    if (!product) return;
    const next = sizingIds.includes(imageId)
      ? sizingIds.filter((id) => id !== imageId)
      : [...sizingIds, imageId];
    try {
      await studioApi.updateProduct(product.id, { sizing_image_ids: next, sizing_image_ids_json: JSON.stringify(next) });
      setDetail((prev) =>
        prev
          ? {
              ...prev,
              product: {
                ...prev.product,
                sizing_image_ids: next,
                sizing_image_ids_json: JSON.stringify(next),
              },
            }
          : prev,
      );
      onToast({
        tone: "ok",
        title: next.includes(imageId) ? "Pinned as sizing image" : "Unpinned sizing image",
      });
    } catch {
      onToast({ tone: "error", title: "Could not update sizing pins" });
    }
  };

  const handleSaveDetails = async () => {
    if (!product) return;
    setSavingDetails(true);
    try {
      const res = await studioApi.updateProduct(product.id, {
        quotation_price: detailsCost.trim() || null,
        custom_listing_price: detailsCustomPrice.trim() || null,
        source_url: detailsSourceUrl.trim() || null,
        notes: detailsNotes.trim() || null,
      });
      setDetail((prev) => (prev ? { ...prev, product: { ...prev.product, ...res.product } } : prev));
      onToast({ tone: "ok", title: "Details saved" });
    } catch (err: unknown) {
      onToast({
        tone: "error",
        title: "Save failed",
        detail: err instanceof Error ? err.message : undefined,
      });
    } finally {
      setSavingDetails(false);
    }
  };

  const handleBuildContactSheet = async () => {
    if (!product) return;
    setBuildingSheet(true);
    try {
      const sheet = await studioApi.buildContactSheet(product.id);
      setContactSheet(sheet);
      onToast({
        tone: "ok",
        title: "48-tile contact sheet ready",
        detail: `${sheet.tilesCount} tile(s) · ${sheet.width}×${sheet.height}px`,
      });
    } catch (err: unknown) {
      onToast({
        tone: "error",
        title: "Contact sheet failed",
        detail: err instanceof Error ? err.message : undefined,
      });
    } finally {
      setBuildingSheet(false);
    }
  };

  const handleCopyToShop = async (targetShopId: string) => {
    if (!product) return;
    setCopyPending(true);
    try {
      await studioApi.cloneToShop(product.id, targetShopId);
      setCopyModalOpen(false);
      onToast({ tone: "ok", title: "Copied product to sibling shop" });
    } catch (err: unknown) {
      onToast({
        tone: "error",
        title: "Copy failed",
        detail: err instanceof Error ? err.message : undefined,
      });
    } finally {
      setCopyPending(false);
    }
  };

  const renderStudioWorkspace = () => {
    if (!product) return null;

    return (
      <div className="grid min-w-0 flex-1 grid-cols-1 gap-5 lg:grid-cols-12">
        {/* Left pane: Hero Stage + Gallery Order */}
        <div className="flex min-w-0 flex-col gap-4 lg:col-span-7">
          {hasGeneratedScenes && activeHeroScene ? (
            <>
              <div className="overflow-hidden rounded-card border-2 border-line bg-card shadow-hard-md">
                <div className="relative flex aspect-[4/3] items-center justify-center bg-bg-2">
                  <button
                    type="button"
                    onClick={() =>
                      setLightbox({
                        src: resolveAssetUrl(activeHeroScene),
                        caption: activeHeroScene.preset_key || "Active listing scene",
                      })
                    }
                    className="group relative h-full w-full cursor-zoom-in"
                    aria-label="Zoom active scene"
                  >
                    <img
                      src={resolveAssetUrl(activeHeroScene)}
                      alt="Active listing scene preview"
                      className="h-full w-full object-contain"
                    />
                    <span className="absolute bottom-3 left-3 inline-flex items-center gap-1 rounded-full border border-line bg-card/90 px-2 py-1 text-[10px] font-bold text-ink opacity-0 shadow-hard-xs transition group-hover:opacity-100">
                      <ZoomIn size={11} /> Zoom
                    </span>
                  </button>
                  <div className="absolute right-3 top-3 flex items-center gap-1.5">
                    <button
                      type="button"
                      onClick={() => void handleToggleHeroApproval(activeHeroScene)}
                      className={`chip cursor-pointer border-line px-2.5 py-1 text-xs shadow-hard-xs ${
                        activeHeroScene.approved ? "bg-ok-bg text-ok-fg" : "bg-card text-ink"
                      }`}
                    >
                      {activeHeroScene.approved ? "Approved in Gallery" : "Approve for Gallery"}
                    </button>
                    <button
                      type="button"
                      onClick={() => setDeleteSceneTarget(activeHeroScene)}
                      aria-label="Delete active scene"
                      className="inline-flex h-7 w-7 cursor-pointer items-center justify-center rounded-full border border-line bg-card text-muted hover:bg-danger-bg hover:text-danger-fg"
                    >
                      <Trash2 size={13} aria-hidden="true" />
                    </button>
                  </div>
                </div>

                <div className="flex gap-2 overflow-x-auto border-t border-hair bg-bg p-2.5">
                  {sceneVariants.map((variant, idx) => (
                    <button
                      key={variant.id}
                      type="button"
                      onClick={() => setActiveHeroId(variant.id)}
                      className={`relative h-14 w-14 shrink-0 cursor-pointer overflow-hidden rounded-control border-2 ${
                        activeHeroScene.id === variant.id ? "border-accent shadow-hard-xs" : "border-hair"
                      }`}
                    >
                      <img
                        src={resolveAssetUrl(variant)}
                        alt={`Scene ${idx + 1}`}
                        className="h-full w-full object-cover"
                      />
                      {variant.approved && (
                        <span className="absolute bottom-0.5 right-0.5 inline-flex h-4 w-4 items-center justify-center rounded-full border border-ink bg-ok-bg text-ok-fg">
                          <Check size={10} aria-hidden="true" />
                        </span>
                      )}
                    </button>
                  ))}
                </div>
              </div>

              {batchNotice?.success && (
                <div
                  role="status"
                  className="flex items-center justify-between gap-2 rounded-control border border-line bg-accent/20 px-3 py-2 text-xs font-semibold text-ink"
                >
                  <span>{batchNotice.success}</span>
                  <button
                    type="button"
                    onClick={() => setBatchNotice((n) => (n ? { ...n, success: null } : null))}
                    aria-label="Dismiss upload message"
                    className="cursor-pointer"
                  >
                    <X size={13} />
                  </button>
                </div>
              )}
              {batchNotice?.error && (
                <div
                  role="alert"
                  className="flex items-center justify-between gap-2 rounded-control border border-danger-fg bg-danger-bg px-3 py-2 text-xs font-semibold text-danger-fg"
                >
                  <span className="inline-flex items-center gap-1.5">
                    <AlertCircle size={13} aria-hidden="true" />
                    {batchNotice.error}
                  </span>
                  <button
                    type="button"
                    onClick={() => setBatchNotice((n) => (n ? { ...n, error: null } : null))}
                    aria-label="Dismiss upload error"
                    className="cursor-pointer"
                  >
                    <X size={13} />
                  </button>
                </div>
              )}

              {galleryPhotos.length > 0 && (
                <GalleryOrderStrip
                  photos={galleryPhotos}
                  listingTitle={draftTitle || product.title}
                  onReorder={(ids) => void handleReorderGallery(ids)}
                  onSaveAltText={handleSaveAltText}
                />
              )}
            </>
          ) : (
            <div className="card space-y-4 p-5">
              <div className="flex items-center justify-between gap-2">
                <div>
                  <h2 className="font-display text-base font-bold text-ink">No clean scenes yet</h2>
                  <p className="text-xs text-muted">
                    Use your AI agent&apos;s native image generation, or drop generated images below
                    to auto-scrub EXIF/C2PA and populate your Gallery Order.
                  </p>
                </div>
                <span className="chip border-hair bg-bg-2 text-muted">{images.length} raw</span>
              </div>

              <ScrubberDropzone
                label={
                  batchUploading && batchProgress
                    ? `Scrubbing ${batchProgress.done}/${batchProgress.total}…`
                    : "Drop generated Etsy scenes here"
                }
                disabled={batchUploading}
                onFiles={(files) => void handleBatchDropScenes(files)}
              />

              {images.length > 0 && (
                <div className="grid grid-cols-4 gap-2">
                  {images.slice(0, 8).map((img) => (
                    <button
                      key={img.id}
                      type="button"
                      onClick={() => setLightbox({ src: resolveAssetUrl(img), caption: img.variation_name || img.role })}
                      className="aspect-square cursor-pointer overflow-hidden rounded-control border border-hair bg-bg-2"
                    >
                      <img src={resolveAssetUrl(img)} alt={img.role} className="h-full w-full object-cover" />
                    </button>
                  ))}
                </div>
              )}
            </div>
          )}
        </div>

        {/* Right pane: 4-tab Inspector */}
        <div className="flex min-w-0 flex-col gap-3 pb-16 lg:col-span-5">
          <div
            role="group"
            aria-label="Listing inspector tabs"
            className="grid grid-cols-4 gap-1.5 rounded-control border-2 border-line bg-bg-2 p-1"
          >
            {(
              [
                { key: "copy", label: "Copy" },
                { key: "scenes", label: "Scenes" },
                { key: "supplier", label: "Supplier" },
                { key: "details", label: "Details" },
              ] as const
            ).map((tab) => (
              <button
                key={tab.key}
                type="button"
                aria-pressed={activeTab === tab.key}
                onClick={() => setActiveTab(tab.key)}
                className={`min-h-[34px] cursor-pointer rounded-sm text-xs font-bold transition ${
                  activeTab === tab.key
                    ? "border border-line bg-card text-ink shadow-hard-xs"
                    : "text-muted hover:text-ink"
                }`}
              >
                {tab.label}
              </button>
            ))}
          </div>

          {activeTab === "copy" && (
            <section aria-label="Listing copywriter" className="card space-y-4 p-4">
              {detail?.siblingOverlap && (
                <div
                  role="status"
                  className="flex items-start gap-2 rounded-control border border-line bg-warn-bg p-3 text-xs text-warn-fg"
                >
                  <AlertTriangle size={15} className="mt-0.5 shrink-0" aria-hidden="true" />
                  <div>
                    <strong className="font-bold">
                      Sibling overlap with {detail.siblingOverlap.shopName}
                    </strong>{" "}
                    ({detail.siblingOverlap.titleOverlapPercent}% title words,{" "}
                    {detail.siblingOverlap.sharedTagCount} shared tags). Vary wording to avoid
                    competing listings.
                  </div>
                </div>
              )}

              <div className="flex flex-wrap items-center justify-between gap-2">
                {drafts.length > 0 ? (
                  <select
                    value={selectedDraft?.id ?? ""}
                    onChange={(e) => {
                      const next = drafts.find((d) => d.id === e.target.value) ?? null;
                      hydrateDraftEditor(next, product.title);
                    }}
                    aria-label="Draft version"
                    className="h-8 rounded-control border border-line bg-bg px-2 font-mono text-xs font-semibold text-ink"
                  >
                    {drafts.map((d) => (
                      <option key={d.id} value={d.id}>
                        v{d.version} · {d.review_status === "approved" ? "Approved" : "Draft"}
                        {d.quality_score != null ? ` (${d.quality_score})` : ""}
                      </option>
                    ))}
                  </select>
                ) : (
                  <span className="font-mono text-xs text-muted">New draft</span>
                )}
                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() => void handleQueueTask("copywriting.create")}
                    className="btn-secondary min-h-[30px] px-2.5 text-[11px]"
                  >
                    <Bot size={12} aria-hidden="true" />
                    <span>{agentListening ? "Generate Copy" : "Queue Copy"}</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => void handleCopyPrompt("copy")}
                    className="btn-secondary min-h-[30px] px-2.5 text-[11px]"
                  >
                    <Copy size={12} aria-hidden="true" />
                    <span>Prompt</span>
                  </button>
                </div>
              </div>

              <div>
                <div className="mb-1 flex items-center justify-between gap-2">
                  <label htmlFor="studio-title" className="text-xs font-bold text-ink">
                    Etsy Title
                  </label>
                  <div className="flex items-center gap-2">
                    <span
                      className={`font-mono text-[10px] ${
                        draftTitle.length > 140 ? "font-bold text-danger-fg" : "text-muted"
                      }`}
                    >
                      {draftTitle.length}/140
                    </span>
                    <button
                      type="button"
                      onClick={() => void handleCopyField("Title", draftTitle)}
                      className="inline-flex cursor-pointer items-center gap-0.5 rounded border border-hair bg-bg-2 px-1.5 py-0.5 text-[10px] font-bold text-ink hover:border-line"
                    >
                      <Copy size={10} /> Copy
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setTweakField((cur) => (cur === "title" ? null : "title"));
                        setTweakInstruction("");
                      }}
                      className="inline-flex cursor-pointer items-center gap-0.5 rounded border border-hair bg-bg-2 px-1.5 py-0.5 text-[10px] font-bold text-ink hover:border-line"
                    >
                      <Wand2 size={10} /> Tweak
                    </button>
                  </div>
                </div>
                <textarea
                  id="studio-title"
                  rows={2}
                  value={draftTitle}
                  onChange={(e) => setDraftTitle(e.target.value)}
                  className="input min-h-[60px] py-2 text-xs font-semibold"
                />
                {tweakField === "title" && (
                  <div className="mt-1.5 flex gap-1.5">
                    <input
                      value={tweakInstruction}
                      onChange={(e) => setTweakInstruction(e.target.value)}
                      placeholder="e.g. Front-load gift keyword, shorten to 120 chars"
                      className="input min-h-[32px] flex-1 text-[11px]"
                    />
                    <button
                      type="button"
                      onClick={() => void handleTriggerTweak("title")}
                      className="btn-primary min-h-[32px] px-2.5 text-[11px]"
                    >
                      Send
                    </button>
                  </div>
                )}
              </div>

              <div>
                <div className="mb-1 flex items-center justify-between gap-2">
                  <label htmlFor="studio-category" className="text-xs font-bold text-ink">
                    Category (3+ levels recommended)
                  </label>
                  <div className="flex items-center gap-1.5">
                    <button
                      type="button"
                      onClick={() => void handleCopyField("Category", draftCategory)}
                      className="inline-flex cursor-pointer items-center gap-0.5 rounded border border-hair bg-bg-2 px-1.5 py-0.5 text-[10px] font-bold text-ink hover:border-line"
                    >
                      <Copy size={10} /> Copy
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setTweakField((cur) => (cur === "category" ? null : "category"));
                        setTweakInstruction("");
                      }}
                      className="inline-flex cursor-pointer items-center gap-0.5 rounded border border-hair bg-bg-2 px-1.5 py-0.5 text-[10px] font-bold text-ink hover:border-line"
                    >
                      <Wand2 size={10} /> Tweak
                    </button>
                  </div>
                </div>
                <input
                  id="studio-category"
                  value={draftCategory}
                  onChange={(e) => setDraftCategory(e.target.value)}
                  placeholder="Home & Living > Lighting > Table Lamps"
                  className="input min-h-[36px] text-xs"
                />
                {tweakField === "category" && (
                  <div className="mt-1.5 flex gap-1.5">
                    <input
                      value={tweakInstruction}
                      onChange={(e) => setTweakInstruction(e.target.value)}
                      placeholder="e.g. Find a more specific Etsy taxonomy path"
                      className="input min-h-[32px] flex-1 text-[11px]"
                    />
                    <button
                      type="button"
                      onClick={() => void handleTriggerTweak("category")}
                      className="btn-primary min-h-[32px] px-2.5 text-[11px]"
                    >
                      Send
                    </button>
                  </div>
                )}
              </div>

              <div>
                <div className="mb-1 flex items-center justify-between gap-2">
                  <label htmlFor="studio-description" className="text-xs font-bold text-ink">
                    Description
                  </label>
                  <div className="flex items-center gap-1.5">
                    <button
                      type="button"
                      onClick={() => void handleCopyField("Description", draftDescription)}
                      className="inline-flex cursor-pointer items-center gap-0.5 rounded border border-hair bg-bg-2 px-1.5 py-0.5 text-[10px] font-bold text-ink hover:border-line"
                    >
                      <Copy size={10} /> Copy
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setTweakField((cur) => (cur === "description" ? null : "description"));
                        setTweakInstruction("");
                      }}
                      className="inline-flex cursor-pointer items-center gap-0.5 rounded border border-hair bg-bg-2 px-1.5 py-0.5 text-[10px] font-bold text-ink hover:border-line"
                    >
                      <Wand2 size={10} /> Tweak
                    </button>
                  </div>
                </div>
                <textarea
                  id="studio-description"
                  rows={7}
                  value={draftDescription}
                  onChange={(e) => setDraftDescription(e.target.value)}
                  className="input min-h-[150px] py-2 text-xs leading-relaxed"
                />
                {tweakField === "description" && (
                  <div className="mt-1.5 flex gap-1.5">
                    <input
                      value={tweakInstruction}
                      onChange={(e) => setTweakInstruction(e.target.value)}
                      placeholder="e.g. Shorter bullets, warmer tone, add care note"
                      className="input min-h-[32px] flex-1 text-[11px]"
                    />
                    <button
                      type="button"
                      onClick={() => void handleTriggerTweak("description")}
                      className="btn-primary min-h-[32px] px-2.5 text-[11px]"
                    >
                      Send
                    </button>
                  </div>
                )}
              </div>

              <div>
                <div className="mb-1 flex items-center justify-between gap-2">
                  <label htmlFor="studio-tags" className="text-xs font-bold text-ink">
                    Tags (comma-separated, max 13 × 20 chars)
                  </label>
                  <div className="flex items-center gap-2">
                    <span className="font-mono text-[10px] text-muted">{parsedTags.length}/13</span>
                    <button
                      type="button"
                      onClick={() => void handleCopyField("Tags", parsedTags.join(", "))}
                      className="inline-flex cursor-pointer items-center gap-0.5 rounded border border-hair bg-bg-2 px-1.5 py-0.5 text-[10px] font-bold text-ink hover:border-line"
                    >
                      <Copy size={10} /> Copy
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setTweakField((cur) => (cur === "tags" ? null : "tags"));
                        setTweakInstruction("");
                      }}
                      className="inline-flex cursor-pointer items-center gap-0.5 rounded border border-hair bg-bg-2 px-1.5 py-0.5 text-[10px] font-bold text-ink hover:border-line"
                    >
                      <Wand2 size={10} /> Tweak
                    </button>
                  </div>
                </div>
                <textarea
                  id="studio-tags"
                  rows={2}
                  value={draftTagsText}
                  onChange={(e) => setDraftTagsText(e.target.value)}
                  className="input min-h-[58px] py-2 font-mono text-xs"
                />
                {tweakField === "tags" && (
                  <div className="mt-1.5 flex gap-1.5">
                    <input
                      value={tweakInstruction}
                      onChange={(e) => setTweakInstruction(e.target.value)}
                      placeholder="e.g. Replace broad tags with long-tail gift buyer terms"
                      className="input min-h-[32px] flex-1 text-[11px]"
                    />
                    <button
                      type="button"
                      onClick={() => void handleTriggerTweak("tags")}
                      className="btn-primary min-h-[32px] px-2.5 text-[11px]"
                    >
                      Send
                    </button>
                  </div>
                )}
                {parsedTags.length > 0 && (
                  <div className="mt-2 flex flex-wrap gap-1">
                    {parsedTags.map((tag, i) => (
                      <span
                        key={`${tag}-${i}`}
                        className={`rounded-full border px-2 py-0.5 font-mono text-[10px] ${
                          tag.length > 20 || i >= 13
                            ? "border-danger-fg bg-danger-bg text-danger-fg"
                            : "border-hair bg-bg-2 text-ink"
                        }`}
                      >
                        {tag} ({tag.length})
                      </span>
                    ))}
                  </div>
                )}
              </div>

              <div className="space-y-2 rounded-control border border-line bg-bg p-3">
                <div className="flex items-center justify-between gap-2">
                  <span className="font-display text-xs font-bold text-ink">
                    Etsy / Google / Pinterest SEO Scorecard
                  </span>
                  <span
                    className={`chip border-line ${
                      qualityReport.score >= 85
                        ? "bg-ok-bg text-ok-fg"
                        : qualityReport.score >= 65
                          ? "bg-warn-bg text-warn-fg"
                          : "bg-danger-bg text-danger-fg"
                    }`}
                  >
                    {qualityReport.score}/100 · {qualityReport.grade}
                  </span>
                </div>
                <ul className="space-y-1">
                  {qualityReport.checks.map((c) => (
                    <li key={c.id} className="flex items-start gap-2 text-[11px]">
                      <span
                        className={`mt-0.5 font-bold ${c.passed ? "text-ok-fg" : "text-danger-fg"}`}
                      >
                        {c.passed ? "✓" : "×"}
                      </span>
                      <div className="min-w-0">
                        <span className="font-semibold text-ink">{c.label}</span>{" "}
                        <span className="text-muted">
                          ({c.points}/{c.maxPoints}) — {c.detail}
                        </span>
                      </div>
                    </li>
                  ))}
                </ul>
              </div>

              {Array.isArray(selectedDraft?.evidence) && selectedDraft.evidence.length > 0 && (
                <details className="rounded-control border border-hair bg-bg px-3 py-2 text-xs">
                  <summary className="cursor-pointer font-bold text-ink">
                    Evidence Ledger ({selectedDraft.evidence.length} grounded facts)
                  </summary>
                  <ul className="mt-2 space-y-1.5">
                    {selectedDraft.evidence.map((ev, i) => (
                      <li key={ev.id || i} className="rounded border border-hair bg-card p-2">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span className="rounded bg-bg-2 px-1.5 font-mono text-[9px] font-bold uppercase text-muted">
                            {ev.kind}
                          </span>
                          <span className="font-bold text-ink">{ev.field}</span>
                        </div>
                        {ev.excerpt && <p className="mt-0.5 text-[11px] text-muted">{ev.excerpt}</p>}
                      </li>
                    ))}
                  </ul>
                </details>
              )}
            </section>
          )}

          {activeTab === "copy" && (
            <div className="sticky bottom-4 z-30 flex flex-wrap items-center gap-2 rounded-card border-2 border-line bg-card/95 p-3 shadow-hard-lg backdrop-blur-sm">
              <button
                type="button"
                disabled={savingDraft}
                onClick={() => void handleSaveDraft()}
                className="btn-secondary min-h-[38px] flex-1 text-xs"
              >
                {savingDraft ? <Loader2 size={13} className="animate-spin" /> : <Save size={13} />}
                <span>Save Draft</span>
              </button>
              <button
                type="button"
                disabled={approvingDraft}
                onClick={() => void handleApproveDraft()}
                className="btn-primary min-h-[38px] flex-1 text-xs"
              >
                {approvingDraft ? (
                  <Loader2 size={13} className="animate-spin" />
                ) : (
                  <CheckCircle2 size={13} />
                )}
                <span>Approve</span>
              </button>
              <button
                type="button"
                disabled={exporting}
                onClick={() => void handleExportZip()}
                className="btn-secondary min-h-[38px] text-xs"
              >
                {exporting ? <Loader2 size={13} className="animate-spin" /> : <Download size={13} />}
                <span>Pack (.zip)</span>
              </button>
              {exportDir && (
                <button
                  type="button"
                  disabled={savingDisk}
                  onClick={() => void handleSaveToDisk()}
                  className="btn-secondary min-h-[38px] text-xs"
                >
                  {savingDisk ? <Loader2 size={13} className="animate-spin" /> : <FolderOutput size={13} />}
                  <span>Disk</span>
                </button>
              )}
            </div>
          )}

          {activeTab === "scenes" && (
            <section aria-label="Scenes and prompts" className="card space-y-4 p-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h2 className="font-display text-sm font-bold text-ink">Scenes &amp; $0 I2I Prompts</h2>
                <div className="flex flex-wrap items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() => void handleQueueTask("scene.generate")}
                    className="btn-primary min-h-[30px] px-2.5 text-[11px]"
                  >
                    <Sparkles size={12} aria-hidden="true" />
                    <span>{agentListening ? "Generate Scenes" : "Queue Scenes"}</span>
                  </button>
                  <button
                    type="button"
                    title="Draft SEO copy + auto-open Google Flow via /browser (all refs + 1 prompt · Nano Banana 3 · 1:1 · x2 · 1k · Medium)"
                    onClick={() =>
                      void handleQueueTask("scene.flow", {
                        engine: "google_flow",
                        includeCopywriting: true,
                        useAllInOnePrompt: true,
                        flowConfig: DEFAULT_GOOGLE_FLOW_CONFIG,
                      })
                    }
                    className="btn-secondary min-h-[30px] px-2.5 text-[11px]"
                  >
                    <Sparkles size={12} aria-hidden="true" />
                    <span>Copy + Flow</span>
                  </button>
                  {(() => {
                    const existingCount = sceneVariants.length;
                    const missingCount = product.missingSceneCount ?? 0;
                    const fillMissingOnly = missingCount > 0 && existingCount > 0;
                    return (
                      <button
                        type="button"
                        disabled={startingFlowDirect}
                        title="Run deterministic flow-runner.mjs directly without an AI chat open"
                        onClick={() => void handleRunFlowDirect(fillMissingOnly)}
                        className="btn-secondary min-h-[30px] px-2.5 text-[11px] disabled:opacity-60"
                      >
                        {startingFlowDirect ? (
                          <Loader2 size={12} className="animate-spin" aria-hidden="true" />
                        ) : (
                          <Sparkles size={12} aria-hidden="true" />
                        )}
                        <span>
                          {fillMissingOnly ? `Fill ${missingCount} Missing` : "Run Flow Direct"}
                        </span>
                      </button>
                    );
                  })()}
                  <button
                    type="button"
                    onClick={() => void handleQueueTask("scene.prompts")}
                    className="btn-secondary min-h-[30px] px-2.5 text-[11px]"
                  >
                    <Bot size={12} aria-hidden="true" />
                    <span>Prompts ($0)</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => void handleCopyPrompt("scenes")}
                    className="btn-secondary min-h-[30px] px-2.5 text-[11px]"
                  >
                    <Copy size={12} aria-hidden="true" />
                    <span>Brief</span>
                  </button>
                </div>
              </div>

              <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                <a
                  href={`/api/products/${encodeURIComponent(product.id)}/flow-bundle`}
                  className="btn-secondary min-h-[34px] text-xs"
                >
                  <Download size={13} aria-hidden="true" />
                  <span>Download Flow ZIP</span>
                </a>
                {sceneVariants.length > 0 && (
                  <a
                    href={`/api/products/${encodeURIComponent(product.id)}/scenes/download`}
                    className="btn-secondary min-h-[34px] text-xs"
                  >
                    <Download size={13} aria-hidden="true" />
                    <span>Clean Scenes (.zip)</span>
                  </a>
                )}
              </div>

              <ScrubberDropzone
                label={
                  batchUploading && batchProgress
                    ? `Scrubbing ${batchProgress.done}/${batchProgress.total}…`
                    : "Batch drop generated scenes (auto-scrubs EXIF/C2PA)"
                }
                disabled={batchUploading}
                onFiles={(files) => void handleBatchDropScenes(files)}
              />

              <div className="space-y-2.5 border-t border-hair pt-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="inline-flex overflow-hidden rounded-control border border-line bg-bg-2">
                    <button
                      type="button"
                      onClick={() => setPromptViewMode("flow")}
                      className={`cursor-pointer px-2.5 py-1 text-[10px] font-bold ${
                        promptViewMode === "flow" ? "bg-ink text-bg" : "text-ink"
                      }`}
                    >
                      Flow Agent Brief
                    </button>
                    <button
                      type="button"
                      onClick={() => setPromptViewMode("separate")}
                      className={`cursor-pointer border-l border-line px-2.5 py-1 text-[10px] font-bold ${
                        promptViewMode === "separate" ? "bg-ink text-bg" : "text-ink"
                      }`}
                    >
                      Separate Slots
                    </button>
                  </div>
                  <button
                    type="button"
                    onClick={() =>
                      setPromptSlots((prev) => [
                        ...prev,
                        { slotId: `slot-${prev.length + 1}`, label: `Scene ${prev.length + 1}`, prompt: "" },
                      ])
                    }
                    className="cursor-pointer text-xs font-bold text-accent-text hover:underline"
                  >
                    + Add slot
                  </button>
                </div>

                {promptViewMode === "flow" && (() => {
                  const brief = buildFlowAgentBrief({
                    productTitle: draftTitle || product.title,
                    prompts: promptSlots.map((s, i) => ({
                      id: s.slotId ?? `slot-${i + 1}`,
                      label: s.label ?? `Scene ${i + 1}`,
                      prompt: s.prompt,
                    })),
                  });
                  return (
                    <div className="space-y-2">
                      <div className="flex items-center justify-between">
                        <span className="mono-head">All-in-One Flow Prompt</span>
                        <button
                          type="button"
                          onClick={() => void handleCopyField("Flow Agent Brief", brief.allInOnePrompt)}
                          className="cursor-pointer rounded border border-line bg-card px-2 py-0.5 text-[10px] font-bold text-ink"
                        >
                          Copy All-in-One
                        </button>
                      </div>
                      <pre className="max-h-48 overflow-auto whitespace-pre-wrap rounded-control border border-hair bg-bg p-2.5 font-mono text-[10px] text-ink">
                        {brief.allInOnePrompt}
                      </pre>
                      <div className="flex items-center justify-between">
                        <span className="mono-head">Optional 5s Video Prompt</span>
                        <button
                          type="button"
                          onClick={() => void handleCopyField("Video Prompt", brief.videoPrompt)}
                          className="cursor-pointer rounded border border-hair bg-card px-2 py-0.5 text-[10px] font-bold text-ink"
                        >
                          Copy
                        </button>
                      </div>
                      <p className="rounded-control border border-hair bg-bg p-2 font-mono text-[10px] text-muted">
                        {brief.videoPrompt}
                      </p>
                    </div>
                  );
                })()}

                {promptViewMode === "separate" && (promptSlots.length === 0 ? (
                  <p className="rounded-control border border-hair bg-bg p-3 text-xs text-muted">
                    No prompt pack saved yet. Queue your agent or add copy-ready prompts for
                    Flow, Gemini, or ChatGPT here.
                  </p>
                ) : (
                  promptSlots.map((slot, idx) => (
                    <div
                      key={slot.slotId ?? idx}
                      className="space-y-1.5 rounded-control border border-hair bg-bg p-2.5"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <input
                          value={slot.label ?? `Scene ${idx + 1}`}
                          onChange={(e) =>
                            setPromptSlots((prev) =>
                              prev.map((s, i) => (i === idx ? { ...s, label: e.target.value } : s)),
                            )
                          }
                          className="h-7 flex-1 rounded-sm border border-hair bg-card px-2 text-xs font-bold text-ink"
                        />
                        <button
                          type="button"
                          onClick={async () => {
                            await navigator.clipboard.writeText(slot.prompt).catch(() => {});
                            onToast({ tone: "ok", title: "Slot prompt copied" });
                          }}
                          className="cursor-pointer rounded-sm border border-line bg-card px-2 py-1 text-[10px] font-bold text-ink hover:bg-bg-2"
                        >
                          Copy
                        </button>
                      </div>
                      <textarea
                        rows={3}
                        value={slot.prompt}
                        onChange={(e) =>
                          setPromptSlots((prev) =>
                            prev.map((s, i) => (i === idx ? { ...s, prompt: e.target.value } : s)),
                          )
                        }
                        className="input min-h-[68px] py-1.5 font-mono text-[11px]"
                      />
                    </div>
                  ))
                ))}

                {promptSlots.length > 0 && (
                  <button
                    type="button"
                    disabled={savingPrompts}
                    onClick={() => void handleSavePromptPack()}
                    className="btn-secondary min-h-[34px] w-full text-xs"
                  >
                    {savingPrompts ? <Loader2 size={13} className="animate-spin" /> : <Save size={13} />}
                    <span>Save Prompt Pack</span>
                  </button>
                )}
              </div>
            </section>
          )}

          {activeTab === "supplier" && (
            <section aria-label="Supplier reference photos" className="card space-y-3 p-4">
              <div className="flex items-center justify-between">
                <h2 className="font-display text-sm font-bold text-ink">
                  Supplier Photos ({images.length})
                </h2>
                <span className="font-mono text-[10px] text-muted">Pin REF & SIZING</span>
              </div>

              {images.length === 0 ? (
                <p className="text-xs text-muted">No supplier photos uploaded yet.</p>
              ) : (
                <div className="grid grid-cols-2 gap-2.5">
                  {images.map((img) => {
                    const isRef = product.reference_image_id === img.id;
                    const isSizing = sizingIds.includes(img.id);
                    return (
                      <div
                        key={img.id}
                        className="overflow-hidden rounded-control border border-hair bg-bg"
                      >
                        <button
                          type="button"
                          onClick={() =>
                            setLightbox({
                              src: resolveAssetUrl(img),
                              caption: img.variation_name || img.role,
                            })
                          }
                          className="relative block aspect-square w-full cursor-pointer overflow-hidden bg-bg-2"
                        >
                          <img
                            src={resolveAssetUrl(img)}
                            alt={img.variation_name || img.role}
                            className="h-full w-full object-cover"
                          />
                          {isRef && (
                            <span className="absolute left-1 top-1 rounded-full border border-ink bg-accent px-1.5 font-mono text-[9px] font-bold text-accent-on">
                              REF
                            </span>
                          )}
                          {isSizing && (
                            <span className="absolute right-1 top-1 rounded-full border border-ink bg-info-bg px-1.5 font-mono text-[9px] font-bold text-info-fg">
                              📐 SIZING
                            </span>
                          )}
                        </button>
                        <div className="flex items-center justify-between gap-1 p-1.5">
                          <button
                            type="button"
                            onClick={() => void handlePinReference(img.id)}
                            className={`flex flex-1 cursor-pointer items-center justify-center gap-1 rounded-sm border px-1.5 py-1 text-[10px] font-bold ${
                              isRef
                                ? "border-line bg-accent text-accent-on"
                                : "border-hair bg-card text-muted hover:text-ink"
                            }`}
                          >
                            <Pin size={10} aria-hidden="true" />
                            REF
                          </button>
                          <button
                            type="button"
                            onClick={() => void handleToggleSizingPin(img.id)}
                            className={`flex flex-1 cursor-pointer items-center justify-center gap-1 rounded-sm border px-1.5 py-1 text-[10px] font-bold ${
                              isSizing
                                ? "border-line bg-info-bg text-info-fg"
                                : "border-hair bg-card text-muted hover:text-ink"
                            }`}
                          >
                            <Ruler size={10} aria-hidden="true" />
                            SIZING
                          </button>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </section>
          )}

          {activeTab === "details" && (
            <section aria-label="Product details" className="card space-y-4 p-4">
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label htmlFor="detail-cost" className="label">
                    Supplier cost
                  </label>
                  <input
                    id="detail-cost"
                    value={detailsCost}
                    onChange={(e) => setDetailsCost(e.target.value)}
                    placeholder="12.50"
                    className="input min-h-[38px] font-mono text-xs"
                  />
                </div>
                <div>
                  <div className="mb-1 flex items-center justify-between">
                    <label htmlFor="detail-custom-price" className="text-xs font-bold text-ink">
                      Custom Etsy price
                    </label>
                    {detailsCustomPrice && (
                      <button
                        type="button"
                        onClick={() => setDetailsCustomPrice("")}
                        className="cursor-pointer text-[10px] font-semibold text-accent-text hover:underline"
                      >
                        Reset to Auto
                      </button>
                    )}
                  </div>
                  <input
                    id="detail-custom-price"
                    value={detailsCustomPrice}
                    onChange={(e) => setDetailsCustomPrice(e.target.value)}
                    placeholder="Auto"
                    className="input min-h-[38px] font-mono text-xs"
                  />
                </div>
              </div>

              {resolvedPrice && (
                <div className="rounded-control border border-hair bg-bg px-3 py-2 text-xs text-muted">
                  Active sell price:{" "}
                  <strong className="font-mono text-ink">
                    {formatSellPriceDisplay(resolvedPrice.formatted)}
                  </strong>{" "}
                  ({resolvedPrice.source === "custom" ? "Custom override" : "Auto markup"})
                </div>
              )}

              <div>
                <label htmlFor="detail-source-url" className="label">
                  Source URL
                </label>
                <input
                  id="detail-source-url"
                  value={detailsSourceUrl}
                  onChange={(e) => setDetailsSourceUrl(e.target.value)}
                  className="input min-h-[38px] text-xs"
                />
              </div>

              <div>
                <label htmlFor="detail-notes" className="label">
                  Specs & notes
                </label>
                <textarea
                  id="detail-notes"
                  rows={4}
                  value={detailsNotes}
                  onChange={(e) => setDetailsNotes(e.target.value)}
                  className="input min-h-[96px] py-2 text-xs"
                />
              </div>

              <div className="flex flex-wrap gap-2">
                <button
                  type="button"
                  disabled={savingDetails}
                  onClick={() => void handleSaveDetails()}
                  className="btn-primary min-h-[36px] flex-1 text-xs"
                >
                  {savingDetails ? <Loader2 size={13} className="animate-spin" /> : <Save size={13} />}
                  <span>Save Details</span>
                </button>
                <button
                  type="button"
                  onClick={() => setCopyModalOpen(true)}
                  className="btn-secondary min-h-[36px] text-xs"
                >
                  <Layers size={13} aria-hidden="true" />
                  <span>Copy to Shop</span>
                </button>
                <button
                  type="button"
                  onClick={() => setResetOpen(true)}
                  className="btn-secondary min-h-[36px] text-xs text-danger-fg"
                >
                  <RotateCcw size={13} aria-hidden="true" />
                  <span>Reset Built</span>
                </button>
              </div>

              <div className="space-y-2.5 border-t border-hair pt-3">
                <div className="flex items-center justify-between gap-2">
                  <div>
                    <div className="font-display text-xs font-bold text-ink">
                      48-Tile Contact Sheet
                    </div>
                    <p className="text-[11px] text-muted">
                      Visual grounding sheet your AI agent inspects for dimensions & specs.
                    </p>
                  </div>
                  <button
                    type="button"
                    disabled={buildingSheet || images.length === 0}
                    onClick={() => void handleBuildContactSheet()}
                    className="btn-secondary min-h-[34px] text-xs"
                  >
                    {buildingSheet ? (
                      <Loader2 size={13} className="animate-spin" />
                    ) : (
                      <FileSpreadsheet size={13} />
                    )}
                    <span>Build Sheet</span>
                  </button>
                </div>

                {contactSheet && (
                  <button
                    type="button"
                    onClick={() =>
                      setLightbox({
                        src: contactSheet.publicUrl,
                        caption: `Contact Sheet (${contactSheet.tilesCount} tiles · ${contactSheet.width}×${contactSheet.height})`,
                      })
                    }
                    className="block w-full cursor-pointer overflow-hidden rounded-control border border-line bg-bg-2"
                  >
                    <img
                      src={contactSheet.publicUrl}
                      alt="48-tile supplier contact sheet"
                      className="max-h-48 w-full object-cover"
                    />
                  </button>
                )}
              </div>
            </section>
          )}
        </div>
      </div>
    );
  };

  if (loading && !product) {
    return (
      <div className="flex flex-1 items-center justify-center gap-2 p-12 text-sm text-muted">
        <Loader2 size={18} className="animate-spin" aria-hidden="true" />
        <span>Loading listing notebook…</span>
      </div>
    );
  }

  if (!product) {
    return (
      <div className="mx-auto max-w-2xl space-y-4 p-8 text-center">
        <ImageIcon size={28} className="mx-auto text-muted" aria-hidden="true" />
        <h1 className="font-display text-xl font-bold text-ink">No listing selected</h1>
        <p className="text-sm text-muted">
          Add a product or choose one from My Products to open the Studio workbench.
        </p>
        <div className="flex justify-center gap-2">
          <Link to="/harvest" className="btn-primary text-xs">
            Add Product
          </Link>
          <Link to="/catalog" className="btn-secondary text-xs">
            Open My Products
          </Link>
        </div>
      </div>
    );
  }

  const listed = isProductListed(product.status);
  const currentIndex = shopProducts.findIndex((p) => p.id === product.id);
  const prevItem = currentIndex > 0 ? shopProducts[currentIndex - 1] : null;
  const nextItem =
    currentIndex >= 0 && currentIndex < shopProducts.length - 1
      ? shopProducts[currentIndex + 1]
      : null;

  return (
    <div className="flex flex-1 flex-col gap-4 p-4 sm:p-6">
      <header className="flex flex-wrap items-center justify-between gap-3 border-b border-hair pb-3">
        <div className="flex min-w-0 items-center gap-2">
          <Link
            to="/catalog"
            className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-control border border-line bg-card text-ink hover:bg-bg-2"
            aria-label="Back to My Products"
          >
            <ArrowLeft size={16} aria-hidden="true" />
          </Link>
          <button
            type="button"
            onClick={() => setRailOpen(true)}
            className="btn-secondary min-h-[36px] px-2.5 text-xs"
          >
            <PanelLeft size={14} aria-hidden="true" />
            <span className="hidden sm:inline">Listings</span>
          </button>
          <div className="flex items-center gap-1">
            <button
              type="button"
              disabled={!prevItem}
              onClick={() => prevItem && navigate(`/studio/${prevItem.id}`)}
              aria-label="Previous listing"
              className="inline-flex h-9 w-8 cursor-pointer items-center justify-center rounded-control border border-hair bg-card text-ink hover:border-line disabled:opacity-40"
            >
              <ChevronLeft size={15} />
            </button>
            <button
              type="button"
              disabled={!nextItem}
              onClick={() => nextItem && navigate(`/studio/${nextItem.id}`)}
              aria-label="Next listing"
              className="inline-flex h-9 w-8 cursor-pointer items-center justify-center rounded-control border border-hair bg-card text-ink hover:border-line disabled:opacity-40"
            >
              <ChevronRight size={15} />
            </button>
          </div>
          <div className="min-w-0 pl-1">
            <div className="flex flex-wrap items-center gap-2">
              <span className="font-mono text-xs font-bold text-accent-text">
                {formatItemNumber(product.item_number)}
              </span>
              {shopProducts.length > 1 && (
                <select
                  value={product.id}
                  onChange={(e) => navigate(`/studio/${e.target.value}`)}
                  aria-label="Switch product"
                  className="max-w-[260px] truncate rounded-control border border-hair bg-bg-2 px-2 py-0.5 text-xs font-bold text-ink"
                >
                  {shopProducts.map((item) => (
                    <option key={item.id} value={item.id}>
                      {formatItemNumber(item.item_number)} {item.title}
                    </option>
                  ))}
                </select>
              )}
            </div>
            <h1 className="truncate font-display text-lg font-bold text-ink">{product.title}</h1>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <label className="inline-flex min-h-[36px] cursor-pointer items-center gap-2 rounded-control border border-line bg-card px-3 text-xs font-bold text-ink">
            <input
              type="checkbox"
              checked={listed}
              onChange={() => void handleToggleListed()}
              className="h-3.5 w-3.5 accent-accent"
            />
            <span>Posted on Etsy</span>
          </label>
          <button
            type="button"
            onClick={() => setFocusModalOpen(true)}
            className="btn-secondary min-h-[36px] px-3 text-xs"
          >
            <Maximize2 size={14} aria-hidden="true" />
            <span>Expand Focus</span>
          </button>
        </div>
      </header>

      {activeProductTask && (
        <div
          role="status"
          className="flex flex-wrap items-center justify-between gap-3 rounded-control border-2 border-line bg-info-bg px-4 py-2.5 text-xs text-info-fg shadow-hard-xs"
        >
          <div className="flex min-w-0 items-center gap-2">
            <Loader2 size={14} className="shrink-0 animate-spin" aria-hidden="true" />
            <div className="min-w-0">
              <span className="font-bold">
                {activeProductTask.status === "processing"
                  ? agentName
                    ? `${agentName} is working`
                    : "Agent working"
                  : agentListening
                    ? "Waking live agent session…"
                    : "Queued for AI agent"}
              </span>
              {activeProductTask.progress_message && (
                <span className="ml-2 text-info-fg/90">
                  — {activeProductTask.progress_message}
                </span>
              )}
            </div>
          </div>
          <div className="flex items-center gap-2">
            <div className="h-2 w-28 overflow-hidden rounded-full border border-line/40 bg-card">
              <div
                className="h-full bg-accent transition-all"
                style={{
                  width: `${Math.max(4, Math.min(100, Math.round(activeProductTask.progress_percent ?? 0)))}%`,
                }}
              />
            </div>
            <span className="font-mono text-[11px] font-bold">
              {Math.max(0, Math.min(100, Math.round(activeProductTask.progress_percent ?? 0)))}%
            </span>
          </div>
        </div>
      )}

      {/* Single persistent host prevents unmounting editor panes when toggling Focus View */}
      <div
        className={
          focusModalOpen
            ? "fixed inset-0 z-40 flex items-center justify-center bg-ink/45 p-3 backdrop-blur-md sm:p-6"
            : "flex min-w-0 flex-1 items-stretch gap-4"
        }
        onClick={focusModalOpen ? () => setFocusModalOpen(false) : undefined}
      >
        <div
          role={focusModalOpen ? "dialog" : undefined}
          aria-modal={focusModalOpen ? true : undefined}
          aria-label={focusModalOpen ? "Expanded listing focus view" : undefined}
          className={
            focusModalOpen
              ? "flex max-h-[92vh] w-full max-w-6xl flex-col overflow-hidden rounded-card border-2 border-line bg-bg shadow-hard-lg"
              : "flex min-w-0 flex-1 flex-col"
          }
          onClick={focusModalOpen ? (e) => e.stopPropagation() : undefined}
        >
          {focusModalOpen ? (
            <div
              key="focus-modal-header"
              className="flex flex-wrap items-center justify-between gap-2 border-b border-hair bg-bg-2 px-5 py-3"
            >
              <div className="flex min-w-0 items-center gap-2">
                <span className="font-mono text-xs font-bold text-accent-text">
                  {formatItemNumber(product.item_number)}
                </span>
                <span className="truncate font-display text-sm font-bold text-ink">
                  {draftTitle || product.title}
                </span>
              </div>
              <button
                type="button"
                data-testid="studio-close-focus-btn"
                onClick={() => setFocusModalOpen(false)}
                className="btn-secondary min-h-[34px] px-3 text-xs"
              >
                <Minimize2 size={14} aria-hidden="true" />
                <span>Close Focus</span>
              </button>
            </div>
          ) : null}

          <div
            key="studio-workspace-host"
            className={
              focusModalOpen ? "flex-1 overflow-y-auto p-4 sm:p-6" : "flex min-w-0 flex-1"
            }
          >
            {renderStudioWorkspace()}
          </div>
        </div>
      </div>

      <ImageLightbox
        src={lightbox?.src ?? null}
        caption={lightbox?.caption}
        onClose={() => setLightbox(null)}
      />

      <CopyToShopModal
        open={copyModalOpen}
        onClose={() => setCopyModalOpen(false)}
        shops={shops}
        activeShopId={activeShop?.id ?? null}
        productLabel={`${formatItemNumber(product.item_number)} ${product.title}`}
        pending={copyPending}
        onConfirm={handleCopyToShop}
      />

      <ListingRailDrawer
        open={railOpen}
        products={shopProducts}
        activeProductId={product.id}
        onClose={() => setRailOpen(false)}
        onProductsChanged={async () => {
          await loadShopList();
          await loadDetail(product.id);
        }}
        onToast={onToast}
      />

      <ConfirmDialog
        open={resetOpen}
        title={`Reset built data for ${formatItemNumber(product.item_number)}?`}
        description="This clears drafts, generated scenes, prompt packs, and queued tasks for this product. Raw supplier photos stay safe."
        confirmLabel="Reset Built"
        tone="danger"
        pending={resetting}
        onConfirm={() => void handleResetProduct()}
        onCancel={() => setResetOpen(false)}
      />

      <ConfirmDialog
        open={deleteSceneTarget !== null}
        title="Delete this scene?"
        description="This permanently removes the scene image and its Gallery Order slot from disk."
        confirmLabel="Delete scene"
        tone="danger"
        onConfirm={() => void handleDeleteSceneConfirm()}
        onCancel={() => setDeleteSceneTarget(null)}
      />
    </div>
  );
}
