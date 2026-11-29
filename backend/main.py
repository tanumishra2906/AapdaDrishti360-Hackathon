"""
main.py
Phase 7/12 - FastAPI backend for AapdaDrishti 360. Now region-aware:
every endpoint takes {region} as a path param and reads from
regions/{region}/data/processed/.
"""

from fastapi import FastAPI, HTTPException
from fastapi.middleware.cors import CORSMiddleware
from pydantic import BaseModel
from typing import Any, Optional
from enum import Enum
import pandas as pd
import geopandas as gpd
import json
import os
import importlib
import logging
import math
import re
import shutil
import subprocess
import tempfile
import threading
import uuid
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timezone
from pathlib import Path
from dotenv import load_dotenv

from fastapi import UploadFile, File, Form, status
from fastapi.staticfiles import StaticFiles

from regions.hazard_layers import (
    HazardLayerUnavailable,
    build_disaster_catalog,
    filter_hazards,
)
from regions.rerouting import reroute_region

REGIONS = {"uttarakhand", "odisha"}
BACKEND_DIR = Path(__file__).resolve().parent
load_dotenv(BACKEND_DIR / ".env")
PROJECT_ROOT = BACKEND_DIR.parent
AI_OUTPUT_DIR = BACKEND_DIR / "ai_outputs"
AI_OUTPUT_DIR.mkdir(parents=True, exist_ok=True)
MAX_AI_UPLOAD_BYTES = 100 * 1024 * 1024
ALLOWED_AI_VIDEO_EXTENSIONS = {".mp4", ".mov", ".avi"}
ALLOWED_AI_IMAGE_EXTENSIONS = {".jpg", ".jpeg", ".png", ".webp"}
ALLOWED_AI_MEDIA_EXTENSIONS = ALLOWED_AI_VIDEO_EXTENSIONS | ALLOWED_AI_IMAGE_EXTENSIONS
AI_PERSON_DETECTION_TYPES = frozenset({"accident", "flood", "earthquake", "fire", "night"})
AI_ROAD_OBSTRUCTION_TYPE = "road_obstruction"
AI_DISASTER_TYPES = AI_PERSON_DETECTION_TYPES | {AI_ROAD_OBSTRUCTION_TYPE}
AI_JOBS = {}
AI_JOBS_LOCK = threading.Lock()
AI_EXECUTOR = ThreadPoolExecutor(max_workers=1, thread_name_prefix="aapda-ai")
LOGGER = logging.getLogger("aapdadrishti.ai")

def get_proc(region: str):
    if region not in REGIONS:
        raise HTTPException(status_code=404, detail=f"Unknown region '{region}'. Valid: {sorted(REGIONS)}")
    return str(BACKEND_DIR / "regions" / region / "data" / "processed")

def _file_path(region: str, name: str):
    return os.path.join(get_proc(region), name)

def _require_file(region: str, name: str):
    path = _file_path(region, name)
    if not os.path.exists(path):
        raise HTTPException(status_code=503, detail=f"{name} not found for region '{region}'. Has this phase's script been run?")
    return path

def _route_module(region: str):
    """Loads the correct region's score_route_feasibility module."""
    get_proc(region)  # validates region, raises 404 if unknown
    return importlib.import_module(f"regions.{region}.score_route_feasibility")


app = FastAPI(
    title="AapdaDrishti 360 API",
    description="GIS decision-support API for hazard red-zones, relocation "
                 "site suitability, route feasibility, and rescue case data. "
                 "Built for PS 26191 (SIH 2026).",
    version="0.2.0",
)
app.mount("/ai/outputs", StaticFiles(directory=str(AI_OUTPUT_DIR)), name="ai-outputs")

app.add_middleware(
    CORSMiddleware,
    allow_origins=[
        "http://localhost:3000",
        "http://localhost:5173",
        "http://127.0.0.1:5173",
        "https://aapdadrishti360.vercel.app",
    ],
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)


def _update_ai_job(job_id: str, **updates):
    with AI_JOBS_LOCK:
        job = AI_JOBS.get(job_id)
        if job is not None:
            job.update(updates)


