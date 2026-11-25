import React, { useEffect, useMemo, useState } from "react";
import { Link } from "react-router-dom";
import { toast } from "sonner";
import {
    ArrowLeft,
    ArrowRight,
    CheckCircle2,
    XCircle,
    Loader2,
    PlayCircle,
    Award,
    BookOpen,
    RotateCcw,
} from "lucide-react";
import CitizenOnboardingDetails from "@/components/onboarding/CitizenOnboardingDetails";
import { api } from "@/lib/api";
import { getL2SignupData, saveL2SignupData } from "@/lib/demoStore";
import {
    PHONE_REGEX,
    ProgressBar,
    DigiLockerStep,
    AvailabilityStep,
    EmergencyContactStep,
} from "@/components/onboarding/L1SignupSteps";
import {
    L2_TRAINING_VIDEOS,
    L2_TRAINING_QUESTIONS,
    L2_TRAINING_PASS_MARK,
} from "@/lib/l2TrainingData";
import {
    L2_CODE_OF_CONDUCT_CAN,
    L2_CODE_OF_CONDUCT_CANNOT,
    L2_CODE_OF_CONDUCT_ALWAYS,
} from "@/lib/l2CodeOfConduct";
import { cn } from "@/lib/utils";
import PrototypeDigiLockerBanner from "@/components/PrototypeDigiLockerBanner";

const TOTAL_STEPS = 6;

function CodeOfConductStep({ agreed, onAgreedChange }) {
    return (
        <div className="space-y-5">
            <div>
                <h2 className="font-display text-xl font-bold tracking-tight text-foreground sm:text-2xl">
                    Code of conduct
                </h2>
            </div>

            <div className="space-y-4">
                <div className="rounded-2xl border border-border bg-background p-4 space-y-3">
                    <div className="text-sm font-semibold text-foreground">You CAN</div>
                    <ul className="space-y-2">
                        {L2_CODE_OF_CONDUCT_CAN.map((item) => (
                            <li key={item} className="flex items-start gap-2.5 text-sm text-foreground">
                                <CheckCircle2 className="h-4 w-4 mt-0.5 shrink-0 text-verified" />
                                <span>{item}</span>
                            </li>
                        ))}
                    </ul>
                </div>

                <div className="rounded-2xl border border-border bg-background p-4 space-y-3">
                    <div className="text-sm font-semibold text-foreground">You CANNOT</div>
                    <ul className="space-y-2">
                        {L2_CODE_OF_CONDUCT_CANNOT.map((item) => (
                            <li key={item} className="flex items-start gap-2.5 text-sm text-foreground">
                                <XCircle className="h-4 w-4 mt-0.5 shrink-0 text-emergency" />
                                <span>{item}</span>
                            </li>
                        ))}
                    </ul>
                </div>

                <div className="rounded-2xl border border-border bg-background p-4 space-y-2">
                    <div className="text-sm font-semibold text-foreground">Always</div>
                    {L2_CODE_OF_CONDUCT_ALWAYS.map((line) => (
                        <p key={line} className="text-sm text-secondary leading-relaxed">
                            {line}
                        </p>
                    ))}
                </div>
            </div>

            <label className="flex items-start gap-3 cursor-pointer">
                <input
                    type="checkbox"
                    checked={agreed}
                    onChange={(e) => onAgreedChange(e.target.checked)}
                    data-testid="l2-code-of-conduct-agree"
                    className="mt-0.5 h-4 w-4 rounded border-border text-primary focus:ring-primary/40"
                />
                <span className="text-sm text-foreground">
                    I have read and agree to the code of conduct
                </span>
            </label>
        </div>
    );
}

