import { useEffect, useRef, useState, type ChangeEvent } from "react";
import { Link } from "react-router-dom";
import {
  ArrowDown,
  ArrowUp,
  Check,
  ImagePlus,
  Loader2,
  Plus,
  RotateCcw,
  Save,
  Sparkles,
  Trash2,
  X,
} from "lucide-react";
import {
  cloneSceneSlots,
  DEFAULT_SCENE_SLOTS,
  DEFAULT_SHOP_RULES,
  ETSY_6_SCENE_SLOTS,
  formatSellPriceDisplay,
  normalizePricingRounding,
  resolveListingPrice,
  type PricingRounding,
  type SceneSlotConfig,
} from "@open-etsy-studio/core/browser";
import { studioApi } from "../lib/api";
import { buildAgentThemeAnalyzePrompt } from "../lib/prompts";
import { parseSceneSlots, type ShopRecord } from "../lib/types";
import { ConfirmDialog } from "../components/ConfirmDialog";

export interface ShopRulesPageProps {
  shops: ShopRecord[];
  activeShop: ShopRecord | null;
  agentListening?: boolean;
  onSelectShop: (shopId: string) => Promise<void>;
  onStatusRefresh: () => Promise<void>;
  onToast: (toast: { tone: "ok" | "info" | "error"; title: string; detail?: string }) => void;
}

