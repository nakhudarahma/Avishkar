import React, { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { Bell, CheckCheck, RefreshCw, Loader2, Wifi, WifiOff, AlertTriangle } from "lucide-react";
import { PageHeader } from "@/components/SectionHeader";
import EmptyState from "@/components/EmptyState";
import { NOTIFICATIONS } from "@/lib/mockData";
import { cn } from "@/lib/utils";
import { getAccessToken } from "@/lib/api";
import { useRealtime } from "@/lib/realtime";
import { useRole } from "@/lib/role";

function resolveNotificationTarget(notification, role) {
    if (role === "pcrn_l1") {
        return notification?.caseId
            ? `/l1/dispatch?caseId=${encodeURIComponent(notification.caseId)}`
            : "/l1/dispatch";
    }
    if (role === "pcrn_l2") {
        return notification?.caseId
            ? `/l2/assistance?caseId=${encodeURIComponent(notification.caseId)}`
            : "/l2/assistance";
    }
    if (role === "pcrn_l3") return "/l3/cases";
    if (role === "ngo") return "/ngo/cases";
    return notification?.caseId ? `/cases/${notification.caseId}` : "/cases";
}

export default function Notifications() {
    const { role } = useRole();
    const online = Boolean(getAccessToken());
    const {
        notifications: realtimeRows,
        unreadCount: liveUnreadCount,
        connectionStatus,
        notificationsLoading,
        notificationsError,
        refreshNotifications,
        markRead: markRealtimeRead,
        markAllRead: markAllRealtimeRead,
    } = useRealtime();

    const [offlineItems, setOfflineItems] = useState(() => (online ? [] : NOTIFICATIONS));

    useEffect(() => {
        if (!online) setOfflineItems(NOTIFICATIONS);
    }, [online]);

    const items = online
        ? realtimeRows.map((n) => ({
              id: n.id,
              caseId: n.case_id,
              type: n.type,
              title: n.title,
              body: n.body,
              read: Boolean(n.read_at),
              time: n.created_at ? new Date(n.created_at).toLocaleString("en-IN") : "",
          }))
        : offlineItems;

    const unread = online ? liveUnreadCount : items.filter((n) => !n.read).length;

    const handleMarkAllRead = async () => {
        if (online) {
            await markAllRealtimeRead();
            return;
        }
        setOfflineItems((prev) => prev.map((n) => ({ ...n, read: true })));
    };

    const handleMarkRead = async (id) => {
        if (online) {
            await markRealtimeRead(id);
            return;
        }
        setOfflineItems((prev) => prev.map((n) => (n.id === id ? { ...n, read: true } : n)));
    };

    const statusLabel =
        connectionStatus === "connected"
            ? "Live"
            : connectionStatus === "fallback"
              ? "Auto-refresh fallback"
              : connectionStatus === "reconnecting" || connectionStatus === "connecting"
                ? "Syncing…"
                : "Offline";

    return (
        <div className="max-w-3xl mx-auto px-4 sm:px-6 lg:px-10 py-4 sm:py-6 lg:py-10 space-y-5 sm:space-y-6">
            <PageHeader
                eyebrow={unread ? `${unread} unread` : "You’re all caught up"}
                title="Notifications"
                right={
                    <div className="flex flex-wrap items-center gap-3">
                        {online && (
                            <span
                                data-testid="notifications-realtime-status"
                                className={cn(
                                    "inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-[11px] font-medium",
                                    connectionStatus === "connected"
                                        ? "border-verified/40 bg-verified/10 text-verified"
                                        : "border-border bg-secondary/50 text-muted-foreground",
                                )}
                            >
                                {connectionStatus === "connected" ? (
                                    <Wifi className="h-3 w-3" />
                                ) : (
                                    <WifiOff className="h-3 w-3" />
                                )}
                                {statusLabel}
                            </span>
                        )}
                        {online && (
                            <button
                                type="button"
                                onClick={refreshNotifications}
                                disabled={notificationsLoading}
                                className="inline-flex items-center gap-1 rounded-full border border-border bg-card px-3 py-1 text-xs font-medium hover:bg-accent"
                            >
                                <RefreshCw className={cn("h-3 w-3", notificationsLoading && "animate-spin")} />
                                Refresh
                            </button>
                        )}
                        <button
                            type="button"
                            onClick={handleMarkAllRead}
                            data-testid="mark-all-read"
                            className="inline-flex items-center gap-1.5 text-sm font-medium text-primary hover:text-primary-hover active:scale-[0.97] transition-all"
                        >
                            <CheckCheck className="h-4 w-4" /> Mark all read
                        </button>
                    </div>
                }
            />

            {notificationsError && (
                <div className="rounded-2xl border border-emergency/30 bg-emergency/10 p-4 flex items-center justify-between gap-3 text-xs text-emergency">
                    <span className="flex items-center gap-2">
                        <AlertTriangle className="h-4 w-4 shrink-0" /> {notificationsError}
                    </span>
                    <button
                        type="button"
                        onClick={refreshNotifications}
                        className="rounded-full border border-emergency/40 px-3 py-1 font-semibold"
                    >
                        Retry
                    </button>
                </div>
            )}

            {online && notificationsLoading && items.length === 0 ? (
                <div className="rounded-2xl border border-border bg-card p-8 flex items-center justify-center gap-2 text-sm text-secondary">
                    <Loader2 className="h-4 w-4 animate-spin text-primary" /> Loading notifications…
                </div>
            ) : items.length === 0 ? (
                <EmptyState
                    icon={Bell}
                    title="No notifications yet"
                    description="You'll receive live updates about your reports, dispatches, and referrals here."
                />
            ) : (
                <ul className="rounded-2xl border border-border bg-card divide-y divide-border" data-testid="notifications-list">
                    {items.map((n) => (
                        <li key={n.id}>
                            <Link
                                to={resolveNotificationTarget(n, role)}
                                onClick={() => handleMarkRead(n.id)}
                                data-testid={`notification-${n.id}`}
                                className={cn(
                                    "flex items-start gap-4 p-4 transition-colors hover:bg-accent/40",
                                    !n.read && "bg-soft-teal/30",
                                )}
                            >
                                <span
                                    className={cn(
                                        "grid place-items-center h-9 w-9 rounded-lg shrink-0",
                                        n.read
                                            ? "bg-accent text-secondary"
                                            : "bg-primary text-primary-foreground",
                                    )}
                                >
                                    <Bell className="h-4 w-4" />
                                </span>
                                <div className="min-w-0 flex-1">
                                    <p
                                        className={cn(
                                            "text-sm leading-snug",
                                            n.read ? "text-secondary" : "text-foreground font-medium",
                                        )}
                                    >
                                        {n.title}
                                    </p>
                                    <p className="text-xs text-muted mt-0.5">{n.body}</p>
                                </div>
                                <span className="text-[11px] text-muted whitespace-nowrap">{n.time}</span>
                            </Link>
                        </li>
                    ))}
                </ul>
            )}
        </div>
    );
}
