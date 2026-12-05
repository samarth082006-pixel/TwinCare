"use client";

import { AnimatePresence, motion } from "framer-motion";
import {
  Activity, Bell, BookOpen, ChevronsLeft, ChevronsRight, FileText, FlaskConical, Info, LayoutDashboard, Menu, Network,
  Settings, SlidersHorizontal, UserRound,
} from "lucide-react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { ReactNode, useEffect, useRef, useState } from "react";
import { STRATEGY_LABEL } from "@/lib/format";
import { onBackendWaking } from "@/lib/api";
import { useTwin } from "@/lib/twin-context";
import { cx, StatusBadge } from "./ui";

const GROUPS = [
  { label: "Twin", items: [
    { href: "/dashboard", label: "Overview", icon: LayoutDashboard },
    { href: "/digital-twin", label: "Digital Twin", icon: Network },
  ] },
  { label: "Run", items: [
    { href: "/scenarios", label: "Scenario Laboratory", icon: SlidersHorizontal },
    { href: "/optimisation", label: "Optimisation", icon: Activity },
  ] },
  { label: "Evidence", items: [
    { href: "/experiments", label: "Experiment Studio", icon: FlaskConical },
    { href: "/reports", label: "Resilience Reports", icon: FileText },
  ] },
];
const SECONDARY = [
  { href: "/docs", label: "Documentation", icon: BookOpen },
  { href: "/settings", label: "System Settings", icon: Settings },
  { href: "/about", label: "About TWINCARE", icon: Info },
];

/** The mark: a hospital marker inside its occupancy ring, as drawn on the map. */
export function Mark({ size = 22 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" aria-hidden className="shrink-0">
      <circle cx="12" cy="12" r="9" fill="none" stroke="var(--surface-3)" strokeWidth="3" />
      <path d="M12 3a9 9 0 1 1-8.56 11.78" fill="none" stroke="var(--accent)" strokeWidth="3" strokeLinecap="round" />
      <path d="M8.5 12h7M12 8.5v7" stroke="var(--ink)" strokeWidth="2" strokeLinecap="round" />
    </svg>
  );
}

function NavLink({ href, label, icon: Icon, collapsed, active }: { href: string; label: string; icon: typeof Activity; collapsed: boolean; active: boolean }) {
  return (
    <Link
      href={href} aria-current={active ? "page" : undefined} title={collapsed ? label : undefined}
      className={cx(
        "group relative flex h-8 items-center gap-2.5 rounded-lg px-2.5 text-[13.5px] transition-colors",
        active ? "bg-surface-2 text-ink before:absolute before:top-1.5 before:bottom-1.5 before:-left-3 before:w-[3px] before:rounded-r before:bg-accent" : "text-ink-2 hover:bg-surface-2/60 hover:text-ink",
        collapsed && "justify-center px-0",
      )}
    >
      <Icon className={cx("size-4 shrink-0", active ? "text-accent" : "text-ink-3 group-hover:text-ink-2")} aria-hidden />
      {!collapsed && <span className="truncate">{label}</span>}
    </Link>
  );
}

function Sidebar({ mobile = false, onNavigate }: { mobile?: boolean; onNavigate?: () => void }) {
  const pathname = usePathname();
  const [collapsedPref, setCollapsed] = useState(false);
  const collapsed = !mobile && collapsedPref;
  const isActive = (href: string) => pathname === href || pathname.startsWith(href + "/");
  return (
    <nav aria-label="Primary" onClick={(e) => { if (onNavigate && (e.target as HTMLElement).closest("a")) onNavigate(); }}
      className={cx("no-print top-0 h-screen shrink-0 flex-col border-r border-line bg-[#0a1120] transition-[width] duration-200", mobile ? "flex" : "sticky hidden lg:flex", collapsed ? "w-[64px]" : "w-[244px]")}>
      <div className={cx("flex h-14 items-center gap-2.5 px-4", collapsed && "justify-center px-0")}>
        <Mark />
        {!collapsed && (
          <div className="leading-tight">
            <div className="display text-[21px] text-ink">TWINCARE</div>
            <div className="text-[11.5px] text-ink-3">Bengaluru health twin</div>
          </div>
        )}
      </div>
      <div className="flex flex-1 flex-col overflow-y-auto px-3 pb-3">
        {GROUPS.map((g) => (
          <div key={g.label} className="mt-4 flex flex-col gap-0.5 first:mt-2">
            {!collapsed && <div className="mb-1 px-2.5 text-[11.5px] text-ink-3">{g.label}</div>}
            {g.items.map((n) => <NavLink key={n.href} {...n} collapsed={collapsed} active={isActive(n.href)} />)}
          </div>
        ))}
        <div className="mt-auto flex flex-col gap-0.5 pt-4">
          {SECONDARY.map((n) => <NavLink key={n.href} {...n} collapsed={collapsed} active={isActive(n.href)} />)}
        </div>
      </div>
      <button
        onClick={() => setCollapsed((c) => !c)} aria-label={collapsed ? "Expand navigation" : "Collapse navigation"}
        className={cx("flex h-11 items-center gap-2 border-t border-line px-5 text-[13px] text-ink-3 transition-colors hover:text-ink", collapsed && "justify-center px-0", mobile && "hidden")}
      >
        {collapsed ? <ChevronsRight className="size-4" /> : <><ChevronsLeft className="size-4" /> Collapse</>}
      </button>
    </nav>
  );
}

