import ModalPortal from "@/components/ModalPortal";
import React, { useCallback, useEffect, useMemo, useState } from "react";
import { useNavigate } from "react-router-dom";
import { toast } from "sonner";
import {
    ArrowLeft,
    UserPlus,
    Stethoscope,
    Power,
    X,
    Users,
    ShieldCheck,
    Mail,
    CheckCircle2,
    XCircle,
    Search,
    Copy,
    Eye,
    AlertTriangle,
    RefreshCw,
    Loader2,
    Ban,
} from "lucide-react";
import { PageHeader, SectionHeader } from "@/components/SectionHeader";
import { ToneBadge } from "@/components/StatusBadge";
import PrototypeDigiLockerBanner from "@/components/PrototypeDigiLockerBanner";
import {
    getAccessToken,
    getOrganizationsMine,
    getOrgInvitations,
    getOrgProfessionals,
    inviteOrgProfessional,
    revokeOrgInvitation,
    updateOrgProfessional,
} from "@/lib/api";
import {
    filterTeamMembers,
    getAuthorizationStatusMeta,
    getIdentityStatusMeta,
    getInvitationStatusMeta,
    normalizeProfessionalRecord,
    PROFESSIONAL_ROLE_OPTIONS,
    validateInviteForm,
} from "@/lib/l3Management";
import { useRole } from "@/lib/role";
import { cn } from "@/lib/utils";

