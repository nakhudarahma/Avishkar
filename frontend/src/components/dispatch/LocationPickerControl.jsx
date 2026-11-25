import React, { useEffect, useState } from "react";
import { toast } from "sonner";
import { Compass, LocateFixed, MapPin, AlertTriangle, Save, Search, Loader2, CheckCircle2 } from "lucide-react";
import {
    formatCoordinates,
    formatLocationAge,
    isLocationStale,
    isValidCoordinates,
} from "@/lib/geo";
import { MAP_CONFIG } from "@/lib/mapConfig";
import {
    buildManualPinLocation,
    formatLocationSourceLabel,
    resolveBrowserGeolocation,
    searchPlaceLocations,
} from "@/lib/reportLocation";

export default function LocationPickerControl({
    location,
    onChangeLocation,
    onPersistLocation,
    pickOnMapActive = false,
    onTogglePickOnMap = null,
    saving = false,
    canPersist = false,
    autoSave = false,
    title = "Responder Position & Freshness",
    emptyText = "No responder coordinates set yet.",
    showFreshness = true,
    defaultManualOpen = false,
    gpsButtonLabel = "Use GPS",
    manualButtonLabel = "Manual Entry",
    manualSubmitLabel = "Set Manual / Approximate Coords",
}) {
    const [manualOpen, setManualOpen] = useState(Boolean(defaultManualOpen));
    const [latInput, setLatInput] = useState(
        location?.latitude != null ? String(location.latitude) : "",
    );
    const [lngInput, setLngInput] = useState(
        location?.longitude != null ? String(location.longitude) : "",
    );
    const [gpsBusy, setGpsBusy] = useState(false);
    const [permissionNote, setPermissionNote] = useState(null);
    const [placeQuery, setPlaceQuery] = useState("");
    const [placeSearching, setPlaceSearching] = useState(false);
    const [placeResults, setPlaceResults] = useState([]);
    const [placeError, setPlaceError] = useState("");

    const locLat = location?.latitude;
    const locLng = location?.longitude;

    useEffect(() => {
        if (isValidCoordinates(locLat, locLng)) {
            setLatInput(String(locLat));
            setLngInput(String(locLng));
        }
    }, [locLat, locLng]);

    const hasValid = location && isValidCoordinates(location.latitude, location.longitude);
    const isCoarseGps =
        hasValid &&
        String(location.source || "").toUpperCase() === "GPS" &&
        Number.isFinite(Number(location.accuracyM)) &&
        Number(location.accuracyM) > 1000;
    const stale = hasValid
        ? isLocationStale(location.recordedAt, MAP_CONFIG.freshnessMinutes)
        : true;

    const requestBrowserLocation = async () => {
        setGpsBusy(true);
        setPermissionNote(null);
        const result = await resolveBrowserGeolocation();
        setGpsBusy(false);

        if (result.ok) {
            setLatInput(String(result.location.latitude));
            setLngInput(String(result.location.longitude));
            setPermissionNote(null);
            onChangeLocation(result.location);
            if (result.location.isApproximate) {
                toast.info(
                    `Approximate network location set (±${(result.location.accuracyM / 1000).toFixed(1)} km). Search or drag the pin for exact placement.`,
                );
            } else {
                toast.success("GPS coordinates captured cleanly.");
            }
            return;
        }

        setPermissionNote(result.message);
        setManualOpen(true);
        toast.info("GPS unavailable — search your area, select on the map, or enter coordinates.");
    };

    const handlePlaceSearch = async () => {
        const q = placeQuery.trim();
        if (q.length < 2) {
            setPlaceError("Enter a street, station, landmark, or city (min 2 chars).");
            return;
        }
        setPlaceSearching(true);
        setPlaceError("");
        const res = await searchPlaceLocations(q);
        setPlaceSearching(false);
        if (!res.ok) {
            setPlaceResults([]);
            setPlaceError(res.error || "Unable to search places.");
            return;
        }
        setPlaceResults(res.results);
        if (res.results.length === 0) {
            setPlaceError("No matching places found. Try a broader locality or drop a pin on the map.");
        }
    };

    const handleSelectPlace = (place) => {
        setPlaceResults([]);
        setPlaceError("");
        setPlaceQuery(place.displayName.split(",").slice(0, 2).join(", "));
        onChangeLocation({
            latitude: place.latitude,
            longitude: place.longitude,
            accuracyM: null,
            recordedAt: new Date().toISOString(),
            source: "MANUAL",
            selectionMethod: "MAP_PIN",
            address: {
                area: place.area,
                district: place.district,
                state: place.state,
                displayName: place.displayName,
            },
        });
        toast.success("Location pin updated from search.");
    };

    const applyManualCoords = (e) => {
        e.preventDefault();
        const result = buildManualPinLocation(latInput, lngInput, "MANUAL_INPUT");
        if (!result.ok) {
            toast.error(result.error);
            return;
        }
        onChangeLocation(result.location);
        setPermissionNote(null);
        toast.info("Manual coordinates applied.");
    };

    return (
        <div className="rounded-2xl border border-border bg-card p-4 space-y-3" data-testid="location-picker-control">
            <div className="flex flex-wrap items-start justify-between gap-3">
                <div className="space-y-1">
                    <div className="text-xs uppercase tracking-wider text-muted font-semibold flex items-center gap-1.5">
                        <Compass className="h-3.5 w-3.5 text-primary" /> {title}
                    </div>
                    {hasValid ? (
                        <div className="text-sm text-foreground font-medium" data-testid="selected-coords-readout">
                            {formatCoordinates(location.latitude, location.longitude)}
                            <span className="ml-2 text-xs text-muted font-normal" data-testid="selected-location-source">
                                · Source: {formatLocationSourceLabel(location.source, location.selectionMethod)}
                                {location.accuracyM != null ? ` · ±${Math.round(location.accuracyM)}m` : ""}
                                {showFreshness && location.recordedAt
                                    ? ` · Updated ${formatLocationAge(location.recordedAt)}`
                                    : ""}
                            </span>
                        </div>
                    ) : (
                        <div className="text-sm text-secondary" data-testid="empty-coords-readout">
                            {emptyText}
                        </div>
                    )}
                </div>

                <div className="flex flex-wrap items-center gap-2">
                    <button
                        type="button"
                        onClick={requestBrowserLocation}
                        disabled={gpsBusy}
                        data-testid="use-gps-location-btn"
                        className="inline-flex items-center gap-1.5 rounded-full border border-border bg-background hover:bg-accent px-3.5 py-1.5 text-xs font-medium text-foreground disabled:opacity-60"
                    >
                        <LocateFixed className="h-3.5 w-3.5 text-primary" />
                        {gpsBusy ? "Locating…" : gpsButtonLabel}
                    </button>

                    {typeof onTogglePickOnMap === "function" && (
                        <button
                            type="button"
                            onClick={onTogglePickOnMap}
                            data-testid="pick-map-location-btn"
                            className={`inline-flex items-center gap-1.5 rounded-full border px-3.5 py-1.5 text-xs font-medium ${
                                pickOnMapActive
                                    ? "border-primary bg-soft-teal text-primary"
                                    : "border-border bg-background hover:bg-accent text-foreground"
                            }`}
                        >
                            <MapPin className="h-3.5 w-3.5" />
                            {pickOnMapActive ? "Click Map Pin Active" : "Pick on Map"}
                        </button>
                    )}

                    <button
                        type="button"
                        onClick={() => setManualOpen((v) => !v)}
                        data-testid="toggle-manual-coords-btn"
                        className="inline-flex items-center gap-1.5 rounded-full border border-border bg-background hover:bg-accent px-3.5 py-1.5 text-xs font-medium text-secondary"
                    >
                        {manualButtonLabel}
                    </button>

                    {autoSave && canPersist && saving && (
                        <span
                            data-testid="responder-location-syncing"
                            className="inline-flex items-center gap-1.5 rounded-full border border-border bg-background px-3 py-1.5 text-xs font-medium text-secondary"
                        >
                            <Loader2 className="h-3.5 w-3.5 animate-spin text-primary" /> Syncing…
                        </span>
                    )}

                    {autoSave && canPersist && !saving && hasValid && location?.saved && (
                        <span
                            data-testid="responder-location-synced"
                            className="inline-flex items-center gap-1.5 rounded-full border border-verified/30 bg-verified/10 px-3 py-1.5 text-xs font-medium text-verified"
                        >
                            <CheckCircle2 className="h-3.5 w-3.5" /> Auto-synced
                        </span>
                    )}

                    {!autoSave && canPersist && hasValid && typeof onPersistLocation === "function" && (
                        <button
                            type="button"
                            onClick={onPersistLocation}
                            disabled={saving}
                            data-testid="save-responder-location-btn"
                            className="inline-flex items-center gap-1.5 rounded-full bg-primary hover:bg-primary-hover text-primary-foreground px-3.5 py-1.5 text-xs font-medium disabled:opacity-60"
                        >
                            <Save className="h-3.5 w-3.5" />
                            {saving ? "Saving…" : "Save to Profile"}
                        </button>
                    )}
                </div>
            </div>

            <div className="space-y-1.5">
                <div className="flex flex-col sm:flex-row gap-2">
                    <div className="relative flex-1">
                        <Search className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 h-3.5 w-3.5 text-muted" />
                        <input
                            type="text"
                            value={placeQuery}
                            onChange={(e) => setPlaceQuery(e.target.value)}
                            onKeyDown={(e) => {
                                if (e.key === "Enter") {
                                    e.preventDefault();
                                    handlePlaceSearch();
                                }
                            }}
                            placeholder="Search area, station, landmark, or city on map..."
                            data-testid="place-search-input"
                            className="w-full rounded-xl border border-border bg-background pl-8 pr-3 py-1.5 text-xs text-foreground placeholder:text-muted focus:outline-none focus:ring-2 focus:ring-primary/40"
                        />
                    </div>
                    <button
                        type="button"
                        onClick={handlePlaceSearch}
                        disabled={placeSearching}
                        data-testid="place-search-btn"
                        className="inline-flex items-center justify-center gap-1.5 rounded-xl border border-border bg-background hover:bg-accent px-3.5 py-1.5 text-xs font-medium text-foreground disabled:opacity-60"
                    >
                        {placeSearching ? (
                            <>
                                <Loader2 className="h-3.5 w-3.5 animate-spin" /> Searching…
                            </>
                        ) : (
                            "Find on Map"
                        )}
                    </button>
                </div>

                {placeError && (
                    <div className="text-xs text-muted px-1">{placeError}</div>
                )}

                {placeResults.length > 0 && (
                    <div className="rounded-xl border border-border bg-background divide-y divide-border max-h-44 overflow-y-auto">
                        {placeResults.map((place) => (
                            <button
                                key={place.id}
                                type="button"
                                onClick={() => handleSelectPlace(place)}
                                data-testid="place-search-result"
                                className="w-full text-left px-3 py-2 text-xs hover:bg-accent/70 transition-colors flex items-start gap-2"
                            >
                                <MapPin className="h-3.5 w-3.5 text-primary shrink-0 mt-0.5" />
                                <span className="text-foreground leading-snug">{place.displayName}</span>
                            </button>
                        ))}
                    </div>
                )}
            </div>

            {isCoarseGps && (
                <div
                    role="status"
                    data-testid="gps-approximate-warning"
                    className="flex items-start gap-2 rounded-xl border border-pending/40 bg-pending/10 px-3 py-2 text-xs text-foreground"
                >
                    <AlertTriangle className="h-4 w-4 text-pending shrink-0 mt-0.5" />
                    <span>
                        Desktop/Wi-Fi location is approximate (±{(Number(location.accuracyM) / 1000).toFixed(1)} km). Use <strong>Find on Map</strong> above or click/drag the red pin on the map to set the exact spot.
                    </span>
                </div>
            )}

            {showFreshness && hasValid && stale && (
                <div
                    role="status"
                    data-testid="stale-location-warning"
                    className="flex items-center gap-2 rounded-xl border border-pending/40 bg-pending/10 px-3 py-2 text-xs text-pending"
                >
                    <AlertTriangle className="h-4 w-4 shrink-0" />
                    Location is older than {MAP_CONFIG.freshnessMinutes} minutes and will be excluded from narrow live dispatch matching until refreshed.
                </div>
            )}

            {permissionNote && (
                <div
                    role="status"
                    data-testid="gps-fallback-note"
                    className="rounded-xl border border-border bg-muted/40 px-3 py-2 text-xs text-secondary"
                >
                    {permissionNote}
                </div>
            )}

            {manualOpen && (
                <form
                    onSubmit={applyManualCoords}
                    data-testid="manual-coords-form"
                    className="grid grid-cols-1 sm:grid-cols-3 gap-2.5 rounded-xl border border-border bg-background p-3"
                >
                    <input
                        type="number"
                        step="any"
                        min="-90"
                        max="90"
                        value={latInput}
                        onChange={(e) => setLatInput(e.target.value)}
                        placeholder="Latitude (-90 to 90)"
                        data-testid="manual-lat-input"
                        required
                        className="rounded-lg border border-border bg-card px-3 py-1.5 text-xs text-foreground"
                    />
                    <input
                        type="number"
                        step="any"
                        min="-180"
                        max="180"
                        value={lngInput}
                        onChange={(e) => setLngInput(e.target.value)}
                        placeholder="Longitude (-180 to 180)"
                        data-testid="manual-lng-input"
                        required
                        className="rounded-lg border border-border bg-card px-3 py-1.5 text-xs text-foreground"
                    />
                    <button
                        type="submit"
                        data-testid="apply-manual-coords-btn"
                        className="rounded-lg bg-primary hover:bg-primary-hover text-primary-foreground px-3 py-1.5 text-xs font-medium"
                    >
                        {manualSubmitLabel}
                    </button>
                </form>
            )}
        </div>
    );
}
