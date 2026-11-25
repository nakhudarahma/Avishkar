import React, { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { toast } from "sonner";
import { ArrowLeft, ArrowRight, CheckCircle2 } from "lucide-react";
import CitizenOnboardingDetails from "@/components/onboarding/CitizenOnboardingDetails";
import { api } from "@/lib/api";
import { getL1SignupData, saveL1SignupData } from "@/lib/demoStore";
import {
    PHONE_REGEX,
    ProgressBar,
    DigiLockerStep,
    AvailabilityStep,
    EmergencyContactStep,
    CodeOfConductStep,
} from "@/components/onboarding/L1SignupSteps";
import PrototypeDigiLockerBanner from "@/components/PrototypeDigiLockerBanner";

const TOTAL_STEPS = 5;
const TRAVEL_RANGE_TO_KM = {
    "1 km": 1,
    "3 km": 3,
    "5 km": 5,
    "10 km": 10,
    "More than 10 km": 15,
};

export default function L1Signup() {
    const [step, setStep] = useState(1);
    const [detailsComplete, setDetailsComplete] = useState(false);
    const [profileData, setProfileData] = useState(null);
    const [isSubmitting, setIsSubmitting] = useState(false);
    const [submitted, setSubmitted] = useState(false);

    const [digilockerVerifying, setDigilockerVerifying] = useState(false);
    const [digilockerVerified, setDigilockerVerified] = useState(false);

    const [availability, setAvailability] = useState(() => getL1SignupData().availability);
    const [travelRange, setTravelRange] = useState(() => getL1SignupData().travelRange);
    const [emergencyContact, setEmergencyContact] = useState(() => getL1SignupData().emergencyContact);
    const [codeOfConductAgreed, setCodeOfConductAgreed] = useState(() => getL1SignupData().codeOfConductAgreed);

    useEffect(() => {
        saveL1SignupData({ availability });
    }, [availability]);

    useEffect(() => {
        saveL1SignupData({ travelRange });
    }, [travelRange]);

    useEffect(() => {
        saveL1SignupData({ emergencyContact });
    }, [emergencyContact]);

    const handleDigiLockerVerify = () => {
        if (digilockerVerifying || digilockerVerified) return;
        setDigilockerVerifying(true);
        setTimeout(() => {
            setDigilockerVerifying(false);
            setDigilockerVerified(true);
        }, 1200);
    };

    const emergencyPhoneValid = PHONE_REGEX.test(emergencyContact.phone || "");

    const isStepComplete = (() => {
        if (step === 1) return detailsComplete;
        if (step === 2) return digilockerVerified;
        if (step === 3) return availability.length >= 1 && Boolean(travelRange);
        if (step === 4) {
            return (
                Boolean(emergencyContact.name?.trim()) &&
                Boolean(emergencyContact.relationship) &&
                emergencyPhoneValid
            );
        }
        if (step === 5) return codeOfConductAgreed;
        return false;
    })();

    const handleNext = async () => {
        if (!isStepComplete || isSubmitting) return;
        if (step < TOTAL_STEPS) {
            setStep((s) => s + 1);
            return;
        }

        const normalizedAvailability = availability.includes("Anytime")
            ? ["Morning", "Afternoon", "Evening", "Night"]
            : availability.filter((slot) =>
                  ["Morning", "Afternoon", "Evening", "Night"].includes(slot),
              );
        const radiusKm = TRAVEL_RANGE_TO_KM[travelRange] ?? 5;

        setIsSubmitting(true);
        try {
            if (profileData?.name && profileData?.phone && profileData?.district && profileData?.state) {
                await api("/profile", {
                    method: "PATCH",
                    body: JSON.stringify({
                        full_name: profileData.name,
                        mobile_number: profileData.phone,
                        city_district: profileData.district,
                        state: profileData.state,
                    }),
                }).catch(() => {});
            }
            await api("/l1/register", {
                method: "POST",
                body: JSON.stringify({
                    id_type: "Aadhaar",
                    id_number: "DIGILOCKER-PENDING",
                    motivation: "Community child-safety responder application",
                    availability: normalizedAvailability.length
                        ? normalizedAvailability
                        : ["Morning"],
                    response_radius_km: radiusKm,
                    emergency_contact: {
                        name: emergencyContact.name.trim(),
                        relationship: emergencyContact.relationship,
                        phone: emergencyContact.phone.trim(),
                    },
                    code_of_conduct_accepted: true,
                }),
            });
            saveL1SignupData({
                availability,
                travelRange,
                emergencyContact,
                codeOfConductAgreed: true,
            });
            setSubmitted(true);
            toast.success("Level 1 application submitted for coordinator approval.");
        } catch (err) {
            const msg = String(err?.message || "");
            if (msg.toLowerCase().includes("already pending") || msg.toLowerCase().includes("already a verified")) {
                toast.info(msg);
                setSubmitted(true);
            } else {
                toast.error(msg || "Unable to submit Level 1 application.");
            }
        } finally {
            setIsSubmitting(false);
        }
    };

    const handleBack = () => {
        if (step > 1) setStep((s) => s - 1);
    };

    return (
        <div className="relative min-h-dvh w-full overflow-x-hidden bg-background">
            {/* Backdrop */}
            <div
                aria-hidden
                className="pointer-events-none fixed inset-0 z-0 overflow-hidden"
            >
                <div className="absolute inset-0 bg-gradient-to-b from-soft-teal/70 via-background to-background" />
                <div className="absolute -top-32 left-1/2 h-96 w-96 -translate-x-1/2 rounded-full bg-primary/10 blur-3xl" />
                <div className="grain absolute inset-0 opacity-[0.15]" />
            </div>

            <div className="relative z-10 mx-auto flex min-h-dvh w-full max-w-lg flex-col px-4 py-8 sm:px-6 sm:py-10">
                {/* Brand */}
                <div className="mb-6 flex items-center gap-3">
                    <span className="grid h-10 w-10 place-items-center rounded-xl overflow-hidden logo-glow shadow-soft shrink-0">
                        <img src="/icons/icon-192.png" alt="Nirikshan Logo" className="h-full w-full object-cover" />
                    </span>
                    <div className="leading-tight">
                        <div className="font-display text-lg font-semibold text-foreground">
                            Nirikshan
                        </div>
                        <div className="text-[10px] uppercase tracking-[0.16em] text-muted">
                            Level 1 sign-up
                        </div>
                    </div>
                </div>

                <div className="animate-in fade-in-0 slide-in-from-bottom-4 duration-500 ease-out">
                    {submitted ? (
                        <div
                            data-testid="l1-signup-submitted"
                            className="space-y-4 rounded-3xl border border-border/60 bg-card/70 p-6 shadow-2xl shadow-foreground/10 backdrop-blur-[16px] sm:p-8 text-center"
                        >
                            <span className="mx-auto grid h-12 w-12 place-items-center rounded-xl bg-soft-teal text-primary">
                                <CheckCircle2 className="h-6 w-6" />
                            </span>
                            <h2 className="font-display text-xl font-bold tracking-tight text-foreground">
                                Application Submitted — Pending Coordinator Approval
                            </h2>
                            <p className="text-sm leading-relaxed text-secondary">
                                Your Level 1 responder application has been recorded on the server and is awaiting coordinator verification. Your Level 1 dashboard unlocks automatically once approved.
                            </p>
                            <Link
                                to="/profile"
                                className="inline-flex items-center justify-center rounded-full bg-primary hover:bg-primary-hover text-primary-foreground px-6 py-2.5 text-sm font-semibold"
                            >
                                Back to Profile
                            </Link>
                        </div>
                    ) : (
                        <>
                    <div className="mb-6 space-y-4">
                        <div>
                            <h1 className="font-display text-3xl font-bold tracking-tight text-foreground sm:text-4xl">
                                {step === 1 ? "Your details" : "Level 1 sign-up"}
                            </h1>
                            {step === 1 && (
                                <p className="mt-2 text-sm leading-relaxed text-secondary sm:text-base">
                                    Two quick details so we can verify you and route reports
                                    to the right place.
                                </p>
                            )}
                        </div>
                        <ProgressBar step={step} total={TOTAL_STEPS} />
                    </div>

                    <div className="space-y-6 rounded-3xl border border-border/60 bg-card/70 p-6 shadow-2xl shadow-foreground/10 backdrop-blur-[16px] sm:p-8">
                        <PrototypeDigiLockerBanner />

                        {step === 1 && (
                            <CitizenOnboardingDetails
                                onCompleteChange={setDetailsComplete}
                                onProfileChange={setProfileData}
                            />
                        )}

                        {step === 2 && (
                            <DigiLockerStep
                                verified={digilockerVerified}
                                verifying={digilockerVerifying}
                                onVerify={handleDigiLockerVerify}
                            />
                        )}

                        {step === 3 && (
                            <AvailabilityStep
                                availability={availability}
                                onAvailabilityChange={setAvailability}
                                travelRange={travelRange}
                                onTravelRangeChange={setTravelRange}
                            />
                        )}

                        {step === 4 && (
                            <EmergencyContactStep
                                contact={emergencyContact}
                                onChange={setEmergencyContact}
                            />
                        )}

                        {step === 5 && (
                            <CodeOfConductStep
                                agreed={codeOfConductAgreed}
                                onAgreedChange={setCodeOfConductAgreed}
                            />
                        )}

                        {/* Navigation */}
                        <div className="flex items-center justify-between gap-3 pt-2">
                            {step > 1 ? (
                                <button
                                    type="button"
                                    onClick={handleBack}
                                    data-testid="l1-signup-back"
                                    className="inline-flex items-center gap-2 rounded-full border border-border bg-background px-5 py-2.5 text-sm font-medium text-foreground transition-all duration-200 hover:-translate-y-px hover:bg-accent/60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-card active:translate-y-0"
                                >
                                    <ArrowLeft className="h-4 w-4" />
                                    Back
                                </button>
                            ) : (
                                <span />
                            )}

                            <button
                                type="button"
                                onClick={handleNext}
                                disabled={!isStepComplete || isSubmitting}
                                data-testid="l1-signup-next"
                                className="inline-flex items-center justify-center gap-2 rounded-full bg-primary px-6 py-3 text-sm font-semibold text-primary-foreground shadow-lg shadow-primary/20 transition-all duration-200 hover:-translate-y-px hover:bg-primary-hover hover:shadow-xl hover:shadow-primary/30 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-card active:translate-y-0 disabled:cursor-not-allowed disabled:opacity-50 disabled:hover:translate-y-0"
                            >
                                {isSubmitting ? "Submitting…" : step === TOTAL_STEPS ? "Finish" : "Next"}
                                <ArrowRight className="h-4 w-4" />
                            </button>
                        </div>
                    </div>
                        </>
                    )}
                </div>
            </div>
        </div>
    );
}
