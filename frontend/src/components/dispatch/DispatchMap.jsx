import React, { useEffect, useMemo, useRef } from "react";
import L from "leaflet";
import "leaflet/dist/leaflet.css";
import {
    Circle,
    MapContainer,
    Marker,
    Popup,
    TileLayer,
    useMap,
    useMapEvents,
} from "react-leaflet";
import { MAP_CONFIG } from "@/lib/mapConfig";
import {
    DISPATCH_RADIUS_STEPS_M,
    formatCoordinates,
    formatDistance,
    formatLocationAge,
    isLocationStale,
    isValidCoordinates,
    parseCoordinate,
} from "@/lib/geo";

function makeDivIcon({ fill, ring, glyph, size = 34 }) {
    const html = `
      <div style="
        width:${size}px;
        height:${size}px;
        border-radius:9999px;
        background:${fill};
        border:3px solid ${ring};
        box-shadow:0 3px 10px rgba(0,0,0,0.28);
        display:flex;
        align-items:center;
        justify-content:center;
        color:#fff;
        font-weight:700;
        font-size:12px;
        font-family:system-ui,sans-serif;
      ">${glyph}</div>
    `;
    return L.divIcon({
        html,
        className: "nirikshan-map-pin",
        iconSize: [size, size],
        iconAnchor: [size / 2, size / 2],
        popupAnchor: [0, -(size / 2)],
    });
}

function makeMapPinIcon({ fill = "#dc2626", inner = "#ffffff" } = {}) {
    const html = `
      <svg width="32" height="42" viewBox="0 0 32 42" fill="none" xmlns="http://www.w3.org/2000/svg" style="filter:drop-shadow(0 3px 6px rgba(0,0,0,0.35));display:block;">
        <path d="M16 1C8.268 1 2 7.268 2 15c0 9.95 11.44 22.85 13.18 24.75a1.1 1.1 0 0 0 1.64 0C18.56 37.85 30 24.95 30 15 30 7.268 23.732 1 16 1Z" fill="${fill}" stroke="#ffffff" stroke-width="2.2"/>
        <circle cx="16" cy="15" r="5.5" fill="${inner}"/>
      </svg>
    `;
    return L.divIcon({
        html,
        className: "nirikshan-map-pin",
        iconSize: [32, 42],
        iconAnchor: [16, 40],
        popupAnchor: [0, -38],
    });
}

const CASE_ICON = makeMapPinIcon({
    fill: "#dc2626",
    inner: "#ffffff",
});

const EMPTY_RESPONDERS = [];

const RESPONDER_ELIGIBLE_ICON = makeDivIcon({
    fill: "#0d9488",
    ring: "#ffffff",
    glyph: "L1",
    size: 32,
});

const RESPONDER_ASSIGNED_ICON = makeDivIcon({
    fill: "#16a34a",
    ring: "#fef08a",
    glyph: "✓",
    size: 36,
});

const RESPONDER_STALE_ICON = makeDivIcon({
    fill: "#64748b",
    ring: "#f59e0b",
    glyph: "?",
    size: 30,
});

const SOURCE_LABELS = {
    GPS: "Device GPS",
    MANUAL: "Manual / Approximate",
    APPROXIMATE: "Approximate Area",
    DEMO: "Synthetic Demo Data",
};

function RecenterView({ lat, lng, zoom, isActiveSearch, hasCoords }) {
    const map = useMap();
    const lastKeyRef = useRef(null);

    useEffect(() => {
        if (!isValidCoordinates(lat, lng)) return;
        const key = `${hasCoords ? "c" : "d"}:${lat.toFixed(6)},${lng.toFixed(6)}:${isActiveSearch ? zoom : "free"}`;
        if (key === lastKeyRef.current) return;
        lastKeyRef.current = key;

        const currentZoom = typeof map.getZoom === "function" ? map.getZoom() : zoom;
        const targetZoom = hasCoords && !isActiveSearch ? Math.max(currentZoom || zoom, zoom) : zoom;
        map.setView([lat, lng], targetZoom, { animate: true });
    }, [map, lat, lng, zoom, isActiveSearch, hasCoords]);

    return null;
}

