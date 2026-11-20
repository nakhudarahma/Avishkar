import React from "react";
import { Info } from "lucide-react";

// TODO: remove when real verification is live.
export const DIGILOCKER_PROTOTYPE_NOTICE =
    "Prototype preview · DigiLocker verification is simulated in this version. Live integration is under development.";

export const NGO_VERIFICATION_PROTOTYPE_NOTICE =
    "Prototype preview · Organization verification and approval are simulated in this version. Live verification is under development.";

export default function PrototypeDigiLockerBanner({ text = DIGILOCKER_PROTOTYPE_NOTICE }) {
    return (
        <div
            data-testid="prototype-notice-banner"
            className="flex w-full items-start gap-2 rounded-xl border border-primary/20 bg-primary/10 px-3 py-2 text-[11px] leading-snug text-secondary sm:text-xs"
        >
            <Info className="mt-0.5 h-3.5 w-3.5 shrink-0 text-primary" />
            <p>{text}</p>
        </div>
    );
}