function Notifications() {
  const { overview } = useTwin();
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  const alerts = overview?.alerts || [];
  useEffect(() => {
    if (!open) return;
    const close = (e: MouseEvent) => !ref.current?.contains(e.target as Node) && setOpen(false);
    const esc = (e: KeyboardEvent) => e.key === "Escape" && setOpen(false);
    document.addEventListener("mousedown", close);
    document.addEventListener("keydown", esc);
    return () => {
      document.removeEventListener("mousedown", close);
      document.removeEventListener("keydown", esc);
    };
  }, [open]);
  return (
    <div className="relative" ref={ref}>
      <button
        onClick={() => setOpen((o) => !o)} aria-expanded={open} aria-label={`Notifications: ${alerts.length} alerts`}
        className="relative flex size-9 items-center justify-center rounded-lg text-ink-2 transition-colors hover:bg-surface-2 hover:text-ink"
      >
        <Bell className="size-4" aria-hidden />
        {alerts.length > 0 && (
          <span className="num absolute top-0.5 right-0.5 min-w-4 rounded-full bg-crit px-1 text-[10px] leading-4 text-white">{alerts.length}</span>
        )}
      </button>
      <AnimatePresence>
        {open && (
          <motion.div
            initial={{ opacity: 0, y: -4 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, y: -4 }} transition={{ duration: 0.12 }}
            className="absolute right-0 z-40 mt-2 w-96 rounded-xl border border-line bg-surface p-2 shadow-xl shadow-black/40"
          >
            <div className="px-2 py-1.5 text-[13px] font-medium text-ink-2">Alerts from the active network state</div>
            {alerts.length === 0 ? (
              <div className="px-2 py-3 text-[13px] text-ink-3">No active alerts.</div>
            ) : (
              <ul className="max-h-80 overflow-y-auto">
                {alerts.map((a, i) => (
                  <li key={i} className="flex items-start gap-2 rounded px-2 py-2 text-[13px] hover:bg-surface-2">
                    <StatusBadge status={a.severity === "critical" ? "critical" : "warning"} label={a.severity === "critical" ? "Critical" : "Warning"} />
                    <span className="text-ink-2">{a.message}</span>
                  </li>
                ))}
              </ul>
            )}
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}

function TopBar({ onMenu }: { onMenu: () => void }) {
  const { overview, health, healthError } = useTwin();
  const active = overview?.active_simulation;
  const running = overview?.running_simulations || [];
  const [waking, setWaking] = useState(false);
  useEffect(() => onBackendWaking(setWaking), []);
  const backend = waking ? "waking" : healthError ? "offline" : health ? health.status : "connecting";
  return (
    <header className="no-print sticky top-0 z-30 flex h-14 items-center gap-4 border-b border-line bg-[rgb(13_21_36/0.9)] px-4 backdrop-blur-md lg:px-8">
      <button onClick={onMenu} aria-label="Open navigation" className="-ml-1 flex size-9 items-center justify-center rounded-lg text-ink-2 hover:bg-surface-2 hover:text-ink lg:hidden"><Menu className="size-5" /></button>
      <div className="hidden min-w-0 items-center gap-2 text-[13px] xl:flex">
        <span className="truncate font-medium text-ink">Bengaluru</span>
        <span className="whitespace-nowrap text-ink-3">synthetic network</span>
      </div>
      <div className="hidden h-5 w-px bg-line xl:block" />
      <div className="flex min-w-0 items-center gap-2 text-[13px]">
        <span className="hidden whitespace-nowrap text-ink-3 sm:inline">Twin showing</span>
        {active ? (
          <Link href="/digital-twin" className="truncate font-medium text-ink hover:text-accent">
            {active.scenario_name} <span className="text-ink-3">· {STRATEGY_LABEL[active.strategy] || active.strategy}</span>
          </Link>
        ) : (
          <span className="font-medium text-ink">Initial network state</span>
        )}
      </div>
      <div className="ml-auto flex items-center gap-3">
        <span className="hidden items-center gap-2 text-[13px] text-ink-2 md:flex" role="status">
          <span className={cx("size-2 rounded-full", running.length ? "animate-pulse bg-accent" : active ? "bg-ok" : "bg-line-strong")} aria-hidden />
          {running.length > 0 ? `${running.length} simulation${running.length > 1 ? "s" : ""} running` : active ? "Run complete" : "No run loaded"}
        </span>
        <span className="flex items-center gap-2 text-[13px] text-ink-2" role="status" title={backend === "ok" ? "Server connected" : undefined}>
          <span className={cx("size-2 rounded-full", backend === "ok" ? "bg-ok" : backend === "offline" ? "bg-crit" : cx("bg-warn", backend === "waking" && "animate-pulse"))} aria-hidden />
          <span className={backend === "ok" ? "sr-only" : ""}>{backend === "ok" ? "Server connected" : backend === "waking" ? "Starting the server, this can take a minute" : backend === "offline" ? "Server unreachable" : backend === "connecting" ? "Connecting" : "Server degraded"}</span>
          {backend === "ok" && <span className="hidden lg:inline">Live</span>}
        </span>
        <Notifications />
        <div className="flex items-center gap-2 pl-1 text-[13px] text-ink-3" title="Demonstrator identity (no authentication in this prototype)">
          <UserRound className="size-4 text-ink-3" aria-hidden /> Demonstrator
        </div>
      </div>
    </header>
  );
}

export function AppShell({ children }: { children: ReactNode }) {
  const pathname = usePathname();
  const [menu, setMenu] = useState(false);
  const bleed = pathname === "/digital-twin"; // the simulator takes the whole viewport
  useEffect(() => {
    if (!menu) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") setMenu(false); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [menu]);
  return (
    <div className="flex min-h-screen">
      <a href="#main" className="sr-only focus:not-sr-only focus:fixed focus:top-2 focus:left-2 focus:z-50 focus:rounded focus:bg-surface focus:px-3 focus:py-2">Skip to content</a>
      <Sidebar />
      <AnimatePresence>
        {menu && (
          <motion.div className="fixed inset-0 z-50 flex lg:hidden" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} transition={{ duration: 0.15 }} role="dialog" aria-modal="true" aria-label="Navigation">
            <motion.div initial={{ x: -24 }} animate={{ x: 0 }} exit={{ x: -24 }} transition={{ duration: 0.18 }}>
              <Sidebar mobile onNavigate={() => setMenu(false)} />
            </motion.div>
            <button className="flex-1 bg-black/50" aria-label="Close navigation" onClick={() => setMenu(false)} />
          </motion.div>
        )}
      </AnimatePresence>
      <div className="flex min-w-0 flex-1 flex-col">
        <TopBar onMenu={() => setMenu(true)} />
        <motion.main id="main" key={pathname} initial={{ opacity: 0, y: 4 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: 0.18 }} className={bleed ? "w-full flex-1" : "print-full mx-auto w-full max-w-[1520px] flex-1 px-4 pt-6 pb-10 lg:px-8 lg:pt-8"}>
          {children}
        </motion.main>
        {!bleed && <footer className="no-print border-t border-line px-4 py-3 lg:px-8 text-[12px] text-ink-3">
          Research prototype. All entities and data are synthetic. Not a clinical or operational decision system.
        </footer>}
      </div>
    </div>
  );
}
