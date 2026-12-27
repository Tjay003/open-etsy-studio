import { useEffect, useRef, useState } from "react";
import type {
  AgentTaskKind,
  AgentTaskRecord,
  ContactSheetResponse,
  DraftRecord,
  ListingExportRow,
  ProductDetailResponse,
  ProductFilterStatus,
  ProductImageRecord,
  ProductListItem,
  ProductListResponse,
  PromptPackRecord,
  PromptPackSlot,
  SceneVariantRecord,
  ScrubberResultItem,
  ShopRecord,
  StudioEventPayload,
  StudioStatus,
} from "./types";

export class ApiError extends Error {
  readonly status: number;

  constructor(message: string, status: number) {
    super(message);
    this.name = "ApiError";
    this.status = status;
  }
}

async function parseError(res: Response, fallback: string): Promise<string> {
  const text = await res.text().catch(() => "");
  if (!text) return `${fallback} (HTTP ${res.status})`;
  try {
    const json = JSON.parse(text) as { error?: unknown; message?: unknown };
    if (typeof json.error === "string" && json.error) return json.error;
    if (typeof json.message === "string" && json.message) return json.message;
  } catch {
    // Plain text fallback
  }
  return text.length > 220 ? `${fallback} (HTTP ${res.status})` : text;
}

export async function apiRequest<T>(
  url: string,
  init?: RequestInit,
  fallbackMessage = "Request failed",
): Promise<T> {
  const res = await fetch(url, init);
  if (!res.ok) {
    throw new ApiError(await parseError(res, fallbackMessage), res.status);
  }
  if (res.status === 204) return undefined as T;
  const text = await res.text();
  if (!text) return undefined as T;
  return JSON.parse(text) as T;
}

