"""
drone_verify.py
Shared across regions - takes a drone image or sampled video frames and asks
Gemini whether visible evidence shows a road/bridge obstruction. The AI job
pipeline persists detections as dynamic road conditions; the legacy CLI path
can still report a blocked result to the manual block-point endpoint.

If every frame check fails (e.g. API error), this raises loudly instead
of silently reporting "clear" - a failed check is not the same as a
verified-safe road, and treating it that way would be actively dangerous
for a disaster-response tool.

Usage:
    python regions/drone_verify.py --region odisha --village Astaranga --site Bhubaneswar --lat 20.06 --lon 86.02 --video path/to/clip.mp4

Setup:
    pip install google-genai opencv-python --break-system-packages
    Set GEMINI_API_KEY as an environment variable (get a free key at https://aistudio.google.com/apikey)
"""

import argparse
import json
import os
from pathlib import Path
import cv2
import requests
from google import genai
from google.genai import types

GEMINI_API_KEY = os.environ.get("GEMINI_API_KEY")
FRAME_SAMPLE_RATE = 1  # 1 frame per second
API_BASE = "http://127.0.0.1:8000"

PROMPT = """Review this drone image only for visible road or bridge access conditions.
Do not infer a confirmed closure from a generic object. Determine whether a road/bridge is visible and whether visible evidence shows landslide/debris, floodwater, fallen trees, collapsed structures, a damaged/collapsed bridge, or another road obstruction.
Answer strictly as JSON with no other text using this schema:
{"road_visible": true/false, "obstruction_detected": true/false, "category": "landslide_debris|floodwater|fallen_tree|collapsed_structure|damaged_bridge|other_visible_obstruction|none", "passage_status": "blocked|restricted|unknown|clear", "severity": "low|moderate|high|unknown", "confidence_score": 0.0, "reason": "short visual-evidence description"}
Use blocked only when vehicle passage is visibly prevented. Use restricted when partial passage may remain."""

CONFIDENCE_LABELS = ((0.85, "high"), (0.65, "medium"), (0, "low"))
VALID_CATEGORIES = {
    "landslide_debris", "floodwater", "fallen_tree", "collapsed_structure",
    "damaged_bridge", "other_visible_obstruction", "none",
}


def sample_frames(video_path, rate=FRAME_SAMPLE_RATE):
    """Extracts one frame per `rate` seconds from the video, returns list of JPEG bytes."""
    cap = cv2.VideoCapture(video_path)
    fps = cap.get(cv2.CAP_PROP_FPS) or 25
    frame_interval = max(1, int(fps * rate))

    frames = []
    idx = 0
    while True:
        ret, frame = cap.read()
        if not ret:
            break
        if idx % frame_interval == 0:
            ok, buf = cv2.imencode(".jpg", frame)
            if ok:
                frames.append(buf.tobytes())
        idx += 1
    cap.release()
    print(f"Sampled {len(frames)} frames from {video_path}")
    return frames


def check_frame(client, frame_bytes, frame_index):
    """Sends one frame to Gemini, returns parsed result dict.
    check_failed=True means the API call itself failed - NOT the same as
    'no obstruction found', and must never be treated as a safe result."""
    try:
        response = client.models.generate_content(
            model="gemini-3.6-flash",
            contents=[
                types.Part.from_bytes(data=frame_bytes, mime_type="image/jpeg"),
                PROMPT,
            ],
        )
        text = response.text.strip().replace("```json", "").replace("```", "").strip()
        result = json.loads(text)
        confidence = result.get("confidence_score", result.get("confidence", 0))
        if isinstance(confidence, str):
            confidence = {"high": 0.9, "medium": 0.7, "low": 0.4}.get(confidence.lower(), 0)
        try:
            confidence = min(1.0, max(0.0, float(confidence)))
        except (TypeError, ValueError):
            confidence = 0.0
        result["confidence_score"] = confidence
        result["confidence_label"] = next(label for threshold, label in CONFIDENCE_LABELS if confidence >= threshold)
        result["confidence"] = result["confidence_label"]
        result["category"] = result.get("category") if result.get("category") in VALID_CATEGORIES else "other_visible_obstruction"
        visual_obstruction = bool(result.get("obstruction_detected", result.get("blocked", False)))
        result["obstruction_detected"] = visual_obstruction and bool(result.get("road_visible"))
        if visual_obstruction and not result["obstruction_detected"]:
            result["reason"] = "Obstruction-like evidence was detected, but no road or bridge was visibly associated with it"
            result["category"] = "none"
            result["passage_status"] = "unknown"
        result["blocked"] = result["obstruction_detected"] and result.get("passage_status") == "blocked"
        result["frame_index"] = frame_index
        result["check_failed"] = False
        return result
    except Exception as e:
        print(f"  Frame {frame_index}: check failed ({e})")
        return {
            "blocked": None,
            "obstruction_detected": None,
            "reason": f"check_failed: {e}",
            "confidence": "low",
            "confidence_score": 0.0,
            "confidence_label": "low",
            "frame_index": frame_index,
            "check_failed": True,
        }


