import React, { useEffect, useState } from "react";
import {
    User,
    Mail,
    Phone,
    MapPin,
    Check,
    ChevronsUpDown,
} from "lucide-react";
import { useRole } from "@/lib/role";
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

const PHONE_REGEX = /^[6-9]\d{9}$/;
const DEFAULT_STATE = "Maharashtra";

function normalizeTenDigitPhone(raw) {
    const digits = String(raw || "").replace(/\D/g, "");
    if (digits.length === 12 && digits.startsWith("91")) {
        return digits.slice(2);
    }
    return digits.slice(-10);
}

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

export default function CitizenOnboardingDetails({ onCompleteChange, onProfileChange }) {
    const { profile } = useRole();
    const googleEmail = profile?.email || "";

    const [name, setName] = useState(() => profile?.name || "");
    const [nameTouched, setNameTouched] = useState(false);
    const [phone, setPhone] = useState(() => normalizeTenDigitPhone(profile?.mobile));
    const [phoneTouched, setPhoneTouched] = useState(false);
    const [stateName, setStateName] = useState(() => profile?.state || DEFAULT_STATE);
    const [stateTouched, setStateTouched] = useState(false);
    const [stateOpen, setStateOpen] = useState(false);
    const [district, setDistrict] = useState(() => profile?.city || "");
    const [districtTouched, setDistrictTouched] = useState(false);
    const [districtOpen, setDistrictOpen] = useState(false);

    useEffect(() => {
        if (!nameTouched && profile?.name && !name) {
            setName(profile.name);
        }
    }, [profile?.name, nameTouched, name]);

    useEffect(() => {
        if (!phoneTouched && profile?.mobile && !phone) {
            setPhone(normalizeTenDigitPhone(profile.mobile));
        }
    }, [profile?.mobile, phoneTouched, phone]);

    useEffect(() => {
        if (!stateTouched && profile?.state) {
            setStateName(profile.state);
        }
    }, [profile?.state, stateTouched]);

    useEffect(() => {
        if (!districtTouched && profile?.city && !district) {
            setDistrict(profile.city);
        }
    }, [profile?.city, districtTouched, district]);

    const nameValid = name.trim().length >= 2;
    const phoneValid = PHONE_REGEX.test(phone);
    const districts = getDistricts(stateName);

    const isComplete = nameValid && phoneValid && Boolean(stateName) && Boolean(district);

    useEffect(() => {
        onCompleteChange?.(isComplete);
    }, [isComplete, onCompleteChange]);

    useEffect(() => {
        onProfileChange?.({
            name: name.trim(),
            email: googleEmail,
            phone,
            state: stateName,
            district,
        });
    }, [name, googleEmail, phone, stateName, district, onProfileChange]);

    const handlePhoneChange = (e) => {
        const digits = e.target.value.replace(/\D/g, "").slice(0, 10);
        setPhone(digits);
        setPhoneTouched(true);
    };

    const handleStateSelect = (nextState) => {
        setStateTouched(true);
        setDistrictTouched(true);
        setStateName(nextState);
        setDistrict("");
        setDistrictOpen(false);
        setStateOpen(false);
    };

    return (
        <div className="space-y-6">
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
                        onChange={(e) => {
                            setNameTouched(true);
                            setName(e.target.value);
                        }}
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
                    value={googleEmail || "Verified via Google"}
                />
            </div>

            {/* Phone */}
            <div className="space-y-2">
                <FieldLabel htmlFor="onboarding-phone">
                    <Phone className="h-3.5 w-3.5 text-muted" />
                    Phone number
                </FieldLabel>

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
                        placeholder="9876543210"
                        data-testid="onboarding-phone-input"
                        className="w-full rounded-r-xl border border-border bg-background px-3.5 py-2.5 text-sm tracking-wide placeholder:text-muted focus:outline-none focus:ring-2 focus:ring-primary/40"
                    />
                </div>

                {phoneTouched && phone.length > 0 && !phoneValid && (
                    <p className="text-xs text-emergency">
                        Enter a valid 10-digit Indian mobile number.
                    </p>
                )}
                <p className="text-[11px] text-muted">
                    Used only for urgent case coordination &mdash; never shared publicly.
                </p>
            </div>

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
        </div>
    );
}
