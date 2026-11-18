import React, { useEffect, useState } from "react";
import { useNavigate } from "react-router-dom";
import { toast } from "sonner";
import {
    ShieldCheck,
    User,
    Mail,
    Phone,
    MapPin,
    Lock,
    Check,
    CheckCircle2,
    ChevronsUpDown,
    ArrowRight,
    Loader2,
} from "lucide-react";
import { useRole } from "@/lib/role";
import { sendOtp, verifyOtp } from "@/lib/onboarding";
import {
    isOnboardingComplete,
    saveOnboardingProfile,
    clearOnboarding,
} from "@/lib/onboardingStore";
import { cn } from "@/lib/utils";
import { STATES, getDistricts } from "@/lib/locationData";
import { Popover, PopoverTrigger, PopoverContent } from "@/components/ui/popover";
import {
    Command,
    CommandInput,
    CommandList,
    CommandEmpty,
    CommandGroup,
    CommandItem,
} from "@/components/ui/command";

// Placeholder identity — replace with the Google profile once auth is wired.
const GOOGLE_PROFILE = {
    name: "Aarav Sharma",
    email: "aarav.sharma@gmail.com",
};

const PHONE_REGEX = /^[6-9]\d{9}$/;
const DEFAULT_STATE = "Maharashtra";

function FieldLabel({ htmlFor, children }) {
    return (
        <label
            htmlFor={htmlFor}
            className="flex items-center gap-1.5 text-xs font-medium text-secondary"
        >
            {children}
        </label>
    );
}

function ReadOnlyField({ icon: Icon, label, value }) {
    return (
        <div className="flex items-center justify-between gap-3 rounded-xl border border-border bg-background px-3.5 py-2.5">
            <div className="flex min-w-0 items-center gap-2.5">
                <Icon className="h-4 w-4 shrink-0 text-muted" />
                <div className="min-w-0">
                    <div className="text-[10px] font-semibold uppercase tracking-wider text-muted">
                        {label}
                    </div>
                    <div className="truncate text-sm font-medium text-foreground">
                        {value}
                    </div>
                </div>
            </div>
            <span className="shrink-0 rounded-full bg-soft-teal px-2 py-0.5 text-[10px] font-semibold text-primary">
                from Google
            </span>
        </div>
    );
}