function TrainingCertificationStep({ training, onChange }) {
    const [certVerifying, setCertVerifying] = useState(false);
    const [mode, setMode] = useState(() => {
        if (training.hasCertification === "no") {
            return training.assessmentPassed ? "assessment-result" : "training";
        }
        return "choice";
    });
    const [assessmentIndex, setAssessmentIndex] = useState(0);
    const [answers, setAnswers] = useState({});
    const [selectedOption, setSelectedOption] = useState(null);
    const [assessmentResult, setAssessmentResult] = useState(
        training.assessmentPassed && typeof training.assessmentScore === "number"
            ? { score: training.assessmentScore, passed: true }
            : null
    );

    const updateTraining = (patch) => {
        onChange({ ...training, ...patch });
    };

    const watchedSet = useMemo(() => new Set(training.watchedVideoIds || []), [training.watchedVideoIds]);
    const allWatched = L2_TRAINING_VIDEOS.every((v) => watchedSet.has(v.id));

    const handleSelectCertification = (value) => {
        if (value === "yes") {
            updateTraining({
                hasCertification: "yes",
                certificateVerified: false,
                watchedVideoIds: [],
                assessmentPassed: false,
                assessmentScore: null,
            });
            setAssessmentResult(null);
            setMode("choice");
        } else {
            updateTraining({
                hasCertification: "no",
                certificateVerified: false,
                watchedVideoIds: [],
                assessmentPassed: false,
                assessmentScore: null,
            });
            setAssessmentResult(null);
            setAnswers({});
            setAssessmentIndex(0);
            setSelectedOption(null);
            setMode("training");
        }
    };

    const handleVerifyCertificate = () => {
        if (certVerifying || training.certificateVerified) return;
        setCertVerifying(true);
        // TODO: BACKEND: replace this with the real DigiLocker call to upload/verify the Level 2 certification.
        setTimeout(() => {
            setCertVerifying(false);
            updateTraining({ certificateVerified: true });
        }, 1200);
    };

    const handleMarkWatched = (videoId) => {
        if (watchedSet.has(videoId)) return;
        updateTraining({ watchedVideoIds: [...(training.watchedVideoIds || []), videoId] });
    };

    const startAssessment = () => {
        if (!allWatched) return;
        setAnswers({});
        setAssessmentIndex(0);
        setSelectedOption(null);
        setAssessmentResult(null);
        updateTraining({ assessmentPassed: false, assessmentScore: null });
        setMode("assessment");
    };

    const submitAnswer = () => {
        if (selectedOption == null) return;
        const currentQ = L2_TRAINING_QUESTIONS[assessmentIndex];
        const newAnswers = { ...answers, [currentQ.id]: selectedOption };
        setAnswers(newAnswers);
        if (assessmentIndex < L2_TRAINING_QUESTIONS.length - 1) {
            const nextIndex = assessmentIndex + 1;
            setAssessmentIndex(nextIndex);
            setSelectedOption(newAnswers[L2_TRAINING_QUESTIONS[nextIndex].id] ?? null);
            return;
        }
        // Final question answered — compute score
        let correct = 0;
        L2_TRAINING_QUESTIONS.forEach((q) => {
            if (newAnswers[q.id] === q.answerIndex) correct += 1;
        });
        const score = Math.round((correct / L2_TRAINING_QUESTIONS.length) * 100);
        const passed = score >= L2_TRAINING_PASS_MARK;
        setAssessmentResult({ score, passed });
        updateTraining({ assessmentPassed: passed, assessmentScore: score });
        setMode("assessment-result");
    };

    const retryAssessment = () => {
        setAnswers({});
        setAssessmentIndex(0);
        setSelectedOption(null);
        setAssessmentResult(null);
        updateTraining({ assessmentPassed: false, assessmentScore: null });
        setMode("assessment");
    };

    const rewatchVideos = () => {
        setAssessmentResult(null);
        setAnswers({});
        setAssessmentIndex(0);
        setSelectedOption(null);
        updateTraining({ assessmentPassed: false, assessmentScore: null });
        setMode("training");
    };

    // Initial choice view
    if (!training.hasCertification) {
        return (
            <div className="space-y-5">
                <div>
                    <h2 className="font-display text-xl font-bold tracking-tight text-foreground sm:text-2xl">
                        Training & certification
                    </h2>
                    <p className="mt-2 text-sm leading-relaxed text-secondary">
                        Do you already have your certification?
                    </p>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <button
                        type="button"
                        onClick={() => handleSelectCertification("yes")}
                        data-testid="l2-cert-choice-yes"
                        className="flex flex-col items-start gap-2 rounded-2xl border border-border bg-background p-4 text-left transition-all duration-200 hover:-translate-y-px hover:border-primary/40 hover:bg-accent/30 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                    >
                        <span className="grid h-10 w-10 place-items-center rounded-xl bg-soft-teal text-primary">
                            <Award className="h-5 w-5" />
                        </span>
                        <span className="text-sm font-semibold text-foreground">Yes</span>
                        <span className="text-xs text-secondary">I already have my certification.</span>
                    </button>

                    <button
                        type="button"
                        onClick={() => handleSelectCertification("no")}
                        data-testid="l2-cert-choice-no"
                        className="flex flex-col items-start gap-2 rounded-2xl border border-border bg-background p-4 text-left transition-all duration-200 hover:-translate-y-px hover:border-primary/40 hover:bg-accent/30 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                    >
                        <span className="grid h-10 w-10 place-items-center rounded-xl bg-soft-teal text-primary">
                            <BookOpen className="h-5 w-5" />
                        </span>
                        <span className="text-sm font-semibold text-foreground">No</span>
                        <span className="text-xs text-secondary">I need to complete the training.</span>
                    </button>
                </div>
            </div>
        );
    }

    // Yes path: upload/verify with DigiLocker
    if (training.hasCertification === "yes") {
        return (
            <div className="space-y-5">
                <div>
                    <h2 className="font-display text-xl font-bold tracking-tight text-foreground sm:text-2xl">
                        Training & certification
                    </h2>
                    <p className="mt-2 text-sm leading-relaxed text-secondary">
                        Upload proof of your certification with DigiLocker.
                    </p>
                </div>

                {!training.certificateVerified ? (
                    <div className="space-y-1.5">
                        <button
                            type="button"
                            onClick={handleVerifyCertificate}
                            disabled={certVerifying}
                            data-testid="l2-cert-digilocker-btn"
                            className="inline-flex w-full items-center justify-center gap-2 rounded-full bg-primary px-6 py-3.5 text-sm font-semibold text-primary-foreground shadow-lg shadow-primary/20 transition-all duration-200 hover:-translate-y-px hover:bg-primary-hover hover:shadow-xl hover:shadow-primary/30 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-card active:translate-y-0 disabled:cursor-not-allowed disabled:opacity-60 disabled:hover:translate-y-0"
                        >
                            {certVerifying ? (
                                <>
                                    <Loader2 className="h-4 w-4 animate-spin" />
                                    Verifying…
                                </>
                            ) : (
                                "Upload proof with DigiLocker"
                            )}
                        </button>
                        <p className="text-center text-[11px] text-muted">Simulated in this prototype.</p>
                    </div>
                ) : (
                    <div
                        data-testid="l2-cert-verified"
                        className="flex items-center gap-3 rounded-2xl border border-verified/30 bg-verified/10 p-4 text-sm font-medium text-verified"
                    >
                        <CheckCircle2 className="h-5 w-5 shrink-0" />
                        <span>Certificate verified</span>
                    </div>
                )}

                <button
                    type="button"
                    onClick={() => handleSelectCertification(null) || updateTraining({ hasCertification: null, certificateVerified: false })}
                    className="text-xs text-muted hover:text-foreground underline underline-offset-2"
                >
                    Change selection
                </button>
            </div>
        );
    }

    // No path
    if (mode === "training") {
        return (
            <div className="space-y-5">
                <div>
                    <h2 className="font-display text-xl font-bold tracking-tight text-foreground sm:text-2xl">
                        Complete the training
                    </h2>
                    <p className="mt-2 text-sm leading-relaxed text-secondary">
                        Watch all videos, then take a short assessment.
                    </p>
                </div>

                <div className="space-y-3">
                    {L2_TRAINING_VIDEOS.map((video) => {
                        const watched = watchedSet.has(video.id);
                        return (
                            <div
                                key={video.id}
                                className="rounded-2xl border border-border bg-background p-4 space-y-3"
                            >
                                <div className="flex items-start justify-between gap-3">
                                    <div className="flex items-start gap-3 min-w-0">
                                        <span className="grid h-10 w-10 shrink-0 place-items-center rounded-xl bg-soft-teal text-primary">
                                            <PlayCircle className="h-5 w-5" />
                                        </span>
                                        <div className="min-w-0">
                                            <div className="text-sm font-semibold text-foreground">
                                                {video.title}
                                            </div>
                                            <div className="text-xs text-muted">{video.duration}</div>
                                        </div>
                                    </div>
                                    {watched && (
                                        <span className="inline-flex items-center gap-1 rounded-full bg-verified/10 px-2 py-0.5 text-[10px] font-semibold text-verified">
                                            <CheckCircle2 className="h-3 w-3" /> Watched
                                        </span>
                                    )}
                                </div>

                                {/* Placeholder player */}
                                <div className="aspect-video w-full rounded-xl border border-border bg-accent/40 grid place-items-center text-xs text-muted">
                                    <div className="flex flex-col items-center gap-2">
                                        <PlayCircle className="h-8 w-8 text-primary/70" />
                                        <span>Video placeholder</span>
                                    </div>
                                </div>

                                {!watched ? (
                                    <button
                                        type="button"
                                        onClick={() => handleMarkWatched(video.id)}
                                        data-testid={`l2-video-watched-${video.id}`}
                                        className="inline-flex items-center justify-center rounded-full border border-border bg-background px-4 py-2 text-sm font-medium text-foreground transition-colors hover:bg-accent/60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                                    >
                                        Mark as watched
                                    </button>
                                ) : (
                                    <button
                                        type="button"
                                        disabled
                                        className="inline-flex items-center justify-center rounded-full border border-border bg-background px-4 py-2 text-sm font-medium text-muted cursor-not-allowed opacity-70"
                                    >
                                        Watched
                                    </button>
                                )}
                            </div>
                        );
                    })}
                </div>

                <button
                    type="button"
                    onClick={startAssessment}
                    disabled={!allWatched}
                    data-testid="l2-start-assessment"
                    className="inline-flex w-full items-center justify-center gap-2 rounded-full bg-primary px-6 py-3 text-sm font-semibold text-primary-foreground shadow-lg shadow-primary/20 transition-all duration-200 hover:-translate-y-px hover:bg-primary-hover hover:shadow-xl hover:shadow-primary/30 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-card disabled:cursor-not-allowed disabled:opacity-50 disabled:hover:translate-y-0"
                >
                    Start assessment
                    <ArrowRight className="h-4 w-4" />
                </button>

                <button
                    type="button"
                    onClick={() => updateTraining({ hasCertification: null, certificateVerified: false, watchedVideoIds: [], assessmentPassed: false, assessmentScore: null })}
                    className="text-xs text-muted hover:text-foreground underline underline-offset-2"
                >
                    Change selection
                </button>
            </div>
        );
    }

    if (mode === "assessment") {
        const currentQ = L2_TRAINING_QUESTIONS[assessmentIndex];
        const qNumber = assessmentIndex + 1;
        return (
            <div className="space-y-5">
                <div>
                    <h2 className="font-display text-xl font-bold tracking-tight text-foreground sm:text-2xl">
                        Assessment
                    </h2>
                    <p className="mt-1 text-sm text-secondary">
                        Question {qNumber} of {L2_TRAINING_QUESTIONS.length}
                    </p>
                </div>

                <div className="rounded-2xl border border-border bg-background p-4 space-y-4">
                    <p className="text-sm font-medium text-foreground">{currentQ.question}</p>
                    <div className="space-y-2">
                        {currentQ.options.map((opt, idx) => {
                            const selected = selectedOption === idx;
                            return (
                                <button
                                    key={idx}
                                    type="button"
                                    onClick={() => setSelectedOption(idx)}
                                    data-testid={`l2-assessment-option-${idx}`}
                                    className={cn(
                                        "w-full text-left rounded-xl border px-3.5 py-2.5 text-sm transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
                                        selected
                                            ? "border-primary bg-primary/10 text-foreground"
                                            : "border-border bg-card hover:bg-accent/40 text-foreground"
                                    )}
                                >
                                    {opt}
                                </button>
                            );
                        })}
                    </div>
                </div>

                <button
                    type="button"
                    onClick={submitAnswer}
                    disabled={selectedOption == null}
                    data-testid="l2-assessment-submit"
                    className="inline-flex w-full items-center justify-center gap-2 rounded-full bg-primary px-6 py-3 text-sm font-semibold text-primary-foreground shadow-lg shadow-primary/20 transition-all duration-200 hover:-translate-y-px hover:bg-primary-hover hover:shadow-xl hover:shadow-primary/30 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-card disabled:cursor-not-allowed disabled:opacity-50 disabled:hover:translate-y-0"
                >
                    {assessmentIndex === L2_TRAINING_QUESTIONS.length - 1 ? "Submit" : "Next question"}
                    <ArrowRight className="h-4 w-4" />
                </button>
            </div>
        );
    }

    if (mode === "assessment-result" && assessmentResult) {
        const { score, passed } = assessmentResult;
        if (passed) {
            return (
                <div className="space-y-5">
                    <div>
                        <h2 className="font-display text-xl font-bold tracking-tight text-foreground sm:text-2xl">
                            Assessment passed
                        </h2>
                    </div>
                    <div
                        data-testid="l2-assessment-pass"
                        className="flex items-start gap-3 rounded-2xl border border-verified/30 bg-verified/10 p-4"
                    >
                        <CheckCircle2 className="h-5 w-5 shrink-0 text-verified mt-0.5" />
                        <div>
                            <div className="text-sm font-semibold text-verified">Training complete</div>
                            <div className="text-sm text-foreground mt-1">
                                Your score: {score}% (pass mark {L2_TRAINING_PASS_MARK}%)
                            </div>
                        </div>
                    </div>
                </div>
            );
        }

        return (
            <div className="space-y-5">
                <div>
                    <h2 className="font-display text-xl font-bold tracking-tight text-foreground sm:text-2xl">
                        Assessment result
                    </h2>
                </div>
                <div
                    data-testid="l2-assessment-fail"
                    className="rounded-2xl border border-border bg-background p-4 space-y-2"
                >
                    <div className="text-sm font-semibold text-foreground">Your score: {score}%</div>
                    <p className="text-sm text-secondary">
                        You need at least {L2_TRAINING_PASS_MARK}% to pass. You can try again.
                    </p>
                </div>
                <div className="flex flex-col gap-2">
                    <button
                        type="button"
                        onClick={retryAssessment}
                        data-testid="l2-assessment-retry"
                        className="inline-flex w-full items-center justify-center gap-2 rounded-full bg-primary px-6 py-3 text-sm font-semibold text-primary-foreground shadow-lg shadow-primary/20 transition-all duration-200 hover:-translate-y-px hover:bg-primary-hover"
                    >
                        <RotateCcw className="h-4 w-4" /> Try again
                    </button>
                    <button
                        type="button"
                        onClick={rewatchVideos}
                        data-testid="l2-assessment-rewatch"
                        className="inline-flex w-full items-center justify-center gap-2 rounded-full border border-border bg-background px-6 py-3 text-sm font-medium text-foreground hover:bg-accent/60"
                    >
                        Rewatch the videos
                    </button>
                </div>
            </div>
        );
    }

    return null;
}

