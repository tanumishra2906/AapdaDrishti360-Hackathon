import { useEffect, useRef, useState } from "react";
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
  if (!Number.isFinite(Number(lat)) || !Number.isFinite(Number(lon))) return "Not available";
  return `${Number(lat).toFixed(6)}, ${Number(lon).toFixed(6)}`;
}

export default function LiveDroneConsole({ region = "uttarakhand", onCaseDispatched, onCasesProcessed }) {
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
      status: "Authorized",
      region,
    };
    const updatedMissions = [mission, ...missions];
    if (!writeLocal(`aapda_missions_${region}`, updatedMissions)) {
      setStorageError("Could not save the dispatch mission in this browser.");
      return;
    }
    setMissions(updatedMissions);
    setStorageError("");
    setMissionAlert(`${mission.mission_id} created for ${selectedCase.case_id}.`);
    onCaseDispatchedRef.current?.(mission);
  };

  const stage = job?.stage || job?.status || "Ready";
  const processingBusy = job && ["uploading", "queued", "processing"].includes(job.status);
  const caseLocation = selectedCase
    ? formatCoordinates(selectedCase.estimated_lat, selectedCase.estimated_lon)
    : "Not available";
  const selectedModeLabel = DISASTER_MODES.find((mode) => mode.value === (job?.disaster_type || disasterType))?.label;
  const peopleCount = survivorCases.reduce((count, item) => count + (item.people_count || 0), 0);

  return (
    <div style={{ maxWidth: 1440, margin: "0 auto", width: "100%", paddingBottom: 24 }}>
      <header style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-end", flexWrap: "wrap", gap: 12, marginBottom: 12 }}>
        <div>
          <div className="eyebrow" style={{ color: "var(--red-zone)", marginBottom: 4 }}>
            Recorded Footage · Prototype for Disaster-Response Agencies
          </div>
          <h2 style={{ fontFamily: "var(--font-display)", fontSize: "1.55rem", margin: 0, color: "var(--text-headline)" }}>
            Live Drone AI &amp; Dispatch
          </h2>
          <p style={{ color: "var(--text-secondary)", margin: "5px 0 0", maxWidth: 900, fontSize: "0.82rem" }}>
            Review detections from uploaded footage. Dispatch remains gated until an officer verifies a case.
          </p>
        </div>
        <span style={{ fontSize: "0.72rem", fontWeight: 700, color: "#B91C1C", background: "#FEF2F2", border: "1px solid #FECACA", borderRadius: 16, padding: "5px 10px" }}>
          AI detections require human verification.
        </span>
      </header>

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
          <form onSubmit={handleUpload} style={{ ...PANEL_STYLE, padding: 10, marginBottom: 12 }}>
            <div style={{ display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap" }}>
              <label style={{ ...fieldLabel, minWidth: 205 }}>
                Disaster model
                <select value={disasterType} onChange={(event) => setDisasterType(event.target.value)} style={fieldInput} disabled={Boolean(processingBusy)}>
                  {DISASTER_MODES.map((mode) => <option key={mode.value} value={mode.value}>{mode.label}</option>)}
                </select>
              </label>
              <label style={{ ...fieldLabel, flex: "1 1 270px" }}>
                Raw video · MP4, MOV or AVI · max 100 MB
                <input ref={fileInputRef} type="file" accept=".mp4,.mov,.avi,video/mp4,video/quicktime,video/x-msvideo" required onChange={(event) => setSelectedFileName(event.target.files?.[0]?.name || "")} style={fieldInput} disabled={Boolean(processingBusy)} />
              </label>
              <button type="submit" disabled={Boolean(processingBusy)} style={primaryButton(processingBusy)}>
                {processingBusy ? "Processing…" : "Upload & Analyze"}
              </button>
            </div>
            <details style={{ marginTop: 7, fontSize: "0.72rem", color: "var(--text-secondary)" }}>
              <summary style={{ cursor: "pointer", width: "fit-content" }}>Optional drone telemetry</summary>
              <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(150px, 1fr))", gap: 8, marginTop: 8 }}>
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
            {(uploadError || job?.error || storageError) && <p role="alert" style={errorText}>{uploadError || job?.error || storageError}</p>}
          </form>

          {job?.status === "failed" && (
            <div role="alert" style={{ ...PANEL_STYLE, color: "#B91C1C", marginBottom: 12 }}>
              AI processing failed. The backend remains available. {uploadError || job.error}
            </div>
          )}

          <style>{`@keyframes tacticalAiSpin { to { transform: rotate(360deg); } }`}</style>
          {consoleMode === "upload" && (
            <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(min(100%, 340px), 1fr))", gap: 16, alignItems: "start" }}>
              <section style={{ background: "#0F172A", borderRadius: "var(--radius-lg)", overflow: "hidden", border: "1px solid #1E293B", display: "flex", flexDirection: "column", boxShadow: "var(--shadow-md)", minWidth: 0 }}>
                <div style={{ background: "rgba(15,23,42,.94)", padding: "8px 14px", borderBottom: "1px solid rgba(255,255,255,.1)", display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8, flexWrap: "wrap", color: "#94A3B8", fontSize: "0.7rem", fontFamily: "var(--font-mono)" }}>
                  <div style={{ display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap" }}>
                    <strong style={{ color: "#38BDF8" }}>RECORDED FOOTAGE</strong>
                    <span>MODEL: <strong style={{ color: "#E2E8F0" }}>{job?.model_display_name || selectedModeLabel}</strong></span>
                  </div>
                  <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                    {processingBusy && <span aria-label="AI processing" style={{ width: 13, height: 13, border: "2px solid #334155", borderTopColor: "#38BDF8", borderRadius: "50%", display: "inline-block", animation: "tacticalAiSpin .8s linear infinite" }} />}
                    <span>STAGE: <strong style={{ color: processingBusy ? "#7DD3FC" : "#E2E8F0" }}>{job ? stage : "READY"}</strong></span>
                  </div>
                </div>
                <div style={{ position: "relative", height: 440, minHeight: 340, background: "#020617", display: "flex", alignItems: "center", justifyContent: "center", overflow: "hidden" }} aria-live="polite">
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
                    <>
                      <div style={{ position: "absolute", inset: 0, opacity: 0.65, backgroundImage: "linear-gradient(rgba(56,189,248,.09) 1px, transparent 1px), linear-gradient(90deg, rgba(56,189,248,.09) 1px, transparent 1px)", backgroundSize: "42px 42px" }} />
                      <div style={{ position: "absolute", top: "50%", left: "50%", width: 58, height: 58, transform: "translate(-50%, -50%)", border: "1px dashed rgba(56,189,248,.4)", borderRadius: "50%" }} />
                      <div style={{ zIndex: 1, maxWidth: "90%", color: job?.status === "failed" ? "#FCA5A5" : "#94A3B8", textAlign: "center", fontFamily: "var(--font-mono)", fontSize: "0.8rem" }}>
                        {processingBusy ? (
                          <>
                            <span style={{ display: "block", width: 30, height: 30, border: "3px solid #334155", borderTopColor: "#38BDF8", borderRadius: "50%", margin: "0 auto 12px", animation: "tacticalAiSpin .8s linear infinite" }} />
                            {stage} · {selectedFileName || "Uploading video"}
                          </>
                        ) : job?.status === "failed" ? (
                          uploadError || job.error || "Video processing failed."
                        ) : (
                          <>RECORDED VIDEO MONITOR<br /><span style={{ fontSize: "0.68rem" }}>Select a video above to begin analysis.</span></>
                        )}
                      </div>
                    </>
                  )}
                  <div style={{ position: "absolute", left: 12, right: 12, bottom: 12, display: "flex", justifyContent: "space-between", gap: 8, flexWrap: "wrap", padding: "6px 9px", borderRadius: 4, background: "rgba(15,23,42,.9)", color: "#E2E8F0", fontSize: "0.67rem", fontFamily: "var(--font-mono)" }}>
                    <span>{selectedFileName || "No video selected"} · {job?.model_display_name || selectedModeLabel}</span>
                    <span>{job?.job_id ? `JOB ID: ${job.job_id}` : stage}</span>
                  </div>
                </div>
                <div style={{ padding: "8px 14px", background: "#0F172A", borderTop: "1px solid rgba(255,255,255,.1)", display: "flex", justifyContent: "space-between", gap: 8, flexWrap: "wrap", color: "#94A3B8", fontSize: "0.68rem", fontFamily: "var(--font-mono)" }}>
                  <span>{job?.status === "completed" ? (job.coordinate_source === "uploaded_drone_telemetry" ? "UPLOADED DRONE TELEMETRY" : "SIMULATED COORDINATES · SAMPLE ESTIMATE") : "BACKGROUND AI PROCESSING · ONE JOB AT A TIME"}</span>
                  <span>{job?.status === "completed" ? `${peopleCount} potential-survivor people · ${job.processing_time_seconds}s` : "AI detections require human verification."}</span>
                </div>
              </section>

              <section style={{ ...PANEL_STYLE, minWidth: 0 }}>
                <div style={{ fontSize: "0.68rem", color: "var(--text-muted)", fontFamily: "var(--font-mono)" }}>ACTIVE TARGET INSPECTION</div>
                <h3 style={{ margin: "2px 0 4px", color: "var(--text-headline)" }}>Detected cases ({survivorCases.length})</h3>
                <div style={{ fontSize: "0.68rem", color: "var(--text-secondary)", marginBottom: 10 }}>
                  Potential survivor cases · {responderCount} rescue personnel excluded
                </div>
                {uploadCases.length === 0 ? (
                  <div style={{ padding: 18, background: "#F8FAFC", borderRadius: 8, color: "var(--text-secondary)", textAlign: "center" }}>
                    {processingBusy ? `${stage} · waiting for actual detections…` : job?.status === "completed" ? "No targets detected." : "Select a video above to begin analysis."}
                  </div>
                ) : (
                  <>
                    <div style={{ display: "flex", flexDirection: "column", gap: 6, maxHeight: 120, overflowY: "auto" }}>
                      {uploadCases.map((item) => (
                        <button
                          key={item.case_id}
                          type="button"
                          onClick={() => { setSelectedCaseId(item.case_id); setDismissReason(""); }}
                          aria-pressed={selectedCase?.case_id === item.case_id}
                          style={{
                            textAlign: "left",
                            border: selectedCase?.case_id === item.case_id ? "1.5px solid #0284C7" : "1px solid var(--border)",
                            borderRadius: 4,
                            padding: "6px 8px",
                            background: reviews[item.case_id]?.status === "responder" ? "#EEF2FF" : "#FFFFFF",
                            cursor: "pointer",
                            fontSize: "0.7rem",
                          }}
                        >
                          <strong style={{ color: "var(--text-headline)" }}>{item.case_id}</strong>
                          <span style={{ marginLeft: 8, color: reviews[item.case_id]?.status === "responder" ? "#4338CA" : item.priority_label === "CRITICAL" ? "#B91C1C" : "#92400E", fontWeight: 700, fontSize: "0.68rem" }}>
                            {reviews[item.case_id]?.status === "responder" ? "RESCUE PERSONNEL · EXCLUDED" : `${item.priority_label} · ${item.priority_score}/100`}
                          </span>
                        </button>
                      ))}
                    </div>
                    {selectedCase && (
                      <div style={{ marginTop: 9, borderTop: "1px solid var(--border)", paddingTop: 9 }}>
                        <h4 style={{ margin: "0 0 8px", color: "var(--text-headline)", fontSize: "0.88rem" }}>
                          {selectedCase.case_id} · {isResponder ? "Rescue Personnel" : `${selectedCase.people_count} ${selectedCase.people_count === 1 ? "person" : "people"}`}
                        </h4>
                        <div style={detailGrid}>
                          <Detail label="Priority" value={`${selectedCase.priority_label} · ${selectedCase.priority_score}/100`} />
                          <Detail label="Model" value={job?.model_display_name || selectedCase.model_display_name} />
                          <Detail label="Confidence" value={selectedCase.confidence != null && Number.isFinite(Number(selectedCase.confidence)) ? `${Math.round(Number(selectedCase.confidence) * 100)}%` : "Not available"} />
                          <Detail label="Stillness" value={selectedCase.is_still ? `${selectedCase.stillness_seconds || 0}s` : "Not flagged"} />
                          <Detail label="Estimated Target Location" value={caseLocation} />
                          <Detail label="Error radius" value={`±${selectedCase.error_radius_m ?? "—"} m`} />
                          <Detail label="Coordinate source" value={selectedCase.coordinate_source || job.coordinate_source} />
                          <Detail label="Hazard flags" value={(selectedCase.hazard_flags || []).join(", ") || "None"} />
                          <Detail label="Disaster type" value={selectedCase.disaster_type} />
                        </div>
                        <div style={{ marginTop: 8, color: "var(--text-secondary)", fontSize: "0.7rem" }}>
                          AI detections require human verification.
                        </div>

                        <div style={{ marginTop: 9, borderTop: "1px solid var(--border)", paddingTop: 9 }}>
                          <div style={{ fontSize: "0.68rem", color: "var(--text-muted)", marginBottom: 6 }}>Authorizing operator: <strong style={{ color: "var(--text-headline)" }}>{officerName}</strong></div>
                          <div style={{ display: "flex", flexWrap: "wrap", gap: 6 }}>
                            <button type="button" onClick={handleVerify} disabled={isVerified || isResponder} style={reviewButton("#059669", isVerified || isResponder)}>Verify &amp; Approve</button>
                            <button type="button" onClick={handleSecondReview} disabled={isResponder} style={reviewButton("#B45309", isResponder)}>Mark for Second Review</button>
                            <button type="button" onClick={handleMarkResponder} disabled={isResponder} style={reviewButton("#4F46E5", isResponder)}>{isResponder ? "Marked as Rescue Personnel" : "Mark as Rescue Personnel"}</button>
                          </div>
                          <div style={{ display: "flex", gap: 6, marginTop: 7 }}>
                            <input
                              value={dismissReason}
                              onChange={(event) => setDismissReason(event.target.value)}
                              placeholder="Dismissal reason (required)"
                              aria-label="Dismissal reason"
                              style={{ ...fieldInput, flex: 1 }}
                            />
                            <button type="button" disabled={!dismissReason.trim() || isResponder} onClick={handleDismiss} style={reviewButton("#64748B", !dismissReason.trim() || isResponder)}>
                              Dismiss
                            </button>
                          </div>
                          <div role="status" style={{ marginTop: 7, fontSize: "0.7rem", color: isVerified ? "#047857" : isDismissed ? "#B91C1C" : isResponder ? "#4338CA" : "#92400E" }}>
                            {isResponder ? "Marked as rescue personnel; excluded from case counts and dispatch is disabled." : isVerified ? `Verified by ${selectedReview.officer}` : isDismissed ? `Dismissed: ${selectedReview.dismissal_reason}` : isSecondReview ? "Flagged for second review. Dispatch remains disabled." : "Pending officer verification."}
                          </div>
                        </div>

                        <div style={{ marginTop: 9, borderTop: "1px solid var(--border)", paddingTop: 9 }}>
                          <div style={{ fontSize: "0.68rem", color: "var(--text-muted)", marginBottom: 6, fontWeight: 700 }}>SELECT RESCUE UNIT</div>
                          <div style={{ display: "flex", flexDirection: "column", gap: 4, maxHeight: 108, overflowY: "auto", marginBottom: 8 }}>
                            {RESCUE_UNITS.map((unit) => (
                              <label key={unit.id} style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 6, padding: "4px 7px", borderRadius: 4, border: selectedUnitId === unit.id ? "1.5px solid #0284C7" : "1px solid var(--border)", background: selectedUnitId === unit.id ? "var(--bg-tertiary)" : "#FFFFFF", cursor: "pointer", fontSize: "0.68rem" }}>
                                <span style={{ display: "flex", alignItems: "center", gap: 6 }}><input type="radio" name={`rescue-unit-${region}`} checked={selectedUnitId === unit.id} onChange={() => setSelectedUnitId(unit.id)} />{unit.name}</span>
                                <strong style={{ color: "var(--accent-blue)", whiteSpace: "nowrap" }}>ETA {unit.etaMin}m</strong>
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
                          {storageError && <div role="alert" style={errorText}>{storageError}</div>}
                        </div>
                      </div>
                    )}
                  </>
                )}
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

      <section style={{ ...PANEL_STYLE, marginTop: 16, padding: 18 }}>
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 12, flexWrap: "wrap", gap: 8 }}>
          <div>
            <div className="eyebrow" style={{ color: "var(--safe)" }}>Local Field Operations · {region}</div>
            <h3 style={{ fontFamily: "var(--font-display)", fontSize: "1.1rem", margin: 0, color: "var(--text-headline)" }}>
              Local Mission Registry ({missions.length})
            </h3>
          </div>
          <span style={{ fontSize: "0.72rem", color: "var(--text-secondary)" }}>Persisted in this browser · Region-specific records</span>
        </div>
        {missionAlert && <div role="status" style={{ color: "#047857", background: "#ECFDF5", border: "1px solid #A7F3D0", borderRadius: 6, padding: "8px 10px", marginBottom: 10, fontSize: "0.78rem" }}>{missionAlert}</div>}
        {missions.length === 0 ? (
          <div style={{ color: "var(--text-secondary)", fontSize: "0.8rem" }}>No dispatch missions recorded for this region.</div>
        ) : (
          <div style={{ overflowX: "auto" }}>
            <table style={{ width: "100%", borderCollapse: "collapse", fontSize: "0.75rem", textAlign: "left" }}>
              <thead><tr style={{ background: "var(--bg-secondary)", borderBottom: "1px solid var(--border)" }}>
                {["Mission ID", "Job / Case", "Estimated coordinates", "Coordinate source", "Rescue unit", "Officer", "Created", "ETA", "Status"].map((label) => <th key={label} style={{ padding: "8px 10px" }}>{label}</th>)}
              </tr></thead>
              <tbody>
                {missions.map((mission) => (
                  <tr key={mission.mission_id} style={{ borderTop: "1px solid var(--border)" }}>
                    <td style={{ padding: "8px 10px" }} className="mono"><strong style={{ color: "#0284C7" }}>{mission.mission_id}</strong></td>
                    <td style={{ padding: "8px 10px" }}>{mission.job_id} / {mission.case_id}</td>
                    <td style={{ padding: "8px 10px" }} className="mono">{formatCoordinates(mission.estimated_lat, mission.estimated_lon)}</td>
                    <td style={{ padding: "8px 10px" }}>{mission.coordinate_source}</td>
                    <td style={{ padding: "8px 10px", fontWeight: 600 }}>{mission.selected_rescue_unit}</td>
                    <td style={{ padding: "8px 10px", color: "var(--text-secondary)" }}>{mission.authorizing_officer}</td>
                    <td style={{ padding: "8px 10px" }}>{new Date(mission.creation_time).toLocaleString()}</td>
                    <td style={{ padding: "8px 10px" }}><span style={{ color: "#15803D", background: "#DCFCE7", padding: "2px 6px", borderRadius: 10, fontWeight: 700 }}>{mission.estimated_eta_minutes}m</span></td>
                    <td style={{ padding: "8px 10px" }}>{mission.status}</td>
                  </tr>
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
  fontSize: "0.78rem",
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
    fontSize: "0.72rem",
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