def _convert_video_for_browser(source_path: Path, destination_path: Path):
    """Transcode OpenCV's intermediate MP4 to broadly playable H.264."""
    import imageio_ffmpeg

    ffmpeg = imageio_ffmpeg.get_ffmpeg_exe()
    result = subprocess.run(
        [
            ffmpeg, "-y", "-i", str(source_path), "-c:v", "libx264",
            "-preset", "fast", "-crf", "23", "-pix_fmt", "yuv420p",
            "-movflags", "+faststart", "-an", str(destination_path),
        ],
        capture_output=True,
        text=True,
        check=False,
    )
    if result.returncode != 0 or not destination_path.is_file() or destination_path.stat().st_size == 0:
        detail = result.stderr[-2000:] if result.stderr else "ffmpeg produced no output."
        raise RuntimeError(f"Could not create browser-playable H.264 video: {detail}")


def _process_ai_job(job_id: str, disaster_type: str, raw_media_path: Path, job_dir: Path,
                    source_filename: str, base_lat, base_lon, altitude_m, camera_fov_degrees,
                    region: str, corridor_context=None):
    _update_ai_job(job_id, status="processing", stage="Running AI detection")
    is_image = raw_media_path.suffix.lower() in ALLOWED_AI_IMAGE_EXTENSIONS
    is_road_obstruction_mode = disaster_type == AI_ROAD_OBSTRUCTION_TYPE
    try:
        import sys

        if str(PROJECT_ROOT) not in sys.path:
            sys.path.insert(0, str(PROJECT_ROOT))
        processed_video_url = None
        processed_image_url = None
        detected_cases = []
        processing_time_seconds = None
        model_display_name = "Gemini Road Obstruction Review"

        if not is_image and disaster_type in AI_PERSON_DETECTION_TYPES:
            detector = importlib.import_module("model.detect")
            intermediate_video = job_dir / "annotated_intermediate.mp4"
            result = detector.run_detection(
                str(raw_media_path),
                output_path=str(intermediate_video),
                evidence_dir=str(job_dir / "evidence"),
                disaster_type=disaster_type,
                headless=True,
                base_lat=base_lat,
                base_lon=base_lon,
                altitude_m=altitude_m,
                camera_fov_degrees=camera_fov_degrees,
                job_id=job_id,
            )

            _update_ai_job(job_id, stage="Building rescue cases")
            processed_video = job_dir / "processed.mp4"
            _convert_video_for_browser(intermediate_video, processed_video)
            intermediate_video.unlink(missing_ok=True)
            Path(result["rescue_cases_path"]).replace(job_dir / "rescue_cases.json")
            cases_path = job_dir / "rescue_cases.json"
            with cases_path.open("r", encoding="utf-8") as cases_file:
                detected_cases = json.load(cases_file)
            processed_video_url = f"/ai/outputs/{job_id}/processed.mp4"
            processing_time_seconds = result["processing_time_seconds"]
            model_display_name = result["model_display_name"]
        elif not is_image:
            _update_ai_job(job_id, stage="Preparing road-obstruction video")
            processed_video = job_dir / "processed.mp4"
            _convert_video_for_browser(raw_media_path, processed_video)
            processed_video_url = f"/ai/outputs/{job_id}/processed.mp4"
        else:
            processed_image_url = f"/ai/outputs/{job_id}/{raw_media_path.name}"

        processed_at = datetime.now(timezone.utc).isoformat(timespec="seconds")
        detected_cases = [
            {
                **case,
                "job_id": job_id,
                "source_filename": case.get("source_filename") or source_filename,
                "model_display_name": model_display_name,
                "analysis_mode": disaster_type,
                "processed_at": processed_at,
                "processed_video_url": processed_video_url,
                "candidate_status": case.get("candidate_status") or case.get("status") or "AI Candidate",
                "status": case.get("status") or "AI Candidate",
                "review_status": case.get("review_status") or "Pending Officer Review",
                "case_type": case.get("case_type") or "Potential Survivor",
            }
            for case in detected_cases
        ]
        if not is_image:
            with (job_dir / "rescue_cases.json").open("w", encoding="utf-8") as cases_file:
                json.dump(detected_cases, cases_file, indent=2)

        obstruction_analysis = None
        detected_obstructions = []
        road_condition_results = []
        coordinate_source = "uploaded_drone_telemetry" if base_lat is not None else "unavailable"
        if is_road_obstruction_mode:
            _update_ai_job(job_id, stage="Reviewing road access")
            road_conditions = importlib.import_module("regions.road_conditions")
            drone_review = importlib.import_module("regions.drone_verify")
            detection = drone_review.analyze_media(
                str(raw_media_path),
                evidence_dir=str(job_dir / "evidence"),
            )
            obstruction_analysis = {
                key: value for key, value in detection.items()
                if key != "evidence_path"
            }
            coordinates = road_conditions.resolve_coordinates(
                raw_media_path, base_lat, base_lon
            )
            coordinate_source = coordinates.get("source") if coordinates else "unavailable"
            evidence_reference = (
                f"/ai/outputs/{job_id}/evidence/road_obstruction.jpg"
                if detection.get("evidence_path") else None
            )
            media_reference = processed_image_url or processed_video_url
            condition = road_conditions.create_condition(
                region=region,
                job_id=job_id,
                source_filename=source_filename,
                media_reference=media_reference,
                evidence_reference=evidence_reference,
                media_hash=road_conditions.media_sha256(raw_media_path),
                detection=detection,
                coordinates=coordinates,
                corridor_context=corridor_context,
            )
            road_condition_results.append(condition)
            if detection.get("obstruction_detected"):
                detected_obstructions.append(condition)

        _update_ai_job(
            job_id,
            status="completed",
            stage="Completed",
            source_filename=source_filename,
            processed_at=processed_at,
            region=region,
            media_type="image" if is_image else "video",
            model_display_name=model_display_name,
            processed_video_url=processed_video_url,
            processed_image_url=processed_image_url,
            detected_cases=detected_cases,
            obstruction_analysis=obstruction_analysis,
            detected_obstructions=detected_obstructions,
            road_condition_results=road_condition_results,
            corridor_context=corridor_context,
            processing_time_seconds=processing_time_seconds,
            coordinate_source=coordinate_source,
        )
    except Exception as exc:
        LOGGER.exception("AI processing job %s failed", job_id)
        shutil.rmtree(job_dir, ignore_errors=True)
        _update_ai_job(job_id, status="failed", stage="Failed", error=str(exc))
    finally:
        if not is_image:
            raw_media_path.unlink(missing_ok=True)


