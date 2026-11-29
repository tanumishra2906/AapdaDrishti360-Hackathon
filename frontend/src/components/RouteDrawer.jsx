// components/RouteDrawer.jsx
import { useEffect, useRef, useState } from "react";
import SignalBar from "./SignalBar";
import { verificationColor } from "./HazardZoneColor";
import ProvenanceBadge from "./ProvenanceBadge";
import { api } from "../api/client";

const STATUS_OPTIONS = [
  { value: "unverified", label: "Unverified", color: "var(--unverified)", bg: "#F1F5F9" },
  { value: "verified_clear", label: "Clear", color: "var(--verified-clear)", bg: "var(--safe-bg)" },
  { value: "verified_blocked", label: "Blocked", color: "var(--verified-blocked)", bg: "var(--red-zone-bg)" },
];

const SUPPORTED_DRONE_MEDIA = new Set(["jpg", "jpeg", "png", "webp", "mp4", "mov", "avi"]);

function formatDroneConfidence(value) {
  const confidence = Number(value);
  return Number.isFinite(confidence) ? `${Math.round(confidence * 100)}%` : "Not reported";
}

function formatDroneTimestamp(value) {
  if (!value) return "Not reported";
  const timestamp = new Date(value);
  return Number.isNaN(timestamp.getTime()) ? String(value) : timestamp.toLocaleString();
}

function droneResultTone(condition) {
  if (condition?.availability_status === "blocked") {
    return { color: "#DC2626", background: "#FEF2F2", border: "#FECACA" };
  }
  if (condition?.availability_status === "cleared") {
    return { color: "#15803D", background: "#F0FDF4", border: "#BBF7D0" };
  }
  return { color: "#B45309", background: "#FFFBEB", border: "#FDE68A" };
}

function droneResultLabel(condition) {
  if (condition?.analysis_outcome === "clear") return "Clear — pending operator verification";
  if (condition?.analysis_outcome === "uncertain") return "Uncertain — operator review required";
  if (condition?.analysis_outcome === "blocked") return "Road blockage detected";
  if (condition?.analysis_outcome === "restricted") return "Restricted road detected";
  return "Road-access review completed";
}

