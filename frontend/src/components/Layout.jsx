import { useEffect } from "react";
import { Link, NavLink, Outlet, useLocation, useNavigate } from "react-router-dom";
import {
    Home as HomeIcon,
    FilePlus2,
    Folder,
    BarChart3,
    User,
    Bell,
    Moon,
    Sun,
    Inbox,
    Radio,
    LifeBuoy,
    Activity,
    Briefcase,
    Handshake,
    ClipboardList,
    Building2,
    Stethoscope,
} from "lucide-react";
import { cn } from "@/lib/utils";
import { useTheme } from "@/lib/theme";
import { useRole } from "@/lib/role";
import { useRealtime } from "@/lib/realtime";
import { getAccessToken } from "@/lib/api";
import { updateResponderLocation } from "@/lib/dispatchApi";
import { resolveBrowserGeolocation } from "@/lib/reportLocation";

const NAV_CONFIG = {
    citizen: {
        label: "Citizen workspace · Human verification only",
        items: [
            { to: "/", label: "Home", icon: HomeIcon, exact: true },
            { to: "/report", label: "Report", icon: FilePlus2 },
            { to: "/cases", label: "My Cases", icon: Folder },
            { to: "/analysis", label: "Analysis", icon: BarChart3 },
            { to: "/profile", label: "Profile", icon: User },
        ],
    },
    pcrn_l1: {
        label: "Level 1 · Verified Citizen",
        items: [
            { to: "/l1", label: "Home", icon: HomeIcon, exact: true },
            { to: "/l1/requests", label: "Requests", icon: Inbox },
            { to: "/l1/dispatch", label: "Dispatch", icon: Radio },
            { to: "/l1/cases", label: "My Cases", icon: Folder },
            { to: "/l1/safety", label: "Safety", icon: LifeBuoy },
            { to: "/l1/profile", label: "Profile", icon: User },
        ],
    },
    pcrn_l2: {
        label: "Level 2 · Certified Community Responder",
        items: [
            { to: "/l2", label: "Home", icon: HomeIcon, exact: true },
            { to: "/l2/assistance", label: "Active", icon: Activity },
            { to: "/l2/cases", label: "My Cases", icon: Folder },
            { to: "/l2/safety", label: "Safety", icon: LifeBuoy },
            { to: "/l2/profile", label: "Profile", icon: User },
        ],
    },
    pcrn_l3: {
        label: "Level 3 · Professional",
        items: [
            { to: "/l3", label: "Home", icon: HomeIcon, exact: true },
            { to: "/l3/cases", label: "Assignments", icon: Briefcase },
            { to: "/l3/mycases", label: "My Cases", icon: Folder },
            { to: "/l3/analysis", label: "Analytics", icon: BarChart3 },
            { to: "/l3/safety", label: "Safety", icon: LifeBuoy },
            { to: "/l3/profile", label: "Profile", icon: User },
        ],
    },
    ngo: {
        label: "NGO · Verified Partner",
        items: [
            { to: "/ngo", label: "Home", icon: HomeIcon, exact: true },
            { to: "/ngo/professionals", label: "Pros", icon: Stethoscope },
            { to: "/ngo/cases", label: "Cases", icon: ClipboardList },
            { to: "/ngo/assigned", label: "Assigned", icon: Handshake },
            { to: "/ngo/impact", label: "Impact", icon: BarChart3 },
            { to: "/ngo/profile", label: "Profile", icon: Building2 },
        ],
    },
};

function Brand() {
    return (
        <Link
            to="/"
            data-testid="nirikshan-brand"
            className="flex items-center gap-3 group no-min-touch"
            style={{ minHeight: "unset" }}
        >
            <span className="grid place-items-center h-9 w-9 rounded-xl overflow-hidden logo-glow shadow-soft transition-transform duration-200 group-hover:scale-[1.03] shrink-0">
                <img src="/icons/icon-192.png" alt="Nirikshan Logo" className="h-full w-full object-cover" />
            </span>
            <span className="leading-tight">
                <span className="block font-display text-lg font-semibold text-foreground">
                    Nirikshan
                </span>
                <span className="block text-[11px] tracking-wide uppercase text-muted">
                    Making the invisible visible
                </span>
            </span>
        </Link>
    );
}

