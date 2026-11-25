import React, { useEffect, useMemo, useRef, useState } from "react";
import { useNavigate, Link, useSearchParams } from "react-router-dom";
import { toast } from "sonner";
import {
    ArrowLeft,
    ArrowRight,
    MapPin,
    ImagePlus,
    Camera,
    ShieldAlert,
    CheckCircle2,
    Info,
    AlertOctagon,
    Save,
} from "lucide-react";
import { PageHeader } from "@/components/SectionHeader";
import PrivacyNote from "@/components/PrivacyNote";
import DispatchMap from "@/components/dispatch/DispatchMap";
import EmergencyGuidanceCard from "@/components/EmergencyGuidanceCard";
import LocationPickerControl from "@/components/dispatch/LocationPickerControl";
import { ToneBadge } from "@/components/StatusBadge";
import { OBSERVATIONS } from "@/lib/mockData";
import { getOnboardingComplete, isOnboardingDemoSkipped } from "@/lib/onboardingStore";
import { createDraftId, deleteDraft, getDraft, saveDraft } from "@/lib/draftsStore";
import { formatCoordinates, isValidCoordinates } from "@/lib/geo";
import {
    createReportIdempotencyKey,
    EMERGENCY_LEVELS,
    formatLocationSourceLabel,
    normalizeEmergencySelection,
    resolveBrowserGeolocation,
    reverseGeocodeLocation,
    validateReportLocation,
} from "@/lib/reportLocation";
import { cn } from "@/lib/utils";
import { createCaseReport, flagEmergency, getAccessToken, uploadCaseEvidence } from "@/lib/api";

const STEPS = [
    { id: 1, label: "Location" },
    { id: 2, label: "Observation" },
    { id: 3, label: "Child" },
    { id: 4, label: "Supporting" },
    { id: 5, label: "Emergency" },
    { id: 6, label: "Review" },
];

const AGE_BANDS = ["Under 5", "5–10", "11–14", "15–17", "Unknown"];
const CHILD_COUNTS = ["1", "2", "3+", "Unknown"];
const YES_NO = ["Yes", "No"];
const YES_NO_UNSURE = ["Yes", "No", "Not sure"];

function ProgressBar({ current }) {
    const pct = (current / STEPS.length) * 100;
    return (
        <div className="space-y-3">
            <div className="flex items-center justify-between text-xs">
                <span className="text-secondary">
                    Step {current} of {STEPS.length} ·{" "}
                    <span className="text-foreground font-medium">
                        {STEPS[current - 1].label}
                    </span>
                </span>
                <span className="text-muted">{Math.round(pct)}%</span>
            </div>
            <div className="h-1.5 rounded-full bg-accent overflow-hidden">
                <div
                    className="h-full bg-primary transition-all duration-300"
                    style={{ width: `${pct}%` }}
                />
            </div>
        </div>
    );
}

function Choice({ selected, onClick, children, testId, tone = "primary" }) {
    return (
        <button
            type="button"
            onClick={onClick}
            data-testid={testId}
            className={cn(
                "text-left rounded-xl border p-4 transition-all duration-150",
                selected
                    ? tone === "emergency"
                        ? "border-emergency bg-emergency/10 text-emergency"
                        : "border-primary bg-soft-teal text-primary"
                    : "border-border bg-card hover:border-primary/40 hover:bg-accent/50 text-foreground"
            )}
        >
            {children}
        </button>
    );
}

function StepCard({ title, description, children }) {
    return (
        <div className="rounded-2xl border border-border bg-card p-4 sm:p-6 lg:p-8 space-y-5 sm:space-y-6">
            <div>
                <h2 className="font-display text-xl sm:text-2xl lg:text-3xl font-semibold text-foreground leading-tight">
                    {title}
                </h2>
                {description && (
                    <p className="text-secondary mt-2 leading-relaxed text-sm sm:text-base">
                        {description}
                    </p>
                )}
            </div>
            {children}
        </div>
    );
}

