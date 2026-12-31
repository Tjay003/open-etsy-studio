import { useEffect, useMemo, useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import {
  ArrowLeft,
  ArrowRight,
  Bot,
  Check,
  Chrome,
  Copy,
  FolderOpen,
  HardDrive,
  ImagePlus,
  Loader2,
  Sparkles,
  Store,
  Tag,
} from "lucide-react";
import {
  DEFAULT_SCENE_SLOTS,
  DEFAULT_SHOP_RULES,
  ETSY_6_SCENE_SLOTS,
  formatPricingRuleSummary,
  formatSellPriceDisplay,
  normalizePricingRounding,
  resolveListingPrice,
  type PricingRounding,
  type SceneSlotConfig,
} from "@open-etsy-studio/core/browser";
import { studioApi } from "../lib/api";
import { buildLiveBridgeCommand, buildMcpConfigJson } from "../lib/prompts";
import type { ShopRecord, StorageInspection, StudioStatus, WorkerStatusInfo } from "../lib/types";
import { parseSceneSlots } from "../lib/types";
import { BrandLogo } from "../components/BrandLogo";

export interface SetupWizardPageProps {
  status: StudioStatus;
  activeShop: ShopRecord | null;
  onStatusRefresh: () => Promise<void>;
  onToast: (toast: { tone: "ok" | "info" | "error"; title: string; detail?: string }) => void;
}

const STEPS = [
  { id: 1, title: "Working Folder", icon: HardDrive },
  { id: 2, title: "Shop Identity", icon: Store },
  { id: 3, title: "Pricing Rule", icon: Tag },
  { id: 4, title: "Scene Slots", icon: ImagePlus },
  { id: 5, title: "Connect Agent", icon: Bot },
  { id: 6, title: "Clipper (Optional)", icon: Chrome },
] as const;

const ROUNDING_CHOICES: Array<{ value: PricingRounding; label: string }> = [
  { value: "99", label: "End in .99" },
  { value: "95", label: "End in .95" },
  { value: "whole", label: "Whole dollar" },
  { value: "none", label: "Exact cents" },
];

export function SetupWizardPage({
  status,
  activeShop,
  onStatusRefresh,
  onToast,
}: SetupWizardPageProps) {
  const navigate = useNavigate();
  const [step, setStep] = useState(1);
  const [saving, setSaving] = useState(false);
  const [skipping, setSkipping] = useState(false);

  const [dataDirInput, setDataDirInput] = useState(status.dataDir);
  const [exportDirInput, setExportDirInput] = useState(status.exportDir ?? "");
  const [inspection, setInspection] = useState<StorageInspection | null>(null);
  const [checkingPath, setCheckingPath] = useState(false);
  const [pickingField, setPickingField] = useState<"data" | "export" | null>(null);
  const [applyingFolder, setApplyingFolder] = useState(false);

  const [shopName, setShopName] = useState(activeShop?.shop_name ?? "My Etsy Shop");
  const [niche, setNiche] = useState(activeShop?.niche ?? "");
  const [voice, setVoice] = useState(
    activeShop?.voice?.trim() ? activeShop.voice : DEFAULT_SHOP_RULES.voice,
  );
  const [bannedLanguage, setBannedLanguage] = useState(
    activeShop?.banned_language?.trim()
      ? activeShop.banned_language
      : DEFAULT_SHOP_RULES.banned_language,
  );
  const [policyFooter, setPolicyFooter] = useState(activeShop?.policy_footer ?? "");

  const [markupMultiplier, setMarkupMultiplier] = useState(
    activeShop?.pricing_markup_multiplier != null
      ? String(activeShop.pricing_markup_multiplier)
      : "2.5",
  );
  const [rounding, setRounding] = useState<PricingRounding>(
    normalizePricingRounding(activeShop?.pricing_rounding ?? "99"),
  );

  const initialSlots = parseSceneSlots(activeShop);
  const [sceneSlots, setSceneSlots] = useState<SceneSlotConfig[]>(
    initialSlots.length > 0 ? initialSlots : DEFAULT_SCENE_SLOTS.map((s) => ({ ...s })),
  );

  const [agentTab, setAgentTab] = useState<"antigravity" | "claude" | "cursor" | "codex">(
    "antigravity",
  );
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const [workerStatus, setWorkerStatus] = useState<WorkerStatusInfo | null>(null);

  useEffect(() => {
    let active = true;
    studioApi
      .getWorkerStatus()
      .then((res) => {
        if (active) setWorkerStatus(res);
      })
      .catch(() => {
        // Ignore initial worker status error
      });
    return () => {
      active = false;
    };
  }, []);

  useEffect(() => {
    let active = true;
    studioApi
      .inspectStorageFolder(status.dataDir)
      .then((res) => {
        if (active) setInspection(res.inspection);
      })
      .catch(() => {
        // Ignore initial inspect error
      });
    return () => {
      active = false;
    };
  }, [status.dataDir]);

  const activeShopRef = useRef<ShopRecord | null>(activeShop);
  activeShopRef.current = activeShop;
  const activeShopId = activeShop?.id ?? null;

  useEffect(() => {
    const shop = activeShopRef.current;
    if (!shop) return;
    setShopName(shop.shop_name ?? "My Etsy Shop");
    setNiche(shop.niche ?? "");
    setVoice(shop.voice?.trim() ? shop.voice : DEFAULT_SHOP_RULES.voice);
    setBannedLanguage(
      shop.banned_language?.trim()
        ? shop.banned_language
        : DEFAULT_SHOP_RULES.banned_language,
    );
    setPolicyFooter(shop.policy_footer ?? "");
    setMarkupMultiplier(
      shop.pricing_markup_multiplier != null
        ? String(shop.pricing_markup_multiplier)
        : "2.5",
    );
    setRounding(normalizePricingRounding(shop.pricing_rounding ?? "99"));
    const nextSlots = parseSceneSlots(shop);
    if (nextSlots.length > 0) setSceneSlots(nextSlots);
  }, [activeShopId]);

  const handleInspectFolder = async (target: string) => {
    if (!target.trim()) return;
    setCheckingPath(true);
    try {
      const res = await studioApi.inspectStorageFolder(target.trim());
      setInspection(res.inspection);
    } catch (err: unknown) {
      onToast({
        tone: "error",
        title: "Could not inspect folder",
        detail: err instanceof Error ? err.message : undefined,
      });
    } finally {
      setCheckingPath(false);
    }
  };

  const handleBrowseFolder = async (field: "data" | "export") => {
    setPickingField(field);
    try {
      const initial = field === "data" ? dataDirInput : exportDirInput;
      const res = await studioApi.pickFolder(initial || undefined);
      if (!res.supported) {
        onToast({
          tone: "info",
          title: "Folder picker unavailable",
          detail: "Type or paste the folder path directly.",
        });
        return;
      }
      if (!res.cancelled && res.path) {
        if (field === "data") {
          setDataDirInput(res.path);
          void handleInspectFolder(res.path);
        } else {
          setExportDirInput(res.path);
        }
      }
    } catch (err: unknown) {
      onToast({
        tone: "error",
        title: "Folder picker failed",
        detail: err instanceof Error ? err.message : undefined,
      });
    } finally {
      setPickingField(null);
    }
  };

  const isSwitchingToExistingDb = Boolean(
    inspection?.hasStudioDb &&
      dataDirInput.trim().toLowerCase() !== status.dataDir.trim().toLowerCase(),
  );

  const handleApplyFolderAndContinue = async () => {
    setApplyingFolder(true);
    try {
      await studioApi.updateStorageConfig({
        dataDir: dataDirInput.trim() || null,
        exportDir: exportDirInput.trim() || null,
        mode: inspection?.hasStudioDb ? "switch" : "copy",
      });
      await onStatusRefresh();
      const nextStatus = await studioApi.getStatus();
      if (nextStatus.setupCompleted) {
        onToast({
          tone: "ok",
          title: "Loaded existing Studio workspace",
          detail: nextStatus.dataDir,
        });
        navigate("/catalog");
        return;
      }
      onToast({
        tone: "ok",
        title: "Working folder saved",
        detail: "You won't be asked again on future launches.",
      });
      setStep(2);
    } catch (err: unknown) {
      onToast({
        tone: "error",
        title: "Could not save folder",
        detail: err instanceof Error ? err.message : undefined,
      });
    } finally {
      setApplyingFolder(false);
    }
  };

  const parsedMultiplier = Number(markupMultiplier);
  const previewPrice = useMemo(
    () =>
      resolveListingPrice({
        quotationPrice: "12.50",
        markupMultiplier: Number.isFinite(parsedMultiplier) && parsedMultiplier > 0 ? parsedMultiplier : null,
        rounding,
      }),
    [parsedMultiplier, rounding],
  );
  const pricingSummary = formatPricingRuleSummary(
    Number.isFinite(parsedMultiplier) && parsedMultiplier > 0 ? parsedMultiplier : null,
    rounding,
  );

  const handleCopy = async (key: string, text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedKey(key);
      window.setTimeout(() => setCopiedKey(null), 1800);
      onToast({ tone: "ok", title: "Copied to clipboard" });
    } catch {
      onToast({ tone: "error", title: "Could not copy", detail: "Select the text and copy manually." });
    }
  };

  const applyPreset = (preset: "4" | "6") => {
    const source = preset === "6" ? ETSY_6_SCENE_SLOTS : DEFAULT_SCENE_SLOTS;
    setSceneSlots(source.map((s) => ({ ...s })));
  };

  const updateSlot = (index: number, patch: Partial<SceneSlotConfig>) => {
    setSceneSlots((prev) => prev.map((slot, i) => (i === index ? { ...slot, ...patch } : slot)));
  };

  const completeSetupAndNavigate = async (mode: "finish" | "skip") => {
    if (mode === "skip") {
      setSkipping(true);
    } else {
      setSaving(true);
    }
    try {
      const payload = {
        shop_name: shopName.trim() || "My Etsy Shop",
        niche: niche.trim(),
        voice: voice.trim() || DEFAULT_SHOP_RULES.voice,
        seo_rules: activeShop?.seo_rules?.trim()
          ? activeShop.seo_rules
          : DEFAULT_SHOP_RULES.seo_rules,
        description_structure: activeShop?.description_structure?.trim()
          ? activeShop.description_structure
          : DEFAULT_SHOP_RULES.description_structure,
        formatting_rules: activeShop?.formatting_rules?.trim()
          ? activeShop.formatting_rules
          : DEFAULT_SHOP_RULES.formatting_rules,
        scene_design_theme: activeShop?.scene_design_theme?.trim()
          ? activeShop.scene_design_theme
          : DEFAULT_SHOP_RULES.scene_design_theme,
        banned_language: bannedLanguage.trim() || DEFAULT_SHOP_RULES.banned_language,
        policy_footer: policyFooter.trim(),
        pricing_markup_multiplier:
          Number.isFinite(parsedMultiplier) && parsedMultiplier > 0 ? parsedMultiplier : null,
        pricing_rounding: rounding,
        scene_slots: sceneSlots,
        scene_slots_json: JSON.stringify(sceneSlots),
      };

      let targetShopId = activeShop?.id;
      if (targetShopId) {
        await studioApi.updateShop(targetShopId, payload);
      } else {
        const created = await studioApi.createShop(payload);
        targetShopId = created.shop.id;
        await studioApi.activateShop(targetShopId);
      }

      await studioApi.completeSetup(targetShopId);
      await onStatusRefresh();
      if (mode === "skip") {
        onToast({
          tone: "info",
          title: "Setup skipped — using defaults",
          detail: "You can configure folders, shop rules, and your agent anytime in Shop Setup.",
        });
      } else {
        onToast({
          tone: "ok",
          title: "Studio is ready",
          detail: "Welcome to your local workspace.",
        });
      }
      navigate("/catalog");
    } catch (err: unknown) {
      onToast({
        tone: "error",
        title: "Setup failed",
        detail: err instanceof Error ? err.message : "Could not save shop setup.",
      });
    } finally {
      if (mode === "skip") {
        setSkipping(false);
      } else {
        setSaving(false);
      }
    }
  };

  const handleFinish = () => completeSetupAndNavigate("finish");
  const handleSkipSetup = () => completeSetupAndNavigate("skip");

  const repoRoot = status.repoRoot || "/path/to/open-etsy-studio";
  const mcpConfig = buildMcpConfigJson(repoRoot, agentTab);
  const bridgeCommand = buildLiveBridgeCommand(repoRoot, status.dataDir);
  const cliCommand = "studio-cli status";

  return (
    <div className="min-h-screen bg-bg px-4 py-8 text-ink sm:px-6">
      <div className="mx-auto max-w-3xl space-y-6">
        <header className="flex flex-wrap items-center justify-between gap-4">
          <div className="space-y-1">
            <BrandLogo className="h-8" priority />
            <p className="text-sm text-muted">
              Free, local-first, agent-native Etsy workbench — zero API keys, zero cloud bill.
            </p>
          </div>
          <div className="flex items-center gap-2">
            <span className="chip border-line bg-ok-bg text-ok-fg">
              <span className={`h-2 w-2 rounded-full ${status.agentConnected ? "bg-live" : "bg-muted"}`} />
              {status.agentConnected ? "Agent Connected" : "Local Studio Ready"}
            </span>
            <button
              type="button"
              disabled={saving || skipping || applyingFolder}
              onClick={() => void handleSkipSetup()}
              className="btn-secondary min-h-[34px] px-3 text-xs"
            >
              {skipping && <Loader2 size={13} className="animate-spin" aria-hidden="true" />}
              <span>Skip setup</span>
            </button>
          </div>
        </header>

        <nav aria-label="Setup steps" className="grid grid-cols-6 gap-2">
          {STEPS.map((item) => {
            const Icon = item.icon;
            const active = step === item.id;
            const done = step > item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => setStep(item.id)}
                className={`flex cursor-pointer flex-col items-center gap-1 rounded-control border-2 px-2 py-2.5 text-center text-[11px] font-bold transition ${
                  active
                    ? "border-line bg-accent text-accent-on shadow-hard-sm"
                    : done
                      ? "border-line bg-ok-bg text-ok-fg"
                      : "border-hair bg-card text-muted hover:border-line hover:text-ink"
                }`}
              >
                {done ? <Check size={15} aria-hidden="true" /> : <Icon size={15} aria-hidden="true" />}
                <span className="hidden sm:inline">{item.title}</span>
                <span className="sm:hidden">Step {item.id}</span>
              </button>
            );
          })}
        </nav>

        <section className="card space-y-5 p-6">
          {step === 1 && (
            <div className="space-y-4">
              <div>
                <p className="mono-head">Step 1 of 6</p>
                <h1 className="mt-1 font-display text-2xl font-bold text-ink">
                  Choose Your Working Folder
                </h1>
                <p className="mt-1 text-sm text-muted">
                  Pick where Open Etsy Studio stores your database, raw supplier photos, contact
                  sheets, and clean scenes. Saved once so you won&apos;t be asked again.
                </p>
              </div>

              <div className="space-y-2.5 rounded-control border border-hair bg-bg p-4">
                <label htmlFor="setup-data-dir" className="label">
                  Data &amp; Working Folder
                </label>
                <div className="flex flex-wrap gap-2">
                  <input
                    id="setup-data-dir"
                    value={dataDirInput}
                    onChange={(e) => setDataDirInput(e.target.value)}
                    placeholder="e.g. D:\EtsyStudio"
                    className="input min-h-[40px] flex-1 font-mono text-xs"
                  />
                  <button
                    type="button"
                    disabled={pickingField !== null}
                    onClick={() => void handleBrowseFolder("data")}
                    className="btn-secondary min-h-[40px] text-xs"
                  >
                    {pickingField === "data" ? (
                      <Loader2 size={14} className="animate-spin" />
                    ) : (
                      <FolderOpen size={14} />
                    )}
                    <span>Browse…</span>
                  </button>
                  <button
                    type="button"
                    disabled={checkingPath}
                    onClick={() => void handleInspectFolder(dataDirInput)}
                    className="btn-secondary min-h-[40px] text-xs"
                  >
                    {checkingPath ? "Checking…" : "Check"}
                  </button>
                </div>

                {inspection && (
                  <div className="flex flex-wrap items-center gap-2 pt-1 font-mono text-[11px]">
                    <span
                      className={`chip border-line ${
                        inspection.writable
                          ? "bg-ok-bg text-ok-fg"
                          : "bg-danger-bg text-danger-fg"
                      }`}
                    >
                      {inspection.writable ? "Writable" : "Not writable"}
                    </span>
                    <span
                      className={`chip border-line ${
                        inspection.hasStudioDb
                          ? "bg-ok-bg text-ok-fg"
                          : "bg-card text-muted"
                      }`}
                    >
                      {inspection.hasStudioDb
                        ? "Existing Studio database found"
                        : "New / empty folder"}
                    </span>
                    {inspection.hasAssetsDir && (
                      <span className="chip border-hair bg-card text-muted">
                        {inspection.assetFileCount} asset file(s)
                      </span>
                    )}
                    {inspection.error && (
                      <span className="font-semibold text-danger-fg">{inspection.error}</span>
                    )}
                  </div>
                )}

                {isSwitchingToExistingDb && (
                  <p className="rounded-control border border-line bg-ok-bg px-3 py-2 text-xs font-semibold text-ok-fg">
                    This folder already has a Studio database. Clicking &quot;Open Existing Studio →&quot; will load your saved shops and skip setup.
                  </p>
                )}
              </div>

              <div className="space-y-2.5 rounded-control border border-hair bg-bg p-4">
                <label htmlFor="setup-export-dir" className="label">
                  Direct Export Folder (Optional)
                </label>
                <div className="flex flex-wrap gap-2">
                  <input
                    id="setup-export-dir"
                    value={exportDirInput}
                    onChange={(e) => setExportDirInput(e.target.value)}
                    placeholder="Leave blank to download listing packs as browser ZIPs"
                    className="input min-h-[40px] flex-1 font-mono text-xs"
                  />
                  <button
                    type="button"
                    disabled={pickingField !== null}
                    onClick={() => void handleBrowseFolder("export")}
                    className="btn-secondary min-h-[40px] text-xs"
                  >
                    {pickingField === "export" ? (
                      <Loader2 size={14} className="animate-spin" />
                    ) : (
                      <FolderOpen size={14} />
                    )}
                    <span>Browse…</span>
                  </button>
                </div>
              </div>

              <p className="text-xs text-muted">
                Saved to{" "}
                <code className="rounded bg-bg-2 px-1.5 py-0.5 font-mono text-[11px] text-ink">
                  {status.configPath || "~/.open-etsy-studio/config.json"}
                </code>{" "}
                and shared automatically across the Server, Bridge, CLI, and MCP.
              </p>
            </div>
          )}

          {step === 2 && (
            <div className="space-y-4">
              <div>
                <p className="mono-head">Step 2 of 6</p>
                <h1 className="mt-1 font-display text-2xl font-bold text-ink">
                  Shop Identity & Brand Voice
                </h1>
                <p className="mt-1 text-sm text-muted">
                  Your AI agent reads these rules before drafting every listing title, description,
                  and tag set.
                </p>
              </div>

              <div className="grid gap-4 sm:grid-cols-2">
                <div>
                  <label htmlFor="setup-shop-name" className="label">
                    Shop name
                  </label>
                  <input
                    id="setup-shop-name"
                    value={shopName}
                    onChange={(e) => setShopName(e.target.value)}
                    placeholder="e.g. Copper & Clay Goods"
                    className="input"
                  />
                </div>
                <div>
                  <label htmlFor="setup-niche" className="label">
                    Niche / category focus
                  </label>
                  <input
                    id="setup-niche"
                    value={niche}
                    onChange={(e) => setNiche(e.target.value)}
                    placeholder="e.g. Minimalist desk lamps & planters"
                    className="input"
                  />
                </div>
              </div>

              <div>
                <label htmlFor="setup-voice" className="label">
                  Writing voice
                </label>
                <textarea
                  id="setup-voice"
                  rows={2}
                  value={voice}
                  onChange={(e) => setVoice(e.target.value)}
                  className="input min-h-[76px] py-2"
                />
              </div>

              <div>
                <label htmlFor="setup-banned" className="label">
                  Banned phrases / clichés
                </label>
                <input
                  id="setup-banned"
                  value={bannedLanguage}
                  onChange={(e) => setBannedLanguage(e.target.value)}
                  className="input"
                />
              </div>

              <div>
                <label htmlFor="setup-footer" className="label">
                  Default policy footer (optional)
                </label>
                <textarea
                  id="setup-footer"
                  rows={2}
                  value={policyFooter}
                  onChange={(e) => setPolicyFooter(e.target.value)}
                  placeholder="Care instructions, dispatch window, or packaging note appended to listings."
                  className="input min-h-[72px] py-2"
                />
              </div>
            </div>
          )}

          {step === 3 && (
            <div className="space-y-4">
              <div>
                <p className="mono-head">Step 3 of 6</p>
                <h1 className="mt-1 font-display text-2xl font-bold text-ink">
                  Pricing Markup & Rounding
                </h1>
                <p className="mt-1 text-sm text-muted">
                  Auto-calculate suggested Etsy sell prices from supplier cost across My Products
                  and spreadsheet exports.
                </p>
              </div>

              <div className="grid gap-4 sm:grid-cols-2">
                <div>
                  <label htmlFor="setup-markup" className="label">
                    Markup multiplier
                  </label>
                  <input
                    id="setup-markup"
                    type="number"
                    min="0"
                    step="0.1"
                    value={markupMultiplier}
                    onChange={(e) => setMarkupMultiplier(e.target.value)}
                    className="input font-mono"
                  />
                </div>
                <div>
                  <label htmlFor="setup-rounding" className="label">
                    Price ending rule
                  </label>
                  <select
                    id="setup-rounding"
                    value={rounding}
                    onChange={(e) => setRounding(normalizePricingRounding(e.target.value))}
                    className="input"
                  >
                    {ROUNDING_CHOICES.map((choice) => (
                      <option key={choice.value} value={choice.value}>
                        {choice.label}
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              <div className="flex flex-wrap items-center justify-between gap-4 rounded-card border-2 border-line bg-accent-soft p-4 shadow-hard-xs">
                <div>
                  <div className="mono-head text-accent-text">Live preview calculator</div>
                  <p className="mt-1 text-sm text-ink">
                    {pricingSummary ? `Rule: ${pricingSummary}` : "Auto-pricing disabled"}
                  </p>
                </div>
                <div className="font-mono text-2xl font-bold text-ink">
                  $12.50 →{" "}
                  <span className="text-accent-text">
                    {previewPrice ? formatSellPriceDisplay(previewPrice.formatted) : "Manual"}
                  </span>
                </div>
              </div>
            </div>
          )}

          {step === 4 && (
            <div className="space-y-4">
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div>
                  <p className="mono-head">Step 4 of 6</p>
                  <h1 className="mt-1 font-display text-2xl font-bold text-ink">
                    Scene Blueprint & Photo Slots
                  </h1>
                  <p className="mt-1 text-sm text-muted">
                    Choose how many listing scenes your agent prepares and writes prompts for.
                  </p>
                </div>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => applyPreset("4")}
                    className="btn-secondary min-h-[34px] px-3 text-xs"
                  >
                    4-Slot Starter
                  </button>
                  <button
                    type="button"
                    onClick={() => applyPreset("6")}
                    className="btn-secondary min-h-[34px] px-3 text-xs"
                  >
                    6-Slot Etsy Pack
                  </button>
                </div>
              </div>

              <div className="space-y-2.5">
                {sceneSlots.map((slot, idx) => (
                  <div
                    key={slot.id}
                    className="grid gap-2 rounded-control border border-hair bg-bg p-3 sm:grid-cols-[1fr_2fr_auto]"
                  >
                    <input
                      value={slot.label}
                      onChange={(e) => updateSlot(idx, { label: e.target.value })}
                      aria-label={`Slot ${idx + 1} label`}
                      className="input min-h-[36px] text-xs font-bold"
                    />
                    <input
                      value={slot.prompt}
                      onChange={(e) =>
                        updateSlot(idx, {
                          prompt: e.target.value,
                          mode: e.target.value.trim() ? "custom" : "auto",
                        })
                      }
                      aria-label={`Slot ${idx + 1} direction`}
                      placeholder="Auto lighting & surface direction (or write custom direction)"
                      className="input min-h-[36px] text-xs"
                    />
                    <label className="inline-flex cursor-pointer items-center gap-1.5 px-2 text-xs font-semibold text-ink">
                      <input
                        type="checkbox"
                        checked={slot.enabled}
                        onChange={(e) => updateSlot(idx, { enabled: e.target.checked })}
                        className="h-4 w-4 accent-accent"
                      />
                      On
                    </label>
                  </div>
                ))}
              </div>
            </div>
          )}

          {step === 5 && (
            <div className="space-y-4">
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div>
                  <p className="mono-head">Step 5 of 6</p>
                  <h1 className="mt-1 font-display text-2xl font-bold text-ink">
                    Connect Your AI Agent
                  </h1>
                  <p className="mt-1 text-sm text-muted">
                    No API keys needed — plug Open Etsy Studio directly into your existing agent
                    subscription via MCP or <code className="font-mono text-xs text-ink">studio-cli</code>.
                  </p>
                </div>
                <span
                  className={`chip border-line ${
                    status.agentListening || status.agentConnected || workerStatus?.available
                      ? "bg-ok-bg text-ok-fg"
                      : "bg-warn-bg text-warn-fg"
                  }`}
                >
                  <span
                    className={`h-2 w-2 rounded-full ${
                      status.agentListening || status.agentConnected
                        ? "bg-live animate-pulse"
                        : workerStatus?.available
                          ? "bg-live"
                          : "bg-warn-fg"
                    }`}
                  />
                  {status.agentListening
                    ? `Live Session Listening${status.agentListeners?.[0]?.agentName ? ` · ${status.agentListeners[0].agentName}` : ""}`
                    : status.agentConnected
                      ? "Agent Connected!"
                      : workerStatus?.available
                        ? "Auto-Worker Ready"
                        : "Waiting for agent…"}
                </span>
              </div>

              <div className="rounded-control border-2 border-line bg-bg p-3.5 text-xs shadow-hard-xs">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="font-bold text-ink">Built-in Auto-Worker Status</div>
                  {workerStatus?.available ? (
                    <span className="chip border-line bg-ok-bg text-ok-fg">
                      <span className="h-2 w-2 rounded-full bg-live" />
                      Ready · Zero MCP Config
                    </span>
                  ) : workerStatus ? (
                    <span className="chip border-line bg-warn-bg text-warn-fg">
                      No local CLI detected
                    </span>
                  ) : (
                    <span className="chip border-hair bg-card text-muted">Checking…</span>
                  )}
                </div>
                {workerStatus?.available ? (
                  <p className="mt-1.5 text-muted">
                    Detected engine(s):{" "}
                    <strong className="font-semibold text-ink">
                      {workerStatus.providers
                        .filter((p) => p.available)
                        .map((p) => p.name)
                        .join(", ")}
                    </strong>
                    . Copywriting, Prompt Packs, and Google Flow already work automatically with{" "}
                    <strong className="font-semibold text-ink">zero MCP config</strong>.
                  </p>
                ) : workerStatus ? (
                  <p className="mt-1.5 text-muted">
                    No local AI CLI was detected on <code className="font-mono text-ink">PATH</code>.
                    Configure a Direct API key or local Ollama in{" "}
                    <strong className="font-semibold text-ink">Agent &amp; Storage</strong> after
                    finishing the wizard, or connect an MCP client below.
                  </p>
                ) : null}
              </div>

              <div className="pt-1">
                <p className="mono-head">Optional: MCP &amp; Live Session Bridge</p>
              </div>

              <div className="rounded-control border-2 border-line bg-bg-2 p-3 text-xs">
                <div className="font-bold text-ink">Live Session Mode (One-Prompt Bridge)</div>
                <p className="mt-1 text-muted">
                  Tell your agent:{" "}
                  <code className="font-mono font-semibold text-ink">
                    &quot;Run open-etsy-studio in live session mode&quot;
                  </code>{" "}
                  so clicking Generate in the browser wakes it automatically.
                </p>
                <div className="mt-2 flex flex-wrap items-center justify-between gap-2 rounded-control border border-hair bg-card px-2.5 py-2">
                  <code className="overflow-x-auto font-mono text-[11px] font-semibold text-ink">
                    {bridgeCommand}
                  </code>
                  <button
                    type="button"
                    onClick={() => void handleCopy("bridge", bridgeCommand)}
                    className="cursor-pointer whitespace-nowrap font-bold text-accent-text hover:underline"
                  >
                    {copiedKey === "bridge" ? "Copied" : "Copy bridge"}
                  </button>
                </div>
              </div>

              <div role="group" aria-label="AI client tabs" className="flex flex-wrap gap-2">
                {(
                  [
                    { id: "antigravity", label: "Antigravity" },
                    { id: "claude", label: "Claude Code" },
                    { id: "cursor", label: "Cursor" },
                    { id: "codex", label: "Codex" },
                  ] as const
                ).map((tab) => (
                  <button
                    key={tab.id}
                    type="button"
                    aria-pressed={agentTab === tab.id}
                    onClick={() => setAgentTab(tab.id)}
                    className={`min-h-[34px] cursor-pointer rounded-control border-2 px-3 text-xs font-bold transition ${
                      agentTab === tab.id
                        ? "border-line bg-accent text-accent-on shadow-hard-xs"
                        : "border-hair bg-bg-2 text-muted hover:border-line hover:text-ink"
                    }`}
                  >
                    {tab.label}
                  </button>
                ))}
              </div>

              <div className="relative rounded-control border-2 border-line bg-terminal-bg p-4 text-terminal-fg">
                <button
                  type="button"
                  onClick={() => void handleCopy("mcp", mcpConfig)}
                  className="absolute right-3 top-3 inline-flex cursor-pointer items-center gap-1 rounded-sm border border-hair/30 bg-card/10 px-2 py-1 font-mono text-[11px] font-semibold text-terminal-fg hover:bg-card/20"
                >
                  {copiedKey === "mcp" ? <Check size={12} /> : <Copy size={12} />}
                  <span>{copiedKey === "mcp" ? "Copied" : "Copy"}</span>
                </button>
                <pre className="overflow-x-auto pr-20 font-mono text-xs leading-relaxed">
                  {mcpConfig}
                </pre>
              </div>

              <div className="flex flex-wrap items-center justify-between gap-2 rounded-control border border-hair bg-bg p-3 text-xs">
                <span className="text-muted">
                  CLI fallback: <code className="font-mono font-bold text-ink">{cliCommand}</code>
                </span>
                <button
                  type="button"
                  onClick={() => void handleCopy("cli", cliCommand)}
                  className="cursor-pointer font-bold text-accent-text hover:underline"
                >
                  Copy command
                </button>
              </div>
            </div>
          )}

          {step === 6 && (
            <div className="space-y-4">
              <div>
                <p className="mono-head">Step 6 of 6 · Optional</p>
                <h1 className="mt-1 font-display text-2xl font-bold text-ink">
                  Chrome Extension Clipper
                </h1>
                <p className="mt-1 text-sm text-muted">
                  Clip supplier photos, prices, and titles directly from AliExpress or any product
                  page — it auto-pairs with this local studio tab.
                </p>
              </div>

              <ol className="space-y-2 rounded-control border border-hair bg-bg p-4 text-sm text-ink">
                <li>
                  1. Open <code className="rounded bg-bg-2 px-1.5 py-0.5 font-mono text-xs">chrome://extensions</code> and enable{" "}
                  <strong>Developer mode</strong>.
                </li>
                <li>
                  2. Click <strong>Load unpacked</strong> and select the{" "}
                  <code className="rounded bg-bg-2 px-1.5 py-0.5 font-mono text-xs">extension/</code> folder inside{" "}
                  <code className="rounded bg-bg-2 px-1.5 py-0.5 font-mono text-xs">open-etsy-studio</code>.
                </li>
                <li>
                  3. Keep <code className="rounded bg-bg-2 px-1.5 py-0.5 font-mono text-xs">{status.serverUrl}</code> open — the clipper pairs automatically with zero login.
                </li>
              </ol>

              <div className="flex items-start gap-2.5 rounded-control border border-line bg-ok-bg p-3.5 text-xs text-ok-fg">
                <Sparkles size={16} className="mt-0.5 shrink-0" aria-hidden="true" />
                <div>
                  <strong className="font-bold">Everything stays on your machine.</strong> Data path:{" "}
                  <code className="font-mono">{status.dataDir}</code>
                </div>
              </div>
            </div>
          )}

          <div className="flex flex-wrap items-center justify-between gap-3 border-t border-hair pt-4">
            <button
              type="button"
              disabled={step === 1 || saving || skipping || applyingFolder}
              onClick={() => setStep((s) => Math.max(1, s - 1))}
              className="btn-secondary min-h-[40px] text-xs"
            >
              <ArrowLeft size={14} aria-hidden="true" />
              <span>Back</span>
            </button>

            <div className="flex items-center gap-2">
              {step < 6 && (
                <button
                  type="button"
                  disabled={saving || skipping || applyingFolder}
                  onClick={() => void handleSkipSetup()}
                  className="inline-flex min-h-[40px] cursor-pointer items-center gap-1.5 rounded-control px-3 text-xs font-semibold text-muted transition hover:text-ink disabled:cursor-not-allowed disabled:opacity-50"
                >
                  {skipping && <Loader2 size={13} className="animate-spin" aria-hidden="true" />}
                  <span>Skip for now</span>
                </button>
              )}
              {step === 1 ? (
                <button
                  type="button"
                  disabled={applyingFolder || skipping || !dataDirInput.trim()}
                  onClick={() => void handleApplyFolderAndContinue()}
                  className="btn-primary min-h-[40px] text-xs"
                >
                  {applyingFolder && <Loader2 size={14} className="animate-spin" aria-hidden="true" />}
                  <span>
                    {isSwitchingToExistingDb
                      ? "Open Existing Studio →"
                      : "Save Folder & Next →"}
                  </span>
                </button>
              ) : step < 6 ? (
                <button
                  type="button"
                  disabled={skipping}
                  onClick={() => setStep((s) => Math.min(6, s + 1))}
                  className="btn-primary min-h-[40px] text-xs"
                >
                  <span>Next</span>
                  <ArrowRight size={14} aria-hidden="true" />
                </button>
              ) : (
                <button
                  type="button"
                  disabled={saving || skipping}
                  onClick={() => void handleFinish()}
                  className="btn-primary min-h-[42px] px-5 text-sm"
                >
                  {saving && <Loader2 size={15} className="animate-spin" aria-hidden="true" />}
                  <span>Launch My Studio →</span>
                </button>
              )}
            </div>
          </div>
        </section>
      </div>
    </div>
  );
}
