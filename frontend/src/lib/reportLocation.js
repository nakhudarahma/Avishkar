import { isValidCoordinates, parseCoordinate } from "./geo.js";

export const LOCATION_SOURCES = {
    GPS: "GPS",
    MANUAL_MAP: "MANUAL",
    MANUAL_INPUT: "MANUAL",
};

export const EMERGENCY_LEVELS = {
    IMMEDIATE: {
        value: "IMMEDIATE",
        label: "Immediate Danger",
        hint: "Life-threatening risk, active violence, medical emergency, or child in imminent harm. Triggers immediate emergency coordinator alert & priority routing.",
        tone: "emergency",
    },
    URGENT: {
        value: "URGENT",
        label: "Urgent Concern",
        hint: "Time-sensitive situation needing prioritized PCRN attention without immediate physical/medical danger.",
        tone: "pending",
    },
    STANDARD: {
        value: "STANDARD",
        label: "Standard Observation",
        hint: "No immediate physical danger; enters standard human verification and community support routing.",
        tone: "primary",
    },
};

export function normalizeEmergencySelection(raw) {
    const val = String(raw || "").trim().toUpperCase();
    if (val === "IMMEDIATE" || val === "YES") return "IMMEDIATE";
    if (val === "URGENT") return "URGENT";
    if (val === "STANDARD" || val === "NO") return "STANDARD";
    return null;
}

export function formatLocationSourceLabel(source, selectionMethod = null) {
    const s = String(source || "").toUpperCase();
    if (s === "GPS") return "Device GPS";
    if (selectionMethod === "MAP_PIN") return "Manual Map Pin";
    if (selectionMethod === "MANUAL_INPUT") return "Manual Coordinates";
    if (s === "MANUAL") return "Manual / Approximate Selection";
    if (s === "DEMO") return "Demo Preview";
    return "Unspecified";
}

export function validateReportLocation({ latitude, longitude }) {
    const lat = parseCoordinate(latitude);
    const lon = parseCoordinate(longitude);
    if (lat === null || lon === null) {
        return {
            valid: false,
            error: "Select a location using GPS, by clicking on the map, or by entering valid latitude & longitude.",
        };
    }
    if (!isValidCoordinates(lat, lon)) {
        return {
            valid: false,
            error: "Coordinates must be valid numeric values (latitude -90..90, longitude -180..180).",
        };
    }
    return { valid: true, error: null };
}

export function buildManualPinLocation(latitude, longitude, selectionMethod = "MAP_PIN") {
    const check = validateReportLocation({ latitude, longitude });
    if (!check.valid) {
        return { ok: false, error: check.error };
    }
    return {
        ok: true,
        location: {
            latitude: Number(parseCoordinate(latitude).toFixed(6)),
            longitude: Number(parseCoordinate(longitude).toFixed(6)),
            accuracyM: null,
            recordedAt: new Date().toISOString(),
            source: "MANUAL",
            selectionMethod,
        },
    };
}

function attemptPosition(geolocationObj, attemptOpts) {
    return new Promise((resolve) => {
        geolocationObj.getCurrentPosition(
            (position) => resolve({ ok: true, position }),
            (err) => resolve({ ok: false, error: err }),
            attemptOpts,
        );
    });
}

function mapGeolocationError(err) {
    const codeNum = err?.code;
    if (codeNum === 1) {
        return {
            ok: false,
            code: "PERMISSION_DENIED",
            message:
                "Location permission was denied. You can click anywhere on the map, search a place, or enter coordinates manually below.",
        };
    }
    if (codeNum === 2) {
        return {
            ok: false,
            code: "POSITION_UNAVAILABLE",
            message:
                "Your device could not determine a GPS fix. Search your area, place a pin on the map, or enter coordinates manually.",
        };
    }
    if (codeNum === 3) {
        return {
            ok: false,
            code: "TIMEOUT",
            message:
                "GPS location request timed out. Search your area, place a pin on the map, or enter coordinates manually.",
        };
    }
    return {
        ok: false,
        code: "ERROR",
        message:
            "Unable to determine GPS position right now. Search your area, place a pin on the map, or enter coordinates manually.",
    };
}

/**
 * Resolves browser geolocation into an explicit structured result so denied,
 * unsupported, unavailable, or timed-out GPS requests never silently stall or guess coordinates.
 * Retries once with network/coarse accuracy if high-accuracy hardware GPS times out or is unavailable.
 */
