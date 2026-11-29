"""Shared disaster-layer discovery, filtering, and route overlap helpers.

Availability is always derived from the regional ``hazard_zones.geojson``
file.  The labels below describe known stored values; they do not create
layers that are absent from a region's data.
"""

from pathlib import Path

import geopandas as gpd


NO_VERIFIED_HAZARD_LAYER_MESSAGE = (
    "No verified hazard layer is currently available for this disaster type."
)

HAZARD_TYPE_LABELS = {
    "cyclone": "Cyclone",
    "flood": "Flood / Storm Surge",
    "storm_surge": "Flood / Storm Surge",
    "coastal_erosion": "Coastal Erosion",
    "landslide": "Landslide",
    "cloudburst": "Cloudburst",
    "glof": "GLOF",
}


class HazardLayerUnavailable(ValueError):
    """Raised when a requested disaster has no feature in the regional data."""


def normalize_disaster_type(disaster_type):
    if disaster_type is None:
        return None
    return str(disaster_type).strip().lower().replace("-", "_").replace(" ", "_")


def load_hazards(processed_dir):
    path = Path(processed_dir) / "hazard_zones.geojson"
    return gpd.read_file(path)


def filter_hazards(hazards, disaster_type):
    """Return one actual hazard layer, or all layers when no type is supplied."""
    normalized = normalize_disaster_type(disaster_type)
    if normalized is None:
        return hazards.copy(), None

    if "hazard_type" not in hazards.columns:
        raise HazardLayerUnavailable(NO_VERIFIED_HAZARD_LAYER_MESSAGE)

    selected = hazards[
        hazards["hazard_type"].astype(str).str.lower() == normalized
    ].copy()
    if selected.empty:
        raise HazardLayerUnavailable(NO_VERIFIED_HAZARD_LAYER_MESSAGE)
    return selected, normalized


def _incident_status(features):
    searchable = " ".join(
        str(value)
        for column in ("name", "source")
        if column in features.columns
        for value in features[column].dropna().tolist()
    ).lower()
    return "Active" if "ongoing" in searchable else "Historical"


def _dataset_context(features):
    years = sorted(
        {
            int(year)
            for year in features.get("year", [])
            if year is not None and str(year).strip() and str(year).lower() != "nan"
        }
    )
    if len(features) == 1:
        name = str(features.iloc[0].get("name") or "Mapped incident")
        return f"{name} · {years[0]}" if years else name

    year_label = ""
    if years:
        year_label = str(years[0]) if len(years) == 1 else f"{years[0]}–{years[-1]}"
    count_label = f"{len(features)} incidents"
    return f"{count_label} · {year_label}" if year_label else count_label


def build_disaster_catalog(region, hazards):
    """Build the selector catalog in the source feature order."""
    available = []
    seen = set()
    if "hazard_type" in hazards.columns:
        for raw_value in hazards["hazard_type"].tolist():
            value = normalize_disaster_type(raw_value)
            if not value or value in seen or value not in HAZARD_TYPE_LABELS:
                continue
            seen.add(value)
            features = hazards[
                hazards["hazard_type"].astype(str).str.lower() == value
            ]
            available.append(
                {
                    "value": value,
                    "label": HAZARD_TYPE_LABELS[value],
                    "feature_count": int(len(features)),
                    "dataset": _dataset_context(features),
                    "last_updated": "Not supplied",
                    "status": _incident_status(features),
                }
            )

    return {
        "region": region,
        "default_disaster_type": available[0]["value"] if available else None,
        "available_disaster_types": available,
    }


def selected_route_overlaps(routes, processed_dir, village, disaster_type):
    """Replace aggregate route exposure with the selected layer's overlap.

    Route distance and bridge values remain sourced from the existing CSV.
    Only hazard overlap is recomputed from the stored route geometry.
    """
    hazards, normalized = filter_hazards(load_hazards(processed_dir), disaster_type)
    route_path = Path(processed_dir) / f"routes_{village.lower()}.geojson"
    route_geometries = gpd.read_file(route_path)

    if hazards.crs is None:
        hazards = hazards.set_crs("EPSG:4326")
    if route_geometries.crs is None:
        route_geometries = route_geometries.set_crs("EPSG:4326")

    metric_crs = hazards.estimate_utm_crs()
    if metric_crs is None:
        raise ValueError("Unable to determine a metric CRS for hazard overlap scoring.")

    hazards_metric = hazards.to_crs(metric_crs)
    routes_metric = route_geometries.to_crs(metric_crs)
    updated = routes.copy()

    for index, route in updated.iterrows():
        site = str(route.get("site", "")).strip().casefold()
        matches = routes_metric[
            routes_metric["site"].astype(str).str.strip().str.casefold() == site
        ]
        overlap_count = 0
        overlap_total_m = 0.0
        if not matches.empty:
            route_geometry = matches.iloc[0].geometry
            for hazard_geometry in hazards_metric.geometry:
                if route_geometry is None or hazard_geometry is None:
                    continue
                if route_geometry.intersects(hazard_geometry):
                    overlap_m = route_geometry.intersection(hazard_geometry).length
                    if overlap_m > 0:
                        overlap_count += 1
                        overlap_total_m += overlap_m

        updated.at[index, "hazard_overlap_count"] = overlap_count
        updated.at[index, "hazard_overlap_total_m"] = round(overlap_total_m, 1)

    return updated, normalized
