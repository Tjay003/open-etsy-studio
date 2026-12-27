import { useEffect, useState } from "react";
import { Copy, Loader2, Plus, Save, Store, Trash2 } from "lucide-react";
import {
  DEFAULT_SCENE_SLOTS,
  ETSY_6_SCENE_SLOTS,
  formatPricingRuleSummary,
  normalizePricingRounding,
  type PricingRounding,
  type SceneSlotConfig,
} from "@open-etsy-studio/core/browser";
import { studioApi } from "../lib/api";
import { parseSceneSlots, type ShopRecord } from "../lib/types";
import { ConfirmDialog } from "../components/ConfirmDialog";

export interface ShopRulesPageProps {
  shops: ShopRecord[];
  activeShop: ShopRecord | null;
  onSelectShop: (shopId: string) => Promise<void>;
  onStatusRefresh: () => Promise<void>;
  onToast: (toast: { tone: "ok" | "info" | "error"; title: string; detail?: string }) => void;
}

export function ShopRulesPage({
  shops,
  activeShop,
  onSelectShop,
  onStatusRefresh,
  onToast,
}: ShopRulesPageProps) {
  const [form, setForm] = useState({
    shop_name: "",
    niche: "",
    voice: "",
    brand_profile: "",
    seo_rules: "",
    formatting_rules: "",
    description_structure: "",
    banned_language: "",
    policy_footer: "",
    scene_design_theme: "",
    pricing_markup_multiplier: "2.5",
    pricing_rounding: "99" as PricingRounding,
  });
  const [slots, setSlots] = useState<SceneSlotConfig[]>(DEFAULT_SCENE_SLOTS.map((s) => ({ ...s })));
  const [saving, setSaving] = useState(false);
  const [newShopName, setNewShopName] = useState("");
  const [creating, setCreating] = useState(false);
  const [copySourceId, setCopySourceId] = useState("");
  const [deleteOpen, setDeleteOpen] = useState(false);
  const [deleting, setDeleting] = useState(false);

  useEffect(() => {
    if (!activeShop) return;
    setForm({
      shop_name: activeShop.shop_name ?? "",
      niche: activeShop.niche ?? "",
      voice: activeShop.voice ?? "",
      brand_profile: activeShop.brand_profile ?? "",
      seo_rules: activeShop.seo_rules ?? "",
      formatting_rules: activeShop.formatting_rules ?? "",
      description_structure: activeShop.description_structure ?? "",
      banned_language: activeShop.banned_language ?? "",
      policy_footer: activeShop.policy_footer ?? "",
      scene_design_theme: activeShop.scene_design_theme ?? "",
      pricing_markup_multiplier:
        activeShop.pricing_markup_multiplier != null ? String(activeShop.pricing_markup_multiplier) : "",
      pricing_rounding: normalizePricingRounding(activeShop.pricing_rounding),
    });
    const parsed = parseSceneSlots(activeShop);
    setSlots(parsed.length > 0 ? parsed : DEFAULT_SCENE_SLOTS.map((s) => ({ ...s })));
    const firstSibling = shops.find((s) => s.id !== activeShop.id);
    setCopySourceId(firstSibling?.id ?? "");
  }, [activeShop, shops]);

  const handleSave = async () => {
    if (!activeShop) return;
    setSaving(true);
    try {
      const mult = Number(form.pricing_markup_multiplier);
      await studioApi.updateShop(activeShop.id, {
        ...form,
        pricing_markup_multiplier:
          form.pricing_markup_multiplier.trim() && Number.isFinite(mult) && mult > 0 ? mult : null,
        scene_slots: slots,
        scene_slots_json: JSON.stringify(slots),
      });
      await onStatusRefresh();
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

  const handleCopySlots = async () => {
    if (!activeShop || !copySourceId) return;
    try {
      await studioApi.copyShopSlots(activeShop.id, copySourceId);
      await onStatusRefresh();
      onToast({ tone: "ok", title: "Copied scene slots from sibling shop" });
    } catch (err: unknown) {
      onToast({
        tone: "error",
        title: "Copy failed",
        detail: err instanceof Error ? err.message : undefined,
      });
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

  const siblingShops = shops.filter((s) => s.id !== activeShop?.id);
  const pricingSummary = formatPricingRuleSummary(
    Number(form.pricing_markup_multiplier) > 0 ? Number(form.pricing_markup_multiplier) : null,
    form.pricing_rounding,
  );

  return (
    <div className="mx-auto w-full max-w-4xl space-y-6 p-6">
      <header className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <p className="mono-head">Multi-Shop Rules</p>
          <h1 className="font-display text-2xl font-bold text-ink">Shop Rules & Blueprints</h1>
          <p className="mt-1 text-sm text-muted">
            Configure distinct brand voices, SEO guardrails, pricing rules, and scene slots per
            Etsy shop.
          </p>
        </div>
        <button
          type="button"
          disabled={saving || !activeShop}
          onClick={() => void handleSave()}
          className="btn-primary min-h-[40px] text-xs"
        >
          {saving ? <Loader2 size={14} className="animate-spin" /> : <Save size={14} />}
          <span>Save Shop Rules</span>
        </button>
      </header>

      <section className="card space-y-4 p-5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap gap-2">
            {shops.map((shop) => (
              <button
                key={shop.id}
                type="button"
                onClick={() => void onSelectShop(shop.id)}
                className={`inline-flex min-h-[36px] cursor-pointer items-center gap-1.5 rounded-control border-2 px-3 text-xs font-bold ${
                  activeShop?.id === shop.id
                    ? "border-line bg-accent text-accent-on shadow-hard-xs"
                    : "border-hair bg-bg-2 text-muted hover:border-line hover:text-ink"
                }`}
              >
                <Store size={13} aria-hidden="true" />
                <span>{shop.shop_name}</span>
              </button>
            ))}
          </div>

          <form onSubmit={(e) => void handleCreateShop(e)} className="flex items-center gap-2">
            <input
              value={newShopName}
              onChange={(e) => setNewShopName(e.target.value)}
              placeholder="New shop name…"
              className="input min-h-[36px] w-44 text-xs"
            />
            <button
              type="submit"
              disabled={creating || !newShopName.trim()}
              className="btn-secondary min-h-[36px] px-3 text-xs"
            >
              <Plus size={13} aria-hidden="true" />
              <span>Add</span>
            </button>
          </form>
        </div>

        {activeShop && shops.length > 1 && (
          <div className="flex justify-end border-t border-hair pt-3">
            <button
              type="button"
              onClick={() => setDeleteOpen(true)}
              className="inline-flex cursor-pointer items-center gap-1 text-xs font-bold text-danger-fg hover:underline"
            >
              <Trash2 size={13} aria-hidden="true" />
              Delete &quot;{activeShop.shop_name}&quot;
            </button>
          </div>
        )}
      </section>

      {activeShop && (
        <>
          <section className="card space-y-4 p-5">
            <h2 className="font-display text-base font-bold text-ink">Voice, SEO & Policy Rules</h2>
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
                <label htmlFor="shop-niche" className="label">
                  Niche
                </label>
                <input
                  id="shop-niche"
                  value={form.niche}
                  onChange={(e) => setForm((f) => ({ ...f, niche: e.target.value }))}
                  className="input"
                />
              </div>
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
                className="input min-h-[70px] py-2 text-xs"
              />
            </div>

            <div>
              <label htmlFor="shop-brand-profile" className="label">
                Brand profile & target buyer
              </label>
              <textarea
                id="shop-brand-profile"
                rows={2}
                value={form.brand_profile}
                onChange={(e) => setForm((f) => ({ ...f, brand_profile: e.target.value }))}
                className="input min-h-[70px] py-2 text-xs"
              />
            </div>

            <div className="grid gap-4 sm:grid-cols-2">
              <div>
                <label htmlFor="shop-seo" className="label">
                  SEO rules
                </label>
                <textarea
                  id="shop-seo"
                  rows={3}
                  value={form.seo_rules}
                  onChange={(e) => setForm((f) => ({ ...f, seo_rules: e.target.value }))}
                  className="input min-h-[82px] py-2 text-xs"
                />
              </div>
              <div>
                <label htmlFor="shop-format" className="label">
                  Formatting rules
                </label>
                <textarea
                  id="shop-format"
                  rows={3}
                  value={form.formatting_rules}
                  onChange={(e) => setForm((f) => ({ ...f, formatting_rules: e.target.value }))}
                  className="input min-h-[82px] py-2 text-xs"
                />
              </div>
            </div>

            <div>
              <label htmlFor="shop-desc-structure" className="label">
                Description structure
              </label>
              <textarea
                id="shop-desc-structure"
                rows={2}
                value={form.description_structure}
                onChange={(e) => setForm((f) => ({ ...f, description_structure: e.target.value }))}
                className="input min-h-[70px] py-2 text-xs"
              />
            </div>

            <div>
              <label htmlFor="shop-banned" className="label">
                Banned language
              </label>
              <input
                id="shop-banned"
                value={form.banned_language}
                onChange={(e) => setForm((f) => ({ ...f, banned_language: e.target.value }))}
                className="input text-xs"
              />
            </div>

            <div>
              <label htmlFor="shop-footer" className="label">
                Policy footer
              </label>
              <textarea
                id="shop-footer"
                rows={2}
                value={form.policy_footer}
                onChange={(e) => setForm((f) => ({ ...f, policy_footer: e.target.value }))}
                className="input min-h-[70px] py-2 text-xs"
              />
            </div>
          </section>

          <section className="card space-y-4 p-5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h2 className="font-display text-base font-bold text-ink">Pricing Markup Rule</h2>
              {pricingSummary && (
                <span className="chip border-line bg-accent-soft text-accent-text">
                  {pricingSummary}
                </span>
              )}
            </div>
            <div className="grid gap-4 sm:grid-cols-2">
              <div>
                <label htmlFor="shop-markup" className="label">
                  Markup multiplier
                </label>
                <input
                  id="shop-markup"
                  type="number"
                  min="0"
                  step="0.1"
                  value={form.pricing_markup_multiplier}
                  onChange={(e) =>
                    setForm((f) => ({ ...f, pricing_markup_multiplier: e.target.value }))
                  }
                  className="input font-mono"
                />
              </div>
              <div>
                <label htmlFor="shop-rounding" className="label">
                  Rounding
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
                  <option value="99">End in .99</option>
                  <option value="95">End in .95</option>
                  <option value="whole">Whole dollar</option>
                  <option value="none">Exact cents</option>
                </select>
              </div>
            </div>
          </section>

          <section className="card space-y-4 p-5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h2 className="font-display text-base font-bold text-ink">
                Scene Theme & Photo Slots
              </h2>
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={() => setSlots(DEFAULT_SCENE_SLOTS.map((s) => ({ ...s })))}
                  className="btn-secondary min-h-[32px] px-2.5 text-[11px]"
                >
                  4-Slot Default
                </button>
                <button
                  type="button"
                  onClick={() => setSlots(ETSY_6_SCENE_SLOTS.map((s) => ({ ...s })))}
                  className="btn-secondary min-h-[32px] px-2.5 text-[11px]"
                >
                  6-Slot Etsy
                </button>
              </div>
            </div>

            <div>
              <label htmlFor="shop-scene-theme" className="label">
                Scene design theme
              </label>
              <input
                id="shop-scene-theme"
                value={form.scene_design_theme}
                onChange={(e) => setForm((f) => ({ ...f, scene_design_theme: e.target.value }))}
                placeholder="e.g. Warm morning sunlight, oak tabletop, matte ceramic props"
                className="input text-xs"
              />
            </div>

            {siblingShops.length > 0 && (
              <div className="flex flex-wrap items-center gap-2 rounded-control border border-hair bg-bg p-3 text-xs">
                <span className="font-semibold text-muted">Copy slots from sibling shop:</span>
                <select
                  value={copySourceId}
                  onChange={(e) => setCopySourceId(e.target.value)}
                  className="h-8 rounded-control border border-line bg-card px-2 text-xs font-semibold text-ink"
                >
                  {siblingShops.map((s) => (
                    <option key={s.id} value={s.id}>
                      {s.shop_name}
                    </option>
                  ))}
                </select>
                <button
                  type="button"
                  onClick={() => void handleCopySlots()}
                  className="btn-secondary min-h-[30px] px-2.5 text-[11px]"
                >
                  <Copy size={12} aria-hidden="true" />
                  <span>Copy slots</span>
                </button>
              </div>
            )}

            <div className="space-y-2">
              {slots.map((slot, idx) => (
                <div
                  key={slot.id}
                  className="grid gap-2 rounded-control border border-hair bg-bg p-2.5 sm:grid-cols-[1fr_2fr_auto]"
                >
                  <input
                    value={slot.label}
                    onChange={(e) =>
                      setSlots((prev) =>
                        prev.map((s, i) => (i === idx ? { ...s, label: e.target.value } : s)),
                      )
                    }
                    className="input min-h-[36px] text-xs font-bold"
                  />
                  <input
                    value={slot.prompt}
                    onChange={(e) =>
                      setSlots((prev) =>
                        prev.map((s, i) =>
                          i === idx
                            ? {
                                ...s,
                                prompt: e.target.value,
                                mode: e.target.value.trim() ? "custom" : "auto",
                              }
                            : s,
                        ),
                      )
                    }
                    placeholder="Optional custom direction for this slot"
                    className="input min-h-[36px] text-xs"
                  />
                  <label className="inline-flex cursor-pointer items-center gap-1.5 px-2 text-xs font-semibold text-ink">
                    <input
                      type="checkbox"
                      checked={slot.enabled}
                      onChange={(e) =>
                        setSlots((prev) =>
                          prev.map((s, i) => (i === idx ? { ...s, enabled: e.target.checked } : s)),
                        )
                      }
                      className="h-4 w-4 accent-accent"
                    />
                    On
                  </label>
                </div>
              ))}
            </div>
          </section>
        </>
      )}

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
