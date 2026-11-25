import React, { useCallback, useEffect, useMemo, useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { toast } from "sonner";
import {
    AlertTriangle,
    CheckCircle2,
    Clock,
    Compass,
    History,
    Info,
    Lock,
    MapPin,
    Radio,
    RefreshCw,
    ShieldCheck,
    XCircle,
} from "lucide-react";
import { PageHeader, SectionHeader } from "@/components/SectionHeader";
import PrivacyNote from "@/components/PrivacyNote";
import EmptyState from "@/components/EmptyState";
import { ToneBadge } from "@/components/StatusBadge";
import DispatchMap from "@/components/dispatch/DispatchMap";
import LocationPickerControl from "@/components/dispatch/LocationPickerControl";
import { getAccessToken } from "@/lib/api";
import {
    acceptDispatchOffer,
    acceptOrDeclineOffer,
    declineDispatchOffer,
    fetchAuthorizedCaseDetails,
    fetchResponderAvailability,
    fetchResponderLocation,
    fetchResponderQueue,
    getCaseDispatch,
    getDispatchConfig,
    getProgressiveDispatchApiStatus,
    listDispatchOffers,
    updateResponderLocation,
} from "@/lib/dispatchApi";
import {
    DISPATCH_RADIUS_STEPS_M,
    formatCoordinates,
    formatDistance,
    haversineDistanceMeters,
    isLocationStale,
    isValidCoordinates,
    parseCoordinate,
} from "@/lib/geo";
import { MAP_CONFIG } from "@/lib/mapConfig";
import { useRealtime, useRealtimeDomain } from "@/lib/realtime";

const PRIORITY_TONE = {
    urgent: "emergency",
    high: "pending",
    medium: "info",
    low: "muted",
};

// Explicitly labelled synthetic preview data ONLY usable when offline (!getAccessToken()).
// Never injected into real authenticated operational sessions.
const SYNTHETIC_DEMO_PREVIEW = {
    caseLocation: {
        caseCode: "DEMO-CASE-01",
        area: "Dadar East (Synthetic Demo Zone)",
        latitude: 19.0178,
        longitude: 72.8478,
        status: "SEARCHING",
        source: "DEMO",
    },
    responders: [
        {
            id: "demo-l1-you",
            label: "You (Demo L1 Responder)",
            latitude: 19.0241,
            longitude: 72.8529,
            recordedAt: new Date(Date.now() - 45 * 1000).toISOString(),
            accuracyM: 15,
            source: "DEMO",
            available: true,
            assigned: false,
        },
        {
            id: "demo-l1-stale",
            label: "Nearby L1 (Demo Stale Ping)",
            latitude: 19.0112,
            longitude: 72.8421,
            recordedAt: new Date(Date.now() - 25 * 60 * 1000).toISOString(),
            accuracyM: 45,
            source: "DEMO",
            available: true,
            assigned: false,
        },
    ],
};

function formatCountdown(expiresAt, nowMs = Date.now()) {
    if (!expiresAt) return "No expiry timestamp";
    const diffMs = new Date(expiresAt).getTime() - nowMs;
    if (!Number.isFinite(diffMs)) return "Unknown";
    if (diffMs <= 0) return "Expired";
    const sec = Math.floor(diffMs / 1000);
    const mins = Math.floor(sec / 60);
    const rem = sec % 60;
    return `${mins}m ${String(rem).padStart(2, "0")}s remaining`;
}

function mapOfferRecord(offer) {
    const emergency = offer.emergency_level === "IMMEDIATE";
    return {
        id: offer.offer_id,
        offerId: offer.offer_id,
        dispatchId: offer.dispatch_id,
        assignmentId: offer.offer_id,
        caseId: offer.case_id,
        caseCode: offer.case_code || offer.case_id,
        concern: emergency
            ? "Immediate emergency verification offer"
            : "PCRN Level 1 verification dispatch offer",
        area: offer.location_label || "Area restricted until acceptance",
        priority: emergency ? "urgent" : offer.emergency_level === "URGENT" ? "high" : "medium",
        status: String(offer.status || "OFFERED").toUpperCase(),
        distanceKm: parseCoordinate(offer.distance_km),
        distanceM: offer.distance_m != null ? Number(offer.distance_m) : null,
        offeredAt: offer.notified_at,
        respondedAt: offer.responded_at || null,
        expiresAt: offer.expires_at || null,
        currentRadiusM: offer.current_radius_m || offer.radius_m || null,
        offerRadiusM: offer.radius_m || null,
        expansionStage: Number.isFinite(Number(offer.expansion_stage))
            ? Number(offer.expansion_stage)
            : 0,
        radiiMeters: Array.isArray(offer.radii_meters) ? offer.radii_meters : null,
        source: "PROGRESSIVE_DISPATCH",
    };
}

function mapQueueAssignment(row) {
    const c = Array.isArray(row.cases) ? row.cases[0] : row.cases;
    if (!c) return null;
    const emergency = c.emergency_level === "IMMEDIATE";
    return {
        id: row.id,
        offerId: row.offer_id || null,
        dispatchId: row.dispatch_id || null,
        assignmentId: row.id,
        caseId: row.case_id,
        caseCode: c.case_code || row.case_id,
        concern: (c.child_description || "Human verification request").split(/[.!?]/)[0],
        area: c.location_label || "Area restricted until acceptance",
        priority: emergency ? "urgent" : c.emergency_level === "URGENT" ? "high" : "medium",
        status: String(row.status || "OFFERED").toUpperCase(),
        distanceKm: parseCoordinate(row.distance_km),
        distanceM: row.distance_m != null ? Number(row.distance_m) : null,
        offeredAt: row.offered_at,
        respondedAt: row.responded_at || null,
        expiresAt: row.expires_at || null,
        currentRadiusM: row.current_radius_m || null,
        offerRadiusM: row.current_radius_m || null,
        expansionStage: Number.isFinite(Number(row.expansion_stage))
            ? Number(row.expansion_stage)
            : null,
        source: row.source || "CASE_ASSIGNMENT",
    };
}

export default function L1Dispatch() {
    const [searchParams] = useSearchParams();
    const focusCaseId = searchParams.get("caseId") || "";
    const online = Boolean(getAccessToken());
    const apiStatus = getProgressiveDispatchApiStatus();

    const [loading, setLoading] = useState(online);
    const [queueItems, setQueueItems] = useState([]);
    const [availabilityRows, setAvailabilityRows] = useState([]);
    const [dispatchConfigList, setDispatchConfigList] = useState([]);
    const [selectedCaseId, setSelectedCaseId] = useState(null);
    const [authorizedCaseDetails, setAuthorizedCaseDetails] = useState(null);
    const [selectedDispatchDetail, setSelectedDispatchDetail] = useState(null);
    const [responderLocation, setResponderLocation] = useState(null);
    const [pickOnMap, setPickOnMap] = useState(false);
    const [savingLocation, setSavingLocation] = useState(false);
    const [busyOfferId, setBusyOfferId] = useState(null);
    const [declineTarget, setDeclineTarget] = useState(null);
    const [declineReason, setDeclineReason] = useState("");
    const [loadError, setLoadError] = useState(null);
    const [nowMs, setNowMs] = useState(() => Date.now());

    // Offline synthetic preview state (never available when signed in)
    const [demoPreviewEnabled, setDemoPreviewEnabled] = useState(false);
    const [demoStatus, setDemoStatus] = useState("SEARCHING");
    const [demoRadiusM, setDemoRadiusM] = useState(1000);

    const refreshData = useCallback(async () => {
        if (!online) {
            setQueueItems([]);
            setAvailabilityRows([]);
            setDispatchConfigList([]);
            setLoading(false);
            return;
        }
        setLoading(true);
        setLoadError(null);
        try {
            const [offersData, queueData, availData, cfgData, savedLocation] = await Promise.all([
                listDispatchOffers("ALL").catch(() => []),
                fetchResponderQueue(),
                fetchResponderAvailability().catch(() => []),
                getDispatchConfig().catch(() => []),
                fetchResponderLocation().catch(() => null),
            ]);
            if (savedLocation && isValidCoordinates(savedLocation.latitude, savedLocation.longitude)) {
                setResponderLocation((prev) => {
                    if (prev && !prev.saved && prev.recordedAt) return prev;
                    return {
                        latitude: Number(savedLocation.latitude),
                        longitude: Number(savedLocation.longitude),
                        accuracyM: savedLocation.accuracy_m != null ? Number(savedLocation.accuracy_m) : null,
                        source: savedLocation.location_source || "GPS",
                        recordedAt: savedLocation.recorded_at || savedLocation.updated_at || null,
                        saved: true,
                    };
                });
            }
            const progressiveMapped = offersData.map(mapOfferRecord);
            const progressiveCaseAccepted = new Set(
                progressiveMapped.filter((m) => m.status === "ACCEPTED").map((m) => m.caseId),
            );
            const legacyMapped = queueData
                .filter((r) => (!r.assistance_type || r.assistance_type === "PCRN") && r.source !== "PROGRESSIVE_DISPATCH")
                .map(mapQueueAssignment)
                .filter(Boolean);

            const acceptedCaseIds = new Set([
                ...progressiveCaseAccepted,
                ...legacyMapped.filter((m) => m.status === "ACCEPTED").map((m) => m.caseId),
            ]);

            // Prefer authoritative ACCEPTED assignment rows, plus all progressive offers/history
            const merged = [...legacyMapped.filter((m) => m.status === "ACCEPTED")];
            const seenOfferIds = new Set(merged.map((m) => m.assignmentId));

            for (const item of progressiveMapped) {
                if (item.status === "ACCEPTED" && acceptedCaseIds.has(item.caseId) && merged.some((m) => m.caseId === item.caseId && m.status === "ACCEPTED")) {
                    continue;
                }
                if (seenOfferIds.has(item.offerId)) continue;
                seenOfferIds.add(item.offerId);
                merged.push(item);
            }

            for (const item of legacyMapped) {
                if (item.status === "ACCEPTED") continue;
                if (seenOfferIds.has(item.assignmentId)) continue;
                seenOfferIds.add(item.assignmentId);
                merged.push(item);
            }

            setQueueItems(merged);
            setAvailabilityRows(availData);
            setDispatchConfigList(cfgData);

            setSelectedCaseId((prev) => {
                if (focusCaseId) {
                    const focused = merged.find(
                        (m) => m.caseId === focusCaseId || m.caseCode === focusCaseId,
                    );
                    if (focused) return focused.caseId;
                }
                if (prev && merged.some((m) => m.caseId === prev)) return prev;
                const activeFirst =
                    merged.find((m) => m.status === "ACCEPTED") ||
                    merged.find((m) => m.status === "OFFERED") ||
                    merged[0];
                return activeFirst?.caseId || null;
            });
        } catch (err) {
            setLoadError(err?.message || "Unable to load dispatch queue.");
        } finally {
            setLoading(false);
        }
    }, [online, focusCaseId]);

    useEffect(() => {
        refreshData();
    }, [refreshData]);

    useEffect(() => {
        if (!focusCaseId || queueItems.length === 0) return;
        const focused = queueItems.find(
            (m) => m.caseId === focusCaseId || m.caseCode === focusCaseId,
        );
        if (focused) {
            setSelectedCaseId(focused.caseId);
        }
    }, [focusCaseId, queueItems]);

    const { connectionStatus } = useRealtime();
    useRealtimeDomain(["dispatch", "cases", "notifications"], refreshData, { enabled: online });

    const selectedItem = useMemo(
        () => queueItems.find((q) => q.caseId === selectedCaseId) || null,
        [queueItems, selectedCaseId],
    );

    // Fetch live dispatch wave & timeline for selected item when authorized
    useEffect(() => {
        if (!online || !selectedItem?.caseId) {
            setSelectedDispatchDetail(null);
            return;
        }
        let active = true;
        getCaseDispatch(selectedItem.caseId)
            .then((detail) => {
                if (active) setSelectedDispatchDetail(detail);
            })
            .catch(() => {
                if (active) setSelectedDispatchDetail(null);
            });
        return () => {
            active = false;
        };
    }, [online, selectedItem?.caseId, selectedItem?.status]);

    // Fetch exact case coordinates ONLY for ACCEPTED cases where caller is authorized
    useEffect(() => {
        if (!online || !selectedItem || selectedItem.status !== "ACCEPTED") {
            setAuthorizedCaseDetails(null);
            return;
        }
        let active = true;
        fetchAuthorizedCaseDetails(selectedItem.caseId)
            .then((detail) => {
                if (active) setAuthorizedCaseDetails(detail);
            })
            .catch(() => {
                if (active) setAuthorizedCaseDetails(null);
            });
        return () => {
            active = false;
        };
    }, [online, selectedItem]);

    const activeAvailabilityWindow = useMemo(() => {
        const now = Date.now();
        return (availabilityRows || []).find((a) => {
            const s = new Date(a.starts_at).getTime();
            const e = new Date(a.ends_at).getTime();
            return a.available === true && Number.isFinite(s) && Number.isFinite(e) && s <= now && now <= e;
        });
    }, [availabilityRows]);

    const incomingOffers = useMemo(
        () => queueItems.filter((q) => q.status === "OFFERED"),
        [queueItems],
    );

    useEffect(() => {
        if (!online || incomingOffers.length === 0) return;
        const id = window.setInterval(() => setNowMs(Date.now()), 1000);
        return () => window.clearInterval(id);
    }, [online, incomingOffers.length]);

    const activeAssignments = useMemo(
        () => queueItems.filter((q) => q.status === "ACCEPTED"),
        [queueItems],
    );
    const historyItems = useMemo(
        () => queueItems.filter((q) => !["OFFERED", "ACCEPTED"].includes(q.status)),
        [queueItems],
    );

    const persistLocation = useCallback(
        async (targetLoc, { silent = false } = {}) => {
            const loc = targetLoc || responderLocation;
            if (!loc || !isValidCoordinates(loc.latitude, loc.longitude)) {
                if (!silent) toast.error("Capture or enter valid coordinates first.");
                return;
            }
            setSavingLocation(true);
            try {
                const saved = await updateResponderLocation(loc.latitude, loc.longitude, {
                    accuracyM: loc.accuracyM ?? null,
                    source: loc.source || "GPS",
                });
                setResponderLocation((prev) => ({
                    ...(prev || loc),
                    latitude: Number(saved.latitude ?? loc.latitude),
                    longitude: Number(saved.longitude ?? loc.longitude),
                    accuracyM:
                        saved.accuracy_m != null
                            ? Number(saved.accuracy_m)
                            : (loc.accuracyM ?? null),
                    source: saved.location_source || loc.source || "GPS",
                    recordedAt: saved.recorded_at || new Date().toISOString(),
                    saved: true,
                }));
                if (!silent) {
                    toast.success("Location synced for live dispatch.");
                }
                await refreshData();
            } catch (err) {
                toast.error(err?.message || "Failed to sync location.");
            } finally {
                setSavingLocation(false);
            }
        },
        [responderLocation, refreshData],
    );

    const handlePersistLocation = () => persistLocation(responderLocation);

    useEffect(() => {
        if (!online) return undefined;
        const onSyncing = (e) => {
            setSavingLocation(Boolean(e?.detail?.syncing));
        };
        const onSynced = (e) => {
            const saved = e?.detail;
            if (saved && isValidCoordinates(saved.latitude, saved.longitude)) {
                setResponderLocation({
                    latitude: Number(saved.latitude),
                    longitude: Number(saved.longitude),
                    accuracyM: saved.accuracy_m != null ? Number(saved.accuracy_m) : null,
                    source: saved.location_source || "GPS",
                    recordedAt: saved.recorded_at || new Date().toISOString(),
                    saved: true,
                });
            }
            setSavingLocation(false);
            refreshData();
        };
        window.addEventListener("nirikshan:responder-location-syncing", onSyncing);
        window.addEventListener("nirikshan:responder-location-synced", onSynced);
        return () => {
            window.removeEventListener("nirikshan:responder-location-syncing", onSyncing);
            window.removeEventListener("nirikshan:responder-location-synced", onSynced);
        };
    }, [online, refreshData]);

    const handleAccept = async (item) => {
        setBusyOfferId(item.assignmentId);
        try {
            if (item.source === "PROGRESSIVE_DISPATCH" && item.offerId) {
                await acceptDispatchOffer(item.offerId);
            } else {
                await acceptOrDeclineOffer(item.caseId, item.assignmentId, "ACCEPTED");
            }
            toast.success(`Assignment ${item.caseCode} accepted.`);
            await refreshData();
        } catch (err) {
            toast.error(err?.message || "Unable to accept offer.");
        } finally {
            setBusyOfferId(null);
        }
    };

    const handleDeclineConfirm = async (e) => {
        e.preventDefault();
        if (!declineTarget) return;
        setBusyOfferId(declineTarget.assignmentId);
        const reason = declineReason.trim() || "Responder unavailable";
        try {
            if (declineTarget.source === "PROGRESSIVE_DISPATCH" && declineTarget.offerId) {
                await declineDispatchOffer(declineTarget.offerId, reason);
            } else {
                await acceptOrDeclineOffer(
                    declineTarget.caseId,
                    declineTarget.assignmentId,
                    "DECLINED",
                    reason,
                );
            }
            toast.info(`Offer ${declineTarget.caseCode} declined.`);
            setDeclineTarget(null);
            setDeclineReason("");
            await refreshData();
        } catch (err) {
            toast.error(err?.message || "Unable to decline offer.");
        } finally {
            setBusyOfferId(null);
        }
    };

    // Determine authorized map inputs (never show mock coordinates when online)
    const showingDemoMap = !online && demoPreviewEnabled;

    const mapCaseLocation = useMemo(() => {
        if (showingDemoMap) {
            return { ...SYNTHETIC_DEMO_PREVIEW.caseLocation, status: demoStatus };
        }
        if (
            selectedItem?.status === "ACCEPTED" &&
            authorizedCaseDetails &&
            isValidCoordinates(authorizedCaseDetails.latitude, authorizedCaseDetails.longitude)
        ) {
            return {
                caseCode: authorizedCaseDetails.case_code || selectedItem.caseCode,
                area: authorizedCaseDetails.location_label || selectedItem.area,
                latitude: authorizedCaseDetails.latitude,
                longitude: authorizedCaseDetails.longitude,
                status: authorizedCaseDetails.status,
                source: "APPROXIMATE",
            };
        }
        return null;
    }, [showingDemoMap, demoStatus, selectedItem, authorizedCaseDetails]);

    const mapResponders = useMemo(() => {
        if (showingDemoMap) {
            return SYNTHETIC_DEMO_PREVIEW.responders.map((r, idx) =>
                idx === 0 ? { ...r, assigned: demoStatus === "ASSIGNED" } : r,
            );
        }
        if (responderLocation && isValidCoordinates(responderLocation.latitude, responderLocation.longitude)) {
            const distM =
                mapCaseLocation && isValidCoordinates(mapCaseLocation.latitude, mapCaseLocation.longitude)
                    ? haversineDistanceMeters(
                          responderLocation.latitude,
                          responderLocation.longitude,
                          mapCaseLocation.latitude,
                          mapCaseLocation.longitude,
                      )
                    : null;
            return [
                {
                    id: "self-l1",
                    label: "Your Position",
                    latitude: responderLocation.latitude,
                    longitude: responderLocation.longitude,
                    recordedAt: responderLocation.recordedAt,
                    accuracyM: responderLocation.accuracyM,
                    source: responderLocation.source,
                    available: Boolean(activeAvailabilityWindow),
                    assigned: selectedItem?.status === "ACCEPTED",
                    distanceM: distM,
                },
            ];
        }
        return [];
    }, [
        showingDemoMap,
        demoStatus,
        responderLocation,
        mapCaseLocation,
        activeAvailabilityWindow,
        selectedItem,
    ]);

    return (
        <div className="max-w-6xl mx-auto px-4 sm:px-6 lg:px-10 py-6 lg:py-10 space-y-6">
            <PageHeader
                eyebrow={
                    <span className="inline-flex items-center gap-1.5">
                        <Radio className="h-3.5 w-3.5 text-primary" /> PCRN Level 1 · Responder Dispatch
                    </span>
                }
                title="Dispatch Console"
                description="Review verification offers, maintain fresh position & availability, and inspect authorized case locations."
                action={
                    <div className="flex flex-wrap items-center gap-2">
                        {online ? (
                            <>
                                <ToneBadge tone={activeAvailabilityWindow ? "verified" : "pending"}>
                                    {activeAvailabilityWindow ? "Available for Dispatch" : "Not Currently Scheduled Available"}
                                </ToneBadge>
                                <ToneBadge
                                    tone={
                                        connectionStatus === "connected"
                                            ? "verified"
                                            : connectionStatus === "fallback_polling"
                                              ? "pending"
                                              : "muted"
                                    }
                                    data-testid="l1-realtime-status"
                                >
                                    {connectionStatus === "connected"
                                        ? "Live"
                                        : connectionStatus === "fallback_polling"
                                          ? "Auto-refresh fallback"
                                          : "Syncing…"}
                                </ToneBadge>
                            </>
                        ) : (
                            <ToneBadge tone="muted">Offline / Not Signed In</ToneBadge>
                        )}
                        <Link
                            to="/l1/requests"
                            className="rounded-full border border-border bg-card hover:bg-accent px-3.5 py-1.5 text-xs font-medium text-foreground"
                        >
                            Classic Requests View
                        </Link>
                    </div>
                }
            />

            {/* Honest integration status banner */}
            <div
                data-testid="dispatch-api-status-banner"
                className="rounded-2xl border border-primary/25 bg-soft-teal/40 p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3"
            >
                <div className="flex items-start gap-3">
                    <Info className="h-4 w-4 text-primary mt-0.5 shrink-0" />
                    <div className="text-xs text-secondary leading-relaxed">
                        <span className="font-semibold text-foreground">{apiStatus.phase}: </span>
                        {apiStatus.message}
                    </div>
                </div>
                {online ? (
                    <button
                        type="button"
                        onClick={refreshData}
                        disabled={loading}
                        data-testid="refresh-dispatch-btn"
                        className="inline-flex items-center gap-1.5 rounded-full border border-border bg-card hover:bg-accent px-3.5 py-1.5 text-xs font-medium text-foreground shrink-0"
                    >
                        <RefreshCw className={`h-3.5 w-3.5 ${loading ? "animate-spin" : ""}`} />
                        Refresh
                    </button>
                ) : (
                    <div className="flex items-center gap-2 shrink-0">
                        <Link
                            to="/login"
                            className="rounded-full bg-primary hover:bg-primary-hover text-primary-foreground px-3.5 py-1.5 text-xs font-medium"
                        >
                            Sign In
                        </Link>
                        <button
                            type="button"
                            onClick={() => setDemoPreviewEnabled((v) => !v)}
                            data-testid="toggle-demo-map-preview"
                            className="rounded-full border border-border bg-card hover:bg-accent px-3.5 py-1.5 text-xs font-medium text-foreground"
                        >
                            {demoPreviewEnabled ? "Hide Demo Preview" : "Preview Map Layout"}
                        </button>
                    </div>
                )}
            </div>

            {loadError && (
                <div
                    role="alert"
                    className="rounded-xl border border-emergency/30 bg-emergency/10 px-4 py-3 text-xs text-emergency flex items-center gap-2"
                >
                    <AlertTriangle className="h-4 w-4 shrink-0" />
                    {loadError}
                </div>
            )}

            {/* Offline synthetic demo controls (never visible when authenticated) */}
            {showingDemoMap && (
                <div
                    data-testid="synthetic-demo-controls"
                    className="rounded-2xl border border-pending/40 bg-pending/10 p-4 space-y-3"
                >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="text-xs font-semibold text-foreground">
                            Demo Preview — Synthetic Coordinates Only (Not Real Operational Data)
                        </div>
                        <ToneBadge tone="pending">{demoStatus}</ToneBadge>
                    </div>
                    <div className="flex flex-wrap items-center gap-2 text-xs">
                        <span className="text-secondary font-medium">Preview Stage Radius:</span>
                        {DISPATCH_RADIUS_STEPS_M.map((r) => (
                            <button
                                key={r}
                                type="button"
                                onClick={() => {
                                    setDemoStatus(r === 1000 ? "SEARCHING" : "EXPANDING");
                                    setDemoRadiusM(r);
                                }}
                                data-testid={`demo-radius-${r}`}
                                className={`rounded-full px-3 py-1 border font-medium ${
                                    demoStatus !== "ASSIGNED" && demoRadiusM === r
                                        ? "border-primary bg-primary text-primary-foreground"
                                        : "border-border bg-card text-foreground"
                                }`}
                            >
                                {formatDistance(r)}
                            </button>
                        ))}
                        <button
                            type="button"
                            onClick={() => setDemoStatus("ASSIGNED")}
                            data-testid="demo-status-assigned"
                            className={`rounded-full px-3 py-1 border font-medium ${
                                demoStatus === "ASSIGNED"
                                    ? "border-verified bg-verified text-white"
                                    : "border-border bg-card text-foreground"
                            }`}
                        >
                            Mark Assigned (Stop Expansion)
                        </button>
                    </div>
                </div>
            )}

            {/* Responder location picker & freshness check */}
            <LocationPickerControl
                location={responderLocation}
                onChangeLocation={(next) => {
                    setResponderLocation(next);
                    setPickOnMap(false);
                    if (online) {
                        persistLocation(next, { silent: true });
                    }
                }}
                onPersistLocation={handlePersistLocation}
                pickOnMapActive={pickOnMap}
                onTogglePickOnMap={() => setPickOnMap((v) => !v)}
                saving={savingLocation}
                canPersist={online}
                autoSave={online}
            />

            {/* Interactive Leaflet Map */}
            <section className="space-y-3">
                <SectionHeader
                    eyebrow="Geographic View"
                    title="Dispatch Map & Radius Boundary"
                    action={
                        selectedItem ? (
                            <span className="text-xs text-muted">
                                Selected: {selectedItem.caseCode} ({selectedItem.status})
                            </span>
                        ) : null
                    }
                />
                {online && selectedItem && selectedItem.status === "OFFERED" && (
                    <div
                        data-testid="pre-acceptance-coord-guard"
                        className="flex items-center gap-2 rounded-xl border border-border bg-card px-3.5 py-2.5 text-xs text-secondary"
                    >
                        <Lock className="h-3.5 w-3.5 text-primary shrink-0" />
                        Exact incident coordinates for offered case <span className="font-medium text-foreground">{selectedItem.caseCode}</span> remain withheld until acceptance. Area label: <span className="font-medium text-foreground">{selectedItem.area}</span>
                        {selectedItem.distanceKm != null ? ` · Distance: ${selectedItem.distanceKm.toFixed(2)} km` : ""}
                    </div>
                )}
                <DispatchMap
                    caseLocation={mapCaseLocation}
                    responders={mapResponders}
                    dispatchStatus={
                        showingDemoMap
                            ? demoStatus
                            : selectedDispatchDetail?.dispatch?.status ||
                              (selectedItem?.status === "ACCEPTED" ? "ASSIGNED" : selectedItem ? "SEARCHING" : null)
                    }
                    currentRadiusM={
                        showingDemoMap
                            ? demoRadiusM
                            : selectedDispatchDetail?.dispatch?.current_radius_m || selectedItem?.currentRadiusM
                    }
                    stageRadiiM={
                        selectedDispatchDetail?.dispatch?.radii_meters ||
                        dispatchConfigList[0]?.radii_meters ||
                        DISPATCH_RADIUS_STEPS_M
                    }
                    allowPickLocation={pickOnMap}
                    onSelectLocation={(picked) => {
                        const nextLoc = {
                            ...picked,
                            accuracyM: null,
                            recordedAt: new Date().toISOString(),
                        };
                        setResponderLocation(nextLoc);
                        setPickOnMap(false);
                        if (online) {
                            persistLocation(nextLoc, { silent: true });
                        }
                        toast.info(`Picked manual map coordinates: ${formatCoordinates(picked.latitude, picked.longitude)}`);
                    }}
                    emptyMessage={
                        online
                            ? "Accept an incoming dispatch offer to reveal authorized case coordinates, or capture your GPS position to center the map."
                            : "Sign in with a PCRN Level 1 account for real dispatch records, or click 'Preview Map Layout' to inspect the interactive map."
                    }
                />
            </section>

            {/* Incoming Offers & Active Assignments Grid */}
            <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
                {/* Incoming offers */}
                <section className="space-y-3" data-testid="incoming-dispatch-offers">
                    <SectionHeader
                        eyebrow="Queue"
                        title={`Incoming Offers (${incomingOffers.length})`}
                    />
                    {incomingOffers.length > 0 ? (
                        <div className="space-y-3">
                            {incomingOffers.map((item) => (
                                <div
                                    key={item.assignmentId}
                                    data-testid={`dispatch-offer-${item.caseCode}`}
                                    className={`rounded-2xl border bg-card p-4 space-y-3 cursor-pointer transition-colors ${
                                        selectedCaseId === item.caseId
                                            ? "border-primary"
                                            : "border-border hover:border-primary/40"
                                    }`}
                                    onClick={() => setSelectedCaseId(item.caseId)}
                                >
                                    <div className="flex items-start justify-between gap-2">
                                        <div>
                                            <div className="text-[11px] uppercase tracking-wider text-muted font-semibold">
                                                {item.caseCode}
                                            </div>
                                            <div className="text-sm font-semibold text-foreground mt-0.5">
                                                {item.concern}
                                            </div>
                                            <div className="text-xs text-muted mt-1 flex flex-wrap gap-x-2 gap-y-1">
                                                <span className="inline-flex items-center gap-1">
                                                    <MapPin className="h-3 w-3" /> {item.area}
                                                </span>
                                                <span>·</span>
                                                <span className="inline-flex items-center gap-1">
                                                    <Compass className="h-3 w-3" />{" "}
                                                    {item.distanceKm != null ? `${item.distanceKm.toFixed(2)} km away` : "Distance pending"}
                                                </span>
                                            </div>
                                        </div>
                                        <ToneBadge tone={PRIORITY_TONE[item.priority]}>{item.priority}</ToneBadge>
                                    </div>

                                    <div className="grid grid-cols-2 gap-2 rounded-xl bg-background border border-border p-2.5 text-[11px]">
                                        <div>
                                            <span className="text-muted block">Dispatch Radius</span>
                                            <span className="font-medium text-foreground">
                                                {item.currentRadiusM ? formatDistance(item.currentRadiusM) : "Standard queue"}
                                                {item.expansionStage != null ? ` (Stage ${item.expansionStage + 1})` : ""}
                                            </span>
                                        </div>
                                        <div>
                                            <span className="text-muted block">Offer Expiry</span>
                                            <span className="font-medium text-foreground inline-flex items-center gap-1">
                                                <Clock className="h-3 w-3" /> {formatCountdown(item.expiresAt, nowMs)}
                                            </span>
                                        </div>
                                    </div>

                                    <div className="flex gap-2" onClick={(e) => e.stopPropagation()}>
                                        <button
                                            type="button"
                                            disabled={busyOfferId === item.assignmentId}
                                            onClick={() => handleAccept(item)}
                                            data-testid={`accept-offer-${item.caseCode}`}
                                            className="flex-1 inline-flex items-center justify-center gap-1.5 rounded-full bg-primary hover:bg-primary-hover text-primary-foreground py-2 text-xs font-medium disabled:opacity-50"
                                        >
                                            <CheckCircle2 className="h-3.5 w-3.5" /> Accept
                                        </button>
                                        <button
                                            type="button"
                                            disabled={busyOfferId === item.assignmentId}
                                            onClick={() => setDeclineTarget(item)}
                                            data-testid={`decline-offer-${item.caseCode}`}
                                            className="flex-1 inline-flex items-center justify-center gap-1.5 rounded-full border border-border bg-background hover:bg-accent text-foreground py-2 text-xs font-medium disabled:opacity-50"
                                        >
                                            <XCircle className="h-3.5 w-3.5" /> Decline
                                        </button>
                                    </div>
                                </div>
                            ))}
                        </div>
                    ) : (
                        <EmptyState
                            icon={Radio}
                            title={online ? "No incoming offers" : "Connect to see live offers"}
                            description={
                                online
                                    ? "When an approved report is offered within your availability window and location freshness threshold, it appears here."
                                    : "Sign in as an approved PCRN Level 1 responder to view incoming dispatch offers."
                            }
                        />
                    )}
                </section>

                {/* Active Assignments & Dispatch History */}
                <section className="space-y-6">
                    <div className="space-y-3" data-testid="active-dispatch-assignments">
                        <SectionHeader
                            eyebrow="Assigned"
                            title={`Active Assignments (${activeAssignments.length})`}
                        />
                        {activeAssignments.length > 0 ? (
                            <div className="space-y-3">
                                {activeAssignments.map((item) => (
                                    <div
                                        key={item.assignmentId}
                                        onClick={() => setSelectedCaseId(item.caseId)}
                                        className={`rounded-2xl border bg-card p-4 space-y-2 cursor-pointer transition-colors ${
                                            selectedCaseId === item.caseId
                                                ? "border-verified"
                                                : "border-border hover:border-primary/40"
                                        }`}
                                    >
                                        <div className="flex items-start justify-between gap-2">
                                            <div>
                                                <div className="text-[11px] uppercase tracking-wider text-verified font-semibold">
                                                    {item.caseCode} · Assigned
                                                </div>
                                                <div className="text-sm font-semibold text-foreground mt-0.5">
                                                    {item.concern}
                                                </div>
                                                <div className="text-xs text-muted mt-1">{item.area}</div>
                                            </div>
                                            <Link
                                                to="/l1/requests"
                                                onClick={(e) => e.stopPropagation()}
                                                className="rounded-full bg-verified/15 text-verified px-3 py-1 text-xs font-medium hover:bg-verified/20"
                                            >
                                                Verify in Requests
                                            </Link>
                                        </div>
                                    </div>
                                ))}
                            </div>
                        ) : (
                            <EmptyState
                                icon={ShieldCheck}
                                title="No active assignments"
                                description="Accepted dispatch assignments reveal authorized coordinates on the map and link to human verification actions."
                            />
                        )}
                    </div>

                    <div className="space-y-3" data-testid="dispatch-history-panel">
                        <SectionHeader
                            eyebrow="Audit"
                            title={`Dispatch History (${historyItems.length})`}
                        />
                        {historyItems.length > 0 ? (
                            <div className="rounded-2xl border border-border bg-card divide-y divide-border overflow-hidden">
                                {historyItems.slice(0, 10).map((item) => (
                                    <div key={item.assignmentId} className="p-3.5 flex items-center justify-between gap-2 text-xs">
                                        <div>
                                            <div className="font-medium text-foreground">{item.caseCode} · {item.concern}</div>
                                            <div className="text-muted mt-0.5">
                                                {item.offeredAt ? new Date(item.offeredAt).toLocaleString("en-IN") : ""}
                                                {item.distanceKm != null ? ` · ${item.distanceKm.toFixed(2)} km` : ""}
                                            </div>
                                        </div>
                                        <ToneBadge tone="muted">{item.status}</ToneBadge>
                                    </div>
                                ))}
                            </div>
                        ) : (
                            <div className="rounded-2xl border border-border bg-card p-4 text-xs text-muted flex items-center gap-2">
                                <History className="h-4 w-4 shrink-0" />
                                Declined, expired, and historical dispatch offers appear here.
                            </div>
                        )}
                        {selectedDispatchDetail?.events?.length > 0 && (
                            <div className="rounded-2xl border border-border bg-card p-3.5 space-y-2 text-xs" data-testid="selected-dispatch-events">
                                <div className="flex items-center justify-between text-[11px] uppercase tracking-wider text-muted font-semibold">
                                    <span>Wave Timeline · {selectedDispatchDetail.dispatch.case_code}</span>
                                    <ToneBadge tone="info">{selectedDispatchDetail.dispatch.status}</ToneBadge>
                                </div>
                                <ul className="space-y-1">
                                    {selectedDispatchDetail.events.map((ev) => (
                                        <li key={ev.id} className="flex items-center justify-between gap-2 text-muted">
                                            <span className="text-foreground font-medium">
                                                {ev.event_type}
                                                {ev.radius_m ? ` (${formatDistance(ev.radius_m)})` : ""}
                                            </span>
                                            <span>{new Date(ev.created_at).toLocaleTimeString("en-IN")}</span>
                                        </li>
                                    ))}
                                </ul>
                            </div>
                        )}
                    </div>
                </section>
            </div>

            {declineTarget && (
                <div className="fixed inset-0 z-[1000] bg-background/80 backdrop-blur-sm flex items-center justify-center p-4">
                    <form
                        onSubmit={handleDeclineConfirm}
                        className="bg-card border border-border rounded-2xl w-full max-w-md p-6 space-y-4 shadow-xl"
                    >
                        <h3 className="font-display text-lg font-semibold text-foreground">
                            Decline Offer {declineTarget.caseCode}
                        </h3>
                        <textarea
                            rows={3}
                            value={declineReason}
                            onChange={(e) => setDeclineReason(e.target.value)}
                            placeholder="Optional decline reason (e.g., too far, occupied)"
                            className="w-full rounded-xl border border-border bg-background px-3 py-2 text-xs text-foreground"
                        />
                        <div className="flex justify-end gap-2">
                            <button
                                type="button"
                                onClick={() => setDeclineTarget(null)}
                                className="rounded-full border border-border px-4 py-1.5 text-xs font-medium text-foreground"
                            >
                                Cancel
                            </button>
                            <button
                                type="submit"
                                className="rounded-full bg-emergency text-white px-4 py-1.5 text-xs font-medium"
                            >
                                Confirm Decline
                            </button>
                        </div>
                    </form>
                </div>
            )}

            <PrivacyNote>
                {responderLocation && isLocationStale(responderLocation.recordedAt, MAP_CONFIG.freshnessMinutes)
                    ? "Your location is currently marked stale. Dispatch matching strictly excludes stale responder coordinates."
                    : "Progressive dispatch displays minimum information before acceptance and reveals exact authorized case coordinates only after assignment confirmation."}
            </PrivacyNote>
        </div>
    );
}