export async function resolveBrowserGeolocation(
    geolocationObj = typeof navigator !== "undefined" ? navigator.geolocation : undefined,
    options = { enableHighAccuracy: true, timeout: 4500, maximumAge: 0 },
) {
    if (!geolocationObj || typeof geolocationObj.getCurrentPosition !== "function") {
        return {
            ok: false,
            code: "UNSUPPORTED",
            message:
                "Browser geolocation is unavailable in this browser. Click on the map, search a place, or enter coordinates manually instead.",
        };
    }

    let attempt = await attemptPosition(geolocationObj, options);
    if (
        !attempt.ok &&
        (attempt.error?.code === 2 || attempt.error?.code === 3) &&
        options?.enableHighAccuracy !== false
    ) {
        attempt = await attemptPosition(geolocationObj, {
            enableHighAccuracy: false,
            timeout: 10000,
            maximumAge: 0,
        });
    }

    if (!attempt.ok) {
        return mapGeolocationError(attempt.error);
    }

    const lat = parseCoordinate(attempt.position?.coords?.latitude);
    const lon = parseCoordinate(attempt.position?.coords?.longitude);
    if (!isValidCoordinates(lat, lon)) {
        return {
            ok: false,
            code: "ERROR",
            message:
                "GPS returned invalid coordinates. Click on the map or enter coordinates manually.",
        };
    }
    const rawAcc = attempt.position?.coords?.accuracy;
    const accuracyM = Number.isFinite(Number(rawAcc)) ? Number(rawAcc) : null;
    return {
        ok: true,
        location: {
            latitude: Number(lat.toFixed(6)),
            longitude: Number(lon.toFixed(6)),
            accuracyM,
            isApproximate: accuracyM !== null && accuracyM > 1000,
            recordedAt: new Date().toISOString(),
            source: "GPS",
            selectionMethod: "GPS",
        },
    };
}

function extractAddressFields(address = {}) {
    const areaParts = [
        address.neighbourhood || address.suburb || address.quarter || address.hamlet,
        address.road || address.village || address.town || address.city_district,
    ].filter(Boolean);
    const area = areaParts.join(", ") || address.city || address.town || address.village || "";
    const district =
        address.state_district || address.county || address.city || address.town || "";
    const state = address.state || "";
    return { area, district, state };
}

export async function searchPlaceLocations(
    query,
    fetchImpl = typeof fetch === "function" ? fetch : null,
) {
    const trimmed = String(query || "").trim();
    if (trimmed.length < 2) {
        return { ok: false, results: [], error: "Enter at least 2 characters to search." };
    }
    if (!fetchImpl) {
        return { ok: false, results: [], error: "Place search is unavailable." };
    }

    try {
        const url = `https://nominatim.openstreetmap.org/search?format=json&addressdetails=1&limit=5&countrycodes=in&q=${encodeURIComponent(trimmed)}`;
        const res = await fetchImpl(url, {
            headers: { Accept: "application/json" },
        });
        if (!res.ok) {
            return { ok: false, results: [], error: "Unable to search locations right now." };
        }
        const rows = await res.json();
        const results = (Array.isArray(rows) ? rows : [])
            .map((row, idx) => {
                const lat = parseCoordinate(row?.lat);
                const lon = parseCoordinate(row?.lon);
                if (!isValidCoordinates(lat, lon)) return null;
                const addr = extractAddressFields(row?.address || {});
                return {
                    id: String(row?.place_id || `${lat}-${lon}-${idx}`),
                    displayName: String(row?.display_name || `${lat}, ${lon}`),
                    latitude: Number(lat.toFixed(6)),
                    longitude: Number(lon.toFixed(6)),
                    ...addr,
                };
            })
            .filter(Boolean);
        return { ok: true, results, error: null };
    } catch {
        return { ok: false, results: [], error: "Unable to search locations right now." };
    }
}

export async function reverseGeocodeLocation(
    latitude,
    longitude,
    fetchImpl = typeof fetch === "function" ? fetch : null,
) {
    const lat = parseCoordinate(latitude);
    const lon = parseCoordinate(longitude);
    if (!isValidCoordinates(lat, lon) || !fetchImpl) {
        return { ok: false };
    }

    try {
        const url = `https://nominatim.openstreetmap.org/reverse?format=json&addressdetails=1&lat=${encodeURIComponent(lat)}&lon=${encodeURIComponent(lon)}`;
        const res = await fetchImpl(url, {
            headers: { Accept: "application/json" },
        });
        if (!res.ok) return { ok: false };
        const data = await res.json();
        const addr = extractAddressFields(data?.address || {});
        return {
            ok: true,
            displayName: String(data?.display_name || ""),
            ...addr,
        };
    } catch {
        return { ok: false };
    }
}

export function createReportIdempotencyKey() {
    if (typeof globalThis.crypto?.randomUUID === "function") {
        return `rep-${globalThis.crypto.randomUUID()}`;
    }
    const rand = Math.random().toString(36).slice(2, 10);
    return `rep-${Date.now().toString(36)}-${rand}`;
}

export function isSignedUrlExpired(expiresAt, nowMs = Date.now(), safetyBufferMs = 5000) {
    if (!expiresAt) return true;
    const ts = new Date(expiresAt).getTime();
    if (!Number.isFinite(ts)) return true;
    return ts - Math.max(0, Number(safetyBufferMs) || 0) <= nowMs;
}
