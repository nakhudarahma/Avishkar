import { isValidCoordinates, parseCoordinate } from "./geo";

const rawLat = parseCoordinate(process.env.REACT_APP_MAP_DEFAULT_LAT);
const rawLng = parseCoordinate(process.env.REACT_APP_MAP_DEFAULT_LNG);
const rawZoom = Number(process.env.REACT_APP_MAP_DEFAULT_ZOOM);
const rawMaxZoom = Number(process.env.REACT_APP_MAP_MAX_ZOOM);
const rawFreshnessMin = Number(process.env.REACT_APP_LOCATION_FRESHNESS_MINUTES);

export const MAP_CONFIG = {
    tileUrl:
        process.env.REACT_APP_MAP_TILE_URL ||
        "https://tile.openstreetmap.org/{z}/{x}/{y}.png",
    attribution:
        process.env.REACT_APP_MAP_ATTRIBUTION ||
        '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors',
    maxZoom: Number.isFinite(rawMaxZoom) && rawMaxZoom >= 10 && rawMaxZoom <= 22 ? rawMaxZoom : 19,
    defaultZoom: Number.isFinite(rawZoom) && rawZoom >= 4 && rawZoom <= 19 ? rawZoom : 13,
    defaultCenter: isValidCoordinates(rawLat, rawLng)
        ? [rawLat, rawLng]
        : [19.076, 72.8777],
    freshnessMinutes:
        Number.isFinite(rawFreshnessMin) && rawFreshnessMin >= 1 && rawFreshnessMin <= 1440
            ? rawFreshnessMin
            : 15,
};
