import React, { useEffect, useMemo, useState } from "react";
import { PhoneCall, ShieldAlert, ExternalLink, CheckCircle2, Info } from "lucide-react";
import { getEmergencyContacts } from "@/lib/api";
import {
    buildTelHref,
    EMERGENCY_DISCLAIMER,
    normalizeEmergencyContactsPayload,
} from "@/lib/emergencyContacts";
import { cn } from "@/lib/utils";

function ContactButtonRow({ contact, urgentTone = false }) {
    const telHref = buildTelHref(contact.phone_number);
    return (
        <div
            data-testid={`emergency-contact-${contact.phone_number}`}
            className={cn(
                "rounded-xl border p-3 flex flex-col sm:flex-row sm:items-center justify-between gap-2.5",
                urgentTone
                    ? "border-emergency/25 bg-card"
                    : "border-border bg-background",
            )}
        >
            <div className="min-w-0 space-y-0.5">
                <div className="flex flex-wrap items-center gap-1.5">
                    <span className="text-sm font-semibold text-foreground">
                        {contact.contact_name}
                    </span>
                    <span className="inline-flex items-center gap-1 rounded-full bg-verified/10 text-verified border border-verified/20 px-2 py-0.5 text-[10px] font-medium">
                        <CheckCircle2 className="h-2.5 w-2.5" /> Verified
                    </span>
                    {contact.scope && contact.scope !== "NATIONAL" && (
                        <span className="rounded-full bg-soft-teal text-primary px-2 py-0.5 text-[10px] font-medium">
                            {[contact.district, contact.state].filter(Boolean).join(", ") || contact.scope}
                        </span>
                    )}
                </div>
                {contact.description && (
                    <p className="text-xs text-secondary leading-snug">
                        {contact.description}
                    </p>
                )}
                {contact.source_url && (
                    <a
                        href={contact.source_url}
                        target="_blank"
                        rel="noreferrer"
                        className="inline-flex items-center gap-1 text-[11px] text-muted hover:text-primary hover:underline"
                    >
                        Official source <ExternalLink className="h-2.5 w-2.5" />
                    </a>
                )}
            </div>

            {telHref && (
                <a
                    href={telHref}
                    data-testid={`tel-link-${contact.phone_number}`}
                    className={cn(
                        "inline-flex items-center justify-center gap-1.5 rounded-full px-4 py-2 text-xs font-semibold shrink-0 transition-colors",
                        urgentTone
                            ? "bg-emergency hover:bg-emergency/90 text-white"
                            : "bg-primary hover:bg-primary-hover text-primary-foreground",
                    )}
                >
                    <PhoneCall className="h-3.5 w-3.5" />
                    Call {contact.phone_number}
                </a>
            )}
        </div>
    );
}

export default function EmergencyGuidanceCard({
    state = "",
    district = "",
    compact = false,
    initialGuidance = null,
    className = "",
}) {
    const [rawPayload, setRawPayload] = useState(initialGuidance);

    useEffect(() => {
        if (initialGuidance) {
            setRawPayload(initialGuidance);
            return undefined;
        }
        let active = true;
        const controller = new AbortController();
        getEmergencyContacts(
            { state, district },
            { signal: controller.signal },
        )
            .then((res) => {
                if (active && res) setRawPayload(res);
            })
            .catch(() => {
                // Keep safe verified national fallback on network/offline errors
            });
        return () => {
            active = false;
            controller.abort();
        };
    }, [state, district, initialGuidance]);

    const normalized = useMemo(
        () => normalizeEmergencyContactsPayload(rawPayload),
        [rawPayload],
    );

    if (compact) {
        const contact112 = normalized.primaryContacts.find((c) => c.phone_number === "112") ||
            normalized.nationalContacts[0];
        const contact1098 = normalized.primaryContacts.find((c) => c.phone_number === "1098");

        return (
            <div
                data-testid="emergency-guidance-compact"
                className={cn(
                    "rounded-2xl border border-emergency/25 bg-emergency/5 p-3.5 sm:p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3",
                    className,
                )}
            >
                <div className="flex items-start gap-2.5 min-w-0">
                    <ShieldAlert className="h-4 w-4 text-emergency mt-0.5 shrink-0" />
                    <div className="text-xs text-secondary leading-relaxed">
                        <span className="font-semibold text-foreground">
                            Immediate danger?{" "}
                        </span>
                        {EMERGENCY_DISCLAIMER}
                    </div>
                </div>
                <div className="flex flex-wrap items-center gap-2 shrink-0">
                    {contact112 && (
                        <a
                            href={buildTelHref(contact112.phone_number)}
                            data-testid="tel-link-112"
                            className="inline-flex items-center gap-1.5 rounded-full bg-emergency hover:bg-emergency/90 text-white px-3.5 py-1.5 text-xs font-semibold"
                        >
                            <PhoneCall className="h-3 w-3" /> Call 112
                        </a>
                    )}
                    {contact1098 && (
                        <a
                            href={buildTelHref(contact1098.phone_number)}
                            data-testid="tel-link-1098"
                            className="inline-flex items-center gap-1.5 rounded-full border border-emergency/35 bg-card hover:bg-emergency/10 text-emergency px-3.5 py-1.5 text-xs font-semibold"
                        >
                            <PhoneCall className="h-3 w-3" /> Child Helpline 1098
                        </a>
                    )}
                </div>
            </div>
        );
    }

    return (
        <section
            data-testid="emergency-guidance-card"
            className={cn(
                "rounded-2xl border border-emergency/25 bg-emergency/5 p-4 sm:p-5 space-y-3.5",
                className,
            )}
        >
            <div className="flex items-start gap-2.5">
                <ShieldAlert className="h-4 w-4 text-emergency mt-0.5 shrink-0" />
                <div>
                    <h3 className="text-sm font-semibold text-foreground">
                        Verified Official Emergency Contacts
                    </h3>
                    <p className="text-xs text-secondary mt-0.5 leading-relaxed">
                        {normalized.disclaimer} Selecting a number opens your device dialer; NIRIKSHAN never places calls automatically.
                    </p>
                </div>
            </div>

            {normalized.regionalContacts.length > 0 && (
                <div className="space-y-2" data-testid="regional-emergency-contacts">
                    <div className="text-[11px] uppercase tracking-wider font-semibold text-primary">
                        Verified Regional Contacts
                    </div>
                    {normalized.regionalContacts.map((c) => (
                        <ContactButtonRow key={c.id || c.phone_number} contact={c} urgentTone={true} />
                    ))}
                </div>
            )}

            <div className="space-y-2" data-testid="national-emergency-contacts">
                <div className="text-[11px] uppercase tracking-wider font-semibold text-muted">
                    National Emergency Helplines (Always Available Fallback)
                </div>
                {normalized.primaryContacts.map((c) => (
                    <ContactButtonRow key={c.id || c.phone_number} contact={c} urgentTone={true} />
                ))}
            </div>

            {normalized.compatibilityContacts.length > 0 && (
                <div className="rounded-xl border border-border bg-card/70 px-3 py-2 flex flex-wrap items-center justify-between gap-2 text-[11px] text-muted">
                    <span className="inline-flex items-center gap-1.5">
                        <Info className="h-3 w-3 shrink-0" />
                        Legacy compatibility: Police Helpline 100 remains reachable; ERSS-112 is recommended as India&apos;s primary unified helpline.
                    </span>
                    <a
                        href="tel:100"
                        data-testid="tel-link-100"
                        className="font-medium text-foreground hover:text-primary hover:underline"
                    >
                        Dial 100
                    </a>
                </div>
            )}
        </section>
    );
}