function jsonInit(method: string, body?: unknown): RequestInit {
  return {
    method,
    headers: { "Content-Type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  };
}

export const studioApi = {
  getStatus: () => apiRequest<StudioStatus>("/api/status", undefined, "Could not load Studio status"),

  completeSetup: (shopId?: string) =>
    apiRequest<{ ok: boolean; setupCompleted?: boolean }>(
      "/api/setup/complete",
      jsonInit("POST", shopId ? { shopId } : {}),
      "Could not complete setup",
    ),

  listShops: async () => {
    const data = await apiRequest<{ shops?: ShopRecord[] } | ShopRecord[]>(
      "/api/shops",
      undefined,
      "Could not load shops",
    );
    return Array.isArray(data) ? data : data.shops ?? [];
  },

  createShop: (payload: Partial<ShopRecord> & { shop_name: string }) =>
    apiRequest<{ shop: ShopRecord }>("/api/shops", jsonInit("POST", payload), "Could not create shop"),

  updateShop: (shopId: string, payload: Partial<ShopRecord>) =>
    apiRequest<{ shop: ShopRecord }>(
      `/api/shops/${encodeURIComponent(shopId)}`,
      jsonInit("PATCH", payload),
      "Could not update shop",
    ),

  activateShop: (shopId: string) =>
    apiRequest<{ ok: boolean; activeShopId?: string; shop?: ShopRecord }>(
      `/api/shops/${encodeURIComponent(shopId)}/activate`,
      jsonInit("POST", {}),
      "Could not switch shop",
    ),

  deleteShop: (shopId: string) =>
    apiRequest<{ ok: boolean }>(
      `/api/shops/${encodeURIComponent(shopId)}`,
      { method: "DELETE" },
      "Could not delete shop",
    ),

  copyShopSlots: (targetShopId: string, sourceShopId: string) =>
    apiRequest<{ shop: ShopRecord }>(
      `/api/shops/${encodeURIComponent(targetShopId)}/copy-slots`,
      jsonInit("POST", { sourceShopId }),
      "Could not copy scene slots",
    ),

  listProducts: (params: { shopId?: string | null; status?: ProductFilterStatus; search?: string }) => {
    const qs = new URLSearchParams();
    if (params.shopId) qs.set("shopId", params.shopId);
    if (params.status && params.status !== "all") qs.set("status", params.status);
    if (params.search?.trim()) qs.set("search", params.search.trim());
    const suffix = qs.toString() ? `?${qs.toString()}` : "";
    return apiRequest<ProductListResponse>(
      `/api/products${suffix}`,
      undefined,
      "Could not load products",
    );
  },

  createProduct: (formData: FormData) =>
    apiRequest<{ product: ProductListItem; images: ProductImageRecord[] }>(
      "/api/products",
      { method: "POST", body: formData },
      "Could not add product",
    ),

  getProduct: (productId: string) =>
    apiRequest<ProductDetailResponse>(
      `/api/products/${encodeURIComponent(productId)}`,
      undefined,
      "Could not load product",
    ),

  updateProduct: (productId: string, payload: Record<string, unknown>) =>
    apiRequest<{ product: ProductListItem }>(
      `/api/products/${encodeURIComponent(productId)}`,
      jsonInit("PATCH", payload),
      "Could not update product",
    ),

  deleteProduct: (productId: string) =>
    apiRequest<{ ok: boolean }>(
      `/api/products/${encodeURIComponent(productId)}`,
      { method: "DELETE" },
      "Could not delete product",
    ),

  bulkSetListed: (productIds: string[], listed: boolean) =>
    apiRequest<{ ok: boolean; updated?: number }>(
      "/api/products/bulk-listed",
      jsonInit("POST", { productIds, listed }),
      "Could not update listed status",
    ),

  bulkSetTrashed: (productIds: string[], trashed: boolean) =>
    apiRequest<{ ok: boolean; updated?: number }>(
      "/api/products/bulk-trash",
      jsonInit("POST", { productIds, trashed }),
      "Could not update trash status",
    ),

  bulkDelete: (productIds: string[]) =>
    apiRequest<{ ok: boolean; deleted?: number }>(
      "/api/products/bulk-delete",
      jsonInit("POST", { productIds }),
      "Could not permanently delete products",
    ),

  resetBuilt: (shopId: string, productIds?: string[]) =>
    apiRequest<{ ok: boolean; resetCount?: number }>(
      "/api/products/reset-built",
      jsonInit("POST", productIds && productIds.length > 0 ? { shopId, productIds } : { shopId }),
      "Could not reset built records",
    ),

  cloneToShop: (productId: string, targetShopId: string) =>
    apiRequest<{ product: ProductListItem }>(
      `/api/products/${encodeURIComponent(productId)}/clone-to-shop`,
      jsonInit("POST", { targetShopId }),
      "Could not copy product to shop",
    ),

  buildContactSheet: (productId: string) =>
    apiRequest<ContactSheetResponse>(
      `/api/products/${encodeURIComponent(productId)}/contact-sheet`,
      jsonInit("POST", {}),
      "Could not build contact sheet",
    ),

  getExportListingData: async (productIds: string[]) => {
    const data = await apiRequest<{ rows?: ListingExportRow[] } | ListingExportRow[]>(
      "/api/export/listing-data",
      jsonInit("POST", { productIds }),
      "Could not prepare export data",
    );
    return Array.isArray(data) ? data : data.rows ?? [];
  },

  createDraft: (
    productId: string,
    payload: {
      title: string;
      description: string;
      tags: string[];
      category: string;
      created_by?: string;
    },
  ) =>
    apiRequest<{ draft: DraftRecord }>(
      `/api/products/${encodeURIComponent(productId)}/drafts`,
      jsonInit("POST", payload),
      "Could not save draft",
    ),

  updateDraft: (
    productId: string,
    draftId: string,
    payload: {
      title?: string;
      description?: string;
      tags?: string[];
      category?: string;
    },
  ) =>
    apiRequest<{ draft: DraftRecord }>(
      `/api/products/${encodeURIComponent(productId)}/drafts/${encodeURIComponent(draftId)}`,
      jsonInit("PATCH", payload),
      "Could not update draft",
    ),

  approveDraft: (productId: string, draftId: string) =>
    apiRequest<{ draft: DraftRecord; product?: ProductListItem }>(
      `/api/products/${encodeURIComponent(productId)}/drafts/${encodeURIComponent(draftId)}/approve`,
      jsonInit("POST", {}),
      "Could not approve draft",
    ),

  uploadSceneFiles: async (productId: string, files: File[]) => {
    const formData = new FormData();
    for (const file of files) formData.append("files", file);
    const data = await apiRequest<{ variant?: SceneVariantRecord; variants?: SceneVariantRecord[] }>(
      `/api/products/${encodeURIComponent(productId)}/scenes/upload`,
      { method: "POST", body: formData },
      "Could not scrub and save scene",
    );
    if (Array.isArray(data.variants)) return data.variants;
    return data.variant ? [data.variant] : [];
  },

  updateScene: (
    productId: string,
    variantId: string,
    payload: { approved?: boolean; alt_text?: string | null; position?: number | null; preset_key?: string | null },
  ) =>
    apiRequest<{ variant: SceneVariantRecord }>(
      `/api/products/${encodeURIComponent(productId)}/scenes/${encodeURIComponent(variantId)}`,
      jsonInit("PATCH", payload),
      "Could not update scene",
    ),

  reorderScenes: (productId: string, orderedIds: string[]) =>
    apiRequest<{ ok?: boolean; variants?: SceneVariantRecord[] }>(
      `/api/products/${encodeURIComponent(productId)}/scenes/order`,
      jsonInit("PUT", { orderedIds }),
      "Could not reorder gallery",
    ),

  deleteScene: (productId: string, variantId: string) =>
    apiRequest<{ ok: boolean }>(
      `/api/products/${encodeURIComponent(productId)}/scenes/${encodeURIComponent(variantId)}`,
      { method: "DELETE" },
      "Could not delete scene",
    ),

  savePromptPack: (
    productId: string,
    payload: { mode?: string; flow_reference_image_id?: string | null; prompts: PromptPackSlot[] },
  ) =>
    apiRequest<{ promptPack: PromptPackRecord }>(
      `/api/products/${encodeURIComponent(productId)}/prompt-pack`,
      jsonInit("PUT", payload),
      "Could not save prompt pack",
    ),

  listTasks: async (params?: { shopId?: string | null; status?: string | null }) => {
    const qs = new URLSearchParams();
    if (params?.shopId) qs.set("shopId", params.shopId);
    if (params?.status) qs.set("status", params.status);
    const suffix = qs.toString() ? `?${qs.toString()}` : "";
    const data = await apiRequest<{ tasks?: AgentTaskRecord[] } | AgentTaskRecord[]>(
      `/api/tasks${suffix}`,
      undefined,
      "Could not load agent queue",
    );
    return Array.isArray(data) ? data : data.tasks ?? [];
  },

  enqueueTasks: (payload: { shopId: string; productIds: string[]; kind: AgentTaskKind }) =>
    apiRequest<{ tasks?: AgentTaskRecord[]; queued?: number }>(
      "/api/tasks",
      jsonInit("POST", payload),
      "Could not queue tasks for agent",
    ),

  cancelAllTasks: (shopId?: string) =>
    apiRequest<{ ok: boolean; cancelled?: number }>(
      "/api/tasks/cancel-all",
      jsonInit("POST", shopId ? { shopId } : {}),
      "Could not cancel queued tasks",
    ),

  clearTaskHistory: (shopId?: string) =>
    apiRequest<{ ok: boolean; deleted?: number }>(
      shopId ? `/api/tasks/history?shopId=${encodeURIComponent(shopId)}` : "/api/tasks/history",
      { method: "DELETE" },
      "Could not clear task history",
    ),

  scrubFiles: async (files: File[]) => {
    const formData = new FormData();
    for (const file of files) formData.append("files", file);
    const data = await apiRequest<{ results: ScrubberResultItem[] }>(
      "/api/scrubber/scrub",
      { method: "POST", body: formData },
      "Could not scrub image metadata",
    );
    return data.results ?? [];
  },

  fetchBytes: async (path: string): Promise<Uint8Array> => {
    const res = await fetch(path);
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return new Uint8Array(await res.arrayBuffer());
  },
};

export function useStudioEvents(onEvent: (event: StudioEventPayload) => void) {
  const [connected, setConnected] = useState(false);
  const handlerRef = useRef(onEvent);

  useEffect(() => {
    handlerRef.current = onEvent;
  }, [onEvent]);

  useEffect(() => {
    if (typeof EventSource === "undefined") return;
    const es = new EventSource("/api/events");

    es.onopen = () => setConnected(true);
    es.onerror = () => setConnected(false);
    es.onmessage = (msg) => {
      try {
        const parsed = JSON.parse(msg.data) as StudioEventPayload;
        if (parsed && typeof parsed.type === "string") {
          handlerRef.current(parsed);
        }
      } catch {
        // Ignore heartbeat comments or malformed frames
      }
    };

    return () => {
      setConnected(false);
      es.close();
    };
  }, []);

  return { connected };
}