@app.post("/ai/jobs", status_code=status.HTTP_202_ACCEPTED)
async def create_ai_job(
    video: UploadFile = File(...),
    disaster_type: str = Form(...),
    region: str = Form("uttarakhand"),
    base_lat: Optional[float] = Form(None),
    base_lon: Optional[float] = Form(None),
    altitude_m: Optional[float] = Form(None),
    camera_fov_degrees: Optional[float] = Form(None),
    corridor_village: Optional[str] = Form(None),
    corridor_site: Optional[str] = Form(None),
    corridor_id: Optional[str] = Form(None),
    route_disaster_type: Optional[str] = Form(None),
):
    extension = Path(video.filename or "").suffix.lower()
    if extension not in ALLOWED_AI_MEDIA_EXTENSIONS:
        raise HTTPException(status_code=415, detail="Upload a JPG, JPEG, PNG, WEBP, MP4, MOV, or AVI file.")
    if region not in REGIONS:
        raise HTTPException(status_code=422, detail=f"region must be one of {sorted(REGIONS)}.")
    if disaster_type not in AI_DISASTER_TYPES:
        raise HTTPException(status_code=422, detail=f"disaster_type must be one of {sorted(AI_DISASTER_TYPES)}.")
    is_road_obstruction_mode = disaster_type == AI_ROAD_OBSTRUCTION_TYPE
    if extension in ALLOWED_AI_IMAGE_EXTENSIONS and not is_road_obstruction_mode:
        raise HTTPException(status_code=415, detail="Person-detection analysis modes require an MP4, MOV, or AVI video.")
    corridor_context = None
    if is_road_obstruction_mode:
        if not corridor_village or not corridor_site:
            raise HTTPException(
                status_code=422,
                detail="Road-obstruction analysis requires corridor_village and corridor_site.",
            )
        corridor_village = corridor_village.strip()
        corridor_site = corridor_site.strip()
        villages_gdf = gpd.read_file(_require_file(region, "villages.geojson"))
        sites_gdf = gpd.read_file(_require_file(region, "relocation_sites.geojson"))
        if corridor_village not in set(villages_gdf["name"]):
            raise HTTPException(status_code=422, detail=f"Unknown corridor village '{corridor_village}'.")
        if corridor_site not in set(sites_gdf["name"]):
            raise HTTPException(status_code=422, detail=f"Unknown corridor site '{corridor_site}'.")
        if route_disaster_type:
            hazards_gdf = gpd.read_file(_require_file(region, "hazard_zones.geojson"))
            try:
                filter_hazards(hazards_gdf, route_disaster_type)
            except HazardLayerUnavailable as exc:
                raise HTTPException(status_code=422, detail=str(exc)) from exc
        expected_corridor_id = f"{region}:{corridor_village}:{corridor_site}"
        if corridor_id and corridor_id != expected_corridor_id:
            raise HTTPException(status_code=422, detail="corridor_id does not match the selected region, village, and site.")
        corridor_context = {
            "corridor_id": expected_corridor_id,
            "village": corridor_village,
            "site": corridor_site,
            "disaster_type": route_disaster_type,
        }
    if (base_lat is None) != (base_lon is None):
        raise HTTPException(status_code=422, detail="base_lat and base_lon must be provided together.")
    if any(value is not None and not math.isfinite(value) for value in (base_lat, base_lon, altitude_m, camera_fov_degrees)):
        raise HTTPException(status_code=422, detail="Drone telemetry values must be finite numbers.")
    if base_lat is not None and not -90 <= base_lat <= 90:
        raise HTTPException(status_code=422, detail="base_lat must be between -90 and 90.")
    if base_lon is not None and not -180 <= base_lon <= 180:
        raise HTTPException(status_code=422, detail="base_lon must be between -180 and 180.")
    if altitude_m is not None and altitude_m <= 0:
        raise HTTPException(status_code=422, detail="altitude_m must be greater than zero.")
    if camera_fov_degrees is not None and not 1 <= camera_fov_degrees < 180:
        raise HTTPException(status_code=422, detail="camera_fov_degrees must be between 1 and 179.")

    job_id = uuid.uuid4().hex
    job_dir = AI_OUTPUT_DIR / job_id
    job_dir.mkdir(parents=True, exist_ok=False)
    raw_media_path = job_dir / f"upload{extension}"
    source_filename = Path((video.filename or "recording").replace("\\", "/")).name
    total_bytes = 0
    try:
        with raw_media_path.open("wb") as upload_file:
            while True:
                chunk = await video.read(1024 * 1024)
                if not chunk:
                    break
                total_bytes += len(chunk)
                if total_bytes > MAX_AI_UPLOAD_BYTES:
                    raise HTTPException(status_code=413, detail="Media exceeds the 100-MB upload limit.")
                upload_file.write(chunk)
        if total_bytes == 0:
            raise HTTPException(status_code=400, detail="The uploaded media file is empty.")
    except Exception:
        shutil.rmtree(job_dir, ignore_errors=True)
        raise
    finally:
        await video.close()

    with AI_JOBS_LOCK:
        AI_JOBS[job_id] = {
            "job_id": job_id,
            "region": region,
            "disaster_type": disaster_type,
            "source_filename": source_filename,
            "created_at": datetime.now(timezone.utc).isoformat(timespec="seconds"),
            "status": "queued",
            "stage": "Queued",
            "corridor_context": corridor_context,
        }
    AI_EXECUTOR.submit(
        _process_ai_job,
        job_id,
        disaster_type,
        raw_media_path,
        job_dir,
        source_filename,
        base_lat,
        base_lon,
        altitude_m,
        camera_fov_degrees,
        region,
        corridor_context,
    )
    return {"job_id": job_id, "status": "queued"}


