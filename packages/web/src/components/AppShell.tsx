import { useEffect, useState, type ReactNode } from "react";
import { NavLink, useLocation } from "react-router-dom";
import {
  Bot,
  ChevronDown,
  ChevronUp,
  FolderKanban,
  HardDrive,
  ListChecks,
  NotebookPen,
  PanelLeftClose,
  PanelLeftOpen,
  PlusCircle,
  Sheet,
  ShieldCheck,
  Store,
} from "lucide-react";
import type { ShopRecord, StudioStatus } from "../lib/types";
import { BrandLogo, BrandMark } from "./BrandLogo";

export interface AppShellProps {
  status: StudioStatus;
  activeShop: ShopRecord | null;
  sseConnected: boolean;
  queuedTasks: number;
  onSelectShop: (shopId: string) => void;
  onOpenQueue: () => void;
  children: ReactNode;
}

const SHOW_SETUP_STORAGE_KEY = "oes_show_setup";
const SETUP_ROUTES = ["/scrubber", "/shop-profiles", "/agent"];

const DAILY_NAV_ITEMS = [
  { to: "/harvest", label: "1. Add Products", icon: PlusCircle },
  { to: "/catalog", label: "2. My Products", icon: FolderKanban },
  { to: "/studio", label: "3. Listing Notebook", icon: NotebookPen },
  { to: "/sheets", label: "4. Export & Sheets", icon: Sheet },
];

const SETUP_NAV_ITEMS = [
  { to: "/scrubber", label: "Photo Cleaner", icon: ShieldCheck },
  { to: "/shop-profiles", label: "Shop Rules", icon: Store },
  { to: "/agent", label: "Agent & Storage", icon: Bot },
];