function Success({ caseCode, emergencyGuidance, state, district }) {
    return (
        <div className="max-w-lg mx-auto text-center py-10 space-y-6">
            <div className="grid place-items-center h-16 w-16 rounded-full bg-verified/10 text-verified mx-auto">
                <CheckCircle2 className="h-8 w-8" />
            </div>
            <div>
                <h2 className="font-display text-3xl font-semibold text-foreground">
                    Report Submitted
                </h2>
                <p className="text-secondary mt-2 leading-relaxed">
                    Your observation has been received. Thank you for helping
                    make the invisible visible.
                </p>
            </div>
            <div className="rounded-2xl border border-border bg-card p-5">
                <div className="text-[11px] uppercase tracking-wider text-muted font-semibold">
                    Case ID
                </div>
                <div className="font-display text-2xl font-semibold text-primary mt-1">
                    {caseCode}
                </div>
                <p className="text-xs text-muted mt-3 leading-relaxed">
                    Your report is being reviewed and will be routed to the
                    appropriate support.
                </p>
            </div>
            <EmergencyGuidanceCard
                className="text-left"
                compact={true}
                state={state}
                district={district}
                initialGuidance={emergencyGuidance}
            />
            <div className="flex flex-col sm:flex-row gap-2 justify-center">
                <Link
                    to={`/cases/${caseCode}`}
                    data-testid="success-view-case"
                    className="inline-flex items-center justify-center gap-2 rounded-full bg-primary hover:bg-primary-hover text-primary-foreground px-5 py-2.5 text-sm font-medium"
                >
                    View My Case <ArrowRight className="h-4 w-4" />
                </Link>
                <Link
                    to="/"
                    data-testid="success-home"
                    className="inline-flex items-center justify-center gap-2 rounded-full border border-border bg-card hover:bg-accent px-5 py-2.5 text-sm font-medium text-foreground"
                >
                    Back to Home
                </Link>
            </div>
        </div>
    );
}

const EMPTY_FORM = {
    location: "",
    area: "",
    state: "",
    district: "",
    latitude: null,
    longitude: null,
    locationSource: null,
    locationSelectionMethod: null,
    locationAccuracyM: null,
    locationRecordedAt: null,
    observations: [],
    otherText: "",
    ageBand: "",
    childCount: "",
    stillPresent: "",
    canStay: "",
    notes: "",
    photoName: "",
    emergency: "",
    extraAssistance: [],
    cannotCallEmergency: false,
    idempotencyKey: "",
};

