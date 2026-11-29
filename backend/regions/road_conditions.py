"""Persistent dynamic road conditions produced by drone-media review."""

import hashlib
import importlib
import json
import re
import subprocess
import threading
import uuid
from datetime import datetime, timezone
from pathlib import Path

import geopandas as gpd
from PIL import ExifTags, Image
from shapely.geometry import shape

from regions.hazard_layers import HazardLayerUnavailable, filter_hazards
from regions.rerouting import match_road_segment_graph, reroute_graph


BACKEND_DIR = Path(__file__).resolve().parents[1]
STORE_DIR = BACKEND_DIR / "runtime" / "road_conditions"
SUPPORTED_REGIONS = {"uttarakhand", "odisha"}
ACTIVE_VERIFICATION_STATUSES = {"detected", "probable", "confirmed"}
LOCATION_REQUIRED_MESSAGE = "Obstruction detected — location verification required."
ROAD_LOCATION_REQUIRED_MESSAGE = "Road location verification is required."
NO_SAFE_ALTERNATIVE_MESSAGE = "No verified safe alternative route available."
CORRIDOR_MISMATCH_MESSAGE = "The matched road segment is not part of the selected evacuation corridor; operator location verification is required."
AUTO_REROUTE_CONFIDENCE = 0.70
STORE_LOCK = threading.RLock()


def _now():
    return datetime.now(timezone.utc).isoformat(timespec="seconds")


def _store_path(region):
    if region not in SUPPORTED_REGIONS:
        raise ValueError(f"Unknown region '{region}'.")
    return STORE_DIR / f"{region}.json"


def _load(region):
    path = _store_path(region)
    if not path.exists():
        return []
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError) as error:
        raise RuntimeError(f"Road-condition store for '{region}' is unreadable: {error}") from error
    return data if isinstance(data, list) else []


def _save(region, records):
    path = _store_path(region)
    path.parent.mkdir(parents=True, exist_ok=True)
    temporary = path.with_suffix(".tmp")
    temporary.write_text(json.dumps(records, indent=2), encoding="utf-8")
    temporary.replace(path)


def list_conditions(region, active_only=True):
    with STORE_LOCK:
        records = _load(region)
    if active_only:
        records = [
            record for record in records
            if record.get("verification_status") in ACTIVE_VERIFICATION_STATUSES
            and record.get("availability_status") != "cleared"
        ]
    return sorted(records, key=lambda item: item.get("detected_at", ""), reverse=True)


def get_condition(region, detection_id):
    with STORE_LOCK:
        return next(
            (record for record in _load(region) if record.get("detection_id") == detection_id),
            None,
        )


def media_sha256(media_path):
    digest = hashlib.sha256()
    with Path(media_path).open("rb") as media_file:
        for chunk in iter(lambda: media_file.read(1024 * 1024), b""):
            digest.update(chunk)
    return digest.hexdigest()


def _ratio(value):
    try:
        return float(value)
    except (TypeError, ValueError, ZeroDivisionError):
        return 0.0


def _degrees(values, reference):
    degrees = _ratio(values[0]) + (_ratio(values[1]) / 60) + (_ratio(values[2]) / 3600)
    return -degrees if str(reference).upper() in {"S", "W"} else degrees


def _image_coordinates(media_path):
    try:
        with Image.open(media_path) as image:
            exif = image.getexif()
            gps_tag = getattr(getattr(ExifTags, "IFD", object()), "GPSInfo", 34853)
            gps_ifd = exif.get_ifd(gps_tag) if exif else {}
            gps = {ExifTags.GPSTAGS.get(key, key): value for key, value in gps_ifd.items()}
            if not all(key in gps for key in ("GPSLatitude", "GPSLatitudeRef", "GPSLongitude", "GPSLongitudeRef")):
                return None
            return {
                "lat": _degrees(gps["GPSLatitude"], gps["GPSLatitudeRef"]),
                "lon": _degrees(gps["GPSLongitude"], gps["GPSLongitudeRef"]),
                "source": "image_exif_gps",
            }
    except (OSError, ValueError, TypeError, KeyError):
        return None