function ThemeToggle() {
    const { theme, toggleTheme } = useTheme();
    return (
        <button
            type="button"
            onClick={toggleTheme}
            data-testid="theme-toggle"
            aria-label="Toggle theme"
            className="no-min-touch grid place-items-center h-10 w-10 rounded-full border border-border bg-card hover:bg-primary/10 hover:border-primary/40 transition-colors"
            style={{ minHeight: "unset" }}
        >
            {theme === "dark" ? (
                <Sun className="h-4 w-4 text-foreground" />
            ) : (
                <Moon className="h-4 w-4 text-foreground" />
            )}
        </button>
    );
}

function NotificationsButton() {
    const navigate = useNavigate();
    const { unreadCount, connectionStatus } = useRealtime();
    return (
        <button
            type="button"
            onClick={() => navigate("/notifications")}
            data-testid="header-notifications-btn"
            aria-label={unreadCount > 0 ? `Notifications (${unreadCount} unread)` : "Notifications"}
            title={`Notifications · Realtime: ${connectionStatus}`}
            className="no-min-touch relative grid place-items-center h-10 w-10 rounded-full border border-border bg-card hover:bg-primary/10 hover:border-primary/40 transition-colors"
            style={{ minHeight: "unset" }}
        >
            <Bell className="h-4 w-4 text-foreground" />
            {unreadCount > 0 && (
                <span
                    data-testid="header-notifications-badge"
                    className="absolute -top-1 -right-1 min-w-[18px] h-[18px] px-1 rounded-full bg-emergency text-white text-[10px] font-bold flex items-center justify-center leading-none"
                >
                    {unreadCount > 99 ? "99+" : unreadCount}
                </span>
            )}
        </button>
    );
}

function DesktopSidebar({ items }) {
    return (
        <aside
            data-testid="desktop-sidebar"
            className="relative z-50 hidden h-full w-72 shrink-0 flex-col border-r border-border bg-card/60 backdrop-blur-sm lg:flex"
        >
            <div className="shrink-0 px-6 py-6 [@media(max-height:440px)]:py-3">
                <Brand />
            </div>
            <nav className="flex-1 min-h-0 overflow-y-auto px-3 space-y-1">
                {items.map((item) => (
                    <NavLink
                        key={item.to}
                        to={item.to}
                        end={item.exact}
                        data-testid={`sidebar-nav-${item.label
                            .toLowerCase()
                            .replace(/\s+/g, "-")}`}
                        className={({ isActive }) =>
                            cn(
                                "flex items-center gap-3 px-3 py-2.5 rounded-lg text-sm font-medium transition-colors",
                                isActive
                                    ? "bg-soft-teal text-primary"
                                    : "text-muted-foreground hover:bg-primary/10 hover:text-foreground"
                            )
                        }
                    >
                        <item.icon className="h-4 w-4" />
                        <span>{item.label}</span>
                    </NavLink>
                ))}
            </nav>
            <div className="mt-auto shrink-0 px-6 py-6 [@media(max-height:440px)]:py-3">
                <p className="text-[11px] text-muted leading-relaxed [@media(max-height:440px)]:hidden">
                    Nirikshan is a civic-tech initiative. Reporters are protected;
                    verification is human.
                </p>
            </div>
        </aside>
    );
}

function MobileTopBar() {
    return (
        <header
            className="relative z-50 shrink-0 border-b border-border bg-[hsl(var(--background)/0.85)] backdrop-blur-[12px] lg:hidden"
            style={{ paddingTop: "env(safe-area-inset-top)" }}
        >
            <div className="flex items-center justify-between px-4 h-14">
                <Brand />
                <div className="flex items-center gap-1.5">
                    <NotificationsButton />
                    <ThemeToggle />
                </div>
            </div>
        </header>
    );
}

function DesktopTopBar({ label }) {
    return (
        <header className="relative z-50 hidden h-16 shrink-0 items-center justify-between border-b border-border bg-[hsl(var(--background)/0.85)] backdrop-blur-[12px] px-8 lg:flex">
            <div className="text-muted-foreground text-sm">{label}</div>
            <div className="flex items-center gap-2">
                <NotificationsButton />
                <ThemeToggle />
            </div>
        </header>
    );
}

// Grid columns map — Tailwind JIT can't handle dynamic `grid-cols-${n}` strings
const GRID_COLS = {
    1: "grid-cols-1",
    2: "grid-cols-2",
    3: "grid-cols-3",
    4: "grid-cols-4",
    5: "grid-cols-5",
    6: "grid-cols-6",
};

