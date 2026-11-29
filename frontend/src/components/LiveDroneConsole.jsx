import { Fragment, useEffect, useRef, useState } from "react";
import { api } from "../api/client";
import {
  CASE_STATUSES,
  canDispatchCase,
  createMissionRecord,
  enrichDetectedCases,
  getReviewAfterMissionCancellation,
  getCaseType,
  getOfficerReviewQueue,
  getReviewStatus,
  hasActiveMissionForCase,
  hasDismissalReason,
  MISSION_STATUSES,
  normalizeMissions,
  normalizeReviewRecords,
  transitionMission,
} from "./aiCaseUtils";

const DISASTER_MODES = [
  { value: "accident", label: "Daylight RGB Person" },
  { value: "flood", label: "Flood + Person" },
  { value: "fire", label: "Fire/Smoke + Person" },
  { value: "night", label: "Thermal Person" },
  { value: "earthquake", label: "Debris / Partially Visible Person" },
];

const RESCUE_UNITS = [
  { id: "boat", name: "NDRF Inflatable Rescue Boat (IRB Unit 12)", etaMin: 14 },
  { id: "helo", name: "IAF / NDRF Helo Air-Drop Basket", etaMin: 8 },
  { id: "medic", name: "Advance Trauma Rapid Response Team", etaMin: 18 },
  { id: "jcb", name: "SDRF Heavy Debris Clearing Unit (JCB 3DX)", etaMin: 25 },
];

const DEMO_FEEDS = {
  uttarakhand: [
    {
      id: "himalayan_rubble",
      title: "Sector 4: Himalayan Landslide & Debris (Rudraprayag)",
      location: "Gaurikund Highway Corridor (NH-107)",
      gps: "30.5482° N, 79.0611° E (±11.4m)",
      altitude: "185m AGL · sample telemetry",
      gimbal: "-48° · simulated",
      targets: [
        { id: "DEMO-TGT-901", label: "Potential Survivor", confidence: 94, stillness: 140, box: { x: 38, y: 44, w: 22, h: 26 } },
        { id: "DEMO-TGT-902", label: "Debris Hazard", confidence: 98, stillness: 0, box: { x: 68, y: 22, w: 26, h: 32 } },
      ],
    },
    {
      id: "valley_hiker",
      title: "Sector 7: Kedarnath Trek Choke Point (Rambara)",
      location: "Mandakini Gorge Trail",
      gps: "30.5891° N, 79.0524° E (±14.2m)",
      altitude: "210m AGL · sample telemetry",
      gimbal: "-60° · simulated",
      targets: [
        { id: "DEMO-TGT-903", label: "Potential Survivor Group", confidence: 91, stillness: 15, box: { x: 45, y: 52, w: 28, h: 30 } },
      ],
    },
  ],
  odisha: [
    {
      id: "puri_rooftop",
      title: "Coastal Sector 2: Inundated Village Rooftop (Puri Coast)",
      location: "Astaranga Inundation Basin",
      gps: "19.9824° N, 86.2519° E (±8.6m)",
      altitude: "140m AGL · sample telemetry",
      gimbal: "-35° · simulated",
      targets: [
        { id: "DEMO-TGT-904", label: "Potential Survivor Group", confidence: 96, stillness: 110, box: { x: 32, y: 38, w: 34, h: 36 } },
      ],
    },
    {
      id: "cyclone_road",
      title: "Sector 9: Mangrove Delta Washaway (Kakatpur)",
      location: "Devi River Delta Causeway",
      gps: "19.9140° N, 86.1982° E (±12.0m)",
      altitude: "165m AGL · sample telemetry",
      gimbal: "-45° · simulated",
      targets: [
        { id: "DEMO-TGT-905", label: "Infrastructure Hazard", confidence: 99, stillness: 0, box: { x: 55, y: 40, w: 35, h: 42 } },
      ],
    },
  ],
};

const PANEL_STYLE = {
  background: "#FFFFFF",
  border: "1px solid var(--border)",
  borderRadius: "var(--radius-lg)",
  padding: "18px",
  boxShadow: "var(--shadow-sm)",
};

function readLocal(key, fallback) {
  try {
    const stored = localStorage.getItem(key);
    return stored ? JSON.parse(stored) : fallback;
  } catch {
    return fallback;
  }
}

function writeLocal(key, value) {
  try {
    localStorage.setItem(key, JSON.stringify(value));
    return true;
  } catch {
    return false;
  }
}

function formatCoordinates(lat, lon) {
  if (lat == null || lon == null || !Number.isFinite(Number(lat)) || !Number.isFinite(Number(lon))) return "Not available";
  return `${Number(lat).toFixed(6)}, ${Number(lon).toFixed(6)}`;
}

function shortCaseId(caseId) {
  if (typeof caseId !== "string" || !caseId) return "AI Candidate";
  return caseId.length > 18 ? `…${caseId.slice(-12)}` : caseId;
}

function formatConfidence(confidence) {
  if (confidence == null || !Number.isFinite(Number(confidence))) return "Not available";
  const value = Number(confidence);
  return `${Math.round(value > 1 ? value : value * 100)}%`;
}

function formatTimestamp(value) {
  if (!value) return "Not available";
  if (/^\d{2}:\d{2}:\d{2}(?:\.\d+)?$/.test(String(value))) return value;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? String(value) : date.toLocaleString();
}