def _video_coordinates(media_path):
    try:
        import imageio_ffmpeg

        ffmpeg = imageio_ffmpeg.get_ffmpeg_exe()
        result = subprocess.run(
            [ffmpeg, "-i", str(media_path), "-f", "ffmetadata", "-"],
            capture_output=True,
            text=True,
            check=False,
            timeout=20,
        )
        metadata = f"{result.stdout}\n{result.stderr}"
        match = re.search(
            r"(?:location(?:-eng)?\s*[=:]\s*)?([+-]\d{1,2}(?:\.\d+)?)([+-]\d{1,3}(?:\.\d+)?)(?:[+-]\d+(?:\.\d+)?)?/",
            metadata,
            flags=re.IGNORECASE,
        )
        if not match:
            return None
        lat, lon = float(match.group(1)), float(match.group(2))
        if -90 <= lat <= 90 and -180 <= lon <= 180:
            return {"lat": lat, "lon": lon, "source": "video_geospatial_metadata"}
    except (ImportError, OSError, subprocess.SubprocessError, ValueError):
        return None
    return None


def extract_embedded_coordinates(media_path):
    suffix = Path(media_path).suffix.lower()
    if suffix in {".jpg", ".jpeg", ".png", ".webp"}:
        return _image_coordinates(media_path)
    return _video_coordinates(media_path)


def resolve_coordinates(media_path, base_lat=None, base_lon=None):
    if base_lat is not None and base_lon is not None:
        return {"lat": float(base_lat), "lon": float(base_lon), "source": "uploaded_drone_telemetry"}
    return extract_embedded_coordinates(media_path)


def _processed_path(region, name):
    return BACKEND_DIR / "regions" / region / "data" / "processed" / name


def _load_route_context(region, disaster_type=None):
    route_builder = importlib.import_module(f"regions.{region}.build_routes")
    route_scorer = importlib.import_module(f"regions.{region}.score_route_feasibility")
    graph = route_builder.load_graph()
    villages = gpd.read_file(_processed_path(region, "villages.geojson"))
    sites = gpd.read_file(_processed_path(region, "relocation_sites.geojson"))
    try:
        hazards = gpd.read_file(_processed_path(region, "hazard_zones.geojson"))
        if disaster_type:
            hazards, _ = filter_hazards(hazards, disaster_type)
    except (OSError, ValueError):
        hazards = None
    return route_builder, route_scorer, graph, villages, sites, hazards


def _route_risk(route_builder, hazards, route_geometry):
    if hazards is None or route_geometry is None:
        return {"hazard_overlap_count": None, "hazard_warning": None}
    try:
        overlaps = route_builder.hazard_overlap(shape(route_geometry), hazards)
    except (AttributeError, KeyError, TypeError, ValueError):
        return {"hazard_overlap_count": None, "hazard_warning": "Alternative hazard exposure could not be evaluated."}
    return {
        "hazard_overlap_count": len(overlaps),
        "hazard_warning": (
            "Alternative intersects mapped historical hazard areas; operator review is required."
            if overlaps else None
        ),
    }