export default function NGOProfessionals() {
    const navigate = useNavigate();
    const { profile, authStatus } = useRole();
    const online = Boolean(getAccessToken());

    const [loading, setLoading] = useState(online);
    const [loadError, setLoadError] = useState("");
    const [org, setOrg] = useState(online ? null : { id: "offline-demo", name: "Offline Demo Organization" });
    const [members, setMembers] = useState([]);
    const [invitations, setInvitations] = useState([]);

    const [searchQuery, setSearchQuery] = useState("");
    const [statusFilter, setStatusFilter] = useState("all");

    const [showInviteForm, setShowInviteForm] = useState(false);
    const [inviteDraft, setInviteDraft] = useState({
        fullName: "",
        email: "",
        memberTitle: PROFESSIONAL_ROLE_OPTIONS[0],
        specialization: "",
        credentialsSummary: "",
    });
    const [submittingInvite, setSubmittingInvite] = useState(false);
    const [createdInviteResult, setCreatedInviteResult] = useState(null);

    const [detailMember, setDetailMember] = useState(null);
    const [confirmAction, setConfirmAction] = useState(null);
    const [actionReason, setActionReason] = useState("");
    const [actionSubmitting, setActionSubmitting] = useState(false);

    const loadTeam = useCallback(async () => {
        if (!online) return;
        setLoading(true);
        setLoadError("");
        try {
            const orgs = await getOrganizationsMine();
            const firstOrg = Array.isArray(orgs) && orgs.length > 0 ? orgs[0] : null;
            if (!firstOrg) {
                setOrg(null);
                setMembers([]);
                setInvitations([]);
                setLoadError("No verified Partner NGO organization was found for your account.");
                return;
            }
            const resolvedId = firstOrg.id || firstOrg.organization_id;
            setOrg({ id: resolvedId, name: firstOrg.name || "Partner NGO", approval_status: firstOrg.approval_status });

            const [profRows, inviteRows] = await Promise.all([
                getOrgProfessionals(resolvedId, { includeAll: true }),
                getOrgInvitations(resolvedId),
            ]);
            setMembers(
                (Array.isArray(profRows) ? profRows : [])
                    .map(normalizeProfessionalRecord)
                    .filter(Boolean),
            );
            setInvitations(Array.isArray(inviteRows) ? inviteRows : []);
        } catch (err) {
            setLoadError(err?.message || "Unable to load organization team and invitations.");
        } finally {
            setLoading(false);
        }
    }, [online]);

    useEffect(() => {
        setOrg(online ? null : { id: "offline-demo", name: "Offline Demo Organization" });
        setMembers([]);
        setInvitations([]);
        if (online && authStatus === "loading") return;
        loadTeam();
    }, [online, authStatus, profile?.id, loadTeam]);

    const handleCreateInvite = async (e) => {
        e.preventDefault();
        if (!online || !org?.id) {
            toast.error("Sign in with an approved Partner NGO account to issue invitations.");
            return;
        }
        const validation = validateInviteForm({
            fullName: inviteDraft.fullName,
            email: inviteDraft.email,
            memberTitle: inviteDraft.memberTitle,
        });
        if (!validation.valid) {
            toast.error(validation.error);
            return;
        }
        setSubmittingInvite(true);
        try {
            const res = await inviteOrgProfessional(org.id, {
                ...validation.normalized,
                ...(inviteDraft.specialization.trim()
                    ? { specialization: inviteDraft.specialization.trim() }
                    : {}),
                ...(inviteDraft.credentialsSummary.trim()
                    ? { credentials_summary: inviteDraft.credentialsSummary.trim() }
                    : {}),
            });
            setCreatedInviteResult(res);
            setInviteDraft({
                fullName: "",
                email: "",
                memberTitle: PROFESSIONAL_ROLE_OPTIONS[0],
                specialization: "",
                credentialsSummary: "",
            });
            setShowInviteForm(false);
            toast.success("Secure Level 3 invitation created.");
            await loadTeam();
        } catch (err) {
            toast.error(err?.message || "Failed to create professional invitation.");
        } finally {
            setSubmittingInvite(false);
        }
    };

    const executeConfirmedAction = async () => {
        if (!confirmAction || !org?.id) return;
        setActionSubmitting(true);
        try {
            if (confirmAction.type === "revoke_invitation") {
                await revokeOrgInvitation(org.id, confirmAction.invitation.id, actionReason.trim() || undefined);
                toast.success("Pending invitation revoked.");
            } else {
                const payload = {
                    decision: confirmAction.decision,
                    ...(confirmAction.decision === "SET_ACTIVE" ? { is_active: confirmAction.nextActive } : {}),
                    ...(actionReason.trim() ? { reason: actionReason.trim() } : {}),
                };
                await updateOrgProfessional(org.id, confirmAction.member.user_id, payload);
                const msgMap = {
                    AUTHORIZE: `${confirmAction.member.name} is now NGO-authorized as Level 3.`,
                    REJECT: `Application from ${confirmAction.member.name} was rejected.`,
                    REVOKE: `Authorization revoked for ${confirmAction.member.name}. Active L3 assignments revoked.`,
                    SET_ACTIVE: `${confirmAction.member.name} marked ${confirmAction.nextActive ? "active" : "inactive"}.`,
                };
                toast.success(msgMap[confirmAction.decision] || "Member updated.");
            }
            setConfirmAction(null);
            setActionReason("");
            setDetailMember(null);
            await loadTeam();
        } catch (err) {
            toast.error(err?.message || "Action failed.");
        } finally {
            setActionSubmitting(false);
        }
    };

    const filteredMembers = useMemo(
        () => filterTeamMembers(members, { query: searchQuery, filter: statusFilter }),
        [members, searchQuery, statusFilter],
    );

    const pendingInvites = useMemo(
        () => invitations.filter((i) => i.status === "PENDING"),
        [invitations],
    );

    const stats = useMemo(() => {
        const l3AuthorizedActive = members.filter(
            (m) => m.authorization_status === "APPROVED" && m.is_active && m.is_l3_authorized,
        ).length;
        const pendingAuth = members.filter((m) => m.authorization_status === "PENDING_AUTHORIZATION").length;
        const inactiveOrRevoked = members.filter(
            (m) => m.authorization_status === "REVOKED" || m.authorization_status === "REJECTED" || !m.is_active,
        ).length;
        return {
            l3AuthorizedActive,
            pendingAuth,
            pendingInvites: pendingInvites.length,
            inactiveOrRevoked,
        };
    }, [members, pendingInvites.length]);

    const copyLink = async (path) => {
        const fullUrl = `${window.location.origin}${path}`;
        try {
            await navigator.clipboard.writeText(fullUrl);
            toast.success("One-time invitation link copied to clipboard.");
        } catch {
            toast.error("Could not copy automatically. Select and copy the link manually.");
        }
    };

    return (
        <div className="max-w-5xl mx-auto px-4 sm:px-6 lg:px-10 py-6 lg:py-10 space-y-8">
            <div className="flex flex-wrap items-center justify-between gap-3">
                <button
                    type="button"
                    onClick={() => navigate("/ngo/profile")}
                    className="inline-flex items-center gap-2 text-sm text-secondary hover:text-foreground transition-colors"
                >
                    <ArrowLeft className="h-4 w-4" /> Back to Organization Profile
                </button>
                {online && (
                    <button
                        type="button"
                        onClick={loadTeam}
                        disabled={loading}
                        className="inline-flex items-center gap-1.5 rounded-full border border-border bg-card hover:bg-accent px-3.5 py-1.5 text-xs font-medium"
                    >
                        <RefreshCw className={cn("h-3.5 w-3.5", loading && "animate-spin")} /> Refresh
                    </button>
                )}
            </div>

            <PageHeader
                eyebrow={org?.name || "Partner NGO"}
                title="Level 3 Team & Authorization"
                description="Register/invite Level 3 professionals, review onboarding requests, authorize or revoke access, and monitor active case workload."
            />

            <PrototypeDigiLockerBanner text="Identity verification vs NGO authorization: DigiLocker identity checks remain simulated in this prototype. Only explicit Partner NGO authorization activates Level 3 access and case eligibility." />

            {!online && (
                <div className="rounded-2xl border border-amber-500/30 bg-amber-500/10 p-4 text-xs text-amber-800 dark:text-amber-200">
                    You are not signed in. Sign in with a Partner NGO account to register, invite, or authorize Level 3 professionals.
                </div>
            )}

            {loadError && (
                <div
                    data-testid="ngo-professionals-error"
                    className="rounded-2xl border border-emergency/30 bg-emergency/10 p-4 flex items-center justify-between gap-3 text-sm text-emergency"
                >
                    <span>{loadError}</span>
                    <button
                        type="button"
                        onClick={loadTeam}
                        className="rounded-full border border-emergency/40 px-3 py-1 text-xs font-semibold"
                    >
                        Retry
                    </button>
                </div>
            )}

            {/* Team Overview Stats */}
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-4">
                <div className="rounded-2xl border border-border bg-card p-4 text-center">
                    <div className="text-2xl font-display font-semibold text-verified">{stats.l3AuthorizedActive}</div>
                    <div className="text-xs text-muted mt-1">Authorized &amp; Active L3</div>
                </div>
                <div className="rounded-2xl border border-border bg-card p-4 text-center">
                    <div className="text-2xl font-display font-semibold text-pending">{stats.pendingAuth}</div>
                    <div className="text-xs text-muted mt-1">Pending NGO Auth</div>
                </div>
                <div className="rounded-2xl border border-border bg-card p-4 text-center">
                    <div className="text-2xl font-display font-semibold text-primary">{stats.pendingInvites}</div>
                    <div className="text-xs text-muted mt-1">Pending Invitations</div>
                </div>
                <div className="rounded-2xl border border-border bg-card p-4 text-center">
                    <div className="text-2xl font-display font-semibold text-foreground">{stats.inactiveOrRevoked}</div>
                    <div className="text-xs text-muted mt-1">Inactive / Revoked</div>
                </div>
            </div>

            {/* One-time Invite Link Banner */}
            {createdInviteResult && (
                <div
                    data-testid="ngo-invite-created-banner"
                    className="rounded-2xl border border-verified/35 bg-verified/10 p-5 space-y-3"
                >
                    <div className="flex items-start justify-between gap-3">
                        <div className="flex items-start gap-2.5">
                            <CheckCircle2 className="h-5 w-5 text-verified shrink-0 mt-0.5" />
                            <div>
                                <div className="text-sm font-semibold text-foreground">
                                    Invitation generated for {createdInviteResult.invitation?.invited_name}
                                </div>
                                <p className="text-xs text-secondary mt-0.5">
                                    Delivery status: <strong>{createdInviteResult.delivery_status}</strong> —{" "}
                                    {createdInviteResult.delivery_notice}
                                </p>
                            </div>
                        </div>
                        <button
                            type="button"
                            onClick={() => setCreatedInviteResult(null)}
                            className="text-muted hover:text-foreground"
                        >
                            <X className="h-4 w-4" />
                        </button>
                    </div>
                    <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2 rounded-xl border border-border bg-background p-3">
                        <code className="flex-1 text-xs break-all text-foreground" data-testid="ngo-generated-invite-path">
                            {`${window.location.origin}${createdInviteResult.invite_path}`}
                        </code>
                        <button
                            type="button"
                            onClick={() => copyLink(createdInviteResult.invite_path)}
                            className="inline-flex items-center justify-center gap-1.5 rounded-full bg-primary text-primary-foreground px-4 py-1.5 text-xs font-semibold shrink-0"
                        >
                            <Copy className="h-3.5 w-3.5" /> Copy Link
                        </button>
                    </div>
                </div>
            )}

            {/* Pending Authorization Requests (Action Required) */}
            {members.some((m) => m.authorization_status === "PENDING_AUTHORIZATION") && (
                <section className="space-y-3" data-testid="ngo-pending-authorizations">
                    <SectionHeader
                        eyebrow="Action required"
                        title="Pending Authorization Requests"
                    />
                    <div className="space-y-3">
                        {members
                            .filter((m) => m.authorization_status === "PENDING_AUTHORIZATION")
                            .map((m) => {
                                const idMeta = getIdentityStatusMeta(m.identity_verification_status);
                                return (
                                    <div
                                        key={m.user_id}
                                        data-testid={`ngo-auth-request-${m.user_id}`}
                                        className="rounded-2xl border border-pending/40 bg-card p-5 flex flex-col sm:flex-row sm:items-center justify-between gap-4"
                                    >
                                        <div className="space-y-1">
                                            <div className="flex flex-wrap items-center gap-2">
                                                <span className="font-semibold text-foreground">{m.name}</span>
                                                <ToneBadge tone="pending">Pending NGO Authorization</ToneBadge>
                                                <ToneBadge tone={idMeta.tone}>{idMeta.label}</ToneBadge>
                                            </div>
                                            <div className="text-xs text-secondary">
                                                {m.role} · {m.email}
                                                {m.specialization ? ` · Specialization: ${m.specialization}` : ""}
                                            </div>
                                            {m.credentials_summary && (
                                                <p className="text-xs text-muted mt-1">{m.credentials_summary}</p>
                                            )}
                                        </div>
                                        <div className="flex flex-wrap items-center gap-2">
                                            <button
                                                type="button"
                                                onClick={() =>
                                                    setConfirmAction({
                                                        type: "member_decision",
                                                        decision: "AUTHORIZE",
                                                        member: m,
                                                        title: `Authorize ${m.name} as Level 3?`,
                                                        description: `This activates the pcrn_l3 role under ${org?.name} and makes them eligible for case assignments.`,
                                                        requireReason: false,
                                                    })
                                                }
                                                data-testid={`ngo-authorize-${m.user_id}`}
                                                className="inline-flex items-center gap-1.5 rounded-full bg-verified text-white px-4 py-1.5 text-xs font-semibold"
                                            >
                                                <CheckCircle2 className="h-3.5 w-3.5" /> Authorize L3
                                            </button>
                                            <button
                                                type="button"
                                                onClick={() =>
                                                    setConfirmAction({
                                                        type: "member_decision",
                                                        decision: "REJECT",
                                                        member: m,
                                                        title: `Reject application for ${m.name}?`,
                                                        description: "The user will not receive Level 3 access.",
                                                        requireReason: false,
                                                    })
                                                }
                                                data-testid={`ngo-reject-${m.user_id}`}
                                                className="inline-flex items-center gap-1.5 rounded-full border border-emergency/30 bg-emergency/10 text-emergency px-4 py-1.5 text-xs font-semibold"
                                            >
                                                <XCircle className="h-3.5 w-3.5" /> Reject
                                            </button>
                                        </div>
                                    </div>
                                );
                            })}
                    </div>
                </section>
            )}

            {/* Invite & Team Directory */}
            <section className="space-y-4">
                <SectionHeader
                    eyebrow="Directory"
                    title="Professionals & Team Members"
                    action={
                        online && org?.id && (
                            <button
                                type="button"
                                onClick={() => setShowInviteForm((prev) => !prev)}
                                data-testid="ngo-add-professional-btn"
                                className="inline-flex items-center gap-1.5 rounded-full bg-primary hover:bg-primary-hover text-primary-foreground px-4 py-1.5 text-xs font-semibold transition-colors"
                            >
                                <UserPlus className="h-3.5 w-3.5" /> Register / Invite L3
                            </button>
                        )
                    }
                />

                {showInviteForm && (
                    <form
                        onSubmit={handleCreateInvite}
                        data-testid="ngo-add-professional-form"
                        className="rounded-2xl border border-primary/25 bg-card p-5 space-y-4 shadow-sm"
                    >
                        <div className="flex items-center justify-between">
                            <div>
                                <div className="text-sm font-semibold text-foreground">
                                    Register / Invite Level 3 Professional
                                </div>
                                <div className="text-xs text-muted mt-0.5">
                                    Issues a cryptographic one-time invitation link bound to the intended email. Access
                                    activates only after acceptance and explicit Partner NGO authorization.
                                </div>
                            </div>
                            <button
                                type="button"
                                onClick={() => setShowInviteForm(false)}
                                aria-label="Close"
                                className="grid place-items-center h-7 w-7 rounded-full hover:bg-accent text-muted"
                            >
                                <X className="h-4 w-4" />
                            </button>
                        </div>

                        <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                            <label className="block text-xs">
                                <span className="uppercase tracking-wider text-muted font-semibold">Full Name *</span>
                                <input
                                    type="text"
                                    value={inviteDraft.fullName}
                                    onChange={(e) => setInviteDraft({ ...inviteDraft, fullName: e.target.value })}
                                    required
                                    data-testid="ngo-new-name"
                                    placeholder="e.g., Dr. Priya Kumar"
                                    className="mt-1 w-full rounded-lg border border-border bg-background px-3 py-2 text-sm"
                                />
                            </label>
                            <label className="block text-xs">
                                <span className="uppercase tracking-wider text-muted font-semibold">Email Address *</span>
                                <input
                                    type="email"
                                    value={inviteDraft.email}
                                    onChange={(e) => setInviteDraft({ ...inviteDraft, email: e.target.value })}
                                    required
                                    data-testid="ngo-new-email"
                                    placeholder="priya@example.org"
                                    className="mt-1 w-full rounded-lg border border-border bg-background px-3 py-2 text-sm"
                                />
                            </label>
                            <label className="block text-xs">
                                <span className="uppercase tracking-wider text-muted font-semibold">Role Title *</span>
                                <select
                                    value={inviteDraft.memberTitle}
                                    onChange={(e) => setInviteDraft({ ...inviteDraft, memberTitle: e.target.value })}
                                    data-testid="ngo-new-role"
                                    className="mt-1 w-full rounded-lg border border-border bg-background px-3 py-2 text-sm"
                                >
                                    {PROFESSIONAL_ROLE_OPTIONS.map((r) => (
                                        <option key={r} value={r}>
                                            {r}
                                        </option>
                                    ))}
                                </select>
                            </label>
                        </div>

                        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                            <label className="block text-xs">
                                <span className="uppercase tracking-wider text-muted font-semibold">
                                    Specialization (Optional)
                                </span>
                                <input
                                    type="text"
                                    value={inviteDraft.specialization}
                                    onChange={(e) =>
                                        setInviteDraft({ ...inviteDraft, specialization: e.target.value })
                                    }
                                    placeholder="e.g., Trauma Counseling, Juvenile Justice"
                                    className="mt-1 w-full rounded-lg border border-border bg-background px-3 py-2 text-sm"
                                />
                            </label>
                            <label className="block text-xs">
                                <span className="uppercase tracking-wider text-muted font-semibold">
                                    Credentials Note (Optional)
                                </span>
                                <input
                                    type="text"
                                    value={inviteDraft.credentialsSummary}
                                    onChange={(e) =>
                                        setInviteDraft({ ...inviteDraft, credentialsSummary: e.target.value })
                                    }
                                    placeholder="e.g., License / registration summary"
                                    className="mt-1 w-full rounded-lg border border-border bg-background px-3 py-2 text-sm"
                                />
                            </label>
                        </div>

                        <div className="flex justify-end gap-2">
                            <button
                                type="button"
                                onClick={() => setShowInviteForm(false)}
                                className="rounded-full border border-border bg-card hover:bg-accent px-4 py-1.5 text-xs font-medium"
                            >
                                Cancel
                            </button>
                            <button
                                type="submit"
                                disabled={submittingInvite}
                                data-testid="ngo-new-submit"
                                className="inline-flex items-center gap-1.5 rounded-full bg-primary hover:bg-primary-hover text-primary-foreground px-5 py-1.5 text-xs font-semibold disabled:opacity-60"
                            >
                                {submittingInvite ? (
                                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                                ) : (
                                    <UserPlus className="h-3.5 w-3.5" />
                                )}
                                Create Secure Invitation
                            </button>
                        </div>
                    </form>
                )}

                {/* Search & Filters */}
                <div className="flex flex-col sm:flex-row gap-3">
                    <div className="relative flex-1">
                        <Search className="h-4 w-4 text-muted absolute left-3 top-1/2 -translate-y-1/2" />
                        <input
                            type="search"
                            value={searchQuery}
                            onChange={(e) => setSearchQuery(e.target.value)}
                            placeholder="Search by name, email, role, or specialization…"
                            data-testid="ngo-team-search"
                            className="w-full rounded-xl border border-border bg-card pl-9 pr-3 py-2 text-sm"
                        />
                    </div>
                    <div className="flex flex-wrap gap-1.5">
                        {[
                            { key: "all", label: "All" },
                            { key: "authorized", label: "Authorized" },
                            { key: "pending_auth", label: "Pending Auth" },
                            { key: "inactive_revoked", label: "Inactive / Revoked" },
                        ].map((tab) => (
                            <button
                                key={tab.key}
                                type="button"
                                onClick={() => setStatusFilter(tab.key)}
                                data-testid={`ngo-filter-${tab.key}`}
                                className={cn(
                                    "rounded-full border px-3 py-1.5 text-xs font-medium transition-colors",
                                    statusFilter === tab.key
                                        ? "border-primary bg-primary text-primary-foreground"
                                        : "border-border bg-card text-secondary hover:bg-accent",
                                )}
                            >
                                {tab.label}
                            </button>
                        ))}
                    </div>
                </div>

                {loading ? (
                    <div className="rounded-2xl border border-border bg-card p-8 flex items-center justify-center gap-2 text-sm text-secondary">
                        <Loader2 className="h-4 w-4 animate-spin text-primary" /> Loading team members…
                    </div>
                ) : (
                    <ul className="rounded-2xl border border-border bg-card divide-y divide-border">
                        {filteredMembers.map((m) => {
                            const authMeta = getAuthorizationStatusMeta(m.authorization_status);
                            const idMeta = getIdentityStatusMeta(m.identity_verification_status);
                            const canToggleActive =
                                m.authorization_status === "APPROVED" && m.member_role === "pcrn_l3";
                            const canRevoke =
                                m.authorization_status === "APPROVED" && m.member_role !== "ngo_admin";

                            return (
                                <li
                                    key={m.user_id}
                                    data-testid={`ngo-team-${m.user_id}`}
                                    className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 p-4"
                                >
                                    <div className="flex items-start gap-3 min-w-0">
                                        <span
                                            className={cn(
                                                "grid place-items-center h-10 w-10 rounded-full font-semibold shrink-0 text-xs border",
                                                m.is_l3_authorized
                                                    ? "bg-soft-teal text-primary border-primary/25"
                                                    : "bg-accent text-muted border-border",
                                            )}
                                        >
                                            {m.initials}
                                        </span>
                                        <div className="min-w-0 space-y-1">
                                            <div className="flex items-center gap-2 flex-wrap">
                                                <span className="text-sm font-semibold text-foreground">{m.name}</span>
                                                <span className="inline-flex items-center gap-1 text-[11px] rounded-full border border-border bg-background px-2 py-0.5 text-secondary">
                                                    <Stethoscope className="h-3 w-3 text-primary" />
                                                    {m.member_role === "pcrn_l3" ? "L3 Professional" : m.member_role}
                                                </span>
                                                {m.active_cases_count > 0 && (
                                                    <ToneBadge tone="info">
                                                        {m.active_cases_count} active case{m.active_cases_count === 1 ? "" : "s"}
                                                    </ToneBadge>
                                                )}
                                            </div>
                                            <div className="text-xs text-muted flex flex-wrap items-center gap-2">
                                                <span>{m.role}</span>
                                                {m.specialization && (
                                                    <>
                                                        <span>·</span>
                                                        <span>{m.specialization}</span>
                                                    </>
                                                )}
                                                {m.email && (
                                                    <>
                                                        <span>·</span>
                                                        <span className="inline-flex items-center gap-1 text-secondary">
                                                            <Mail className="h-3 w-3" /> {m.email}
                                                        </span>
                                                    </>
                                                )}
                                            </div>
                                        </div>
                                    </div>

                                    <div className="flex flex-wrap items-center gap-2 sm:justify-end">
                                        <ToneBadge tone={authMeta.tone}>{authMeta.label}</ToneBadge>
                                        <ToneBadge tone={idMeta.tone}>{idMeta.label}</ToneBadge>
                                        {m.authorization_status === "APPROVED" && (
                                            <ToneBadge tone={m.is_active ? "info" : "muted"}>
                                                {m.is_active ? "Active Duty" : "Paused"}
                                            </ToneBadge>
                                        )}

                                        <button
                                            type="button"
                                            onClick={() => setDetailMember(m)}
                                            className="inline-flex items-center gap-1 rounded-full border border-border bg-background hover:bg-accent px-2.5 py-1 text-[11px] font-medium"
                                        >
                                            <Eye className="h-3 w-3" /> Details
                                        </button>

                                        {canToggleActive && (
                                            <button
                                                type="button"
                                                onClick={() =>
                                                    setConfirmAction({
                                                        type: "member_decision",
                                                        decision: "SET_ACTIVE",
                                                        nextActive: !m.is_active,
                                                        member: m,
                                                        title: `${m.is_active ? "Pause" : "Activate"} ${m.name}?`,
                                                        description: m.is_active
                                                            ? "Paused professionals cannot be assigned new cases until reactivated."
                                                            : "Activated professionals become eligible for case assignment.",
                                                        requireReason: false,
                                                    })
                                                }
                                                data-testid={`ngo-toggle-${m.user_id}`}
                                                className="inline-flex items-center gap-1 rounded-full border border-border bg-background hover:bg-accent px-2.5 py-1 text-[11px] font-medium text-secondary"
                                            >
                                                <Power className="h-3 w-3" /> {m.is_active ? "Deactivate" : "Reactivate"}
                                            </button>
                                        )}

                                        {canRevoke && (
                                            <button
                                                type="button"
                                                onClick={() =>
                                                    setConfirmAction({
                                                        type: "member_decision",
                                                        decision: "REVOKE",
                                                        member: m,
                                                        title: `Revoke Level 3 authorization for ${m.name}?`,
                                                        description:
                                                            "Immediately revokes Level 3 authorization and removes access to active NGO case assignments.",
                                                        requireReason: true,
                                                    })
                                                }
                                                data-testid={`ngo-revoke-${m.user_id}`}
                                                className="inline-flex items-center gap-1 rounded-full border border-emergency/25 bg-emergency/10 hover:bg-emergency/15 px-2.5 py-1 text-[11px] font-medium text-emergency"
                                            >
                                                <Ban className="h-3 w-3" /> Revoke
                                            </button>
                                        )}

                                        {["REVOKED", "REJECTED"].includes(m.authorization_status) && (
                                            <button
                                                type="button"
                                                onClick={() =>
                                                    setConfirmAction({
                                                        type: "member_decision",
                                                        decision: "AUTHORIZE",
                                                        member: m,
                                                        title: `Re-authorize ${m.name} as Level 3?`,
                                                        description: `Restores Level 3 authorization under ${org?.name}.`,
                                                        requireReason: false,
                                                    })
                                                }
                                                className="inline-flex items-center gap-1 rounded-full bg-verified text-white px-3 py-1 text-[11px] font-semibold"
                                            >
                                                <ShieldCheck className="h-3 w-3" /> Re-authorize
                                            </button>
                                        )}
                                    </div>
                                </li>
                            );
                        })}

                        {filteredMembers.length === 0 && (
                            <li className="flex flex-col items-center justify-center gap-3 p-10 text-center">
                                <span className="grid place-items-center h-12 w-12 rounded-full bg-accent text-muted">
                                    <Users className="h-5 w-5" />
                                </span>
                                <div className="text-sm font-medium text-foreground">No matching team members</div>
                                <div className="text-xs text-muted">
                                    Invite a Level 3 professional or clear your filter to see all members.
                                </div>
                            </li>
                        )}
                    </ul>
                )}
            </section>

            {/* Invitations Log */}
            <section className="space-y-4">
                <SectionHeader
                    eyebrow="Invitation Lifecycle"
                    title={`Invitations (${invitations.length})`}
                />
                {invitations.length === 0 ? (
                    <div className="rounded-2xl border border-border bg-card p-6 text-center text-xs text-muted">
                        No Level 3 invitations issued yet for {org?.name || "this organization"}.
                    </div>
                ) : (
                    <ul className="rounded-2xl border border-border bg-card divide-y divide-border">
                        {invitations.map((inv) => {
                            const invMeta = getInvitationStatusMeta(inv.status);
                            return (
                                <li
                                    key={inv.id}
                                    data-testid={`ngo-invitation-${inv.id}`}
                                    className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 p-4"
                                >
                                    <div className="space-y-1">
                                        <div className="flex flex-wrap items-center gap-2">
                                            <span className="text-sm font-medium text-foreground">{inv.invited_name}</span>
                                            <ToneBadge tone={invMeta.tone}>{invMeta.label}</ToneBadge>
                                            <ToneBadge tone="muted">{inv.delivery_status}</ToneBadge>
                                        </div>
                                        <div className="text-xs text-muted">
                                            {inv.invited_email} · {inv.member_title} · Expires{" "}
                                            {new Date(inv.expires_at).toLocaleString("en-IN")}
                                        </div>
                                        {inv.revocation_reason && (
                                            <div className="text-xs text-emergency">Reason: {inv.revocation_reason}</div>
                                        )}
                                    </div>
                                    {inv.status === "PENDING" && (
                                        <button
                                            type="button"
                                            onClick={() =>
                                                setConfirmAction({
                                                    type: "revoke_invitation",
                                                    invitation: inv,
                                                    title: `Revoke invitation for ${inv.invited_email}?`,
                                                    description:
                                                        "This immediately invalidates the one-time invitation link so it can never be accepted.",
                                                    requireReason: false,
                                                })
                                            }
                                            data-testid={`ngo-revoke-invite-${inv.id}`}
                                            className="inline-flex items-center gap-1 rounded-full border border-emergency/25 bg-emergency/10 hover:bg-emergency/15 px-3 py-1.5 text-xs font-medium text-emergency shrink-0"
                                        >
                                            <Ban className="h-3.5 w-3.5" /> Revoke Invitation
                                        </button>
                                    )}
                                </li>
                            );
                        })}
                    </ul>
                )}
            </section>

            {/* Professional Detail Modal */}
            {detailMember && (
                <ModalPortal>
                    <div className="fixed inset-0 z-[1000] bg-background/80 backdrop-blur-sm flex items-center justify-center p-4">
                        <div className="bg-card border border-border rounded-2xl w-full max-w-md p-6 shadow-2xl space-y-4">
                            <div className="flex items-start justify-between gap-3">
                                <div>
                                    <h3 className="font-display text-lg font-semibold text-foreground">
                                        {detailMember.name}
                                    </h3>
                                    <p className="text-xs text-muted">
                                        {detailMember.role} · {detailMember.organization_name}
                                    </p>
                                </div>
                                <button
                                    type="button"
                                    onClick={() => setDetailMember(null)}
                                    className="grid place-items-center h-8 w-8 rounded-full hover:bg-accent text-muted"
                                >
                                    <X className="h-4 w-4" />
                                </button>
                            </div>

                            <div className="space-y-2.5 text-xs rounded-xl border border-border bg-background p-4">
                                <div className="flex justify-between gap-2">
                                    <span className="text-muted">1. Identity Verification</span>
                                    <span className="font-semibold text-foreground">
                                        {getIdentityStatusMeta(detailMember.identity_verification_status).label}
                                    </span>
                                </div>
                                <div className="flex justify-between gap-2">
                                    <span className="text-muted">2. NGO Authorization</span>
                                    <span className="font-semibold text-foreground">
                                        {getAuthorizationStatusMeta(detailMember.authorization_status).label}
                                    </span>
                                </div>
                                <div className="flex justify-between gap-2">
                                    <span className="text-muted">3. Active Assigned Cases</span>
                                    <span className="font-semibold text-foreground">
                                        {detailMember.active_cases_count}
                                    </span>
                                </div>
                                <div className="flex justify-between gap-2">
                                    <span className="text-muted">Email</span>
                                    <span className="text-foreground">{detailMember.email || "—"}</span>
                                </div>
                                {detailMember.specialization && (
                                    <div className="flex justify-between gap-2">
                                        <span className="text-muted">Specialization</span>
                                        <span className="text-foreground">{detailMember.specialization}</span>
                                    </div>
                                )}
                                {detailMember.credentials_summary && (
                                    <div className="pt-2 border-t border-border">
                                        <span className="text-muted block mb-1">Credentials Note</span>
                                        <p className="text-foreground">{detailMember.credentials_summary}</p>
                                    </div>
                                )}
                            </div>

                            <div className="flex justify-end">
                                <button
                                    type="button"
                                    onClick={() => setDetailMember(null)}
                                    className="rounded-full bg-primary text-primary-foreground px-5 py-2 text-xs font-semibold"
                                >
                                    Close
                                </button>
                            </div>
                        </div>
                    </div>
                </ModalPortal>
            )}

            {/* Confirmation Dialog for Sensitive Actions */}
            {confirmAction && (
                <ModalPortal>
                    <div className="fixed inset-0 z-[1000] bg-background/80 backdrop-blur-sm flex items-center justify-center p-4">
                        <div
                            data-testid="ngo-confirm-action-modal"
                            className="bg-card border border-border rounded-2xl w-full max-w-md p-6 shadow-2xl space-y-4"
                        >
                            <div className="flex items-start gap-3">
                                <span className="grid place-items-center h-10 w-10 rounded-xl bg-pending/15 text-pending shrink-0">
                                    <AlertTriangle className="h-5 w-5" />
                                </span>
                                <div>
                                    <h3 className="font-display text-lg font-semibold text-foreground">
                                        {confirmAction.title}
                                    </h3>
                                    <p className="text-xs text-secondary mt-1 leading-relaxed">
                                        {confirmAction.description}
                                    </p>
                                </div>
                            </div>

                            {["REJECT", "REVOKE", "revoke_invitation"].includes(
                                confirmAction.decision || confirmAction.type,
                            ) && (
                                <label className="block text-xs">
                                    <span className="font-medium text-secondary">
                                        Reason {confirmAction.requireReason ? "(recommended for audit)" : "(optional)"}
                                    </span>
                                    <input
                                        type="text"
                                        value={actionReason}
                                        onChange={(e) => setActionReason(e.target.value)}
                                        placeholder="Record operational reason for audit trail"
                                        data-testid="ngo-action-reason-input"
                                        className="mt-1 w-full rounded-xl border border-border bg-background px-3 py-2 text-sm"
                                    />
                                </label>
                            )}

                            <div className="flex gap-2 pt-1">
                                <button
                                    type="button"
                                    disabled={actionSubmitting}
                                    onClick={() => {
                                        setConfirmAction(null);
                                        setActionReason("");
                                    }}
                                    className="flex-1 rounded-full border border-border bg-background hover:bg-accent py-2 text-xs font-medium"
                                >
                                    Cancel
                                </button>
                                <button
                                    type="button"
                                    disabled={actionSubmitting}
                                    onClick={executeConfirmedAction}
                                    data-testid="ngo-confirm-action-submit"
                                    className="flex-1 inline-flex items-center justify-center gap-1.5 rounded-full bg-primary hover:bg-primary-hover text-primary-foreground py-2 text-xs font-semibold disabled:opacity-60"
                                >
                                    {actionSubmitting && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                                    Confirm
                                </button>
                            </div>
                        </div>
                    </div>
                </ModalPortal>
            )}
        </div>
    );
}