export default function Report() {
    const navigate = useNavigate();
    const [searchParams, setSearchParams] = useSearchParams();
    const onboardingComplete = getOnboardingComplete();
    const demoSkipped = isOnboardingDemoSkipped();

    // Redirect to onboarding only when onboardingComplete is explicitly false.
    // Never redirect when undefined or when the user came from the demo account/role switcher.
    useEffect(() => {
        if (onboardingComplete === false && !demoSkipped) {
            navigate("/onboarding", { replace: true });
        }
    }, [onboardingComplete, demoSkipped, navigate]);

    const draftIdParam = searchParams.get("draft");
    const [draftId, setDraftId] = useState(draftIdParam);
    const [step, setStep] = useState(1);
    const [submitted, setSubmitted] = useState(null);
    const [submittedGuidance, setSubmittedGuidance] = useState(null);
    const [isSubmitting, setIsSubmitting] = useState(false);
    const [photoFile, setPhotoFile] = useState(null);
    const [form, setForm] = useState(() => ({
        ...EMPTY_FORM,
        idempotencyKey: createReportIdempotencyKey(),
    }));
    const hasCoordsRef = useRef(false);
    hasCoordsRef.current = isValidCoordinates(form.latitude, form.longitude);

    useEffect(() => {
        if (draftIdParam || hasCoordsRef.current) return undefined;

        let cancelled = false;
        resolveBrowserGeolocation().then((res) => {
            if (cancelled || !res?.ok || hasCoordsRef.current) return;
            const lat = Number(Number(res.location.latitude).toFixed(6));
            const lon = Number(Number(res.location.longitude).toFixed(6));
            let accepted = false;
            setForm((f) => {
                if (isValidCoordinates(f.latitude, f.longitude)) return f;
                accepted = true;
                return {
                    ...f,
                    latitude: lat,
                    longitude: lon,
                    locationSource: "GPS",
                    locationSelectionMethod: "GPS",
                    locationAccuracyM: res.location.accuracyM ?? null,
                    locationRecordedAt: res.location.recordedAt || new Date().toISOString(),
                    idempotencyKey: createReportIdempotencyKey(),
                };
            });
            if (accepted) {
                reverseGeocodeLocation(lat, lon).then((geo) => {
                    if (cancelled || !geo?.ok) return;
                    setForm((f) => {
                        if (f.latitude !== lat || f.longitude !== lon) return f;
                        return {
                            ...f,
                            area: f.area || geo.area || "",
                            state: f.state || geo.state || "",
                            district: f.district || geo.district || "",
                        };
                    });
                });
            }
        });
        return () => {
            cancelled = true;
        };
    }, [draftIdParam]);

    useEffect(() => {
        if (!draftIdParam) return;
        const draft = getDraft(draftIdParam);
        if (draft) {
            const loadedStep = typeof draft.step === "number" ? draft.step : 1;
            const draftForm = draft.form || {};
            setDraftId(draft.id);
            setStep(Math.min(Math.max(loadedStep, 1), STEPS.length));
            setForm({
                ...EMPTY_FORM,
                ...draftForm,
                emergency: normalizeEmergencySelection(draftForm.emergency) || "",
                idempotencyKey: draftForm.idempotencyKey || createReportIdempotencyKey(),
            });
        }
    }, [draftIdParam]);

    const set = (patch) => {
        const mutatesSubmission = Object.keys(patch).some((key) => key !== "idempotencyKey");
        setForm((f) => ({
            ...f,
            ...patch,
            ...(mutatesSubmission ? { idempotencyKey: createReportIdempotencyKey() } : {}),
        }));
    };

    const locationValidation = useMemo(
        () => validateReportLocation({ latitude: form.latitude, longitude: form.longitude }),
        [form.latitude, form.longitude],
    );
    const normalizedEmergency = useMemo(
        () => normalizeEmergencySelection(form.emergency),
        [form.emergency],
    );

    const canProceed = useMemo(() => {
        switch (step) {
            case 1:
                return locationValidation.valid;
            case 2:
                return (
                    form.observations.length > 0 &&
                    (!form.observations.includes("other") || form.otherText.trim().length > 0)
                );
            case 3:
                return !!form.ageBand && !!form.childCount && !!form.stillPresent;
            case 4:
                return true;
            case 5:
                return Boolean(normalizedEmergency);
            case 6:
                return locationValidation.valid && Boolean(normalizedEmergency);
            default:
                return true;
        }
    }, [step, form, locationValidation.valid, normalizedEmergency]);

    const selectedLocationObj = useMemo(() => {
        if (!isValidCoordinates(form.latitude, form.longitude)) return null;
        return {
            latitude: Number(form.latitude),
            longitude: Number(form.longitude),
            accuracyM: form.locationAccuracyM ?? null,
            recordedAt: form.locationRecordedAt || new Date().toISOString(),
            source: form.locationSource || "MANUAL",
            selectionMethod: form.locationSelectionMethod || null,
        };
    }, [
        form.latitude,
        form.longitude,
        form.locationAccuracyM,
        form.locationRecordedAt,
        form.locationSource,
        form.locationSelectionMethod,
    ]);

    const handleLocationPicked = (loc) => {
        if (!loc || !isValidCoordinates(loc.latitude, loc.longitude)) return;
        const source = String(loc.source || "MANUAL").toUpperCase() === "GPS" ? "GPS" : "MANUAL";
        const selectionMethod =
            loc.selectionMethod || (source === "GPS" ? "GPS" : "MAP_PIN");
        const lat = Number(Number(loc.latitude).toFixed(6));
        const lon = Number(Number(loc.longitude).toFixed(6));

        setForm((f) => ({
            ...f,
            latitude: lat,
            longitude: lon,
            locationSource: source,
            locationSelectionMethod: selectionMethod,
            locationAccuracyM: source === "GPS" ? (loc.accuracyM ?? null) : null,
            locationRecordedAt: loc.recordedAt || new Date().toISOString(),
            ...(loc.address?.area ? { area: loc.address.area } : {}),
            ...(loc.address?.state ? { state: loc.address.state } : {}),
            ...(loc.address?.district ? { district: loc.address.district } : {}),
            idempotencyKey: createReportIdempotencyKey(),
        }));

        if (!loc.address) {
            reverseGeocodeLocation(lat, lon).then((geo) => {
                if (!geo?.ok) return;
                setForm((f) => {
                    if (f.latitude !== lat || f.longitude !== lon) return f;
                    return {
                        ...f,
                        area: f.area || geo.area || "",
                        state: f.state || geo.state || "",
                        district: f.district || geo.district || "",
                    };
                });
            });
        }
    };

    const next = () => {
        if (step < STEPS.length) setStep((s) => s + 1);
    };
    const prev = () => {
        if (step > 1) setStep((s) => s - 1);
        else navigate(-1);
    };

    const submit = async () => {
        if (isSubmitting) return;
        const coordCheck = validateReportLocation({
            latitude: form.latitude,
            longitude: form.longitude,
        });
        if (!coordCheck.valid) {
            toast.error(coordCheck.error);
            setStep(1);
            return;
        }
        const emergencyLevel = normalizeEmergencySelection(form.emergency);
        if (!emergencyLevel) {
            toast.error("Select the emergency urgency level before submitting.");
            setStep(5);
            return;
        }

        const submissionKey = form.idempotencyKey || createReportIdempotencyKey();
        if (!form.idempotencyKey) {
            setForm((f) => ({ ...f, idempotencyKey: submissionKey }));
        }

        setIsSubmitting(true);
        try {
            let id;
            if (getAccessToken()) {
                const observations = form.observations
                    .map((key) => {
                        const label = OBSERVATIONS.find((item) => item.id === key)?.label;
                        return key === "other" ? `Other: ${form.otherText}` : label;
                    })
                    .filter(Boolean)
                    .join("; ");
                const description = [
                    observations,
                    `Approximate age: ${form.ageBand}; children: ${form.childCount}; still present: ${form.stillPresent}.`,
                    form.notes,
                ]
                    .filter(Boolean)
                    .join(" ");

                const locationLabel = [form.area.trim(), form.location.trim()]
                    .filter(Boolean)
                    .join(" · ");

                const result = await createCaseReport(
                    {
                        child_description: description,
                        report_categories: form.observations.map((category) => category.toUpperCase()),
                        report_details: {
                            age_band: form.ageBand,
                            child_count: form.childCount,
                            still_present: form.stillPresent,
                            can_stay: form.canStay,
                            ...(form.state.trim() ? { state: form.state.trim() } : {}),
                            ...(form.district.trim() ? { district: form.district.trim() } : {}),
                            notes: form.notes,
                        },
                        latitude: Number(form.latitude),
                        longitude: Number(form.longitude),
                        location_label: locationLabel || undefined,
                        emergency_level: emergencyLevel,
                        assistance_types: ["PCRN", ...(form.extraAssistance || [])],
                        assistance_notes:
                            form.canStay === "no" ? "Reporter cannot stay at the scene." : undefined,
                    },
                    submissionKey,
                );
                id = result.case_code;
                setSubmittedGuidance(result.emergency_guidance || null);
                if (emergencyLevel === "IMMEDIATE" && form.cannotCallEmergency && result.id) {
                    try {
                        await flagEmergency(result.id);
                    } catch {
                        toast.warning(
                            "Report submitted, but the emergency callback flag could not be set.",
                        );
                    }
                }
                if (photoFile && result.id) {
                    try {
                        await uploadCaseEvidence(result.id, photoFile, `${submissionKey}:evidence`);
                    } catch {
                        toast.warning(
                            "Your report was submitted, but the photo could not be uploaded.",
                        );
                    }
                }
            } else {
                // Keep the browser-only demo available when not signed in
                id = `NRK-2026-${String(1024 + Math.floor(Math.random() * 500)).padStart(4, "0")}`;
            }
            if (draftId) deleteDraft(draftId);
            setSubmitted(id);
        } catch (error) {
            toast.error(error.message || "Unable to submit report");
        } finally {
            setIsSubmitting(false);
        }
    };

    const handleSaveDraft = () => {
        const id = draftId || createDraftId();
        saveDraft({ id, step, form });
        if (!draftId) {
            setDraftId(id);
            setSearchParams({ draft: id }, { replace: true });
        }
        toast.success("Draft saved");
    };

    const toggleObservation = (id) => {
        set({
            observations: form.observations.includes(id)
                ? form.observations.filter((x) => x !== id)
                : [...form.observations, id],
        });
    };

    if (onboardingComplete === false && !demoSkipped) {
        return null;
    }

    if (submitted) {
        return (
            <div className="max-w-3xl mx-auto px-4 sm:px-6 lg:px-10 py-6 lg:py-10">
                <Success
                    caseCode={submitted}
                    emergencyGuidance={submittedGuidance}
                    state={form.state}
                    district={form.district}
                />
            </div>
        );
    }

    return (
        <div className="max-w-3xl mx-auto px-4 sm:px-6 lg:px-10 py-4 sm:py-6 lg:py-10 space-y-5 sm:space-y-6">
            <PageHeader
                eyebrow="New report"
                title="Report a Concern"
                description="Your observation matters. This should only take a couple of minutes."
            />

            <EmergencyGuidanceCard
                compact={true}
                state={form.state}
                district={form.district}
            />

            <ProgressBar current={step} />

            {step === 1 && (
                <StepCard
                    title="Where did you notice the child?"
                    description="Choose a location using GPS, click/drag on the interactive map below, or enter latitude & longitude manually."
                >
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                        <label className="block">
                            <span className="text-xs font-medium text-secondary">
                                Area / locality description
                            </span>
                            <input
                                type="text"
                                data-testid="report-area"
                                value={form.area}
                                onChange={(e) => set({ area: e.target.value })}
                                placeholder="e.g., Kalyan East, near station"
                                className="mt-1.5 w-full rounded-xl border border-border bg-background px-3 py-2.5 text-sm focus:outline-none focus:ring-2 focus:ring-primary/40"
                            />
                        </label>
                        <label className="block">
                            <span className="text-xs font-medium text-secondary">
                                Nearby landmark (optional)
                            </span>
                            <div className="mt-1.5 relative">
                                <MapPin className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-muted" />
                                <input
                                    type="text"
                                    data-testid="report-location-search"
                                    value={form.location}
                                    onChange={(e) => set({ location: e.target.value })}
                                    placeholder="Platform, gate, pincode, or junction"
                                    className="w-full rounded-xl border border-border bg-background pl-9 pr-3 py-2.5 text-sm focus:outline-none focus:ring-2 focus:ring-primary/40"
                                />
                            </div>
                        </label>
                    </div>

                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                        <label className="block">
                            <span className="text-xs font-medium text-secondary">
                                State / UT (optional, for verified local helplines)
                            </span>
                            <input
                                type="text"
                                data-testid="report-state"
                                value={form.state}
                                onChange={(e) => set({ state: e.target.value })}
                                placeholder="e.g., Maharashtra"
                                className="mt-1.5 w-full rounded-xl border border-border bg-background px-3 py-2.5 text-sm focus:outline-none focus:ring-2 focus:ring-primary/40"
                            />
                        </label>
                        <label className="block">
                            <span className="text-xs font-medium text-secondary">
                                District (optional)
                            </span>
                            <input
                                type="text"
                                data-testid="report-district"
                                value={form.district}
                                onChange={(e) => set({ district: e.target.value })}
                                placeholder="e.g., Thane"
                                className="mt-1.5 w-full rounded-xl border border-border bg-background px-3 py-2.5 text-sm focus:outline-none focus:ring-2 focus:ring-primary/40"
                            />
                        </label>
                    </div>

                    <LocationPickerControl
                        title="Incident Coordinates (Required)"
                        emptyText="No coordinates selected yet. Use GPS, click on the map below, or enter latitude & longitude."
                        gpsButtonLabel="Use Current GPS"
                        manualButtonLabel="Enter Coordinates"
                        manualSubmitLabel="Apply Coordinates"
                        showFreshness={false}
                        canPersist={false}
                        location={selectedLocationObj}
                        onChangeLocation={handleLocationPicked}
                    />

                    <DispatchMap
                        allowPickLocation={true}
                        showResponderLegend={false}
                        pickBannerText="Click anywhere on the map to drop or move the incident pin (or drag the red pin to fine-tune)."
                        heightClass="h-64 sm:h-72"
                        emptyMessage="No pin placed yet. Click on the map below, use GPS, or enter manual coordinates above."
                        caseLocation={
                            selectedLocationObj
                                ? {
                                      caseCode: "Incident Location",
                                      area: form.area || form.location || "Selected position",
                                      latitude: selectedLocationObj.latitude,
                                      longitude: selectedLocationObj.longitude,
                                      accuracyM: selectedLocationObj.accuracyM,
                                      source: selectedLocationObj.source,
                                  }
                                : null
                        }
                        onSelectLocation={(picked) => {
                            handleLocationPicked({
                                ...picked,
                                selectionMethod: "MAP_PIN",
                            });
                            toast.info(
                                `Map pin placed at ${formatCoordinates(picked.latitude, picked.longitude)}`,
                            );
                        }}
                    />

                    {!locationValidation.valid && (
                        <div
                            data-testid="report-location-required-hint"
                            className="rounded-xl border border-pending/35 bg-pending/10 px-3.5 py-2.5 text-xs text-foreground flex items-center gap-2"
                        >
                            <Info className="h-4 w-4 text-pending shrink-0" />
                            <span>
                                {locationValidation.error} Area text descriptions alone cannot route responders.
                            </span>
                        </div>
                    )}
                </StepCard>
            )}

            {step === 2 && (
                <StepCard
                    title="What did you observe?"
                    description="Select what best describes what you saw. You can pick more than one."
                >
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                        {OBSERVATIONS.map((o) => (
                            <Choice
                                key={o.id}
                                selected={form.observations.includes(o.id)}
                                onClick={() => toggleObservation(o.id)}
                                testId={`observation-${o.id}`}
                            >
                                <div className="font-medium">{o.label}</div>
                                <div className="text-xs text-muted mt-1">
                                    {o.hint}
                                </div>
                            </Choice>
                        ))}
                    </div>
                    {form.observations.includes("other") && (
                        <div className="animate-in fade-in slide-in-from-top-2 duration-200">
                            <label className="block">
                                <span className="text-xs font-medium text-secondary">
                                    Please describe what you observed
                                </span>
                                <textarea
                                    data-testid="report-other-text"
                                    value={form.otherText}
                                    onChange={(e) => set({ otherText: e.target.value })}
                                    rows={3}
                                    autoFocus
                                    placeholder="Describe the concern in a few words…"
                                    className="mt-1.5 w-full rounded-xl border border-primary/40 bg-background px-3 py-2.5 text-sm focus:outline-none focus:ring-2 focus:ring-primary/40 resize-none"
                                />
                            </label>
                        </div>
                    )}
                    <PrivacyNote>
                        You do not need to decide whether it is trafficking,
                        abuse or exploitation. Describe only what you saw —
                        trained humans handle the rest.
                    </PrivacyNote>
                </StepCard>
            )}

            {step === 3 && (
                <StepCard
                    title="What can you tell us?"
                    description="Approximate details are fine. Do not approach the child to check."
                >
                    <div>
                        <div className="text-xs font-medium text-secondary mb-2">
                            Approximate age
                        </div>
                        <div className="grid grid-cols-2 sm:grid-cols-5 gap-2">
                            {AGE_BANDS.map((a) => (
                                <Choice
                                    key={a}
                                    selected={form.ageBand === a}
                                    onClick={() => set({ ageBand: a })}
                                    testId={`age-${a}`}
                                >
                                    <div className="text-sm text-center">{a}</div>
                                </Choice>
                            ))}
                        </div>
                    </div>
                    <div>
                        <div className="text-xs font-medium text-secondary mb-2">
                            Number of children
                        </div>
                        <div className="grid grid-cols-4 gap-2">
                            {CHILD_COUNTS.map((n) => (
                                <Choice
                                    key={n}
                                    selected={form.childCount === n}
                                    onClick={() => set({ childCount: n })}
                                    testId={`count-${n}`}
                                >
                                    <div className="text-sm text-center">{n}</div>
                                </Choice>
                            ))}
                        </div>
                    </div>
                    <div>
                        <div className="text-xs font-medium text-secondary mb-2">
                            Is the child still present?
                        </div>
                        <div className="grid grid-cols-3 gap-2">
                            {YES_NO_UNSURE.map((n) => (
                                <Choice
                                    key={n}
                                    selected={form.stillPresent === n}
                                    onClick={() => set({ stillPresent: n })}
                                    testId={`still-${n}`}
                                >
                                    <div className="text-sm text-center">{n}</div>
                                </Choice>
                            ))}
                        </div>
                    </div>
                    <div>
                        <div className="text-xs font-medium text-secondary mb-2">
                            Can you safely stay nearby until help arrives?
                        </div>
                        <div className="grid grid-cols-2 gap-2">
                            {YES_NO.map((n) => (
                                <Choice
                                    key={n}
                                    selected={form.canStay === n}
                                    onClick={() => set({ canStay: n })}
                                    testId={`stay-${n}`}
                                >
                                    <div className="text-sm text-center">{n}</div>
                                </Choice>
                            ))}
                        </div>
                        <p className="text-xs text-muted mt-2">
                            Staying is optional. Your safety comes first.
                        </p>
                    </div>
                </StepCard>
            )}

            {step === 4 && (
                <StepCard
                    title="Supporting information"
                    description="Add a note or photo only if it is safe to do so. Both are optional."
                >
                    <label className="rounded-xl border-2 border-dashed border-border bg-background p-6 flex flex-col items-center justify-center gap-2 text-center cursor-pointer hover:border-primary/40 transition-colors">
                        <span className="grid place-items-center h-10 w-10 rounded-full bg-soft-teal text-primary">
                            {form.photoName ? (
                                <Camera className="h-5 w-5" />
                            ) : (
                                <ImagePlus className="h-5 w-5" />
                            )}
                        </span>
                        <span className="text-sm font-medium text-foreground">
                            {form.photoName
                                ? form.photoName
                                : "Upload a photo (optional)"}
                        </span>
                        <span className="text-xs text-muted">
                            Only share a photo if it is safe to collect.
                        </span>
                        <input
                            type="file"
                            accept="image/*"
                            data-testid="report-photo"
                            className="hidden"
                            onChange={(e) => {
                                const file = e.target.files?.[0] || null;
                                setPhotoFile(file);
                                set({ photoName: file?.name ?? "" });
                            }}
                        />
                    </label>
                    <label className="block">
                        <span className="text-xs font-medium text-secondary">
                            Additional notes (optional)
                        </span>
                        <textarea
                            data-testid="report-notes"
                            value={form.notes}
                            onChange={(e) => set({ notes: e.target.value })}
                            rows={4}
                            placeholder="Anything else that might help the responder understand the situation"
                            className="mt-1.5 w-full rounded-xl border border-border bg-background px-3 py-2.5 text-sm focus:outline-none focus:ring-2 focus:ring-primary/40 resize-none"
                        />
                    </label>
                    <div>
                        <span className="text-xs font-medium text-secondary block mb-1.5">
                            Additional support needed after PCRN verification (optional)
                        </span>
                        <p className="text-xs text-muted mb-2.5">
                            A trained PCRN responder always verifies first before any organization receives case details.
                        </p>
                        <div className="flex flex-wrap gap-2">
                            {[
                                { id: "NGO", label: "Child Welfare NGO" },
                                { id: "HOSPITAL", label: "Medical / Hospital" },
                                { id: "POLICE", label: "Police Support" },
                            ].map((opt) => {
                                const selected = (form.extraAssistance || []).includes(opt.id);
                                return (
                                    <button
                                        key={opt.id}
                                        type="button"
                                        data-testid={`assist-${opt.id.toLowerCase()}`}
                                        onClick={() =>
                                            set({
                                                extraAssistance: selected
                                                    ? form.extraAssistance.filter((x) => x !== opt.id)
                                                    : [...(form.extraAssistance || []), opt.id],
                                            })
                                        }
                                        className={cn(
                                            "rounded-full border px-3.5 py-1.5 text-xs font-medium transition-colors",
                                            selected
                                                ? "border-primary bg-soft-teal text-primary"
                                                : "border-border bg-card text-secondary hover:bg-accent"
                                        )}
                                    >
                                        {opt.label}
                                    </button>
                                );
                            })}
                        </div>
                    </div>
                    <PrivacyNote>
                        Only share information that can be safely collected. Do
                        not put yourself or the child at risk.
                    </PrivacyNote>
                </StepCard>
            )}

            {step === 5 && (
                <StepCard
                    title="How urgent is this situation?"
                    description="Choose Immediate Danger only if there is imminent physical or medical risk. Select Urgent Concern for time-sensitive situations needing prioritized review."
                >
                    <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                        {["IMMEDIATE", "URGENT", "STANDARD"].map((levelKey) => {
                            const cfg = EMERGENCY_LEVELS[levelKey];
                            const selected = normalizedEmergency === levelKey;
                            return (
                                <Choice
                                    key={levelKey}
                                    selected={selected}
                                    onClick={() =>
                                        set({
                                            emergency: levelKey,
                                            cannotCallEmergency:
                                                levelKey === "IMMEDIATE" ? form.cannotCallEmergency : false,
                                        })
                                    }
                                    testId={`emergency-${levelKey.toLowerCase()}`}
                                    tone={cfg.tone}
                                >
                                    <div className="flex items-center gap-2 font-medium">
                                        {levelKey === "IMMEDIATE" && <ShieldAlert className="h-4 w-4" />}
                                        {cfg.label}
                                    </div>
                                    <p className="text-xs opacity-80 mt-1 leading-relaxed">
                                        {cfg.hint}
                                    </p>
                                </Choice>
                            );
                        })}
                    </div>

                    {normalizedEmergency === "URGENT" && (
                        <div
                            data-testid="urgent-panel"
                            className="rounded-xl border border-pending/35 bg-pending/10 p-4 text-xs sm:text-sm text-secondary"
                        >
                            <span className="font-semibold text-foreground block mb-1">
                                Priority PCRN Level 1 Verification Queue
                            </span>
                            Urgent concerns are prioritized ahead of standard observations in responder dispatch without triggering an immediate-danger emergency override.
                        </div>
                    )}

                    {normalizedEmergency === "IMMEDIATE" && (
                        <div className="space-y-3">
                            <div
                                data-testid="emergency-panel"
                                className="rounded-xl border border-emergency/30 bg-emergency/10 p-4 flex gap-3"
                            >
                                <span className="grid place-items-center h-9 w-9 rounded-lg bg-emergency text-white shrink-0">
                                    <AlertOctagon className="h-4 w-4" />
                                </span>
                                <div>
                                    <div className="font-semibold text-emergency">
                                        Immediate danger reported
                                    </div>
                                    <ul className="mt-1 text-sm text-secondary space-y-1 list-disc pl-4">
                                        <li>
                                            Call local emergency services (112 / 1098) immediately
                                            if it is safe to do so.
                                        </li>
                                        <li>
                                            Do not approach or confront anyone
                                            involved.
                                        </li>
                                        <li>
                                            PCRN Level 2 & coordinators are alerted immediately upon
                                            submission without waiting for ordinary timeouts.
                                        </li>
                                    </ul>
                                </div>
                            </div>
                            <label className="flex items-start gap-3 rounded-xl border border-emergency/25 bg-card p-3.5 cursor-pointer">
                                <input
                                    type="checkbox"
                                    data-testid="emergency-cannot-call"
                                    checked={Boolean(form.cannotCallEmergency)}
                                    onChange={(e) => set({ cannotCallEmergency: e.target.checked })}
                                    className="mt-0.5 h-4 w-4 rounded accent-emergency"
                                />
                                <span className="text-xs sm:text-sm text-foreground leading-snug">
                                    I cannot safely call 112/1098 right now — alert PCRN coordinators
                                </span>
                            </label>
                            <EmergencyGuidanceCard state={form.state} district={form.district} />
                        </div>
                    )}
                </StepCard>
            )}

            {step === 6 && (
                <StepCard
                    title="Review your report"
                    description="Take a moment to verify the details before submitting."
                >
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 text-sm">
                        <SummaryRow label="Location">
                            <div>{form.area || form.location || "Area label not added"}</div>
                            <div className="text-xs text-muted mt-1 flex flex-wrap items-center gap-1.5">
                                <span>{formatCoordinates(form.latitude, form.longitude)}</span>
                                <ToneBadge tone={form.locationSource === "GPS" ? "verified" : "info"}>
                                    {formatLocationSourceLabel(
                                        form.locationSource,
                                        form.locationSelectionMethod,
                                    )}
                                </ToneBadge>
                            </div>
                        </SummaryRow>
                        <SummaryRow label="Observation">
                            {form.observations
                                .map(
                                    (id) =>
                                        id === "other" && form.otherText
                                            ? `Other: ${form.otherText}`
                                            : OBSERVATIONS.find((o) => o.id === id)?.label
                                )
                                .join(", ") || "—"}
                        </SummaryRow>
                        <SummaryRow label="Child information">
                            {`${form.childCount || "?"} child · ${
                                form.ageBand || "unknown age"
                            } · present: ${
                                form.stillPresent || "—"
                            } · can stay: ${form.canStay || "—"}`}
                        </SummaryRow>
                        <SummaryRow label="Supporting">
                            {form.photoName ? `Photo attached (${form.photoName})` : "No photo"}
                            {form.notes ? " · Notes added" : ""}
                        </SummaryRow>
                        <SummaryRow label="Emergency Priority">
                            {normalizedEmergency
                                ? EMERGENCY_LEVELS[normalizedEmergency].label
                                : "Standard Observation"}
                        </SummaryRow>
                    </div>
                    <PrivacyNote>
                        Your identity as the reporter is not shared with
                        community responders. Sensitive details are shared only
                        with authorized responders and organizations.
                    </PrivacyNote>
                </StepCard>
            )}

            {/* Nav controls — sticky on mobile so they float above bottom nav */}
            <div className="sticky bottom-0 z-20 -mx-4 sm:mx-0 px-4 sm:px-0 py-3 sm:py-0 sm:static bg-background/95 sm:bg-transparent backdrop-blur sm:backdrop-blur-none border-t border-border sm:border-0 flex items-center justify-between gap-3 pt-3">
                <button
                    type="button"
                    onClick={prev}
                    data-testid="report-back-btn"
                    className="inline-flex items-center gap-1.5 text-sm font-medium text-secondary hover:text-foreground active:scale-[0.97] transition-all"
                >
                    <ArrowLeft className="h-4 w-4" />
                    Back
                </button>
                <div className="flex items-center gap-2">
                    <button
                        type="button"
                        onClick={handleSaveDraft}
                        data-testid="report-save-draft-btn"
                        className="inline-flex items-center gap-2 rounded-full border border-border bg-card hover:bg-accent text-foreground px-4 py-2.5 text-sm font-medium transition-all active:scale-[0.97]"
                    >
                        <Save className="h-4 w-4" /> Save draft
                    </button>
                    {step < STEPS.length ? (
                        <button
                            type="button"
                            onClick={next}
                            disabled={!canProceed}
                            data-testid="report-next-btn"
                            className={cn(
                                "inline-flex items-center gap-2 rounded-full px-5 py-2.5 text-sm font-medium transition-all active:scale-[0.97]",
                                canProceed
                                    ? "bg-primary hover:bg-primary-hover text-primary-foreground"
                                    : "bg-muted text-muted-foreground cursor-not-allowed"
                            )}
                        >
                            Continue <ArrowRight className="h-4 w-4" />
                        </button>
                    ) : (
                        <button
                            type="button"
                            onClick={submit}
                            disabled={isSubmitting}
                            data-testid="report-submit-btn"
                            className="inline-flex items-center gap-2 rounded-full bg-primary hover:bg-primary-hover text-primary-foreground px-6 py-2.5 text-sm font-medium active:scale-[0.97] transition-all"
                        >
                            {isSubmitting ? "Submitting…" : "Submit report"} <ArrowRight className="h-4 w-4" />
                        </button>
                    )}
                </div>
            </div>

            <div className="flex items-center gap-2 text-xs text-muted">
                <Info className="h-3.5 w-3.5" />
                Nirikshan never asks citizens to make legal or clinical
                determinations.
            </div>
        </div>
    );
}

function SummaryRow({ label, children }) {
    return (
        <div className="rounded-xl border border-border bg-background p-4">
            <div className="text-[11px] uppercase tracking-wider text-muted font-semibold">
                {label}
            </div>
            <div className="text-sm text-foreground mt-1 leading-snug">
                {children || "—"}
            </div>
        </div>
    );
}