def recalculate_routes(region, road_segment, availability_status, corridor_context=None):
    if not road_segment or not road_segment.get("edge_id"):
        return {
            "status": "manual_location_required",
            "message": LOCATION_REQUIRED_MESSAGE,
            "affected_routes": [],
            "suggested_route": None,
        }
    try:
        route_builder, route_scorer, graph, villages, sites, hazards = _load_route_context(
            region,
            corridor_context.get("disaster_type") if corridor_context else None,
        )
    except (HazardLayerUnavailable, ImportError, OSError, ValueError, KeyError, TypeError) as error:
        return {
            "status": "routing_unavailable",
            "message": f"Routing API or road graph is unavailable: {error}",
            "affected_routes": [],
            "suggested_route": None,
        }

    selected_villages = villages
    selected_sites = sites
    if corridor_context:
        selected_villages = villages[villages["name"] == corridor_context.get("village")]
        selected_sites = sites[sites["name"] == corridor_context.get("site")]
        if selected_villages.empty or selected_sites.empty:
            return {
                "status": "invalid_corridor_context",
                "message": "The selected evacuation corridor is not available in the regional dataset.",
                "affected_routes": [],
                "suggested_route": None,
            }

    affected_routes = []
    routes_checked = 0
    corridor_mismatches = 0
    for _, village in selected_villages.iterrows():
        try:
            disaster_type = corridor_context.get("disaster_type") if corridor_context else None
            scored = (
                route_scorer.score_routes(village["name"], disaster_type=disaster_type)
                if disaster_type else route_scorer.score_routes(village["name"])
            )
            score_lookup = {
                str(row["site"]): row.to_dict()
                for _, row in scored.iterrows()
            } if scored is not None else {}
        except (HazardLayerUnavailable, OSError, ValueError, KeyError, TypeError):
            score_lookup = {}

        for _, site in selected_sites.iterrows():
            routes_checked += 1
            result = reroute_graph(
                graph,
                village.geometry,
                site.geometry,
                edge_id=road_segment["edge_id"],
                availability_status=availability_status,
            )
            if result.get("success"):
                route_score = score_lookup.get(str(site["name"]), {})
                original_minutes = route_score.get("travel_time_min")
                if original_minutes is None:
                    original_minutes = round((result["original_distance_km"] / 25) * 60, 1)
                original_minutes = float(original_minutes)
                alternative_minutes = round((result["alternative_distance_km"] / 25) * 60, 1)
                risk = _route_risk(route_builder, hazards, result.get("geometry"))
                feasibility = (
                    float(route_score["route_feasibility_score"])
                    if route_score.get("route_feasibility_score") is not None else 0.0
                )
                hazard_count = risk.get("hazard_overlap_count") or 0
                affected_routes.append({
                    "village": str(village["name"]),
                    "site": str(site["name"]),
                    "status": result["status"],
                    "original_route_status": route_score.get("verification_status", "UNVERIFIED - provisional"),
                    "route_feasibility_score": feasibility or None,
                    "alternative_rank_score": round(
                        feasibility - (hazard_count * 5) - max(0, result["additional_distance_km"]),
                        2,
                    ),
                    "original_distance_km": result["original_distance_km"],
                    "alternative_distance_km": result["alternative_distance_km"],
                    "additional_distance_km": result["additional_distance_km"],
                    "original_travel_time_min": original_minutes,
                    "alternative_travel_time_min": alternative_minutes,
                    "additional_travel_time_min": round(alternative_minutes - float(original_minutes), 1),
                    "geometry": result.get("geometry"),
                    "original_geometry": result.get("original_geometry"),
                    "safety_status": "requires_operator_verification",
                    **risk,
                })
            elif "not part of the current route" in (result.get("failure_reason") or ""):
                corridor_mismatches += 1
            elif result.get("blocked_edge"):
                affected_routes.append({
                    "village": str(village["name"]),
                    "site": str(site["name"]),
                    "status": "no_detour",
                    "message": NO_SAFE_ALTERNATIVE_MESSAGE,
                    "failure_reason": result.get("failure_reason"),
                })

    successful = [
        item for item in affected_routes
        if item.get("geometry") and item.get("status") in {"rerouted", "restricted_route"}
    ]
    successful.sort(
        key=lambda item: (
            -(float(item.get("alternative_rank_score") or 0)),
            float(item.get("additional_distance_km") or 0),
        )
    )
    if corridor_context and routes_checked and corridor_mismatches == routes_checked:
        return {
            "status": "corridor_mismatch",
            "message": CORRIDOR_MISMATCH_MESSAGE,
            "affected_routes": [],
            "suggested_route": None,
        }
    if not successful:
        return {
            "status": "no_safe_alternative",
            "message": NO_SAFE_ALTERNATIVE_MESSAGE,
            "affected_routes": affected_routes,
            "suggested_route": None,
        }
    selected_route = successful[0]
    return {
        "status": selected_route["status"],
        "message": (
            "Restricted segment penalized; the current corridor remains the safest available route."
            if selected_route["status"] == "restricted_route"
            else "AI-Suggested Alternative Route"
        ),
        "affected_routes": affected_routes,
        "suggested_route": selected_route,
    }


def _persist_record(region, record):
    with STORE_LOCK:
        records = _load(region)
        index = next(
            (position for position, item in enumerate(records) if item.get("detection_id") == record.get("detection_id")),
            None,
        )
        if index is None:
            records.append(record)
        else:
            records[index] = record
        _save(region, records)
    return record