export default function L2Signup() {
    const [step, setStep] = useState(1);
    const [detailsComplete, setDetailsComplete] = useState(false);
    const [, setProfileData] = useState(null);
    const [isSubmitting, setIsSubmitting] = useState(false);
    const [submitted, setSubmitted] = useState(false);

    const [digilockerVerifying, setDigilockerVerifying] = useState(false);
    const [digilockerVerified, setDigilockerVerified] = useState(false);

    const [availability, setAvailability] = useState(() => getL2SignupData().availability);
    const [travelRange, setTravelRange] = useState(() => getL2SignupData().travelRange);
    const [emergencyContact, setEmergencyContact] = useState(() => getL2SignupData().emergencyContact);
    const [training, setTraining] = useState(() => getL2SignupData().training);
    const [codeOfConductAgreed, setCodeOfConductAgreed] = useState(() => getL2SignupData().codeOfConductAgreed);

    useEffect(() => {
        saveL2SignupData({ availability });
    }, [availability]);

    useEffect(() => {
        saveL2SignupData({ travelRange });
    }, [travelRange]);

    useEffect(() => {
        saveL2SignupData({ emergencyContact });
    }, [emergencyContact]);

    useEffect(() => {
        saveL2SignupData({ training });
    }, [training]);

    const handleDigiLockerVerify = () => {
        if (digilockerVerifying || digilockerVerified) return;
        setDigilockerVerifying(true);
        setTimeout(() => {
            setDigilockerVerifying(false);
            setDigilockerVerified(true);
        }, 1200);
    };

    const emergencyPhoneValid = PHONE_REGEX.test(emergencyContact.phone || "");
    const trainingComplete =
        (training.hasCertification === "yes" && training.certificateVerified) ||
        (training.hasCertification === "no" && training.assessmentPassed);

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
        if (step === 5) return trainingComplete;
        if (step === 6) return codeOfConductAgreed;
        return false;
    })();

    const handleNext = async () => {
        if (!isStepComplete || isSubmitting) return;
        if (step < TOTAL_STEPS) {
            setStep((s) => s + 1);
            return;
        }

        const skills =
            Array.isArray(training?.areas) && training.areas.length > 0
                ? training.areas
                : ["Child Protection"];

        setIsSubmitting(true);
        try {
            await api("/l2/register", {
                method: "POST",
                body: JSON.stringify({
                    skills,
                    has_training: true,
                    training_areas: Array.isArray(training?.areas) ? training.areas : [],
                    certification_name: training?.certName || "",
                    certification_org: training?.certOrg || "",
                    certification_date: training?.certDate || "",
                    assessment_score:
                        typeof training?.assessmentScore === "number"
                            ? training.assessmentScore
                            : 100,
                    code_of_conduct_accepted: true,
                }),
            });
            saveL2SignupData({
                availability,
                travelRange,
                emergencyContact,
                training,
                codeOfConductAgreed: true,
            });
            setSubmitted(true);
            toast.success("Level 2 application submitted for coordinator approval.");
        } catch (err) {
            const msg = String(err?.message || "");
            if (msg.toLowerCase().includes("already pending") || msg.toLowerCase().includes("already a certified")) {
                toast.info(msg);
                setSubmitted(true);
            } else {
                toast.error(msg || "Unable to submit Level 2 application.");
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
                            Level 2 sign-up
                        </div>
                    </div>
                </div>

                <div className="animate-in fade-in-0 slide-in-from-bottom-4 duration-500 ease-out">
                    {submitted ? (
                        <div
                            data-testid="l2-signup-submitted"
                            className="space-y-4 rounded-3xl border border-border/60 bg-card/70 p-6 shadow-2xl shadow-foreground/10 backdrop-blur-[16px] sm:p-8 text-center"
                        >
                            <span className="mx-auto grid h-12 w-12 place-items-center rounded-xl bg-soft-teal text-primary">
                                <CheckCircle2 className="h-6 w-6" />
                            </span>
                            <h2 className="font-display text-xl font-bold tracking-tight text-foreground">
                                Level 2 Application Submitted — Pending Coordinator Approval
                            </h2>
                            <p className="text-sm leading-relaxed text-secondary">
                                Your Level 2 certification and training details have been saved for coordinator verification. Access to the Level 2 dashboard is enabled once approved.
                            </p>
                            <Link
                                to="/l1/profile"
                                className="inline-flex items-center justify-center rounded-full bg-primary hover:bg-primary-hover text-primary-foreground px-6 py-2.5 text-sm font-semibold"
                            >
                                Back to Level 1 Profile
                            </Link>
                        </div>
                    ) : (
                        <>
                    <div className="mb-6 space-y-4">
                        <div>
                            <h1 className="font-display text-3xl font-bold tracking-tight text-foreground sm:text-4xl">
                                {step === 1 ? "Your details" : "Level 2 sign-up"}
                            </h1>
                            {step === 1 && (
                                <p className="mt-2 text-sm leading-relaxed text-secondary sm:text-base">
                                    Two quick details so we can verify you and route reports
                                    to the right place.
                                </p>
                            )}
                        </div>
                        <ProgressBar step={step} total={TOTAL_STEPS} testId="l2-signup-step-label" />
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
                                testIdPrefix="l2"
                            />
                        )}

                        {step === 3 && (
                            <AvailabilityStep
                                availability={availability}
                                onAvailabilityChange={setAvailability}
                                travelRange={travelRange}
                                onTravelRangeChange={setTravelRange}
                                testIdPrefix="l2"
                            />
                        )}

                        {step === 4 && (
                            <EmergencyContactStep
                                contact={emergencyContact}
                                onChange={setEmergencyContact}
                                testIdPrefix="l2"
                            />
                        )}

                        {step === 5 && (
                            <TrainingCertificationStep training={training} onChange={setTraining} />
                        )}
                        {step === 6 && (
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
                                    data-testid="l2-signup-back"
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
                                data-testid="l2-signup-next"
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