export function AppShell({
  status,
  activeShop,
  sseConnected,
  queuedTasks,
  onSelectShop,
  onOpenQueue,
  children,
}: AppShellProps) {
  const location = useLocation();
  const [collapsed, setCollapsed] = useState(false);
  const [showSetup, setShowSetup] = useState(false);

  useEffect(() => {
    try {
      setShowSetup(window.localStorage.getItem(SHOW_SETUP_STORAGE_KEY) === "true");
    } catch {
      // Ignore storage errors
    }
  }, []);

  const onSetupRoute = SETUP_ROUTES.some(
    (route) => location.pathname === route || location.pathname.startsWith(`${route}/`),
  );
  const setupVisible = collapsed || showSetup || onSetupRoute;

  const toggleSetup = () => {
    setShowSetup((prev) => {
      const next = !prev;
      try {
        window.localStorage.setItem(SHOW_SETUP_STORAGE_KEY, String(next));
      } catch {
        // Ignore storage errors
      }
      return next;
    });
  };

  return (
    <div className="flex min-h-screen bg-bg text-ink">
      <aside
        className={`sticky top-0 flex h-screen shrink-0 flex-col border-r-2 border-line bg-bg-2 transition-all ${
          collapsed ? "w-[74px]" : "w-[248px]"
        }`}
      >
        <button
          type="button"
          onClick={() => setCollapsed((c) => !c)}
          aria-label={collapsed ? "Expand sidebar" : "Collapse sidebar"}
          className="absolute -right-3.5 top-4 z-20 inline-flex h-7 w-7 cursor-pointer items-center justify-center rounded-full border-2 border-line bg-card text-ink shadow-hard-xs hover:bg-bg-2"
        >
          {collapsed ? (
            <PanelLeftOpen size={14} aria-hidden="true" />
          ) : (
            <PanelLeftClose size={14} aria-hidden="true" />
          )}
        </button>

        <div
          className={`flex items-center border-b border-hair py-4 ${
            collapsed ? "justify-center px-2" : "justify-between gap-2 pl-3 pr-5"
          }`}
        >
          {collapsed ? (
            <BrandMark className="mx-auto h-9 w-9" priority />
          ) : (
            <BrandLogo className="h-9" priority />
          )}
        </div>

        {!collapsed && status.shops.length > 0 && (
          <div className="border-b border-hair px-3 py-3">
            <label htmlFor="sidebar-shop-switcher" className="mono-head mb-1 block">
              Active Shop
            </label>
            <select
              id="sidebar-shop-switcher"
              value={activeShop?.id ?? ""}
              onChange={(e) => onSelectShop(e.target.value)}
              className="min-h-[38px] w-full rounded-control border border-line bg-card px-2.5 text-xs font-bold text-ink shadow-hard-xs"
            >
              {status.shops.map((shop) => (
                <option key={shop.id} value={shop.id}>
                  {shop.shop_name}
                </option>
              ))}
            </select>
          </div>
        )}

        <nav aria-label="Studio navigation" className="flex-1 space-y-3 overflow-y-auto px-2 py-3">
          <div className="space-y-1">
            {!collapsed && <div className="mono-head px-2 pb-0.5">Daily Work</div>}
            {DAILY_NAV_ITEMS.map((item) => {
              const Icon = item.icon;
              return (
                <NavLink
                  key={item.to}
                  to={item.to}
                  title={collapsed ? item.label : undefined}
                  className={({ isActive }) =>
                    `flex min-h-[40px] items-center gap-2.5 rounded-control border px-2.5 text-xs font-bold transition ${
                      isActive
                        ? "border-line bg-accent text-accent-on shadow-hard-xs"
                        : "border-transparent text-ink hover:border-hair hover:bg-card"
                    } ${collapsed ? "justify-center px-0" : ""}`
                  }
                >
                  <Icon size={16} className="shrink-0" aria-hidden="true" />
                  {!collapsed && <span className="truncate">{item.label}</span>}
                </NavLink>
              );
            })}
          </div>

          <div className="border-t border-hair pt-2">
            {!collapsed && (
              <button
                type="button"
                aria-expanded={setupVisible}
                onClick={toggleSetup}
                className="mb-1 flex min-h-[34px] w-full cursor-pointer items-center justify-between rounded-control px-2 text-[11px] font-bold text-muted hover:bg-card hover:text-ink"
              >
                <span>{setupVisible ? "Hide Setup Tabs" : "Show Setup Tabs"}</span>
                {setupVisible ? <ChevronUp size={14} /> : <ChevronDown size={14} />}
              </button>
            )}
            {setupVisible && (
              <div className="space-y-1">
                {!collapsed && <div className="mono-head px-2 pb-0.5">Shop Setup</div>}
                {SETUP_NAV_ITEMS.map((item) => {
                  const Icon = item.icon;
                  return (
                    <NavLink
                      key={item.to}
                      to={item.to}
                      title={collapsed ? item.label : undefined}
                      className={({ isActive }) =>
                        `flex min-h-[38px] items-center gap-2.5 rounded-control border px-2.5 text-xs font-bold transition ${
                          isActive
                            ? "border-line bg-accent text-accent-on shadow-hard-xs"
                            : "border-transparent text-ink hover:border-hair hover:bg-card"
                        } ${collapsed ? "justify-center px-0" : ""}`
                      }
                    >
                      <Icon size={16} className="shrink-0" aria-hidden="true" />
                      {!collapsed && <span className="truncate">{item.label}</span>}
                    </NavLink>
                  );
                })}
              </div>
            )}
          </div>
        </nav>

        <div className="space-y-2 border-t border-hair p-3">
          {(() => {
            const processingCount = status.stats.processingTasks ?? 0;
            const activeCount = processingCount + queuedTasks;
            const isWorking = processingCount > 0 && status.agentConnected;
            const isListening = Boolean(status.agentListening);
            const listenerName =
              status.agentListeners?.[0]?.agentName ??
              status.agentHeartbeat?.agentName ??
              null;
            const badgeTitle = isWorking
              ? "Agent Working"
              : isListening
                ? "Live Session"
                : status.agentConnected
                  ? "Agent Connected"
                  : "Agent Idle";
            const badgeSubtitle = isWorking
              ? `${processingCount} active task${processingCount === 1 ? "" : "s"}`
              : isListening
                ? listenerName || "Listening for clicks"
                : !sseConnected
                  ? "Reconnecting…"
                  : status.agentConnected
                    ? "Live sync on"
                    : "Click Queue or connect";
            const dotClass = isWorking
              ? "bg-accent animate-pulse"
              : isListening
                ? "bg-live animate-pulse"
                : status.agentConnected
                  ? "bg-live"
                  : "bg-muted";
            return (
              <>
                <button
                  type="button"
                  onClick={onOpenQueue}
                  className={`btn-secondary min-h-[36px] w-full px-2.5 text-xs ${
                    collapsed ? "justify-center px-0" : "justify-between"
                  }`}
                >
                  <span className="inline-flex items-center gap-1.5">
                    <ListChecks size={14} aria-hidden="true" />
                    {!collapsed && <span>Queue</span>}
                  </span>
                  {!collapsed && (
                    <span
                      className={`rounded-full border border-line px-1.5 font-mono text-[10px] font-bold ${
                        activeCount > 0 ? "bg-accent text-accent-on" : "bg-bg-2 text-muted"
                      }`}
                    >
                      {activeCount}
                    </span>
                  )}
                </button>

                <div
                  className={`flex items-center gap-2 rounded-control border border-hair bg-card px-2.5 py-2 text-[11px] ${
                    collapsed ? "justify-center px-1" : ""
                  }`}
                  title={
                    isListening
                      ? `Live agent session listening${listenerName ? `: ${listenerName}` : ""}`
                      : status.agentConnected
                        ? "AI agent connected via MCP"
                        : "No recent AI agent heartbeat"
                  }
                >
                  <span className={`h-2.5 w-2.5 shrink-0 rounded-full ${dotClass}`} />
                  {!collapsed && (
                    <div className="min-w-0 leading-tight">
                      <div className="truncate font-bold text-ink">{badgeTitle}</div>
                      <div className="truncate font-mono text-[10px] text-muted">
                        {badgeSubtitle}
                      </div>
                    </div>
                  )}
                </div>
              </>
            );
          })()}

          {!collapsed && (
            <div className="flex items-center gap-1.5 px-1 font-mono text-[10px] text-muted">
              <HardDrive size={11} className="shrink-0" aria-hidden="true" />
              <span className="truncate">Local only · Zero telemetry</span>
            </div>
          )}
        </div>
      </aside>

      <main className="flex min-w-0 flex-1 flex-col">{children}</main>
    </div>
  );
}