def create_condition(
    region,
    job_id,
    source_filename,
    media_reference,
    evidence_reference,
    media_hash,
    detection,
    coordinates=None,
    corridor_context=None,
):
    if region not in SUPPORTED_REGIONS:
        raise ValueError(f"Unknown region '{region}'.")
    obstruction_detected = detection.get("obstruction_detected") is True
    road_visible = bool(detection.get("road_visible"))
    passage_status = detection.get("passage_status")
    if obstruction_detected:
        availability = passage_status if passage_status in {"blocked", "restricted"} else "restricted"
        analysis_outcome = availability
        category = detection.get("category") or "other_visible_obstruction"
    elif road_visible and passage_status == "clear":
        availability = "cleared"
        analysis_outcome = "clear"
        category = "none"
    else:
        availability = "restricted"
        analysis_outcome = "uncertain"
        category = "none"
    detected_availability = availability

    corridor_id = corridor_context.get("corridor_id") if corridor_context else "unassigned"
    fingerprint = hashlib.sha256(
        f"{region}:{corridor_id}:{media_hash}:{category}:{analysis_outcome}".encode("utf-8")
    ).hexdigest()
    with STORE_LOCK:
        duplicate = next((item for item in _load(region) if item.get("evidence_fingerprint") == fingerprint), None)
    if duplicate:
        duplicate["job_id"] = job_id
        duplicate["source_filename"] = source_filename
        duplicate["media_reference"] = media_reference
        duplicate["evidence_reference"] = evidence_reference
        duplicate["reason"] = detection.get("reason") or duplicate.get("reason")
        duplicate["last_detected_at"] = _now()
        duplicate["duplicate_observation_count"] = int(duplicate.get("duplicate_observation_count", 1)) + 1
        return _persist_record(region, duplicate)

    confidence = float(detection.get("confidence_score") or 0)
    verification_status = (
        "probable"
        if obstruction_detected and confidence >= AUTO_REROUTE_CONFIDENCE
        else "detected"
    )
    road_segment = None
    road_match = None
    location_message = None
    route_recalculation = {
        "status": "pending_location",
        "message": LOCATION_REQUIRED_MESSAGE if obstruction_detected else ROAD_LOCATION_REQUIRED_MESSAGE,
        "affected_routes": [],
        "suggested_route": None,
    }
    if coordinates:
        try:
            route_builder = importlib.import_module(f"regions.{region}.build_routes")
            graph = route_builder.load_graph()
            road_match = match_road_segment_graph(graph, coordinates["lat"], coordinates["lon"])
        except (ImportError, OSError, ValueError, KeyError, TypeError) as error:
            road_match = {"matched": False, "status": "graph_unavailable", "message": str(error)}
        road_segment = road_match if road_match.get("matched") else None
        location_message = None if road_segment else (
            LOCATION_REQUIRED_MESSAGE if obstruction_detected else ROAD_LOCATION_REQUIRED_MESSAGE
        )
        if road_segment and obstruction_detected and confidence >= AUTO_REROUTE_CONFIDENCE:
            route_recalculation = recalculate_routes(
                region,
                road_segment,
                availability,
                corridor_context=corridor_context,
            )
            if route_recalculation.get("status") == "corridor_mismatch":
                location_message = CORRIDOR_MISMATCH_MESSAGE
        elif road_segment and obstruction_detected:
            route_recalculation = {
                "status": "low_confidence",
                "message": "AI confidence is below the automatic rerouting threshold; operator confirmation is required.",
                "affected_routes": [],
                "suggested_route": None,
            }
        elif road_segment and analysis_outcome == "clear":
            route_recalculation = {
                "status": "clear_review_required",
                "message": "AI found no visible obstruction; an operator must verify the corridor before it is marked clear.",
                "affected_routes": [],
                "suggested_route": None,
            }
        elif road_segment:
            route_recalculation = {
                "status": "uncertain_review_required",
                "message": "Road access is uncertain; operator confirmation is required before rerouting.",
                "affected_routes": [],
                "suggested_route": None,
            }
    else:
        if corridor_context:
            location_message = (
                f"Media GPS is unavailable. This result is associated with "
                f"{corridor_context['village']} to {corridor_context['site']}, but no road segment "
                "was assigned; select the observed location manually."
            )
        else:
            location_message = LOCATION_REQUIRED_MESSAGE

    if obstruction_detected and (
        not road_segment or route_recalculation.get("status") == "corridor_mismatch"
    ):
        availability = "restricted"
        verification_status = "detected"

    detected_at = _now()
    record = {
        "detection_id": uuid.uuid4().hex,
        "region": region,
        "job_id": job_id,
        "source_filename": source_filename,
        "media_reference": media_reference,
        "evidence_reference": evidence_reference,
        "evidence_fingerprint": fingerprint,
        "duplicate_observation_count": 1,
        "category": category,
        "analysis_outcome": analysis_outcome,
        "obstruction_detected": obstruction_detected,
        "road_visible": road_visible,
        "reason": detection.get("reason") or (
            "Visible road obstruction detected" if obstruction_detected else "Road access could not be determined"
        ),
        "confidence": round(confidence, 3),
        "confidence_label": detection.get("confidence_label") or "unknown",
        "severity": detection.get("severity") or "unknown",
        "detection_timestamp_seconds": detection.get("detection_timestamp_seconds"),
        "coordinates": coordinates,
        "location_source": coordinates.get("source") if coordinates else None,
        "location_verification_status": (
            "corridor_review_required"
            if route_recalculation.get("status") == "corridor_mismatch"
            else "metadata_matched" if road_segment else "required"
        ),
        "location_message": location_message,
        "road_match_message": road_match.get("message") if road_match and not road_segment else None,
        "road_segment": road_segment,
        "road_match_status": road_match.get("status") if road_match else "location_unavailable",
        "corridor_context": corridor_context,
        "verification_status": verification_status,
        "detected_availability_status": detected_availability,
        "availability_status": availability,
        "detected_at": detected_at,
        "last_detected_at": detected_at,
        "route_recalculation": route_recalculation,
    }
    return _persist_record(region, record)