@app.get("/ai/jobs/{job_id}")
def get_ai_job(job_id: str):
    with AI_JOBS_LOCK:
        job = AI_JOBS.get(job_id)
        if job is None:
            raise HTTPException(status_code=404, detail="AI job not found.")
        return dict(job)


def _safe_ai_job_directory(job_id: str) -> Path:
    if not re.fullmatch(r"[0-9a-f]{32}", job_id):
        raise HTTPException(status_code=400, detail="Invalid AI job ID.")

    output_root = AI_OUTPUT_DIR.resolve(strict=True)
    job_dir = output_root / job_id
    try:
        resolved_job_dir = job_dir.resolve(strict=False)
    except (OSError, RuntimeError) as exc:
        raise HTTPException(status_code=400, detail="Invalid AI job path.") from exc

    if resolved_job_dir.parent != output_root or resolved_job_dir.name != job_id:
        raise HTTPException(status_code=400, detail="AI job path is outside the configured output directory.")
    if job_dir.is_symlink():
        raise HTTPException(status_code=400, detail="AI job directory cannot be a symbolic link.")
    if job_dir.exists() and not job_dir.is_dir():
        raise HTTPException(status_code=400, detail="AI job output is not a directory.")
    return job_dir


@app.delete("/ai/jobs/{job_id}")
def delete_ai_job(job_id: str):
    job_dir = _safe_ai_job_directory(job_id)
    with AI_JOBS_LOCK:
        job = AI_JOBS.get(job_id)
        if job is not None and job.get("status") in {"queued", "processing"}:
            raise HTTPException(status_code=409, detail="Cannot delete a queued or processing AI job.")
        if job is None and not job_dir.exists():
            raise HTTPException(status_code=404, detail="AI job and output directory were not found.")

        output_directory_deleted = job_dir.exists()
        files_deleted = 0
        if output_directory_deleted:
            files_deleted = sum(1 for path in job_dir.rglob("*") if path.is_file())
            try:
                shutil.rmtree(job_dir)
            except OSError as exc:
                LOGGER.exception("Could not delete AI output directory for job %s", job_id)
                raise HTTPException(status_code=500, detail="Could not delete AI job output.") from exc

        job_metadata_deleted = AI_JOBS.pop(job_id, None) is not None

    return {
        "job_id": job_id,
        "status": "deleted",
        "output_directory_deleted": output_directory_deleted,
        "files_deleted": files_deleted,
        "job_metadata_deleted": job_metadata_deleted,
    }