export default function LiveDroneConsole({
  region = "uttarakhand",
  initialMode = "upload",
  onCaseDispatched,
  onCasesProcessed,
  onReviewsChanged,
  onMissionsChanged,
}) {
  const initialFeedList = DEMO_FEEDS[region] || DEMO_FEEDS.uttarakhand;
  const [consoleMode, setConsoleMode] = useState(initialMode === "demo" ? "demo" : "upload");
  const [disasterType, setDisasterType] = useState("flood");
  const [baseLat, setBaseLat] = useState("");
  const [baseLon, setBaseLon] = useState("");
  const [altitude, setAltitude] = useState("");
  const [cameraFov, setCameraFov] = useState("");
  const [job, setJob] = useState(null);
  const [uploadError, setUploadError] = useState("");
  const [selectedFileName, setSelectedFileName] = useState("");
  const [uploadCases, setUploadCases] = useState([]);
  const [selectedCaseId, setSelectedCaseId] = useState("");
  const [dismissReason, setDismissReason] = useState("");
  const [officerName] = useState("Field Officer");
  const [selectedUnitId, setSelectedUnitId] = useState(RESCUE_UNITS[0].id);
  const [missionAlert, setMissionAlert] = useState("");
  const [cancelMissionId, setCancelMissionId] = useState("");
  const [cancelReason, setCancelReason] = useState("");
  const [storageError, setStorageError] = useState("");
  const [reviews, setReviews] = useState(() => {
    const storedMissions = readLocal(`aapda_missions_${region}`, []);
    return normalizeReviewRecords(
      readLocal(`aapda_reviews_${region}`, {}),
      normalizeMissions(storedMissions),
    );
  });
  const [missions, setMissions] = useState(() => {
    return normalizeMissions(readLocal(`aapda_missions_${region}`, []));
  });
  const [expandedMissionId, setExpandedMissionId] = useState("");
  const [demoFeedId, setDemoFeedId] = useState(initialFeedList[0].id);
  const [demoTargetId, setDemoTargetId] = useState(initialFeedList[0].targets[0]?.id || "");
  const fileInputRef = useRef(null);
  const uploadInProgress = useRef(false);
  const handledJobId = useRef("");
  const onCasesProcessedRef = useRef(onCasesProcessed);
  const onCaseDispatchedRef = useRef(onCaseDispatched);
  const onMissionsChangedRef = useRef(onMissionsChanged);

  const feedList = DEMO_FEEDS[region] || DEMO_FEEDS.uttarakhand;
  const demoFeed = feedList.find((feed) => feed.id === demoFeedId) || feedList[0];
  const demoTarget = demoFeed.targets.find((target) => target.id === demoTargetId) || demoFeed.targets[0];
  const selectedCase = uploadCases.find((item) => item.case_id === selectedCaseId) || uploadCases[0] || null;
  const selectedReview = selectedCase ? reviews[selectedCase.case_id] : null;
  const selectedStatus = selectedCase ? getReviewStatus(selectedCase, reviews, missions) : "";
  const isVerified = selectedStatus === CASE_STATUSES.VERIFIED;
  const isDismissed = selectedStatus === CASE_STATUSES.DISMISSED;
  const isSecondReview = selectedStatus === CASE_STATUSES.SECOND_REVIEW;
  const isResponder = selectedStatus === CASE_STATUSES.RESPONDER;
  const isMissionCreated = selectedStatus === CASE_STATUSES.MISSION_CREATED;
  const dispatchAllowed = Boolean(
    selectedCase
      && job?.status === "completed"
      && canDispatchCase(selectedCase, reviews, missions),
  );
  const reviewQueueCases = getOfficerReviewQueue(uploadCases, reviews, missions);
  const survivorCases = uploadCases.filter((item) => ![
    CASE_STATUSES.RESPONDER,
    CASE_STATUSES.DISMISSED,
    CASE_STATUSES.ARCHIVED,
  ].includes(getReviewStatus(item, reviews, missions)));
  const responderCount = uploadCases.filter((item) => (
    getReviewStatus(item, reviews, missions) === CASE_STATUSES.RESPONDER
  )).length;
  useEffect(() => {
    onCasesProcessedRef.current = onCasesProcessed;
    onCaseDispatchedRef.current = onCaseDispatched;
    onMissionsChangedRef.current = onMissionsChanged;
  }, [onCasesProcessed, onCaseDispatched, onMissionsChanged]);

  useEffect(() => {
    if (!job?.job_id || ["completed", "failed"].includes(job.status)) return undefined;
    let active = true;
    let stopped = false;
    let requestInFlight = false;
    let intervalId;
    const stopPolling = () => {
      stopped = true;
      window.clearInterval(intervalId);
    };
    const pollJob = async () => {
      if (requestInFlight || !active || stopped) return;
      requestInFlight = true;
      try {
        const latest = await api.getAIJob(job.job_id);
        if (!active) return;
        setJob(latest);
        if (latest.status === "completed" && handledJobId.current !== latest.job_id) {
          handledJobId.current = latest.job_id;
          const readyCases = enrichDetectedCases(latest.detected_cases, latest, {
            sourceFilename: selectedFileName,
            analysisMode: disasterType,
            region,
            reviews,
          });
          setUploadCases(readyCases);
          setSelectedCaseId(readyCases[0]?.case_id || "");
          onCasesProcessedRef.current?.(readyCases);
        }
        if (["completed", "failed"].includes(latest.status)) {
          stopPolling();
        }
        if (latest.status === "failed") {
          setUploadError(latest.error || "Media processing failed.");
        }
      } catch (error) {
        if (active) {
          setUploadError(error.message);
        }
      } finally {
        requestInFlight = false;
      }
    };
    intervalId = window.setInterval(pollJob, 1500);
    pollJob();
    return () => {
      active = false;
      window.clearInterval(intervalId);
    };
  }, [job?.job_id, job?.status, disasterType, region, reviews, selectedFileName]);

  const handleUpload = async (event) => {
    event.preventDefault();
    const mediaFile = fileInputRef.current?.files?.[0];
    if (!mediaFile || uploadInProgress.current) return;
    const extension = mediaFile.name.split(".").pop()?.toLowerCase();
    if (!["mp4", "mov", "avi"].includes(extension)) {
      setUploadError("Choose an MP4, MOV, or AVI video file.");
      return;
    }
    if (mediaFile.size === 0 || mediaFile.size > 100 * 1024 * 1024) {
      setUploadError(mediaFile.size === 0 ? "The selected media file is empty." : "Media must be 100 MB or smaller.");
      return;
    }
    if ((baseLat.trim() && !baseLon.trim()) || (!baseLat.trim() && baseLon.trim())) {
      setUploadError("Enter both drone latitude and longitude, or leave both blank.");
      return;
    }

    uploadInProgress.current = true;
    setUploadError("");
    setStorageError("");
    setSelectedFileName(mediaFile.name);
    setUploadCases([]);
    setSelectedCaseId("");
    handledJobId.current = "";
    setJob({ status: "uploading", stage: "Uploading" });
    const formData = new FormData();
    formData.append("video", mediaFile);
    formData.append("disaster_type", disasterType);
    formData.append("region", region);
    if (baseLat.trim()) formData.append("base_lat", baseLat.trim());
    if (baseLon.trim()) formData.append("base_lon", baseLon.trim());
    if (altitude.trim()) formData.append("altitude_m", altitude.trim());
    if (cameraFov.trim()) formData.append("camera_fov_degrees", cameraFov.trim());
    try {
      const created = await api.createAIJob(formData);
      setJob({ ...created, disaster_type: disasterType, stage: "Queued" });
    } catch (error) {
      setUploadError(error.message);
      setJob({ status: "failed", stage: "Failed" });
    } finally {
      uploadInProgress.current = false;
      if (fileInputRef.current) fileInputRef.current.value = "";
    }
  };

  const saveReview = (caseId, review) => {
    const updated = { ...reviews, [caseId]: review };
    if (!writeLocal(`aapda_reviews_${region}`, updated)) {
      setStorageError("Could not save officer review in this browser.");
      return false;
    }
    setReviews(updated);
    setUploadCases((currentCases) => currentCases.map((item) => (
      item.case_id === caseId
        ? { ...item, status: review.status, review_status: review.status }
        : item
    )));
    onReviewsChanged?.(updated);
    setStorageError("");
    return true;
  };

  const handleVerify = () => {
    if (!selectedCase) return;
    const reviewedAt = new Date().toISOString();
    saveReview(selectedCase.case_id, {
      status: CASE_STATUSES.VERIFIED,
      officer: officerName,
      reviewed_at: reviewedAt,
      verified_at: reviewedAt,
      verified_by: officerName,
    });
  };

  const handleDismiss = () => {
    if (!selectedCase || !hasDismissalReason(dismissReason)) return;
    const reason = dismissReason.trim();
    if (saveReview(selectedCase.case_id, {
      status: CASE_STATUSES.DISMISSED,
      officer: officerName,
      reviewed_at: new Date().toISOString(),
      reason,
      dismissal_reason: reason,
    })) {
      setDismissReason("");
    }
  };

  const handleSecondReview = () => {
    if (!selectedCase) return;
    saveReview(selectedCase.case_id, {
      status: CASE_STATUSES.SECOND_REVIEW,
      officer: officerName,
      reviewed_at: new Date().toISOString(),
    });
  };

  const handleMarkResponder = () => {
    if (!selectedCase) return;
    saveReview(selectedCase.case_id, {
      status: CASE_STATUSES.RESPONDER,
      officer: officerName,
      reviewed_at: new Date().toISOString(),
    });
  };

  const handleDispatch = () => {
    if (!selectedCase) return;
    if (hasActiveMissionForCase(missions, selectedCase)) {
      setMissionAlert("An active mission already exists for this case.");
      return;
    }
    if (!canDispatchCase(selectedCase, reviews, missions) || job?.status !== "completed") return;
    const unit = RESCUE_UNITS.find((item) => item.id === selectedUnitId) || RESCUE_UNITS[0];
    const createdAt = new Date().toISOString();
    const previousReview = selectedReview || {
      status: CASE_STATUSES.VERIFIED,
      officer: officerName,
      verified_by: officerName,
    };
    const mission = createMissionRecord({
      caseItem: selectedCase,
      job,
      unit,
      officer: officerName,
      review: previousReview,
      region,
      createdAt,
    });
    const updatedMissions = [mission, ...missions];
    if (!writeLocal(`aapda_missions_${region}`, updatedMissions)) {
      setStorageError("Could not save the dispatch mission in this browser.");
      return;
    }
    const updatedReviews = {
      ...reviews,
      [selectedCase.case_id]: {
        ...previousReview,
        status: CASE_STATUSES.MISSION_CREATED,
        previous_status: previousReview.status || CASE_STATUSES.VERIFIED,
        officer: previousReview.officer || officerName,
        reviewed_at: createdAt,
        verified_at: previousReview.verified_at || previousReview.reviewed_at || createdAt,
        verified_by: previousReview.verified_by || previousReview.officer || officerName,
        mission_id: mission.mission_id,
      },
    };
    if (!writeLocal(`aapda_reviews_${region}`, updatedReviews)) {
      writeLocal(`aapda_missions_${region}`, missions);
      setStorageError("Could not save the mission-linked case review in this browser.");
      return;
    }
    setMissions(updatedMissions);
    setReviews(updatedReviews);
    setUploadCases((currentCases) => currentCases.map((item) => (
      item.case_id === selectedCase.case_id
        ? { ...item, status: CASE_STATUSES.MISSION_CREATED, review_status: CASE_STATUSES.MISSION_CREATED }
        : item
    )));
    setStorageError("");
    setMissionAlert(`Mission ${MISSION_STATUSES.AUTHORIZED} · ${mission.mission_id} for ${selectedCase.case_id}.`);
    onCaseDispatchedRef.current?.(mission);
    onReviewsChanged?.(updatedReviews);
    onMissionsChangedRef.current?.(updatedMissions);
  };

  const handleMissionTransition = (mission, nextStatus, reason = "") => {
    let updatedMission;
    try {
      updatedMission = transitionMission(mission, nextStatus, officerName, new Date().toISOString(), reason);
    } catch (error) {
      setMissionAlert(error.message);
      return false;
    }
    const updatedMissions = missions.map((item) => (
      item.mission_id === mission.mission_id ? updatedMission : item
    ));
    const updatedReviews = { ...reviews };
    if (nextStatus === MISSION_STATUSES.CANCELLED) {
      updatedReviews[mission.case_id] = getReviewAfterMissionCancellation(mission, officerName);
    }
    if (!writeLocal(`aapda_missions_${region}`, updatedMissions)) {
      setStorageError("Could not update the mission in this browser.");
      return false;
    }
    if (nextStatus === MISSION_STATUSES.CANCELLED && !writeLocal(`aapda_reviews_${region}`, updatedReviews)) {
      writeLocal(`aapda_missions_${region}`, missions);
      setStorageError("Could not restore the case review after cancellation.");
      return false;
    }
    setMissions(updatedMissions);
    if (nextStatus === MISSION_STATUSES.CANCELLED) {
      setReviews(updatedReviews);
      setUploadCases((currentCases) => currentCases.map((item) => (
        item.case_id === mission.case_id
          ? {
            ...item,
            status: updatedReviews[mission.case_id].status,
            review_status: updatedReviews[mission.case_id].status,
          }
          : item
      )));
    }
    setStorageError("");
    setMissionAlert(`Mission ${mission.mission_id} updated to ${nextStatus}.`);
    onMissionsChangedRef.current?.(updatedMissions);
    setCancelMissionId("");
    setCancelReason("");
    return true;
  };

  const handleCancelMission = (mission) => {
    if (!hasDismissalReason(cancelReason)) {
      setMissionAlert("Enter a cancellation reason before cancelling this mission.");
      return;
    }
    if (handleMissionTransition(mission, MISSION_STATUSES.CANCELLED, cancelReason)) {
      setCancelMissionId("");
      setCancelReason("");
    }
  };

  const stage = job?.stage || job?.status || "Ready";
  const processingBusy = job && ["uploading", "queued", "processing"].includes(job.status);
  const processingStatus = job?.status === "uploading" ? "Uploading"
    : job?.status === "queued" ? "Queued"
      : job?.status === "processing" ? stage
        : job?.status === "completed" ? "Completed"
          : job?.status === "failed" ? "Failed" : "Ready";
  const caseLocation = selectedCase
    ? formatCoordinates(selectedCase.estimated_lat, selectedCase.estimated_lon)
    : "Not available";
  const selectedModeLabel = DISASTER_MODES.find((mode) => mode.value === (job?.disaster_type || disasterType))?.label;
  const evidenceTimestamp = selectedCase?.evidence_timestamp
    || selectedCase?.timestamp
    || selectedCase?.captured_at
    || selectedCase?.frame_timestamp;
  const locationTelemetry = selectedCase?.coordinate_source || job?.coordinate_source;
  const telemetrySummary = locationTelemetry === "uploaded_drone_telemetry"
    ? "Available — drone telemetry was provided with the upload."
    : locationTelemetry
      ? "Unavailable — displayed coordinates are simulated."
      : "Not reported by the processing job.";
  const observationSummary = selectedCase?.frames_observed != null
    ? `Observed across ${selectedCase.frames_observed} frames · ${formatConfidence(selectedCase.confidence)} confidence. ${selectedCase.qualification_summary || "The tracked-stability qualification was met."}`
    : selectedCase?.qualification_summary || "Stable-track qualification details were not recorded for this earlier case.";
  const caseActionPending = isVerified
    ? "Select a rescue unit and create a dispatch mission."
    : isMissionCreated
      ? "A dispatch mission has already been created for this case."
      : isResponder
        ? "Rescue dispatch is disabled for cases marked as rescue personnel."
        : isDismissed
          ? "This case was dismissed; it is not eligible for dispatch."
          : "Verify as a Potential Survivor, request a second review, mark as Rescue Personnel, or dismiss with a reason.";

  return (
    <div className="ai-review-console">
      <nav style={{ ...PANEL_STYLE, display: "flex", gap: 8, padding: 6, width: "fit-content", marginBottom: 10 }}>
        {[
          ["upload", "Analyze Uploaded Footage"],
          ["demo", "Simulated Demo"],
        ].map(([value, label]) => (
          <button
            key={value}
            type="button"
            onClick={() => setConsoleMode(value)}
            disabled={Boolean(processingBusy)}
            aria-pressed={consoleMode === value}
            style={{
              border: 0,
              borderRadius: "var(--radius)",
              padding: "9px 14px",
              cursor: "pointer",
              fontWeight: 700,
              fontSize: "0.9rem",
              color: consoleMode === value ? "#FFFFFF" : "var(--text-headline)",
              background: consoleMode === value ? "#0F172A" : "transparent",
            }}
          >
            {label}
          </button>
        ))}
      </nav>

      {consoleMode === "upload" ? (
        <>
          <form onSubmit={handleUpload} className="ai-upload-toolbar">
            <div className="ai-toolbar-fields">
              <label style={{ ...fieldLabel, minWidth: 190 }}>
                Analysis mode
                <select value={disasterType} onChange={(event) => setDisasterType(event.target.value)} style={fieldInput} disabled={Boolean(processingBusy)}>
                  {DISASTER_MODES.map((mode) => <option key={mode.value} value={mode.value}>{mode.label}</option>)}
                </select>
              </label>
              <label className="ai-video-file-field" style={fieldLabel}>
                Recorded drone video · max 100 MB
                <input ref={fileInputRef} type="file" accept=".mp4,.mov,.avi,video/mp4,video/quicktime,video/x-msvideo" required onChange={(event) => setSelectedFileName(event.target.files?.[0]?.name || "")} style={fieldInput} disabled={Boolean(processingBusy)} />
              </label>
              <button type="submit" disabled={Boolean(processingBusy)} style={{ ...primaryButton(processingBusy), minHeight: 40 }}>
                {processingBusy ? "Analyzing…" : "Analyze Footage"}
              </button>
              <div className={`ai-job-status${job?.status === "failed" ? " is-error" : ""}`} role={job?.status === "failed" ? "alert" : "status"}>
                <span className="ai-status-dot" />
                <span>{processingStatus}</span>
              </div>
            </div>
            <details className="ai-telemetry-details">
              <summary>Optional Drone Telemetry</summary>
              <div className="ai-telemetry-fields">
                <label style={fieldLabel}>Latitude
                  <input type="number" step="any" min="-90" max="90" value={baseLat} onChange={(event) => setBaseLat(event.target.value)} placeholder="e.g. 19.8139" style={fieldInput} disabled={Boolean(processingBusy)} />
                </label>
                <label style={fieldLabel}>Longitude
                  <input type="number" step="any" min="-180" max="180" value={baseLon} onChange={(event) => setBaseLon(event.target.value)} placeholder="e.g. 85.8312" style={fieldInput} disabled={Boolean(processingBusy)} />
                </label>
                <label style={fieldLabel}>Altitude (m)
                  <input type="number" step="any" min="0.1" value={altitude} onChange={(event) => setAltitude(event.target.value)} placeholder="30" style={fieldInput} disabled={Boolean(processingBusy)} />
                </label>
                <label style={fieldLabel}>Camera FOV (degrees)
                  <input type="number" step="any" min="1" max="179" value={cameraFov} onChange={(event) => setCameraFov(event.target.value)} placeholder="60" style={fieldInput} disabled={Boolean(processingBusy)} />
                </label>
              </div>
            </details>
            {(uploadError || job?.error || storageError) && <p role="alert" className="ai-toolbar-error">{uploadError || job?.error || storageError}</p>}
          </form>

          <style>{`@keyframes tacticalAiSpin { to { transform: rotate(360deg); } }`}</style>
          {consoleMode === "upload" && (
            <div className="ai-review-workspace">
              <section className="ai-video-panel">
                <div style={{ background: "rgba(15,23,42,.94)", padding: "8px 14px", borderBottom: "1px solid rgba(255,255,255,.1)", display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8, flexWrap: "wrap", color: "#94A3B8", fontSize: "0.7rem", fontFamily: "var(--font-mono)" }}>
                  <div style={{ display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap" }}>
                    <strong style={{ color: "#38BDF8" }}>RECORDED FOOTAGE</strong>
                    <span>MODE: <strong style={{ color: "#E2E8F0" }}>{selectedModeLabel}</strong></span>
                    {job?.status === "completed" && job.model_display_name && <span>MODEL: <strong style={{ color: "#E2E8F0" }}>{job.model_display_name}</strong></span>}
                  </div>
                  <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                    {processingBusy && <span aria-label="AI processing" style={{ width: 13, height: 13, border: "2px solid #334155", borderTopColor: "#38BDF8", borderRadius: "50%", display: "inline-block", animation: "tacticalAiSpin .8s linear infinite" }} />}
                    <span>STAGE: <strong style={{ color: processingBusy ? "#7DD3FC" : "#E2E8F0" }}>{processingStatus.toUpperCase()}</strong></span>
                  </div>
                </div>
                <div className="ai-video-display" aria-live="polite">
                  {job?.status === "completed" && job.processed_video_url ? (
                    <video
                      key={job.processed_video_url}
                      src={api.getAIOutputUrl(job.processed_video_url)}
                      controls
                      playsInline
                      preload="metadata"
                      style={{ width: "100%", height: "100%", objectFit: "contain", background: "#020617" }}
                    />
                  ) : (
                    <div className="ai-video-empty">
                      <div style={{ position: "absolute", inset: 0, opacity: 0.65, backgroundImage: "linear-gradient(rgba(56,189,248,.09) 1px, transparent 1px), linear-gradient(90deg, rgba(56,189,248,.09) 1px, transparent 1px)", backgroundSize: "42px 42px" }} />
                      <div style={{ position: "absolute", top: "50%", left: "50%", width: 58, height: 58, transform: "translate(-50%, -50%)", border: "1px dashed rgba(56,189,248,.4)", borderRadius: "50%" }} />
                      <div className="ai-video-empty-copy" style={{ color: job?.status === "failed" ? "#FCA5A5" : "#94A3B8" }}>
                        {processingBusy ? (
                          <>
                            <span style={{ display: "block", width: 30, height: 30, border: "3px solid #334155", borderTopColor: "#38BDF8", borderRadius: "50%", margin: "0 auto 12px", animation: "tacticalAiSpin .8s linear infinite" }} />
                            {processingStatus} · {selectedFileName || "Uploading media"}
                          </>
                        ) : job?.status === "failed" ? (
                          uploadError || job.error || "Media processing failed."
                        ) : (
                          <>DRONE VIDEO MONITOR<br /><span>Select and analyze a recorded video to review person detections.</span></>
                        )}
                      </div>
                    </div>
                  )}
                </div>
                <div className="ai-video-footer">
                  <span title={selectedFileName}>{selectedFileName || "No video selected"}</span>
                  <span>{job?.status === "completed" ? `${uploadCases.length} ${uploadCases.length === 1 ? "rescue case" : "rescue cases"}${job.processing_time_seconds != null && Number.isFinite(Number(job.processing_time_seconds)) ? ` · ${job.processing_time_seconds}s` : ""}` : `${uploadCases.length} cases`}</span>
                  <span>AI detections require human verification.</span>
                </div>
              </section>

              <section className="ai-case-panel">
                <div className="ai-case-panel-heading">
                  <div className="eyebrow">ACTIVE CASE INSPECTION</div>
                  <h3>Detections in this video ({uploadCases.length})</h3>
                  <div className="ai-case-panel-subtitle">
                    {reviewQueueCases.length} awaiting review · {survivorCases.length} potential survivor cases · {responderCount} marked as rescue personnel
                  </div>
                  <div className="ai-case-human-review-note">
                    AI creates review candidates. A field officer confirms operational action.
                  </div>
                </div>
                <div className="ai-case-panel-scroll">
                {uploadCases.length === 0 ? (
                  <div className="ai-case-empty">
                    {processingBusy ? `${processingStatus} · cases will appear when analysis completes.` : job?.status === "completed" ? "No reviewable cases detected." : "Select and analyze a video to review its detections."}
                  </div>
                ) : (
                  <>
                    <div className="ai-review-queue-title">OFFICER REVIEW QUEUE ({reviewQueueCases.length})</div>
                    {reviewQueueCases.length === 0 ? (
                      <div className="ai-case-empty">
                        No cases are awaiting officer review. Resolved cases remain available through Detected Case Registry filters.
                      </div>
                    ) : (
                    <div className="ai-case-list" aria-label="Officer review queue">
                      {reviewQueueCases.map((item) => (
                        <button
                          key={item.case_id}
                          type="button"
                          onClick={() => { setSelectedCaseId(item.case_id); setDismissReason(""); }}
                          aria-pressed={selectedCase?.case_id === item.case_id}
                          className={`ai-case-list-item${selectedCase?.case_id === item.case_id ? " is-selected" : ""}`}
                        >
                          <span>
                            <strong>{shortCaseId(item.case_id)}</strong>
                            <small>{item.case_type || getCaseType(item)} · {getReviewStatus(item, reviews, missions)}</small>
                          </span>
                          <span className="ai-case-list-priority">{item.priority_label || "Priority unavailable"}</span>
                        </button>
                      ))}
                    </div>
                    )}
                    {selectedCase && (
                      <div className="ai-selected-case">
                        <div className="ai-selected-case-title">
                          <h4>{selectedCase.case_type || getCaseType(selectedCase)}</h4>
                          <span className={`ai-review-badge ${isVerified ? "is-verified" : isMissionCreated ? "is-mission-created" : isDismissed ? "is-dismissed" : isResponder ? "is-responder" : isSecondReview ? "is-second-review" : ""}`}>
                            {selectedStatus}
                          </span>
                        </div>
                        <p className="ai-selected-case-id">
                          {shortCaseId(selectedCase.case_id)} · {selectedCase.candidate_status || CASE_STATUSES.AI_CANDIDATE}
                          {selectedCase.track_id != null ? ` · Track ${selectedCase.track_id}` : ""}
                        </p>
                        <div className="ai-case-details-grid">
                          <Detail label="People count" value={selectedCase.people_count ?? "Not available"} />
                          <Detail label="Case type / disaster" value={selectedCase.case_type || selectedCase.disaster_type || "Not available"} />
                          <Detail label="Source video" value={selectedCase.source_filename || selectedFileName || "Not available"} />
                          <Detail label="Analysis model" value={selectedCase.model_display_name || "Not available"} />
                          <Detail label="Confidence" value={formatConfidence(selectedCase.confidence)} />
                          <Detail label="Priority" value={`${selectedCase.priority_label || "Not available"}${selectedCase.priority_score != null ? ` · ${selectedCase.priority_score}/100` : ""}`} />
                          <Detail label="First seen in video" value={formatTimestamp(selectedCase.first_seen)} />
                          <Detail label="Last seen in video" value={formatTimestamp(selectedCase.last_seen)} />
                          <Detail label="Evidence timestamp" value={formatTimestamp(evidenceTimestamp)} />
                          <Detail label="Observed / qualification" value={observationSummary} />
                          <Detail label="Track IDs" value={selectedCase.track_ids?.length ? selectedCase.track_ids.join(", ") : selectedCase.track_id ?? "Not available"} />
                          <Detail label="Estimated coordinates" value={caseLocation} />
                          <Detail label="Coordinate source" value={selectedCase.coordinate_source || job?.coordinate_source || "Not available"} />
                          <Detail label="Location telemetry" value={telemetrySummary} />
                        </div>
                        <div className="ai-review-status" role="status">
                          <strong>Current status:</strong> {selectedStatus}
                          {selectedReview?.officer && (
                            <span> · Reviewed by {selectedReview.officer} at {formatTimestamp(selectedReview.reviewed_at)}</span>
                          )}
                          {isDismissed && (
                            <div><strong>Dismissal reason:</strong> {selectedReview.reason || selectedReview.dismissal_reason || "Not recorded"}</div>
                          )}
                          <div><strong>Action pending:</strong> {caseActionPending}</div>
                        </div>
                        {hasActiveMissionForCase(missions, selectedCase) && (
                          <div role="status" className="ai-review-status">
                            An active mission already exists for this case.
                          </div>
                        )}
                        <div className="ai-review-actions">
                          <div className="ai-button-row">
                            <button type="button" onClick={handleVerify} disabled={isVerified || isResponder || isMissionCreated} style={reviewButton("#059669", isVerified || isResponder || isMissionCreated)}>Verify as Potential Survivor</button>
                            <button type="button" onClick={handleSecondReview} disabled={isResponder || isMissionCreated} style={reviewButton("#B45309", isResponder || isMissionCreated)}>Send for Second Review</button>
                            <button type="button" onClick={handleMarkResponder} disabled={isResponder || isMissionCreated} style={reviewButton("#4F46E5", isResponder || isMissionCreated)}>{isResponder ? "Marked as Rescue Personnel" : "Mark as Rescue Personnel"}</button>
                          </div>
                          <div className="ai-dismiss-row">
                            <input
                              value={dismissReason}
                              onChange={(event) => setDismissReason(event.target.value)}
                              placeholder="Dismissal reason (required)"
                              aria-label="Dismissal reason"
                              aria-required="true"
                              style={fieldInput}
                            />
                            <button
                              type="button"
                              disabled={!hasDismissalReason(dismissReason) || isResponder || isMissionCreated}
                              onClick={handleDismiss}
                              style={reviewButton("#64748B", !hasDismissalReason(dismissReason) || isResponder || isMissionCreated)}
                            >
                              Dismiss
                            </button>
                          </div>
                        </div>

                        <div className="ai-dispatch-section">
                          <div className="ai-dispatch-heading">SELECT RESCUE UNIT</div>
                          <div className="ai-rescue-unit-list">
                            {RESCUE_UNITS.map((unit) => (
                              <label key={unit.id} className={`ai-rescue-unit${selectedUnitId === unit.id ? " is-selected" : ""}`}>
                                <span style={{ display: "flex", alignItems: "center", gap: 6 }}>
                                  <input
                                    type="radio"
                                    name={`rescue-unit-${region}`}
                                    checked={selectedUnitId === unit.id}
                                    onChange={() => setSelectedUnitId(unit.id)}
                                    disabled={!isVerified || isResponder || isMissionCreated || job?.status !== "completed"}
                                  />
                                  {unit.name}
                                </span>
                                <strong>ETA {unit.etaMin}m</strong>
                              </label>
                            ))}
                          </div>
                          <button
                            type="button"
                            onClick={handleDispatch}
                            disabled={!dispatchAllowed}
                            style={{ ...primaryButton(!dispatchAllowed), width: "100%", marginTop: 4 }}
                            title={isResponder ? "Rescue personnel cannot be dispatched as a survivor case." : !isVerified ? "Verify this case as a Potential Survivor first." : isMissionCreated ? "A mission has already been created for this case." : ""}
                          >
                            Create Dispatch Mission
                          </button>
                        </div>
                        <details className="ai-technical-details">
                          <summary>Technical details</summary>
                          <div>Full case ID: {selectedCase.case_id}</div>
                          <div>Job ID: {selectedCase.job_id || job?.job_id || "Not available"}</div>
                          <div>Model: {job?.model_display_name || selectedCase.model_display_name || "Not available"}</div>
                          {selectedCase.error_radius_m != null && <div>Location error radius: ±{selectedCase.error_radius_m} m</div>}
                          {!!selectedCase.hazard_flags?.length && <div>Hazard flags: {selectedCase.hazard_flags.join(", ")}</div>}
                        </details>
                        {storageError && <div role="alert" style={errorText}>{storageError}</div>}
                      </div>
                    )}
                  </>
                )}
                </div>
              </section>
            </div>
          )}

        </>
      ) : (
        <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(min(100%, 340px), 1fr))", gap: 16, alignItems: "stretch" }}>
          <section style={{ background: "#0F172A", borderRadius: "var(--radius-lg)", overflow: "hidden", border: "1px solid #1E293B", boxShadow: "var(--shadow-md)", minWidth: 0 }}>
            <div style={{ background: "rgba(15,23,42,.94)", padding: "8px 14px", borderBottom: "1px solid rgba(255,255,255,.1)", display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8, flexWrap: "wrap", color: "#94A3B8", fontSize: "0.7rem", fontFamily: "var(--font-mono)" }}>
              <span style={{ color: "#FBBF24", fontWeight: 800 }}>SIMULATED DEMO SCENARIO</span>
              <select
                value={demoFeed.id}
                onChange={(event) => {
                  const nextFeed = feedList.find((feed) => feed.id === event.target.value);
                  setDemoFeedId(event.target.value);
                  setDemoTargetId(nextFeed?.targets[0]?.id || "");
                }}
                aria-label="Select simulated demo scenario"
                style={{ ...fieldInput, width: "auto", maxWidth: "100%", padding: "5px 8px", color: "#E2E8F0", background: "#1E293B", borderColor: "#334155" }}
              >
                {feedList.map((feed) => <option key={feed.id} value={feed.id}>{feed.title}</option>)}
              </select>
              <span>UAV TELEMETRY: <strong style={{ color: "#E2E8F0" }}>SAMPLE · {demoFeed.altitude}</strong></span>
              <span>GIMBAL: <strong style={{ color: "#E2E8F0" }}>{demoFeed.gimbal}</strong></span>
            </div>
            <div style={{ position: "relative", minHeight: 390, height: 440, overflow: "hidden", background: "#020617" }}>
              <div style={{ position: "absolute", inset: 0, opacity: 0.68, backgroundImage: "linear-gradient(rgba(56,189,248,.09) 1px, transparent 1px), linear-gradient(90deg, rgba(56,189,248,.09) 1px, transparent 1px)", backgroundSize: "42px 42px" }} />
              <div style={{ position: "absolute", top: "50%", left: "50%", width: 60, height: 60, transform: "translate(-50%, -50%)", border: "1px dashed rgba(56,189,248,.42)", borderRadius: "50%" }} />
              {demoFeed.targets.map((target) => (
                <button
                  type="button"
                  key={target.id}
                  onClick={() => setDemoTargetId(target.id)}
                  aria-label={`Select simulated target ${target.id}`}
                  style={{ position: "absolute", left: `${target.box.x}%`, top: `${target.box.y}%`, width: `${target.box.w}%`, height: `${target.box.h}%`, border: demoTarget?.id === target.id ? "2px solid #00E5FF" : "2px dashed #EF4444", borderRadius: 4, background: "rgba(239,68,68,.08)", cursor: "pointer" }}
                >
                  <span style={{ position: "absolute", bottom: "100%", left: 0, padding: "2px 6px", background: "#0F172A", color: "#E2E8F0", whiteSpace: "nowrap", fontSize: "0.66rem", fontFamily: "var(--font-mono)" }}>
                    [SAMPLE] {target.id} · {target.confidence}%
                  </span>
                </button>
              ))}
              <div style={{ position: "absolute", bottom: 12, left: 13, background: "rgba(15,23,42,.9)", border: "1px solid rgba(255,255,255,.12)", borderRadius: 4, padding: "6px 9px", color: "#E2E8F0", fontSize: "0.68rem", fontFamily: "var(--font-mono)" }}>
                {demoFeed.location} · {demoFeed.gps}<br />SAMPLE TELEMETRY · SIMULATED COORDINATES
              </div>
            </div>
            <div style={{ padding: "8px 14px", background: "#0F172A", borderTop: "1px solid rgba(255,255,255,.1)", color: "#94A3B8", fontSize: "0.68rem", fontFamily: "var(--font-mono)" }}>
              PRESET ILLUSTRATION ONLY · No live or uploaded video is shown in this mode
            </div>
          </section>
          <section style={{ ...PANEL_STYLE, minWidth: 0 }}>
            <div style={{ fontSize: "0.68rem", color: "var(--text-muted)", fontFamily: "var(--font-mono)" }}>SIMULATED TARGET INSPECTION</div>
            <h3 style={{ margin: "2px 0 10px", color: "var(--text-headline)" }}>{demoTarget?.label || "No preset target"} · {demoTarget?.id}</h3>
            {demoTarget && <div style={detailGrid}>
              <Detail label="Confidence" value={`${demoTarget.confidence}% · sample`} />
              <Detail label="Stillness" value={demoTarget.stillness ? `${demoTarget.stillness}s · sample` : "Not flagged · sample"} />
              <Detail label="Estimated Target Location" value={`${demoFeed.gps} · simulated`} />
              <Detail label="Coordinate source" value="Sample telemetry · simulated" />
            </div>}
            <p style={{ margin: "12px 0", color: "var(--text-secondary)", fontSize: "0.72rem" }}>
              Sample target annotations are illustrative. Upload footage to review actual model output.
            </p>
            <div style={{ borderTop: "1px solid var(--border)", paddingTop: 10, fontSize: "0.72rem", color: "var(--text-secondary)" }}>
              AI detections require human verification. Dispatch is unavailable for this simulated scenario.
            </div>
          </section>
        </div>
      )}

      <section className="ai-mission-registry">
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 12, flexWrap: "wrap", gap: 8 }}>
          <div>
            <div className="eyebrow" style={{ color: "var(--safe)" }}>Local Field Operations · {region}</div>
            <h3>
              Local Mission Registry ({missions.length})
            </h3>
          </div>
          <span>Persisted in this browser · Region-specific records</span>
        </div>
        {missionAlert && <div role="status" style={{ color: "#047857", background: "#ECFDF5", border: "1px solid #A7F3D0", borderRadius: 6, padding: "8px 10px", marginBottom: 10, fontSize: "0.78rem" }}>{missionAlert}</div>}
        {missions.length === 0 ? (
          <div style={{ color: "var(--text-secondary)", fontSize: "0.8rem" }}>No dispatch missions recorded for this region.</div>
        ) : (
          <div className="ai-mission-table-wrap">
            <table className="ai-mission-table">
              <thead><tr>
                {["Mission", "Case", "Rescue unit", "ETA", "Status", "Created", "Action"].map((label) => <th key={label}>{label}</th>)}
              </tr></thead>
              <tbody>
                {missions.map((mission) => (
                  <Fragment key={mission.mission_id}>
                    <tr>
                      <td className="mono"><strong>{shortCaseId(mission.mission_id)}</strong></td>
                      <td>{shortCaseId(mission.case_id)}</td>
                      <td>{mission.selected_rescue_unit}</td>
                      <td><span className="ai-mission-eta">{mission.eta ?? mission.estimated_eta_minutes}m</span></td>
                      <td>
                        {mission.status || MISSION_STATUSES.AUTHORIZED}
                        {[MISSION_STATUSES.AUTHORIZED, MISSION_STATUSES.IN_TRANSIT, MISSION_STATUSES.REACHED_TARGET].includes(mission.status) && (
                          <small style={{ display: "block", maxWidth: 220, color: "var(--text-secondary)" }}>
                            An active mission already exists for this case.
                          </small>
                        )}
                      </td>
                      <td>{mission.created_at ? new Date(mission.created_at).toLocaleString() : "Not available"}</td>
                      <td>
                        <div style={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: 5 }}>
                          {mission.status === MISSION_STATUSES.AUTHORIZED && (
                            <button type="button" className="ai-mission-details-button" onClick={() => handleMissionTransition(mission, MISSION_STATUSES.IN_TRANSIT)}>Mark In Transit</button>
                          )}
                          {mission.status === MISSION_STATUSES.IN_TRANSIT && (
                            <button type="button" className="ai-mission-details-button" onClick={() => handleMissionTransition(mission, MISSION_STATUSES.REACHED_TARGET)}>Mark Reached</button>
                          )}
                          {mission.status === MISSION_STATUSES.REACHED_TARGET && (
                            <button type="button" className="ai-mission-details-button" onClick={() => handleMissionTransition(mission, MISSION_STATUSES.COMPLETED)}>Mark Completed</button>
                          )}
                          {[MISSION_STATUSES.AUTHORIZED, MISSION_STATUSES.IN_TRANSIT, MISSION_STATUSES.REACHED_TARGET].includes(mission.status) && (
                            <button type="button" className="ai-mission-details-button" onClick={() => {
                              setCancelMissionId((current) => current === mission.mission_id ? "" : mission.mission_id);
                              setCancelReason("");
                              setExpandedMissionId(mission.mission_id);
                            }}>Cancel Mission</button>
                          )}
                          <button type="button" className="ai-mission-details-button" aria-expanded={expandedMissionId === mission.mission_id} onClick={() => setExpandedMissionId((current) => current === mission.mission_id ? "" : mission.mission_id)}>
                            {expandedMissionId === mission.mission_id ? "Hide Details" : "View Details"}
                          </button>
                        </div>
                      </td>
                    </tr>
                    {expandedMissionId === mission.mission_id && (
                      <tr className="ai-mission-details-row">
                        <td colSpan={7}>
                          <div><strong>Full job ID:</strong> {mission.job_id || "Not available"}</div>
                          <div><strong>Source video:</strong> {mission.source_filename || "Not available"}</div>
                          <div><strong>Target type:</strong> {mission.target_type || "Potential Survivor"}</div>
                          <div><strong>Estimated coordinates:</strong> {formatCoordinates(mission.estimated_lat, mission.estimated_lon)}</div>
                          <div><strong>Coordinate source:</strong> {mission.coordinate_source || "Not available"}</div>
                          <div><strong>Authorizing officer:</strong> {mission.officer || mission.authorizing_officer || "Not available"}</div>
                          <div><strong>Last status update:</strong> {mission.status_updated_at ? new Date(mission.status_updated_at).toLocaleString() : "Not available"}</div>
                          {mission.cancellation_reason && <div><strong>Cancellation reason:</strong> {mission.cancellation_reason}</div>}
                          <div style={{ marginTop: 8 }}><strong>Status history</strong>
                            <ol style={{ margin: "5px 0 0", paddingLeft: 20 }}>
                              {(mission.status_history || []).map((entry, index) => (
                                <li key={`${entry.timestamp}-${index}`}>
                                  {entry.status} · {entry.timestamp ? new Date(entry.timestamp).toLocaleString() : "Time unavailable"} · {entry.operator || "Field Officer"}
                                </li>
                              ))}
                            </ol>
                          </div>
                          {cancelMissionId === mission.mission_id && (
                            <div style={{ display: "flex", flexWrap: "wrap", alignItems: "end", gap: 7, marginTop: 10 }}>
                              <label style={{ ...fieldLabel, flex: "1 1 260px" }}>
                                Cancellation reason (required)
                                <input
                                  value={cancelReason}
                                  onChange={(event) => setCancelReason(event.target.value)}
                                  placeholder="Enter why this mission is being cancelled"
                                  style={fieldInput}
                                />
                              </label>
                              <button type="button" className="ai-mission-details-button" disabled={!hasDismissalReason(cancelReason)} onClick={() => handleCancelMission(mission)}>Confirm Cancellation</button>
                            </div>
                          )}
                        </td>
                      </tr>
                    )}
                  </Fragment>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  );
}

const fieldLabel = {
  display: "flex",
  flexDirection: "column",
  gap: 5,
  color: "var(--text-secondary)",
  fontSize: "0.74rem",
  fontWeight: 600,
};

const fieldInput = {
  width: "100%",
  boxSizing: "border-box",
  border: "1px solid var(--border)",
  borderRadius: "var(--radius-sm)",
  padding: "8px 9px",
  color: "var(--text-headline)",
  background: "#FFFFFF",
  fontSize: "0.9rem",
};

const detailGrid = {
  display: "grid",
  gridTemplateColumns: "repeat(auto-fit, minmax(135px, 1fr))",
  gap: 8,
};

const errorText = { color: "#B91C1C", fontSize: "0.78rem", marginBottom: 0 };

function primaryButton(disabled) {
  return {
    background: disabled ? "#94A3B8" : "#0F172A",
    color: "#FFFFFF",
    border: 0,
    borderRadius: "var(--radius)",
    padding: "9px 14px",
    fontSize: "0.78rem",
    fontWeight: 800,
    cursor: disabled ? "not-allowed" : "pointer",
  };
}

function reviewButton(color, disabled = false) {
  return {
    background: disabled ? "#CBD5E1" : color,
    color: "#FFFFFF",
    border: 0,
    borderRadius: "var(--radius-sm)",
    padding: "7px 10px",
    fontSize: "0.9rem",
    fontWeight: 700,
    cursor: disabled ? "not-allowed" : "pointer",
  };
}

function Detail({ label, value }) {
  return (
    <div style={{ background: "var(--bg-secondary)", border: "1px solid var(--border)", borderRadius: 6, padding: "7px 8px", minWidth: 0 }}>
      <div style={{ color: "var(--text-muted)", fontSize: "0.65rem", marginBottom: 3 }}>{label}</div>
      <strong style={{ color: "var(--text-headline)", fontSize: "0.75rem", overflowWrap: "anywhere" }}>{value ?? "Not available"}</strong>
    </div>
  );
}
