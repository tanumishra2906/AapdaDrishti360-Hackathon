// src/components/RescuePanel.jsx
import { useState, useEffect } from "react";
import { api } from "../api/client";
import { PRIORITY_COLOR, PRIORITY_BG } from "./HazardZoneColor";
import ProvenanceBadge from "./ProvenanceBadge";
import LiveDroneConsole from "./LiveDroneConsole";

function readStoredObject(key) {
  try {
    const stored = JSON.parse(localStorage.getItem(key) || "{}");
    return stored && typeof stored === "object" && !Array.isArray(stored) ? stored : {};
  } catch {
    return {};
  }
}

function readStoredCases(key) {
  try {
    const stored = JSON.parse(localStorage.getItem(key) || "[]");
    return Array.isArray(stored) ? stored : [];
  } catch {
    return [];
  }
}

export default function RescuePanel({ region }) {
  const [subView, setSubView] = useState("drone"); // "drone" | "registry"
  const [casesByRegion, setCasesByRegion] = useState({});
  const [loadedRegions, setLoadedRegions] = useState({});
  const [errorsByRegion, setErrorsByRegion] = useState({});
  const cases = casesByRegion[region] || [];
  const loading = !loadedRegions[region];
  const error = errorsByRegion[region] || null;
  
  // Filters & Sorting
  const [priorityFilter, setPriorityFilter] = useState("ALL");
  const [villageFilter, setVillageFilter] = useState("ALL");
  const [sortBy, setSortBy] = useState("priority");
  const [searchQuery, setSearchQuery] = useState("");

  // Local state for Human Verification / Operator Review stamps
  const [selectedCase, setSelectedCase] = useState(null);
  const [reviewedCasesByRegion, setReviewedCasesByRegion] = useState({});
  const reviewedCases = reviewedCasesByRegion[region] || readStoredObject(`aapda_reviews_${region}`);
  const survivorCases = cases.filter((item) => reviewedCases[item.case_id]?.status !== "responder");
  const responderCount = cases.length - survivorCases.length;

  useEffect(() => {
    let active = true;
    api.getRescueCases(region)
      .then((data) => {
        if (!active) return;
        const uploadedCases = readStoredCases(`aapda_uploaded_cases_${region}`);
        setCasesByRegion((previous) => ({
          ...previous,
          [region]: [
          ...(data || []).map((item) => ({ ...item, source_label: "Demo Dataset" })),
          ...uploadedCases.map((item) => ({ ...item, source_label: "AI Processed Upload" })),
          ],
        }));
        setErrorsByRegion((previous) => ({ ...previous, [region]: null }));
        setLoadedRegions((previous) => ({ ...previous, [region]: true }));
      })
      .catch((err) => {
        if (!active) return;
        setErrorsByRegion((previous) => ({ ...previous, [region]: err.message }));
        setLoadedRegions((previous) => ({ ...previous, [region]: true }));
      });
    return () => { active = false; };
  }, [region]);

  const saveReview = (caseId, review, event) => {
    if (event) event.stopPropagation();
    const updated = {
      ...reviewedCases,
      [caseId]: review,
    };
    try {
      localStorage.setItem(`aapda_reviews_${region}`, JSON.stringify(updated));
      setReviewedCasesByRegion((previous) => ({ ...previous, [region]: updated }));
    } catch {
      setErrorsByRegion((previous) => ({ ...previous, [region]: "Could not save this case review in the browser." }));
    }
  };

  const toggleReview = (caseId, event) => saveReview(caseId, {
    status: "verified",
    reviewed_at: new Date().toISOString(),
    officer: "Field Officer",
  }, event);

  const markAsResponder = (caseId, event) => saveReview(caseId, {
    status: "responder",
    reviewed_at: new Date().toISOString(),
    officer: "Field Officer",
  }, event);

  const handleReviewsChanged = (updatedReviews) => {
    setReviewedCasesByRegion((previous) => ({ ...previous, [region]: updatedReviews }));
  };

  const handleCasesProcessed = (processedCases) => {
    const uploadedOnly = [
      ...readStoredCases(`aapda_uploaded_cases_${region}`).filter((item) => !processedCases.some((newCase) => newCase.case_id === item.case_id)),
      ...processedCases,
    ];
    setCasesByRegion((previous) => ({
      ...previous,
      [region]: [
        ...(previous[region] || []).filter((item) => item.source_label !== "AI Processed Upload"),
        ...uploadedOnly,
      ],
    }));
    try {
      localStorage.setItem(`aapda_uploaded_cases_${region}`, JSON.stringify(uploadedOnly));
    } catch {
      setErrorsByRegion((previous) => ({
        ...previous,
        [region]: "AI cases were detected but could not be saved to this browser's case registry.",
      }));
    }
  };

  const uniqueVillages = ["ALL", ...new Set(cases.map((c) => c.nearest_village).filter(Boolean))];

  const filteredCases = cases.filter((c) => {
    if (priorityFilter !== "ALL" && c.priority_label !== priorityFilter) return false;
    if (villageFilter !== "ALL" && c.nearest_village !== villageFilter) return false;
    if (searchQuery) {
      const q = searchQuery.toLowerCase();
      const matchId = c.case_id?.toLowerCase().includes(q);
      const matchVillage = c.nearest_village?.toLowerCase().includes(q);
      if (!matchId && !matchVillage) return false;
    }
    return true;
  });

  const sortedCases = [...filteredCases].sort((a, b) => {
    if (sortBy === "priority") {
      return (b.priority_score || 0) - (a.priority_score || 0);
    }
    if (sortBy === "people") {
      return (b.people_count || 0) - (a.people_count || 0);
    }
    if (sortBy === "error") {
      return (a.error_radius_m || 0) - (b.error_radius_m || 0);
    }
    return 0;
  });

  const totalPeople = survivorCases.reduce((acc, c) => acc + (c.people_count || 0), 0);
  const criticalCount = survivorCases.filter((c) => c.priority_label === "CRITICAL").length;
  const highCount = survivorCases.filter((c) => c.priority_label === "HIGH").length;
  const verifiedCount = survivorCases.filter((c) => reviewedCases[c.case_id]?.status === "verified").length;

  return (
    <div style={{ padding: "8px 0", maxWidth: "1440px", margin: "0 auto", color: "var(--text-body)" }}>
      {/* Sub-View Navigation Switcher */}
      <div
        style={{
          display: "flex",
          alignItems: "center",
          gap: "8px",
          background: "var(--bg-secondary)",
          padding: "4px",
          borderRadius: "var(--radius-lg)",
          border: "1px solid var(--border)",
          width: "fit-content",
          marginBottom: "18px",
        }}
      >
        <button
          onClick={() => setSubView("drone")}
          style={{
            padding: "8px 18px",
            borderRadius: "var(--radius)",
            border: "none",
            background: subView === "drone" ? "#0F172A" : "transparent",
            color: subView === "drone" ? "#FFFFFF" : "var(--text-headline)",
            fontWeight: subView === "drone" ? 700 : 500,
            fontSize: "0.9rem",
            cursor: "pointer",
            transition: "all 0.15s ease",
            display: "flex",
            alignItems: "center",
            gap: "6px",
          }}
        >
          🎥 Recorded Footage Review
        </button>
        <button
          onClick={() => setSubView("registry")}
          style={{
            padding: "8px 18px",
            borderRadius: "var(--radius)",
            border: "none",
            background: subView === "registry" ? "#0F172A" : "transparent",
            color: subView === "registry" ? "#FFFFFF" : "var(--text-headline)",
            fontWeight: subView === "registry" ? 700 : 500,
            fontSize: "0.9rem",
            cursor: "pointer",
            transition: "all 0.15s ease",
            display: "flex",
            alignItems: "center",
            gap: "6px",
          }}
        >
          📋 Detected Case Registry ({survivorCases.length} Cases)
        </button>
      </div>

      {/* SUB-VIEW 1: RECORDED FOOTAGE AI ANALYSIS */}
      {subView === "drone" && (
        <LiveDroneConsole region={region} onCasesProcessed={handleCasesProcessed} onReviewsChanged={handleReviewsChanged} />
      )}

      {/* SUB-VIEW 2: DETECTED CASE REGISTRY */}
      {subView === "registry" && (
        <div>
          {/* MANDATORY UNMISSABLE AI DISCLAIMER BANNER */}
          <div
            style={{
              background: "linear-gradient(90deg, #FEF2F2 0%, #FFFFFF 100%)",
              border: "2px solid #EF4444",
              borderRadius: "var(--radius-lg)",
              padding: "16px 20px",
              marginBottom: "18px",
              boxShadow: "0 4px 14px rgba(239, 68, 68, 0.08)",
              display: "flex",
              alignItems: "center",
              justifyContent: "space-between",
              flexWrap: "wrap",
              gap: "12px",
            }}
          >
            <div style={{ display: "flex", alignItems: "center", gap: "14px", flex: 1, minWidth: "300px" }}>
              <span style={{ fontSize: "2rem" }}>🚨</span>
              <div>
                <div className="eyebrow" style={{ color: "#DC2626", letterSpacing: "0.1em" }}>
                  Officer review required · Human verification protocol
                </div>
                <strong style={{ fontSize: "1.05rem", color: "#991B1B", display: "block", marginTop: "2px", fontFamily: "var(--font-display)" }}>
                  AI detections are estimates — verify a case before dispatch
                </strong>
                <p style={{ margin: "3px 0 0", fontSize: "0.8rem", color: "#7F1D1D", lineHeight: "1.4" }}>
                  Detection does not confirm a potential survivor. Coordinates and people counts are estimates; the system never deploys personnel autonomously.
                </p>
              </div>
            </div>

            <ProvenanceBadge
              source="Demo Dataset + AI Processed Upload"
              type="estimated"
              style={{ fontSize: "0.78rem", padding: "4px 12px" }}
            />
          </div>

          {/* Triage Summary Metric Tiles */}
          <div
            style={{
              display: "grid",
              gridTemplateColumns: "repeat(auto-fit, minmax(180px, 1fr))",
              gap: "12px",
              marginBottom: "18px",
            }}
          >
            <MetricTile label="Potential Survivor Cases" value={survivorCases.length} subtext="Rescue personnel excluded" color="var(--accent-blue)" />
            <MetricTile label="Rescue Personnel" value={responderCount} subtext="Excluded from survivor totals" color="#4F46E5" />
            <MetricTile label="Critical Priority" value={criticalCount} subtext="Immediate rescue queue" color="var(--red-zone)" />
            <MetricTile label="High Priority" value={highCount} subtext="High urgency triage" color="var(--warning)" />
            <MetricTile label="People detected" value={totalPeople} subtext="Estimated detections across cases" color="var(--text-headline)" />
            <MetricTile label="Human Verified" value={`${verifiedCount} / ${survivorCases.length}`} subtext="Field officer signoffs" color="var(--safe)" />
          </div>

          {/* Controls Bar: Search, Filters, Sorting */}
          <div
            style={{
              background: "#FFFFFF",
              border: "1px solid var(--border)",
              borderRadius: "var(--radius-lg)",
              padding: "12px 18px",
              marginBottom: "16px",
              display: "flex",
              justifyContent: "space-between",
              alignItems: "center",
              flexWrap: "wrap",
              gap: "12px",
              boxShadow: "var(--shadow-sm)",
            }}
          >
            {/* Search Input */}
            <div style={{ display: "flex", alignItems: "center", gap: "8px", flex: "1 1 240px", maxWidth: "360px" }}>
              <span style={{ fontSize: "0.9rem", color: "var(--text-muted)" }}>🔍</span>
              <input
                type="text"
                placeholder="Search by Case ID or Village..."
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                style={{
                  width: "100%",
                  padding: "6px 12px",
                  borderRadius: "var(--radius-sm)",
                  border: "1px solid var(--border)",
                  fontSize: "0.8rem",
                  outline: "none",
                  background: "var(--bg-secondary)",
                }}
              />
            </div>

            {/* Filter Pills */}
            <div style={{ display: "flex", alignItems: "center", gap: "10px", flexWrap: "wrap" }}>
              <div style={{ display: "flex", alignItems: "center", gap: "6px" }}>
                <span className="eyebrow" style={{ fontSize: "0.68rem" }}>Priority:</span>
                {["ALL", "CRITICAL", "HIGH", "MEDIUM"].map((p) => (
                  <button
                    key={p}
                    onClick={() => setPriorityFilter(p)}
                    style={{
                      padding: "4px 8px",
                      borderRadius: "var(--radius-sm)",
                      fontSize: "0.72rem",
                      fontWeight: 600,
                      border: "1px solid var(--border)",
                      background: priorityFilter === p ? "#0F172A" : "#FFFFFF",
                      color: priorityFilter === p ? "#FFFFFF" : "var(--text-headline)",
                      cursor: "pointer",
                    }}
                  >
                    {p}
                  </button>
                ))}
              </div>

              {/* Village Filter */}
              <select
                value={villageFilter}
                onChange={(e) => setVillageFilter(e.target.value)}
                style={{
                  padding: "4px 8px",
                  borderRadius: "var(--radius-sm)",
                  border: "1px solid var(--border)",
                  fontSize: "0.74rem",
                  background: "var(--bg-secondary)",
                  color: "var(--text-headline)",
                  cursor: "pointer",
                }}
              >
                {uniqueVillages.map((v) => (
                  <option key={v} value={v}>
                    {v === "ALL" ? "All Villages" : `Near ${v}`}
                  </option>
                ))}
              </select>

              {/* Sort Dropdown */}
              <select
                value={sortBy}
                onChange={(e) => setSortBy(e.target.value)}
                style={{
                  padding: "4px 8px",
                  borderRadius: "var(--radius-sm)",
                  border: "1px solid var(--border)",
                  fontSize: "0.74rem",
                  background: "var(--bg-secondary)",
                  color: "var(--text-headline)",
                  cursor: "pointer",
                }}
              >
                <option value="priority">Sort by Urgency (Highest)</option>
                  <option value="people">Sort by People Detected</option>
                <option value="error">Sort by Error Radius (Lowest)</option>
              </select>
            </div>
          </div>

          {/* Error / Loading Readouts */}
          {loading && (
            <div style={{ textAlign: "center", padding: "40px", color: "var(--text-muted)" }}>
              Loading detected cases...
            </div>
          )}

          {error && (
            <div style={{ background: "#FEF2F2", color: "#DC2626", padding: "16px", borderRadius: "var(--radius)", marginBottom: "16px" }}>
              <strong>Error loading cases:</strong> {error}
            </div>
          )}

          {/* Cases List */}
          <div style={{ display: "flex", flexDirection: "column", gap: "10px" }}>
            {sortedCases.map((c) => {
              const reviewData = reviewedCases[c.case_id];
              const isResponder = reviewData?.status === "responder";
              const isSelected = selectedCase?.case_id === c.case_id;
              const pColor = PRIORITY_COLOR[c.priority_label] || "var(--text-muted)";
              const pBg = PRIORITY_BG[c.priority_label] || "var(--bg-secondary)";

              return (
                <div
                  key={c.case_id}
                  onClick={() => setSelectedCase(isSelected ? null : c)}
                  style={{
                    background: "#FFFFFF",
                    border: isSelected ? "2px solid var(--accent-blue)" : isResponder ? "1px solid #A5B4FC" : reviewData?.status === "verified" ? "1px solid #BBF7D0" : "1px solid var(--border)",
                    borderRadius: "var(--radius-lg)",
                    padding: "14px 18px",
                    boxShadow: isSelected ? "var(--shadow-md)" : "var(--shadow-sm)",
                    cursor: "pointer",
                    transition: "all 0.15s ease",
                  }}
                >
                  <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", flexWrap: "wrap", gap: "10px" }}>
                    {/* Left Details */}
                    <div style={{ display: "flex", alignItems: "center", gap: "12px" }}>
                      <span
                        style={{
                          background: pBg,
                          color: pColor,
                          padding: "3px 8px",
                          borderRadius: "var(--radius-sm)",
                          fontWeight: 800,
                          fontSize: "0.72rem",
                          fontFamily: "var(--font-mono)",
                        }}
                      >
                        {c.priority_label}
                      </span>

                      <div>
                        <div style={{ display: "flex", alignItems: "center", gap: "8px" }}>
                          <strong style={{ fontSize: "0.95rem", color: "var(--text-headline)" }}>{c.case_id}</strong>
                          <span style={{ fontSize: "0.66rem", color: c.source_label === "AI Processed Upload" ? "#075985" : "#64748B", background: c.source_label === "AI Processed Upload" ? "#E0F2FE" : "#F1F5F9", padding: "2px 6px", borderRadius: 8 }}>
                            {c.source_label || "Demo Dataset"}
                          </span>
                          {isResponder && <span style={{ fontSize: "0.66rem", color: "#4338CA", background: "#EEF2FF", padding: "2px 6px", borderRadius: 8 }}>Rescue Personnel</span>}
                          <span style={{ fontSize: "0.75rem", color: "var(--text-secondary)" }}>
                            {c.nearest_village ? <>Near <strong>{c.nearest_village}</strong></> : <strong>{c.disaster_type || "Uploaded footage"}</strong>}
                          </span>
                        </div>
                        <div style={{ fontSize: "0.72rem", color: "var(--text-muted)", fontFamily: "var(--font-mono)", marginTop: "2px" }}>
                          Estimated location: {c.estimated_lat?.toFixed(4) ?? "—"}, {c.estimated_lon?.toFixed(4) ?? "—"} (±{c.error_radius_m ?? "—"}m)
                        </div>
                      </div>
                    </div>

                    {/* Middle Telemetry */}
                    <div style={{ display: "flex", alignItems: "center", gap: "16px" }}>
                      <div style={{ textAlign: "right" }}>
                        <div style={{ fontSize: "0.68rem", color: "var(--text-muted)" }}>{isResponder ? "Review status" : "People detected"}</div>
                        <strong style={{ fontSize: "1.05rem", color: isResponder ? "#4338CA" : "var(--red-zone)" }}>{isResponder ? "Responder" : c.people_count ?? "—"}</strong>
                      </div>

                      <div style={{ textAlign: "right" }}>
                        <div style={{ fontSize: "0.68rem", color: "var(--text-muted)" }}>Urgency Score</div>
                        <strong style={{ fontSize: "1.05rem", color: pColor }}>{c.priority_score ?? "—"} / 100</strong>
                      </div>
                    </div>

                    {/* Right Review Button */}
                    <div style={{ display: "flex", gap: 6, flexWrap: "wrap", justifyContent: "flex-end" }}>
                      <button
                        onClick={(e) => toggleReview(c.case_id, e)}
                        disabled={reviewData?.status === "verified" || isResponder}
                        style={{
                          padding: "6px 14px",
                          borderRadius: "var(--radius-sm)",
                          border: reviewData?.status === "verified" ? "1px solid #10B981" : "1px solid var(--border)",
                          background: reviewData?.status === "verified" ? "#DCFCE7" : "#FFFFFF",
                          color: reviewData?.status === "verified" ? "#15803D" : "var(--text-headline)",
                          fontWeight: 700,
                          fontSize: "0.75rem",
                          cursor: reviewData?.status === "verified" || isResponder ? "default" : "pointer",
                        }}
                      >
                        {reviewData?.status === "verified" ? "✓ Officer Verified" : "Verify & Approve"}
                      </button>
                      <button
                        onClick={(event) => markAsResponder(c.case_id, event)}
                        disabled={isResponder}
                        style={{
                          padding: "6px 10px",
                          borderRadius: "var(--radius-sm)",
                          border: "1px solid #C7D2FE",
                          background: isResponder ? "#EEF2FF" : "#FFFFFF",
                          color: "#4338CA",
                          fontWeight: 700,
                          fontSize: "0.72rem",
                          cursor: isResponder ? "default" : "pointer",
                        }}
                      >
                        {isResponder ? "Marked as Rescue Personnel" : "Mark as Rescue Personnel"}
                      </button>
                    </div>
                  </div>

                  {/* Expanded Details Drawer */}
                  {isSelected && (
                    <div style={{ marginTop: "12px", borderTop: "1px dashed var(--border)", paddingTop: "12px", fontSize: "0.78rem" }}>
                      <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr 1fr", gap: "10px", marginBottom: "8px" }}>
                        <div><strong>Source:</strong> {c.source_label || "Demo Dataset"}</div>
                        <div><strong>Model:</strong> {c.model_display_name || c.detection_source || "Bundled demo data"}</div>
                        <div><strong>Stillness:</strong> {c.is_still ? `${c.stillness_seconds ?? 0}s` : "Not flagged"}</div>
                        <div><strong>Hazard flags:</strong> {(c.hazard_flags || []).join(", ") || "None"}</div>
                        <div><strong>Disaster type:</strong> {c.disaster_type || "Not specified"}</div>
                        <div><strong>Coordinate source:</strong> {c.coordinate_source || c.location_source || "Dataset estimate"}</div>
                      </div>
                      <div style={{ color: "var(--text-secondary)" }}>
                        <strong>People detected:</strong> {isResponder ? "Excluded as rescue personnel" : c.people_count ?? "Not specified"} · <strong>Priority:</strong> {c.priority_label} ({c.priority_score ?? "—"}) · <strong>Confidence:</strong> {Number.isFinite(Number(c.confidence)) ? `${Math.round(Number(c.confidence) * 100)}%` : "Not available"}
                      </div>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
}

function MetricTile({ label, value, subtext, color }) {
  return (
    <div
      style={{
        background: "#FFFFFF",
        border: "1px solid var(--border)",
        borderRadius: "var(--radius)",
        padding: "12px 14px",
        boxShadow: "var(--shadow-sm)",
      }}
    >
      <div style={{ fontSize: "0.7rem", color: "var(--text-muted)", fontFamily: "var(--font-mono)" }}>{label}</div>
      <div style={{ fontSize: "1.4rem", fontWeight: 800, color: color || "var(--text-headline)", fontFamily: "var(--font-display)", margin: "2px 0" }} className="mono">
        {value}
      </div>
      <div style={{ fontSize: "0.68rem", color: "var(--text-secondary)" }}>{subtext}</div>
    </div>
  );
}
