import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { BrowserRouter, Navigate, Route, Routes, useLocation } from "react-router-dom";
import { AlertCircle, Loader2 } from "lucide-react";
import { studioApi, useStudioEvents } from "./lib/api";
import type { StudioEventPayload, StudioStatus } from "./lib/types";
import { AgentQueueDrawer } from "./components/AgentQueueDrawer";
import { AppShell } from "./components/AppShell";
import { Toast, useToast } from "./components/Toast";
import { AgentConnectPage } from "./pages/AgentConnectPage";
import { CatalogPage } from "./pages/CatalogPage";
import { HarvestPage } from "./pages/HarvestPage";
import { ScrubberPage } from "./pages/ScrubberPage";
import { SetupWizardPage } from "./pages/SetupWizardPage";
import { SheetsPage } from "./pages/SheetsPage";
import { ShopRulesPage } from "./pages/ShopRulesPage";
import { StudioPage } from "./pages/StudioPage";

function StudioRouter() {
  const location = useLocation();
  const [status, setStatus] = useState<StudioStatus | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [queueOpen, setQueueOpen] = useState(false);
  const [refreshToken, setRefreshToken] = useState(0);
  const [lastEvent, setLastEvent] = useState<StudioEventPayload | null>(null);
  const lastRateLimitToastAtRef = useRef<string | null>(null);
  const { toast, showToast, dismissToast } = useToast();

  const refreshStatus = useCallback(async () => {
    try {
      const next = await studioApi.getStatus();
      setStatus(next);
      setLoadError(null);
    } catch (err: unknown) {
      setLoadError(err instanceof Error ? err.message : "Could not reach Studio server.");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void refreshStatus();
  }, [refreshStatus]);

  const handleEvent = useCallback(
    (event: StudioEventPayload) => {
      setLastEvent(event);
      setRefreshToken((n) => n + 1);
      if (event.type === "flow.status" && event.payload?.rateLimited === true) {
        const key = String(event.payload.rateLimitedAt ?? event.timestamp ?? "");
        if (key && lastRateLimitToastAtRef.current !== key) {
          lastRateLimitToastAtRef.current = key;
          const detail =
            (typeof event.payload.rateLimitMessage === "string" &&
              event.payload.rateLimitMessage.trim()) ||
            event.message ||
            "Google Flow was stopped because of a rate or quota limit. Your saved SEO copy and $0 I2I Prompt Pack are still intact.";
          showToast({
            tone: "error",
            title: "Google Flow rate limit reached — Flow stopped",
            detail,
            actionLabel: "Open Queue",
            onAction: () => setQueueOpen(true),
            autoDismissMs: 12000,
          });
        }
      }
      void refreshStatus();
    },
    [refreshStatus, showToast],
  );

  const { connected: sseConnected } = useStudioEvents(handleEvent);

  const activeShop = useMemo(() => {
    if (!status || status.shops.length === 0) return null;
    return status.shops.find((s) => s.id === status.activeShopId) ?? status.shops[0];
  }, [status]);

  const handleSelectShop = useCallback(
    async (shopId: string) => {
      try {
        await studioApi.activateShop(shopId);
        await refreshStatus();
        setRefreshToken((n) => n + 1);
      } catch (err: unknown) {
        showToast({
          tone: "error",
          title: "Could not switch shop",
          detail: err instanceof Error ? err.message : undefined,
        });
      }
    },
    [refreshStatus, showToast],
  );

  if (loading) {
    return (
      <div className="flex min-h-screen items-center justify-center gap-2 bg-bg text-sm font-semibold text-muted">
        <Loader2 size={18} className="animate-spin" aria-hidden="true" />
        <span>Starting Open Etsy Studio…</span>
      </div>
    );
  }

  if (loadError || !status) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-bg p-6">
        <div className="card max-w-md space-y-3 p-6 text-center">
          <AlertCircle size={24} className="mx-auto text-danger-fg" aria-hidden="true" />
          <h1 className="font-display text-lg font-bold text-ink">Local server offline</h1>
          <p className="text-sm text-muted">
            {loadError ?? "Start the Studio server with pnpm studio and refresh this page."}
          </p>
          <button type="button" onClick={() => void refreshStatus()} className="btn-primary text-xs">
            Retry connection
          </button>
        </div>
      </div>
    );
  }

  const isSetupRoute = location.pathname === "/setup";
  if (!status.setupCompleted && !isSetupRoute) {
    return <Navigate to="/setup" replace />;
  }

  if (isSetupRoute) {
    return (
      <>
        <SetupWizardPage
          status={status}
          activeShop={activeShop}
          onStatusRefresh={refreshStatus}
          onToast={showToast}
        />
        <Toast toast={toast} onDismiss={dismissToast} />
      </>
    );
  }

  const agentListening = Boolean(status.agentListening);
  const agentName =
    status.agentListeners?.[0]?.agentName ?? status.agentHeartbeat?.agentName ?? null;

  return (
    <>
      <AppShell
        status={status}
        activeShop={activeShop}
        sseConnected={sseConnected}
        queuedTasks={status.stats.queuedTasks}
        onSelectShop={(id) => void handleSelectShop(id)}
        onOpenQueue={() => setQueueOpen(true)}
      >
        <Routes>
          <Route path="/" element={<Navigate to="/catalog" replace />} />
          <Route
            path="/harvest"
            element={<HarvestPage activeShop={activeShop} onToast={showToast} />}
          />
          <Route
            path="/catalog"
            element={
              <CatalogPage
                shops={status.shops}
                activeShop={activeShop}
                exportDir={status.exportDir ?? null}
                agentListening={agentListening}
                refreshToken={refreshToken}
                onOpenQueue={() => setQueueOpen(true)}
                onToast={showToast}
              />
            }
          />
          <Route
            path="/studio"
            element={
              <StudioPage
                shops={status.shops}
                activeShop={activeShop}
                exportDir={status.exportDir ?? null}
                agentListening={agentListening}
                agentName={agentName}
                refreshToken={refreshToken}
                lastEvent={lastEvent}
                onToast={showToast}
              />
            }
          />
          <Route
            path="/studio/:productId"
            element={
              <StudioPage
                shops={status.shops}
                activeShop={activeShop}
                exportDir={status.exportDir ?? null}
                agentListening={agentListening}
                agentName={agentName}
                refreshToken={refreshToken}
                lastEvent={lastEvent}
                onToast={showToast}
              />
            }
          />
          <Route
            path="/sheets"
            element={
              <SheetsPage
                activeShop={activeShop}
                exportDir={status.exportDir ?? null}
                refreshToken={refreshToken}
                onStatusRefresh={refreshStatus}
                onToast={showToast}
              />
            }
          />
          <Route path="/scrubber" element={<ScrubberPage onToast={showToast} />} />
          <Route
            path="/shop-profiles"
            element={
              <ShopRulesPage
                shops={status.shops}
                activeShop={activeShop}
                agentListening={agentListening}
                onSelectShop={handleSelectShop}
                onStatusRefresh={refreshStatus}
                onToast={showToast}
              />
            }
          />
          <Route
            path="/agent"
            element={
              <AgentConnectPage
                status={status}
                onStatusRefresh={refreshStatus}
                onToast={showToast}
              />
            }
          />
          <Route path="*" element={<Navigate to="/catalog" replace />} />
        </Routes>
      </AppShell>

      <AgentQueueDrawer
        open={queueOpen}
        onClose={() => setQueueOpen(false)}
        shopId={activeShop?.id ?? null}
        agentConnected={status.agentConnected}
        agentListening={agentListening}
        refreshToken={refreshToken}
        onTasksChanged={() => {
          setRefreshToken((n) => n + 1);
          void refreshStatus();
        }}
      />

      <Toast toast={toast} onDismiss={dismissToast} />
    </>
  );
}

export function App() {
  return (
    <BrowserRouter>
      <StudioRouter />
    </BrowserRouter>
  );
}
