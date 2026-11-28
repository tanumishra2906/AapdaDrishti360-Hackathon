import { Fragment, useEffect, useRef, useState } from "react";
import { api } from "../api/client";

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

export default function LiveDroneConsole({ region = "uttarakhand", onCaseDispatched, onCasesProcessed, onReviewsChanged }) {
  const initialFeedList = DEMO_FEEDS[region] || DEMO_FEEDS.uttarakhand;
  const [consoleMode, setConsoleMode] = useState("upload");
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
  const [storageError, setStorageError] = useState("");
  const [reviews, setReviews] = useState(() => readLocal(`aapda_reviews_${region}`, {}));
  const [missions, setMissions] = useState(() => readLocal(`aapda_missions_${region}`, []));
  const [expandedMissionId, setExpandedMissionId] = useState("");
  const [demoFeedId, setDemoFeedId] = useState(initialFeedList[0].id);
  const [demoTargetId, setDemoTargetId] = useState(initialFeedList[0].targets[0]?.id || "");
  const fileInputRef = useRef(null);
  const uploadInProgress = useRef(false);
  const handledJobId = useRef("");
  const onCasesProcessedRef = useRef(onCasesProcessed);
  const onCaseDispatchedRef = useRef(onCaseDispatched);

  const feedList = DEMO_FEEDS[region] || DEMO_FEEDS.uttarakhand;
  const demoFeed = feedList.find((feed) => feed.id === demoFeedId) || feedList[0];
  const demoTarget = demoFeed.targets.find((target) => target.id === demoTargetId) || demoFeed.targets[0];
  const selectedCase = uploadCases.find((item) => item.case_id === selectedCaseId) || uploadCases[0] || null;
  const selectedReview = selectedCase ? reviews[selectedCase.case_id] : null;
  const isVerified = selectedReview?.status === "verified";
  const isDismissed = selectedReview?.status === "dismissed";
  const isSecondReview = selectedReview?.status === "second_review";
  const isResponder = selectedReview?.status === "responder";
  const survivorCases = uploadCases.filter((item) => reviews[item.case_id]?.status !== "responder");
  const responderCount = uploadCases.length - survivorCases.length;

  useEffect(() => {
    onCasesProcessedRef.current = onCasesProcessed;
    onCaseDispatchedRef.current = onCaseDispatched;
  }, [onCasesProcessed, onCaseDispatched]);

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
          const readyCases = (latest.detected_cases || []).map((detectedCase) => ({
            ...detectedCase,
            job_id: latest.job_id,
            disaster_type: latest.disaster_type,
            model_display_name: latest.model_display_name,
            coordinate_source: detectedCase.coordinate_source || latest.coordinate_source,
            source_label: "AI Processed Upload",
          }));
          setUploadCases(readyCases);
          setSelectedCaseId(readyCases[0]?.case_id || "");
          onCasesProcessedRef.current?.(readyCases);
        }
        if (["completed", "failed"].includes(latest.status)) {
          stopPolling();
        }
        if (latest.status === "failed") {
          setUploadError(latest.error || "Video processing failed.");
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
  }, [job?.job_id, job?.status]);

  const handleUpload = async (event) => {
    event.preventDefault();
    const videoFile = fileInputRef.current?.files?.[0];
    if (!videoFile || uploadInProgress.current) return;
    const extension = videoFile.name.split(".").pop()?.toLowerCase();
    if (!["mp4", "mov", "avi"].includes(extension)) {
      setUploadError("Choose an MP4, MOV, or AVI file.");
      return;
    }
    if (videoFile.size === 0 || videoFile.size > 100 * 1024 * 1024) {
      setUploadError(videoFile.size === 0 ? "The selected video is empty." : "Video must be 100 MB or smaller.");
      return;
    }
    if ((baseLat.trim() && !baseLon.trim()) || (!baseLat.trim() && baseLon.trim())) {
      setUploadError("Enter both drone latitude and longitude, or leave both blank.");
      return;
    }

    uploadInProgress.current = true;
    setUploadError("");
    setStorageError("");
    setSelectedFileName(videoFile.name);
    setUploadCases([]);
    setSelectedCaseId("");
    handledJobId.current = "";
    setJob({ status: "uploading", stage: "Uploading" });
    const formData = new FormData();
    formData.append("video", videoFile);
    formData.append("disaster_type", disasterType);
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
    onReviewsChanged?.(updated);
    setStorageError("");
    return true;
  };

  const handleVerify = () => {
    if (!selectedCase) return;
    saveReview(selectedCase.case_id, {
      status: "verified",
      officer: officerName,
      reviewed_at: new Date().toISOString(),
    });
  };

  const handleDismiss = () => {
    if (!selectedCase || !dismissReason.trim()) return;
    if (saveReview(selectedCase.case_id, {
      status: "dismissed",
      officer: officerName,
      reviewed_at: new Date().toISOString(),
      dismissal_reason: dismissReason.trim(),
    })) {
      setDismissReason("");
    }
  };

  const handleSecondReview = () => {
    if (!selectedCase) return;
    saveReview(selectedCase.case_id, {
      status: "second_review",
      officer: officerName,
      reviewed_at: new Date().toISOString(),
    });
  };

  const handleMarkResponder = () => {
    if (!selectedCase) return;
    saveReview(selectedCase.case_id, {
      status: "responder",
      officer: officerName,
      reviewed_at: new Date().toISOString(),
    });
  };

  const handleDispatch = () => {
    if (!selectedCase || !isVerified || isResponder || job?.status !== "completed") return;
    const unit = RESCUE_UNITS.find((item) => item.id === selectedUnitId) || RESCUE_UNITS[0];
    const mission = {
      mission_id: `MISSION-${Date.now().toString(36).toUpperCase()}`,
      job_id: selectedCase.job_id,
      case_id: selectedCase.case_id,
      estimated_lat: selectedCase.estimated_lat,
      estimated_lon: selectedCase.estimated_lon,
      coordinate_source: selectedCase.coordinate_source || job.coordinate_source,
      selected_rescue_unit: unit.name,
      authorizing_officer: officerName,
      creation_time: new Date().toISOString(),
      estimated_eta_minutes: unit.etaMin,
      status: "Mission Created",
      region,
    };
    const updatedMissions = [mission, ...missions];
    if (!writeLocal(`aapda_missions_${region}`, updatedMissions)) {
      setStorageError("Could not save the dispatch mission in this browser.");
      return;
    }
    setMissions(updatedMissions);
    setStorageError("");
    setMissionAlert(`Mission Created · ${mission.mission_id} for ${selectedCase.case_id}.`);
    onCaseDispatchedRef.current?.(mission);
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
                Recorded video · MP4, MOV or AVI · max 100 MB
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
                            {processingStatus} · {selectedFileName || "Uploading video"}
                          </>
                        ) : job?.status === "failed" ? (
                          uploadError || job.error || "Video processing failed."
                        ) : (
                          <>RECORDED VIDEO MONITOR<br /><span>Select and analyze a video to review its detections.</span></>
                        )}
                      </div>
                    </div>
                  )}
                </div>
                <div className="ai-video-footer">
                  <span title={selectedFileName}>{selectedFileName || "No video selected"}</span>
                  <span>{job?.status === "completed" ? `${uploadCases.length} ${uploadCases.length === 1 ? "case" : "cases"}${job.processing_time_seconds != null && Number.isFinite(Number(job.processing_time_seconds)) ? ` · ${job.processing_time_seconds}s` : ""}` : `${uploadCases.length} cases`}</span>
                  <span>AI detections require human verification.</span>
                </div>
              </section>

              <section className="ai-case-panel">
                <div className="ai-case-panel-heading">
                  <div className="eyebrow">ACTIVE CASE INSPECTION</div>
                  <h3>Detections in this video ({uploadCases.length})</h3>
                  <div className="ai-case-panel-subtitle">{survivorCases.length} potential survivor cases · {responderCount} marked as rescue personnel</div>
                </div>
                <div className="ai-case-panel-scroll">
                {uploadCases.length === 0 ? (
                  <div className="ai-case-empty">
                    {processingBusy ? `${processingStatus} · cases will appear when analysis completes.` : job?.status === "completed" ? "No targets detected." : "Select and analyze a video to review its detections."}
                  </div>
                ) : (
                  <>
                    <div className="ai-case-list" aria-label="Detected cases">
                      {uploadCases.map((item) => (
                        <button
                          key={item.case_id}
                          type="button"
                          onClick={() => { setSelectedCaseId(item.case_id); setDismissReason(""); }}
                          aria-pressed={selectedCase?.case_id === item.case_id}
                          className={`ai-case-list-item${selectedCase?.case_id === item.case_id ? " is-selected" : ""}${reviews[item.case_id]?.status === "responder" ? " is-responder" : ""}`}
                        >
                          <span><strong>{shortCaseId(item.case_id)}</strong><small>Potential Survivor · AI Candidate</small></span>
                          <span className="ai-case-list-priority">{reviews[item.case_id]?.status === "responder" ? "Rescue Personnel" : item.priority_label || "Pending"}</span>
                        </button>
                      ))}
                    </div>
                    {selectedCase && (
                      <div className="ai-selected-case">
                        <div className="ai-selected-case-title">
                          <h4>{selectedCase.case_type || "Potential Survivor"}</h4>
                          <span className={`ai-review-badge ${isVerified ? "is-verified" : isDismissed ? "is-dismissed" : isResponder ? "is-responder" : isSecondReview ? "is-second-review" : ""}`}>
                            {isResponder ? "Rescue Personnel" : isVerified ? "Verified" : isDismissed ? "Dismissed" : isSecondReview ? "Second Review" : "Pending Officer Review"}
                          </span>
                        </div>
                        <p className="ai-selected-case-id">{shortCaseId(selectedCase.case_id)} · AI Candidate</p>
                        <div className="ai-case-details-grid">
                          <Detail label="People count" value={selectedCase.people_count ?? "Not available"} />
                          <Detail label="Case type / disaster" value={selectedCase.case_type || selectedCase.disaster_type || "Not available"} />
                          <Detail label="Confidence" value={formatConfidence(selectedCase.confidence)} />
                          <Detail label="Priority" value={`${selectedCase.priority_label || "Not available"}${selectedCase.priority_score != null ? ` · ${selectedCase.priority_score}/100` : ""}`} />
                          <Detail label="Evidence timestamp" value={evidenceTimestamp || "Not available"} />
                          <Detail label="Estimated coordinates" value={caseLocation} />
                          <Detail label="Coordinate source" value={selectedCase.coordinate_source || job?.coordinate_source || "Not available"} />
                        </div>
                        <div className="ai-review-actions">
                          <div className="ai-button-row">
                            <button type="button" onClick={handleVerify} disabled={isVerified || isResponder} style={reviewButton("#059669", isVerified || isResponder)}>Verify and Approve</button>
                            <button type="button" onClick={handleSecondReview} disabled={isResponder} style={reviewButton("#B45309", isResponder)}>Mark for Second Review</button>
                            <button type="button" onClick={handleMarkResponder} disabled={isResponder} style={reviewButton("#4F46E5", isResponder)}>{isResponder ? "Marked as Rescue Personnel" : "Mark as Rescue Personnel"}</button>
                          </div>
                          <div className="ai-dismiss-row">
                            <input
                              value={dismissReason}
                              onChange={(event) => setDismissReason(event.target.value)}
                              placeholder="Dismissal reason (required)"
                              aria-label="Dismissal reason"
                              style={fieldInput}
                            />
                            <button type="button" disabled={!dismissReason.trim() || isResponder} onClick={handleDismiss} style={reviewButton("#64748B", !dismissReason.trim() || isResponder)}>
                              Dismiss
                            </button>
                          </div>
                          <div role="status" className="ai-review-status">
                            {isResponder ? "Rescue personnel are excluded from survivor counts and dispatch." : isVerified ? `Verified by ${selectedReview.officer}` : isDismissed ? `Dismissed: ${selectedReview.dismissal_reason}` : isSecondReview ? "Flagged for second review. Dispatch remains disabled." : "AI Candidate · Pending Officer Review"}
                          </div>
                        </div>

                        {!isResponder && (
                          <div className="ai-dispatch-section">
                          <div className="ai-dispatch-heading">SELECT RESCUE UNIT</div>
                          <div className="ai-rescue-unit-list">
                            {RESCUE_UNITS.map((unit) => (
                              <label key={unit.id} className={`ai-rescue-unit${selectedUnitId === unit.id ? " is-selected" : ""}`}>
                                <span style={{ display: "flex", alignItems: "center", gap: 6 }}><input type="radio" name={`rescue-unit-${region}`} checked={selectedUnitId === unit.id} onChange={() => setSelectedUnitId(unit.id)} />{unit.name}</span>
                                <strong>ETA {unit.etaMin}m</strong>
                              </label>
                            ))}
                          </div>
                          <button
                            type="button"
                            onClick={handleDispatch}
                            disabled={!isVerified || isResponder || job?.status !== "completed"}
                            style={{ ...primaryButton(!isVerified || isResponder || job?.status !== "completed"), width: "100%", marginTop: 4 }}
                            title={isResponder ? "Rescue personnel cannot be dispatched as a survivor case." : !isVerified ? "Verify and approve this detected case first." : ""}
                          >
                            Create Dispatch Mission
                          </button>
                          </div>
                        )}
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
                {["Mission", "Case", "Rescue unit", "ETA", "Status", "Created", "Details"].map((label) => <th key={label}>{label}</th>)}
              </tr></thead>
              <tbody>
                {missions.map((mission) => (
                  <Fragment key={mission.mission_id}>
                    <tr>
                      <td className="mono"><strong>{shortCaseId(mission.mission_id)}</strong></td>
                      <td>{shortCaseId(mission.case_id)}</td>
                      <td>{mission.selected_rescue_unit}</td>
                      <td><span className="ai-mission-eta">{mission.estimated_eta_minutes}m</span></td>
                      <td>{mission.status || "Mission Created"}</td>
                      <td>{mission.creation_time ? new Date(mission.creation_time).toLocaleString() : "Not available"}</td>
                      <td>
                        <button type="button" className="ai-mission-details-button" aria-expanded={expandedMissionId === mission.mission_id} onClick={() => setExpandedMissionId((current) => current === mission.mission_id ? "" : mission.mission_id)}>
                          {expandedMissionId === mission.mission_id ? "Hide" : "View Details"}
                        </button>
                      </td>
                    </tr>
                    {expandedMissionId === mission.mission_id && (
                      <tr className="ai-mission-details-row">
                        <td colSpan={7}>
                          <div><strong>Full job ID:</strong> {mission.job_id || "Not available"}</div>
                          <div><strong>Estimated coordinates:</strong> {formatCoordinates(mission.estimated_lat, mission.estimated_lon)}</div>
                          <div><strong>Coordinate source:</strong> {mission.coordinate_source || "Not available"}</div>
                          <div><strong>Authorizing officer:</strong> {mission.authorizing_officer || "Not available"}</div>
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
