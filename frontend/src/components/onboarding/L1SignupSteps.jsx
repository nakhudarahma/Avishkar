import React, { useState } from "react";
import { CheckCircle2, XCircle, Loader2, User, Phone } from "lucide-react";
import { cn } from "@/lib/utils";
import {
    L1_CODE_OF_CONDUCT_CAN,
    L1_CODE_OF_CONDUCT_CANNOT,
    L1_CODE_OF_CONDUCT_ALWAYS,
} from "@/lib/l1CodeOfConduct";

export const AVAILABILITY_OPTIONS = ["Morning", "Afternoon", "Evening", "Night", "Anytime"];
export const TRAVEL_RANGE_OPTIONS = ["1 km", "3 km", "5 km", "10 km", "More than 10 km"];
export const RELATIONSHIP_OPTIONS = ["Parent", "Spouse", "Sibling", "Friend", "Other"];
export const PHONE_REGEX = /^[6-9]\d{9}$/;

export function ProgressBar({ step, total, testId = "l1-signup-step-label" }) {
    const pct = Math.round((step / total) * 100);
    return (
        <div className="space-y-2">
            <div className="flex items-center justify-between text-xs font-medium text-secondary">
                <span data-testid={testId}>
                    Step {step} of {total}
                </span>
                <span>{pct}%</span>
            </div>
            <div className="h-2 w-full overflow-hidden rounded-full bg-border/60">
                <div
                    className="h-full rounded-full bg-primary transition-all duration-300"
                    style={{ width: `${pct}%` }}
                />
            </div>
        </div>
    );
}

export function DigiLockerStep({ verified, verifying, onVerify, testIdPrefix = "l1" }) {
    return (
        <div className="space-y-5">
            <div>
                <h2 className="font-display text-xl font-bold tracking-tight text-foreground sm:text-2xl">
                    Verify with DigiLocker
                </h2>
                <p className="mt-2 text-sm leading-relaxed text-secondary">
                    We use your Aadhaar through DigiLocker to confirm your identity and that you are 21 or older. It is never shared with anyone you report to.
                </p>
            </div>

            {!verified ? (
                <div className="space-y-1.5">
                    <button
                        type="button"
                        onClick={onVerify}
                        disabled={verifying}
                        data-testid={`${testIdPrefix}-digilocker-verify-btn`}
                        className="inline-flex w-full items-center justify-center gap-2 rounded-full bg-primary px-6 py-3.5 text-sm font-semibold text-primary-foreground shadow-lg shadow-primary/20 transition-all duration-200 hover:-translate-y-px hover:bg-primary-hover hover:shadow-xl hover:shadow-primary/30 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-card active:translate-y-0 disabled:cursor-not-allowed disabled:opacity-60 disabled:hover:translate-y-0"
                    >
                        {verifying ? (
                            <>
                                <Loader2 className="h-4 w-4 animate-spin" />
                                Verifying…
                            </>
                        ) : (
                            "Verify with DigiLocker"
                        )}
                    </button>
                    <p className="text-center text-[11px] text-muted">Simulated in this prototype.</p>
                </div>
            ) : (
                <div
                    data-testid={`${testIdPrefix}-digilocker-verified`}
                    className="flex items-center gap-3 rounded-2xl border border-verified/30 bg-verified/10 p-4 text-sm font-medium text-verified"
                >
                    <CheckCircle2 className="h-5 w-5 shrink-0" />
                    <span>Identity verified</span>
                </div>
            )}
        </div>
    );
}

function Chip({ selected, onClick, children, testId }) {
    return (
        <button
            type="button"
            onClick={onClick}
            data-testid={testId}
            className={cn(
                "rounded-full border px-4 py-2 text-sm font-medium transition-all duration-200 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-card",
                selected
                    ? "border-primary bg-primary text-primary-foreground shadow-sm"
                    : "border-border bg-background text-foreground hover:border-primary/40 hover:bg-accent/50"
            )}
        >
            {children}
        </button>
    );
}

export function AvailabilityStep({
    availability,
    onAvailabilityChange,
    travelRange,
    onTravelRangeChange,
    testIdPrefix = "l1",
}) {
    const toggleAvailability = (option) => {
        if (option === "Anytime") {
            onAvailabilityChange(availability.includes("Anytime") ? [] : ["Anytime"]);
            return;
        }
        const withoutAnytime = availability.filter((a) => a !== "Anytime");
        if (withoutAnytime.includes(option)) {
            onAvailabilityChange(withoutAnytime.filter((a) => a !== option));
        } else {
            onAvailabilityChange([...withoutAnytime, option]);
        }
    };

    return (
        <div className="space-y-6">
            <div>
                <h2 className="font-display text-xl font-bold tracking-tight text-foreground sm:text-2xl">
                    Your availability
                </h2>
            </div>

            <div className="space-y-3">
                <div className="text-sm font-medium text-foreground">
                    When are you usually available?
                </div>
                <div className="flex flex-wrap gap-2">
                    {AVAILABILITY_OPTIONS.map((option) => (
                        <Chip
                            key={option}
                            selected={availability.includes(option)}
                            onClick={() => toggleAvailability(option)}
                            testId={`${testIdPrefix}-availability-${option.toLowerCase()}`}
                        >
                            {option}
                        </Chip>
                    ))}
                </div>
            </div>

            <div className="space-y-3">
                <div className="text-sm font-medium text-foreground">
                    How far are you comfortable going?
                </div>
                <div className="flex flex-wrap gap-2">
                    {TRAVEL_RANGE_OPTIONS.map((option) => (
                        <Chip
                            key={option}
                            selected={travelRange === option}
                            onClick={() => onTravelRangeChange(option)}
                            testId={`${testIdPrefix}-travel-${option.replace(/\s+/g, "-").toLowerCase()}`}
                        >
                            {option}
                        </Chip>
                    ))}
                </div>
            </div>
        </div>
    );
}

