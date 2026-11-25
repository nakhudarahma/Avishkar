import ModalPortal from "@/components/ModalPortal";
import React, { useCallback, useEffect, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { toast } from "sonner";
import { clearOnboarding } from "@/lib/onboardingStore";
import {
    BadgeCheck,
    ChevronRight,
    Lock,
    Bell,
    SlidersHorizontal,
    BookOpen,
    GraduationCap,
    FileCheck2,
    CheckCircle2,
    Award,
    ShieldCheck,
    User as UserIcon,
    Activity,
    X,
    EyeOff,
    LogOut,
    Loader2,
    RefreshCw,
    AlertTriangle,
} from "lucide-react";
import { PageHeader, SectionHeader } from "@/components/SectionHeader";
import StatCard from "@/components/StatCard";
import { ToneBadge } from "@/components/StatusBadge";
import { useRole } from "@/lib/role";
import {
    getAccessToken,
    getDashboard,
    getMyCredentials,
    getNotificationPreferences,
    getResponderAvailability,
    getTrainingModules,
    getTrainingProgress,
    logoutSession,
    saveNotificationPreferences,
    setResponderAvailability,
    updateMyProfile,
} from "@/lib/api";
import {
    deriveProfileIdentityView,
    formatResponseMinutes,
    getRoleApprovalMeta,
} from "@/lib/profileHelpers";

const SECTIONS = [
    { id: "privacy", title: "Privacy", description: "Progressive information · authorized access only", icon: Lock, modal: "privacy" },
    { id: "notifications", title: "Notifications", description: "Escalation and coordination alerts", icon: Bell, to: "/notifications" },
    { id: "safety", title: "Safety Guidelines", description: "Observe → Verify → Assist → Escalate", icon: BookOpen, to: "/l2/safety" },
    { id: "settings", title: "Settings", description: "Availability & escalation alerts", icon: SlidersHorizontal, modal: "settings" },
];

export default function L2Profile() {
    const navigate = useNavigate();
    const { profile, authStatus, setProfile, refreshProfile } = useRole();
    const online = Boolean(getAccessToken());

    const [activeModal, setActiveModal] = useState(null);
    const [showLogoutConfirm, setShowLogoutConfirm] = useState(false);
    const [loading, setLoading] = useState(online);
    const [loadError, setLoadError] = useState("");
    const [dashStats, setDashStats] = useState({ open: 0, inProgress: 0, resolved: 0, avgResponseMinutes: null });
    const [modules, setModules] = useState([]);
    const [credentials, setCredentials] = useState([]);
    const [saving, setSaving] = useState(false);

    const [editForm, setEditForm] = useState({ name: "", mobile: "", city: "", state: "" });
    const [settings, setSettings] = useState({
        available: false,
        escalationAlerts: true,
        emergencyAlerts: true,
    });

    const identity = deriveProfileIdentityView(profile, "Level 2 Coordinator");
    const l2Meta = getRoleApprovalMeta(profile, "pcrn_l2");
    const responder = profile?.responder || {};

    useEffect(() => {
        setEditForm({
            name: profile?.name || "",
            mobile: profile?.mobile || "",
            city: profile?.city || "",
            state: profile?.state || "",
        });
    }, [profile]);

    const loadL2Data = useCallback(async () => {
        if (!online) {
            setDashStats({ open: 0, inProgress: 0, resolved: 0, avgResponseMinutes: null });
            setModules([]);
            setCredentials([]);
            setLoadError("");
            setLoading(false);
            return;
        }
        setLoading(true);
        setLoadError("");
        try {
            const [dash, modRows, progRows, creds, availRows, prefs] = await Promise.all([
                getDashboard("l2"),
                getTrainingModules().catch(() => []),
                getTrainingProgress().catch(() => []),
                getMyCredentials().catch(() => []),
                getResponderAvailability().catch(() => []),
                getNotificationPreferences().catch(() => []),
            ]);
            setDashStats({
                open: dash?.open ?? 0,
                inProgress: dash?.inProgress ?? 0,
                resolved: dash?.resolved ?? 0,
                avgResponseMinutes: dash?.avgResponseMinutes ?? null,
            });

            const progMap = new Map((Array.isArray(progRows) ? progRows : []).map((p) => [p.module_id, p]));
            setModules(
                (Array.isArray(modRows) ? modRows : []).map((m) => ({
                    ...m,
                    status: progMap.get(m.id)?.status || "pending",
                })),
            );
            setCredentials(Array.isArray(creds) ? creds : []);

            const now = Date.now();
            const isAvailable = (Array.isArray(availRows) ? availRows : []).some((av) => {
                const start = Date.parse(av.starts_at);
                const end = Date.parse(av.ends_at);
                return Boolean(av.available) && Number.isFinite(start) && Number.isFinite(end) && now >= start && now <= end;
            });
            const prefMap = new Map((Array.isArray(prefs) ? prefs : []).map((p) => [p.type, p.enabled]));
            setSettings({
                available: isAvailable,
                escalationAlerts: prefMap.get("ESCALATION") ?? true,
                emergencyAlerts: prefMap.get("EMERGENCY_FLAG") ?? true,
            });
        } catch (err) {
            setLoadError(err?.message || "Unable to load Level 2 coordinator profile.");
        } finally {
            setLoading(false);
        }
    }, [online]);

    useEffect(() => {
        setDashStats({ open: 0, inProgress: 0, resolved: 0, avgResponseMinutes: null });
        setModules([]);
        setCredentials([]);
        if (authStatus === "loading") return;
        loadL2Data();
    }, [authStatus, profile?.id, loadL2Data]);

    const handleSaveInfo = async (e) => {
        e.preventDefault();
        if (!online) return;
        setSaving(true);
        try {
            await updateMyProfile({
                ...(editForm.name.trim() ? { full_name: editForm.name.trim() } : {}),
                ...(editForm.mobile.trim() ? { mobile_number: editForm.mobile.trim() } : {}),
                ...(editForm.city.trim() ? { city_district: editForm.city.trim() } : {}),
                ...(editForm.state.trim() ? { state: editForm.state.trim() } : {}),
            });
            await refreshProfile();
            toast.success("Profile updated and saved.");
            setActiveModal(null);
        } catch (err) {
            toast.error(err?.message || "Unable to update profile.");
        } finally {
            setSaving(false);
        }
    };

    const handleSaveSettings = async (e) => {
        e.preventDefault();
        if (!online) {
            toast.info("Sign in to save coordinator settings.");
            setActiveModal(null);
            return;
        }
        setSaving(true);
        try {
            const now = Date.now();
            await Promise.all([
                setResponderAvailability({
                    starts_at: new Date(now - 60_000).toISOString(),
                    ends_at: new Date(now + 8 * 3600_000).toISOString(),
                    available: Boolean(settings.available),
                }),
                saveNotificationPreferences([
                    { type: "ESCALATION", enabled: Boolean(settings.escalationAlerts) },
                    { type: "EMERGENCY_FLAG", enabled: Boolean(settings.emergencyAlerts) },
                ]),
            ]);
            toast.success("Level 2 coordination settings saved.");
            setActiveModal(null);
        } catch (err) {
            toast.error(err?.message || "Unable to save settings.");
        } finally {
            setSaving(false);
        }
    };

    const certs = [
        {
            label: "Certification recorded",
            subtle: responder.certification_name
                ? `${responder.certification_name}${responder.certification_org ? ` (${responder.certification_org})` : ""}`
                : "Not recorded",
            icon: BadgeCheck,
        },
        {
            label: "Assessment score",
            subtle: responder.assessment_score != null ? `${responder.assessment_score}%` : "Not recorded",
            icon: FileCheck2,
        },
        {
            label: "Training focus",
            subtle: Array.isArray(responder.training_areas) && responder.training_areas.length > 0
                ? responder.training_areas.join(", ")
                : responder.has_training
                  ? "Training confirmed"
                  : "Not recorded",
            icon: GraduationCap,
        },
        {
            label: "Account approval status",
            subtle: l2Meta.label,
            icon: ShieldCheck,
        },
    ];

    return (
        <div className="max-w-4xl mx-auto px-4 sm:px-6 lg:px-10 py-6 lg:py-10 space-y-10">
            <PageHeader eyebrow="Your account" title="Level 2 Profile" />

            {loadError && (
                <div className="rounded-2xl border border-emergency/30 bg-emergency/10 p-4 flex items-center justify-between gap-3 text-xs text-emergency">
                    <span className="flex items-center gap-2">
                        <AlertTriangle className="h-4 w-4 shrink-0" /> {loadError}
                    </span>
                    <button
                        type="button"
                        onClick={loadL2Data}
                        className="inline-flex items-center gap-1 rounded-full border border-emergency/40 px-3 py-1 font-semibold"
                    >
                        <RefreshCw className="h-3 w-3" /> Retry
                    </button>
                </div>
            )}

            <section
                data-testid="l2-profile-identity-card"
                className="rounded-2xl border border-border bg-card p-6 flex flex-col sm:flex-row items-start sm:items-center gap-5"
            >
                <div className="grid place-items-center h-16 w-16 rounded-full bg-primary text-primary-foreground font-display text-xl font-semibold shrink-0">
                    {authStatus === "loading" ? "…" : identity.initials}
                </div>
                <div className="flex-1 min-w-0">
                    <h2 className="font-display text-2xl font-semibold text-foreground" data-testid="l2-profile-name">
                        {authStatus === "loading" ? "Loading profile…" : identity.name}
                    </h2>
                    <div className="text-sm text-secondary mt-0.5" data-testid="l2-profile-location">
                        {identity.location} · Member since {identity.joinedLabel}
                    </div>
                    {identity.email && (
                        <div className="text-xs text-muted mt-0.5" data-testid="l2-profile-email">
                            {identity.email}
                        </div>
                    )}
                    <div className="flex flex-wrap items-center gap-2 mt-3">
                        <ToneBadge tone="muted"><UserIcon className="h-3 w-3" /> Level 2</ToneBadge>
                        <ToneBadge tone={l2Meta.tone}><BadgeCheck className="h-3 w-3" /> {l2Meta.label}</ToneBadge>
                        <ToneBadge tone={settings.available ? "verified" : "muted"}>
                            {settings.available ? "Available for Escalations" : "Off-Duty"}
                        </ToneBadge>
                    </div>
                </div>
                {online && (
                    <button
                        type="button"
                        onClick={() => setActiveModal("edit-info")}
                        data-testid="l2-edit-profile-btn"
                        className="rounded-full border border-border bg-background hover:bg-accent px-4 py-1.5 text-xs font-medium text-foreground transition-colors"
                    >
                        Edit Info
                    </button>
                )}
            </section>

            <section>
                <SectionHeader eyebrow="Certification" title="Training &amp; assessment" />
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    {certs.map((c) => (
                        <div key={c.label} className="rounded-2xl border border-border bg-card p-4 flex items-center gap-3">
                            <span className="grid place-items-center h-9 w-9 rounded-lg bg-verified/10 text-verified shrink-0">
                                <c.icon className="h-4 w-4" />
                            </span>
                            <div className="min-w-0">
                                <div className="text-sm font-medium text-foreground">{c.label}</div>
                                <div className="text-xs text-muted truncate">{c.subtle}</div>
                            </div>
                        </div>
                    ))}
                </div>
            </section>

            <section>
                <SectionHeader eyebrow="Training modules" title="Assigned &amp; completed modules" />
                {modules.length > 0 ? (
                    <ul className="rounded-2xl border border-border bg-card divide-y divide-border">
                        {modules.map((t) => (
                            <li key={t.id} className="flex items-center gap-4 p-4">
                                <span className="grid place-items-center h-9 w-9 rounded-lg bg-soft-teal text-primary shrink-0">
                                    <GraduationCap className="h-4 w-4" />
                                </span>
                                <div className="flex-1 min-w-0">
                                    <div className="text-sm font-medium text-foreground">{t.title}</div>
                                    <div className="text-xs text-muted truncate">{t.description || "Module"}</div>
                                </div>
                                <ToneBadge tone={t.status === "completed" ? "verified" : t.status === "in_progress" ? "pending" : "muted"}>
                                    {t.status}
                                </ToneBadge>
                            </li>
                        ))}
                    </ul>
                ) : (
                    <div className="rounded-2xl border border-border bg-card p-5 text-xs text-muted">
                        No Level 2 training modules assigned for your account yet.
                    </div>
                )}
            </section>

            <section>
                <SectionHeader eyebrow="Activity" title="Escalation history" />
                {loading ? (
                    <div className="rounded-2xl border border-border bg-card p-6 flex items-center gap-2 text-xs text-muted">
                        <Loader2 className="h-4 w-4 animate-spin text-primary" /> Loading live escalation metrics…
                    </div>
                ) : (
                    <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
                        <StatCard label="In progress" value={dashStats.inProgress} icon={Activity} tone="primary" />
                        <StatCard label="Resolved" value={dashStats.resolved} icon={CheckCircle2} tone="verified" />
                        <StatCard label="Open queue" value={dashStats.open} icon={Award} tone="pending" />
                        <StatCard
                            label="Avg response"
                            value={formatResponseMinutes(dashStats.avgResponseMinutes)}
                            icon={BadgeCheck}
                            tone="resolved"
                        />
                    </div>
                )}
            </section>

            <section>
                <SectionHeader eyebrow="Credentials" title="Issued credentials &amp; recognition" />
                {credentials.length > 0 ? (
                    <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
                        {credentials.map((r) => (
                            <div key={r.id} className="rounded-2xl border border-border bg-card p-5">
                                <ToneBadge tone={r.tone || "verified"}>{r.title}</ToneBadge>
                                <div className="text-xs text-muted mt-3">{r.note || r.status}</div>
                            </div>
                        ))}
                    </div>
                ) : (
                    <div className="rounded-2xl border border-border bg-card p-5 text-xs text-muted">
                        No separate credentials issued yet. Your {l2Meta.label.toLowerCase()} status authorizes escalation coordination.
                    </div>
                )}
            </section>

            <section>
                <SectionHeader eyebrow="More" title="Manage" />
                <div className="rounded-2xl border border-border bg-card divide-y divide-border overflow-hidden">
                    {SECTIONS.map((s) => {
                        const Row = (
                            <div className="flex items-center gap-4 p-4">
                                <span className="grid place-items-center h-9 w-9 rounded-lg bg-accent text-secondary group-hover:text-primary transition-colors">
                                    <s.icon className="h-4 w-4" />
                                </span>
                                <div className="flex-1 min-w-0">
                                    <div className="text-sm font-medium text-foreground">{s.title}</div>
                                    <div className="text-xs text-muted">{s.description}</div>
                                </div>
                                <ChevronRight className="h-4 w-4 text-muted group-hover:text-foreground transition-colors" />
                            </div>
                        );
                        if (s.to) {
                            return <Link to={s.to} key={s.id} data-testid={`l2-link-${s.id}`} className="block group hover:bg-accent/50 transition-colors">{Row}</Link>;
                        }
                        return (
                            <button type="button" key={s.id} onClick={() => setActiveModal(s.modal)} data-testid={`l2-link-${s.id}`} className="w-full text-left group hover:bg-accent/50 transition-colors block">
                                {Row}
                            </button>
                        );
                    })}
                </div>
            </section>

            <section>
                <SectionHeader eyebrow="Account" title="Session &amp; Security" />
                <div className="rounded-2xl border border-emergency/25 bg-card p-5 flex flex-col sm:flex-row sm:items-center justify-between gap-4 shadow-sm">
                    <div>
                        <div className="text-sm font-semibold text-foreground flex items-center gap-2">
                            <LogOut className="h-4 w-4 text-emergency" />
                            <span>Log Out of Nirikshan</span>
                        </div>
                        <div className="text-xs text-muted mt-0.5">End your active Level 2 session and return to the sign in page.</div>
                    </div>
                    <button type="button" data-testid="l2-logout-btn" onClick={() => setShowLogoutConfirm(true)} className="inline-flex items-center justify-center gap-2 rounded-full border border-emergency/30 bg-emergency/10 hover:bg-emergency/20 text-emergency px-5 py-2 text-xs font-semibold transition-colors">
                        <LogOut className="h-3.5 w-3.5" /> Log Out
                    </button>
                </div>
            </section>

            {activeModal === "edit-info" && (
                <ModalPortal>
                    <div className="fixed inset-0 z-[1000] bg-background/80 backdrop-blur-sm flex items-center justify-center p-4">
                        <div className="bg-card border border-border rounded-2xl w-full max-w-md p-6 shadow-xl space-y-5">
                            <div className="flex items-center justify-between">
                                <h3 className="font-display text-lg font-semibold text-foreground">Update Coordinator Details</h3>
                                <button type="button" onClick={() => setActiveModal(null)} className="grid place-items-center h-8 w-8 rounded-full hover:bg-accent text-muted"><X className="h-4 w-4" /></button>
                            </div>
                            <form onSubmit={handleSaveInfo} className="space-y-3">
                                <label className="block text-xs">
                                    <span className="font-medium text-secondary">Full Name</span>
                                    <input type="text" required minLength={2} value={editForm.name} onChange={(e) => setEditForm({ ...editForm, name: e.target.value })} className="mt-1 w-full rounded-xl border border-border bg-background px-3 py-2 text-sm" />
                                </label>
                                <label className="block text-xs">
                                    <span className="font-medium text-secondary">Email (read-only)</span>
                                    <input type="email" disabled value={identity.email} className="mt-1 w-full rounded-xl border border-border bg-muted/40 px-3 py-2 text-sm text-muted" />
                                </label>
                                <label className="block text-xs">
                                    <span className="font-medium text-secondary">Mobile Number</span>
                                    <input type="text" value={editForm.mobile} onChange={(e) => setEditForm({ ...editForm, mobile: e.target.value })} className="mt-1 w-full rounded-xl border border-border bg-background px-3 py-2 text-sm" />
                                </label>
                                <div className="grid grid-cols-2 gap-3">
                                    <label className="block text-xs">
                                        <span className="font-medium text-secondary">City / District</span>
                                        <input type="text" value={editForm.city} onChange={(e) => setEditForm({ ...editForm, city: e.target.value })} className="mt-1 w-full rounded-xl border border-border bg-background px-3 py-2 text-sm" />
                                    </label>
                                    <label className="block text-xs">
                                        <span className="font-medium text-secondary">State</span>
                                        <input type="text" value={editForm.state} onChange={(e) => setEditForm({ ...editForm, state: e.target.value })} className="mt-1 w-full rounded-xl border border-border bg-background px-3 py-2 text-sm" />
                                    </label>
                                </div>
                                <div className="pt-2 flex justify-end gap-2">
                                    <button type="button" onClick={() => setActiveModal(null)} className="rounded-full border border-border px-4 py-2 text-xs font-medium">Cancel</button>
                                    <button type="submit" disabled={saving} className="inline-flex items-center gap-1.5 rounded-full bg-primary text-primary-foreground px-5 py-2 text-xs font-semibold">
                                        {saving && <Loader2 className="h-3.5 w-3.5 animate-spin" />} Save
                                    </button>
                                </div>
                            </form>
                        </div>
                    </div>
                </ModalPortal>
            )}

            {showLogoutConfirm && (
                <ModalPortal><div className="fixed inset-0 z-[1000] bg-background/80 backdrop-blur-sm flex items-center justify-center p-4">
                    <div className="bg-card border border-border rounded-2xl w-full max-w-sm p-6 shadow-2xl space-y-5">
                        <div className="flex items-center gap-3">
                            <span className="grid place-items-center h-11 w-11 rounded-xl bg-emergency/10 text-emergency shrink-0"><LogOut className="h-5 w-5" /></span>
                            <div>
                                <h3 className="font-display text-lg font-semibold text-foreground">Log Out?</h3>
                                <p className="text-xs text-muted mt-0.5">You will be returned to the sign in page.</p>
                            </div>
                        </div>
                        <div className="flex gap-2 pt-1">
                            <button
                                type="button"
                                onClick={async () => {
                                    await logoutSession();
                                    clearOnboarding();
                                    setShowLogoutConfirm(false);
                                    setProfile(null);
                                    toast.success("Logged out successfully.");
                                    navigate("/login", { replace: true });
                                }}
                                className="flex-1 rounded-full bg-emergency hover:bg-emergency/90 text-white py-2 text-xs font-semibold"
                            >
                                Yes, Log Out
                            </button>
                            <button type="button" onClick={() => setShowLogoutConfirm(false)} className="flex-1 rounded-full border border-border py-2 text-xs font-medium">Cancel</button>
                        </div>
                    </div>
                </div></ModalPortal>
            )}

            {activeModal === "privacy" && (
                <ModalPortal><div className="fixed inset-0 z-[1000] bg-background/80 backdrop-blur-sm flex items-center justify-center p-4">
                    <div className="bg-card border border-border rounded-2xl w-full max-w-lg p-6 shadow-xl space-y-5">
                        <div className="flex items-center justify-between">
                            <h3 className="font-display text-lg font-semibold text-foreground">Level 2 Privacy &amp; Access Controls</h3>
                            <button type="button" onClick={() => setActiveModal(null)} className="grid place-items-center h-8 w-8 rounded-full hover:bg-accent text-muted"><X className="h-4 w-4" /></button>
                        </div>
                        <div className="rounded-xl border border-border bg-background p-4 flex items-start gap-3 text-xs text-secondary leading-relaxed">
                            <EyeOff className="h-5 w-5 text-primary shrink-0 mt-0.5" />
                            <p>Level 2 access is restricted to escalated cases and active coordination handoffs enforced by backend role policies.</p>
                        </div>
                        <div className="pt-2 flex justify-end">
                            <button type="button" onClick={() => setActiveModal(null)} className="rounded-full bg-primary text-primary-foreground px-5 py-2 text-xs font-medium">Done</button>
                        </div>
                    </div>
                </div></ModalPortal>
            )}

            {activeModal === "settings" && (
                <ModalPortal><div className="fixed inset-0 z-[1000] bg-background/80 backdrop-blur-sm flex items-center justify-center p-4">
                    <div className="bg-card border border-border rounded-2xl w-full max-w-lg p-6 shadow-xl space-y-5">
                        <div className="flex items-center justify-between">
                            <h3 className="font-display text-lg font-semibold text-foreground">Level 2 Coordination Settings</h3>
                            <button type="button" onClick={() => setActiveModal(null)} className="grid place-items-center h-8 w-8 rounded-full hover:bg-accent text-muted"><X className="h-4 w-4" /></button>
                        </div>
                        <form onSubmit={handleSaveSettings} className="space-y-4">
                            <label className="flex items-center justify-between rounded-xl border border-border bg-background p-3 cursor-pointer">
                                <div>
                                    <div className="text-sm font-medium text-foreground">Available for Escalations (Next 8h)</div>
                                    <div className="text-xs text-muted">Mark coordinator availability for L1 escalations</div>
                                </div>
                                <input type="checkbox" checked={settings.available} onChange={(e) => setSettings({ ...settings, available: e.target.checked })} className="h-4 w-4 rounded accent-primary" />
                            </label>
                            <label className="flex items-center justify-between rounded-xl border border-border bg-background p-3 cursor-pointer">
                                <span className="text-sm font-medium text-foreground">Escalation Alerts</span>
                                <input type="checkbox" checked={settings.escalationAlerts} onChange={(e) => setSettings({ ...settings, escalationAlerts: e.target.checked })} className="h-4 w-4 rounded accent-primary" />
                            </label>
                            <label className="flex items-center justify-between rounded-xl border border-border bg-background p-3 cursor-pointer">
                                <span className="text-sm font-medium text-foreground">High Priority Emergency Flags</span>
                                <input type="checkbox" checked={settings.emergencyAlerts} onChange={(e) => setSettings({ ...settings, emergencyAlerts: e.target.checked })} className="h-4 w-4 rounded accent-primary" />
                            </label>
                            <div className="pt-2 flex justify-end gap-2">
                                <button type="button" onClick={() => setActiveModal(null)} className="rounded-full border border-border px-4 py-2 text-xs font-medium">Cancel</button>
                                <button type="submit" disabled={saving} className="inline-flex items-center gap-1.5 rounded-full bg-primary text-primary-foreground px-5 py-2 text-xs font-medium">
                                    {saving && <Loader2 className="h-3.5 w-3.5 animate-spin" />} Save Settings
                                </button>
                            </div>
                        </form>
                    </div>
                </div></ModalPortal>
            )}
        </div>
    );
}
