import ModalPortal from "@/components/ModalPortal";
import React, { useCallback, useEffect, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { toast } from "sonner";
import { clearOnboarding } from "@/lib/onboardingStore";
import {
    ShieldCheck,
    User as UserIcon,
    Award,
    ChevronRight,
    Lock,
    Bell,
    SlidersHorizontal,
    BookOpen,
    Phone,
    Mail,
    FileCheck2,
    Inbox,
    CheckCircle2,
    X,
    EyeOff,
    HeartHandshake,
    CheckCheck,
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
import { cn } from "@/lib/utils";

const SECTIONS = [
    { id: "privacy", title: "Privacy", description: "Progressive information · your identity is protected", icon: Lock, modal: "privacy" },
    { id: "notifications", title: "Notifications", description: "Manage nearby request alerts", icon: Bell, to: "/notifications" },
    { id: "safety", title: "Safety Guidelines", description: "Observe → Report → Step back", icon: BookOpen, to: "/l1/safety" },
    { id: "settings", title: "Settings", description: "Alert radius, duty status & notifications", icon: SlidersHorizontal, modal: "settings" },
];

export default function L1Profile() {
    const navigate = useNavigate();
    const { profile, authStatus, setProfile, refreshProfile } = useRole();
    const online = Boolean(getAccessToken());

    const [activeModal, setActiveModal] = useState(null);
    const [showLogoutConfirm, setShowLogoutConfirm] = useState(false);
    const [loading, setLoading] = useState(online);
    const [loadError, setLoadError] = useState("");
    const [dashStats, setDashStats] = useState({ accepted: 0, active: 0, avgResponseMinutes: null });
    const [credentials, setCredentials] = useState([]);
    const [saving, setSaving] = useState(false);

    const [editForm, setEditForm] = useState({
        name: "",
        mobile: "",
        city: "",
        state: "",
    });

    const [settings, setSettings] = useState({
        onDuty: false,
        responseRadiusKm: 5,
        assignmentAlerts: true,
        emergencyAlerts: true,
    });

    const identity = deriveProfileIdentityView(profile, "Level 1 Responder");
    const l1Meta = getRoleApprovalMeta(profile, "pcrn_l1");
    const l2Meta = getRoleApprovalMeta(profile, "pcrn_l2");

    useEffect(() => {
        setEditForm({
            name: profile?.name || "",
            mobile: profile?.mobile || "",
            city: profile?.city || "",
            state: profile?.state || "",
        });
        setSettings((prev) => ({
            ...prev,
            responseRadiusKm: Number(profile?.responder?.response_radius_km ?? 5),
        }));
    }, [profile]);

    const loadL1Data = useCallback(async () => {
        if (!online) {
            setDashStats({ accepted: 0, active: 0, avgResponseMinutes: null });
            setCredentials([]);
            setLoadError("");
            setLoading(false);
            return;
        }
        setLoading(true);
        setLoadError("");
        try {
            const [dash, availRows, prefs, creds] = await Promise.all([
                getDashboard("l1"),
                getResponderAvailability().catch(() => []),
                getNotificationPreferences().catch(() => []),
                getMyCredentials().catch(() => []),
            ]);
            setDashStats({
                accepted: dash?.accepted ?? 0,
                active: dash?.active ?? 0,
                avgResponseMinutes: dash?.avgResponseMinutes ?? null,
            });
            setCredentials(Array.isArray(creds) ? creds : []);

            const now = Date.now();
            const activeWindow = (Array.isArray(availRows) ? availRows : []).some((av) => {
                const start = Date.parse(av.starts_at);
                const end = Date.parse(av.ends_at);
                return Boolean(av.available) && Number.isFinite(start) && Number.isFinite(end) && now >= start && now <= end;
            });

            const prefMap = new Map((Array.isArray(prefs) ? prefs : []).map((p) => [p.type, p.enabled]));
            setSettings({
                onDuty: activeWindow,
                responseRadiusKm: Number(profile?.responder?.response_radius_km ?? 5),
                assignmentAlerts: prefMap.get("ASSIGNMENT") ?? true,
                emergencyAlerts: prefMap.get("EMERGENCY_FLAG") ?? true,
            });
        } catch (err) {
            setLoadError(err?.message || "Unable to load Level 1 responder details.");
        } finally {
            setLoading(false);
        }
    }, [online, profile?.responder?.response_radius_km]);

    useEffect(() => {
        setDashStats({ accepted: 0, active: 0, avgResponseMinutes: null });
        setCredentials([]);
        if (authStatus === "loading") return;
        loadL1Data();
    }, [authStatus, profile?.id, loadL1Data]);

    const handleSaveInfo = async (e) => {
        e.preventDefault();
        if (!online) {
            toast.info("Sign in to update your profile.");
            return;
        }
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
            toast.info("Sign in to persist responder settings.");
            setActiveModal(null);
            return;
        }
        setSaving(true);
        try {
            const now = Date.now();
            await Promise.all([
                updateMyProfile({ response_radius_km: Number(settings.responseRadiusKm) }),
                setResponderAvailability({
                    starts_at: new Date(now - 60_000).toISOString(),
                    ends_at: new Date(now + 8 * 3600_000).toISOString(),
                    available: Boolean(settings.onDuty),
                }),
                saveNotificationPreferences([
                    { type: "ASSIGNMENT", enabled: Boolean(settings.assignmentAlerts) },
                    { type: "EMERGENCY_FLAG", enabled: Boolean(settings.emergencyAlerts) },
                ]),
            ]);
            await refreshProfile();
            toast.success("Level 1 responder preferences persisted.");
            setActiveModal(null);
        } catch (err) {
            toast.error(err?.message || "Unable to save preferences.");
        } finally {
            setSaving(false);
        }
    };

    const verificationCards = [
        {
            label: "Email account",
            subtle: identity.email || "Not provided",
            icon: Mail,
            tone: identity.email ? "verified" : "muted",
        },
        {
            label: "Contact number",
            subtle: identity.mobile || "Not set — update profile",
            icon: Phone,
            tone: identity.mobile ? "verified" : "pending",
        },
        {
            label: "Government ID type",
            subtle: profile?.responder?.id_type || "Recorded upon L1 application",
            icon: FileCheck2,
            tone: profile?.responder?.id_type ? "verified" : "muted",
        },
        {
            label: "PCRN Level 1 status",
            subtle: l1Meta.label,
            icon: ShieldCheck,
            tone: l1Meta.tone,
        },
    ];

    return (
        <div className="max-w-4xl mx-auto px-4 sm:px-6 lg:px-10 py-6 lg:py-10 space-y-10">
            <PageHeader eyebrow="Your account" title="Level 1 Profile" />

            {loadError && (
                <div className="rounded-2xl border border-emergency/30 bg-emergency/10 p-4 flex items-center justify-between gap-3 text-xs text-emergency">
                    <span className="flex items-center gap-2">
                        <AlertTriangle className="h-4 w-4 shrink-0" /> {loadError}
                    </span>
                    <button
                        type="button"
                        onClick={loadL1Data}
                        className="inline-flex items-center gap-1 rounded-full border border-emergency/40 px-3 py-1 font-semibold"
                    >
                        <RefreshCw className="h-3 w-3" /> Retry
                    </button>
                </div>
            )}

            <section
                data-testid="l1-profile-identity-card"
                className="rounded-2xl border border-border bg-card p-6 flex flex-col sm:flex-row items-start sm:items-center gap-5"
            >
                <div className="grid place-items-center h-16 w-16 rounded-full bg-primary text-primary-foreground font-display text-xl font-semibold shrink-0">
                    {authStatus === "loading" ? "…" : identity.initials}
                </div>
                <div className="flex-1 min-w-0">
                    <h2 className="font-display text-2xl font-semibold text-foreground" data-testid="l1-profile-name">
                        {authStatus === "loading" ? "Loading profile…" : identity.name}
                    </h2>
                    <div className="text-sm text-secondary mt-0.5" data-testid="l1-profile-location">
                        {identity.location} · Member since {identity.joinedLabel}
                    </div>
                    {identity.email && (
                        <div className="text-xs text-muted mt-0.5" data-testid="l1-profile-email">
                            {identity.email}
                        </div>
                    )}
                    <div className="flex flex-wrap items-center gap-2 mt-3">
                        <ToneBadge tone="muted">
                            <UserIcon className="h-3 w-3" /> Level 1
                        </ToneBadge>
                        <ToneBadge tone={l1Meta.tone}>
                            <ShieldCheck className="h-3 w-3" /> {l1Meta.label}
                        </ToneBadge>
                        <ToneBadge tone={settings.onDuty ? "verified" : "muted"}>
                            {settings.onDuty ? `On-Duty (${settings.responseRadiusKm} km)` : "Off-Duty"}
                        </ToneBadge>
                    </div>
                </div>
                {online && (
                    <button
                        type="button"
                        onClick={() => setActiveModal("edit-info")}
                        data-testid="l1-edit-profile-btn"
                        className="rounded-full border border-border bg-background hover:bg-accent px-4 py-1.5 text-xs font-medium text-foreground transition-colors"
                    >
                        Edit Info
                    </button>
                )}
            </section>

            <section>
                <SectionHeader eyebrow="Verification" title="Identity & responder readiness" />
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    {verificationCards.map((v) => (
                        <div
                            key={v.label}
                            className="rounded-2xl border border-border bg-card p-4 flex items-center gap-3"
                        >
                            <span
                                className={cn(
                                    "grid place-items-center h-9 w-9 rounded-lg shrink-0",
                                    v.tone === "verified"
                                        ? "bg-verified/10 text-verified"
                                        : v.tone === "pending"
                                          ? "bg-pending/10 text-pending"
                                          : "bg-accent text-muted",
                                )}
                            >
                                <v.icon className="h-4 w-4" />
                            </span>
                            <div className="min-w-0">
                                <div className="text-sm font-medium text-foreground">{v.label}</div>
                                <div className="text-xs text-muted truncate">{v.subtle}</div>
                            </div>
                        </div>
                    ))}
                </div>
            </section>

            {/* PCRN Level 2 Upgrade Banner */}
            <section className="rounded-2xl border border-primary/20 bg-gradient-to-br from-primary/5 via-card to-soft-teal/30 p-6 shadow-sm space-y-4">
                <div className="flex flex-col md:flex-row md:items-center justify-between gap-4">
                    <div className="space-y-1.5">
                        <div className="inline-flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wider text-primary bg-primary/10 px-2.5 py-1 rounded-full">
                            <ShieldCheck className="h-3.5 w-3.5" />
                            Coordinator Program
                        </div>
                        <h3 className="font-display text-xl font-bold text-foreground">
                            {l2Meta.status === "APPROVED"
                                ? "Level 2 Coordinator Role Active"
                                : l2Meta.status === "PENDING"
                                  ? "Level 2 Coordinator Application Pending Review"
                                  : "Do you want to become a Level 2 PCRN member?"}
                        </h3>
                        <p className="text-xs sm:text-sm text-secondary max-w-xl">
                            Upgrade your status to a Level 2 PCRN Coordinator to manage field dispatches, curate incoming cases, and oversee regional child safety networks.
                        </p>
                    </div>
                    <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2.5 shrink-0">
                        <button
                            type="button"
                            onClick={() => setActiveModal("pcrn-info")}
                            className="inline-flex items-center justify-center gap-2 rounded-full border border-border bg-card hover:bg-accent text-foreground px-4 py-2.5 text-xs font-medium transition-all shadow-sm"
                        >
                            <BookOpen className="h-3.5 w-3.5 text-muted" />
                            Know More
                        </button>
                        {l2Meta.status === "NOT_APPLIED" && (
                            <button
                                type="button"
                                onClick={() => setActiveModal("pcrn-verify")}
                                className="inline-flex items-center justify-center gap-2 rounded-full bg-primary hover:bg-primary-hover text-primary-foreground px-5 py-2.5 text-xs font-medium transition-all shadow-md"
                            >
                                <CheckCircle2 className="h-4 w-4" />
                                Apply for Level 2
                            </button>
                        )}
                    </div>
                </div>
            </section>

            <section>
                <SectionHeader eyebrow="Activity" title="Assistance record" />
                {loading ? (
                    <div className="rounded-2xl border border-border bg-card p-6 flex items-center gap-2 text-xs text-muted">
                        <Loader2 className="h-4 w-4 animate-spin text-primary" /> Loading live assistance metrics…
                    </div>
                ) : (
                    <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
                        <StatCard label="Requests accepted" value={dashStats.accepted} icon={Inbox} tone="primary" />
                        <StatCard label="Active assists" value={dashStats.active} icon={CheckCircle2} tone="verified" />
                        <StatCard
                            label="Avg response"
                            value={formatResponseMinutes(dashStats.avgResponseMinutes)}
                            icon={Award}
                            tone="resolved"
                        />
                    </div>
                )}
            </section>

            <section>
                <SectionHeader eyebrow="Credentials" title="Issued credentials & recognition" />
                {credentials.length > 0 ? (
                    <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
                        {credentials.map((c) => (
                            <div key={c.id} className="rounded-2xl border border-border bg-card p-5">
                                <ToneBadge tone={c.tone || "verified"}>{c.title}</ToneBadge>
                                <div className="text-xs text-muted mt-3">{c.note || c.status}</div>
                            </div>
                        ))}
                    </div>
                ) : (
                    <div className="rounded-2xl border border-border bg-card p-5 text-xs text-muted">
                        No separate digital credentials recorded yet. Your {l1Meta.label.toLowerCase()} role status governs dispatch eligibility.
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
                            return (
                                <Link to={s.to} key={s.id} data-testid={`l1-link-${s.id}`} className="block group hover:bg-accent/50 transition-colors">
                                    {Row}
                                </Link>
                            );
                        }
                        return (
                            <button
                                type="button"
                                key={s.id}
                                onClick={() => setActiveModal(s.modal)}
                                data-testid={`l1-link-${s.id}`}
                                className="w-full text-left group hover:bg-accent/50 transition-colors block"
                            >
                                {Row}
                            </button>
                        );
                    })}
                </div>
            </section>

            {/* Logout */}
            <section>
                <SectionHeader eyebrow="Account" title="Session & Security" />
                <div className="rounded-2xl border border-emergency/25 bg-card p-5 flex flex-col sm:flex-row sm:items-center justify-between gap-4 shadow-sm">
                    <div>
                        <div className="text-sm font-semibold text-foreground flex items-center gap-2">
                            <LogOut className="h-4 w-4 text-emergency" />
                            <span>Log Out of Nirikshan</span>
                        </div>
                        <div className="text-xs text-muted mt-0.5">
                            End your active Level 1 session and return to the sign in page.
                        </div>
                    </div>
                    <button
                        type="button"
                        data-testid="l1-logout-btn"
                        onClick={() => setShowLogoutConfirm(true)}
                        className="inline-flex items-center justify-center gap-2 rounded-full border border-emergency/30 bg-emergency/10 hover:bg-emergency/20 text-emergency px-5 py-2 text-xs font-semibold transition-colors"
                    >
                        <LogOut className="h-3.5 w-3.5" /> Log Out
                    </button>
                </div>
            </section>

            {/* Edit Info Modal */}
            {activeModal === "edit-info" && (
                <ModalPortal>
                    <div className="fixed inset-0 z-[1000] bg-background/80 backdrop-blur-sm flex items-center justify-center p-4">
                        <div className="bg-card border border-border rounded-2xl w-full max-w-md p-6 shadow-xl space-y-5">
                            <div className="flex items-center justify-between">
                                <h3 className="font-display text-lg font-semibold text-foreground">Update Profile Details</h3>
                                <button type="button" onClick={() => setActiveModal(null)} className="grid place-items-center h-8 w-8 rounded-full hover:bg-accent text-muted">
                                    <X className="h-4 w-4" />
                                </button>
                            </div>
                            <form onSubmit={handleSaveInfo} className="space-y-3">
                                <label className="block text-xs">
                                    <span className="font-medium text-secondary">Full Name</span>
                                    <input
                                        type="text"
                                        required
                                        minLength={2}
                                        value={editForm.name}
                                        onChange={(e) => setEditForm({ ...editForm, name: e.target.value })}
                                        className="mt-1 w-full rounded-xl border border-border bg-background px-3 py-2 text-sm"
                                    />
                                </label>
                                <label className="block text-xs">
                                    <span className="font-medium text-secondary">Email (read-only)</span>
                                    <input
                                        type="email"
                                        disabled
                                        value={identity.email}
                                        className="mt-1 w-full rounded-xl border border-border bg-muted/40 px-3 py-2 text-sm text-muted"
                                    />
                                </label>
                                <label className="block text-xs">
                                    <span className="font-medium text-secondary">Mobile Number</span>
                                    <input
                                        type="text"
                                        value={editForm.mobile}
                                        onChange={(e) => setEditForm({ ...editForm, mobile: e.target.value })}
                                        className="mt-1 w-full rounded-xl border border-border bg-background px-3 py-2 text-sm"
                                    />
                                </label>
                                <div className="grid grid-cols-2 gap-3">
                                    <label className="block text-xs">
                                        <span className="font-medium text-secondary">City / District</span>
                                        <input
                                            type="text"
                                            value={editForm.city}
                                            onChange={(e) => setEditForm({ ...editForm, city: e.target.value })}
                                            className="mt-1 w-full rounded-xl border border-border bg-background px-3 py-2 text-sm"
                                        />
                                    </label>
                                    <label className="block text-xs">
                                        <span className="font-medium text-secondary">State</span>
                                        <input
                                            type="text"
                                            value={editForm.state}
                                            onChange={(e) => setEditForm({ ...editForm, state: e.target.value })}
                                            className="mt-1 w-full rounded-xl border border-border bg-background px-3 py-2 text-sm"
                                        />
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

            {/* Logout Confirmation Modal */}
            {showLogoutConfirm && (
                <ModalPortal><div className="fixed inset-0 z-[1000] bg-background/80 backdrop-blur-sm flex items-center justify-center p-4">
                    <div className="bg-card border border-border rounded-2xl w-full max-w-sm p-6 shadow-2xl space-y-5">
                        <div className="flex items-center gap-3">
                            <span className="grid place-items-center h-11 w-11 rounded-xl bg-emergency/10 text-emergency shrink-0">
                                <LogOut className="h-5 w-5" />
                            </span>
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
                                className="flex-1 rounded-full bg-emergency hover:bg-emergency/90 text-white py-2 text-xs font-semibold transition-colors"
                            >
                                Yes, Log Out
                            </button>
                            <button
                                type="button"
                                onClick={() => setShowLogoutConfirm(false)}
                                className="flex-1 rounded-full border border-border bg-background hover:bg-accent text-foreground py-2 text-xs font-medium transition-colors"
                            >
                                Cancel
                            </button>
                        </div>
                    </div>
                </div></ModalPortal>
            )}

            {activeModal === "privacy" && (
                <ModalPortal><div className="fixed inset-0 z-[1000] bg-background/80 backdrop-blur-sm flex items-center justify-center p-4">
                    <div className="bg-card border border-border rounded-2xl w-full max-w-lg p-6 shadow-xl space-y-5">
                        <div className="flex items-center justify-between">
                            <div className="flex items-center gap-3">
                                <span className="grid place-items-center h-10 w-10 rounded-xl bg-soft-teal text-primary">
                                    <Lock className="h-5 w-5" />
                                </span>
                                <div>
                                    <h3 className="font-display text-lg font-semibold text-foreground">Responder Privacy Protocol</h3>
                                    <p className="text-xs text-muted">Progressive information &amp; data access control</p>
                                </div>
                            </div>
                            <button type="button" onClick={() => setActiveModal(null)} className="grid place-items-center h-8 w-8 rounded-full hover:bg-accent text-muted">
                                <X className="h-4 w-4" />
                            </button>
                        </div>
                        <div className="rounded-xl border border-border bg-background p-4 flex items-start gap-3 text-xs text-secondary leading-relaxed">
                            <EyeOff className="h-5 w-5 text-primary shrink-0 mt-0.5" />
                            <div>
                                <div className="font-medium text-foreground text-sm">Progressive Information Model</div>
                                <p className="mt-1">
                                    As a Level 1 responder, you only see essential case details needed to safely verify on scene. Reporter identities and child records remain protected by server-side authorization.
                                </p>
                            </div>
                        </div>
                        <div className="pt-2 flex justify-end">
                            <button type="button" onClick={() => setActiveModal(null)} className="rounded-full bg-primary text-primary-foreground px-5 py-2 text-xs font-medium">
                                Done
                            </button>
                        </div>
                    </div>
                </div></ModalPortal>
            )}

            {activeModal === "settings" && (
                <ModalPortal><div className="fixed inset-0 z-[1000] bg-background/80 backdrop-blur-sm flex items-center justify-center p-4">
                    <div className="bg-card border border-border rounded-2xl w-full max-w-lg p-6 shadow-xl space-y-5">
                        <div className="flex items-center justify-between">
                            <div className="flex items-center gap-3">
                                <span className="grid place-items-center h-10 w-10 rounded-xl bg-soft-teal text-primary">
                                    <SlidersHorizontal className="h-5 w-5" />
                                </span>
                                <div>
                                    <h3 className="font-display text-lg font-semibold text-foreground">Responder Settings</h3>
                                    <p className="text-xs text-muted">Alert radius, duty availability &amp; notifications</p>
                                </div>
                            </div>
                            <button type="button" onClick={() => setActiveModal(null)} className="grid place-items-center h-8 w-8 rounded-full hover:bg-accent text-muted">
                                <X className="h-4 w-4" />
                            </button>
                        </div>
                        <form onSubmit={handleSaveSettings} className="space-y-4">
                            <label className="flex items-center justify-between rounded-xl border border-border bg-background p-3 cursor-pointer">
                                <div>
                                    <div className="text-sm font-medium text-foreground">On-Duty Availability (Next 8h)</div>
                                    <div className="text-xs text-muted">Receive nearby assistance offers</div>
                                </div>
                                <input
                                    type="checkbox"
                                    checked={settings.onDuty}
                                    onChange={(e) => setSettings({ ...settings, onDuty: e.target.checked })}
                                    className="h-4 w-4 rounded accent-primary"
                                />
                            </label>
                            <div>
                                <label className="text-xs font-medium text-secondary block mb-1">Response Alert Radius</label>
                                <select
                                    value={settings.responseRadiusKm}
                                    onChange={(e) => setSettings({ ...settings, responseRadiusKm: Number(e.target.value) })}
                                    className="w-full rounded-xl border border-border bg-background px-3 py-2 text-sm"
                                >
                                    <option value={2}>2 km (Immediate locality)</option>
                                    <option value={5}>5 km (Neighborhood)</option>
                                    <option value={10}>10 km (City Zone)</option>
                                    <option value={25}>25 km (District)</option>
                                </select>
                            </div>
                            <label className="flex items-center justify-between rounded-xl border border-border bg-background p-3 cursor-pointer">
                                <span className="text-sm font-medium text-foreground">Dispatch Assignment Alerts</span>
                                <input
                                    type="checkbox"
                                    checked={settings.assignmentAlerts}
                                    onChange={(e) => setSettings({ ...settings, assignmentAlerts: e.target.checked })}
                                    className="h-4 w-4 rounded accent-primary"
                                />
                            </label>
                            <div className="pt-2 flex justify-end gap-2">
                                <button type="button" onClick={() => setActiveModal(null)} className="rounded-full border border-border px-4 py-2 text-xs font-medium">Cancel</button>
                                <button type="submit" disabled={saving} className="inline-flex items-center gap-1.5 rounded-full bg-primary text-primary-foreground px-5 py-2 text-xs font-medium">
                                    {saving && <Loader2 className="h-3.5 w-3.5 animate-spin" />} Save Preferences
                                </button>
                            </div>
                        </form>
                    </div>
                </div></ModalPortal>
            )}

            {activeModal === "pcrn-info" && (
                <ModalPortal><div className="fixed inset-0 z-[1000] bg-background/80 backdrop-blur-sm flex items-center justify-center p-4">
                    <div className="bg-card border border-border rounded-2xl w-full max-w-lg p-6 shadow-xl space-y-6 max-h-[90vh] overflow-y-auto">
                        <div className="flex items-start justify-between gap-3">
                            <div className="flex items-center gap-3">
                                <span className="grid place-items-center h-10 w-10 rounded-xl bg-primary/10 text-primary shrink-0">
                                    <ShieldCheck className="h-6 w-6" />
                                </span>
                                <div>
                                    <h3 className="font-display text-lg font-bold text-foreground">PCRN Level 2 Membership</h3>
                                    <p className="text-xs text-muted">Progressive Community Response Network Coordinator</p>
                                </div>
                            </div>
                            <button type="button" onClick={() => setActiveModal(null)} className="grid place-items-center h-8 w-8 rounded-full hover:bg-accent text-muted shrink-0">
                                <X className="h-4 w-4" />
                            </button>
                        </div>
                        <div className="space-y-4 text-sm text-secondary">
                            <div className="rounded-xl border border-border bg-background p-4 space-y-1.5">
                                <div className="flex items-center gap-2 text-foreground font-semibold text-sm">
                                    <Award className="h-4 w-4 text-primary" /> What is a Level 2 PCRN Member?
                                </div>
                                <p className="text-xs text-muted leading-relaxed">
                                    A Level 2 Coordinator reviews escalated cases from Level 1 responders and coordinates specialized referrals with verified Partner NGOs.
                                </p>
                            </div>
                            <div className="rounded-xl border border-border bg-background p-4 space-y-1.5">
                                <div className="flex items-center gap-2 text-foreground font-semibold text-sm">
                                    <CheckCheck className="h-4 w-4 text-primary" /> How to Qualify
                                </div>
                                <ul className="text-xs text-muted leading-relaxed space-y-1 list-disc list-inside">
                                    <li>Hold an active verified Level 1 status (21+).</li>
                                    <li>Complete coordinator training &amp; achieve ≥ 80% assessment score.</li>
                                    <li>Await institutional approval on your Level 2 application.</li>
                                </ul>
                            </div>
                            <div className="rounded-xl border border-border bg-background p-4 space-y-1.5">
                                <div className="flex items-center gap-2 text-foreground font-semibold text-sm">
                                    <HeartHandshake className="h-4 w-4 text-primary" /> Role &amp; Boundaries
                                </div>
                                <p className="text-xs text-muted leading-relaxed">
                                    Coordinators triage escalations and assist routing — statutory welfare decisions remain with Partner NGOs and Level 3 professionals.
                                </p>
                            </div>
                        </div>
                        <div className="flex gap-2 pt-2 border-t border-border">
                            <button type="button" onClick={() => setActiveModal(null)} className="flex-1 rounded-full border border-border py-2.5 text-xs font-medium">Close</button>
                            {l2Meta.status === "NOT_APPLIED" && (
                                <button type="button" onClick={() => setActiveModal("pcrn-verify")} className="flex-1 rounded-full bg-primary text-primary-foreground py-2.5 text-xs font-medium">
                                    Apply Now
                                </button>
                            )}
                        </div>
                    </div>
                </div></ModalPortal>
            )}

            {activeModal === "pcrn-verify" && (
                <ModalPortal><div className="fixed inset-0 z-[1000] bg-background/80 backdrop-blur-sm flex items-center justify-center p-4">
                    <div className="bg-card border border-border rounded-2xl w-full max-w-md p-6 shadow-xl space-y-5">
                        <div className="flex items-start justify-between gap-3">
                            <div>
                                <h3 className="font-display text-lg font-bold text-foreground">Level 2 PCRN Application</h3>
                                <p className="text-xs text-muted">Authenticated applicant summary</p>
                            </div>
                            <button type="button" onClick={() => setActiveModal(null)} className="grid place-items-center h-8 w-8 rounded-full hover:bg-accent text-muted">
                                <X className="h-4 w-4" />
                            </button>
                        </div>
                        <div className="rounded-xl bg-accent/40 border border-border p-3.5 space-y-2 text-xs">
                            <div className="flex items-center justify-between text-muted">
                                <span>Applicant Name:</span>
                                <span className="text-foreground font-medium">{identity.name}</span>
                            </div>
                            <div className="flex items-center justify-between text-muted">
                                <span>Email Address:</span>
                                <span className="text-foreground font-medium">{identity.email || "Not set"}</span>
                            </div>
                            <div className="flex items-center justify-between text-muted">
                                <span>Current L1 Status:</span>
                                <span className="text-foreground font-medium">{l1Meta.label}</span>
                            </div>
                        </div>
                        <div className="flex gap-2 pt-1">
                            <button type="button" onClick={() => setActiveModal(null)} className="flex-1 rounded-full border border-border py-2.5 text-xs font-medium">Cancel</button>
                            <button
                                type="button"
                                onClick={() => {
                                    setActiveModal(null);
                                    navigate("/l2/signup");
                                }}
                                className="flex-1 rounded-full bg-primary text-primary-foreground py-2.5 text-xs font-medium"
                            >
                                Continue to Application
                            </button>
                        </div>
                    </div>
                </div></ModalPortal>
            )}
        </div>
    );
}
