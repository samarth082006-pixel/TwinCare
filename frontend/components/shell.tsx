"use client";

import { AnimatePresence, motion } from "framer-motion";
import {
  Activity, Bell, BookOpen, Bot, ChevronsLeft, ChevronsRight, FileText, FlaskConical, Info, LayoutDashboard, Network,
  Settings, Shield, SlidersHorizontal, Swords, UserRound,
} from "lucide-react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { ReactNode, useEffect, useRef, useState } from "react";
import { STRATEGY_LABEL } from "@/lib/format";
import { useTwin } from "@/lib/twin-context";
import { cx, StatusBadge } from "./ui";

const PRIMARY = [
  { href: "/dashboard", label: "Overview", icon: LayoutDashboard },
  { href: "/digital-twin", label: "Digital Twin", icon: Network },
  { href: "/scenarios", label: "Scenario Laboratory", icon: SlidersHorizontal },
  { href: "/agents", label: "Agent Command Centre", icon: Bot },
  { href: "/adversarial-arena", label: "Adversarial Arena", icon: Swords },
  { href: "/optimisation", label: "Optimisation", icon: Activity },
  { href: "/experiments", label: "Experiment Studio", icon: FlaskConical },
  { href: "/reports", label: "Resilience Reports", icon: FileText },
];
const SECONDARY = [
  { href: "/docs", label: "Documentation", icon: BookOpen },
  { href: "/settings", label: "System Settings", icon: Settings },
  { href: "/about", label: "About TWINCARE", icon: Info },
];

function NavLink({ href, label, icon: Icon, collapsed, active }: { href: string; label: string; icon: typeof Activity; collapsed: boolean; active: boolean }) {
  return (
    <Link
      href={href} aria-current={active ? "page" : undefined} title={collapsed ? label : undefined}
      className={cx(
        "group flex h-9 items-center gap-3 rounded-md px-2.5 text-[14px] transition-colors",
        active ? "bg-surface-3 text-ink" : "text-ink-2 hover:bg-surface-2 hover:text-ink",
      )}
    >
      <Icon className={cx("size-4 shrink-0", active ? "text-accent" : "text-ink-3 group-hover:text-ink-2")} aria-hidden />
      {!collapsed && <span className="truncate">{label}</span>}
    </Link>
  );
}

function Sidebar() {
  const pathname = usePathname();
  const [collapsed, setCollapsed] = useState(false);
  const isActive = (href: string) => pathname === href || pathname.startsWith(href + "/");
  return (
    <nav aria-label="Primary" className={cx("no-print sticky top-0 flex h-screen shrink-0 flex-col border-r border-line bg-surface transition-[width] duration-200", collapsed ? "w-[60px]" : "w-[232px]")}>
      <div className="flex h-14 items-center gap-2.5 border-b border-line px-3.5">
        <Shield className="size-5 shrink-0 text-accent" aria-hidden />
        {!collapsed && (
          <div className="leading-tight">
            <div className="text-[15px] font-semibold tracking-wide">TWINCARE</div>
            <div className="text-[11px] text-ink-3">Resilience intelligence</div>
          </div>
        )}
      </div>
      <div className="flex flex-1 flex-col gap-0.5 overflow-y-auto p-2">
        {PRIMARY.map((n) => <NavLink key={n.href} {...n} collapsed={collapsed} active={isActive(n.href)} />)}
        <div className="my-2 border-t border-line" />
        {SECONDARY.map((n) => <NavLink key={n.href} {...n} collapsed={collapsed} active={isActive(n.href)} />)}
      </div>
      <button
        onClick={() => setCollapsed((c) => !c)} aria-label={collapsed ? "Expand navigation" : "Collapse navigation"}
        className="flex h-10 items-center gap-2 border-t border-line px-4 text-[13px] text-ink-3 hover:text-ink"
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
        className="relative flex size-9 items-center justify-center rounded-md text-ink-2 hover:bg-surface-2 hover:text-ink"
      >
        <Bell className="size-4" aria-hidden />
        {alerts.length > 0 && (
          <span className="num absolute -top-0.5 -right-0.5 min-w-4 rounded-full bg-crit px-1 text-[10px] leading-4 text-white">{alerts.length}</span>
        )}
      </button>
      <AnimatePresence>
        {open && (
          <motion.div
            initial={{ opacity: 0, y: -4 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, y: -4 }} transition={{ duration: 0.12 }}
            className="absolute right-0 z-40 mt-2 w-96 rounded-lg border border-line bg-surface p-2 shadow-xl shadow-black/40"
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

function TopBar() {
  const { overview, health, healthError } = useTwin();
  const active = overview?.active_simulation;
  const running = overview?.running_simulations || [];
  const backend = healthError ? "offline" : health ? health.status : "connecting";
  return (
    <header className="no-print sticky top-0 z-30 flex h-14 items-center gap-4 border-b border-line bg-[color-mix(in_oklab,var(--bg)_92%,transparent)] px-6 backdrop-blur">
      <div className="flex min-w-0 items-center gap-2 text-[13px]">
        <span className="whitespace-nowrap text-ink-3">Workspace</span>
        <span className="truncate font-medium text-ink">Synthetic regional network</span>
      </div>
      <div className="h-5 w-px bg-line" />
      <div className="flex min-w-0 items-center gap-2 text-[13px]">
        <span className="whitespace-nowrap text-ink-3">Twin showing</span>
        {active ? (
          <Link href="/digital-twin" className="truncate font-medium text-ink hover:text-accent">
            {active.scenario_name} <span className="text-ink-3">· {STRATEGY_LABEL[active.strategy] || active.strategy}</span>
          </Link>
        ) : (
          <span className="font-medium text-ink">Initial network state</span>
        )}
      </div>
      <div className="ml-auto flex items-center gap-3">
        {running.length > 0 ? <StatusBadge status="running" label={`${running.length} simulation${running.length > 1 ? "s" : ""} running`} />
          : active ? <StatusBadge status="completed" label="Simulation completed" /> : <StatusBadge status="idle" label="No simulation" />}
        <StatusBadge
          status={backend === "ok" ? "ok" : backend === "offline" ? "offline" : backend === "connecting" ? "waiting" : "degraded"}
          label={backend === "ok" ? "Backend connected" : backend === "offline" ? "Backend offline" : backend === "connecting" ? "Connecting" : "Backend degraded"}
        />
        <Notifications />
        <div className="flex items-center gap-2 rounded-md border border-line px-2 py-1 text-[13px] text-ink-2" title="Demonstrator identity (no authentication in this prototype)">
          <UserRound className="size-4 text-ink-3" aria-hidden /> Demonstrator
        </div>
      </div>
    </header>
  );
}

export function AppShell({ children }: { children: ReactNode }) {
  const pathname = usePathname();
  return (
    <div className="flex min-h-screen">
      <a href="#main" className="sr-only focus:not-sr-only focus:fixed focus:top-2 focus:left-2 focus:z-50 focus:rounded focus:bg-surface focus:px-3 focus:py-2">Skip to content</a>
      <Sidebar />
      <div className="flex min-w-0 flex-1 flex-col">
        <TopBar />
        <motion.main id="main" key={pathname} initial={{ opacity: 0, y: 4 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: 0.18 }} className="print-full mx-auto w-full max-w-[1480px] flex-1 px-6 py-6">
          {children}
        </motion.main>
        <footer className="no-print border-t border-line px-6 py-3 text-[12px] text-ink-3">
          Research prototype. All entities and data are synthetic. Not a clinical or operational decision system.
        </footer>
      </div>
    </div>
  );
}
