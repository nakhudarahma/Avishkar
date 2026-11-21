import React, { useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import {
    ArrowLeft,
    ArrowRight,
    Building2,
    Hash,
    MapPin,
    User,
    Briefcase,
    Phone,
    Lock,
    Check,
    CheckCircle2,
    ChevronsUpDown,
    UploadCloud,
    FileText,
    X,
} from "lucide-react";
import { ProgressBar } from "@/components/onboarding/L1SignupSteps";
import PrototypeDigiLockerBanner, { NGO_VERIFICATION_PROTOTYPE_NOTICE } from "@/components/PrototypeDigiLockerBanner";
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
import { cn } from "@/lib/utils";
import { getNgoSignupData, saveNgoSignupData } from "@/lib/demoStore";

const TOTAL_STEPS = 5;
const PHONE_REGEX = /^[6-9]\d{9}$/;
const SERVICE_OPTIONS = ["Medical", "Shelter", "Legal", "Counselling"];
const RESPONSE_RADIUS_OPTIONS = ["5 km", "10 km", "25 km", "50 km", "More than 50 km"];
const MAX_PROOF_SIZE = 5 * 1024 * 1024;
const ALLOWED_PROOF_TYPES = ["application/pdf", "image/jpeg", "image/png"];
const ALLOWED_PROOF_EXTS = [".pdf", ".jpg", ".jpeg", ".png"];

function FieldLabel({ htmlFor, children }) {
    return (
        <label htmlFor={htmlFor} className="flex items-center gap-1.5 text-xs font-medium text-secondary">
            {children}
        </label>
    );
}

function OrganizationDetailsStep({ data, onChange }) {
    const [stateOpen, setStateOpen] = useState(false);
    const [districtOpen, setDistrictOpen] = useState(false);
    const districts = getDistricts(data.state);

    const update = (patch) => onChange({ ...data, ...patch });

    const handleStateSelect = (nextState) => {
        update({ state: nextState, district: "" });
        setStateOpen(false);
        setDistrictOpen(false);
    };

    return (
        <div className="space-y-5">
            <div>
                <h2 className="font-display text-xl font-bold tracking-tight text-foreground sm:text-2xl">
                    Organization details
                </h2>
            </div>

            <div className="space-y-4">
                <div className="space-y-2">
                    <FieldLabel htmlFor="ngo-org-name">
                        <Building2 className="h-3.5 w-3.5 text-muted" />
                        NGO name
                    </FieldLabel>
                    <input
                        id="ngo-org-name"
                        type="text"
                        value={data.ngoName || ""}
                        onChange={(e) => update({ ngoName: e.target.value })}
                        placeholder="Organization name"
                        data-testid="ngo-org-name"
                        className="w-full rounded-xl border border-border bg-background px-3.5 py-2.5 text-sm placeholder:text-muted focus:outline-none focus:ring-2 focus:ring-primary/40"
                    />
                </div>

                <div className="space-y-2">
                    <FieldLabel htmlFor="ngo-reg-number">
                        <Hash className="h-3.5 w-3.5 text-muted" />
                        Registration number
                    </FieldLabel>
                    <input
                        id="ngo-reg-number"
                        type="text"
                        value={data.registrationNumber || ""}
                        onChange={(e) => update({ registrationNumber: e.target.value })}
                        placeholder="Registration number"
                        data-testid="ngo-reg-number"
                        className="w-full rounded-xl border border-border bg-background px-3.5 py-2.5 text-sm placeholder:text-muted focus:outline-none focus:ring-2 focus:ring-primary/40"
                    />
                </div>

                <div className="space-y-2">
                    <FieldLabel htmlFor="ngo-state">
                        <MapPin className="h-3.5 w-3.5 text-muted" />
                        State
                    </FieldLabel>
                    <Popover open={stateOpen} onOpenChange={setStateOpen}>
                        <PopoverTrigger asChild>
                            <button
                                type="button"
                                id="ngo-state"
                                data-testid="ngo-state-trigger"
                                aria-expanded={stateOpen}
                                className="flex w-full items-center justify-between gap-2 rounded-xl border border-border bg-background px-3.5 py-2.5 text-left text-sm transition-colors hover:bg-accent/50 focus:outline-none focus:ring-2 focus:ring-primary/40"
                            >
                                <span className={cn(data.state ? "text-foreground" : "text-muted")}>
                                    {data.state || "Search states..."}
                                </span>
                                <ChevronsUpDown className="h-4 w-4 shrink-0 text-muted" />
                            </button>
                        </PopoverTrigger>
                        <PopoverContent align="start" className="w-[var(--radix-popover-trigger-width)] p-0">
                            <Command>
                                <CommandInput placeholder="Search states..." />
                                <CommandList>
                                    <CommandEmpty>No state found.</CommandEmpty>
                                    <CommandGroup>
                                        {STATES.map((s) => (
                                            <CommandItem
                                                key={s}
                                                value={s}
                                                onSelect={() => handleStateSelect(s)}
                                                className="cursor-pointer py-2"
                                            >
                                                <Check
                                                    className={cn(
                                                        "mr-2 h-4 w-4 text-primary",
                                                        data.state === s ? "opacity-100" : "opacity-0"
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
                    <FieldLabel htmlFor="ngo-district">
                        <MapPin className="h-3.5 w-3.5 text-muted" />
                        District
                    </FieldLabel>
                    <Popover
                        open={districtOpen}
                        onOpenChange={(open) => {
                            if (!data.state) return;
                            setDistrictOpen(open);
                        }}
                    >
                        <PopoverTrigger asChild>
                            <button
                                type="button"
                                id="ngo-district"
                                data-testid="ngo-district-trigger"
                                aria-expanded={districtOpen}
                                disabled={!data.state}
                                className="flex w-full items-center justify-between gap-2 rounded-xl border border-border bg-background px-3.5 py-2.5 text-left text-sm transition-colors hover:bg-accent/50 focus:outline-none focus:ring-2 focus:ring-primary/40 disabled:cursor-not-allowed disabled:opacity-50 disabled:hover:bg-background"
                            >
                                <span className={cn(data.district ? "text-foreground" : "text-muted")}>
                                    {data.district || "Search districts..."}
                                </span>
                                <ChevronsUpDown className="h-4 w-4 shrink-0 text-muted" />
                            </button>
                        </PopoverTrigger>
                        <PopoverContent align="start" className="w-[var(--radix-popover-trigger-width)] p-0">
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
                                                    update({ district: d });
                                                    setDistrictOpen(false);
                                                }}
                                                className="cursor-pointer py-2"
                                            >
                                                <Check
                                                    className={cn(
                                                        "mr-2 h-4 w-4 text-primary",
                                                        data.district === d ? "opacity-100" : "opacity-0"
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
        </div>
    );
}

function AuthorizedPersonStep({ data, onChange }) {
    const [phoneTouched, setPhoneTouched] = useState(false);
    const [otpSent, setOtpSent] = useState(false);
    const [otp, setOtp] = useState("");
    const [resendTimer, setResendTimer] = useState(0);

    const phoneValid = PHONE_REGEX.test(data.phone || "");
    const phoneVerified = Boolean(data.phoneVerified);

    useEffect(() => {
        if (resendTimer === 0) return;
        const id = setTimeout(() => setResendTimer((t) => Math.max(0, t - 1)), 1000);
        return () => clearTimeout(id);
    }, [resendTimer]);

    const update = (patch) => onChange({ ...data, ...patch });

    const handlePhoneChange = (e) => {
        const digits = e.target.value.replace(/\D/g, "").slice(0, 10);
        onChange({ ...data, phone: digits, phoneVerified: false });
        if (otpSent || data.phoneVerified) {
            setOtpSent(false);
            setOtp("");
            setResendTimer(0);
        }
    };

    const handleSendOtp = () => {
        setPhoneTouched(true);
        if (!phoneValid) return;
        setOtpSent(true);
        setOtp("");
        update({ phoneVerified: false });
        setResendTimer(30);
        toast.success("OTP sent. Enter the 6-digit code.");
    };

    const handleVerifyOtp = () => {
        if (otp.length !== 6) return;
        // Mock: accept any 6 digits.
        update({ phoneVerified: true });
        toast.success("Phone number verified.");
    };

    const sendLabel =
        otpSent && resendTimer > 0 ? `Resend in ${resendTimer}s` : otpSent ? "Resend OTP" : "Send OTP";
    const sendDisabled = !phoneValid || (otpSent && resendTimer > 0);

    return (
        <div className="space-y-5">
            <div>
                <h2 className="font-display text-xl font-bold tracking-tight text-foreground sm:text-2xl">
                    Authorized person
                </h2>
                <p className="mt-2 text-sm leading-relaxed text-secondary">
                    Use the official email and phone of your organization.
                </p>
            </div>

            <div className="space-y-4">
                <div className="space-y-2">
                    <FieldLabel htmlFor="ngo-auth-name">
                        <User className="h-3.5 w-3.5 text-muted" />
                        Full name
                    </FieldLabel>
                    <input
                        id="ngo-auth-name"
                        type="text"
                        value={data.authorizedName || ""}
                        onChange={(e) => update({ authorizedName: e.target.value })}
                        placeholder="Full name"
                        data-testid="ngo-auth-name"
                        className="w-full rounded-xl border border-border bg-background px-3.5 py-2.5 text-sm placeholder:text-muted focus:outline-none focus:ring-2 focus:ring-primary/40"
                    />
                </div>

                <div className="space-y-2">
                    <FieldLabel htmlFor="ngo-auth-designation">
                        <Briefcase className="h-3.5 w-3.5 text-muted" />
                        Designation
                    </FieldLabel>
                    <input
                        id="ngo-auth-designation"
                        type="text"
                        value={data.designation || ""}
                        onChange={(e) => update({ designation: e.target.value })}
                        placeholder="Designation"
                        data-testid="ngo-auth-designation"
                        className="w-full rounded-xl border border-border bg-background px-3.5 py-2.5 text-sm placeholder:text-muted focus:outline-none focus:ring-2 focus:ring-primary/40"
                    />
                </div>

                <div className="space-y-2">
                    <FieldLabel htmlFor="ngo-auth-phone">
                        <Phone className="h-3.5 w-3.5 text-muted" />
                        Phone number
                    </FieldLabel>

                    <div className="flex flex-col gap-2 sm:flex-row">
                        <div className="flex flex-1 items-stretch">
                            <span className="inline-flex items-center rounded-l-xl border border-r-0 border-border bg-accent px-3 text-sm font-medium text-secondary">
                                +91
                            </span>
                            <input
                                id="ngo-auth-phone"
                                type="tel"
                                inputMode="numeric"
                                autoComplete="tel-national"
                                value={data.phone || ""}
                                onChange={handlePhoneChange}
                                onBlur={() => setPhoneTouched(true)}
                                maxLength={10}
                                placeholder="98765 43210"
                                data-testid="ngo-auth-phone"
                                className="w-full rounded-r-xl border border-border bg-background px-3.5 py-2.5 text-sm tracking-wide placeholder:text-muted focus:outline-none focus:ring-2 focus:ring-primary/40"
                            />
                        </div>
                        <button
                            type="button"
                            onClick={handleSendOtp}
                            disabled={sendDisabled}
                            data-testid="ngo-send-otp"
                            className="inline-flex items-center justify-center rounded-full bg-primary px-5 py-2.5 text-sm font-medium text-primary-foreground shadow-soft transition-all duration-200 hover:-translate-y-px hover:bg-primary-hover hover:shadow-md focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-card active:translate-y-0 disabled:cursor-not-allowed disabled:opacity-50 disabled:hover:translate-y-0"
                        >
                            {sendLabel}
                        </button>
                    </div>

                    {phoneTouched && (data.phone || "").length > 0 && !phoneValid && (
                        <p className="text-xs text-emergency">Enter a valid 10-digit Indian mobile number.</p>
                    )}
                    {phoneVerified && (
                        <p className="flex items-center gap-1.5 text-xs font-medium text-verified">
                            <CheckCircle2 className="h-3.5 w-3.5" />
                            Phone number verified
                        </p>
                    )}
                </div>

                {otpSent && !phoneVerified && (
                    <div className="animate-in fade-in-0 slide-in-from-top-2 space-y-2 duration-300">
                        <FieldLabel htmlFor="ngo-otp">
                            <Lock className="h-3.5 w-3.5 text-muted" />
                            Enter 6-digit OTP
                        </FieldLabel>
                        <div className="flex flex-col gap-2 sm:flex-row">
                            <input
                                id="ngo-otp"
                                type="text"
                                inputMode="numeric"
                                autoComplete="one-time-code"
                                value={otp}
                                onChange={(e) => setOtp(e.target.value.replace(/\D/g, "").slice(0, 6))}
                                maxLength={6}
                                placeholder="••••••"
                                data-testid="ngo-otp-input"
                                className="w-full flex-1 rounded-xl border border-border bg-background px-3.5 py-2.5 text-center text-lg tracking-[0.5em] placeholder:tracking-[0.5em] placeholder:text-muted focus:outline-none focus:ring-2 focus:ring-primary/40"
                            />
                            <button
                                type="button"
                                onClick={handleVerifyOtp}
                                disabled={otp.length !== 6}
                                data-testid="ngo-verify-otp"
                                className="inline-flex items-center justify-center gap-2 rounded-full bg-primary px-5 py-2.5 text-sm font-medium text-primary-foreground shadow-soft transition-all duration-200 hover:-translate-y-px hover:bg-primary-hover hover:shadow-md focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-card active:translate-y-0 disabled:cursor-not-allowed disabled:opacity-50 disabled:hover:translate-y-0"
                            >
                                Verify
                            </button>
                        </div>
                        <p className="text-[11px] text-muted">
                            {resendTimer > 0
                                ? `Didn't get it? You can resend in ${resendTimer}s.`
                                : "Didn't get it? Tap Resend OTP above."}
                        </p>
                    </div>
                )}
            </div>
        </div>
    );
}

function RegistrationProofStep({ proof, onChange }) {
    const [dragging, setDragging] = useState(false);
    const inputRef = useRef(null);

    const validateAndSet = (file) => {
        if (!file) return;
        const name = file.name || "";
        const ext = name.toLowerCase().slice(name.lastIndexOf("."));
        const typeOk = ALLOWED_PROOF_TYPES.includes(file.type) || ALLOWED_PROOF_EXTS.includes(ext);
        if (!typeOk) {
            toast.error("Upload a PDF, JPG or PNG file.");
            return;
        }
        if (file.size > MAX_PROOF_SIZE) {
            toast.error("File must be 5 MB or smaller.");
            return;
        }
        // TODO: BACKEND: upload the registration certificate file to secure storage.
        // Mock upload only — no real storage.
        onChange({
            fileName: name,
            fileType: file.type || ext,
            fileSize: file.size,
        });
    };

    const handleFiles = (files) => {
        const file = files && files[0];
        if (file) validateAndSet(file);
    };

    const onDrop = (e) => {
        e.preventDefault();
        e.stopPropagation();
        setDragging(false);
        handleFiles(e.dataTransfer?.files);
    };

    const onDragOver = (e) => {
        e.preventDefault();
        e.stopPropagation();
        setDragging(true);
    };

    const onDragLeave = (e) => {
        e.preventDefault();
        e.stopPropagation();
        setDragging(false);
    };

    const handleRemove = () => {
        onChange(null);
        if (inputRef.current) inputRef.current.value = "";
    };

    return (
        <div className="space-y-5">
            <div>
                <h2 className="font-display text-xl font-bold tracking-tight text-foreground sm:text-2xl">
                    Registration proof
                </h2>
                <p className="mt-2 text-sm leading-relaxed text-secondary">
                    Used only to verify your organization.
                </p>
            </div>

            {!proof ? (
                <div
                    onDrop={onDrop}
                    onDragOver={onDragOver}
                    onDragLeave={onDragLeave}
                    onClick={() => inputRef.current?.click()}
                    role="button"
                    tabIndex={0}
                    onKeyDown={(e) => {
                        if (e.key === "Enter" || e.key === " ") {
                            e.preventDefault();
                            inputRef.current?.click();
                        }
                    }}
                    data-testid="ngo-proof-dropzone"
                    className={cn(
                        "flex cursor-pointer flex-col items-center justify-center gap-2 rounded-2xl border-2 border-dashed p-6 text-center transition-colors",
                        dragging
                            ? "border-primary bg-primary/10"
                            : "border-border bg-background hover:border-primary/40 hover:bg-accent/30"
                    )}
                >
                    <span className="grid h-11 w-11 place-items-center rounded-xl bg-soft-teal text-primary">
                        <UploadCloud className="h-5 w-5" />
                    </span>
                    <div className="space-y-1">
                        <p className="text-sm font-medium text-foreground">
                            Drag and drop your certificate here
                        </p>
                        <p className="text-xs text-muted">PDF, JPG or PNG, max 5 MB</p>
                    </div>
                    <span className="text-xs font-medium text-primary">Browse file</span>
                    <input
                        ref={inputRef}
                        type="file"
                        accept=".pdf,.jpg,.jpeg,.png,application/pdf,image/jpeg,image/png"
                        onChange={(e) => handleFiles(e.target.files)}
                        data-testid="ngo-proof-input"
                        className="hidden"
                    />
                </div>
            ) : (
                <div className="flex items-center justify-between gap-3 rounded-2xl border border-border bg-background p-4">
                    <div className="flex min-w-0 items-center gap-3">
                        <span className="grid h-10 w-10 shrink-0 place-items-center rounded-xl bg-soft-teal text-primary">
                            <FileText className="h-5 w-5" />
                        </span>
                        <div className="min-w-0">
                            <p className="truncate text-sm font-medium text-foreground" data-testid="ngo-proof-filename">
                                {proof.fileName}
                            </p>
                            <p className="text-xs text-muted">
                                {proof.fileSize ? `${Math.max(1, Math.round(proof.fileSize / 1024))} KB` : "Uploaded"}
                            </p>
                        </div>
                    </div>
                    <button
                        type="button"
                        onClick={handleRemove}
                        data-testid="ngo-proof-remove"
                        className="inline-flex shrink-0 items-center gap-1.5 rounded-full border border-border bg-background px-3 py-1.5 text-xs font-medium text-foreground hover:bg-accent/60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                    >
                        <X className="h-3.5 w-3.5" />
                        Remove
                    </button>
                </div>
            )}
            <p className="text-[11px] text-muted">Simulated in this prototype. Files are not stored.</p>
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

function ServicesCoverageStep({ data, onChange }) {
    const [stateOpen, setStateOpen] = useState(false);
    const districts = getDistricts(data.coverageState);

    const update = (patch) => onChange({ ...data, ...patch });

    const toggleService = (service) => {
        const current = Array.isArray(data.servicesProvided) ? data.servicesProvided : [];
        if (current.includes(service)) {
            update({ servicesProvided: current.filter((s) => s !== service) });
        } else {
            update({ servicesProvided: [...current, service] });
        }
    };

    const handleCoverageStateSelect = (nextState) => {
        update({ coverageState: nextState, coverageDistricts: [] });
        setStateOpen(false);
    };

    const toggleDistrict = (district) => {
        const current = Array.isArray(data.coverageDistricts) ? data.coverageDistricts : [];
        if (current.includes(district)) {
            update({ coverageDistricts: current.filter((d) => d !== district) });
        } else {
            update({ coverageDistricts: [...current, district] });
        }
    };

    return (
        <div className="space-y-6">
            <div>
                <h2 className="font-display text-xl font-bold tracking-tight text-foreground sm:text-2xl">
                    Services and coverage
                </h2>
            </div>

            <div className="space-y-3">
                <div className="text-sm font-medium text-foreground">What help do you provide?</div>
                <div className="flex flex-wrap gap-2">
                    {SERVICE_OPTIONS.map((service) => (
                        <Chip
                            key={service}
                            selected={(data.servicesProvided || []).includes(service)}
                            onClick={() => toggleService(service)}
                            testId={`ngo-service-${service.toLowerCase()}`}
                        >
                            {service}
                        </Chip>
                    ))}
                </div>
            </div>

            <div className="space-y-3">
                <div className="text-sm font-medium text-foreground">Which districts do you cover?</div>
                <div className="space-y-2">
                    <FieldLabel htmlFor="ngo-coverage-state">
                        <MapPin className="h-3.5 w-3.5 text-muted" />
                        State
                    </FieldLabel>
                    <Popover open={stateOpen} onOpenChange={setStateOpen}>
                        <PopoverTrigger asChild>
                            <button
                                type="button"
                                id="ngo-coverage-state"
                                data-testid="ngo-coverage-state-trigger"
                                aria-expanded={stateOpen}
                                className="flex w-full items-center justify-between gap-2 rounded-xl border border-border bg-background px-3.5 py-2.5 text-left text-sm transition-colors hover:bg-accent/50 focus:outline-none focus:ring-2 focus:ring-primary/40"
                            >
                                <span className={cn(data.coverageState ? "text-foreground" : "text-muted")}>
                                    {data.coverageState || "Search states..."}
                                </span>
                                <ChevronsUpDown className="h-4 w-4 shrink-0 text-muted" />
                            </button>
                        </PopoverTrigger>
                        <PopoverContent align="start" className="w-[var(--radix-popover-trigger-width)] p-0">
                            <Command>
                                <CommandInput placeholder="Search states..." />
                                <CommandList>
                                    <CommandEmpty>No state found.</CommandEmpty>
                                    <CommandGroup>
                                        {STATES.map((s) => (
                                            <CommandItem
                                                key={s}
                                                value={s}
                                                onSelect={() => handleCoverageStateSelect(s)}
                                                className="cursor-pointer py-2"
                                            >
                                                <Check
                                                    className={cn(
                                                        "mr-2 h-4 w-4 text-primary",
                                                        data.coverageState === s ? "opacity-100" : "opacity-0"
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

                {data.coverageState && (
                    <div className="space-y-2">
                        <div className="text-xs text-muted">Select districts (at least one)</div>
                        <div className="max-h-48 overflow-y-auto rounded-xl border border-border bg-background p-2 space-y-1">
                            {districts.map((d) => {
                                const selected = (data.coverageDistricts || []).includes(d);
                                return (
                                    <button
                                        key={d}
                                        type="button"
                                        onClick={() => toggleDistrict(d)}
                                        data-testid={`ngo-coverage-district-${d.replace(/\s+/g, "-").toLowerCase()}`}
                                        className={cn(
                                            "flex w-full items-center gap-2 rounded-lg px-3 py-2 text-left text-sm transition-colors",
                                            selected ? "bg-primary/10 text-foreground" : "hover:bg-accent/50 text-foreground"
                                        )}
                                    >
                                        <span
                                            className={cn(
                                                "grid h-4 w-4 place-items-center rounded border",
                                                selected ? "border-primary bg-primary text-primary-foreground" : "border-border bg-background"
                                            )}
                                        >
                                            {selected && <Check className="h-3 w-3" />}
                                        </span>
                                        <span className="truncate">{d}</span>
                                    </button>
                                );
                            })}
                        </div>
                    </div>
                )}
            </div>

            <div className="space-y-3">
                <div className="text-sm font-medium text-foreground">How far can you respond from your base?</div>
                <div className="flex flex-wrap gap-2">
                    {RESPONSE_RADIUS_OPTIONS.map((option) => (
                        <Chip
                            key={option}
                            selected={data.responseRadius === option}
                            onClick={() => update({ responseRadius: option })}
                            testId={`ngo-radius-${option.replace(/\s+/g, "-").toLowerCase()}`}
                        >
                            {option}
                        </Chip>
                    ))}
                </div>
            </div>
        </div>
    );
}

function SafeguardingStep({ agreed, onAgreedChange, onSubmit, canSubmit }) {
    const lines = [
        "Protect children's identity and data",
        "Act only on cases assigned to you",
        "Work only with verified professionals",
        "Report any misuse to Nirikshan",
    ];

    return (
        <div className="space-y-5">
            <div>
                <h2 className="font-display text-xl font-bold tracking-tight text-foreground sm:text-2xl">
                    Safeguarding agreement
                </h2>
            </div>

            <div className="rounded-2xl border border-border bg-background p-4">
                <ul className="space-y-2">
                    {lines.map((line) => (
                        <li key={line} className="flex items-start gap-2.5 text-sm text-foreground">
                            <CheckCircle2 className="h-4 w-4 mt-0.5 shrink-0 text-verified" />
                            <span>{line}</span>
                        </li>
                    ))}
                </ul>
            </div>

            <label className="flex items-start gap-3 cursor-pointer">
                <input
                    type="checkbox"
                    checked={agreed}
                    onChange={(e) => onAgreedChange(e.target.checked)}
                    data-testid="ngo-safeguarding-agree"
                    className="mt-0.5 h-4 w-4 rounded border-border text-primary focus:ring-primary/40"
                />
                <span className="text-sm text-foreground">I agree on behalf of my organization</span>
            </label>

            <button
                type="button"
                onClick={onSubmit}
                disabled={!canSubmit}
                data-testid="ngo-submit-application"
                className="inline-flex w-full items-center justify-center gap-2 rounded-full bg-primary px-6 py-3.5 text-sm font-semibold text-primary-foreground shadow-lg shadow-primary/20 transition-all duration-200 hover:-translate-y-px hover:bg-primary-hover hover:shadow-xl hover:shadow-primary/30 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-card active:translate-y-0 disabled:cursor-not-allowed disabled:opacity-50 disabled:hover:translate-y-0"
            >
                Submit application
            </button>
        </div>
    );
}

export default function NGOSignup() {
    const [step, setStep] = useState(1);
    const [orgData, setOrgData] = useState(() => {
        const d = getNgoSignupData();
        return {
            ngoName: d.ngoName,
            registrationNumber: d.registrationNumber,
            state: d.state,
            district: d.district,
        };
    });
    const [authData, setAuthData] = useState(() => {
        const d = getNgoSignupData();
        return {
            authorizedName: d.authorizedName,
            designation: d.designation,
            phone: d.phone,
            phoneVerified: d.phoneVerified,
        };
    });

    const [registrationProof, setRegistrationProof] = useState(() => getNgoSignupData().registrationProof);
    const [servicesData, setServicesData] = useState(() => {
        const d = getNgoSignupData();
        return {
            servicesProvided: d.servicesProvided,
            coverageState: d.coverageState,
            coverageDistricts: d.coverageDistricts,
            responseRadius: d.responseRadius,
        };
    });
    const [safeguardingAgreed, setSafeguardingAgreed] = useState(() => getNgoSignupData().safeguardingAgreed);
    const [submitted, setSubmitted] = useState(false);

    useEffect(() => {
        saveNgoSignupData({ ...orgData });
    }, [orgData]);

    useEffect(() => {
        saveNgoSignupData({ ...authData });
    }, [authData]);

    useEffect(() => {
        saveNgoSignupData({ registrationProof });
    }, [registrationProof]);

    useEffect(() => {
        saveNgoSignupData({ ...servicesData });
    }, [servicesData]);

    useEffect(() => {
        saveNgoSignupData({ safeguardingAgreed });
    }, [safeguardingAgreed]);

    const step1Complete =
        Boolean(orgData.ngoName?.trim()) &&
        Boolean(orgData.registrationNumber?.trim()) &&
        Boolean(orgData.state) &&
        Boolean(orgData.district);

    const step2Complete =
        Boolean(authData.authorizedName?.trim()) &&
        Boolean(authData.designation?.trim()) &&
        PHONE_REGEX.test(authData.phone || "") &&
        Boolean(authData.phoneVerified);

    const step3Complete = Boolean(registrationProof && registrationProof.fileName);

    const step4Complete =
        Array.isArray(servicesData.servicesProvided) &&
        servicesData.servicesProvided.length >= 1 &&
        Boolean(servicesData.coverageState) &&
        Array.isArray(servicesData.coverageDistricts) &&
        servicesData.coverageDistricts.length >= 1 &&
        Boolean(servicesData.responseRadius);

    const step5Complete = Boolean(safeguardingAgreed);

    const isStepComplete = (() => {
        if (step === 1) return step1Complete;
        if (step === 2) return step2Complete;
        if (step === 3) return step3Complete;
        if (step === 4) return step4Complete;
        if (step === 5) return step5Complete;
        return false;
    })();

    const handleNext = () => {
        if (!isStepComplete) return;
        if (step < TOTAL_STEPS) {
            setStep((s) => s + 1);
            return;
        }
    };

    const handleSubmit = () => {
        if (!step5Complete) return;
        // TODO: BACKEND: save NGO registration data to the server.
        saveNgoSignupData({
            ...orgData,
            ...authData,
            registrationProof,
            ...servicesData,
            safeguardingAgreed: true,
        });
        setSubmitted(true);
        toast.success("Application submitted.");
    };

    const handleBack = () => {
        if (step > 1) setStep((s) => s - 1);
    };

    return (
        <div className="relative min-h-dvh w-full overflow-x-hidden bg-background">
            {/* Backdrop */}
            <div aria-hidden className="pointer-events-none fixed inset-0 z-0 overflow-hidden">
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
                        <div className="font-display text-lg font-semibold text-foreground">Nirikshan</div>
                        <div className="text-[10px] uppercase tracking-[0.16em] text-muted">NGO registration</div>
                    </div>
                </div>

                <div className="animate-in fade-in-0 slide-in-from-bottom-4 duration-500 ease-out">
                    {submitted ? (
                        <div className="space-y-4 rounded-3xl border border-border/60 bg-card/70 p-6 shadow-2xl shadow-foreground/10 backdrop-blur-[16px] sm:p-8">
                            <PrototypeDigiLockerBanner text={NGO_VERIFICATION_PROTOTYPE_NOTICE} />
                            <div className="rounded-2xl border border-border bg-background p-5 text-center space-y-2">
                                <span className="mx-auto grid h-11 w-11 place-items-center rounded-xl bg-soft-teal text-primary">
                                    <CheckCircle2 className="h-5 w-5" />
                                </span>
                                <h2 className="font-display text-xl font-bold tracking-tight text-foreground">
                                    Pending verification
                                </h2>
                                <p className="text-sm leading-relaxed text-secondary">
                                    Your application has been submitted and is awaiting verification.
                                </p>
                            </div>
                        </div>
                    ) : (
                        <>
                            <div className="mb-6 space-y-4">
                                <div>
                                    <h1 className="font-display text-3xl font-bold tracking-tight text-foreground sm:text-4xl">
                                        {step === 1 ? "Organization details" : "NGO registration"}
                                    </h1>
                                </div>
                                <ProgressBar step={step} total={TOTAL_STEPS} testId="ngo-signup-step-label" />
                            </div>

                            <div className="space-y-5 rounded-3xl border border-border/60 bg-card/70 p-5 shadow-2xl shadow-foreground/10 backdrop-blur-[16px] sm:p-8">
                                <PrototypeDigiLockerBanner text={NGO_VERIFICATION_PROTOTYPE_NOTICE} />
                                {step === 1 && <OrganizationDetailsStep data={orgData} onChange={setOrgData} />}
                                {step === 2 && <AuthorizedPersonStep data={authData} onChange={setAuthData} />}
                                {step === 3 && <RegistrationProofStep proof={registrationProof} onChange={setRegistrationProof} />}
                                {step === 4 && <ServicesCoverageStep data={servicesData} onChange={setServicesData} />}
                                {step === 5 && (
                                    <SafeguardingStep
                                        agreed={safeguardingAgreed}
                                        onAgreedChange={setSafeguardingAgreed}
                                        onSubmit={handleSubmit}
                                        canSubmit={step5Complete}
                                    />
                                )}

                                {/* Navigation */}
                                <div className="flex items-center justify-between gap-3 pt-2">
                                    {step > 1 ? (
                                        <button
                                            type="button"
                                            onClick={handleBack}
                                            data-testid="ngo-signup-back"
                                            className="inline-flex items-center gap-2 rounded-full border border-border bg-background px-5 py-2.5 text-sm font-medium text-foreground transition-all duration-200 hover:-translate-y-px hover:bg-accent/60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-card active:translate-y-0"
                                        >
                                            <ArrowLeft className="h-4 w-4" />
                                            Back
                                        </button>
                                    ) : (
                                        <span />
                                    )}

                                    {step < 5 && (
                                        <button
                                            type="button"
                                            onClick={handleNext}
                                            disabled={!isStepComplete}
                                            data-testid="ngo-signup-next"
                                            className="inline-flex items-center justify-center gap-2 rounded-full bg-primary px-6 py-3 text-sm font-semibold text-primary-foreground shadow-lg shadow-primary/20 transition-all duration-200 hover:-translate-y-px hover:bg-primary-hover hover:shadow-xl hover:shadow-primary/30 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-card active:translate-y-0 disabled:cursor-not-allowed disabled:opacity-50 disabled:hover:translate-y-0"
                                        >
                                            Next
                                            <ArrowRight className="h-4 w-4" />
                                        </button>
                                    )}
                                </div>
                            </div>
                        </>
                    )}
                </div>
            </div>
        </div>
    );
}