function MapInvalidateSize() {
    const map = useMap();
    useEffect(() => {
        const refresh = () => {
            try {
                map.invalidateSize({ animate: false });
            } catch {
                // Ignore if map unmounting
            }
        };
        const rafId = window.requestAnimationFrame(refresh);
        const timerId = window.setTimeout(refresh, 150);
        const container = map.getContainer();
        let observer = null;
        if (typeof window.ResizeObserver === "function" && container) {
            observer = new window.ResizeObserver(refresh);
            observer.observe(container);
        }
        return () => {
            window.cancelAnimationFrame(rafId);
            window.clearTimeout(timerId);
            observer?.disconnect();
        };
    }, [map]);
    return null;
}

function MapClickPicker({ enabled, onSelectLocation }) {
    useMapEvents({
        click(e) {
            if (!enabled || typeof onSelectLocation !== "function") return;
            const { lat, lng } = e.latlng;
            if (isValidCoordinates(lat, lng)) {
                onSelectLocation({
                    latitude: Number(lat.toFixed(6)),
                    longitude: Number(lng.toFixed(6)),
                    source: "MANUAL",
                });
            }
        },
    });
    return null;
}

/**
 * Reusable interactive OpenStreetMap / Leaflet dispatch map for PCRN L1 and L2.
 * Never invents coordinates and never runs independent radius-expansion timers;
 * radius rings render strictly from backend dispatch state passed via props.
 */