function MobileBottomNav({ items }) {
    const location = useLocation();
    // Cap to 5 items on mobile; sidebar shows all
    const mobileItems = items.slice(0, 5);
    const gridClass = GRID_COLS[mobileItems.length] || "grid-cols-5";

    return (
        <nav
            data-testid="bottom-nav"
            className="lg:hidden fixed bottom-0 left-0 right-0 z-30 border-t border-border bg-card/98 backdrop-blur shadow-lg"
            style={{ paddingBottom: "max(env(safe-area-inset-bottom), 6px)" }}
        >
            <ul className={`grid ${gridClass}`}>
                {mobileItems.map((item) => {
                    const active = item.exact
                        ? location.pathname === item.to
                        : location.pathname.startsWith(item.to);
                    return (
                        <li key={item.to}>
                            <Link
                                to={item.to}
                                data-testid={`bottom-nav-${item.label
                                    .toLowerCase()
                                    .replace(/\s+/g, "-")}`}
                                className={cn(
                                    "flex flex-col items-center justify-center pt-2 pb-1.5 px-1 transition-colors relative min-h-[52px]",
                                    active
                                        ? "text-primary font-semibold"
                                        : "text-muted-foreground hover:text-foreground"
                                )}
                                style={{ minHeight: "unset" }}
                            >
                                {/* Active indicator pill */}
                                {active && (
                                    <span className="absolute top-1 left-1/2 -translate-x-1/2 h-0.5 w-6 rounded-full bg-primary" />
                                )}
                                <item.icon
                                    className={cn(
                                        "h-5 w-5 mt-0.5 transition-transform",
                                        active && "scale-110"
                                    )}
                                />
                                <span className="text-[10px] font-medium text-center leading-normal mt-1">
                                    {item.label}
                                </span>
                            </Link>
                        </li>
                    );
                })}
            </ul>
        </nav>
    );
}

export default function Layout() {
    const location = useLocation();
    const { role, profile, authStatus } = useRole();
    const config = NAV_CONFIG[role] ?? NAV_CONFIG.citizen;

    useEffect(() => {
        const isFieldResponder = role === "pcrn_l1" || role === "pcrn_l2";
        const online = authStatus === "authenticated" && Boolean(getAccessToken());
        if (!online || !isFieldResponder || !profile?.id) {
            return undefined;
        }

        let cancelled = false;
        const emitSyncing = (syncing) => {
            if (!cancelled && typeof window !== "undefined") {
                window.dispatchEvent(
                    new CustomEvent("nirikshan:responder-location-syncing", { detail: { syncing } }),
                );
            }
        };

        const syncResponderGps = async () => {
            emitSyncing(true);
            try {
                const res = await resolveBrowserGeolocation();
                if (cancelled || !res?.ok) return;
                const saved = await updateResponderLocation(
                    res.location.latitude,
                    res.location.longitude,
                    {
                        accuracyM: res.location.accuracyM ?? null,
                        source: "GPS",
                    },
                );
                if (!cancelled && typeof window !== "undefined") {
                    window.dispatchEvent(
                        new CustomEvent("nirikshan:responder-location-synced", { detail: saved }),
                    );
                }
            } catch {
                // Silent background GPS sync; manual controls remain available on Dispatch
            } finally {
                emitSyncing(false);
            }
        };

        syncResponderGps();

        const intervalId = window.setInterval(() => {
            if (document.visibilityState === "visible") {
                syncResponderGps();
            }
        }, 5 * 60 * 1000);

        return () => {
            cancelled = true;
            window.clearInterval(intervalId);
        };
    }, [authStatus, profile?.id, role]);

    return (
        <div className="flex h-dvh overflow-hidden bg-background text-foreground">
            <DesktopSidebar items={config.items} />
            <div className="flex min-h-0 min-w-0 flex-1 flex-col">
                <DesktopTopBar label={config.label} />
                <MobileTopBar />
                <main
                    key={location.pathname}
                    className="page-enter min-h-0 flex-1 overflow-y-auto overflow-x-hidden"
                    /* Bottom padding: bottom nav height + safe area + clearance */
                    style={{
                        paddingBottom: "calc(5.5rem + env(safe-area-inset-bottom))",
                    }}
                >
                    <Outlet />
                </main>
            </div>
            <MobileBottomNav items={config.items} />
        </div>
    );
}
