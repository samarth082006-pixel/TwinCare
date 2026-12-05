"use client";

import { AnimatePresence, motion } from "framer-motion";
import {
  Activity, Bell, BookOpen, Bot, Building2, CalendarClock, ChevronDown, ClipboardCheck, Database, FileText, FlaskConical, History, Info,
  LayoutDashboard, MapPin, Menu, Network, PlayCircle, Radar, ScrollText, Settings, SlidersHorizontal, X,
} from "lucide-react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { ReactNode, useEffect, useRef, useState } from "react";
import { onBackendWaking } from "@/lib/api";
import { useTwin } from "@/lib/twin-context";
import { useViewMode } from "@/lib/view-mode";
import { cx, StatusBadge } from "./ui";

type Item = { href: string; label: string; icon: typeof Activity; hint: string; exact?: boolean };
/** Pages grouped by what a healthcare manager is trying to do. */
export const GROUPS: { label: string; items: Item[] }[] = [
  { label: "Overview", items: [
    { href: "/dashboard", label: "Command Centre", icon: LayoutDashboard, hint: "What is happening, what could happen and what to do" },
    { href: "/network", label: "Healthcare Network", icon: Building2, hint: "Hospitals, districts and depots, and how they depend on each other" },
  ] },
  { label: "Monitor", items: [
    { href: "/monitor", label: "Emergency Monitoring", icon: Radar, hint: "Weather, disasters and disruptions that could affect care", exact: true },
    { href: "/monitor/forecast", label: "Risk Forecasts", icon: CalendarClock, hint: "What could happen in the next 6 to 72 hours" },
    { href: "/monitor/exposure", label: "Facilities in the Affected Area", icon: MapPin, hint: "Distances, nearest facilities and road access" },
  ] },
  { label: "Prepare", items: [
    { href: "/prepare", label: "Preparedness Planner", icon: ClipboardCheck, hint: "Turn a detected threat into a plan, step by step" },
    { href: "/scenarios", label: "Emergency Scenarios", icon: SlidersHorizontal, hint: "Build and edit what-if emergencies" },
    { href: "/optimisation", label: "Best Resource Distribution", icon: Activity, hint: "Compare ways of sharing beds, staff and supplies" },
  ] },
  { label: "Respond", items: [
    { href: "/mission", label: "Run Emergency Simulation", icon: PlayCircle, hint: "Play an emergency, see what goes wrong and test fixes" },
    { href: "/digital-twin", label: "Live Situation", icon: Network, hint: "The live map of hospitals, ambulances and districts" },
    { href: "/ai", label: "AI Coordination", icon: Bot, hint: "What each AI agent found and proposed" },
  ] },
  { label: "Analyse", items: [
    { href: "/experiments", label: "Compare Response Plans", icon: FlaskConical, hint: "Repeat an emergency many times to compare plans" },
    { href: "/history", label: "Experiment History", icon: History, hint: "Every simulation, mission and experiment so far" },
    { href: "/reports", label: "Intelligence Reports", icon: FileText, hint: "Printable records of runs, experiments and missions" },
  ] },
  { label: "System", items: [
    { href: "/system/data-sources", label: "Data Sources", icon: Database, hint: "Where live information comes from and how fresh it is" },
    { href: "/system/ai-activity", label: "AI Activity", icon: ScrollText, hint: "Full log of every agent decision" },
    { href: "/settings", label: "Settings", icon: Settings, hint: "Server, AI provider and data settings" },
    { href: "/docs", label: "Documentation", icon: BookOpen, hint: "How TWINCARE works and its formulas" },
    { href: "/about", label: "About TWINCARE", icon: Info, hint: "What this prototype is and is not" },
  ] },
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


function useIsActive() {
  const pathname = usePathname();
  return (href: string, exact = false) => pathname === href || (!exact && pathname.startsWith(href + "/"));
}

/** Mobile and narrow screens: every page in one sheet. */
function NavSheet({ onClose }: { onClose: () => void }) {
  const isActive = useIsActive();
  return (
    <motion.div className="fixed inset-0 z-50 flex xl:hidden" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} transition={{ duration: 0.15 }} role="dialog" aria-modal="true" aria-label="Navigation">
      <button className="absolute inset-0 bg-black/60" aria-label="Close navigation" onClick={onClose} />
      <motion.nav initial={{ y: -12 }} animate={{ y: 0 }} exit={{ y: -12 }} transition={{ duration: 0.18 }}
        onClick={(e) => { if ((e.target as HTMLElement).closest("a")) onClose(); }}
        className="relative m-3 h-fit w-full max-w-sm rounded-2xl border border-line bg-surface p-3 shadow-[var(--shadow-float)]">
        <div className="mb-2 flex items-center justify-between px-2 py-1">
          <span className="flex items-center gap-2"><Mark /><span className="display text-[20px]">TWINCARE</span></span>
          <button onClick={onClose} aria-label="Close" className="flex size-8 items-center justify-center rounded-lg text-ink-2 hover:bg-surface-2"><X className="size-4" /></button>
        </div>
        <div className="px-2 pb-2"><ViewSwitch /></div>
        <div className="max-h-[70vh] overflow-y-auto">
          {GROUPS.map((g, i) => (
            <div key={g.label} className={i ? "mt-2 border-t border-line pt-2" : ""}>
              <div className="px-3 pb-1 text-[12px] text-ink-3">{g.label}</div>
              {g.items.map(({ href, label, icon: Icon, exact }) => (
                <Link key={href} href={href} aria-current={isActive(href, exact) ? "page" : undefined}
                  className={cx("flex h-10 items-center gap-3 rounded-xl px-3 text-[14.5px]", isActive(href, exact) ? "bg-surface-2 text-ink" : "text-ink-2 hover:bg-surface-2")}>
                  <Icon className={cx("size-4", isActive(href, exact) ? "text-accent" : "text-ink-3")} aria-hidden />{label}
                </Link>
              ))}
            </div>
          ))}
        </div>
      </motion.nav>
    </motion.div>
  );
}