export function EmergencyContactStep({ contact, onChange, testIdPrefix = "l1" }) {
    const [touched, setTouched] = useState({ name: false, relationship: false, phone: false });

    const update = (field, value) => {
        onChange({ ...contact, [field]: value });
    };

    const handlePhoneChange = (e) => {
        const digits = e.target.value.replace(/\D/g, "").slice(0, 10);
        update("phone", digits);
    };

    const nameValid = Boolean(contact.name?.trim());
    const relationshipValid = Boolean(contact.relationship);
    const phoneValid = PHONE_REGEX.test(contact.phone || "");

    return (
        <div className="space-y-5">
            <div>
                <h2 className="font-display text-xl font-bold tracking-tight text-foreground sm:text-2xl">
                    Emergency contact
                </h2>
                <p className="mt-2 text-sm leading-relaxed text-secondary">
                    Only used if something happens to you while on a case.
                </p>
            </div>

            <div className="space-y-4">
                <div className="space-y-2">
                    <label htmlFor={`${testIdPrefix}-emergency-name`} className="flex items-center gap-1.5 text-xs font-medium text-secondary">
                        <User className="h-3.5 w-3.5 text-muted" />
                        Full name
                    </label>
                    <input
                        id={`${testIdPrefix}-emergency-name`}
                        type="text"
                        value={contact.name || ""}
                        onChange={(e) => update("name", e.target.value)}
                        onBlur={() => setTouched((t) => ({ ...t, name: true }))}
                        placeholder="Contact's full name"
                        data-testid={`${testIdPrefix}-emergency-name`}
                        className="w-full rounded-xl border border-border bg-background px-3.5 py-2.5 text-sm placeholder:text-muted focus:outline-none focus:ring-2 focus:ring-primary/40"
                    />
                    {touched.name && !nameValid && (
                        <p className="text-xs text-emergency">Full name is required.</p>
                    )}
                </div>

                <div className="space-y-2">
                    <label htmlFor={`${testIdPrefix}-emergency-relationship`} className="text-xs font-medium text-secondary">
                        Relationship
                    </label>
                    <select
                        id={`${testIdPrefix}-emergency-relationship`}
                        value={contact.relationship || ""}
                        onChange={(e) => update("relationship", e.target.value)}
                        onBlur={() => setTouched((t) => ({ ...t, relationship: true }))}
                        data-testid={`${testIdPrefix}-emergency-relationship`}
                        className="w-full rounded-xl border border-border bg-background px-3.5 py-2.5 text-sm text-foreground focus:outline-none focus:ring-2 focus:ring-primary/40"
                    >
                        <option value="" disabled>
                            Select relationship
                        </option>
                        {RELATIONSHIP_OPTIONS.map((opt) => (
                            <option key={opt} value={opt}>
                                {opt}
                            </option>
                        ))}
                    </select>
                    {touched.relationship && !relationshipValid && (
                        <p className="text-xs text-emergency">Relationship is required.</p>
                    )}
                </div>

                <div className="space-y-2">
                    <label htmlFor={`${testIdPrefix}-emergency-phone`} className="flex items-center gap-1.5 text-xs font-medium text-secondary">
                        <Phone className="h-3.5 w-3.5 text-muted" />
                        Phone number
                    </label>
                    <div className="flex items-stretch">
                        <span className="inline-flex items-center rounded-l-xl border border-r-0 border-border bg-accent px-3 text-sm font-medium text-secondary">
                            +91
                        </span>
                        <input
                            id={`${testIdPrefix}-emergency-phone`}
                            type="tel"
                            inputMode="numeric"
                            autoComplete="tel-national"
                            value={contact.phone || ""}
                            onChange={handlePhoneChange}
                            onBlur={() => setTouched((t) => ({ ...t, phone: true }))}
                            maxLength={10}
                            placeholder="98765 43210"
                            data-testid={`${testIdPrefix}-emergency-phone`}
                            className="w-full rounded-r-xl border border-border bg-background px-3.5 py-2.5 text-sm tracking-wide placeholder:text-muted focus:outline-none focus:ring-2 focus:ring-primary/40"
                        />
                    </div>
                    {touched.phone && contact.phone && !phoneValid && (
                        <p className="text-xs text-emergency">Enter a valid 10-digit mobile number.</p>
                    )}
                    {touched.phone && !contact.phone && (
                        <p className="text-xs text-emergency">Phone number is required.</p>
                    )}
                </div>
            </div>
        </div>
    );
}

export function CodeOfConductStep({ agreed, onAgreedChange, testId = "l1-code-of-conduct-agree" }) {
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
                        {L1_CODE_OF_CONDUCT_CAN.map((item) => (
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
                        {L1_CODE_OF_CONDUCT_CANNOT.map((item) => (
                            <li key={item} className="flex items-start gap-2.5 text-sm text-foreground">
                                <XCircle className="h-4 w-4 mt-0.5 shrink-0 text-emergency" />
                                <span>{item}</span>
                            </li>
                        ))}
                    </ul>
                </div>

                <div className="rounded-2xl border border-border bg-background p-4 space-y-2">
                    <div className="text-sm font-semibold text-foreground">Always</div>
                    {L1_CODE_OF_CONDUCT_ALWAYS.map((line) => (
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
                    data-testid={testId}
                    className="mt-0.5 h-4 w-4 rounded border-border text-primary focus:ring-primary/40"
                />
                <span className="text-sm text-foreground">
                    I have read and agree to the code of conduct
                </span>
            </label>
        </div>
    );
}