# ---------- Response models ----------

class Village(BaseModel):
    name: str
    lat: float
    lon: float
    coord_source: str
    population: Optional[int] = None
    red_zone_level: Optional[str] = None
    vulnerability_score: Optional[float] = None
    vulnerability_reason: Optional[str] = None


class RelocationSite(BaseModel):
    name: str
    lat: float
    lon: float
    baseline_hazard_score: Optional[float] = None
    safety_assessment: Optional[str] = None


class RouteFeasibility(BaseModel):
    village: str
    site: str
    distance_km: float
    travel_time_min: float
    hazard_score: float
    bridge_score: float
    distance_score: float
    base_feasibility: float
    verification_status: str
    verification_note: str
    route_feasibility_score: float
    disaster_type: Optional[str] = None

class VerificationStatus(str, Enum):
    verified_clear = "verified_clear"
    verified_blocked = "verified_blocked"
    unverified = "unverified"

class VerificationRequest(BaseModel):
    village: str
    site: str
    status: VerificationStatus
    note: str = ""


class RescueCase(BaseModel):
    case_id: str
    priority_label: str
    priority_score: float
    people_count: int
    estimated_lat: float
    estimated_lon: float
    error_radius_m: float
    hazard_flags: list
    is_still: bool
    stillness_seconds: Optional[float] = None
    evidence_file: str
    disaster_type: Optional[str] = None
    location_source: str
    nearest_village: str
    nearest_village_distance_km: float
    association_note: str


class SiteSuitability(BaseModel):
    village: str
    site: str
    suitability_score: float
    safety_score: float
    capacity_score: float
    access_score: float
    straight_line_km: float
    capacity_sufficient: bool
    resource_gap: str
    hazard_note: str


class BlockPointRequest(BaseModel):
    village: str
    site: str
    lat: Optional[float] = None
    lon: Optional[float] = None
    edge_id: Optional[dict[str, Any]] = None
    note: str = ""
    source: str = "manual"  # "manual" | "drone_ai"


class RoadConditionLocationRequest(BaseModel):
    lat: float
    lon: float
    selected_by: str = "Field Operator"


class RoadConditionStatusRequest(BaseModel):
    verification_status: str
    availability_status: Optional[str] = None
    updated_by: str = "Field Operator"


# ---------- Endpoints ----------

@app.get("/{region}/villages", response_model=list[Village])
def get_villages(region: str):
    path = _require_file(region, "villages.geojson")
    gdf = gpd.read_file(path)
    records = gdf.to_dict(orient="records")
    for r in records:
        r["red_zone_level"] = r.pop("zone", None)
    return records