def _analyze_frames(frames, evidence_dir=None):
    if not GEMINI_API_KEY:
        raise RuntimeError("GEMINI_API_KEY environment variable not set. Get a free key at https://aistudio.google.com/apikey")

    client = genai.Client(api_key=GEMINI_API_KEY)
    if not frames:
        raise RuntimeError("No image frames were available for road-obstruction analysis.")

    results = []
    all_failed = True
    for i, frame_bytes in enumerate(frames):
        print(f"  Checking frame {i+1}/{len(frames)}...")
        result = check_frame(client, frame_bytes, i)
        results.append(result)
        if not result["check_failed"]:
            all_failed = False
        if result.get("obstruction_detected"):
            result["detection_timestamp_seconds"] = round(i * FRAME_SAMPLE_RATE, 2)
            if evidence_dir:
                evidence_path = Path(evidence_dir) / "road_obstruction.jpg"
                evidence_path.parent.mkdir(parents=True, exist_ok=True)
                evidence_path.write_bytes(frame_bytes)
                result["evidence_path"] = str(evidence_path)
            print(f"  ROAD OBSTRUCTION at frame {i}: {result['reason']} (confidence: {result['confidence_label']})")
            return result

    if all_failed:
        raise RuntimeError(
            "Every frame check failed (API error) - cannot determine block status. "
            "This is NOT a 'clear' result. Fix the API issue before trusting this route."
        )

    print("  No obstruction detected in any successfully-checked frame.")
    road_was_visible = any(result.get("road_visible") for result in results if not result.get("check_failed"))
    return {
        "blocked": False,
        "obstruction_detected": False,
        "road_visible": road_was_visible,
        "category": "none",
        "passage_status": "clear" if road_was_visible else "unknown",
        "severity": "unknown",
        "reason": "No visible road obstruction detected" if road_was_visible else "No road or bridge was visible in the analyzed media",
        "confidence": "high",
        "confidence_score": 0.9,
        "confidence_label": "high",
        "frame_index": None,
        "check_failed": False,
    }


def analyze_media(media_path, evidence_dir=None):
    """Analyze an uploaded drone image or sampled video frames."""
    suffix = Path(media_path).suffix.lower()
    if suffix in {".jpg", ".jpeg", ".png", ".webp"}:
        image = cv2.imread(str(media_path))
        if image is None:
            raise RuntimeError(f"Could not decode image {media_path}.")
        ok, buffer = cv2.imencode(".jpg", image)
        if not ok:
            raise RuntimeError(f"Could not prepare image {media_path} for analysis.")
        return _analyze_frames([buffer.tobytes()], evidence_dir)

    frames = sample_frames(media_path)
    if not frames:
        raise RuntimeError(f"No frames extracted from {media_path} - check the file is a valid video.")
    return _analyze_frames(frames, evidence_dir)


def analyze_video(video_path):
    return analyze_media(video_path)


def report_to_backend(region, village, site, lat, lon, result):
    """Feeds the drone detection result into the same block-point endpoint
    used by manual map clicks - identical downstream reroute behavior."""
    note = f"[drone_ai] {result['reason']} (confidence: {result['confidence']}, frame {result.get('frame_index')})"
    r = requests.post(f"{API_BASE}/{region}/verification/block-point", json={
        "village": village, "site": site, "lat": lat, "lon": lon,
        "note": note, "source": "drone_ai",
    })
    r.raise_for_status()
    return r.json()

def run_drone_check(region, village, site, lat, lon, video_path):
    """Importable entry point - used by both the CLI and the FastAPI upload endpoint."""
    result = analyze_video(video_path)
    if result["blocked"]:
        response = report_to_backend(region, village, site, lat, lon, result)
        return {"detection": result, "backend_response": response}
    return {"detection": result, "backend_response": None}


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--region", required=True)
    parser.add_argument("--village", required=True)
    parser.add_argument("--site", required=True)
    parser.add_argument("--lat", type=float, required=True)
    parser.add_argument("--lon", type=float, required=True)
    parser.add_argument("--video", required=True)
    args = parser.parse_args()

    output = run_drone_check(args.region, args.village, args.site, args.lat, args.lon, args.video)
    print("\nResult:")
    print(json.dumps(output, indent=2))