export function ShopRulesPage({
  shops,
  activeShop,
  agentListening = false,
  onSelectShop,
  onStatusRefresh,
  onToast,
}: ShopRulesPageProps) {
  const [form, setForm] = useState({
    shop_name: "",
    tagline: "",
    niche: "",
    voice: "",
    brand_profile: "",
    seo_rules: "",
    formatting_rules: "",
    description_structure: "",
    banned_language: "",
    policy_footer: "",
    require_policy_footer: false,
    scene_design_theme: "",
    pricing_markup_multiplier: "2.5",
    pricing_rounding: "99" as PricingRounding,
    next_item_number: "1",
  });
  const [slots, setSlots] = useState<SceneSlotConfig[]>(DEFAULT_SCENE_SLOTS.map((s) => ({ ...s })));
  const [saving, setSaving] = useState(false);
  const [newShopName, setNewShopName] = useState("");
  const [creating, setCreating] = useState(false);
  const [deleteOpen, setDeleteOpen] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [resetDefaultsOpen, setResetDefaultsOpen] = useState(false);

  const [analyzingTheme, setAnalyzingTheme] = useState(false);
  const [analyzingSlotId, setAnalyzingSlotId] = useState<string | null>(null);
  const [uploadingTemplateSlotId, setUploadingTemplateSlotId] = useState<string | null>(null);
  const [inspoPromptFallback, setInspoPromptFallback] = useState<string | null>(null);
  const [copiedNotice, setCopiedNotice] = useState<string | null>(null);

  const globalInspoRef = useRef<HTMLInputElement>(null);
  const slotInspoRef = useRef<HTMLInputElement>(null);
  const slotTemplateRef = useRef<HTMLInputElement>(null);
  const pendingSlotIdRef = useRef<string | null>(null);
  const activeShopRef = useRef<ShopRecord | null>(activeShop);
  activeShopRef.current = activeShop;
  const activeShopId = activeShop?.id ?? null;

  useEffect(() => {
    const shop = activeShopRef.current;
    if (!shop) return;
    setForm({
      shop_name: shop.shop_name ?? "",
      tagline: shop.tagline ?? "",
      niche: shop.niche ?? "",
      voice: shop.voice?.trim() ? shop.voice : DEFAULT_SHOP_RULES.voice,
      brand_profile: shop.brand_profile ?? "",
      seo_rules: shop.seo_rules?.trim() ? shop.seo_rules : DEFAULT_SHOP_RULES.seo_rules,
      formatting_rules: shop.formatting_rules?.trim()
        ? shop.formatting_rules
        : DEFAULT_SHOP_RULES.formatting_rules,
      description_structure: shop.description_structure?.trim()
        ? shop.description_structure
        : DEFAULT_SHOP_RULES.description_structure,
      banned_language: shop.banned_language?.trim()
        ? shop.banned_language
        : DEFAULT_SHOP_RULES.banned_language,
      policy_footer: shop.policy_footer ?? "",
      require_policy_footer: Boolean(shop.require_policy_footer),
      scene_design_theme: shop.scene_design_theme?.trim()
        ? shop.scene_design_theme
        : DEFAULT_SHOP_RULES.scene_design_theme,
      pricing_markup_multiplier:
        shop.pricing_markup_multiplier != null
          ? String(shop.pricing_markup_multiplier)
          : "",
      pricing_rounding: normalizePricingRounding(shop.pricing_rounding),
      next_item_number: String(shop.next_item_number ?? 1),
    });
    const parsed = parseSceneSlots(shop);
    setSlots(parsed.length > 0 ? parsed : DEFAULT_SCENE_SLOTS.map((s) => ({ ...s })));
    setCopiedNotice(null);
    setInspoPromptFallback(null);
  }, [activeShopId]);

  const handleSave = async () => {
    if (!activeShop) return;
    setSaving(true);
    try {
      const mult = Number(form.pricing_markup_multiplier);
      const nextNum = Number(form.next_item_number);
      await studioApi.updateShop(activeShop.id, {
        shop_name: form.shop_name.trim(),
        tagline: form.tagline.trim(),
        niche: form.niche.trim(),
        voice: form.voice.trim(),
        brand_profile: form.brand_profile.trim(),
        seo_rules: form.seo_rules.trim(),
        formatting_rules: form.formatting_rules.trim(),
        description_structure: form.description_structure.trim(),
        banned_language: form.banned_language.trim(),
        policy_footer: form.policy_footer.trim(),
        require_policy_footer: form.require_policy_footer,
        scene_design_theme: form.scene_design_theme.trim(),
        pricing_markup_multiplier:
          form.pricing_markup_multiplier.trim() && Number.isFinite(mult) && mult > 0 ? mult : null,
        pricing_rounding: form.pricing_rounding,
        next_item_number: Number.isInteger(nextNum) && nextNum >= 1 ? nextNum : 1,
        scene_slots: slots,
        scene_slots_json: JSON.stringify(slots),
      });
      await onStatusRefresh();
      setCopiedNotice(null);
      onToast({ tone: "ok", title: "Shop rules saved" });
    } catch (err: unknown) {
      onToast({
        tone: "error",
        title: "Save failed",
        detail: err instanceof Error ? err.message : undefined,
      });
    } finally {
      setSaving(false);
    }
  };

  const handleCreateShop = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newShopName.trim()) return;
    setCreating(true);
    try {
      const res = await studioApi.createShop({
        shop_name: newShopName.trim(),
        ...DEFAULT_SHOP_RULES,
        pricing_markup_multiplier: 2.5,
        pricing_rounding: "99",
        scene_slots: DEFAULT_SCENE_SLOTS.map((s) => ({ ...s })),
        scene_slots_json: JSON.stringify(DEFAULT_SCENE_SLOTS),
      });
      setNewShopName("");
      await onSelectShop(res.shop.id);
      await onStatusRefresh();
      onToast({ tone: "ok", title: `Created shop "${res.shop.shop_name}"` });
    } catch (err: unknown) {
      onToast({
        tone: "error",
        title: "Could not create shop",
        detail: err instanceof Error ? err.message : undefined,
      });
    } finally {
      setCreating(false);
    }
  };

  const handleDeleteShop = async () => {
    if (!activeShop || shops.length <= 1) return;
    setDeleting(true);
    try {
      await studioApi.deleteShop(activeShop.id);
      setDeleteOpen(false);
      await onStatusRefresh();
      onToast({ tone: "ok", title: `Deleted "${activeShop.shop_name}"` });
    } catch (err: unknown) {
      onToast({
        tone: "error",
        title: "Delete failed",
        detail: err instanceof Error ? err.message : undefined,
      });
    } finally {
      setDeleting(false);
    }
  };

  const updateSlot = (id: string, patch: Partial<SceneSlotConfig>) => {
    setSlots((prev) => prev.map((s) => (s.id === id ? { ...s, ...patch } : s)));
  };

  const moveSlot = (index: number, delta: -1 | 1) => {
    const nextIdx = index + delta;
    if (nextIdx < 0 || nextIdx >= slots.length) return;
    setSlots((prev) => {
      const copy = [...prev];
      const [item] = copy.splice(index, 1);
      copy.splice(nextIdx, 0, item);
      return copy;
    });
  };

  const addSceneSlot = () => {
    if (slots.length >= 10) return;
    const n = slots.length + 1;
    setSlots((prev) => [
      ...prev,
      {
        id: `scene-${Date.now().toString(36).slice(-4)}-${n}`,
        label: `Custom Scene ${n}`,
        mode: "auto",
        prompt: "",
        enabled: true,
      },
    ]);
  };

  const removeSlot = (id: string) => {
    if (slots.length <= 1) return;
    setSlots((prev) => prev.filter((s) => s.id !== id));
  };

  const handleInspoUpload = async (
    event: ChangeEvent<HTMLInputElement>,
    slotId?: string | null,
  ) => {
    const files = Array.from(event.target.files ?? []);
    event.target.value = "";
    if (!activeShop || files.length === 0) return;
    if (files.length > 4) {
      onToast({ tone: "error", title: "Select up to 4 inspiration images" });
      return;
    }

    if (slotId) setAnalyzingSlotId(slotId);
    else setAnalyzingTheme(true);
    try {
      const res = await studioApi.analyzeShopTheme(activeShop.id, files, slotId);
      const slotLabel = slotId ? slots.find((s) => s.id === slotId)?.label : null;
      const fallback = buildAgentThemeAnalyzePrompt(
        activeShop.shop_name,
        res.imagePaths,
        slotLabel,
      );
      setInspoPromptFallback(fallback);
      onToast({
        tone: "ok",
        title: agentListening
          ? "Sent inspo image(s) to live agent"
          : "Queued inspo analysis task",
        detail: `${files.length} image(s) saved locally. Check the Agent Queue or copy the fallback prompt.`,
      });
    } catch (err: unknown) {
      onToast({
        tone: "error",
        title: "Inspo upload failed",
        detail: err instanceof Error ? err.message : undefined,
      });
    } finally {
      setAnalyzingTheme(false);
      setAnalyzingSlotId(null);
      pendingSlotIdRef.current = null;
    }
  };

  const handleTemplateUpload = async (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    const slotId = pendingSlotIdRef.current;
    event.target.value = "";
    if (!activeShop || !file || !slotId) return;

    setUploadingTemplateSlotId(slotId);
    try {
      const uploaded = await studioApi.uploadSlotTemplate(activeShop.id, slotId, file);
      updateSlot(slotId, {
        templateImageKey: uploaded.key,
        templateImageName: uploaded.fileName,
      });
      onToast({
        tone: "ok",
        title: "Template image attached",
        detail: "Click Save Shop Rules to persist this slot template.",
      });
    } catch (err: unknown) {
      onToast({
        tone: "error",
        title: "Template upload failed",
        detail: err instanceof Error ? err.message : undefined,
      });
    } finally {
      setUploadingTemplateSlotId(null);
      pendingSlotIdRef.current = null;
    }
  };

  const siblingShops = shops.filter((s) => s.id !== activeShop?.id);
  const enabledSlotCount = slots.filter((s) => s.enabled && s.label.trim()).length;
  const parsedMult = Number(form.pricing_markup_multiplier);
  const previewPrice = resolveListingPrice({
    quotationPrice: "18.50",
    markupMultiplier:
      form.pricing_markup_multiplier.trim() && Number.isFinite(parsedMult) && parsedMult > 0
        ? parsedMult
        : null,
    rounding: form.pricing_rounding,
  });

  const handleResetToDefaults = () => {
    setForm((f) => ({
      ...f,
      voice: DEFAULT_SHOP_RULES.voice,
      seo_rules: DEFAULT_SHOP_RULES.seo_rules,
      banned_language: DEFAULT_SHOP_RULES.banned_language,
      description_structure: DEFAULT_SHOP_RULES.description_structure,
      formatting_rules: DEFAULT_SHOP_RULES.formatting_rules,
      scene_design_theme: DEFAULT_SHOP_RULES.scene_design_theme,
    }));
    setResetDefaultsOpen(false);
    onToast({
      tone: "info",
      title: "Universal defaults loaded",
      detail: "Click Save Shop Rules to apply. Your shop identity, policy footer, pricing, and scene slots were kept.",
    });
  };

  const hasUnsavedChanges = Boolean(
    activeShop &&
      (form.shop_name !== (activeShop.shop_name ?? "") ||
        form.tagline !== (activeShop.tagline ?? "") ||
        form.niche !== (activeShop.niche ?? "") ||
        form.voice !== (activeShop.voice ?? "") ||
        form.brand_profile !== (activeShop.brand_profile ?? "") ||
        form.seo_rules !== (activeShop.seo_rules ?? "") ||
        form.formatting_rules !== (activeShop.formatting_rules ?? "") ||
        form.description_structure !== (activeShop.description_structure ?? "") ||
        form.banned_language !== (activeShop.banned_language ?? "") ||
        form.policy_footer !== (activeShop.policy_footer ?? "") ||
        form.require_policy_footer !== Boolean(activeShop.require_policy_footer) ||
        form.scene_design_theme !== (activeShop.scene_design_theme ?? "") ||
        form.pricing_markup_multiplier !==
          (activeShop.pricing_markup_multiplier != null
            ? String(activeShop.pricing_markup_multiplier)
            : "") ||
        form.pricing_rounding !== normalizePricingRounding(activeShop.pricing_rounding) ||
        form.next_item_number !== String(activeShop.next_item_number ?? 1) ||
        JSON.stringify(slots) !== JSON.stringify(parseSceneSlots(activeShop))),
  );

  return (
    <div className="mx-auto w-full max-w-[1280px] space-y-6 p-6 pb-24">
      <header className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <p className="mono-head">Multi-Shop Rules</p>
          <h1 className="font-display text-2xl font-bold text-ink">Shop Rules & Blueprints</h1>
          <p className="mt-1 text-sm text-muted">
            Configure distinct brand voices, SEO guardrails, pricing rules, item numbering, and
            1–10 scene slots per Etsy shop.
          </p>
        </div>
      </header>

      <div className="grid gap-6 lg:grid-cols-[300px_1fr]">
        {/* Left Sidebar: Shops List + Add Shop */}
        <div className="space-y-4">
          <ul className="space-y-2.5" aria-label="Shop profiles">
            {shops.map((shop) => {
              const active = shop.id === activeShop?.id;
              return (
                <li key={shop.id}>
                  <button
                    type="button"
                    aria-current={active ? "true" : undefined}
                    onClick={() => void onSelectShop(shop.id)}
                    className={`card flex w-full cursor-pointer items-center gap-3 p-3 text-left transition ${
                      active
                        ? "bg-accent text-accent-on shadow-hard-md"
                        : "hover:border-line hover:bg-bg-2"
                    }`}
                  >
                    <span className="grid h-10 w-10 shrink-0 place-items-center rounded-control border-2 border-line bg-card font-display text-xs font-bold text-ink">
                      {shop.shop_name.slice(0, 2).toUpperCase()}
                    </span>
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-sm font-bold">{shop.shop_name}</span>
                      <span className="font-mono text-[11px] opacity-85">
                        next #{String(shop.next_item_number ?? 1).padStart(3, "0")}
                      </span>
                    </span>
                  </button>
                </li>
              );
            })}
          </ul>

          <form
            onSubmit={(e) => void handleCreateShop(e)}
            className="space-y-2 rounded-card border-2 border-dashed border-hair bg-bg-2 p-4"
          >
            <label htmlFor="new-shop-name" className="label">
              New shop name
            </label>
            <input
              id="new-shop-name"
              value={newShopName}
              onChange={(e) => setNewShopName(e.target.value)}
              placeholder="e.g. Birch & Clay"
              className="input min-h-[38px] text-xs"
            />
            <button
              type="submit"
              disabled={creating || !newShopName.trim()}
              className="btn-secondary min-h-[36px] w-full border-dashed text-xs shadow-none"
            >
              <Plus size={14} aria-hidden="true" />
              <span>{creating ? "Creating…" : "New shop profile"}</span>
            </button>
          </form>

          {activeShop && shops.length > 1 && (
            <button
              type="button"
              onClick={() => setDeleteOpen(true)}
              className="inline-flex w-full cursor-pointer items-center justify-center gap-1.5 rounded-control border border-danger-fg/40 bg-danger-bg px-3 py-2 text-xs font-bold text-danger-fg hover:border-danger-fg"
            >
              <Trash2 size={13} aria-hidden="true" />
              Delete &quot;{activeShop.shop_name}&quot;
            </button>
          )}
        </div>

        {/* Right Form */}
        {activeShop && (
          <div className="space-y-5">
            <section className="card space-y-4 p-5">
              <div className="flex flex-wrap items-center justify-between gap-2 border-b border-hair pb-3">
                <h2 className="font-display text-lg font-bold text-ink">{activeShop.shop_name}</h2>
                <span className="chip border-hair bg-bg-2 font-mono text-[11px]">
                  next #{String(form.next_item_number || 1).padStart(3, "0")}
                </span>
              </div>

              <div className="grid gap-4 sm:grid-cols-2">
                <div>
                  <label htmlFor="shop-name" className="label">
                    Shop name
                  </label>
                  <input
                    id="shop-name"
                    value={form.shop_name}
                    onChange={(e) => setForm((f) => ({ ...f, shop_name: e.target.value }))}
                    className="input"
                  />
                </div>
                <div>
                  <label htmlFor="shop-tagline" className="label">
                    Tagline
                  </label>
                  <input
                    id="shop-tagline"
                    value={form.tagline}
                    onChange={(e) => setForm((f) => ({ ...f, tagline: e.target.value }))}
                    placeholder="Short storefront positioning line"
                    className="input"
                  />
                </div>
              </div>

              <div>
                <label htmlFor="shop-niche" className="label">
                  Niche / category focus
                </label>
                <input
                  id="shop-niche"
                  value={form.niche}
                  onChange={(e) => setForm((f) => ({ ...f, niche: e.target.value }))}
                  placeholder="e.g. Minimalist desk lamps & planters"
                  className="input"
                />
              </div>

              <div>
                <label htmlFor="shop-brand-profile" className="label">
                  Brand profile &amp; target buyer
                </label>
                <textarea
                  id="shop-brand-profile"
                  rows={2}
                  value={form.brand_profile}
                  onChange={(e) => setForm((f) => ({ ...f, brand_profile: e.target.value }))}
                  placeholder="Who this shop serves, positioning, and key buyer priorities."
                  className="input min-h-[70px] py-2 text-xs"
                />
              </div>

              <div>
                <label htmlFor="shop-voice" className="label">
                  Brand voice
                </label>
                <textarea
                  id="shop-voice"
                  rows={2}
                  value={form.voice}
                  onChange={(e) => setForm((f) => ({ ...f, voice: e.target.value }))}
                  placeholder="Talk like a friend who checked the product in hand. Short sentences. No hype words."
                  className="input min-h-[70px] py-2 text-xs"
                />
              </div>

              <div className="grid gap-4 sm:grid-cols-2">
                <div>
                  <label htmlFor="shop-seo" className="label">
                    SEO title, tags &amp; category rules
                  </label>
                  <textarea
                    id="shop-seo"
                    rows={4}
                    value={form.seo_rules}
                    onChange={(e) => setForm((f) => ({ ...f, seo_rules: e.target.value }))}
                    placeholder={"Front-load buyer search terms\nUse 13 multi-word long-tail tags\nPick the most specific Etsy category"}
                    className="input min-h-[96px] py-2 text-xs"
                  />
                </div>
                <div>
                  <label htmlFor="shop-banned" className="label">
                    Banned language (one phrase per line)
                  </label>
                  <textarea
                    id="shop-banned"
                    rows={4}
                    value={form.banned_language}
                    onChange={(e) => setForm((f) => ({ ...f, banned_language: e.target.value }))}
                    placeholder={"best quality\n100% brand new\nelevate your space"}
                    className="input min-h-[96px] py-2 text-xs"
                  />
                </div>
              </div>

              {/* Policy Footer + Required toggle */}
              <div>
                <div className="mb-1 flex flex-wrap items-center justify-between gap-2">
                  <label htmlFor="shop-footer" className="text-xs font-bold text-ink">
                    Policy footer
                  </label>
                  <label className="inline-flex cursor-pointer items-center gap-2 text-xs font-semibold text-ink">
                    <input
                      type="checkbox"
                      checked={form.require_policy_footer}
                      onChange={(e) =>
                        setForm((f) => ({ ...f, require_policy_footer: e.target.checked }))
                      }
                      className="h-4 w-4 accent-accent"
                    />
                    Required on every listing
                  </label>
                </div>
                <textarea
                  id="shop-footer"
                  rows={2}
                  value={form.policy_footer}
                  onChange={(e) => setForm((f) => ({ ...f, policy_footer: e.target.value }))}
                  className="input min-h-[70px] py-2 text-xs"
                />
              </div>

              {/* Google Sheets Webhook link row */}
              <div className="flex flex-wrap items-center justify-between gap-2 rounded-control border border-hair bg-bg-2 px-4 py-3 text-xs">
                <div>
                  <span className="font-bold text-ink">Google Sheets webhook</span>
                  <span className="ml-2 font-mono text-[11px] text-muted">
                    {activeShop.google_sheets_webhook_url ? "Configured" : "Not configured"}
                  </span>
                </div>
                <Link to="/sheets" className="font-bold text-accent-text hover:underline">
                  Manage webhook on Export &amp; Sheets →
                </Link>
              </div>
            </section>

            {/* Scene Design Theme + 1-10 Slots Blueprint */}
            <section className="card space-y-4 p-5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex flex-wrap items-center gap-2">
                  <h2 className="font-display text-base font-bold text-ink">
                    Scene Design Theme &amp; Slots Blueprint
                  </h2>
                  <span className="chip border-line bg-bg-2 font-mono text-[11px]">
                    {enabledSlotCount} / 10 active
                  </span>
                </div>
                <div className="flex flex-wrap items-center gap-1.5">
                  <input
                    ref={globalInspoRef}
                    type="file"
                    accept="image/*"
                    multiple
                    className="hidden"
                    onChange={(e) => void handleInspoUpload(e, null)}
                  />
                  <button
                    type="button"
                    disabled={analyzingTheme}
                    onClick={() => globalInspoRef.current?.click()}
                    className="btn-secondary min-h-[32px] px-2.5 text-[11px]"
                  >
                    {analyzingTheme ? (
                      <Loader2 size={12} className="animate-spin" />
                    ) : (
                      <Sparkles size={12} />
                    )}
                    <span>{analyzingTheme ? "Analyzing…" : "Analyze Inspo ($0 Agent)"}</span>
                  </button>
                </div>
              </div>

              <div>
                <label htmlFor="shop-scene-theme" className="label">
                  Global Scene Design Theme / Inspo Baseline
                </label>
                <textarea
                  id="shop-scene-theme"
                  rows={2}
                  value={form.scene_design_theme}
                  onChange={(e) =>
                    setForm((f) => ({ ...f, scene_design_theme: e.target.value }))
                  }
                  placeholder="e.g. Warm morning sunlight, oak tabletop, travertine stone, linen accents, soft editorial shadows."
                  className="input min-h-[68px] py-2 text-xs"
                />
              </div>

              {inspoPromptFallback && (
                <div className="space-y-1.5 rounded-control border border-line bg-info-bg p-3 text-xs text-info-fg">
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-bold">
                      Inspo photos saved locally &amp; queued for your agent
                    </span>
                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        onClick={async () => {
                          await navigator.clipboard.writeText(inspoPromptFallback).catch(() => {});
                          onToast({ tone: "ok", title: "Inspo analysis prompt copied" });
                        }}
                        className="cursor-pointer font-bold underline"
                      >
                        Copy prompt
                      </button>
                      <button
                        type="button"
                        onClick={() => setInspoPromptFallback(null)}
                        aria-label="Dismiss inspo prompt"
                        className="cursor-pointer"
                      >
                        <X size={13} />
                      </button>
                    </div>
                  </div>
                  <pre className="max-h-28 overflow-auto whitespace-pre-wrap rounded bg-card/60 p-2 font-mono text-[10px] text-ink">
                    {inspoPromptFallback}
                  </pre>
                </div>
              )}

              {/* Hidden file inputs for per-slot inspo & template */}
              <input
                ref={slotInspoRef}
                type="file"
                accept="image/*"
                multiple
                className="hidden"
                onChange={(e) => void handleInspoUpload(e, pendingSlotIdRef.current)}
              />
              <input
                ref={slotTemplateRef}
                type="file"
                accept="image/*"
                className="hidden"
                onChange={(e) => void handleTemplateUpload(e)}
              />

              <div className="flex flex-wrap items-center justify-between gap-2 border-t border-hair pt-3">
                <div className="flex flex-wrap items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() => setSlots(cloneSceneSlots(DEFAULT_SCENE_SLOTS))}
                    className="btn-secondary min-h-[32px] px-2.5 text-[11px]"
                  >
                    Default (4)
                  </button>
                  <button
                    type="button"
                    onClick={() => setSlots(cloneSceneSlots(ETSY_6_SCENE_SLOTS))}
                    className="btn-secondary min-h-[32px] px-2.5 text-[11px]"
                  >
                    Etsy Full (6)
                  </button>
                  {siblingShops.length > 0 && (
                    <select
                      aria-label="Copy scene slots from another shop"
                      value=""
                      onChange={(e) => {
                        const source = siblingShops.find((s) => s.id === e.target.value);
                        if (!source) return;
                        const cloned = cloneSceneSlots(parseSceneSlots(source));
                        setSlots(cloned);
                        setCopiedNotice(
                          `Copied ${cloned.length} slots from ${source.shop_name} — click Save Shop Rules to apply.`,
                        );
                      }}
                      className="h-8 cursor-pointer rounded-control border border-line bg-card px-2.5 text-[11px] font-bold text-ink"
                    >
                      <option value="">Copy from shop…</option>
                      {siblingShops.map((s) => (
                        <option key={s.id} value={s.id}>
                          {s.shop_name} ({parseSceneSlots(s).length})
                        </option>
                      ))}
                    </select>
                  )}
                </div>
                <button
                  type="button"
                  disabled={slots.length >= 10}
                  onClick={addSceneSlot}
                  className="btn-primary min-h-[32px] px-2.5 text-[11px]"
                >
                  <Plus size={12} aria-hidden="true" />
                  <span>Add Scene</span>
                </button>
              </div>

              <div className="space-y-2.5">
                {slots.map((slot, idx) => (
                  <div
                    key={slot.id}
                    className={`space-y-2 rounded-control border border-hair bg-bg p-3 ${
                      slot.enabled ? "" : "opacity-60"
                    }`}
                  >
                    <div className="flex flex-wrap items-center gap-2">
                      <input
                        type="checkbox"
                        aria-label={`Enable ${slot.label || `Scene ${idx + 1}`}`}
                        checked={slot.enabled}
                        onChange={(e) => updateSlot(slot.id, { enabled: e.target.checked })}
                        className="h-4 w-4 accent-accent"
                      />
                      <span className="font-mono text-xs font-bold text-muted">#{idx + 1}</span>
                      <input
                        value={slot.label}
                        onChange={(e) => updateSlot(slot.id, { label: e.target.value })}
                        placeholder="Scene name"
                        className="input min-h-[34px] min-w-[160px] flex-1 py-1 text-xs font-bold"
                      />
                      <div className="inline-flex overflow-hidden rounded-control border border-line bg-bg-2">
                        <button
                          type="button"
                          onClick={() => updateSlot(slot.id, { mode: "auto" })}
                          className={`cursor-pointer px-2.5 py-1 text-[11px] font-bold ${
                            slot.mode === "auto" ? "bg-ink text-bg" : "text-ink hover:bg-bg"
                          }`}
                        >
                          Auto
                        </button>
                        <button
                          type="button"
                          onClick={() => updateSlot(slot.id, { mode: "custom" })}
                          className={`cursor-pointer border-l border-line px-2.5 py-1 text-[11px] font-bold ${
                            slot.mode === "custom" ? "bg-ink text-bg" : "text-ink hover:bg-bg"
                          }`}
                        >
                          Custom
                        </button>
                      </div>
                      <div className="flex items-center gap-1">
                        <button
                          type="button"
                          aria-label={`Move ${slot.label} up`}
                          disabled={idx === 0}
                          onClick={() => moveSlot(idx, -1)}
                          className="inline-flex h-7 w-7 cursor-pointer items-center justify-center rounded border border-hair bg-card text-ink disabled:opacity-40"
                        >
                          <ArrowUp size={12} />
                        </button>
                        <button
                          type="button"
                          aria-label={`Move ${slot.label} down`}
                          disabled={idx === slots.length - 1}
                          onClick={() => moveSlot(idx, 1)}
                          className="inline-flex h-7 w-7 cursor-pointer items-center justify-center rounded border border-hair bg-card text-ink disabled:opacity-40"
                        >
                          <ArrowDown size={12} />
                        </button>
                        <button
                          type="button"
                          aria-label={`Remove ${slot.label}`}
                          disabled={slots.length <= 1}
                          onClick={() => removeSlot(slot.id)}
                          className="inline-flex h-7 w-7 cursor-pointer items-center justify-center rounded border border-hair bg-card text-danger-fg disabled:opacity-40"
                        >
                          <X size={13} />
                        </button>
                      </div>
                    </div>

                    {slot.mode === "custom" && (
                      <div className="space-y-1.5 pl-6">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <span className="text-[11px] font-semibold text-muted">
                            Custom direction (overrides Auto for this shot):
                          </span>
                          <button
                            type="button"
                            disabled={analyzingSlotId !== null}
                            onClick={() => {
                              pendingSlotIdRef.current = slot.id;
                              slotInspoRef.current?.click();
                            }}
                            className="cursor-pointer rounded-control border border-hair bg-bg-2 px-2 py-0.5 text-[11px] font-bold text-ink hover:bg-accent-soft disabled:opacity-50"
                          >
                            {analyzingSlotId === slot.id
                              ? "Analyzing…"
                              : "Analyze Inspo ($0 Agent)"}
                          </button>
                        </div>
                        <textarea
                          rows={2}
                          value={slot.prompt}
                          onChange={(e) => updateSlot(slot.id, { prompt: e.target.value })}
                          placeholder="e.g. Lamp switched ON at twilight casting warm 2700K glow on textured plaster wall."
                          className="input min-h-[60px] py-1.5 font-mono text-xs"
                        />
                      </div>
                    )}

                    {/* Slot Template Ref Image (Flow ZIP) */}
                    <div className="flex flex-wrap items-center justify-between gap-2 pl-6 pt-0.5">
                      {slot.templateImageKey ? (
                        <div className="flex flex-wrap items-center gap-2">
                          <img
                            src={`/api/assets/${slot.templateImageKey.replace(/^\/+/, "")}`}
                            alt={`${slot.label} template`}
                            className="h-8 w-8 rounded border border-line bg-bg-2 object-cover"
                          />
                          <span className="max-w-[220px] truncate font-mono text-[11px] font-semibold text-ink">
                            {slot.templateImageName || "Template attached"}
                          </span>
                          <button
                            type="button"
                            onClick={() =>
                              updateSlot(slot.id, {
                                templateImageKey: null,
                                templateImageName: null,
                              })
                            }
                            className="cursor-pointer rounded border border-danger-fg/40 bg-danger-bg px-2 py-0.5 text-[10px] font-bold text-danger-fg"
                          >
                            Remove template
                          </button>
                        </div>
                      ) : (
                        <button
                          type="button"
                          disabled={uploadingTemplateSlotId !== null}
                          onClick={() => {
                            pendingSlotIdRef.current = slot.id;
                            slotTemplateRef.current?.click();
                          }}
                          className="inline-flex cursor-pointer items-center gap-1.5 rounded-control border border-dashed border-hair bg-bg-2 px-2.5 py-1 text-[11px] font-bold text-ink hover:border-line disabled:opacity-50"
                        >
                          <ImagePlus size={12} aria-hidden="true" />
                          <span>
                            {uploadingTemplateSlotId === slot.id
                              ? "Uploading template…"
                              : "Template Ref (Flow ZIP)"}
                          </span>
                        </button>
                      )}
                    </div>
                  </div>
                ))}
              </div>

              {copiedNotice && (
                <p role="status" className="text-xs font-semibold text-ok-fg">
                  {copiedNotice}
                </p>
              )}
            </section>

            {/* Automated Markup Pricing with Live Preview */}
            <section className="card space-y-4 p-5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <h2 className="font-display text-base font-bold text-ink">
                    Automated Markup Pricing
                  </h2>
                  <p className="text-xs text-muted">
                    Auto-calculates Sell Price from numeric supplier quotes without modifying quotes.
                  </p>
                </div>
                <span className="chip border-line bg-accent-soft font-mono text-xs text-accent-text">
                  {previewPrice
                    ? `$18.50 quote → ${formatSellPriceDisplay(previewPrice.formatted)}`
                    : "Manual pricing"}
                </span>
              </div>
              <div className="grid gap-4 sm:grid-cols-2">
                <div>
                  <label htmlFor="shop-markup" className="label">
                    Markup multiplier
                  </label>
                  <input
                    id="shop-markup"
                    type="number"
                    min="0.01"
                    max="100"
                    step="0.01"
                    value={form.pricing_markup_multiplier}
                    onChange={(e) =>
                      setForm((f) => ({ ...f, pricing_markup_multiplier: e.target.value }))
                    }
                    className="input font-mono"
                  />
                </div>
                <div>
                  <label htmlFor="shop-rounding" className="label">
                    Rounding rule
                  </label>
                  <select
                    id="shop-rounding"
                    value={form.pricing_rounding}
                    onChange={(e) =>
                      setForm((f) => ({
                        ...f,
                        pricing_rounding: normalizePricingRounding(e.target.value),
                      }))
                    }
                    className="input"
                  >
                    <option value="99">End in .99 (e.g. $46.99)</option>
                    <option value="95">End in .95 (e.g. $46.95)</option>
                    <option value="whole">Whole dollar</option>
                    <option value="none">Exact cents</option>
                  </select>
                </div>
              </div>
            </section>

            {/* Collapsible Advanced Prompt & Numbering */}
            <details className="group rounded-card border-2 border-line bg-bg-2 shadow-hard-xs">
              <summary className="flex cursor-pointer list-none items-center justify-between gap-2 px-5 py-3.5 text-sm font-bold select-none [&::-webkit-details-marker]:hidden">
                <span className="flex items-center gap-2">
                  <span className="inline-block font-mono text-xs transition-transform group-open:rotate-90">
                    ▸
                  </span>
                  Advanced Prompt &amp; Numbering
                </span>
                <span className="font-mono text-xs text-muted">
                  Next #{String(form.next_item_number || 1).padStart(3, "0")}
                </span>
              </summary>
              <div className="grid gap-4 border-t border-hair p-5 sm:grid-cols-2">
                <div>
                  <label htmlFor="shop-desc-structure" className="label">
                    Description structure
                  </label>
                  <textarea
                    id="shop-desc-structure"
                    rows={4}
                    value={form.description_structure}
                    onChange={(e) =>
                      setForm((f) => ({ ...f, description_structure: e.target.value }))
                    }
                    placeholder={"One-line hook from visual facts\nVerified spec bullets\nFit and compatibility\nPolicy footer"}
                    className="input min-h-[96px] py-2 text-xs"
                  />
                </div>
                <div>
                  <label htmlFor="shop-format" className="label">
                    Formatting &amp; bullet rules
                  </label>
                  <textarea
                    id="shop-format"
                    rows={4}
                    value={form.formatting_rules}
                    onChange={(e) =>
                      setForm((f) => ({ ...f, formatting_rules: e.target.value }))
                    }
                    placeholder={"Short paragraphs (2-3 lines max)\nPlain hyphen (-) spec bullets\nNo ALL-CAPS or excessive emoji"}
                    className="input min-h-[96px] py-2 text-xs"
                  />
                </div>
                <div>
                  <label htmlFor="shop-next-item" className="label">
                    Next item number
                  </label>
                  <div className="relative">
                    <span className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 font-mono text-muted">
                      #
                    </span>
                    <input
                      id="shop-next-item"
                      type="number"
                      min={1}
                      value={form.next_item_number}
                      onChange={(e) =>
                        setForm((f) => ({ ...f, next_item_number: e.target.value }))
                      }
                      className="input pl-7 font-mono"
                    />
                  </div>
                </div>
              </div>
            </details>

            {/* Collapsible Enforced Etsy & Evidence Rules */}
            <details className="group rounded-card border-2 border-line bg-bg-2 shadow-hard-xs">
              <summary className="flex cursor-pointer list-none items-center justify-between gap-2 px-5 py-3.5 text-sm font-bold select-none [&::-webkit-details-marker]:hidden">
                <span className="flex items-center gap-2">
                  <span className="inline-block font-mono text-xs transition-transform group-open:rotate-90">
                    ▸
                  </span>
                  Enforced Etsy &amp; Evidence Rules
                </span>
                <span className="chip border-line bg-card text-[10px] text-ink">
                  AUTO-VALIDATED
                </span>
              </summary>
              <div className="border-t border-hair px-5 py-4 text-xs text-muted">
                <p className="mb-2">Enforced automatically on every draft saved by you or your agent:</p>
                <ul className="grid gap-1.5 sm:grid-cols-2">
                  <li className="flex items-center gap-2">
                    <Check size={13} className="shrink-0 text-ok-fg" />
                    <span><strong className="text-ink">Title ≤ 140 chars</strong> (Etsy limit)</span>
                  </li>
                  <li className="flex items-center gap-2">
                    <Check size={13} className="shrink-0 text-ok-fg" />
                    <span><strong className="text-ink">1–13 unique tags ≤ 20 chars</strong></span>
                  </li>
                  <li className="flex items-center gap-2">
                    <Check size={13} className="shrink-0 text-ok-fg" />
                    <span><strong className="text-ink">Evidence-only claims</strong> from photos/specs</span>
                  </li>
                  <li className="flex items-center gap-2">
                    <Check size={13} className="shrink-0 text-ok-fg" />
                    <span><strong className="text-ink">Zero supplier-leakage phrases</strong></span>
                  </li>
                </ul>
              </div>
            </details>

            <div className="sticky bottom-4 z-30 flex flex-wrap items-center justify-between gap-3 rounded-card border-2 border-line bg-card/95 px-4 py-3 shadow-hard-lg backdrop-blur-sm">
              <div className="flex min-w-0 items-center gap-2 text-xs">
                <span className="truncate font-display font-bold text-ink">
                  {activeShop.shop_name}
                </span>
                <span
                  className={`chip border-line ${
                    hasUnsavedChanges
                      ? "bg-warn-bg text-warn-fg"
                      : "bg-ok-bg text-ok-fg"
                  }`}
                >
                  {hasUnsavedChanges ? "Unsaved changes" : "Saved"}
                </span>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  disabled={saving}
                  onClick={() => setResetDefaultsOpen(true)}
                  className="btn-secondary min-h-[38px] text-xs"
                >
                  <RotateCcw size={13} aria-hidden="true" />
                  <span>Reset to Defaults</span>
                </button>
                <button
                  type="button"
                  disabled={saving}
                  onClick={() => void handleSave()}
                  className="btn-primary min-h-[38px] px-5 text-xs"
                >
                  {saving ? <Loader2 size={14} className="animate-spin" /> : <Save size={14} />}
                  <span>Save Shop Rules</span>
                </button>
              </div>
            </div>
          </div>
        )}
      </div>

      <ConfirmDialog
        open={resetDefaultsOpen}
        title="Reset universal rules to defaults?"
        description="This replaces Voice, SEO Rules, Banned Language, Description Structure, Formatting Rules, and Scene Design Theme with the recommended Etsy presets. Your shop name, tagline, niche, brand profile, policy footer, pricing, and scene slots stay untouched."
        confirmLabel="Reset to Defaults"
        onConfirm={handleResetToDefaults}
        onCancel={() => setResetDefaultsOpen(false)}
      />

      <ConfirmDialog
        open={deleteOpen}
        title={`Delete "${activeShop?.shop_name ?? "shop"}"?`}
        description="This deletes the shop and all products, drafts, and local images inside it."
        confirmLabel="Delete shop"
        tone="danger"
        pending={deleting}
        onConfirm={() => void handleDeleteShop()}
        onCancel={() => setDeleteOpen(false)}
      />
    </div>
  );
}