@app.get("/{region}/disaster-types")
def get_disaster_types(region: str):
    path = _require_file(region, "hazard_zones.geojson")
    hazards = gpd.read_file(path)
    return build_disaster_catalog(region, hazards)


@app.get("/{region}/red-zones")
def get_red_zones(region: str, disaster_type: Optional[str] = None):
    path = _require_file(region, "hazard_zones.geojson")
    hazards = gpd.read_file(path)
    try:
        selected, _ = filter_hazards(hazards, disaster_type)
    except HazardLayerUnavailable as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc
    return json.loads(selected.to_json())


@app.get("/{region}/sites", response_model=list[RelocationSite])
def get_sites(region: str):
    path = _require_file(region, "relocation_sites.geojson")
    gdf = gpd.read_file(path)
    return gdf.to_dict(orient="records")


@app.get("/{region}/road-conditions")
def get_road_conditions(region: str, active_only: bool = True):
    get_proc(region)
    road_conditions = importlib.import_module("regions.road_conditions")
    try:
        return road_conditions.list_conditions(region, active_only=active_only)
    except RuntimeError as exc:
        raise HTTPException(status_code=503, detail=str(exc)) from exc


@app.post("/{region}/road-conditions/{detection_id}/location")
def set_road_condition_location(region: str, detection_id: str, req: RoadConditionLocationRequest):
    get_proc(region)
    if not math.isfinite(req.lat) or not -90 <= req.lat <= 90:
        raise HTTPException(status_code=422, detail="lat must be a finite value between -90 and 90.")
    if not math.isfinite(req.lon) or not -180 <= req.lon <= 180:
        raise HTTPException(status_code=422, detail="lon must be a finite value between -180 and 180.")
    road_conditions = importlib.import_module("regions.road_conditions")
    try:
        condition = road_conditions.set_condition_location(
            region, detection_id, req.lat, req.lon, req.selected_by
        )
    except (ImportError, OSError, RuntimeError, ValueError) as exc:
        raise HTTPException(status_code=503, detail=str(exc)) from exc
    if condition is None:
        raise HTTPException(status_code=404, detail="Road-condition detection not found.")
    return condition


@app.patch("/{region}/road-conditions/{detection_id}")
def update_road_condition(region: str, detection_id: str, req: RoadConditionStatusRequest):
    get_proc(region)
    road_conditions = importlib.import_module("regions.road_conditions")
    try:
        condition = road_conditions.update_condition(
            region,
            detection_id,
            req.verification_status,
            req.availability_status,
            req.updated_by,
        )
    except ValueError as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from exc
    except (ImportError, OSError, RuntimeError) as exc:
        raise HTTPException(status_code=503, detail=str(exc)) from exc
    if condition is None:
        raise HTTPException(status_code=404, detail="Road-condition detection not found.")
    return condition


@app.get("/{region}/suitability/{village}", response_model=list[SiteSuitability])
def get_suitability(region: str, village: str):
    filename = f"site_suitability_{village.lower()}.csv"
    path = _require_file(region, filename)
    df = pd.read_csv(path)
    return df.to_dict(orient="records")


@app.get(
    "/{region}/routes/{village}",
    response_model=list[RouteFeasibility],
    response_model_exclude_none=True,
)
def get_routes(region: str, village: str, disaster_type: Optional[str] = None):
    mod = _route_module(region)
    try:
        if disaster_type is None:
            df = mod.score_routes(village)
        else:
            df = mod.score_routes(village, disaster_type=disaster_type)
    except HazardLayerUnavailable as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc
    if df is None or df.empty:
        raise HTTPException(status_code=503, detail=f"No route data for '{village}' in {region}. Has build_routes.py been run?")
    return df.to_dict(orient="records")


@app.get("/{region}/recommendation/{village}")
def get_recommendation(region: str, village: str, disaster_type: Optional[str] = None):
    mod = _route_module(region)
    try:
        if disaster_type is None:
            df = mod.score_routes(village)
        else:
            df = mod.score_routes(village, disaster_type=disaster_type)
    except HazardLayerUnavailable as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc
    if df is None or df.empty:
        raise HTTPException(status_code=404, detail=f"No routes found for village '{village}' in {region}")
    top = df.iloc[0].to_dict()
    response = {
        "region": region,
        "village": village,
        "recommended_site": top["site"],
        "route_feasibility_score": top["route_feasibility_score"],
        "verification_status": top["verification_status"],
        "full_ranking": df.to_dict(orient="records"),
    }
    if disaster_type is not None:
        response["disaster_type"] = top.get("disaster_type", disaster_type)
    return response