function usePopover() {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const close = (e: MouseEvent) => !ref.current?.contains(e.target as Node) && setOpen(false);
    const esc = (e: KeyboardEvent) => e.key === "Escape" && setOpen(false);
    document.addEventListener("mousedown", close);
    document.addEventListener("keydown", esc);
    return () => { document.removeEventListener("mousedown", close); document.removeEventListener("keydown", esc); };
  }, [open]);
  return { open, setOpen, ref };
}

function GroupMenu({ group }: { group: (typeof GROUPS)[number] }) {
  const { open, setOpen, ref } = usePopover();
  const isActive = useIsActive();
  const on = group.items.some((e) => isActive(e.href, e.exact));
  const right = group.label === "System";
  return (
    <div className="relative" ref={ref}>
      <button onClick={() => setOpen((o) => !o)} aria-expanded={open} aria-haspopup="menu"
        className={cx("relative flex h-8 items-center gap-1 rounded-full px-3.5 text-[13.5px] whitespace-nowrap transition-colors", on || open ? "text-ink" : "text-ink-3 hover:text-ink")}>
        {on && <motion.span layoutId="nav-pill" className="absolute inset-0 rounded-full bg-surface-3 shadow-[inset_0_1px_0_rgb(255_255_255/0.06)]" transition={{ type: "spring", stiffness: 500, damping: 40 }} />}
        <span className="relative">{group.label}</span>
        <ChevronDown className={cx("relative size-3.5 transition-transform", open && "rotate-180")} aria-hidden />
      </button>
      <AnimatePresence>
        {open && (
          <motion.div initial={{ opacity: 0, y: -4 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, y: -4 }} transition={{ duration: 0.12 }}
            className={cx("absolute top-full z-40 mt-3 w-80 rounded-2xl border border-line bg-surface p-1.5 shadow-[var(--shadow-float)]", right ? "right-0" : "left-1/2 -translate-x-1/2")}>
            {group.items.map(({ href, label, icon: Icon, hint, exact }) => (
              <Link key={href} href={href} onClick={() => setOpen(false)} aria-current={isActive(href, exact) ? "page" : undefined}
                className={cx("flex items-start gap-3 rounded-xl px-3 py-2.5 hover:bg-surface-2", isActive(href, exact) && "bg-surface-2")}>
                <Icon className={cx("mt-0.5 size-4 shrink-0", isActive(href, exact) ? "text-accent" : "text-ink-3")} aria-hidden />
                <span>
                  <span className="block text-[14px] text-ink">{label}</span>
                  <span className="mt-0.5 block text-[12.5px] leading-snug text-ink-3">{hint}</span>
                </span>
              </Link>
            ))}
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}

/** Simple / Advanced switch. Changes only what is shown. */
export function ViewSwitch() {
  const { mode, setMode } = useViewMode();
  return (
    <div role="radiogroup" aria-label="Interface detail" className="flex h-8 items-center rounded-full border border-line bg-surface-2 p-0.5 text-[12.5px]">
      {(["simple", "advanced"] as const).map((m) => (
        <button key={m} role="radio" aria-checked={mode === m} onClick={() => setMode(m)}
          title={m === "simple" ? "Plain-language view for managers" : "Adds technical detail: formulas, sources, agent reasoning"}
          className={cx("h-full rounded-full px-3 transition-colors", mode === m ? "bg-surface-3 text-ink" : "text-ink-3 hover:text-ink")}>
          {m === "simple" ? "Simple" : "Advanced"}
        </button>
      ))}
    </div>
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
  const running = overview?.running_simulations || [];
  const [waking, setWaking] = useState(false);
  useEffect(() => onBackendWaking(setWaking), []);
  const backend = waking ? "waking" : healthError ? "offline" : health ? health.status : "connecting";
  return (
    <header className="no-print sticky top-0 z-30 flex h-14 items-center gap-4 border-b border-line bg-[rgb(10_17_32/0.82)] px-4 backdrop-blur-xl lg:px-6">
      <button onClick={onMenu} aria-label="Open navigation" className="-ml-1 flex size-9 items-center justify-center rounded-lg text-ink-2 hover:bg-surface-2 hover:text-ink xl:hidden"><Menu className="size-5" /></button>
      <Link href="/dashboard" className="flex shrink-0 items-center gap-2.5">
        <Mark size={24} />
        <span className="display text-[22px] text-ink">TWINCARE</span>
      </Link>

      <nav aria-label="Primary" className="absolute left-1/2 hidden -translate-x-1/2 xl:block">
        <ul className="flex items-center gap-0.5 rounded-full border border-line bg-[rgb(19_30_49/0.7)] p-1">
          {GROUPS.map((g) => <li key={g.label}><GroupMenu group={g} /></li>)}
        </ul>
      </nav>

      <div className="ml-auto flex items-center gap-2">
        <span className="hidden items-center gap-2 pr-1 text-[13px] text-ink-2 md:flex" role="status" title={backend === "ok" ? "Server connected" : undefined}>
          <span className={cx("size-2 rounded-full", backend === "ok" ? (running.length ? "animate-pulse bg-accent" : "bg-ok") : backend === "offline" ? "bg-crit" : cx("bg-warn", backend === "waking" && "animate-pulse"))} aria-hidden />
          {backend === "ok" ? (running.length ? `${running.length} running` : "Live") : backend === "waking" ? "Starting the server, this can take a minute" : backend === "offline" ? "Server unreachable" : backend === "connecting" ? "Connecting" : "Server degraded"}
        </span>
        <span className="hidden xl:block"><ViewSwitch /></span>
        <Notifications />
      </div>
    </header>
  );
}

export function AppShell({ children }: { children: ReactNode }) {
  const pathname = usePathname();
  const [menu, setMenu] = useState(false);
  const bleed = pathname === "/digital-twin" || pathname === "/mission"; // full-screen experiences
  useEffect(() => {
    if (!menu) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") setMenu(false); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [menu]);
  return (
    <div className="flex min-h-screen flex-col">
      <a href="#main" className="sr-only focus:not-sr-only focus:fixed focus:top-2 focus:left-2 focus:z-50 focus:rounded focus:bg-surface focus:px-3 focus:py-2">Skip to content</a>
      <TopBar onMenu={() => setMenu(true)} />
      <AnimatePresence>{menu && <NavSheet onClose={() => setMenu(false)} />}</AnimatePresence>
      <main id="main" className={bleed ? "w-full flex-1" : "print-full mx-auto w-full max-w-[1480px] flex-1 px-4 pt-8 pb-12 lg:px-8"}>
        {children}
      </main>
      {!bleed && <footer className="no-print mx-auto w-full max-w-[1480px] px-4 py-5 text-[12px] text-ink-3 lg:px-8">
        Research prototype. Hospitals, patients and stock are synthetic; weather, hazard and road data come from the public sources listed under Data Sources. Not a clinical or operational decision system.
      </footer>}
    </div>
  );
}
