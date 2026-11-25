import ModalPortal from "@/components/ModalPortal";
import React, { useCallback, useEffect, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { toast } from "sonner";
import { clearOnboarding } from "@/lib/onboardingStore";
import {
    Stethoscope,
    ChevronRight,
    Lock,
    Bell,
    SlidersHorizontal,
    BookOpen,
    User as UserIcon,
    Building2,
    BadgeCheck,
    CheckCircle2,
    Activity,
    Briefcase,
    AlertCircle,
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
import PrototypeDigiLockerBanner from "@/components/PrototypeDigiLockerBanner";
import {
    getAccessToken,
    getDashboard,
    getNotificationPreferences,
    logoutSession,
    saveNotificationPreferences,
    updateMyProfile,
} from "@/lib/api";
import {
    getAuthorizationStatusMeta,
    getIdentityStatusMeta,
} from "@/lib/l3Management";
import { deriveProfileIdentityView } from "@/lib/profileHelpers";
import { useRole } from "@/lib/role";

const SECTIONS = [
    { id: "privacy", title: "Privacy", description: "Access is logged · authorized-only visibility", icon: Lock, modal: "privacy" },
    { id: "notifications", title: "Notifications", description: "Case assignments, escalations, and reviews", icon: Bell, to: "/notifications" },
    { id: "safety", title: "Safety Guidelines", description: "Verify → Assess → Intervene → Document", icon: BookOpen, to: "/l3/safety" },
    { id: "settings", title: "Notification Preferences", description: "Manage backend alert delivery preferences", icon: SlidersHorizontal, modal: "settings" },
];

export default function L3Profile() {
    const navigate = useNavigate();
    const { profile, authStatus, setProfile, refreshProfile } = useRole();
    const online = Boolean(getAccessToken());

    const [activeModal, setActiveModal] = useState(null);
    const [showLogoutConfirm, setShowLogoutConfirm] = useState(false);
    const [loading, setLoading] = useState(online);
    const [loadError, setLoadError] = useState("");
    const [dashData, setDashData] = useState(null);
    const [prefRows, setPrefRows] = useState([
        { type: "PROFESSIONAL_ASSIGNMENT", label: "New L3 case assignments", enabled: true },
        { type: "PROFESSIONAL_REASSIGNED", label: "Assignment changes", enabled: true },
        { type: "L3_AUTHORIZED", label: "NGO authorization updates", enabled: true },
    ]);
    const [savingPrefs, setSavingPrefs] = useState(false);
    const [savingProfile, setSavingProfile] = useState(false);
    const [editForm, setEditForm] = useState({ name: "", mobile: "", city: "", state: "" });

    const identity = deriveProfileIdentityView(profile, "Level 3 Professional");

    useEffect(() => {
        setEditForm({
            name: profile?.name || "",
            mobile: profile?.mobile || "",
            city: profile?.city || "",
            state: profile?.state || "",
        });
    }, [profile]);

    const loadL3Data = useCallback(async () => {
        if (!online) {
            setDashData(null);
            setLoadError("");
            setLoading(false);
            return;
        }
        setLoading(true);
        setLoadError("");
        try {
            const [dash, prefs] = await Promise.all([
                getDashboard("l3"),
                getNotificationPreferences().catch(() => []),
            ]);
            setDashData(dash);
            if (Array.isArray(prefs) && prefs.length > 0) {
                setPrefRows((prev) =>
                    prev.map((row) => {
                        const match = prefs.find((p) => p.type === row.type);
                        return match ? { ...row, enabled: Boolean(match.enabled) } : row;
                    }),
                );
            }
        } catch (err) {
            setLoadError(err?.message || "Unable to load Level 3 dashboard and affiliation status.");
        } finally {
            setLoading(false);
        }
    }, [online]);

    useEffect(() => {
        setDashData(null);
        if (authStatus === "loading") return;
        loadL3Data();
    }, [authStatus, profile?.id, loadL3Data]);

    const affiliations = online
        ? (dashData?.affiliations || profile?.professional_affiliations || [])
        : [];
    const primaryAffiliation =
        affiliations.find((a) => a.is_l3_authorized) || affiliations[0] || null;

    const displayOrg = online
        ? primaryAffiliation?.organization_name || "No active Partner NGO affiliation"
        : "Sign in to view NGO affiliation";

    const authMeta = primaryAffiliation
        ? getAuthorizationStatusMeta(primaryAffiliation.authorization_status)
        : null;
    const identityMeta = primaryAffiliation
        ? getIdentityStatusMeta(primaryAffiliation.identity_verification_status)
        : null;

    const handleSaveInfo = async (e) => {
        e.preventDefault();
        if (!online) return;
        setSavingProfile(true);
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
            setSavingProfile(false);
        }
    };

    const handleSaveSettings = async (e) => {
        e.preventDefault();
        if (online) {
            setSavingPrefs(true);
            try {
                await saveNotificationPreferences(
                    prefRows.map((p) => ({ type: p.type, enabled: Boolean(p.enabled) })),
                );
                toast.success("Notification preferences saved to your profile.");
                setActiveModal(null);
            } catch (err) {
                toast.error(err?.message || "Unable to save notification preferences.");
            } finally {
                setSavingPrefs(false);
            }
            return;
        }
        toast.info("Sign in to persist notification preferences.");
        setActiveModal(null);
    };

    return (
        <div className="max-w-4xl mx-auto px-4 sm:px-6 lg:px-10 py-6 lg:py-10 space-y-10">
            <PageHeader eyebrow="Your account" title="Level 3 Profile" />

            {loadError && (
                <div className="rounded-2xl border border-emergency/30 bg-emergency/10 p-4 flex items-center justify-between gap-3 text-xs text-emergency">
                    <span className="flex items-center gap-2">
                        <AlertTriangle className="h-4 w-4 shrink-0" /> {loadError}
                    </span>
                    <button
                        type="button"
                        onClick={loadL3Data}
                        className="inline-flex items-center gap-1 rounded-full border border-emergency/40 px-3 py-1 font-semibold"
                    >
                        <RefreshCw className="h-3 w-3" /> Retry
                    </button>
                </div>
            )}

            <section
                data-testid="l3-profile-identity-card"
                className="rounded-2xl border border-border bg-card p-6 flex flex-col sm:flex-row items-start sm:items-center gap-5"
            >
                <div className="grid place-items-center h-16 w-16 rounded-full bg-primary text-primary-foreground font-display text-xl font-semibold shrink-0">
                    {authStatus === "loading" ? "…" : identity.initials}
                </div>
                <div className="flex-1 min-w-0">
                    <h2 className="font-display text-2xl font-semibold text-foreground" data-testid="l3-profile-name">
                        {authStatus === "loading" ? "Loading profile…" : identity.name}
                    </h2>
                    <div className="text-sm text-secondary mt-0.5" data-testid="l3-profile-org-location">
                        {displayOrg} · {identity.location} · Member since {identity.joinedLabel}
                    </div>
                    {identity.email && (
                        <div className="text-xs text-muted mt-0.5" data-testid="l3-profile-email">{identity.email}</div>
                    )}
                    <div className="flex flex-wrap items-center gap-2 mt-3">
                        <ToneBadge tone="muted"><UserIcon className="h-3 w-3" /> Level 3</ToneBadge>
                        <ToneBadge tone="verified"><Stethoscope className="h-3 w-3" /> Child Protection Professional</ToneBadge>
                        {online && authMeta && (
                            <ToneBadge tone={authMeta.tone}>
                                <BadgeCheck className="h-3 w-3" /> {authMeta.label}
                            </ToneBadge>
                        )}
                        {!online && (
                            <ToneBadge tone="muted">Sign in required</ToneBadge>
                        )}
                    </div>
                </div>
                {online && (
                    <button
                        type="button"
                        onClick={() => setActiveModal("edit-info")}
                        data-testid="l3-edit-profile-btn"
                        className="rounded-full border border-border bg-background hover:bg-accent px-4 py-1.5 text-xs font-medium text-foreground transition-colors"
                    >
                        Edit Info
                    </button>
                )}
            </section>

            <PrototypeDigiLockerBanner text="Identity verification (DigiLocker) is simulated in this prototype and kept strictly separate from Partner NGO authorization and case assignments." />

            {/* Explicit 3-Concept Separation */}
            <section>
                <SectionHeader
                    eyebrow="Governance &amp; Safeguarding"
                    title="Identity, NGO Authorization &amp; Case Assignments"
                />
                {online ? (
                    <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                        <div className="rounded-2xl border border-border bg-card p-4 space-y-1.5">
                            <div className="text-xs uppercase tracking-wider text-muted font-semibold">1. Identity Status</div>
                            <div className="text-sm font-semibold text-foreground">
                                {identityMeta ? identityMeta.label : "Account Authenticated"}
                            </div>
                            <p className="text-xs text-muted">
                                {identityMeta ? identityMeta.detail : "Authenticated via NIRIKSHAN."}
                            </p>
                        </div>
                        <div className="rounded-2xl border border-border bg-card p-4 space-y-1.5">
                            <div className="text-xs uppercase tracking-wider text-muted font-semibold">2. Partner NGO Authorization</div>
                            <div className="text-sm font-semibold text-foreground" data-testid="l3-auth-status-value">
                                {authMeta ? authMeta.label : "No Active Affiliation"}
                            </div>
                            <p className="text-xs text-muted">
                                {authMeta ? authMeta.detail : "Requires verification and approval by an NGO officer."}
                            </p>
                        </div>
                        <div className="rounded-2xl border border-border bg-card p-4 space-y-1.5">
                            <div className="text-xs uppercase tracking-wider text-muted font-semibold">3. Assigned Cases</div>
                            <div className="text-sm font-semibold text-foreground">
                                {loading ? "Loading…" : `${dashData?.assigned_total ?? 0} active assignment(s)`}
                            </div>
                            <p className="text-xs text-muted">
                                Access is strictly restricted to cases assigned to you by your authorizing NGO.
                            </p>
                        </div>
                    </div>
                ) : (
                    <div className="rounded-2xl border border-border bg-card p-5 text-xs text-muted">
                        Sign in with an authorized Level 3 account to view your verification status, NGO affiliation, and assigned cases.
                    </div>
                )}
            </section>

            {/* Partner NGO Affiliations */}
            <section>
                <SectionHeader eyebrow="Partner NGO Affiliation" title="Where you serve" />
                {online ? (
                    affiliations.length > 0 ? (
                        <div className="space-y-3">
                            {affiliations.map((aff) => {
                                const affMeta = getAuthorizationStatusMeta(aff.authorization_status);
                                return (
                                    <div
                                        key={`${aff.organization_id}-${aff.created_at}`}
                                        className="rounded-2xl border border-border bg-card p-5 flex flex-wrap items-center justify-between gap-4"
                                    >
                                        <div className="flex items-center gap-4">
                                            <span className="grid place-items-center h-10 w-10 rounded-xl bg-soft-teal text-primary shrink-0">
                                                <Building2 className="h-5 w-5" />
                                            </span>
                                            <div>
                                                <div className="text-sm font-semibold text-foreground">{aff.organization_name}</div>
                                                <div className="text-xs text-muted mt-0.5">
                                                    {aff.member_title || "Level 3 Professional"}
                                                    {aff.specialization ? ` · ${aff.specialization}` : ""}
                                                    {aff.organization_location ? ` · ${aff.organization_location}` : ""}
                                                </div>
                                            </div>
                                        </div>
                                        <ToneBadge tone={affMeta.tone}>{affMeta.label}</ToneBadge>
                                    </div>
                                );
                            })}
                        </div>
                    ) : (
                        <div className="rounded-2xl border border-border bg-card p-5 flex items-center gap-4">
                            <span className="grid place-items-center h-10 w-10 rounded-xl bg-accent text-muted">
                                <Building2 className="h-5 w-5" />
                            </span>
                            <div className="text-xs text-muted">
                                Member since {identity.joinedLabel}. Accept an invitation from a verified Partner NGO to establish your NGO affiliation.
                            </div>
                        </div>
                    )
                ) : (
                    <div className="rounded-2xl border border-border bg-card p-5 text-xs text-muted">
                        Partner NGO affiliations load automatically after sign-in.
                    </div>
                )}
            </section>

            {/* Real Case Record */}
            <section>
                <SectionHeader eyebrow="Your assigned record" title="Case activity" />
                {loading ? (
                    <div className="rounded-2xl border border-border bg-card p-6 flex items-center gap-2 text-xs text-muted">
                        <Loader2 className="h-4 w-4 animate-spin text-primary" /> Loading live case activity…
                    </div>
                ) : (
                    <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
                        <StatCard label="Active assigned" value={dashData?.active ?? 0} icon={Activity} tone="primary" />
                        <StatCard label="High priority" value={dashData?.highPriority ?? 0} icon={AlertCircle} tone="pending" />
                        <StatCard label="Completed" value={dashData?.completed ?? 0} icon={CheckCircle2} tone="verified" />
                        <StatCard label="Total handled" value={dashData?.total ?? 0} icon={Briefcase} tone="resolved" />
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
                            return <Link to={s.to} key={s.id} data-testid={`l3-link-${s.id}`} className="block group hover:bg-accent/50 transition-colors">{Row}</Link>;
                        }
                        return (
                            <button type="button" key={s.id} onClick={() => setActiveModal(s.modal)} data-testid={`l3-link-${s.id}`} className="w-full text-left group hover:bg-accent/50 transition-colors block">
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
                        <div className="text-xs text-muted mt-0.5">End your active Level 3 session and return to the sign in page.</div>
                    </div>
                    <button type="button" data-testid="l3-logout-btn" onClick={() => setShowLogoutConfirm(true)} className="inline-flex items-center justify-center gap-2 rounded-full border border-emergency/30 bg-emergency/10 hover:bg-emergency/20 text-emergency px-5 py-2 text-xs font-semibold transition-colors">
                        <LogOut className="h-3.5 w-3.5" /> Log Out
                    </button>
                </div>
            </section>

            {activeModal === "edit-info" && (
                <ModalPortal>
                    <div className="fixed inset-0 z-[1000] bg-background/80 backdrop-blur-sm flex items-center justify-center p-4">
                        <div className="bg-card border border-border rounded-2xl w-full max-w-md p-6 shadow-xl space-y-5">
                            <div className="flex items-center justify-between">
                                <h3 className="font-display text-lg font-semibold text-foreground">Update Professional Details</h3>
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
                                    <button type="submit" disabled={savingProfile} className="inline-flex items-center gap-1.5 rounded-full bg-primary text-primary-foreground px-5 py-2 text-xs font-semibold">
                                        {savingProfile && <Loader2 className="h-3.5 w-3.5 animate-spin" />} Save
                                    </button>
                                </div>
                            </form>
                        </div>
                    </div>
                </ModalPortal>
            )}

            {showLogoutConfirm && (
                <ModalPortal>
                    <div className="fixed inset-0 z-[1000] bg-background/80 backdrop-blur-sm flex items-center justify-center p-4">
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
                                <button type="button" onClick={() => setShowLogoutConfirm(false)} className="flex-1 rounded-full border border-border bg-background hover:bg-accent text-foreground py-2 text-xs font-medium">
                                    Cancel
                                </button>
                            </div>
                        </div>
                    </div>
                </ModalPortal>
            )}

            {activeModal === "privacy" && (
                <ModalPortal>
                    <div className="fixed inset-0 z-[1000] bg-background/80 backdrop-blur-sm flex items-center justify-center p-4">
                        <div className="bg-card border border-border rounded-2xl w-full max-w-lg p-6 shadow-xl space-y-5">
                            <div className="flex items-center justify-between">
                                <h3 className="font-display text-lg font-semibold text-foreground">Professional Audit &amp; Privacy Compliance</h3>
                                <button type="button" onClick={() => setActiveModal(null)} className="grid place-items-center h-8 w-8 rounded-full hover:bg-accent text-muted"><X className="h-4 w-4" /></button>
                            </div>
                            <div className="rounded-xl border border-border bg-background p-4 flex items-start gap-3 text-xs text-secondary leading-relaxed">
                                <EyeOff className="h-5 w-5 text-primary shrink-0 mt-0.5" />
                                <p>
                                    Every Level 3 case view, evidence reveal, intervention update, and coordination note is audit-logged. Access is strictly restricted to verified cases actively assigned to you by your authorizing Partner NGO.
                                </p>
                            </div>
                            <div className="flex justify-end">
                                <button type="button" onClick={() => setActiveModal(null)} className="rounded-full bg-primary text-primary-foreground px-5 py-2 text-xs font-medium">Done</button>
                            </div>
                        </div>
                    </div>
                </ModalPortal>
            )}

            {activeModal === "settings" && (
                <ModalPortal>
                    <div className="fixed inset-0 z-[1000] bg-background/80 backdrop-blur-sm flex items-center justify-center p-4">
                        <div className="bg-card border border-border rounded-2xl w-full max-w-lg p-6 shadow-xl space-y-5">
                            <div className="flex items-center justify-between">
                                <h3 className="font-display text-lg font-semibold text-foreground">Alert Delivery Preferences</h3>
                                <button type="button" onClick={() => setActiveModal(null)} className="grid place-items-center h-8 w-8 rounded-full hover:bg-accent text-muted"><X className="h-4 w-4" /></button>
                            </div>
                            <form onSubmit={handleSaveSettings} className="space-y-3">
                                {prefRows.map((pref, idx) => (
                                    <label key={pref.type} className="flex items-center justify-between rounded-xl border border-border bg-background p-3 cursor-pointer">
                                        <span className="text-sm text-foreground">{pref.label}</span>
                                        <input
                                            type="checkbox"
                                            checked={pref.enabled}
                                            onChange={(e) => setPrefRows((rows) => rows.map((r, i) => (i === idx ? { ...r, enabled: e.target.checked } : r)))}
                                            className="h-4 w-4 rounded accent-primary"
                                        />
                                    </label>
                                ))}
                                <div className="pt-2 flex justify-end gap-2">
                                    <button type="button" onClick={() => setActiveModal(null)} className="rounded-full border border-border bg-card hover:bg-accent px-4 py-2 text-xs font-medium">Cancel</button>
                                    <button type="submit" disabled={savingPrefs} className="inline-flex items-center gap-1.5 rounded-full bg-primary text-primary-foreground px-5 py-2 text-xs font-medium">
                                        {savingPrefs && <Loader2 className="h-3.5 w-3.5 animate-spin" />} Save Preferences
                                    </button>
                                </div>
                            </form>
                        </div>
                    </div>
                </ModalPortal>
            )}
        </div>
    );
}