export default function RouteDrawer({
  region,
  village,
  disasterType,
  routeScores,
  suitability,
  suitabilityError,
  error,
  onVerify,
  onRoadConditionAnalyzed,
}) {
  const [droneJobs, setDroneJobs] = useState({});
  const [droneError, setDroneError] = useState({});
  const [droneLoading, setDroneLoading] = useState({});
  const [uploadProgress, setUploadProgress] = useState({});
  const [droneTelemetry, setDroneTelemetry] = useState({});
  const [locationSaving, setLocationSaving] = useState({});
  const pollTimers = useRef(new Map());
  const mountedRef = useRef(true);
  const contextVersion = useRef(0);
  const onRoadConditionAnalyzedRef = useRef(onRoadConditionAnalyzed);

  useEffect(() => {
    onRoadConditionAnalyzedRef.current = onRoadConditionAnalyzed;
  }, [onRoadConditionAnalyzed]);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      pollTimers.current.forEach((timer) => window.clearTimeout(timer));
      pollTimers.current.clear();
    };
  }, []);

  useEffect(() => {
    contextVersion.current += 1;
    pollTimers.current.forEach((timer) => window.clearTimeout(timer));
    pollTimers.current.clear();
    setDroneJobs({});
    setDroneError({});
    setDroneLoading({});
    setUploadProgress({});
    setDroneTelemetry({});
    setLocationSaving({});
  }, [region, village, disasterType]);

  const updateTelemetry = (site, field, value) => {
    setDroneTelemetry((current) => ({
      ...current,
      [site]: { ...current[site], [field]: value },
    }));
  };

  const pollDroneJob = (site, jobId, requestVersion) => {
    const poll = async () => {
      if (!mountedRef.current || contextVersion.current !== requestVersion) return;
      try {
        const latest = await api.getAIJob(jobId);
        if (!mountedRef.current || contextVersion.current !== requestVersion) return;
        setDroneJobs((current) => ({ ...current, [site]: latest }));
        if (latest.status === "completed") {
          setDroneLoading((current) => ({ ...current, [site]: false }));
          const condition = latest.road_condition_results?.[0]
            || latest.detected_obstructions?.[0]
            || null;
          if (!condition) {
            setDroneError((current) => ({
              ...current,
              [site]: "The analysis completed without a persisted road-condition result.",
            }));
            return;
          }
          await onRoadConditionAnalyzedRef.current?.(condition);
          return;
        }
        if (latest.status === "failed") {
          setDroneLoading((current) => ({ ...current, [site]: false }));
          setDroneError((current) => ({
            ...current,
            [site]: latest.error || "Road-obstruction analysis failed.",
          }));
          return;
        }
        const timer = window.setTimeout(poll, 1500);
        pollTimers.current.set(site, timer);
      } catch (pollError) {
        if (!mountedRef.current || contextVersion.current !== requestVersion) return;
        setDroneLoading((current) => ({ ...current, [site]: false }));
        setDroneError((current) => ({ ...current, [site]: pollError.message }));
      }
    };
    poll();
  };

  const handleDroneUpload = async (site, file) => {
    if (!file) return;
    const extension = file.name.split(".").pop()?.toLowerCase();
    if (!SUPPORTED_DRONE_MEDIA.has(extension)) {
      setDroneError((current) => ({ ...current, [site]: "Choose a JPG, PNG, WEBP, MP4, MOV, or AVI file." }));
      return;
    }
    if (file.size === 0 || file.size > 100 * 1024 * 1024) {
      setDroneError((current) => ({
        ...current,
        [site]: file.size === 0 ? "The selected media file is empty." : "Media must be 100 MB or smaller.",
      }));
      return;
    }
    const telemetry = droneTelemetry[site] || {};
    const hasLat = String(telemetry.lat || "").trim() !== "";
    const hasLon = String(telemetry.lon || "").trim() !== "";
    if (hasLat !== hasLon) {
      setDroneError((current) => ({
        ...current,
        [site]: "Enter both obstruction latitude and longitude, or leave both blank to use embedded media GPS.",
      }));
      return;
    }
    const lat = hasLat ? Number(telemetry.lat) : null;
    const lon = hasLon ? Number(telemetry.lon) : null;
    if ((lat != null && (!Number.isFinite(lat) || lat < -90 || lat > 90))
      || (lon != null && (!Number.isFinite(lon) || lon < -180 || lon > 180))) {
      setDroneError((current) => ({ ...current, [site]: "Enter valid latitude and longitude values." }));
      return;
    }
    const requestVersion = contextVersion.current;

    setDroneLoading((current) => ({ ...current, [site]: true }));
    setUploadProgress((current) => ({ ...current, [site]: 0 }));
    setDroneError((prev) => ({ ...prev, [site]: null }));
    setDroneJobs((current) => ({
      ...current,
      [site]: { status: "uploading", stage: "Uploading", source_filename: file.name },
    }));
    try {
      const created = await api.createRoadObstructionJob({
        region,
        village,
        site,
        disasterType,
        mediaFile: file,
        baseLat: lat,
        baseLon: lon,
        onUploadProgress: (progress) => {
          if (mountedRef.current && contextVersion.current === requestVersion) {
            setUploadProgress((current) => ({ ...current, [site]: progress }));
          }
        },
      });
      if (!mountedRef.current || contextVersion.current !== requestVersion) return;
      setDroneJobs((current) => ({
        ...current,
        [site]: { ...created, status: "queued", stage: "Queued", source_filename: file.name },
      }));
      pollDroneJob(site, created.job_id, requestVersion);
    } catch (e) {
      if (!mountedRef.current || contextVersion.current !== requestVersion) return;
      setDroneError((prev) => ({ ...prev, [site]: e.message }));
      setDroneLoading((current) => ({ ...current, [site]: false }));
    }
  };

  const applyManualLocation = async (site, condition) => {
    const requestVersion = contextVersion.current;
    const telemetry = droneTelemetry[site] || {};
    const lat = Number(telemetry.lat);
    const lon = Number(telemetry.lon);
    if (String(telemetry.lat || "").trim() === "" || String(telemetry.lon || "").trim() === ""
      || !Number.isFinite(lat) || !Number.isFinite(lon)
      || lat < -90 || lat > 90 || lon < -180 || lon > 180) {
      setDroneError((current) => ({
        ...current,
        [site]: "Enter valid obstruction latitude and longitude values before matching the road.",
      }));
      return;
    }
    setLocationSaving((current) => ({ ...current, [site]: true }));
    setDroneError((current) => ({ ...current, [site]: null }));
    try {
      const updated = await api.setRoadConditionLocation(region, condition.detection_id, lat, lon);
      if (!mountedRef.current || contextVersion.current !== requestVersion) return;
      setDroneJobs((current) => {
        const currentJob = current[site] || {};
        return {
          ...current,
          [site]: {
            ...currentJob,
            road_condition_results: [updated],
            detected_obstructions: updated.obstruction_detected ? [updated] : [],
          },
        };
      });
      await onRoadConditionAnalyzedRef.current?.(updated);
    } catch (locationError) {
      if (!mountedRef.current || contextVersion.current !== requestVersion) return;
      setDroneError((current) => ({ ...current, [site]: locationError.message }));
    } finally {
      if (mountedRef.current && contextVersion.current === requestVersion) {
        setLocationSaving((current) => ({ ...current, [site]: false }));
      }
    }
  };

  if (!village) {
    return (
      <div style={{ padding: "32px 20px", textAlign: "center", color: "var(--text-muted)", height: "100%", display: "flex", flexDirection: "column", justifyContent: "center", alignItems: "center" }}>
        <div style={{ fontSize: "2.5rem", marginBottom: "12px" }}>🎯</div>
        <strong style={{ color: "var(--text-headline)", fontSize: "1.05rem", display: "block", marginBottom: "6px" }}>
          Select a Village on the Map
        </strong>
        <p style={{ fontSize: "0.82rem", color: "var(--text-secondary)", maxWidth: "260px", margin: "0 auto", lineHeight: "1.45" }}>
          Click any origin village marker to inspect multi-criteria suitability, evacuation corridors, and road blockages.
        </p>
      </div>
    );
  }

  if (error) {
    return (
      <div style={{ padding: "20px", color: "var(--red-zone)", background: "var(--red-zone-bg)", borderRadius: "var(--radius)", margin: "16px" }}>
        {error.includes("not found") ? `No route data available yet for ${village}.` : error}
      </div>
    );
  }

  return (
    <div
      style={{
        display: "flex",
        flexDirection: "column",
        height: "100%",
        maxHeight: "100%",
        minHeight: 0,
        background: "#FFFFFF",
        color: "var(--text-body)",
        borderRadius: "var(--radius-lg)",
        border: "1px solid var(--border)",
        boxShadow: "var(--shadow-sm)",
        overflow: "hidden",
      }}
    >
      {/* Village Header */}
      <div style={{ padding: "16px 18px", background: "var(--bg-secondary)", borderBottom: "1px solid var(--border)" }}>
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: "4px" }}>
          <div className="eyebrow" style={{ color: "var(--text-muted)" }}>Origin Location</div>
          <ProvenanceBadge source="Census 2011 & OSRM" type="verified" />
        </div>
        <h2 style={{ fontFamily: "var(--font-display)", fontSize: "1.4rem", fontWeight: 700, margin: "2px 0 0", color: "var(--text-headline)" }}>
          {village}
        </h2>
      </div>

      {/* Main Drawer Scroll Area */}
      <div style={{ flex: "1 1 0%", minHeight: 0, overflowY: "auto", padding: "16px 18px" }}>
        {/* Site Suitability Section */}
        {suitability && suitability.length > 0 && (
          <div style={{ marginBottom: "20px" }}>
            <div className="eyebrow" style={{ marginBottom: "8px", color: "var(--accent-blue)" }}>
              Shelter Capacity & Suitability
            </div>
            {suitability.map((s) => {
              const isSufficient = s.capacity_sufficient;
              return (
                <div
                  key={s.site}
                  style={{
                    background: "#FFFFFF",
                    border: "1px solid var(--border)",
                    borderRadius: "var(--radius)",
                    padding: "12px 14px",
                    marginBottom: "10px",
                    boxShadow: "0 1px 3px rgba(0,0,0,0.03)",
                  }}
                >
                  <div style={{ display: "flex", justifyContent: "space-between", alignItems: "baseline", marginBottom: "6px" }}>
                    <strong style={{ color: "var(--text-headline)" }}>{s.site}</strong>
                    <span
                      className="mono"
                      style={{
                        fontSize: "0.9rem",
                        fontWeight: 700,
                        color: s.suitability_score >= 60 ? "var(--safe)" : s.suitability_score >= 35 ? "var(--watch)" : "var(--red-zone)",
                      }}
                    >
                      {Number(s.suitability_score).toFixed(1)}/100
                    </span>
                  </div>

                  {/* Multi-criteria Scores */}
                  <div
                    className="mono"
                    style={{
                      display: "flex",
                      justifyContent: "space-between",
                      fontSize: "0.72rem",
                      background: "var(--bg-secondary)",
                      padding: "4px 8px",
                      borderRadius: "var(--radius-sm)",
                      marginBottom: "6px",
                    }}
                  >
                    <span>Safety: <strong>{s.safety_score}</strong></span>
                    <span>Capacity: <strong>{s.capacity_score}</strong></span>
                    <span>Access: <strong>{s.access_score}</strong></span>
                  </div>

                  <div style={{ fontSize: "0.74rem", color: isSufficient ? "var(--safe)" : "#C2410C", fontWeight: isSufficient ? 500 : 600 }}>
                    {isSufficient ? "✓ " : "⚠️ "}{s.resource_gap}
                  </div>
                </div>
              );
            })}
          </div>
        )}
        {suitabilityError && (
          <div style={{ marginBottom: 12, fontSize: "0.74rem", color: "var(--red-zone)" }}>
            {suitabilityError}
          </div>
        )}

        {/* Route Feasibility Section */}
        {routeScores && (
          <div>
            <div className="eyebrow" style={{ marginBottom: "8px", color: "var(--accent-blue)" }}>
              Evacuation Corridors & Road Status
            </div>

            {routeScores.map((r) => {
              const isBlocked = r.verification_status?.toUpperCase().includes("BLOCKED");
              const isClear = r.verification_status?.toUpperCase().includes("CLEAR");
              const droneJob = droneJobs[r.site];
              const condition = droneJob?.road_condition_results?.[0]
                || droneJob?.detected_obstructions?.[0]
                || null;
              const tone = droneResultTone(condition);
              const alternative = condition?.route_recalculation?.suggested_route;
              const telemetry = droneTelemetry[r.site] || {};
              const droneBusy = Boolean(droneLoading[r.site]);
              const progress = uploadProgress[r.site];
              const aiBlocked = condition?.availability_status === "blocked";

              return (
                <div
                  key={r.site}
                  style={{
                    background: isBlocked || aiBlocked ? "var(--red-zone-bg)" : "#FFFFFF",
                    border: isBlocked || aiBlocked ? "1.5px solid var(--red-zone)" : "1px solid var(--border)",
                    borderRadius: "var(--radius)",
                    padding: "14px",
                    marginBottom: "12px",
                    boxShadow: "0 1px 3px rgba(0,0,0,0.03)",
                  }}
                >
                  <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: "8px" }}>
                    <div>
                      <strong style={{ fontSize: "1rem", color: "var(--text-headline)" }}>{r.site}</strong>
                    </div>
                    <div style={{ textAlign: "right" }}>
                      <div style={{ fontSize: "0.62rem", color: "var(--text-muted)", textTransform: "uppercase" }}>Original route estimate</div>
                      <div style={{ fontSize: "0.95rem", fontWeight: 800, color: isBlocked || aiBlocked ? "#DC2626" : "#0F172A" }} className="mono">
                        ⏱️ {r.travel_time_min} min
                      </div>
                      <div style={{ fontSize: "0.72rem", color: "var(--text-secondary)" }}>
                        📏 {r.distance_km} km
                      </div>
                    </div>
                  </div>

                  <div style={{ margin: "8px 0" }}>
                    <SignalBar score={r.route_feasibility_score} status={r.verification_status} />
                  </div>

                  <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: "8px" }}>
                    <span style={{ fontSize: "0.72rem", color: "var(--text-secondary)" }}>Road Status:</span>
                    <span
                      className="mono"
                      style={{
                        fontSize: "0.74rem",
                        fontWeight: 700,
                        padding: "2px 8px",
                        borderRadius: "4px",
                        color: verificationColor(r.verification_status),
                        background: isBlocked ? "var(--red-zone-bg)" : isClear ? "var(--safe-bg)" : "#F1F5F9",
                        border: `1px solid ${verificationColor(r.verification_status)}`,
                      }}
                    >
                      {r.verification_status}
                    </span>
                  </div>

                  {/* Manual Status Buttons */}
                  <div style={{ display: "flex", gap: "6px", marginBottom: "10px" }}>
                    {STATUS_OPTIONS.map((opt) => (
                      <button
                        key={opt.value}
                        onClick={() => onVerify(r.site, opt.value)}
                        style={{
                          flex: 1,
                          fontSize: "0.7rem",
                          fontWeight: 600,
                          padding: "5px 4px",
                          background: r.verification_status === opt.value ? opt.color : "#FFFFFF",
                          color: r.verification_status === opt.value ? "#FFFFFF" : opt.color,
                          border: `1px solid ${opt.color}`,
                          borderRadius: "var(--radius-sm)",
                          cursor: "pointer",
                        }}
                      >
                        {opt.label}
                      </button>
                    ))}
                  </div>

                  {/* Corridor-scoped drone road-access check */}
                  <div style={{ borderTop: "1px solid var(--border)", paddingTop: "10px", marginTop: "8px" }}>
                    <div style={{ display: "flex", justifyContent: "space-between", gap: 8, marginBottom: 7, fontSize: "0.7rem" }}>
                      <strong style={{ color: "var(--text-headline)" }}>Drone obstruction check</strong>
                      <span className="mono" style={{ color: condition ? tone.color : "var(--text-muted)" }}>
                        {droneBusy
                          ? droneJob?.status === "uploading" && progress != null
                            ? `Uploading ${progress}%`
                            : droneJob?.stage || "Processing"
                          : droneJob?.status === "failed"
                            ? "Failed"
                            : condition ? droneResultLabel(condition) : "Not run"}
                      </span>
                    </div>
                    <label
                      style={{
                        width: "100%",
                        textAlign: "center",
                        fontSize: "0.74rem",
                        fontWeight: 600,
                        padding: "7px 10px",
                        background: "var(--bg-secondary)",
                        border: "1px solid var(--border)",
                        borderRadius: "var(--radius-sm)",
                        color: "var(--text-headline)",
                        cursor: droneBusy ? "wait" : "pointer",
                        display: "block",
                        opacity: droneBusy ? 0.6 : 1,
                      }}
                    >
                      {droneBusy
                        ? `🛰️ ${droneJob?.status === "uploading" && progress != null ? `Uploading ${progress}%` : droneJob?.stage || "Analyzing road access…"}`
                        : "📷 Upload Drone Image or Video for Obstruction Check"}
                      <input
                        type="file"
                        accept=".jpg,.jpeg,.png,.webp,.mp4,.mov,.avi,image/jpeg,image/png,image/webp,video/mp4,video/quicktime,video/x-msvideo"
                        style={{ display: "none" }}
                        disabled={droneBusy}
                        onChange={(event) => {
                          handleDroneUpload(r.site, event.target.files?.[0]);
                          event.target.value = "";
                        }}
                      />
                    </label>

                    <details style={{ marginTop: 7, fontSize: "0.7rem", color: "var(--text-secondary)" }}>
                      <summary style={{ cursor: "pointer", fontWeight: 600 }}>Manual location fallback (optional)</summary>
                      <p style={{ margin: "5px 0" }}>
                        Embedded GPS is used automatically. Enter the observed obstruction coordinates only when media GPS is unavailable.
                      </p>
                      <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 6 }}>
                        <input
                          type="number"
                          step="any"
                          min="-90"
                          max="90"
                          aria-label={`Obstruction latitude for ${r.site}`}
                          placeholder="Latitude"
                          value={telemetry.lat || ""}
                          disabled={droneBusy}
                          onChange={(event) => updateTelemetry(r.site, "lat", event.target.value)}
                          style={{ minWidth: 0, padding: "6px", border: "1px solid var(--border)", borderRadius: 4 }}
                        />
                        <input
                          type="number"
                          step="any"
                          min="-180"
                          max="180"
                          aria-label={`Obstruction longitude for ${r.site}`}
                          placeholder="Longitude"
                          value={telemetry.lon || ""}
                          disabled={droneBusy}
                          onChange={(event) => updateTelemetry(r.site, "lon", event.target.value)}
                          style={{ minWidth: 0, padding: "6px", border: "1px solid var(--border)", borderRadius: 4 }}
                        />
                      </div>
                    </details>

                    {condition && (
                      <div style={{ marginTop: "8px", padding: "9px 10px", borderRadius: "6px", background: tone.background, border: `1px solid ${tone.border}`, fontSize: "0.72rem" }}>
                        <div style={{ fontWeight: 700, color: tone.color }}>
                          {droneResultLabel(condition)}
                        </div>
                        <div style={{ color: "var(--text-secondary)", marginTop: 3 }}>
                          {condition.reason}
                        </div>
                        <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: "4px 8px", marginTop: 7, color: "var(--text-body)" }}>
                          <span><strong>Confidence:</strong> {formatDroneConfidence(condition.confidence)}</span>
                          <span><strong>Status:</strong> {condition.availability_status}</span>
                          <span><strong>Road:</strong> {condition.road_segment?.name || "Unmatched"}</span>
                          <span><strong>Checked:</strong> {formatDroneTimestamp(condition.last_detected_at || condition.detected_at)}</span>
                        </div>
                        {condition.location_message && (
                          <p style={{ color: "#B45309", margin: "7px 0 0" }}>{condition.location_message}</p>
                        )}
                        {(!condition.road_segment || condition.location_verification_status === "corridor_review_required") && (
                          <button
                            type="button"
                            disabled={Boolean(locationSaving[r.site])}
                            onClick={() => applyManualLocation(r.site, condition)}
                            style={{ marginTop: 6, padding: "5px 8px", border: "1px solid #D97706", borderRadius: 4, background: "#FFFFFF", color: "#92400E", fontSize: "0.7rem", fontWeight: 700, cursor: locationSaving[r.site] ? "wait" : "pointer" }}
                          >
                            {locationSaving[r.site] ? "Matching road…" : "Match entered coordinates to this corridor"}
                          </button>
                        )}
                        <p style={{ margin: "7px 0 0", fontWeight: 600, color: alternative ? "#0369A1" : tone.color }}>
                          Rerouting: {condition.route_recalculation?.message || "Awaiting a verified road location."}
                        </p>
                        {alternative && (
                          <div style={{ marginTop: 5, paddingTop: 5, borderTop: `1px solid ${tone.border}` }}>
                            <strong>{alternative.status === "restricted_route" ? "Penalty-adjusted recommended route:" : "AI-suggested alternative:"}</strong> {alternative.alternative_distance_km} km · {alternative.alternative_travel_time_min} min
                            {alternative.additional_distance_km != null ? ` · +${alternative.additional_distance_km} km` : ""}
                          </div>
                        )}
                        {(condition.evidence_reference || condition.media_reference) && (
                          <a
                            href={api.getAIOutputUrl(condition.evidence_reference || condition.media_reference)}
                            target="_blank"
                            rel="noreferrer"
                            style={{ display: "inline-block", marginTop: 6, color: "var(--accent-blue)", fontWeight: 600 }}
                          >
                            {condition.evidence_reference ? "View obstruction evidence" : "View analyzed drone media"}
                          </a>
                        )}
                      </div>
                    )}

                    {droneError[r.site] && (
                      <div style={{ marginTop: "6px", fontSize: "0.72rem", color: "#DC2626" }}>
                        {droneError[r.site]}
                      </div>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}
