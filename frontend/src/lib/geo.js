export const DISPATCH_RADIUS_STEPS_M = [1000, 2000, 5000, 10000];

const EARTH_RADIUS_M = 6371000;

export function parseCoordinate(val) {
    if (val === null || val === undefined || val === "") return null;
    const n = typeof val === "number" ? val : Number(String(val).trim());
    return Number.isFinite(n) ? n : null;
}

export function isValidCoordinates(lat, lng) {
    const la = parseCoordinate(lat);
    const lo = parseCoordinate(lng);
    if (la === null || lo === null) return false;
    return la >= -90 && la <= 90 && lo >= -180 && lo <= 180;
}

export function haversineDistanceMeters(lat1, lon1, lat2, lon2) {
    if (!isValidCoordinates(lat1, lon1) || !isValidCoordinates(lat2, lon2)) {
        return null;
    }
    const aLat = Number(lat1);
    const aLon = Number(lon1);
    const bLat = Number(lat2);
    const bLon = Number(lon2);

    const toRad = (deg) => (deg * Math.PI) / 180;
    const dLat = toRad(bLat - aLat);
    const dLon = toRad(bLon - aLon);
    const rLat1 = toRad(aLat);
    const rLat2 = toRad(bLat);

    const h =
        Math.sin(dLat / 2) ** 2 +
        Math.cos(rLat1) * Math.cos(rLat2) * Math.sin(dLon / 2) ** 2;
    const c = 2 * Math.asin(Math.min(1, Math.sqrt(h)));
    return Math.round(EARTH_RADIUS_M * c * 100) / 100;
}

export function formatDistance(meters) {
    if (meters === null || meters === undefined || !Number.isFinite(Number(meters))) {
        return "Distance unavailable";
    }
    const m = Number(meters);
    if (m < 1000) return `${Math.round(m)} m`;
    return `${(m / 1000).toFixed(2)} km`;
}

export function isLocationStale(recordedAt, freshnessMinutes = 15) {
    if (!recordedAt) return true;
    const ts = new Date(recordedAt).getTime();
    if (!Number.isFinite(ts)) return true;
    return Date.now() - ts > Math.max(1, Number(freshnessMinutes)) * 60 * 1000;
}

export function formatLocationAge(recordedAt) {
    if (!recordedAt) return "Never updated";
    const ts = new Date(recordedAt).getTime();
    if (!Number.isFinite(ts)) return "Unknown time";
    const diffSec = Math.max(0, Math.floor((Date.now() - ts) / 1000));
    if (diffSec < 60) return `${diffSec}s ago`;
    const mins = Math.floor(diffSec / 60);
    if (mins < 60) return `${mins}m ago`;
    const hrs = Math.floor(mins / 60);
    if (hrs < 48) return `${hrs}h ${mins % 60}m ago`;
    return `${Math.floor(hrs / 24)}d ago`;
}

export function formatCoordinates(lat, lng) {
    if (!isValidCoordinates(lat, lng)) return "Coordinates unavailable";
    return `${Number(lat).toFixed(5)}, ${Number(lng).toFixed(5)}`;
}