def set_condition_location(region, detection_id, lat, lon, selected_by="Field Operator"):
    record = get_condition(region, detection_id)
    if not record:
        return None
    route_builder = importlib.import_module(f"regions.{region}.build_routes")
    graph = route_builder.load_graph()
    match = match_road_segment_graph(graph, lat, lon)
    record["coordinates"] = {"lat": float(lat), "lon": float(lon), "source": "operator_map_selection"}
    record["location_source"] = "operator_map_selection"
    record["location_verified_by"] = selected_by
    record["location_verified_at"] = _now()
    if not match.get("matched"):
        location_required_message = (
            LOCATION_REQUIRED_MESSAGE
            if record.get("obstruction_detected") else ROAD_LOCATION_REQUIRED_MESSAGE
        )
        record["road_segment"] = None
        record["road_match_status"] = match.get("status", "unmatched")
        record["location_verification_status"] = "required"
        record["location_message"] = location_required_message
        record["road_match_message"] = match.get("message")
        record["route_recalculation"] = {
            "status": "manual_location_required",
            "message": location_required_message,
            "affected_routes": [],
            "suggested_route": None,
        }
    else:
        record["road_segment"] = match
        record["road_match_status"] = "matched"
        record["location_verification_status"] = "operator_selected"
        record["location_message"] = None
        record["road_match_message"] = None
        if record.get("obstruction_detected"):
            detected_availability = record.get("detected_availability_status")
            record["availability_status"] = (
                detected_availability
                if detected_availability in {"blocked", "restricted"} else "restricted"
            )
            record["route_recalculation"] = recalculate_routes(
                region,
                match,
                record["availability_status"],
                corridor_context=record.get("corridor_context"),
            )
            if record["route_recalculation"].get("status") == "corridor_mismatch":
                record["location_verification_status"] = "corridor_review_required"
                record["location_message"] = CORRIDOR_MISMATCH_MESSAGE
                record["availability_status"] = "restricted"
                record["verification_status"] = "detected"
            elif float(record.get("confidence") or 0) >= AUTO_REROUTE_CONFIDENCE:
                record["verification_status"] = "probable"
        elif record.get("analysis_outcome") == "clear":
            record["route_recalculation"] = {
                "status": "clear_review_required",
                "message": "AI found no visible obstruction; an operator must verify the corridor before it is marked clear.",
                "affected_routes": [],
                "suggested_route": None,
            }
        else:
            record["route_recalculation"] = {
                "status": "uncertain_review_required",
                "message": "Road access is uncertain; operator confirmation is required before rerouting.",
                "affected_routes": [],
                "suggested_route": None,
            }
    return _persist_record(region, record)


def update_condition(region, detection_id, verification_status, availability_status=None, updated_by="Field Operator"):
    record = get_condition(region, detection_id)
    if not record:
        return None
    if verification_status not in {"detected", "probable", "confirmed", "cleared", "rejected"}:
        raise ValueError("Unsupported road-condition verification status.")
    if availability_status is not None and availability_status not in {"blocked", "restricted", "cleared"}:
        raise ValueError("Unsupported road availability status.")
    record["verification_status"] = verification_status
    record["availability_status"] = availability_status or ("cleared" if verification_status in {"cleared", "rejected"} else record["availability_status"])
    record["updated_at"] = _now()
    record["updated_by"] = updated_by
    if verification_status in {"cleared", "rejected"}:
        record["route_recalculation"] = {
            "status": "cleared",
            "message": "Dynamic road condition removed from active routing overlays.",
            "affected_routes": [],
            "suggested_route": None,
        }
    elif record.get("road_segment"):
        record["route_recalculation"] = recalculate_routes(
            region,
            record["road_segment"],
            record["availability_status"],
            corridor_context=record.get("corridor_context"),
        )
    return _persist_record(region, record)