export default function Onboarding() {
    const navigate = useNavigate();
    const { setRole } = useRole();

    const [name, setName] = useState(GOOGLE_PROFILE.name);
    const [nameTouched, setNameTouched] = useState(false);
    const [phone, setPhone] = useState("");
    const [phoneTouched, setPhoneTouched] = useState(false);
    const [otpSent, setOtpSent] = useState(false);
    const [otp, setOtp] = useState("");
    const [phoneVerified, setPhoneVerified] = useState(false);
    const [resendTimer, setResendTimer] = useState(0);
    const [stateName, setStateName] = useState(DEFAULT_STATE);
    const [stateOpen, setStateOpen] = useState(false);
    const [district, setDistrict] = useState("");
    const [districtOpen, setDistrictOpen] = useState(false);

    const [isSending, setIsSending] = useState(false);
    const [isVerifying, setIsVerifying] = useState(false);
    const [isSaving, setIsSaving] = useState(false);

    const nameValid = name.trim().length >= 2;
    const phoneValid = PHONE_REGEX.test(phone);
    const districts = getDistricts(stateName);

    // Returning citizens never see onboarding again unless requested (?force=true or ?reset=true).
    useEffect(() => {
        const search = new URLSearchParams(window.location.search);
        if (search.get("force") === "true" || search.get("reset") === "true") {
            clearOnboarding();
            return;
        }
        // Only bounce to home if the profile was actually marked complete in localStorage
        if (window.localStorage.getItem("onboardingComplete") === "true") {
            navigate("/", { replace: true });
        }
    }, [navigate]);

    // 30-second resend countdown.
    useEffect(() => {
        if (resendTimer === 0) return;
        const id = setTimeout(
            () => setResendTimer((t) => Math.max(0, t - 1)),
            1000
        );
        return () => clearTimeout(id);
    }, [resendTimer]);

    const resetVerification = () => {
        setOtpSent(false);
        setOtp("");
        setPhoneVerified(false);
        setResendTimer(0);
    };

    const handlePhoneChange = (e) => {
        const digits = e.target.value.replace(/\D/g, "").slice(0, 10);
        setPhone(digits);
        if (otpSent || phoneVerified) resetVerification();
    };

    const handleStateSelect = (nextState) => {
        setStateName(nextState);
        setDistrict("");
        setDistrictOpen(false);
        setStateOpen(false);
    };

    const handleSendOtp = async () => {
        setPhoneTouched(true);
        if (!phoneValid) return;

        setIsSending(true);
        try {
            await sendOtp(phone);
            setOtpSent(true);
            setOtp("");
            setPhoneVerified(false);
            setResendTimer(30);
            toast.success("OTP sent. Enter the 6-digit code.");
        } catch (err) {
            toast.error("Couldn't send the OTP. Please try again.");
        } finally {
            setIsSending(false);
        }
    };

    const handleVerifyOtp = async () => {
        if (otp.length !== 6) return;

        setIsVerifying(true);
        try {
            const result = await verifyOtp(phone, otp);
            if (result.success) {
                setPhoneVerified(true);
                toast.success("Phone number verified.");
            } else {
                toast.error("Invalid OTP. Enter any 6 digits for now.");
            }
        } catch (err) {
            toast.error("Verification failed. Please try again.");
        } finally {
            setIsVerifying(false);
        }
    };

    const handleContinue = () => {
        if (!nameValid || !phoneVerified || !stateName || !district) return;

        setIsSaving(true);
        const saved = saveOnboardingProfile({
            name: name.trim(),
            phone,
            state: stateName,
            district,
        });
        setIsSaving(false);

        if (!saved) {
            toast.error("Couldn't save your profile. Please try again.");
            return;
        }

        setRole("citizen");
        toast.success("Profile saved. Welcome to Nirikshan.");
        navigate("/");
    };

    const canContinue =
        nameValid &&
        phoneVerified &&
        Boolean(stateName) &&
        Boolean(district) &&
        !isSaving;
    const sendLabel = isSending
        ? "Sending…"
        : otpSent && resendTimer > 0
            ? `Resend in ${resendTimer}s`
            : otpSent
                ? "Resend OTP"
                : "Send OTP";
    const sendDisabled = isSending || !phoneValid || (otpSent && resendTimer > 0);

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
                    <span className="grid h-10 w-10 place-items-center rounded-xl bg-primary text-primary-foreground shadow-soft">
                        <ShieldCheck className="h-5 w-5" />
                    </span>
                    <div className="leading-tight">
                        <div className="font-display text-lg font-semibold text-foreground">
                            Nirikshan
                        </div>
                        <div className="text-[10px] uppercase tracking-[0.16em] text-muted">
                            Citizen setup
                        </div>
                    </div>
                </div>

                <div className="animate-in fade-in-0 slide-in-from-bottom-4 duration-500 ease-out">
                    <div className="mb-6">
                        <h1 className="font-display text-3xl font-bold tracking-tight text-foreground sm:text-4xl">
                            Almost there
                        </h1>
                        <p className="mt-2 text-sm leading-relaxed text-secondary sm:text-base">
                            Two quick details so we can verify you and route reports
                            to the right place.
                        </p>
                    </div>

                    <div className="space-y-6 rounded-3xl border border-border/60 bg-card/70 p-6 shadow-2xl shadow-foreground/10 backdrop-blur-[16px] sm:p-8">
                        {/* Google identity */}
                        <div className="space-y-3">
                            <div className="text-[11px] font-semibold uppercase tracking-[0.14em] text-muted">
                                Your Google account
                            </div>
                            <div className="space-y-2">
                                <FieldLabel htmlFor="onboarding-name">
                                    <User className="h-3.5 w-3.5 text-muted" />
                                    Full name
                                </FieldLabel>
                                <input
                                    id="onboarding-name"
                                    type="text"
                                    autoComplete="name"
                                    value={name}
                                    onChange={(e) => setName(e.target.value)}
                                    onBlur={() => setNameTouched(true)}
                                    placeholder="Your full name"
                                    data-testid="onboarding-name-input"
                                    className="w-full rounded-xl border border-border bg-background px-3.5 py-2.5 text-sm placeholder:text-muted focus:outline-none focus:ring-2 focus:ring-primary/40"
                                />
                                {nameTouched && !nameValid && (
                                    <p className="text-xs text-emergency">
                                        Enter at least 2 characters.
                                    </p>
                                )}
                            </div>
                            <ReadOnlyField
                                icon={Mail}
                                label="Email address"
                                value={GOOGLE_PROFILE.email}
                            />
                        </div>

                        {/* Phone + OTP */}
                        <div className="space-y-2">
                            <FieldLabel htmlFor="onboarding-phone">
                                <Phone className="h-3.5 w-3.5 text-muted" />
                                Phone number
                            </FieldLabel>

                            <div className="flex flex-col gap-2 sm:flex-row">
                                <div className="flex flex-1 items-stretch">
                                    <span className="inline-flex items-center rounded-l-xl border border-r-0 border-border bg-accent px-3 text-sm font-medium text-secondary">
                                        +91
                                    </span>
                                    <input
                                        id="onboarding-phone"
                                        type="tel"
                                        inputMode="numeric"
                                        autoComplete="tel-national"
                                        value={phone}
                                        onChange={handlePhoneChange}
                                        onBlur={() => setPhoneTouched(true)}
                                        maxLength={10}
                                        placeholder="98765 43210"
                                        data-testid="onboarding-phone-input"
                                        className="w-full rounded-r-xl border border-border bg-background px-3.5 py-2.5 text-sm tracking-wide placeholder:text-muted focus:outline-none focus:ring-2 focus:ring-primary/40"
                                    />
                                </div>
                                <button
                                    type="button"
                                    onClick={handleSendOtp}
                                    disabled={sendDisabled}
                                    data-testid="onboarding-send-otp"
                                    className="inline-flex items-center justify-center rounded-full bg-primary px-5 py-2.5 text-sm font-medium text-primary-foreground shadow-soft transition-all duration-200 hover:-translate-y-px hover:bg-primary-hover hover:shadow-md focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-card active:translate-y-0 disabled:cursor-not-allowed disabled:opacity-50 disabled:hover:translate-y-0"
                                >
                                    {sendLabel}
                                </button>
                            </div>

                            {phoneTouched && phone.length > 0 && !phoneValid && (
                                <p className="text-xs text-emergency">
                                    Enter a valid 10-digit Indian mobile number.
                                </p>
                            )}
                            {phoneVerified && (
                                <p className="flex items-center gap-1.5 text-xs font-medium text-verified">
                                    <CheckCircle2 className="h-3.5 w-3.5" />
                                    Phone number verified
                                </p>
                            )}
                        </div>

                        {/* OTP */}
                        {otpSent && !phoneVerified && (
                            <div className="animate-in fade-in-0 slide-in-from-top-2 space-y-2 duration-300">
                                <FieldLabel htmlFor="onboarding-otp">
                                    <Lock className="h-3.5 w-3.5 text-muted" />
                                    Enter 6-digit OTP
                                </FieldLabel>
                                <div className="flex flex-col gap-2 sm:flex-row">
                                    <input
                                        id="onboarding-otp"
                                        type="text"
                                        inputMode="numeric"
                                        autoComplete="one-time-code"
                                        value={otp}
                                        onChange={(e) =>
                                            setOtp(
                                                e.target.value
                                                    .replace(/\D/g, "")
                                                    .slice(0, 6)
                                            )
                                        }
                                        maxLength={6}
                                        placeholder="••••••"
                                        data-testid="onboarding-otp-input"
                                        className="w-full flex-1 rounded-xl border border-border bg-background px-3.5 py-2.5 text-center text-lg tracking-[0.5em] placeholder:tracking-[0.5em] placeholder:text-muted focus:outline-none focus:ring-2 focus:ring-primary/40"
                                    />
                                    <button
                                        type="button"
                                        onClick={handleVerifyOtp}
                                        disabled={otp.length !== 6 || isVerifying}
                                        data-testid="onboarding-verify-otp"
                                        className="inline-flex items-center justify-center gap-2 rounded-full bg-primary px-5 py-2.5 text-sm font-medium text-primary-foreground shadow-soft transition-all duration-200 hover:-translate-y-px hover:bg-primary-hover hover:shadow-md focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-card active:translate-y-0 disabled:cursor-not-allowed disabled:opacity-50 disabled:hover:translate-y-0"
                                    >
                                        {isVerifying ? (
                                            <Loader2 className="h-4 w-4 animate-spin" />
                                        ) : (
                                            "Verify"
                                        )}
                                    </button>
                                </div>
                                <p className="text-[11px] text-muted">
                                    {resendTimer > 0
                                        ? `Didn't get it? You can resend in ${resendTimer}s.`
                                        : "Didn't get it? Tap Resend OTP above."}
                                </p>
                            </div>
                        )}

                        {/* Location */}
                        <div className="space-y-3">
                            <div className="space-y-2">
                                <FieldLabel htmlFor="onboarding-state">
                                    <MapPin className="h-3.5 w-3.5 text-muted" />
                                    State
                                </FieldLabel>
                                <Popover open={stateOpen} onOpenChange={setStateOpen}>
                                    <PopoverTrigger asChild>
                                        <button
                                            type="button"
                                            id="onboarding-state"
                                            data-testid="onboarding-state-trigger"
                                            aria-expanded={stateOpen}
                                            className="flex w-full items-center justify-between gap-2 rounded-xl border border-border bg-background px-3.5 py-2.5 text-left text-sm transition-colors hover:bg-accent/50 focus:outline-none focus:ring-2 focus:ring-primary/40"
                                        >
                                            <span
                                                className={cn(
                                                    stateName
                                                        ? "text-foreground"
                                                        : "text-muted"
                                                )}
                                            >
                                                {stateName || "Search states..."}
                                            </span>
                                            <ChevronsUpDown className="h-4 w-4 shrink-0 text-muted" />
                                        </button>
                                    </PopoverTrigger>
                                    <PopoverContent
                                        align="start"
                                        className="w-[var(--radix-popover-trigger-width)] p-0"
                                    >
                                        <Command>
                                            <CommandInput placeholder="Search states..." />
                                            <CommandList>
                                                <CommandEmpty>No state found.</CommandEmpty>
                                                <CommandGroup>
                                                    {STATES.map((s) => (
                                                        <CommandItem
                                                            key={s}
                                                            value={s}
                                                            onSelect={() =>
                                                                handleStateSelect(s)
                                                            }
                                                            className="cursor-pointer py-2"
                                                        >
                                                            <Check
                                                                className={cn(
                                                                    "mr-2 h-4 w-4 text-primary",
                                                                    stateName === s
                                                                        ? "opacity-100"
                                                                        : "opacity-0"
                                                                )}
                                                            />
                                                            {s}
                                                        </CommandItem>
                                                    ))}
                                                </CommandGroup>
                                            </CommandList>
                                        </Command>
                                    </PopoverContent>
                                </Popover>
                            </div>

                            <div className="space-y-2">
                                <FieldLabel htmlFor="onboarding-district">
                                    <MapPin className="h-3.5 w-3.5 text-muted" />
                                    District
                                </FieldLabel>
                                <Popover
                                    open={districtOpen}
                                    onOpenChange={(open) => {
                                        if (!stateName) return;
                                        setDistrictOpen(open);
                                    }}
                                >
                                    <PopoverTrigger asChild>
                                        <button
                                            type="button"
                                            id="onboarding-district"
                                            data-testid="onboarding-district-trigger"
                                            aria-expanded={districtOpen}
                                            disabled={!stateName}
                                            className="flex w-full items-center justify-between gap-2 rounded-xl border border-border bg-background px-3.5 py-2.5 text-left text-sm transition-colors hover:bg-accent/50 focus:outline-none focus:ring-2 focus:ring-primary/40 disabled:cursor-not-allowed disabled:opacity-50 disabled:hover:bg-background"
                                        >
                                            <span
                                                className={cn(
                                                    district
                                                        ? "text-foreground"
                                                        : "text-muted"
                                                )}
                                            >
                                                {district || "Search districts..."}
                                            </span>
                                            <ChevronsUpDown className="h-4 w-4 shrink-0 text-muted" />
                                        </button>
                                    </PopoverTrigger>
                                    <PopoverContent
                                        align="start"
                                        className="w-[var(--radix-popover-trigger-width)] p-0"
                                    >
                                        <Command>
                                            <CommandInput placeholder="Search districts..." />
                                            <CommandList>
                                                <CommandEmpty>No district found.</CommandEmpty>
                                                <CommandGroup>
                                                    {districts.map((d) => (
                                                        <CommandItem
                                                            key={d}
                                                            value={d}
                                                            onSelect={() => {
                                                                setDistrict(d);
                                                                setDistrictOpen(false);
                                                            }}
                                                            className="cursor-pointer py-2"
                                                        >
                                                            <Check
                                                                className={cn(
                                                                    "mr-2 h-4 w-4 text-primary",
                                                                    district === d
                                                                        ? "opacity-100"
                                                                        : "opacity-0"
                                                                )}
                                                            />
                                                            {d}
                                                        </CommandItem>
                                                    ))}
                                                </CommandGroup>
                                            </CommandList>
                                        </Command>
                                    </PopoverContent>
                                </Popover>
                            </div>
                        </div>

                        {/* Continue */}
                        <button
                            type="button"
                            onClick={handleContinue}
                            disabled={!canContinue}
                            data-testid="onboarding-continue"
                            className="inline-flex w-full items-center justify-center gap-2 rounded-full bg-primary px-6 py-3.5 text-sm font-semibold text-primary-foreground shadow-lg shadow-primary/20 transition-all duration-200 hover:-translate-y-px hover:bg-primary-hover hover:shadow-xl hover:shadow-primary/30 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-card active:translate-y-0 disabled:cursor-not-allowed disabled:opacity-50 disabled:hover:translate-y-0"
                        >
                            {isSaving ? (
                                <>
                                    <Loader2 className="h-4 w-4 animate-spin" />
                                    Saving…
                                </>
                            ) : (
                                <>
                                    Continue
                                    <ArrowRight className="h-4 w-4" />
                                </>
                            )}
                        </button>

                        {/* Trust line */}
                        <div className="flex items-start gap-2.5 rounded-2xl border border-border/60 bg-background/60 p-3.5 text-xs leading-relaxed text-secondary backdrop-blur-sm">
                            <Lock className="mt-0.5 h-4 w-4 shrink-0 text-primary" />
                            <span>
                                Your number and location are never shared with anyone
                                you report to.
                            </span>
                        </div>
                    </div>
                </div>
            </div>
        </div>
    );
}
