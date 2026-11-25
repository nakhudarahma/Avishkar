import React, { useEffect, useMemo } from "react";
import { MapContainer, Popup, Rectangle, TileLayer, useMap } from "react-leaflet";
import "leaflet/dist/leaflet.css";
import { MAP_CONFIG } from "../../lib/mapConfig";
import {
    classifyMapCellStyle,
    formatCountOrSuppressed,
    getGridCellBounds,
} from "../../lib/analyticsHelpers";
import { ToneBadge } from "../StatusBadge";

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

function FitGridBounds({ cells }) {
    const map = useMap();

    useEffect(() => {
        if (!Array.isArray(cells) || cells.length === 0) return;
        const coords = cells
            .filter(
                (c) =>
                    Number.isFinite(Number(c.area_center_latitude)) &&
                    Number.isFinite(Number(c.area_center_longitude)),
            )
            .flatMap((c) => getGridCellBounds(c.area_center_latitude, c.area_center_longitude, c.cell_size));

        if (coords.length > 0) {
            try {
                map.invalidateSize({ animate: false });
                map.fitBounds(coords, { padding: [24, 24], maxZoom: 13 });
            } catch {
                // fallback to default center if bounds invalid
            }
        }
    }, [cells, map]);

    return null;
}

/**
 * Privacy-enforced aggregated geographic grid visualizer.
 * Renders minimum ~2.2 km grid polygons (cell_size >= 0.02 deg) and NEVER plots
 * individual incident markers or reporter coordinates.
 */
export function AnalyticsGridMap({ cells = [], blindSpots = [], cellSize = 0.05 }) {
    const validCells = useMemo(
        () =>
            (cells || []).filter(
                (c) =>
                    Number.isFinite(Number(c.area_center_latitude)) &&
                    Number.isFinite(Number(c.area_center_longitude)),
            ),
        [cells],
    );

    const validBlindSpots = useMemo(
        () =>
            (blindSpots || []).filter(
                (b) =>
                    Number.isFinite(Number(b.area_center_latitude)) &&
                    Number.isFinite(Number(b.area_center_longitude)),
            ),
        [blindSpots],
    );

    const allForBounds = useMemo(
        () => [...validCells, ...validBlindSpots],
        [validCells, validBlindSpots],
    );

    if (allForBounds.length === 0) {
        return (
            <div className="rounded-xl border border-dashed border-border bg-secondary/40 p-8 text-center text-sm text-muted-foreground">
                No geographic grid cells available for the selected filters. Silence or zero reports does not indicate low risk.
            </div>
        );
    }

    return (
        <div className="space-y-3">
            <div className="h-[380px] sm:h-[430px] w-full overflow-hidden rounded-xl border border-border relative z-0">
                <MapContainer
                    center={MAP_CONFIG.defaultCenter}
                    zoom={11}
                    maxZoom={14}
                    className="h-full w-full"
                    scrollWheelZoom={false}
                >
                    <TileLayer attribution={MAP_CONFIG.attribution} url={MAP_CONFIG.tileUrl} />
                    <MapInvalidateSize />
                    <FitGridBounds cells={allForBounds} />

                    {validCells.map((cell, idx) => {
                        const style = classifyMapCellStyle(cell);
                        const bounds = getGridCellBounds(
                            cell.area_center_latitude,
                            cell.area_center_longitude,
                            cell.cell_size || cellSize,
                        );
                        return (
                            <Rectangle
                                key={`cell-${cell.area_center_latitude}-${cell.area_center_longitude}-${idx}`}
                                bounds={bounds}
                                pathOptions={style}
                            >
                                <Popup>
                                    <div className="space-y-1.5 text-xs min-w-[200px]">
                                        <div className="font-semibold text-foreground">
                                            {cell.area_label || "Aggregated Grid Cell"}
                                        </div>
                                        <div className="flex items-center justify-between gap-2">
                                            <span className="text-muted-foreground">Indicator:</span>
                                            <span className="font-semibold">{cell.vulnerability_indicator}</span>
                                        </div>
                                        <div className="flex items-center justify-between gap-2">
                                            <span className="text-muted-foreground">Confidence:</span>
                                            <span>{cell.evidence_confidence}</span>
                                        </div>
                                        <div className="flex items-center justify-between gap-2">
                                            <span className="text-muted-foreground">Observations:</span>
                                            <span className="font-medium">
                                                {formatCountOrSuppressed(cell.observation_count, cell.suppressed)}
                                            </span>
                                        </div>
                                        <div className="flex items-center justify-between gap-2">
                                            <span className="text-muted-foreground">Human Verified:</span>
                                            <span className="font-medium">
                                                {formatCountOrSuppressed(cell.verified_count, cell.suppressed)}
                                            </span>
                                        </div>
                                        <div className="pt-1 border-t border-border text-[11px] text-muted-foreground">
                                            Grid {(cell.cell_size || cellSize).toFixed(2)}° (~{Math.round((cell.cell_size || cellSize) * 111)} km) · No individual child locations plotted
                                        </div>
                                    </div>
                                </Popup>
                            </Rectangle>
                        );
                    })}

                    {validBlindSpots.map((spot, idx) => {
                        const bounds = getGridCellBounds(
                            spot.area_center_latitude,
                            spot.area_center_longitude,
                            spot.cell_size || cellSize,
                        );
                        return (
                            <Rectangle
                                key={`blind-${spot.area_center_latitude}-${spot.area_center_longitude}-${idx}`}
                                bounds={bounds}
                                pathOptions={{
                                    color: "#4338ca",
                                    fillColor: "#6366f1",
                                    fillOpacity: 0.12,
                                    weight: 2,
                                    dashArray: "6 4",
                                }}
                            >
                                <Popup>
                                    <div className="space-y-1 text-xs min-w-[200px]">
                                        <div className="font-semibold text-indigo-700">
                                            Blind Spot · {spot.area_label || "Aggregated Area"}
                                        </div>
                                        <div>
                                            Prior Baseline: <b>{spot.historical_reporting_coverage}</b> reports
                                        </div>
                                        <div>
                                            Recent Window:{" "}
                                            <b>
                                                {spot.suppressed_recent
                                                    ? "Suppressed (<5)"
                                                    : spot.recent_observation_coverage}
                                            </b>
                                        </div>
                                        <div className="text-[11px] text-muted-foreground pt-1 border-t border-border">
                                            Drop in observations ≠ reduced harm. Field outreach may be needed.
                                        </div>
                                    </div>
                                </Popup>
                            </Rectangle>
                        );
                    })}
                </MapContainer>
            </div>

            <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
                <ToneBadge tone="emergency">High Intensity (k≥5, corroborated)</ToneBadge>
                <ToneBadge tone="pending">Moderate Intensity</ToneBadge>
                <ToneBadge tone="verified">Low Volume (k≥5)</ToneBadge>
                <ToneBadge tone="muted">Suppressed (&lt;5 obs)</ToneBadge>
                <span className="inline-flex items-center gap-1.5 rounded-full border border-indigo-400/50 bg-indigo-50/70 px-2.5 py-0.5 text-[11px] font-medium text-indigo-800">
                    <span className="h-2 w-2 rounded-full bg-indigo-600" />
                    Dashed Violet = Observation Blind Spot
                </span>
            </div>
        </div>
    );
}