export default function DispatchMap({
    caseLocation = null,
    responders = EMPTY_RESPONDERS,
    dispatchStatus = null,
    currentRadiusM = null,
    stageRadiiM = DISPATCH_RADIUS_STEPS_M,
    allowPickLocation = false,
    onSelectLocation = null,
    heightClass = "h-[380px] sm:h-[440px]",
    emptyMessage = "No valid geographic coordinates are currently authorized for display.",
    showResponderLegend = true,
    pickBannerText = "Manual location mode active — click anywhere on the map to set approximate coordinates.",
}) {
    const caseLat = parseCoordinate(caseLocation?.latitude);
    const caseLon = parseCoordinate(caseLocation?.longitude);
    const hasCaseCoords = isValidCoordinates(caseLat, caseLon);

    const validResponders = useMemo(
        () =>
            (responders || [])
                .map((r) => {
                    const lat = parseCoordinate(r.latitude);
                    const lng = parseCoordinate(r.longitude);
                    if (!isValidCoordinates(lat, lng)) return null;
                    const stale =
                        typeof r.stale === "boolean"
                            ? r.stale
                            : isLocationStale(r.recordedAt, MAP_CONFIG.freshnessMinutes);
                    return { ...r, latitude: lat, longitude: lng, stale };
                })
                .filter(Boolean),
        [responders],
    );

    const firstValidResponder = validResponders[0] || null;

    const mapCenter = useMemo(() => {
        if (hasCaseCoords) return [caseLat, caseLon];
        if (firstValidResponder) {
            return [firstValidResponder.latitude, firstValidResponder.longitude];
        }
        return MAP_CONFIG.defaultCenter;
    }, [hasCaseCoords, caseLat, caseLon, firstValidResponder]);

    const normalizedRadiusM = Number(currentRadiusM);
    const isActiveSearch =
        hasCaseCoords &&
        ["PENDING", "SEARCHING", "EXPANDING"].includes(String(dispatchStatus || "").toUpperCase()) &&
        Number.isFinite(normalizedRadiusM) &&
        normalizedRadiusM > 0;

    const zoomForRadius = useMemo(() => {
        if (!isActiveSearch) return hasCaseCoords ? 14 : MAP_CONFIG.defaultZoom;
        if (normalizedRadiusM <= 1000) return 15;
        if (normalizedRadiusM <= 2000) return 14;
        if (normalizedRadiusM <= 5000) return 13;
        return 12;
    }, [isActiveSearch, hasCaseCoords, normalizedRadiusM]);

    const accuracyCircleM = useMemo(() => {
        const raw = Number(caseLocation?.accuracyM);
        if (!hasCaseCoords || isActiveSearch || !Number.isFinite(raw)) return null;
        return raw > 30 && raw <= 20000 ? raw : null;
    }, [hasCaseCoords, isActiveSearch, caseLocation?.accuracyM]);

    return (
        <div className="space-y-2" data-testid="dispatch-map-wrapper">
            {!hasCaseCoords && !firstValidResponder && (
                <div
                    role="status"
                    data-testid="dispatch-map-missing-coords"
                    className="rounded-xl border border-border bg-muted/40 px-4 py-2.5 text-xs text-secondary"
                >
                    {emptyMessage}
                </div>
            )}

            {allowPickLocation && (
                <div
                    data-testid="map-pick-banner"
                    className="rounded-xl border border-primary/30 bg-soft-teal px-3.5 py-2 text-xs text-primary font-medium"
                >
                    {pickBannerText}
                </div>
            )}

            <div className={`relative w-full overflow-hidden rounded-2xl border border-border bg-card ${heightClass}`}>
                <MapContainer
                    center={mapCenter}
                    zoom={zoomForRadius}
                    scrollWheelZoom={true}
                    className="h-full w-full z-0"
                >
                    <TileLayer
                        url={MAP_CONFIG.tileUrl}
                        attribution={MAP_CONFIG.attribution}
                        maxZoom={MAP_CONFIG.maxZoom}
                    />
                    <MapInvalidateSize />
                    <RecenterView
                        lat={mapCenter[0]}
                        lng={mapCenter[1]}
                        zoom={zoomForRadius}
                        isActiveSearch={isActiveSearch}
                        hasCoords={hasCaseCoords || Boolean(firstValidResponder)}
                    />
                    <MapClickPicker
                        enabled={allowPickLocation}
                        onSelectLocation={onSelectLocation}
                    />

                    {/* Approximate GPS accuracy radius when coarse fix is active */}
                    {accuracyCircleM != null && (
                        <Circle
                            center={[caseLat, caseLon]}
                            radius={accuracyCircleM}
                            pathOptions={{
                                color: "#dc2626",
                                weight: 1.5,
                                dashArray: "5 5",
                                fillColor: "#dc2626",
                                fillOpacity: 0.08,
                            }}
                        />
                    )}

                    {/* Subtle configured stage rings while search is actively expanding */}
                    {isActiveSearch &&
                        (stageRadiiM || [])
                            .filter((r) => Number(r) > normalizedRadiusM)
                            .map((r) => (
                                <Circle
                                    key={`stage-ring-${r}`}
                                    center={[caseLat, caseLon]}
                                    radius={Number(r)}
                                    pathOptions={{
                                        color: "#64748b",
                                        weight: 1,
                                        dashArray: "6 6",
                                        fillOpacity: 0,
                                    }}
                                />
                            ))}

                    {/* Current backend dispatch search radius in meters */}
                    {isActiveSearch && (
                        <Circle
                            center={[caseLat, caseLon]}
                            radius={normalizedRadiusM}
                            pathOptions={{
                                color: "#0d9488",
                                weight: 2.5,
                                fillColor: "#0d9488",
                                fillOpacity: 0.12,
                            }}
                        />
                    )}

                    {/* Authorized or selected incident marker */}
                    {hasCaseCoords && (
                        <Marker
                            position={[caseLat, caseLon]}
                            icon={CASE_ICON}
                            draggable={Boolean(allowPickLocation && typeof onSelectLocation === "function")}
                            eventHandlers={
                                allowPickLocation && typeof onSelectLocation === "function"
                                    ? {
                                          dragend(e) {
                                              const pos = e.target.getLatLng();
                                              if (isValidCoordinates(pos?.lat, pos?.lng)) {
                                                  onSelectLocation({
                                                      latitude: Number(pos.lat.toFixed(6)),
                                                      longitude: Number(pos.lng.toFixed(6)),
                                                      source: "MANUAL",
                                                  });
                                              }
                                          },
                                      }
                                    : undefined
                            }
                        >
                            <Popup>
                                <div className="space-y-1 text-xs min-w-[180px]">
                                    <div className="font-semibold text-sm">
                                        {caseLocation?.caseCode || "Reported Case"}
                                    </div>
                                    {caseLocation?.area && <div>Area: {caseLocation.area}</div>}
                                    {caseLocation?.status && <div>Status: {caseLocation.status}</div>}
                                    <div>Coords: {formatCoordinates(caseLat, caseLon)}</div>
                                    <div>
                                        Source: {SOURCE_LABELS[caseLocation?.source || "APPROXIMATE"] || caseLocation?.source}
                                    </div>
                                    {isActiveSearch && (
                                        <div>Current dispatch radius: {formatDistance(normalizedRadiusM)}</div>
                                    )}
                                </div>
                            </Popup>
                        </Marker>
                    )}

                    {/* Responder markers (using actual stored coordinates only) */}
                    {validResponders.map((r) => {
                        const icon = r.assigned
                            ? RESPONDER_ASSIGNED_ICON
                            : r.stale || r.available === false
                              ? RESPONDER_STALE_ICON
                              : RESPONDER_ELIGIBLE_ICON;
                        return (
                            <Marker
                                key={r.id || `${r.latitude}-${r.longitude}`}
                                position={[r.latitude, r.longitude]}
                                icon={icon}
                            >
                                <Popup>
                                    <div className="space-y-1 text-xs min-w-[190px]">
                                        <div className="font-semibold text-sm">
                                            {r.label || "PCRN Responder"}
                                        </div>
                                        <div>
                                            State:{" "}
                                            {r.assigned
                                                ? "Assigned"
                                                : r.stale
                                                  ? "Stale location"
                                                  : r.available === false
                                                    ? "Unavailable"
                                                    : "Eligible / Available"}
                                        </div>
                                        {r.distanceM != null && (
                                            <div>Distance: {formatDistance(r.distanceM)}</div>
                                        )}
                                        <div>Coords: {formatCoordinates(r.latitude, r.longitude)}</div>
                                        <div>Updated: {formatLocationAge(r.recordedAt)}</div>
                                        {r.accuracyM != null && <div>Accuracy: ±{Math.round(r.accuracyM)} m</div>}
                                        <div>
                                            Source: {SOURCE_LABELS[r.source || "GPS"] || r.source}
                                        </div>
                                    </div>
                                </Popup>
                            </Marker>
                        );
                    })}
                </MapContainer>
            </div>

            {/* Compact map legend */}
            <div className="flex flex-wrap items-center gap-x-4 gap-y-1.5 text-[11px] text-muted px-1">
                <span className="inline-flex items-center gap-1.5">
                    <span className="h-2.5 w-2.5 rounded-full bg-red-600 inline-block" />{" "}
                    {showResponderLegend ? "Case location" : "Selected incident location"}
                </span>
                {showResponderLegend && (
                    <>
                        <span className="inline-flex items-center gap-1.5">
                            <span className="h-2.5 w-2.5 rounded-full bg-teal-600 inline-block" /> Eligible responder
                        </span>
                        <span className="inline-flex items-center gap-1.5">
                            <span className="h-2.5 w-2.5 rounded-full bg-green-600 ring-1 ring-yellow-300 inline-block" /> Assigned responder
                        </span>
                        <span className="inline-flex items-center gap-1.5">
                            <span className="h-2.5 w-2.5 rounded-full bg-slate-500 ring-1 ring-amber-500 inline-block" /> Stale / unavailable
                        </span>
                    </>
                )}
            </div>
        </div>
    );
}
