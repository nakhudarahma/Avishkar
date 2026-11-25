import ModalPortal from "@/components/ModalPortal";
import React, { useCallback, useEffect, useState } from "react";
import { useNavigate, Link } from "react-router-dom";
import { toast } from "sonner";
import { clearOnboarding } from "@/lib/onboardingStore";
import {
    Building2,
    ChevronRight,
    Lock,
    Bell,
    SlidersHorizontal,
    BookOpen,
    ShieldCheck,
    ShieldAlert,
    MapPin,
    Users,
    BadgeCheck,
    CheckCircle2,
    Clock3,
    Inbox,
    Handshake,
    Stethoscope,
    X,
    EyeOff,
    LogOut,
    Plus,
    Trash2,
    Power,
    Wrench,
    RefreshCw,
    AlertTriangle,
} from "lucide-react";
import { PageHeader, SectionHeader } from "@/components/SectionHeader";
import StatCard from "@/components/StatCard";
import { ToneBadge } from "@/components/StatusBadge";
import {
    addNgoArea,
    deleteNgoArea,
    getAccessToken,
    getDashboard,
    getOrganizationsMine,
    getOrgProfessionals,
    getOrgRoutingProfile,
    getServiceCatalog,
    logoutSession,
    setResponderAvailability,
    submitOrgService,
    updateOrgOperationalAvailability,
    updateOrgServiceAvailability,
} from "@/lib/api";
import { formatServiceLabel, summarizeRoutingEligibility } from "@/lib/ngoRouting";
import { getAuthorizationStatusMeta, normalizeProfessionalRecord } from "@/lib/l3Management";
import { computeInitials, formatMemberSince, formatResponseMinutes } from "@/lib/profileHelpers";
import { useRole } from "@/lib/role";

const SECTIONS = [
    { id: "professionals", title: "Team & Professionals", description: "Manage authorized members and roles", icon: Stethoscope, to: "/ngo/professionals" },
    { id: "privacy", title: "Privacy", description: "Progressive information · authorized access only", icon: Lock, modal: "privacy" },
    { id: "notifications", title: "Notifications", description: "Referrals, case updates and follow-ups", icon: Bell, to: "/notifications" },
    { id: "safety", title: "Safeguarding guidelines", description: "Handoff protocol and reporting workflow", icon: BookOpen, modal: "safety" },
    { id: "settings", title: "Settings", description: "Operational radius and availability preferences", icon: SlidersHorizontal, modal: "settings" },
];

const APPROVAL_TONE = {
    APPROVED: "verified",
    PENDING: "pending",
    REJECTED: "emergency",
    SUSPENDED: "emergency",
};