@app.post("/{region}/verification/block-point")
def post_block_point(region: str, req: BlockPointRequest):
    """Calculate a temporary detour around a selected road segment."""
    villages_gdf = gpd.read_file(_require_file(region, "villages.geojson"))
    sites_gdf = gpd.read_file(_require_file(region, "relocation_sites.geojson"))
    village_row = villages_gdf[villages_gdf["name"] == req.village]
    site_row = sites_gdf[sites_gdf["name"] == req.site]

    if village_row.empty or site_row.empty:
        raise HTTPException(status_code=422, detail="Unknown village or site")

    result = reroute_region(
        region,
        village_row.iloc[0].geometry,
        site_row.iloc[0].geometry,
        lat=req.lat,
        lon=req.lon,
        edge_id=req.edge_id,
    )
    response = {
        **result,
        "region": region,
        "village": req.village,
        "site": req.site,
        "new_distance_km": result["alternative_distance_km"],
        "detour_added_km": result["additional_distance_km"],
    }
    response["message"] = (
        f"Detour found; additional distance is {result['additional_distance_km']} km."
        if result["success"]
        else result["failure_reason"]
    )
    return response


@app.post("/{region}/verification/drone-check")
async def post_drone_check(
    region: str,
    village: str = Form(...),
    site: str = Form(...),
    lat: float = Form(...),
    lon: float = Form(...),
    video: UploadFile = File(...),
):
    """Upload a drone video clip, run Gemini frame analysis, and if blocked,
    automatically reroute to the same site - same pipeline as the CLI tool,
    callable from the dashboard."""
    drone_mod = importlib.import_module("regions.drone_verify")

    with tempfile.NamedTemporaryFile(delete=False, suffix=".mp4") as tmp:
        content = await video.read()
        tmp.write(content)
        tmp_path = tmp.name

    try:
        result = drone_mod.run_drone_check(region, village, site, lat, lon, tmp_path)
    except RuntimeError as e:
        raise HTTPException(status_code=502, detail=str(e))
    finally:
        os.unlink(tmp_path)

    return result


@app.post("/{region}/verification")
def post_verification(region: str, req: VerificationRequest):
    villages_gdf = gpd.read_file(_require_file(region, "villages.geojson"))
    sites_gdf = gpd.read_file(_require_file(region, "relocation_sites.geojson"))
    valid_villages = set(villages_gdf["name"])
    valid_sites = set(sites_gdf["name"])

    if req.village not in valid_villages:
        raise HTTPException(status_code=422, detail=f"'{req.village}' is not a known village. Valid: {sorted(valid_villages)}")
    if req.site not in valid_sites:
        raise HTTPException(status_code=422, detail=f"'{req.site}' is not a known relocation site. Valid: {sorted(valid_sites)}")

    mod = _route_module(region)
    mod.set_verification(req.village, req.site, req.status.value, req.note)
    return {"status": "ok", "region": region, "village": req.village, "site": req.site, "set_to": req.status.value}


@app.get("/{region}/rescue-cases", response_model=list[RescueCase])
def get_rescue_cases(region: str):
    path = _require_file(region, "rescue_cases.json")
    with open(path) as f:
        return json.load(f)


@app.get("/{region}/routes/{village}/geometry")
def get_route_geometry(region: str, village: str):
    filename = f"routes_{village.lower()}.geojson"
    path = _require_file(region, filename)
    gdf = gpd.read_file(path)
    return json.loads(gdf.to_json())


@app.get("/{region}/villages/boundaries")
def get_village_boundaries(region: str):
    path = _require_file(region, "village_boundaries.geojson")
    with open(path) as f:
        return json.load(f)


@app.get("/{region}/sites/boundaries")
def get_site_boundaries(region: str):
    path = _require_file(region, "site_boundaries.geojson")
    with open(path) as f:
        return json.load(f)


@app.get("/")
def root():
    return {
        "project": "AapdaDrishti 360",
        "ps": "26191",
        "regions": sorted(REGIONS),
        "docs": "/docs",
        "note": "Data is a mix of real sources and clearly labeled estimates. "
                "See coord_source, location_source, and confidence fields throughout for provenance.",
    }