export default function NGOProfile() {
    const navigate = useNavigate();
    const { profile, authStatus, setProfile } = useRole();
    const online = Boolean(getAccessToken());
    const [activeModal, setActiveModal] = useState(null);
    const [loading, setLoading] = useState(online);
    const [loadError, setLoadError] = useState("");
    const [orgId, setOrgId] = useState(null);
    const [catalog, setCatalog] = useState([]);
    const [routingProfile, setRoutingProfile] = useState(null);
    const [dashStats, setDashStats] = useState({ newReferrals: 0, active: 0, completedAllTime: 0, avgResponse: "—" });
    const [members, setMembers] = useState([]);
    const [newServiceCode, setNewServiceCode] = useState("SHELTER_ACCOMMODATION");
    const [newServiceNotes, setNewServiceNotes] = useState("");
    const [newAreaName, setNewAreaName] = useState("");
    const [opForm, setOpForm] = useState({
        operatingHours: "",
        maxRadius: "",
        maxActiveCases: "",
    });
    const [submitting, setSubmitting] = useState(false);

    const loadOrgData = useCallback(async () => {
        if (!online) {
            setLoadError("");
            setLoading(false);
            return;
        }
        setLoading(true);
        setLoadError("");
        try {
            const [orgs, serviceCat, dash] = await Promise.all([
                getOrganizationsMine(),
                getServiceCatalog().catch(() => []),
                getDashboard("ngo").catch(() => null),
            ]);
            setCatalog(serviceCat);
            if (dash) {
                setDashStats({
                    newReferrals: dash.newReferrals ?? 0,
                    active: dash.active ?? 0,
                    completedAllTime: dash.completedAllTime ?? 0,
                    avgResponse: formatResponseMinutes(dash.avgResponse),
                });
            }
            const resolvedOrgId = Array.isArray(orgs) && orgs.length > 0 ? orgs[0].id || orgs[0].organization_id : null;
            if (!resolvedOrgId) {
                setOrgId(null);
                setRoutingProfile(null);
                setMembers([]);
                return;
            }
            setOrgId(resolvedOrgId);
            const [rp, profs] = await Promise.all([
                getOrgRoutingProfile(resolvedOrgId),
                getOrgProfessionals(resolvedOrgId, { includeAll: true }).catch(() => []),
            ]);
            if (rp) {
                setRoutingProfile(rp);
                setOpForm({
                    operatingHours: rp.availability?.operating_hours || rp.availability?.response_availability || "",
                    maxRadius: rp.availability?.max_response_radius_km ? `${rp.availability.max_response_radius_km} km` : "",
                    maxActiveCases: rp.availability?.max_active_cases != null ? String(rp.availability.max_active_cases) : "",
                });
            }
            if (Array.isArray(profs)) {
                setMembers(
                    profs
                        .map(normalizeProfessionalRecord)
                        .filter(Boolean)
                        .map((m) => ({
                            ...m,
                            verification: getAuthorizationStatusMeta(m.authorization_status).label,
                            active: m.authorization_status === "APPROVED" && m.is_active,
                        })),
                );
            }
        } catch (err) {
            setLoadError(err?.message || "Unable to load organization profile.");
        } finally {
            setLoading(false);
        }
    }, [online]);

    useEffect(() => {
        setOrgId(null);
        setRoutingProfile(null);
        setMembers([]);
        setDashStats({ newReferrals: 0, active: 0, completedAllTime: 0, avgResponse: "—" });
        if (authStatus === "loading") return;
        loadOrgData();
    }, [authStatus, profile?.id, loadOrgData]);

    const orgRecord = routingProfile?.organization || null;
    const displayName = orgRecord?.name || (loading ? "Loading organization…" : "No Partner Organization Linked");
    const displayInitials = computeInitials(orgRecord?.name || "Organization", "NG");
    const displayJoined = formatMemberSince(orgRecord?.created_at);
    const displayContact = orgRecord?.official_email || orgRecord?.official_contact || "Not recorded";

    const servicesList = routingProfile?.services || [];
    const areasList = routingProfile?.areas_served || [];
    const eligibilitySummary = summarizeRoutingEligibility(routingProfile?.routing_eligibility);
    const compatibleCatalog = catalog.filter(
        (item) => !orgRecord?.organization_type || item.allowed_types?.includes(orgRecord.organization_type),
    );

    const handleSubmitService = async (e) => {
        e.preventDefault();
        if (!online || !orgId) return;
        setSubmitting(true);
        try {
            await submitOrgService(orgId, {
                service_code: newServiceCode,
                ...(newServiceNotes.trim() ? { notes: newServiceNotes.trim() } : {}),
            });
            setNewServiceNotes("");
            toast.success("Service submitted as Pending institutional verification.");
            await loadOrgData();
        } catch (err) {
            toast.error(err?.message || "Unable to submit service request");
        } finally {
            setSubmitting(false);
        }
    };

    const handleToggleServiceAvailability = async (svc) => {
        if (!online || !orgId) return;
        try {
            await updateOrgServiceAvailability(orgId, svc.id, { is_available: !svc.is_available });
            toast.success(`${formatServiceLabel(svc.service_code, catalog)} marked ${!svc.is_available ? "available" : "paused"}.`);
            await loadOrgData();
        } catch (err) {
            toast.error(err?.message || "Unable to update service availability");
        }
    };

    const handleToggleOrgAvailability = async () => {
        if (!online || !orgId) return;
        const nextVal = !(routingProfile?.availability?.is_available !== false);
        try {
            await updateOrgOperationalAvailability(orgId, { is_available: nextVal });
            toast.success(nextVal ? "Organization is now accepting referrals." : "Organization referrals paused.");
            await loadOrgData();
        } catch (err) {
            toast.error(err?.message || "Unable to toggle availability");
        }
    };

    const handleSaveOperationalSettings = async (e) => {
        e.preventDefault();
        if (!online || !orgId) {
            toast.success("Offline demo preview: sign in to persist organization settings.");
            setActiveModal(null);
            return;
        }
        setSubmitting(true);
        try {
            const payload = {
                operating_hours: opForm.operatingHours.trim() || null,
                max_response_radius: opForm.maxRadius.trim() || null,
                max_active_cases: opForm.maxActiveCases.trim() ? Number(opForm.maxActiveCases.trim()) : null,
            };
            await updateOrgOperationalAvailability(orgId, payload);
            toast.success("Operational routing preferences saved.");
            setActiveModal(null);
            await loadOrgData();
        } catch (err) {
            toast.error(err?.message || "Unable to save operational settings");
        } finally {
            setSubmitting(false);
        }
    };

    const handleActivateDutyWindow = async () => {
        if (!online) return;
        const now = Date.now();
        try {
            await setResponderAvailability({
                starts_at: new Date(now - 60_000).toISOString(),
                ends_at: new Date(now + 8 * 3600_000).toISOString(),
                available: true,
            });
            toast.success("Activated 8-hour operational duty window.");
            await loadOrgData();
        } catch (err) {
            toast.error(err?.message || "Unable to activate duty window");
        }
    };

    const handleAddArea = async (e) => {
        e.preventDefault();
        if (!online || !newAreaName.trim()) return;
        try {
            await addNgoArea({ area_name: newAreaName.trim() });
            setNewAreaName("");
            toast.success("Service area added.");
            await loadOrgData();
        } catch (err) {
            toast.error(err?.message || "Unable to add service area");
        }
    };

    const handleRemoveArea = async (area) => {
        if (!online || !area.id) return;
        try {
            await deleteNgoArea(area.id);
            toast.success(`Removed service area "${area.area_name}".`);
            await loadOrgData();
        } catch (err) {
            toast.error(err?.message || "Unable to remove service area");
        }
    };

    return (
        <div className="max-w-4xl mx-auto px-4 sm:px-6 lg:px-10 py-6 lg:py-10 space-y-10">
            <PageHeader eyebrow="Your organization" title="Profile & Routing Configuration" />

            {loadError && (
                <div className="rounded-2xl border border-emergency/30 bg-emergency/10 p-4 flex items-center justify-between gap-3 text-xs text-emergency">
                    <span className="flex items-center gap-2">
                        <AlertTriangle className="h-4 w-4 shrink-0" /> {loadError}
                    </span>
                    <button
                        type="button"
                        onClick={loadOrgData}
                        className="inline-flex items-center gap-1 rounded-full border border-emergency/40 px-3 py-1 font-semibold"
                    >
                        <RefreshCw className="h-3 w-3" /> Retry
                    </button>
                </div>
            )}

            <section className="rounded-2xl border border-border bg-card p-6 flex flex-col sm:flex-row items-start sm:items-center gap-5" data-testid="ngo-profile-identity-card">
                <div className="grid place-items-center h-16 w-16 rounded-xl bg-primary text-primary-foreground font-display text-xl font-semibold">
                    {displayInitials}
                </div>
                <div className="flex-1 min-w-0">
                    <h2 className="font-display text-2xl font-semibold text-foreground" data-testid="ngo-profile-name">{displayName}</h2>
                    <div className="text-sm text-secondary mt-0.5">
                        {orgRecord?.state_district || "Registered organization"} · Member since {displayJoined}
                    </div>
                    {profile?.email && (
                        <div className="text-xs text-muted mt-0.5">
                            Signed in as {profile.name || "NGO Representative"} ({profile.email})
                        </div>
                    )}
                    <div className="flex flex-wrap items-center gap-2 mt-3">
                        <ToneBadge tone="muted"><Building2 className="h-3 w-3" /> {orgRecord?.organization_type || "NGO"}</ToneBadge>
                        <ToneBadge tone={APPROVAL_TONE[orgRecord?.approval_status] || "muted"}>
                            <ShieldCheck className="h-3 w-3" /> {orgRecord?.approval_status || "Status Pending"}
                        </ToneBadge>
                        {orgRecord?.is_active === false ? (
                            <ToneBadge tone="emergency">Inactive</ToneBadge>
                        ) : orgRecord ? (
                            <ToneBadge tone="info"><BadgeCheck className="h-3 w-3" /> Active Partner</ToneBadge>
                        ) : null}
                    </div>
                </div>
            </section>

            {/* Intelligent Routing Readiness, Services, Coverage & Availability */}
            {online && (
                <section data-testid="ngo-routing-config" className="space-y-6">
                    <SectionHeader
                        eyebrow="Intelligent routing"
                        title="Services, areas & operational availability"
                    />

                    {/* Routing Readiness Diagnostic */}
                    <div className="rounded-2xl border border-border bg-card p-5 space-y-4">
                        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                            <div>
                                <div className="text-xs uppercase tracking-wider text-muted font-semibold">
                                    Live routing readiness
                                </div>
                                <div className="text-base font-semibold text-foreground mt-0.5 flex items-center gap-2">
                                    {eligibilitySummary.eligible ? (
                                        <>
                                            <ShieldCheck className="h-4 w-4 text-verified" />
                                            <span>Eligible for verified case routing</span>
                                        </>
                                    ) : (
                                        <>
                                            <ShieldAlert className="h-4 w-4 text-pending" />
                                            <span>
                                                {loading
                                                    ? "Checking routing status..."
                                                    : `${eligibilitySummary.passedCount}/${eligibilitySummary.totalCount} routing checks passed`}
                                            </span>
                                        </>
                                    )}
                                </div>
                            </div>
                            <ToneBadge tone={eligibilitySummary.eligible ? "verified" : "pending"}>
                                {eligibilitySummary.eligible ? "Routing Active" : "Requirements Pending"}
                            </ToneBadge>
                        </div>

                        {routingProfile?.routing_eligibility?.checks && (
                            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 text-xs">
                                {routingProfile.routing_eligibility.checks.map((chk) => (
                                    <div
                                        key={chk.code}
                                        className="rounded-xl border border-border bg-background px-3 py-2.5 flex items-start gap-2"
                                    >
                                        <span className={chk.passed ? "text-verified font-bold" : "text-pending font-bold"}>
                                            {chk.passed ? "✓" : "!"}
                                        </span>
                                        <div className="min-w-0">
                                            <div className="font-medium text-foreground">{chk.code.replace(/_/g, " ")}</div>
                                            <div className="text-muted mt-0.5">{chk.detail}</div>
                                        </div>
                                    </div>
                                ))}
                            </div>
                        )}
                    </div>

                    {/* Services Management (Submit Pending + Toggle Availability of Approved) */}
                    {orgId && (
                        <div className="rounded-2xl border border-border bg-card p-5 space-y-5">
                            <div className="flex items-center gap-2">
                                <Wrench className="h-4 w-4 text-primary" />
                                <h3 className="font-display text-base font-semibold text-foreground">
                                    Specialized Service Capabilities
                                </h3>
                            </div>
                            <p className="text-xs text-muted">
                                Only institutionally approved, active, and available services are matched by routing. Newly submitted services enter as Pending until reviewed.
                            </p>

                            {servicesList.length > 0 ? (
                                <ul className="divide-y divide-border rounded-xl border border-border bg-background">
                                    {servicesList.map((svc) => (
                                        <li key={svc.id} className="p-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                                            <div className="min-w-0">
                                                <div className="text-sm font-medium text-foreground flex flex-wrap items-center gap-2">
                                                    <span>{formatServiceLabel(svc.service_code, catalog)}</span>
                                                    <ToneBadge tone={APPROVAL_TONE[svc.approval_status] || "muted"}>
                                                        {svc.approval_status}
                                                    </ToneBadge>
                                                    {svc.approval_status === "APPROVED" && (
                                                        <ToneBadge tone={svc.is_available !== false ? "info" : "muted"}>
                                                            {svc.is_available !== false ? "Available" : "Paused"}
                                                        </ToneBadge>
                                                    )}
                                                </div>
                                                {svc.notes && (
                                                    <div className="text-xs text-muted mt-1">{svc.notes}</div>
                                                )}
                                            </div>
                                            {svc.approval_status === "APPROVED" ? (
                                                <button
                                                    type="button"
                                                    data-testid={`toggle-service-${svc.service_code}`}
                                                    onClick={() => handleToggleServiceAvailability(svc)}
                                                    className="rounded-full border border-border bg-card hover:bg-accent px-3.5 py-1.5 text-xs font-medium text-foreground shrink-0"
                                                >
                                                    {svc.is_available !== false ? "Pause Service" : "Mark Available"}
                                                </button>
                                            ) : (
                                                <span className="text-[11px] text-muted shrink-0">
                                                    Awaiting institutional approval
                                                </span>
                                            )}
                                        </li>
                                    ))}
                                </ul>
                            ) : (
                                <div className="rounded-xl border border-dashed border-border p-4 text-xs text-muted">
                                    No explicit services registered yet. Submit your organization&apos;s verified capabilities below.
                                </div>
                            )}

                            <form onSubmit={handleSubmitService} className="grid grid-cols-1 sm:grid-cols-3 gap-3 items-end">
                                <div>
                                    <label className="text-xs font-medium text-secondary block mb-1">
                                        Add service for verification
                                    </label>
                                    <select
                                        data-testid="ngo-service-select"
                                        value={newServiceCode}
                                        onChange={(e) => setNewServiceCode(e.target.value)}
                                        className="w-full rounded-xl border border-border bg-background px-3 py-2 text-xs text-foreground focus:outline-none focus:ring-2 focus:ring-primary/40"
                                    >
                                        {(compatibleCatalog.length > 0 ? compatibleCatalog : [{ code: "SHELTER_ACCOMMODATION", label: "Shelter and temporary accommodation" }]).map((item) => (
                                            <option key={item.code} value={item.code}>
                                                {item.label}
                                            </option>
                                        ))}
                                    </select>
                                </div>
                                <div>
                                    <label className="text-xs font-medium text-secondary block mb-1">
                                        Capability notes (optional)
                                    </label>
                                    <input
                                        type="text"
                                        value={newServiceNotes}
                                        onChange={(e) => setNewServiceNotes(e.target.value)}
                                        placeholder="e.g. Licensed 12-bed shelter team"
                                        className="w-full rounded-xl border border-border bg-background px-3 py-2 text-xs text-foreground focus:outline-none focus:ring-2 focus:ring-primary/40"
                                    />
                                </div>
                                <button
                                    type="submit"
                                    disabled={submitting}
                                    data-testid="ngo-submit-service-btn"
                                    className="inline-flex items-center justify-center gap-1.5 rounded-full bg-primary hover:bg-primary-hover disabled:opacity-50 text-primary-foreground px-4 py-2 text-xs font-medium"
                                >
                                    <Plus className="h-3.5 w-3.5" /> Submit Service
                                </button>
                            </form>
                        </div>
                    )}

                    {/* Service Areas Management */}
                    {orgId && (
                        <div className="rounded-2xl border border-border bg-card p-5 space-y-4">
                            <div className="flex items-center justify-between gap-2">
                                <div className="flex items-center gap-2">
                                    <MapPin className="h-4 w-4 text-primary" />
                                    <h3 className="font-display text-base font-semibold text-foreground">
                                        Configured Service Areas
                                    </h3>
                                </div>
                                <span className="text-xs text-muted">{areasList.length} area(s)</span>
                            </div>
                            <div className="flex flex-wrap gap-2">
                                {areasList.length > 0 ? (
                                    areasList.map((a) => (
                                        <span
                                            key={a.id || a.area_name}
                                            className="inline-flex items-center gap-1.5 rounded-full border border-border bg-background px-3 py-1 text-xs font-medium text-foreground"
                                        >
                                            <MapPin className="h-3 w-3 text-primary" />
                                            <span>{a.area_name}</span>
                                            {a.radius_km && <span className="text-muted">({a.radius_km} km)</span>}
                                            {a.id && (
                                                <button
                                                    type="button"
                                                    aria-label={`Remove ${a.area_name}`}
                                                    onClick={() => handleRemoveArea(a)}
                                                    className="ml-1 text-muted hover:text-emergency"
                                                >
                                                    <Trash2 className="h-3 w-3" />
                                                </button>
                                            )}
                                        </span>
                                    ))
                                ) : (
                                    <span className="text-xs text-muted">
                                        No specific service-area restrictions configured (bounded by response radius).
                                    </span>
                                )}
                            </div>
                            <form onSubmit={handleAddArea} className="flex flex-col sm:flex-row gap-2">
                                <input
                                    type="text"
                                    value={newAreaName}
                                    onChange={(e) => setNewAreaName(e.target.value)}
                                    placeholder="Add service area or zone (e.g. Andheri West)"
                                    data-testid="ngo-add-area-input"
                                    className="flex-1 rounded-xl border border-border bg-background px-3 py-2 text-xs text-foreground focus:outline-none focus:ring-2 focus:ring-primary/40"
                                />
                                <button
                                    type="submit"
                                    data-testid="ngo-add-area-btn"
                                    className="inline-flex items-center justify-center gap-1.5 rounded-full border border-border bg-card hover:bg-accent px-4 py-2 text-xs font-medium text-foreground"
                                >
                                    <Plus className="h-3.5 w-3.5" /> Add Area
                                </button>
                            </form>
                        </div>
                    )}

                    {/* Operational Availability & Capacity Controls */}
                    {orgId && (
                        <div className="rounded-2xl border border-border bg-card p-5 space-y-4">
                            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                                <div className="flex items-center gap-2">
                                    <Power className="h-4 w-4 text-primary" />
                                    <div>
                                        <h3 className="font-display text-base font-semibold text-foreground">
                                            Operational Availability &amp; Capacity
                                        </h3>
                                        <p className="text-xs text-muted">
                                            Active workload: {routingProfile?.availability?.active_workload_count ?? 0}
                                            {routingProfile?.availability?.capacity_configured
                                                ? ` / ${routingProfile.availability.max_active_cases} max cases`
                                                : " case(s) · no capacity limit set"}
                                        </p>
                                    </div>
                                </div>
                                <div className="flex flex-wrap gap-2">
                                    <button
                                        type="button"
                                        data-testid="ngo-toggle-availability-btn"
                                        onClick={handleToggleOrgAvailability}
                                        className="rounded-full bg-primary hover:bg-primary-hover text-primary-foreground px-4 py-2 text-xs font-medium"
                                    >
                                        {routingProfile?.availability?.is_available !== false
                                            ? "Pause Organization Referrals"
                                            : "Resume Organization Referrals"}
                                    </button>
                                    <button
                                        type="button"
                                        data-testid="ngo-duty-window-btn"
                                        onClick={handleActivateDutyWindow}
                                        className="rounded-full border border-border bg-background hover:bg-accent px-4 py-2 text-xs font-medium text-foreground"
                                    >
                                        {routingProfile?.availability?.active_duty_window
                                            ? "Extend Duty Window (+8h)"
                                            : "Go On Duty (8h)"}
                                    </button>
                                </div>
                            </div>

                            <form onSubmit={handleSaveOperationalSettings} className="grid grid-cols-1 sm:grid-cols-4 gap-3 items-end">
                                <div>
                                    <label className="text-xs font-medium text-secondary block mb-1">Operating hours</label>
                                    <input
                                        type="text"
                                        value={opForm.operatingHours}
                                        onChange={(e) => setOpForm((p) => ({ ...p, operatingHours: e.target.value }))}
                                        placeholder="24x7 or 09:00-21:00"
                                        className="w-full rounded-xl border border-border bg-background px-3 py-2 text-xs text-foreground"
                                    />
                                </div>
                                <div>
                                    <label className="text-xs font-medium text-secondary block mb-1">Max radius</label>
                                    <input
                                        type="text"
                                        value={opForm.maxRadius}
                                        onChange={(e) => setOpForm((p) => ({ ...p, maxRadius: e.target.value }))}
                                        placeholder="e.g. 25 km"
                                        className="w-full rounded-xl border border-border bg-background px-3 py-2 text-xs text-foreground"
                                    />
                                </div>
                                <div>
                                    <label className="text-xs font-medium text-secondary block mb-1">Max active cases</label>
                                    <input
                                        type="number"
                                        min="1"
                                        value={opForm.maxActiveCases}
                                        onChange={(e) => setOpForm((p) => ({ ...p, maxActiveCases: e.target.value }))}
                                        placeholder="Unset"
                                        className="w-full rounded-xl border border-border bg-background px-3 py-2 text-xs text-foreground"
                                    />
                                </div>
                                <button
                                    type="submit"
                                    disabled={submitting}
                                    data-testid="ngo-save-operational-btn"
                                    className="rounded-full border border-border bg-card hover:bg-accent px-4 py-2 text-xs font-medium text-foreground"
                                >
                                    Save Routing Settings
                                </button>
                            </form>
                        </div>
                    )}
                </section>
            )}

            <section>
                <SectionHeader eyebrow="Organization" title="Details" />
                <div className="rounded-2xl border border-border bg-card p-5 space-y-3 text-sm">
                    <div className="flex items-center gap-3">
                        <span className="grid place-items-center h-8 w-8 rounded-lg bg-soft-teal text-primary">
                            <Building2 className="h-4 w-4" />
                        </span>
                        <div>
                            <div className="text-foreground font-medium">Registered name</div>
                            <div className="text-xs text-muted">{displayName}</div>
                        </div>
                    </div>
                    <div className="flex items-center gap-3">
                        <span className="grid place-items-center h-8 w-8 rounded-lg bg-soft-teal text-primary">
                            <Lock className="h-4 w-4" />
                        </span>
                        <div>
                            <div className="text-foreground font-medium">Contact</div>
                            <div className="text-xs text-muted">{displayContact}</div>
                        </div>
                    </div>
                </div>
            </section>

            <section>
                <SectionHeader eyebrow="Members" title="Authorized members" />
                <ul className="rounded-2xl border border-border bg-card divide-y divide-border">
                    {members.length > 0 ? (
                        members.map((m) => (
                            <li key={m.user_id || m.name} className="flex items-center gap-4 p-4">
                                <span className="grid place-items-center h-9 w-9 rounded-full bg-soft-teal text-primary font-medium shrink-0 text-xs">
                                    {(m.name || "M").split(" ").map((s) => s[0]).join("").slice(0, 2)}
                                </span>
                                <div className="flex-1 min-w-0">
                                    <div className="text-sm font-medium text-foreground">{m.name}</div>
                                    <div className="text-xs text-muted">{m.role}</div>
                                </div>
                                <ToneBadge tone={m.active ? "verified" : "pending"}>
                                    {m.active ? "Active" : "Pending"}
                                </ToneBadge>
                            </li>
                        ))
                    ) : (
                        <li className="p-4 text-xs text-muted">No authorized team members loaded.</li>
                    )}
                </ul>
            </section>

            {!online && (
                <section>
                    <SectionHeader eyebrow="Coverage" title="Service areas" />
                    <div className="rounded-2xl border border-border bg-card p-5 flex flex-wrap gap-2">
                        {areasList.map((a) => (
                            <ToneBadge key={a.area_name} tone="info">
                                <MapPin className="h-3 w-3" /> {a.area_name}
                            </ToneBadge>
                        ))}
                    </div>
                </section>
            )}

            <section>
                <SectionHeader eyebrow="Activity" title="Case history" />
                <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
                    <StatCard label="New referrals" value={dashStats.newReferrals} icon={Inbox} tone="primary" />
                    <StatCard label="Active cases" value={dashStats.active} icon={Handshake} tone="info" />
                    <StatCard label="Completed (all time)" value={dashStats.completedAllTime} icon={CheckCircle2} tone="verified" />
                    <StatCard label="Avg response" value={dashStats.avgResponse} icon={Clock3} tone="resolved" />
                </div>
            </section>

            <section>
                <SectionHeader eyebrow="Verification" title="Partner Readiness &amp; Compliance" />
                <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
                    <div className="rounded-2xl border border-border bg-card p-5">
                        <ToneBadge tone={APPROVAL_TONE[orgRecord?.approval_status] || "muted"}>
                            Institutional Status: {orgRecord?.approval_status || "Unverified"}
                        </ToneBadge>
                        <div className="text-xs text-muted mt-3">
                            {orgRecord?.address ? `${orgRecord.address}, ${orgRecord.state_district || ""}` : "Address managed under institutional registration."}
                        </div>
                    </div>
                    <div className="rounded-2xl border border-border bg-card p-5">
                        <ToneBadge tone={servicesList.some((s) => s.approval_status === "APPROVED") ? "verified" : "pending"}>
                            Approved Services: {servicesList.filter((s) => s.approval_status === "APPROVED").length}
                        </ToneBadge>
                        <div className="text-xs text-muted mt-3">
                            Intelligent case routing evaluates approved services, geographic zones, and live capacity.
                        </div>
                    </div>
                    <div className="rounded-2xl border border-border bg-card p-5">
                        <ToneBadge tone={eligibilitySummary.eligible ? "verified" : "pending"}>
                            Routing Checks: {eligibilitySummary.passedCount}/{eligibilitySummary.totalCount}
                        </ToneBadge>
                        <div className="text-xs text-muted mt-3">
                            Derived live from your active organization membership and routing configuration.
                        </div>
                    </div>
                </div>
            </section>

            <section>
                <SectionHeader eyebrow="Team" title="Members on the ground" />
                <div className="rounded-2xl border border-border bg-card p-5 flex items-center gap-4">
                    <span className="grid place-items-center h-10 w-10 rounded-xl bg-soft-teal text-primary">
                        <Users className="h-5 w-5" />
                    </span>
                    <div className="flex-1">
                        <div className="text-sm font-medium text-foreground">{members.length} authorized members</div>
                        <div className="text-xs text-muted mt-0.5">Coverage across {areasList.length} service areas</div>
                    </div>
                    <ToneBadge tone="verified">Verified team</ToneBadge>
                </div>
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
                                <Link to={s.to} key={s.id} data-testid={`ngo-link-${s.id}`} className="block group hover:bg-accent/50 transition-colors">{Row}</Link>
                            );
                        }
                        return (
                            <button
                                type="button"
                                key={s.id}
                                onClick={() => setActiveModal(s.modal)}
                                data-testid={`ngo-link-${s.id}`}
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
                            End your active Organization session and return to the sign in page.
                        </div>
                    </div>
                    <button
                        type="button"
                        data-testid="ngo-logout-btn"
                        onClick={async () => {
                            await logoutSession();
                            clearOnboarding();
                            setProfile(null);
                            toast.success("Logged out successfully.");
                            navigate("/login", { replace: true });
                        }}
                        className="inline-flex items-center justify-center gap-2 rounded-full border border-emergency/30 bg-emergency/10 hover:bg-emergency/20 text-emergency px-5 py-2 text-xs font-semibold transition-colors"
                    >
                        <LogOut className="h-3.5 w-3.5" /> Log Out
                    </button>
                </div>
            </section>

            {/* MODALS */}
            {activeModal === "privacy" && (
                <ModalPortal><div className="fixed inset-0 z-[1000] bg-background/80 backdrop-blur-sm flex items-center justify-center p-4">
                    <div className="bg-card border border-border rounded-2xl w-full max-w-lg p-6 shadow-xl space-y-5 animate-in fade-in zoom-in-95 duration-200">
                        <div className="flex items-center justify-between">
                            <div className="flex items-center gap-3">
                                <span className="grid place-items-center h-10 w-10 rounded-xl bg-soft-teal text-primary">
                                    <Lock className="h-5 w-5" />
                                </span>
                                <div>
                                    <h3 className="font-display text-lg font-semibold text-foreground">
                                        NGO Data Confidentiality Policy
                                    </h3>
                                    <p className="text-xs text-muted">
                                        Authorized partner privacy &amp; case protection
                                    </p>
                                </div>
                            </div>
                            <button
                                type="button"
                                onClick={() => setActiveModal(null)}
                                className="grid place-items-center h-8 w-8 rounded-full hover:bg-accent text-muted"
                            >
                                <X className="h-4 w-4" />
                            </button>
                        </div>
                        <div className="space-y-3 text-xs text-secondary leading-relaxed">
                            <div className="rounded-xl border border-border bg-background p-4 flex items-start gap-3">
                                <EyeOff className="h-5 w-5 text-primary shrink-0 mt-0.5" />
                                <div>
                                    <div className="font-medium text-foreground text-sm">
                                        Partner Data Protection
                                    </div>
                                    <p className="mt-1">
                                        As a verified NGO partner, case files and shelter handoffs are stored with strict role-scoped access control. Uninvolved third parties never access sensitive child records.
                                    </p>
                                </div>
                            </div>
                        </div>
                        <div className="pt-2 flex justify-end">
                            <button
                                type="button"
                                onClick={() => setActiveModal(null)}
                                className="rounded-full bg-primary text-primary-foreground px-5 py-2 text-xs font-medium"
                            >
                                Done
                            </button>
                        </div>
                    </div>
                </div></ModalPortal>
            )}

            {activeModal === "safety" && (
                <ModalPortal><div className="fixed inset-0 z-[1000] bg-background/80 backdrop-blur-sm flex items-center justify-center p-4">
                    <div className="bg-card border border-border rounded-2xl w-full max-w-lg p-6 shadow-xl space-y-5 animate-in fade-in zoom-in-95 duration-200">
                        <div className="flex items-center justify-between">
                            <div className="flex items-center gap-3">
                                <span className="grid place-items-center h-10 w-10 rounded-xl bg-soft-teal text-primary">
                                    <BookOpen className="h-5 w-5" />
                                </span>
                                <div>
                                    <h3 className="font-display text-lg font-semibold text-foreground">
                                        Safeguarding Guidelines
                                    </h3>
                                    <p className="text-xs text-muted">
                                        Handoff protocol &amp; legal compliance
                                    </p>
                                </div>
                            </div>
                            <button
                                type="button"
                                onClick={() => setActiveModal(null)}
                                className="grid place-items-center h-8 w-8 rounded-full hover:bg-accent text-muted"
                            >
                                <X className="h-4 w-4" />
                            </button>
                        </div>
                        <div className="space-y-3 text-xs text-secondary leading-relaxed">
                            <div className="rounded-xl border border-border bg-background p-4 space-y-2">
                                <div className="font-semibold text-foreground text-sm">
                                    NGO Handoff Protocol
                                </div>
                                <p>1. Verify child safety upon arrival with Level 1/2 responders.</p>
                                <p>2. Complete statutory medical assessment within 2 hours of intake.</p>
                                <p>3. Notify district child welfare committee (CWC) for legal shelter placement.</p>
                            </div>
                        </div>
                        <div className="pt-2 flex justify-end">
                            <button
                                type="button"
                                onClick={() => setActiveModal(null)}
                                className="rounded-full bg-primary text-primary-foreground px-5 py-2 text-xs font-medium"
                            >
                                Understood
                            </button>
                        </div>
                    </div>
                </div></ModalPortal>
            )}

            {activeModal === "settings" && (
                <ModalPortal><div className="fixed inset-0 z-[1000] bg-background/80 backdrop-blur-sm flex items-center justify-center p-4">
                    <div className="bg-card border border-border rounded-2xl w-full max-w-lg p-6 shadow-xl space-y-5 animate-in fade-in zoom-in-95 duration-200">
                        <div className="flex items-center justify-between">
                            <div className="flex items-center gap-3">
                                <span className="grid place-items-center h-10 w-10 rounded-xl bg-soft-teal text-primary">
                                    <SlidersHorizontal className="h-5 w-5" />
                                </span>
                                <div>
                                    <h3 className="font-display text-lg font-semibold text-foreground">
                                        Organization Routing Settings
                                    </h3>
                                    <p className="text-xs text-muted">
                                        Operating hours, response radius &amp; active workload cap
                                    </p>
                                </div>
                            </div>
                            <button
                                type="button"
                                onClick={() => setActiveModal(null)}
                                className="grid place-items-center h-8 w-8 rounded-full hover:bg-accent text-muted"
                            >
                                <X className="h-4 w-4" />
                            </button>
                        </div>
                        <form onSubmit={handleSaveOperationalSettings} className="space-y-4">
                            <div>
                                <label className="text-xs font-medium text-secondary block mb-1">
                                    Operating Hours (24x7 or HH:MM-HH:MM IST)
                                </label>
                                <input
                                    type="text"
                                    value={opForm.operatingHours}
                                    onChange={(e) => setOpForm((p) => ({ ...p, operatingHours: e.target.value }))}
                                    className="w-full rounded-xl border border-border bg-background px-3 py-2 text-sm text-foreground"
                                />
                            </div>
                            <div>
                                <label className="text-xs font-medium text-secondary block mb-1">
                                    Maximum Response Radius
                                </label>
                                <input
                                    type="text"
                                    value={opForm.maxRadius}
                                    onChange={(e) => setOpForm((p) => ({ ...p, maxRadius: e.target.value }))}
                                    placeholder="e.g. 25 km"
                                    className="w-full rounded-xl border border-border bg-background px-3 py-2 text-sm text-foreground"
                                />
                            </div>
                            <div>
                                <label className="text-xs font-medium text-secondary block mb-1">
                                    Maximum Active Cases (leave blank if unconfigured)
                                </label>
                                <input
                                    type="number"
                                    min="1"
                                    value={opForm.maxActiveCases}
                                    onChange={(e) => setOpForm((p) => ({ ...p, maxActiveCases: e.target.value }))}
                                    className="w-full rounded-xl border border-border bg-background px-3 py-2 text-sm text-foreground"
                                />
                            </div>
                            <div className="pt-2 flex justify-end gap-2">
                                <button
                                    type="button"
                                    onClick={() => setActiveModal(null)}
                                    className="rounded-full border border-border bg-card hover:bg-accent px-4 py-2 text-xs font-medium text-foreground"
                                >
                                    Cancel
                                </button>
                                <button
                                    type="submit"
                                    disabled={submitting}
                                    className="rounded-full bg-primary text-primary-foreground px-5 py-2 text-xs font-medium"
                                >
                                    Save Preferences
                                </button>
                            </div>
                        </form>
                    </div>
                </div></ModalPortal>
            )}
        </div>
    );
}
